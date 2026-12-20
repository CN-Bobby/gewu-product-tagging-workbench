"""Application composition, request policy and lifecycle for the local workbench."""

import json
import os
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlparse
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from sqlalchemy import select
from .db import ROOT, Session, Dataset, init_db
from . import draft, jobs, batch, amazon_scraper, agent_application, external_effects

# Existing integrations import these service modules from backend.app.
from . import importer, text_facts, worksheet_query
from .keyword_research import registry as keyword_registry, runner as keyword_runner
from .amazon_reviews import service as amazon_reviews
from .amazon_voc.router import (
    router as amazon_voc_router,
    recover as amazon_voc_recover,
    stop_all as amazon_voc_stop_all,
)
from .product_archive import router as product_archive_router
from .selection_radar.router import router as selection_radar_router
from .selection_radar import cruise as selection_radar_cruise
from .rank_monitor.router import router as rank_monitor_router
from .rank_monitor import service as rank_monitor_service
from .amazon_scraper_http import (
    AmazonRequestBodyTooLarge,
    InvalidAmazonContentLength,
    buffer_amazon_request_body,
)
from .xunlongjue import (
    start as xunlongjue_start,
    recover as xunlongjue_recover,
    stop_all as xunlongjue_stop_all,
)
from .build_info import VERSION
from .model_settings import SettingsInUse
from .runtime_isolation import CredentialUnavailable
from .agent_http import router as agent_router
from .keyword_research.routes import router as keyword_router
from .xunlongjue import router as xunlongjue_router
from . import runtime_http, amazon_http, projects_http, datasets_http, drafts_http, events_http

# Public import compatibility for existing clients.
from .runtime_http import health
from .events_http import agent_events

AMAZON_REQUEST_BODY_LIMIT = 256 * 1024


@asynccontextmanager
async def lifespan(app):
    app.state.stopping = False
    init_db()
    # DEV and TEST permit external calls by default. Persisted queued/interrupted tasks must still
    # never resume merely because one of these environments restarted.
    # Persisted work is recovered only by the real production profile. Test harnesses may
    # explicitly exercise mocked provider paths, but that must never trigger queued-job recovery.
    if external_effects.profile() == "prod":
        agent_application.start()
        jobs.recover()
        batch.recover()
        keyword_registry.recover()
        amazon_scraper.recover()
        amazon_reviews.recover()
        amazon_voc_recover()
        xunlongjue_start()
        xunlongjue_recover()
    selection_radar_cruise.start()
    rank_monitor_service.start_scheduler()
    with Session() as s:
        ids = list(s.scalars(select(Dataset.id)))
    for did in ids:
        draft.migrate(did)
    yield
    # Interactive sessions first: closing them stops a turn from starting work while the rest of
    # the application is already going away. Each close is a normal stop, not a forced teardown.
    agent_application.shutdown()
    for rid in list(jobs.active):
        jobs.stop_run(rid)
    for did in list(jobs.chats):
        jobs.stop_chat(did)
    for jid in list(batch.active):
        batch.stop(jid)
    keyword_runner.stop_all()
    amazon_scraper.stop_all()
    amazon_reviews.stop_all()
    amazon_voc_stop_all()
    xunlongjue_stop_all()
    selection_radar_cruise.stop_all()
    rank_monitor_service.stop_scheduler()
    from .runtime_isolation import clear_ephemeral_credentials

    clear_ephemeral_credentials()


app = FastAPI(title="商品特征工程工作台", version=VERSION, lifespan=lifespan)


def _external_service_for_request(method: str, path: str, body: bytes = b"") -> str | None:
    """Classify writes that may start a paid or external task; previews and cancellation stay local."""
    if method not in {"POST", "PUT", "PATCH"}:
        return None
    path = path.rstrip("/") or "/"
    if path.startswith("/api/agent/sessions"):
        if path.endswith(("/cancel", "/stop")):
            return None
        return "model_api"
    if path.startswith("/api/amazon-scraper/jobs"):
        return None if path.endswith("/cancel") else "amazon_collection"
    if path.startswith("/api/amazon-reviews/jobs"):
        return None if path.endswith("/cancel") else "amazon_reviews_or_translation"
    if path.startswith("/api/amazon-reviews/from-product-archive/"):
        return "amazon_reviews_or_translation"
    if path.startswith("/api/amazon-voc/"):
        if path.endswith("/cancel") or (method == "PATCH" and "/events/" in path):
            return None
        if path.endswith("/projects") and method == "POST":
            return None
        return "amazon_voc_model"
    if path.startswith("/api/keyword-research/"):
        if path.endswith(("/plan", "/runs", "/queue/continue")) or (
            method == "POST" and path.endswith("/queue")
        ):
            return "keyword_mcp_and_model"
    if path.startswith("/api/xunlongjue/"):
        if path.endswith(("/runs", "/runs/bulk")) or path.endswith("/resume"):
            return "sorftime_mcp_and_model"
    if path.startswith("/api/selection-radar/cruise/run/"):
        mode = path.rsplit("/", 1)[-1]
        if mode in ("weekly-scan", "daily-enrich"):
            return "sorftime_mcp_and_model"
    if path in ("/api/rank-monitor/boards/add", "/api/rank-monitor/boards/collect"):
        return "mcp"
    if path.startswith("/api/drafts/"):
        if path.endswith("/knowledge"):
            return "external_research"
        if any(
            path.endswith(suffix)
            for suffix in ("/fields/suggest", "/profile/observe", "/text-records/extract")
        ):
            return "model_api_or_mcp"
        if "/source-label-drafts/" in path and path.endswith(("/analyze", "/expand")):
            return "model_api"
        if "/jobs/" in path and path.endswith("/repair"):
            return "model_api"
        if "/repair-scopes/" in path and path.endswith("/propose"):
            return "model_api"
        if path.endswith("/templates/copy"):
            try:
                payload = json.loads(body or b"{}")
            except (json.JSONDecodeError, UnicodeDecodeError):
                payload = {}
            if payload.get("execute"):
                return "model_api"
    if path.startswith("/api/jobs/") and path.endswith("/resume"):
        return "model_api"
    if path.startswith("/api/datasets/") and path.endswith("/images"):
        return "amazon_collection"
    if path.startswith("/api/runs/") and path.endswith("/resume"):
        return "model_api"
    return None


@app.middleware("http")
async def localhost(request: Request, call_next):
    host = request.url.hostname
    if host not in ("127.0.0.1", "localhost", "testserver"):
        return JSONResponse({"detail": "本工具仅用于本机"}, status_code=403)
    origin = request.headers.get("origin")
    if origin and urlparse(origin).netloc != request.headers.get("host"):
        return JSONResponse({"detail": "不接受跨站请求"}, status_code=403)
    request_body = await request.body() if request.url.path.endswith("/templates/copy") else b""
    service_name = _external_service_for_request(request.method, request.url.path, request_body)
    if service_name:
        try:
            external_effects.assert_allowed(service_name)
        except external_effects.ExternalEffectsDisabled as exc:
            return JSONResponse({"detail": {"code": exc.code, "message": str(exc)}}, status_code=403)
    if request.method == "POST" and request.url.path.startswith("/api/amazon-scraper/"):
        try:
            await buffer_amazon_request_body(request, AMAZON_REQUEST_BODY_LIMIT)
        except InvalidAmazonContentLength:
            return JSONResponse({"detail": "请求大小无效"}, status_code=400)
        except AmazonRequestBodyTooLarge:
            return JSONResponse({"detail": "Amazon 请求内容过大：最多 256 KiB"}, status_code=413)
    return await call_next(request)


@app.exception_handler(ValueError)
async def value_error(request, e):
    return JSONResponse({"detail": str(e)}, status_code=400)


# Both of these are ValueErrors raised by the settings layer, so they are registered explicitly to
# carry a machine-readable code. A refusal is a conflict, not a malformed request: the request was
# well formed, the moment was not.
@app.exception_handler(SettingsInUse)
async def settings_in_use(request, e):
    return JSONResponse({"detail": {"code": "settings_in_use", "message": str(e)}}, status_code=409)


@app.exception_handler(CredentialUnavailable)
async def credential_unavailable(request, e):
    return JSONResponse({"detail": {"code": "credential_unavailable", "message": str(e)}}, status_code=400)


@app.exception_handler(external_effects.ExternalEffectsDisabled)
async def external_effects_disabled(request, e):
    return JSONResponse({"detail": {"code": e.code, "message": str(e)}}, status_code=403)


@app.exception_handler(ValidationError)
async def validation_error(request, e):
    return JSONResponse({"detail": str(e)}, status_code=422)


app.include_router(amazon_voc_router)
app.include_router(product_archive_router)
app.include_router(selection_radar_router)
app.include_router(rank_monitor_router)
for domain_router in (
    runtime_http.router,
    amazon_http.router,
    projects_http.router,
    datasets_http.router,
    drafts_http.router,
    agent_router,
    keyword_router,
    xunlongjue_router,
    events_http.router,
):
    app.include_router(domain_router)

dist = Path(os.environ.get("TAG_FRONTEND_DIST", ROOT / "frontend" / "dist"))
if dist.exists():
    app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
