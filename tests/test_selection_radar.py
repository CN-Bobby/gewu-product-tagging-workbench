"""Selection radar API + background cruise contract tests (offline)."""
import json
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import app
from datetime import datetime as _dt

from backend.selection_radar import cruise, service


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(service, 'root', lambda: (tmp_path / 'selection-radar').resolve())
    (tmp_path / 'selection-radar' / 'data').mkdir(parents=True)
    with TestClient(app) as test_client:
        yield test_client


def test_status_reports_global_pool_and_missing_credentials(client):
    body = client.get('/api/selection-radar/status').json()
    assert body['clean_count'] == 0
    assert body['pending_review'] == 0
    assert body['cruise']['credentials_ready'] is False
    assert body['cruise']['sorftime_paused'] is True


def test_decisions_persist_server_side_and_sync_engine_shape(client):
    saved = client.put('/api/selection-radar/decisions/B000000001',
                       json={'decision': 'go', 'note': '测试立项'}).json()
    assert saved['decisions']['B000000001']['decision'] == 'go'
    assert saved['go_asins'] == ['B000000001']
    assert saved['decisions']['B000000001']['note'] == '测试立项'

    killed = client.put('/api/selection-radar/decisions/B000000002',
                        json={'decision': 'kill', 'note': '不入池'}).json()
    assert killed['kill_asins'] == ['B000000002']
    assert killed['killed_asins'] == ['B000000002']

    cleared = client.delete('/api/selection-radar/decisions/B000000001').json()
    assert 'B000000001' not in cleared['decisions']
    assert cleared['go_asins'] == []

    on_disk = json.loads((service.decisions_path()).read_text(encoding='utf-8'))
    assert on_disk['decisions']['B000000002']['decision'] == 'kill'


def test_decision_document_put_merges_blacklist_and_months(client):
    body = {
        'decisions': {'B000000003': {'decision': 'watch', 'note': '看看', 'updatedAt': '2026-12-19T00:00:00Z'}},
        'category_blacklist': [{'category_key': 'leaf:123', 'category_blacklisted': True}],
        'target_months': [9, 10, 11, 12],
    }
    saved = client.put('/api/selection-radar/decisions', json=body).json()
    assert saved['watch_asins'] == ['B000000003']
    assert saved['target_months'] == [9, 10, 11, 12]
    assert saved['category_blacklist'][0]['category_key'] == 'leaf:123'

    blocked = client.put('/api/selection-radar/category-blacklist',
                         json={'category_key': 'leaf:456', 'blacklisted': True}).json()
    keys = [item['category_key'] for item in blocked['category_blacklist']]
    assert 'leaf:456' in keys
    assert 'leaf:123' in keys


def test_report_serves_bridge_with_server_decisions(client):
    report = service.report_path()
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_text('<html><body><div id="app"></div>'
                      '<script>window.__WORKBENCH_DATA__ = {"meta":{}};</script>'
                      '</body></html>', encoding='utf-8')
    client.put('/api/selection-radar/decisions/B000000004',
               json={'decision': 'kill', 'note': '已毙'})
    response = client.get('/api/selection-radar/report')
    assert response.status_code == 200
    assert 'window.__WORKBENCH_DATA__' in response.text
    assert 'B000000004' in response.text
    assert '/api/selection-radar/decisions' in response.text
    assert response.text.index('/api/selection-radar/decisions') < response.text.index('window.__WORKBENCH_DATA__')


def test_cruise_run_respects_credentials_and_dry_run(client, monkeypatch):
    calls = []
    monkeypatch.setattr(service, 'run_engine',
                        lambda mode, extra_args=None, timeout=900.0: calls.append((mode, extra_args)) or {'ok': True, 'returncode': 0, 'result': {'mode': mode}})
    missing = client.post('/api/selection-radar/cruise/run/weekly-scan', json={}).json()
    assert missing['skipped'] is True
    assert missing['reason'] == 'credentials_missing'
    assert calls == []

    monkeypatch.setattr(cruise, '_credentials_ready', lambda: (True, ''))
    ok = client.post('/api/selection-radar/cruise/run/daily-enrich',
                     json={'daily_target': 2, 'dry_run': True}).json()
    assert calls == [('daily-enrich', ['--dry-run', '--daily-target', '2'])]
    assert ok['ok'] is True

    status = client.get('/api/selection-radar/cruise/status').json()
    assert status['runs']['daily-enrich']['source'] == 'manual'


def test_cruise_schedule_runs_once_per_period(tmp_path, monkeypatch):
    monkeypatch.setattr(service, 'root', lambda: (tmp_path / 'selection-radar').resolve())
    (tmp_path / 'selection-radar' / 'data').mkdir(parents=True)
    ran = []

    def fake_run(mode, extra_args=None, source='manual'):
        ran.append((mode, source))
        now = cruise.datetime.now()
        state = cruise._read_state()
        state.setdefault('runs', {})[mode] = {'period': cruise._period_key(mode, now), 'source': source,
                                              'ok': True, 'at': now.isoformat(timespec='seconds')}
        cruise._write_state(state)
        return {'ok': True}

    monkeypatch.setattr(cruise, 'run_mode', fake_run)
    monkeypatch.setattr(cruise, '_config', lambda: {})
    monday_0531 = _dt(2026, 12, 21, 5, 31)  # Monday 05:31 -> daily-enrich due
    monkeypatch.setattr(cruise, 'datetime', type('DT', (), {
        'now': staticmethod(lambda: monday_0531), 'isoformat': staticmethod(lambda *a, **k: monday_0531.isoformat(*a, **k)),
    }))
    cruise._tick()
    cruise._tick()
    assert ran == [('daily-enrich', 'schedule')]
    # 05:51 is past go-tracker's 05:50 slot, same day: it runs once
    later = _dt(2026, 12, 21, 5, 51)
    monkeypatch.setattr(cruise, 'datetime', type('DT', (), {
        'now': staticmethod(lambda: later), 'isoformat': staticmethod(lambda *a, **k: later.isoformat(*a, **k)),
    }))
    cruise._tick()
    assert ran == [('daily-enrich', 'schedule'), ('go-tracker', 'schedule')]
    # next day runs again
    tuesday = _dt(2026, 12, 22, 5, 31)
    monkeypatch.setattr(cruise, 'datetime', type('DT', (), {
        'now': staticmethod(lambda: tuesday), 'isoformat': staticmethod(lambda *a, **k: tuesday.isoformat(*a, **k)),
    }))
    cruise._tick()
    assert ran.count(('daily-enrich', 'schedule')) == 2
