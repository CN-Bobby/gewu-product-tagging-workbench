"""HTTP routes for events."""

from fastapi import APIRouter
import json
from fastapi import Request, HTTPException
from sqlalchemy import select
from .db import DraftEvent, Session, obj

router = APIRouter()


@router.get("/api/agent/sessions/{session_id}/events")
async def agent_events(session_id: str, request: Request, after_sequence: str | None = None):
    """Agent event stream, independent of the draft stream: sequence is the cursor, so a client
    resumes with after_sequence or Last-Event-ID."""
    from fastapi.responses import StreamingResponse
    from .agent import events as agent_store, stream as agent_stream

    if agent_store.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="Agent 会话不存在")
    cursor = agent_stream.resolve_cursor(after_sequence, request.headers.get("last-event-id"))
    return StreamingResponse(
        agent_stream.event_stream(session_id, cursor, disconnected=request.is_disconnected),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/api/drafts/{did}/events")
async def draft_events(did: str, request: Request, after: int = 0):
    import asyncio
    from fastapi.responses import StreamingResponse

    async def events():
        cursor = max(after, int(request.headers.get("last-event-id", "0")))
        while not getattr(request.app.state, "stopping", False) and not await request.is_disconnected():
            with Session() as s:
                items = [
                    obj(x)
                    for x in s.scalars(
                        select(DraftEvent)
                        .where(DraftEvent.dataset_id == did, DraftEvent.id > cursor)
                        .order_by(DraftEvent.id)
                        .limit(200)
                    )
                ]
            for item in items:
                cursor = item["id"]
                yield f"id: {cursor}\ndata: " + json.dumps(item, ensure_ascii=False) + "\n\n"
            if not items:
                yield ": keepalive\n\n"
            await asyncio.sleep(0.5)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
