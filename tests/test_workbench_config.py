"""Workbench config file, Reasonix presence detection and single-entry script contract."""
import json
import os
import re
from pathlib import Path

import pytest


@pytest.fixture
def config_file(tmp_path, monkeypatch):
    path = tmp_path / "GeWuWorkbench" / "workbench.json"
    monkeypatch.setenv("GEWU_WORKBENCH_CONFIG", str(path))
    yield path


def test_data_dir_defaults_to_project_local_dev_and_can_be_saved(config_file):
    from backend import workbench_config

    current = str(config_file.parent / "current-storage")
    status = workbench_config.data_dir_status(current)
    assert status["configured"] is False
    assert status["restart_required"] is False

    saved = workbench_config.save_data_dir(str(config_file.parent / "new-data"))
    assert saved["configured"] is True
    assert Path(saved["data_dir"]).name == "new-data"
    assert saved["current_data_dir"] == workbench_config.current_storage()
    assert saved["restart_required"] is True

    on_disk = json.loads(config_file.read_text(encoding="utf-8"))
    assert on_disk["data_dir"] == saved["data_dir"]


def test_data_dir_rejects_relative_and_empty_paths(config_file):
    from backend import workbench_config

    with pytest.raises(ValueError):
        workbench_config.save_data_dir("")
    with pytest.raises(ValueError):
        workbench_config.save_data_dir("relative/path")


def test_reasonix_path_round_trip_and_presence(config_file, tmp_path, monkeypatch):
    from backend import harness, workbench_config

    monkeypatch.delenv("REASONIX_EXE", raising=False)
    fake_exe = tmp_path / "reasonix.exe"
    fake_exe.write_bytes(b"fake")
    saved = workbench_config.save_reasonix_exe(str(fake_exe))
    assert saved["available"] is True
    assert saved["path"] == str(fake_exe)

    cleared = workbench_config.save_reasonix_exe("")
    assert cleared["available"] is False
    assert "reasonix_exe" not in json.loads(config_file.read_text(encoding="utf-8"))


def test_reasonix_path_rejects_missing_file(config_file, tmp_path):
    from backend import workbench_config

    with pytest.raises(ValueError):
        workbench_config.save_reasonix_exe(str(tmp_path / "nope.exe"))


def test_harness_executable_raises_actionable_message_when_missing(monkeypatch, tmp_path):
    from backend import harness

    monkeypatch.setenv("GEWU_WORKBENCH_CONFIG", str(tmp_path / "none.json"))
    monkeypatch.setenv("REASONIX_EXE", str(tmp_path / "missing.exe"))
    monkeypatch.setattr(harness, "ROOT", tmp_path)
    monkeypatch.setattr(harness.shutil, "which", lambda *_: None)
    assert harness.agent_available() is False
    with pytest.raises(RuntimeError, match="总设置"):
        harness.executable()


def test_settings_workbench_http_contract(config_file, tmp_path):
    from fastapi.testclient import TestClient
    from backend.app import app

    with TestClient(app) as client:
        body = client.get("/api/settings/workbench").json()
        assert "data_dir" in body and "agent" in body
        assert body["agent"]["available"] in (True, False)

        fake = tmp_path / "reasonix.exe"
        fake.write_bytes(b"x")
        updated = client.put("/api/settings/workbench/reasonix", json={"path": str(fake)}).json()
        assert updated["available"] is True
        restored = client.put("/api/settings/workbench/reasonix", json={"path": ""}).json()
        assert restored["available"] is False

        bad = client.put("/api/settings/workbench/data-dir", json={"data_dir": "relative"})
        assert bad.status_code == 400


def test_local_dev_script_single_port_single_process_and_auto_open():
    root = Path(__file__).resolve().parents[1]
    script = (root / "scripts" / "local-dev.ps1").read_text(encoding="utf-8")
    assert "$port = 8896" in script
    assert "5174" not in script
    assert "vitePath" in script and "Ensure-FrontendDist" in script  # only a build fallback, not a long-running server
    assert "TAG_FRONTEND_DIST = $distPath" in script
    assert "'-m', 'uvicorn', 'backend.app:app', '--host', '127.0.0.1', '--port'" in script
    assert "--reload" not in script
    assert "if (-not $NoOpen) { Start-Process -FilePath $webUrl" in script
    assert "Get-OwnedListenerPid" in script
