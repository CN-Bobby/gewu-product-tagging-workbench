"""Freeze the public API while splitting route modules. Baseline: 0748431."""
import hashlib
import json
import os
from importlib.metadata import version
from pathlib import Path

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

BASELINE = Path(__file__).parent / 'fixtures' / 'backend_api_0748431.json'


def digest(value):
    data = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(data.encode('utf-8')).hexdigest()


def contract(app):
    schema = app.openapi()
    operations = {
        path: {method: {'operation_id': operation['operationId'], 'sha256': digest(operation)}
               for method, operation in methods.items()}
        for path, methods in schema['paths'].items()
    }
    return {'paths': operations, 'components_sha256': digest(schema.get('components', {}))}


def test_public_openapi_matches_original():
    from backend.app import app
    actual = contract(app)
    baseline = json.loads(BASELINE.read_text(encoding='utf-8'))
    # Full schema rendering depends on FastAPI/Pydantic. The locked runtime must
    # match byte-for-byte; other supported versions still check the public surface.
    if tuple(version(name) for name in ('fastapi', 'pydantic', 'starlette')) == ('0.141.1', '2.13.4', '1.6.0'):
        assert actual == baseline
    else:
        def operation_ids(value):
            return {path: {method: operation['operation_id'] for method, operation in methods.items()}
                    for path, methods in value['paths'].items()}
        assert operation_ids(actual) == operation_ids(baseline)


def test_no_duplicate_route_method_pairs():
    from backend.app import app
    seen = set()
    for route in app.routes:
        # FastAPI 0.128+ retains included routers instead of flattening app.routes.
        contexts = route.effective_route_contexts() if hasattr(route, 'effective_route_contexts') else (route,)
        for context in contexts:
            original = getattr(context, 'original_route', context)
            if not isinstance(original, APIRoute):
                continue
            for method in context.methods:
                key = (context.path, method)
                assert key not in seen, key
                seen.add(key)


def test_localhost_and_origin_guards():
    from backend.app import app
    client = TestClient(app)
    assert client.get('/api/health', headers={'host': 'evil.example'}).status_code == 403
    assert client.get('/api/health', headers={'origin': 'http://evil.example'}).status_code == 403
    assert client.get('/api/health', headers={'origin': 'http://testserver'}).status_code == 200


@pytest.mark.parametrize('profile', ['prod', 'dev', 'test'])
def test_lifespan_recovery_and_shutdown_order(monkeypatch, profile):
    import asyncio
    from backend import app as module, runtime_isolation

    calls = []
    monkeypatch.setenv('GEWU_PROFILE', profile)
    def record(owner, name, label=None):
        monkeypatch.setattr(owner, name, lambda: calls.append(label or name))

    record(module, 'init_db')
    record(module.agent_application, 'start', 'agent.start')
    record(module.agent_application, 'shutdown', 'agent.shutdown')
    record(module.jobs, 'recover', 'jobs.recover')
    record(module.batch, 'recover', 'batch.recover')
    record(module.keyword_registry, 'recover', 'keywords.recover')
    record(module.amazon_scraper, 'recover', 'scraper.recover')
    record(module.amazon_reviews, 'recover', 'reviews.recover')
    record(module, 'amazon_voc_recover')
    record(module, 'xunlongjue_start')
    record(module, 'xunlongjue_recover')
    record(module.keyword_runner, 'stop_all', 'keywords.stop')
    record(module.amazon_scraper, 'stop_all', 'scraper.stop')
    record(module.amazon_reviews, 'stop_all', 'reviews.stop')
    record(module, 'amazon_voc_stop_all')
    record(module, 'xunlongjue_stop_all')
    record(runtime_isolation, 'clear_ephemeral_credentials')
    monkeypatch.setattr(module.jobs, 'active', {})
    monkeypatch.setattr(module.jobs, 'chats', {})
    monkeypatch.setattr(module.batch, 'active', {})

    async def run():
        async with module.lifespan(module.app):
            calls.append('serving')

    asyncio.run(run())
    recovery = ['agent.start', 'jobs.recover', 'batch.recover', 'keywords.recover',
                'scraper.recover', 'reviews.recover', 'amazon_voc_recover',
                'xunlongjue_start', 'xunlongjue_recover']
    assert calls == ['init_db', *(recovery if profile == 'prod' else []), 'serving',
                     'agent.shutdown', 'keywords.stop', 'scraper.stop', 'reviews.stop',
                     'amazon_voc_stop_all', 'xunlongjue_stop_all', 'clear_ephemeral_credentials']


if __name__ == '__main__':
    # Explicit isolated storage for generating the original snapshot without starting the app.
    import tempfile
    with tempfile.TemporaryDirectory() as storage:
        os.environ['TAG_STORAGE'] = storage
        os.environ['GEWU_PROFILE'] = 'test'
        os.environ['GEWU_TEST_EXTERNAL_EFFECTS'] = 'offline'
        from backend.app import app
        BASELINE.write_text(json.dumps(contract(app), ensure_ascii=False, sort_keys=True, indent=2) + '\n', encoding='utf-8')
