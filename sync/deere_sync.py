#!/usr/bin/env python3
"""Pull Dickson Farm fields and equipment from Deere into the jobs sheet.

One-shot:
  python3 sync/deere_sync.py --once

On-demand flag (Settings!SyncRequested), one check:
  python3 sync/deere_sync.py --poll-once

Stay running and check the flag:
  python3 sync/deere_sync.py --poll --interval 60

Tokens and the Deere client secret stay on the box. This script reads them
and never writes them to the sheet. See the README for config keys and cron.
"""

import argparse
import fcntl
import os
import sys
import time
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor

import deere_client
from deere_client import (
    BASE_URL_PATHS,
    DEFAULT_BASE_URL,
    DEFAULT_ORG,
    EQUIP_ACCEPTS,
    FIELD_ACCEPTS,
    ORG_PATHS,
    SyncError,
    TokenError,
    equipment_url,
    engine_hours_url,
    latest_engine_hours,
    fetch_all,
    fields_url,
    get_deere,
    lookup,
    normalize_equipment,
    normalize_field,
    post_apps_script,
)


def format_log(message, now=None):
    moment = now or datetime.now().astimezone()
    return '%s %s' % (moment.strftime('%Y-%m-%d %H:%M:%S'), message)


def log(message):
    print(format_log(message), file=sys.stderr, flush=True)


class RunLock(object):
    def __init__(self, path):
        self.path = path
        self.handle = None

    def acquire(self):
        folder = os.path.dirname(self.path)
        if folder:
            os.makedirs(folder, exist_ok=True)
        self.handle = open(self.path, 'a+')
        try:
            fcntl.flock(self.handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except BlockingIOError:
            self.handle.close()
            self.handle = None
            return False

    def release(self):
        if not self.handle:
            return
        fcntl.flock(self.handle.fileno(), fcntl.LOCK_UN)
        self.handle.close()
        self.handle = None


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Sync Deere fields and equipment into the Farm Worker Jobs sheet.')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--once', action='store_true', help='Sync now, whether or not SyncRequested is set.')
    mode.add_argument('--poll-once', action='store_true', help='Sync only if Settings!SyncRequested is set.')
    mode.add_argument('--poll', action='store_true', help='Keep checking SyncRequested until stopped.')
    parser.add_argument('--migrate-pins', action='store_true', help='Hash plain Worker PINs once, then remove the PIN column.')
    parser.add_argument('--interval', type=int, default=60, help='Seconds between poll checks (minimum 30).')
    parser.add_argument('--tokens', default=os.environ.get('DEERE_TOKEN_PATH', '/home/box/.config/deere-mcp/tokens.json'))
    parser.add_argument('--config', default=os.environ.get('DEERE_CONFIG_PATH', '/home/box/.config/deere-mcp/config.toml'))
    parser.add_argument('--api-url', default=os.environ.get('FARM_JOBS_API_URL', ''))
    parser.add_argument('--secret', default=os.environ.get('FARM_JOBS_SYNC_SECRET', ''))
    parser.add_argument('--base-url', default=os.environ.get('DEERE_BASE_URL', ''))
    parser.add_argument('--equipment-url', default=os.environ.get('DEERE_EQUIPMENT_URL', ''))
    parser.add_argument('--org', default=os.environ.get('DEERE_ORG_ID', ''))
    args = parser.parse_args(argv)
    if not (args.once or args.poll or args.poll_once):
        args.once = True
    return args


def require_endpoint(args):
    if not args.api_url:
        raise SyncError('Set FARM_JOBS_API_URL or pass --api-url (the Apps Script URL ending in /exec).')
    if not args.secret:
        raise SyncError('Set FARM_JOBS_SYNC_SECRET or pass --secret. Use the env var so the secret is not on the command line.')


def sheet_status(args):
    result = post_apps_script(args.api_url, {'action': 'syncStatus', 'secret': args.secret})
    if not result.get('ok'):
        raise SyncError(result.get('error') or 'Could not read sync status')
    return result


def report_failure(args, err):
    status = deere_client.redact(str(err)).replace('\n', ' ')[:400] or 'error'
    try:
        post_apps_script(args.api_url, {
            'action': 'syncReport',
            'secret': args.secret,
            'status': status,
        })
    except SyncError as report_err:
        log('Could not write the sync error back to the sheet: %s' % report_err)


def attach_engine_hours(equipment, auth_header):
    def read(principal):
        try:
            payload = get_deere(engine_hours_url(principal), auth_header, FIELD_ACCEPTS,
                                timeout=15, empty_statuses=(204, 404))
            return latest_engine_hours(payload)
        except SyncError:
            # Omit failed reads so a transient outage does not clear a previous meter reading.
            return None

    principals = list(dict.fromkeys(row['principalId'] for row in equipment if row.get('principalId')))
    with ThreadPoolExecutor(max_workers=4) as pool:
        readings = dict(zip(principals, pool.map(read, principals)))
    for row in equipment:
        reading = readings.get(row.get('principalId'))
        if reading is not None:
            row.update(reading)
    failed = sum(reading is None for reading in readings.values())
    if failed:
        log('Engine hours requests failed for %s machines; previous readings kept.' % failed)


def run_sync(args):
    header, cfg, skipped = deere_client.ensure_access_header(args.tokens, args.config)
    if skipped:
        log('Ignored %s unreadable config line(s). The README lists the keys this script looks for.' % skipped)
    org = args.org or lookup(cfg, ORG_PATHS) or DEFAULT_ORG
    base = args.base_url or lookup(cfg, BASE_URL_PATHS) or DEFAULT_BASE_URL
    try:
        fields_raw = fetch_all(fields_url(base, org), lambda url: get_deere(url, header, FIELD_ACCEPTS))
        equip_raw = fetch_all(equipment_url(org, args.equipment_url), lambda url: get_deere(url, header, EQUIP_ACCEPTS))
        fields = [row for row in (normalize_field(item) for item in fields_raw) if row['deereId']]
        equipment = [row for row in (normalize_equipment(item) for item in equip_raw) if row['deereId']]
        attach_engine_hours(equipment, header)
        result = post_apps_script(args.api_url, {
            'action': 'syncUpsert',
            'secret': args.secret,
            'fields': fields,
            'equipment': equipment,
        })
        if not result.get('ok'):
            raise SyncError(result.get('error') or 'The sheet rejected the sync')
        log('Synced %s fields and %s equipment. %s' % (len(fields), len(equipment), result.get('counts') or ''))
    except (SyncError, TokenError) as err:
        report_failure(args, err)
        raise


def main(argv=None):
    args = parse_args(argv)
    require_endpoint(args)
    lock = RunLock(os.environ.get('FARM_JOBS_LOCK', '/tmp/farm-worker-jobs-sync.lock'))
    if not lock.acquire():
        log('sync already running; skipping')
        return 0
    try:
        return run_main(args)
    finally:
        lock.release()


def migrate_pins(args):
    result = post_apps_script(args.api_url, {'action': 'migratePins', 'secret': args.secret})
    if not result.get('ok'):
        raise SyncError(result.get('error') or 'migratePins failed')
    log('migratePins hashed=%s already=%s pinColumnRemoved=%s' % (
        result.get('hashed'), result.get('already'), result.get('pinColumnRemoved')))


def run_main(args):
    if args.migrate_pins:
        migrate_pins(args)
        return 0
    if args.poll:
        interval = max(int(args.interval or 60), 30)
        while True:
            try:
                if sheet_status(args).get('syncRequested'):
                    log('SyncRequested is set')
                    run_sync(args)
            except SyncError as err:
                log(str(err))
            time.sleep(interval)
    if args.poll_once:
        if not sheet_status(args).get('syncRequested'):
            return 0
        log('SyncRequested is set')
    else:
        sheet_status(args)
    run_sync(args)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
    except SyncError as err:
        log(str(err))
        sys.exit(1)
