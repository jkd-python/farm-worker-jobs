import json
import os
import tempfile
import unittest
from datetime import datetime, timezone

import deere_client
import deere_sync
from deere_client import (
    BASE_URL_PATHS,
    CLIENT_ID_PATHS,
    extract_values,
    fetch_all,
    fields_url,
    find_token_node,
    lookup,
    needs_refresh,
    next_url,
    normalize_equipment,
    normalize_field,
    parse_toml,
    redact,
)


FIXTURES = os.path.join(os.path.dirname(__file__), 'fixtures')


class ConfigTests(unittest.TestCase):
    def test_reads_expected_keys_and_keeps_hashes_inside_strings(self):
        text = """
# comment
client_id = "abc"
client_secret = 's3cr"et'
token_url = "https://example.test/token"
note = "keep # this"
scopes = ["ag2", "eq1"]

[oauth]
client_id = "nested-should-lose"

[deere]
base_url = "https://sandboxapi.deere.com/platform"
org_id = 161145
"""
        cfg, skipped = parse_toml(text)
        self.assertEqual(skipped, 0)
        self.assertEqual(lookup(cfg, CLIENT_ID_PATHS), 'abc')
        self.assertEqual(cfg['client_secret'], 's3cr"et')
        self.assertEqual(cfg['note'], 'keep # this')
        self.assertEqual(cfg['scopes'], ['ag2', 'eq1'])
        self.assertEqual(lookup(cfg, BASE_URL_PATHS), 'https://sandboxapi.deere.com/platform')
        self.assertEqual(cfg['deere']['org_id'], 161145)
        self.assertEqual(lookup(cfg, ['oauth.client_id']), 'nested-should-lose')

    def test_skips_a_line_it_cannot_read_without_raising(self):
        cfg, skipped = parse_toml('client_id = "ok"\nweird = { inline = true }\n')
        self.assertEqual(cfg['client_id'], 'ok')
        self.assertEqual(skipped, 1)


class TokenTests(unittest.TestCase):
    def test_nested_token_and_expiry(self):
        doc = {'oauth': {'access_token': 'a', 'refresh_token': 'r', 'expires_at': 1_000}}
        node = find_token_node(doc)
        self.assertTrue(needs_refresh(node, now=2_000))
        self.assertFalse(needs_refresh({'access_token': 'a', 'expires_at': 5_000}, now=1_000))
        self.assertTrue(needs_refresh({'access_token': 'a', 'expires_in': 10, 'obtained_at': 100}, now=111))
        self.assertTrue(needs_refresh({'access_token': 'a'}))
        self.assertFalse(needs_refresh({'access_token': 'a', 'expires_at': '2030-01-01T00:00:00Z'}, now=1_700_000_000))

    def test_redact_hides_token_text(self):
        hidden = redact('access_token=supersecretvalue refresh_token: abcdefghijklmnop')
        self.assertNotIn('supersecretvalue', hidden)
        self.assertNotIn('abcdefghijklmnop', hidden)
        self.assertIn('[redacted]', hidden)


class NormalizeTests(unittest.TestCase):
    def test_fields_fixture_drops_hand_columns_and_follows_the_next_page(self):
        with open(os.path.join(FIXTURES, 'fields.json'), encoding='utf-8') as handle:
            page1 = json.load(handle)
        with open(os.path.join(FIXTURES, 'fields_page2.json'), encoding='utf-8') as handle:
            page2 = json.load(handle)
        pages = {
            'https://example.test/fields': page1,
            page1['links'][1]['uri']: page2,
        }
        rows = fetch_all('https://example.test/fields', pages.get)
        self.assertEqual([row['id'] for row in rows], [
            '090dbefc-7d8f-4cef-b23a-ea073bf6dadc',
            '72afadd8-fd02-4092-b385-b29d4ce122ca',
            'fda45e2a-950f-4c8c-8839-cb0d3cd7f080',
        ])
        normalized = [normalize_field(row) for row in rows]
        self.assertEqual(set(normalized[0]), {'deereId', 'name', 'archived'})
        self.assertEqual(normalized[0]['name'], 'Home Farm - NE Qrtr.')
        self.assertFalse(normalized[0]['archived'])
        self.assertTrue(normalized[1]['archived'])
        self.assertNotIn('notes', normalized[0])

    def test_next_link_does_not_loop_when_it_points_at_itself(self):
        page = {'values': [{'id': 'only'}], 'links': [{'rel': 'nextPage', 'uri': 'https://example.test/self'}]}
        rows = fetch_all('https://example.test/self', lambda url: page)
        self.assertEqual(len(rows), 1)

    def test_equipment_fixture_unwraps_names_and_omits_notes(self):
        with open(os.path.join(FIXTURES, 'equipment.json'), encoding='utf-8') as handle:
            payload = json.load(handle)
        rows = [normalize_equipment(item) for item in extract_values(payload)]
        self.assertEqual(rows[0], {
            'deereId': 'machine-1',
            'principalId': 'principal-1',
            'name': '8420',
            'category': 'Tractor',
            'type': '4WD',
            'model': '',
            'make': '',
            'archived': False,
        })
        self.assertEqual(rows[1]['deereId'], 'implement-9')
        self.assertEqual(rows[1]['name'], '1770 Planter')
        self.assertEqual(rows[1]['category'], 'Planter')
        self.assertEqual(rows[1]['principalId'], 'principal-9')
        self.assertFalse(rows[1]['archived'])
        self.assertNotIn('notes', rows[0])

    def test_equipment_model_and_make_unwrap_names(self):
        for model, make in (({'name': 'S780'}, {'name': 'John Deere'}),
                            ('S780', 'John Deere')):
            row = normalize_equipment({'id': 'm1', 'model': model, 'make': make})
            self.assertEqual(row['model'], 'S780')
            self.assertEqual(row['make'], 'John Deere')

    def test_blank_category_uses_the_type_field(self):
        filled = deere_client.normalize_equipment({
            'id': 'm2',
            'name': '8320',
            'type': {'name': 'Tractor'},
        })
        self.assertEqual(filled['category'], 'Tractor')
        self.assertEqual(filled['type'], 'Tractor')
        empty = deere_client.normalize_equipment({'id': 'm3', 'name': 'Unknown'})
        self.assertEqual(empty['category'], '')
        self.assertEqual(empty['type'], '')

    def test_fields_url_uses_the_configured_base(self):
        self.assertEqual(
            fields_url('https://api.deere.com/platform/', '161145'),
            'https://api.deere.com/platform/organizations/161145/fields',
        )
        self.assertIsNone(next_url({'links': []}, 'https://example.test'))


class SaveTests(unittest.TestCase):
    def test_save_json_keeps_private_mode(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'tokens.json')
            with open(path, 'w', encoding='utf-8') as handle:
                handle.write('{}\n')
            os.chmod(path, 0o600)
            deere_client.save_json(path, {'access_token': 'x', 'nested': {'ok': True}})
            self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
            with open(path, encoding='utf-8') as handle:
                self.assertEqual(json.load(handle)['access_token'], 'x')


class SyncRunTests(unittest.TestCase):
    def test_log_line_starts_with_a_timestamp(self):
        line = deere_sync.format_log('Synced 31 fields', datetime(2026, 12, 1, 18, 4, 5, tzinfo=timezone.utc))
        self.assertTrue(line.startswith('2026-12-01 18:04:05 '))
        self.assertIn('Synced 31 fields', line)

    def test_second_run_skips_when_the_lock_is_held(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'sync.lock')
            first = deere_sync.RunLock(path)
            second = deere_sync.RunLock(path)
            self.assertTrue(first.acquire())
            self.assertFalse(second.acquire())
            first.release()
            self.assertTrue(second.acquire())
            second.release()


class EngineHoursTests(unittest.TestCase):
    def test_read_only_url_and_newest_measurement(self):
        self.assertEqual(deere_client.engine_hours_url('a/b'),
                         'https://sandboxapi.deere.com/platform/machines/a%2Fb/engineHours?lastKnown=true')
        payload = {'values': [
            {'timestamp': '2026-12-01T10:00:00Z', 'reading': {'valueAsDouble': 14.25}},
            {'timestamp': '2026-12-02T10:00:00Z', 'reading': {'valueAsDouble': 0}},
        ]}
        self.assertEqual(deere_client.latest_engine_hours(payload),
                         {'engineHours': 0, 'engineHoursAt': '2026-12-02T10:00:00+00:00'})
        self.assertEqual(deere_client.latest_engine_hours({'values': []}),
                         {'engineHours': None, 'engineHoursAt': ''})


if __name__ == '__main__':
    unittest.main()
