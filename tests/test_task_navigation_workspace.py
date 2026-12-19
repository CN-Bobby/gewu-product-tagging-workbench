from backend import amazon_scraper

def test_image_job_workspace_is_persisted_and_exposed(tmp_path, monkeypatch):
    monkeypatch.setattr(amazon_scraper, "runtime_status", lambda: {"available": True, "proxy_count": 0})
    service = amazon_scraper.AmazonScraperService(tmp_path / "jobs", engine=lambda *_: {"status": "ready"})
    monkeypatch.setattr(service, "_dispatch_queued_locked", lambda: None)
    job = service.start("B000000001", workspace_id="project-a")
    assert job["workspace_id"] == "project-a"
    assert service.get(job["id"])["workspace_id"] == "project-a"
    legacy = service._read(job["id"])
    legacy.pop("workspace_id")
    assert service._public(legacy)["workspace_id"] is None

def test_xj_legacy_workspace_is_unlinked():
    from backend.xunlongjue.service import _workspace_from_control
    assert _workspace_from_control({}) is None
    assert _workspace_from_control({"workspace_id": "project-a"}) == "project-a"
