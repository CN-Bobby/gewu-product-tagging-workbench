"""HTTP contract for the rank monitor page (server-rendered views inside the workbench)."""
from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response

from . import server as rank_server
from . import service, store

router = APIRouter(prefix="/api/rank-monitor", tags=["Rank Monitor"])

ASSETS = {
    "theme.css": ("theme.css", "text/css; charset=utf-8"),
    "details.js": ("details.js", "text/javascript; charset=utf-8"),
    "forms.js": ("forms.js", "text/javascript; charset=utf-8"),
}
MEDIA_NAME = re.compile(r"[0-9a-f]{64}\.(jpeg|png|gif|webp|avif)")


@router.get("/status")
def get_status():
    return service.status()


@router.get("/page")
def get_page(request: Request):
    params = rank_server.parameters(str(request.url.query))
    try:
        result = rank_server.handle_get(service.root(), params)
    except (ValueError, KeyError):
        raise HTTPException(status_code=400, detail="Invalid filter") from None
    kind = result[0]
    if kind == "redirect":
        return RedirectResponse(result[1], status_code=302)
    if kind == "download":
        _kind, content_type, filename, body = result
        return Response(body, media_type=content_type,
                        headers={"Content-Disposition": f'attachment; filename="{filename}"'})
    return HTMLResponse(result[1], media_type="text/html; charset=utf-8")


async def _form_action(request: Request, action: str):
    body = await request.body()
    if not 0 < len(body) <= 65535:
        raise HTTPException(status_code=400, detail="Invalid form body")
    params = rank_server.parameters(body.decode("utf-8"))
    folder = service.root()
    try:
        with store.session(folder) as db:
            target = rank_server.handle_action(db, folder, action, params)
    except (ValueError, UnicodeError, RuntimeError) as exc:
        target = rank_server.url("boards", notice=str(exc)[:200])
    return RedirectResponse(target, status_code=303)


@router.post("/boards/add")
async def post_boards_add(request: Request):
    return await _form_action(request, "boards/add")


@router.post("/boards/end")
async def post_boards_end(request: Request):
    return await _form_action(request, "boards/end")


@router.post("/boards/collect")
async def post_boards_collect(request: Request):
    return await _form_action(request, "boards/collect")


@router.post("/profile")
async def post_profile(request: Request):
    return await _form_action(request, "profile")


@router.post("/favorite")
async def post_favorite(request: Request):
    return await _form_action(request, "favorite")


@router.get("/assets/{name}")
def get_asset(name: str):
    entry = ASSETS.get(name)
    if not entry:
        raise HTTPException(status_code=404, detail="Not found")
    filename, content_type = entry
    return Response(Path(__file__).with_name(filename).read_bytes(), media_type=content_type)


@router.get("/media/{asset}")
def get_media(asset: str):
    match = MEDIA_NAME.fullmatch(asset)
    if not match:
        raise HTTPException(status_code=404, detail="Not found")
    path = service.root() / "media" / asset
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Not found")
    return Response(path.read_bytes(), media_type=rank_server.MEDIA[match.group(1)])
