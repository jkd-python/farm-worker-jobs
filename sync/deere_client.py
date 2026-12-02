"""Deere API client and sheet payload shaping for the farm jobs sync.

The real config file is not in this repo. This parser is intentionally small.
It reads the keys below and skips lines it does not understand, without
printing those lines (they may contain a client secret).

Expected keys, first match wins:

  client_id          also clientId, oauth.client_id, app.client_id,
                     deere.client_id, credentials.client_id
  client_secret      same prefixes as client_id
  token_url          also tokenUrl, oauth.token_url
                     default https://signin.johndeere.com/oauth2/aus78tnlaysMraFhC1t7/v1/token
  base_url           also baseUrl, platform_base_url, api.base_url, deere.base_url
                     default https://sandboxapi.deere.com/platform
                     production https://api.deere.com/platform is unconfirmed
  org_id             also organization_id, deere.org_id
                     default 161145

tokens.json must contain access_token. refresh_token is required once the
access token is expired. The token object may be nested under token, tokens,
oauth, or credentials. expires_at (unix seconds or ms, or an ISO time) or
expires_in plus obtained_at / issued_at / created_at tell us when to refresh.
If no expiry is present, the access token is refreshed before use.
"""

import json
import math
import os
import re
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

DEFAULT_TOKEN_URL = 'https://signin.johndeere.com/oauth2/aus78tnlaysMraFhC1t7/v1/token'
DEFAULT_BASE_URL = 'https://sandboxapi.deere.com/platform'
DEFAULT_ORG = '161145'
USER_AGENT = 'farm-worker-jobs-sync/1'

CLIENT_ID_PATHS = [
    'client_id', 'clientId', 'oauth.client_id', 'oauth.clientId',
    'app.client_id', 'deere.client_id', 'credentials.client_id',
]
CLIENT_SECRET_PATHS = [
    'client_secret', 'clientSecret', 'oauth.client_secret', 'oauth.clientSecret',
    'app.client_secret', 'deere.client_secret', 'credentials.client_secret',
]
TOKEN_URL_PATHS = [
    'token_url', 'tokenUrl', 'oauth.token_url', 'oauth.tokenUrl', 'auth.token_url',
]
BASE_URL_PATHS = [
    'base_url', 'baseUrl', 'platform_base_url', 'api.base_url', 'deere.base_url', 'oauth.base_url',
]
ORG_PATHS = ['org_id', 'organization_id', 'deere.org_id', 'org.id']

FIELD_ACCEPTS = ['application/vnd.deere.axiom.v3+json', 'application/json']
EQUIP_ACCEPTS = ['application/json', 'application/vnd.deere.axiom.v3+json']

SECRET_RE = re.compile(
    r'(access_token|refresh_token|client_secret|id_token|authorization)(["\'\s:=]+)[^\s"\']+',
    re.I,
)


class SyncError(Exception):
    pass


class TokenError(SyncError):
    pass


def redact(text):
    return SECRET_RE.sub(r'\1\2[redacted]', str(text))


def strip_comment(line):
    out = []
    quote = ''
    i = 0
    while i < len(line):
        ch = line[i]
        if quote:
            out.append(ch)
            if ch == '\\' and quote == '"' and i + 1 < len(line):
                out.append(line[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = ''
            i += 1
            continue
        if ch in ('"', "'"):
            quote = ch
            out.append(ch)
            i += 1
            continue
        if ch == '#':
            break
        out.append(ch)
        i += 1
    return ''.join(out).strip()


def parse_basic_string(value):
    if len(value) < 2 or value[0] != '"':
        raise ValueError('string')
    out = []
    i = 1
    while i < len(value):
        ch = value[i]
        if ch == '"':
            if value[i + 1:].strip():
                raise ValueError('trailing')
            return ''.join(out)
        if ch == '\\':
            if i + 1 >= len(value):
                raise ValueError('escape')
            nxt = value[i + 1]
            mapping = {'n': '\n', 't': '\t', 'r': '\r', '"': '"', '\\': '\\'}
            if nxt not in mapping:
                raise ValueError('escape')
            out.append(mapping[nxt])
            i += 2
            continue
        out.append(ch)
        i += 1
    raise ValueError('unterminated')


def parse_literal_string(value):
    if len(value) < 2 or value[0] != "'":
        raise ValueError('string')
    end = value.find("'", 1)
    if end < 0 or value[end + 1:].strip():
        raise ValueError('string')
    return value[1:end]


def split_commas(text):
    parts = []
    buf = []
    quote = ''
    i = 0
    while i < len(text):
        ch = text[i]
        if quote:
            buf.append(ch)
            if ch == '\\' and quote == '"' and i + 1 < len(text):
                buf.append(text[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = ''
            i += 1
            continue
        if ch in ('"', "'"):
            quote = ch
            buf.append(ch)
        elif ch == ',':
            parts.append(''.join(buf).strip())
            buf = []
        else:
            buf.append(ch)
        i += 1
    tail = ''.join(buf).strip()
    if tail:
        parts.append(tail)
    return parts


def parse_value(value):
    if value.startswith('"'):
        return parse_basic_string(value)
    if value.startswith("'"):
        return parse_literal_string(value)
    if value.startswith('['):
        if not value.endswith(']'):
            raise ValueError('array')
        inner = value[1:-1].strip()
        if not inner:
            return []
        return [parse_value(part) for part in split_commas(inner)]
    lower = value.lower()
    if lower == 'true':
        return True
    if lower == 'false':
        return False
    if re.match(r'^-?\d+$', value):
        return int(value)
    if re.match(r'^-?\d+\.\d+$', value):
        return float(value)
    if re.match(r'^[A-Za-z0-9_./:@+\-]+$', value):
        return value
    raise ValueError('value')


def parse_toml(text):
    data = {}
    section = []
    skipped = 0
    for raw in text.splitlines():
        if raw.startswith('\ufeff'):
            raw = raw.lstrip('\ufeff')
        line = strip_comment(raw.strip())
        if not line:
            continue
        if line.startswith('[') and line.endswith(']'):
            name = line[1:-1].strip()
            if not name or re.search(r'[^A-Za-z0-9_.\-]', name):
                skipped += 1
                section = []
                continue
            section = name.split('.')
            continue
        if '=' not in line:
            skipped += 1
            continue
        key, raw_value = line.split('=', 1)
        key = key.strip()
        if not re.match(r'^[A-Za-z0-9_\-]+$', key):
            skipped += 1
            continue
        try:
            parsed = parse_value(raw_value.strip())
        except ValueError:
            skipped += 1
            continue
        cursor = data
        bad = False
        for part in section:
            nxt = cursor.get(part)
            if nxt is None:
                nxt = {}
                cursor[part] = nxt
            if not isinstance(nxt, dict):
                bad = True
                break
            cursor = nxt
        if bad:
            skipped += 1
            continue
        cursor[key] = parsed
    return data, skipped


def lookup(cfg, paths):
    for path in paths:
        cur = cfg
        ok = True
        for part in path.split('.'):
            if isinstance(cur, dict) and part in cur:
                cur = cur[part]
            else:
                ok = False
                break
        if ok and cur not in (None, ''):
            return cur
    return None


def load_config(path):
    if not path or not os.path.exists(path):
        return {}, 0
    with open(path, encoding='utf-8') as handle:
        return parse_toml(handle.read())


def load_json(path):
    try:
        with open(path, encoding='utf-8') as handle:
            return json.load(handle)
    except FileNotFoundError:
        raise TokenError('Token file not found: %s' % path)
    except json.JSONDecodeError:
        raise TokenError('Token file is not JSON: %s' % path)


def save_json(path, doc):
    folder = os.path.dirname(os.path.abspath(path)) or '.'
    fd, tmp = tempfile.mkstemp(dir=folder, prefix='.tokens.', suffix='.tmp')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as handle:
            json.dump(doc, handle, indent=2)
            handle.write('\n')
        if os.path.exists(path):
            os.chmod(tmp, os.stat(path).st_mode & 0o777)
        else:
            os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def find_token_node(doc):
    if isinstance(doc, dict) and 'access_token' in doc:
        return doc
    if isinstance(doc, dict):
        for key in ('token', 'tokens', 'oauth', 'credentials'):
            node = doc.get(key)
            if isinstance(node, dict) and 'access_token' in node:
                return node
    raise TokenError('tokens.json has no access_token')


def parse_time(value):
    if value is None or value == '':
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        num = float(value)
        if num > 10 ** 12:
            num = num / 1000.0
        return num
    if isinstance(value, str):
        text = value.strip()
        if re.match(r'^-?\d+(\.\d+)?$', text):
            return parse_time(float(text))
        if text.endswith('Z'):
            text = text[:-1] + '+00:00'
        try:
            parsed = datetime.fromisoformat(text)
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp()
    return None


def expiry_epoch(node):
    for key in ('expires_at', 'expiry', 'expiresAt'):
        if key in node and node.get(key) not in (None, ''):
            parsed = parse_time(node.get(key))
            if parsed is not None:
                return parsed
    expires_in = node.get('expires_in')
    if expires_in not in (None, ''):
        for key in ('obtained_at', 'issued_at', 'created_at'):
            if key not in node:
                continue
            start = parse_time(node.get(key))
            if start is None:
                continue
            try:
                return start + float(expires_in)
            except (TypeError, ValueError):
                return None
    return None


def needs_refresh(node, now=None, skew=120):
    if now is None:
        now = time.time()
    exp = expiry_epoch(node)
    if exp is None:
        return True
    return now + skew >= exp


def authorization_header(node):
    token = node.get('access_token')
    if not token:
        raise TokenError('tokens.json has no access_token')
    kind = node.get('token_type') or 'Bearer'
    return '%s %s' % (kind, token)


def request_json(url, method='GET', data=None, headers=None, timeout=60):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            body = res.read().decode('utf-8')
            status = getattr(res, 'status', 200)
    except urllib.error.HTTPError as err:
        body = err.read().decode('utf-8', errors='replace')
        status = err.code
    except urllib.error.URLError:
        host = urllib.parse.urlparse(url).netloc or 'the network'
        raise SyncError('Network error talking to %s' % host)
    if not body:
        return status, None, ''
    try:
        return status, json.loads(body), body
    except json.JSONDecodeError:
        return status, None, body


def refresh_access_token(node, cfg, now=None):
    refresh = node.get('refresh_token') or node.get('refreshToken')
    if not refresh:
        raise TokenError('The Deere access token is expired and tokens.json has no refresh_token')
    client_id = lookup(cfg, CLIENT_ID_PATHS)
    client_secret = lookup(cfg, CLIENT_SECRET_PATHS)
    token_url = lookup(cfg, TOKEN_URL_PATHS) or DEFAULT_TOKEN_URL
    if not client_id or not client_secret:
        raise TokenError('config.toml needs client_id and client_secret to refresh the Deere token')
    form = urllib.parse.urlencode({
        'grant_type': 'refresh_token',
        'refresh_token': refresh,
        'client_id': str(client_id),
        'client_secret': str(client_secret),
    }).encode('utf-8')
    status, payload, _text = request_json(str(token_url), method='POST', data=form, headers={
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json',
        'User-Agent': USER_AGENT,
    })
    if status >= 400 or not isinstance(payload, dict) or not payload.get('access_token'):
        raise TokenError('Deere token refresh failed: HTTP %s' % status)
    node['access_token'] = payload['access_token']
    if payload.get('refresh_token'):
        node['refresh_token'] = payload['refresh_token']
    try:
        expires_in = float(payload.get('expires_in') or 3600)
    except (TypeError, ValueError):
        expires_in = 3600
    moment = time.time() if now is None else now
    node['expires_in'] = expires_in
    node['obtained_at'] = moment
    node['expires_at'] = moment + expires_in
    node['token_type'] = payload.get('token_type') or 'Bearer'
    return node


def ensure_access_header(token_path, config_path):
    doc = load_json(token_path)
    node = find_token_node(doc)
    cfg, skipped = load_config(config_path)
    if needs_refresh(node):
        refresh_access_token(node, cfg)
        save_json(token_path, doc)
    return authorization_header(node), cfg, skipped


def fields_url(base, org):
    root = str(base or DEFAULT_BASE_URL).rstrip('/')
    return root + '/organizations/' + urllib.parse.quote(str(org), safe='') + '/fields'


def equipment_url(org, override=''):
    if override:
        return override
    return 'https://equipmentapi.deere.com/isg/equipment?organizationIds=' + urllib.parse.quote(str(org), safe='')


def as_text(value):
    if value is None:
        return ''
    if isinstance(value, dict):
        for key in ('name', 'value', 'title', 'label', 'id'):
            if value.get(key) not in (None, ''):
                return as_text(value.get(key))
        return ''
    if isinstance(value, list):
        return as_text(value[0]) if value else ''
    if isinstance(value, bool):
        return ''
    return str(value).strip()


def as_bool(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value != 0
    if isinstance(value, str):
        return value.strip().lower() in ('true', 'yes', '1', 'y', 'archived')
    return False


def pick_id(raw):
    if not isinstance(raw, dict):
        return ''
    for key in ('id', 'equipmentId', 'machineId', 'assetId', '@id'):
        if raw.get(key) not in (None, ''):
            return as_text(raw.get(key))
    return ''


def first_text(raw, keys):
    for key in keys:
        if not isinstance(raw, dict) or raw.get(key) in (None, ''):
            continue
        text = as_text(raw.get(key))
        if text:
            return text
    return ''


def normalize_field(raw):
    raw = raw if isinstance(raw, dict) else {}
    return {
        'deereId': pick_id(raw),
        'name': first_text(raw, ('name', 'fieldName')),
        'archived': as_bool(raw.get('archived')),
    }


def normalize_equipment(raw):
    raw = raw if isinstance(raw, dict) else {}
    category = first_text(raw, ('category', 'equipmentCategory', 'equipmentCategoryName'))
    type_name = first_text(raw, ('type', 'equipmentType', 'typeName', 'machineType'))
    if not category:
        category = type_name
    row = {
        'deereId': pick_id(raw),
        'principalId': first_text(raw, ('principalId', 'principal_id')),
        'name': first_text(raw, ('name', 'equipmentName')),
        'category': category,
        'type': type_name,
        'model': first_text(raw, ('model', 'model.name')),
        'make': first_text(raw, ('make', 'make.name')),
        'archived': as_bool(raw.get('archived')),
    }
    for key, aliases in (
        ('serial', ('serialNumber', 'serial')),
        ('pin', ('productIdentificationNumber', 'pin', 'PIN')),
        ('vin', ('vin', 'VIN')),
    ):
        identifier = first_text(raw, aliases)
        if identifier:
            row[key] = identifier
    return row


def extract_values(payload):
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if not isinstance(payload, dict):
        return []
    for key in ('values', 'equipment', 'items', 'data', 'results'):
        value = payload.get(key)
        if isinstance(value, list):
            return [item for item in value if isinstance(item, dict)]
    return []


def next_url(payload, current):
    if not isinstance(payload, dict):
        return None
    links = payload.get('links')
    if links is None:
        links = payload.get('Links')
    found = None
    if isinstance(links, dict):
        for key in ('next', 'nextPage'):
            if links.get(key):
                found = links.get(key)
                break
    elif isinstance(links, list):
        for link in links:
            if not isinstance(link, dict):
                continue
            rel = str(link.get('rel') or link.get('Rel') or '').lower()
            if rel in ('next', 'nextpage'):
                found = link.get('uri') or link.get('href') or link.get('url')
                break
    if isinstance(found, dict):
        found = found.get('uri') or found.get('href') or found.get('url')
    if not found:
        return None
    return urllib.parse.urljoin(current, str(found))


def fetch_all(start_url, getter, limit_pages=50):
    url = start_url
    seen = set()
    out = []
    pages = 0
    while url and url not in seen and pages < limit_pages:
        seen.add(url)
        payload = getter(url)
        out.extend(extract_values(payload))
        nxt = next_url(payload, url)
        url = nxt
        pages += 1
    return out


def get_deere(url, auth_header, accepts, timeout=60, sleeper=time.sleep, empty_statuses=()):
    last = ''
    for accept in accepts:
        status, payload, text = request_json(url, headers={
            'Authorization': auth_header,
            'Accept': accept,
            'User-Agent': USER_AGENT,
        }, timeout=timeout)
        if status == 401:
            raise TokenError('Deere returned 401. The token may need a new consent on the box.')
        if status == 406:
            last = text
            continue
        if status == 429:
            sleeper(2)
            status, payload, text = request_json(url, headers={
                'Authorization': auth_header,
                'Accept': accept,
                'User-Agent': USER_AGENT,
            }, timeout=timeout)
        if status in empty_statuses:
            return {'values': []}
        if status >= 400 or payload is None:
            host = urllib.parse.urlparse(url).netloc
            raise SyncError('Deere HTTP %s from %s: %s' % (status, host, redact(text)[:300]))
        return payload
    raise SyncError('Deere rejected the Accept header: %s' % redact(last)[:200])


def engine_hours_url(principal_id):
    return DEFAULT_BASE_URL + '/machines/' + urllib.parse.quote(str(principal_id), safe='') + '/engineHours?lastKnown=true'


def latest_engine_hours(payload):
    """Return the newest timestamped Deere reading, including a reading of zero."""
    if isinstance(payload, dict) and 'values' not in payload:
        readings = [payload]
    else:
        readings = extract_values(payload)
    latest = None
    for record in readings:
        timestamp = first_text(record, ('timestamp', 'reportTime', 'reportDate', 'time', 'measurementTime', 'date'))
        reading = record.get('reading', record.get('engineHours', {}))
        if isinstance(reading, dict):
            timestamp = timestamp or first_text(reading, ('timestamp', 'reportTime', 'time'))
            reading = reading.get('reading', reading)
        if isinstance(reading, dict):
            reading = reading.get('valueAsDouble', reading.get('valueAsInteger', reading.get('value')))
        try:
            when = datetime.fromisoformat(timestamp.replace('Z', '+00:00'))
            hours = float(reading)
        except (TypeError, ValueError):
            continue
        if when.tzinfo is None or not math.isfinite(hours) or hours < 0 or isinstance(reading, bool):
            continue
        if latest is None or when > latest[0]:
            latest = (when, hours)
    if latest is None:
        if readings:
            raise SyncError('Unrecognized engine hours response')
        return {'engineHours': None, 'engineHoursAt': ''}
    return {'engineHours': latest[1], 'engineHoursAt': latest[0].isoformat()}


def post_apps_script(url, payload, timeout=180):
    data = json.dumps(payload).encode('utf-8')
    status, parsed, text = request_json(url, method='POST', data=data, headers={
        'Content-Type': 'text/plain;charset=utf-8',
        'User-Agent': USER_AGENT,
    }, timeout=timeout)
    if not isinstance(parsed, dict):
        raise SyncError(
            'Apps Script did not return JSON (HTTP %s). Deploy the web app as Anyone, anonymous, and use the /exec URL. %s'
            % (status, redact(text)[:180])
        )
    return parsed
