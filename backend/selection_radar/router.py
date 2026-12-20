"""HTTP contract for the global selection radar page."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from fastapi.responses import HTMLResponse

from . import cruise, service

router = APIRouter(prefix="/api/selection-radar", tags=["Selection Radar"])


def _run(call):
    try:
        return call()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@router.get("/status")
def get_status():
    return service.status()


@router.get("/report")
def get_report():
    html = service.report_html_for_web()
    if html is None:
        raise HTTPException(status_code=404, detail="选品工作台尚未生成，请先重新生成")
    return HTMLResponse(html, media_type="text/html; charset=utf-8")


@router.post("/rebuild")
def post_rebuild():
    result = _run(service.rebuild_report)
    return {"ok": bool(result.get("ok")), **result}


@router.get("/decisions")
def get_decisions():
    return service.read_decisions()


@router.put("/decisions")
def put_decisions(body: dict):
    return _run(lambda: service.save_decision_document(body))


@router.put("/decisions/{asin}")
def put_decision(asin: str, body: dict):
    body = body or {}
    return _run(lambda: service.update_decision(asin, body.get("decision"), body.get("note") or ""))


@router.delete("/decisions/{asin}")
def delete_decision(asin: str):
    return _run(lambda: service.update_decision(asin, None))


@router.put("/category-blacklist")
def put_category_blacklist(body: dict):
    body = body or {}
    key = str(body.get("category_key") or "").strip()
    if not key:
        raise HTTPException(status_code=400, detail="缺少品类键")
    return _run(lambda: service.update_category_blacklist(key, bool(body.get("blacklisted", True)),
                                                          body.get("note") or ""))


@router.get("/cruise/status")
def get_cruise_status():
    return cruise.status()


@router.post("/cruise/run/{mode}")
def post_cruise_run(mode: str, body: dict | None = None):
    body = body or {}
    extra = []
    if body.get("dry_run"):
        extra.append("--dry-run")
    if body.get("daily_target") is not None:
        extra.extend(["--daily-target", str(int(body["daily_target"]))])
    return _run(lambda: cruise.run_mode(mode, extra_args=extra or None, source="manual"))
