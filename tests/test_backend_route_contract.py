"""Freeze the public API while splitting route modules. Baseline: 0748431."""
import hashlib
import json
import os
from pathlib import Path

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
    assert contract(app) == json.loads(BASELINE.read_text(encoding='utf-8'))


def test_no_duplicate_route_method_pairs():
    from backend.app import app
    seen = set()
    for route in app.routes:
        if isinstance(route, APIRoute):
            for method in route.methods:
                key = (route.path, method)
                assert key not in seen, key
                seen.add(key)


def test_localhost_and_origin_guards():
    from backend.app import app
    client = TestClient(app)
    assert client.get('/api/health', headers={'host': 'evil.example'}).status_code == 403
    assert client.get('/api/health', headers={'origin': 'http://evil.example'}).status_code == 403
    assert client.get('/api/health', headers={'origin': 'http://testserver'}).status_code == 200


if __name__ == '__main__':
    # Explicit isolated storage for generating the original snapshot without starting the app.
    import tempfile
    with tempfile.TemporaryDirectory() as storage:
        os.environ['TAG_STORAGE'] = storage
        os.environ['GEWU_PROFILE'] = 'test'
        os.environ['GEWU_TEST_EXTERNAL_EFFECTS'] = 'offline'
        from backend.app import app
        BASELINE.write_text(json.dumps(contract(app), ensure_ascii=False, sort_keys=True, indent=2) + '\n', encoding='utf-8')
