"""Collection runner: reserve -> one SellerSprite asin_list call -> ingest.

Every paid call is preceded by a reservation, so an interrupted run leaves an
auditable ticket instead of a silent gap. Raw responses are archived by the
collector before parsing.
"""
import json
import traceback
from datetime import datetime

from . import collector, credentials, mcp, paged, store


def client():
    return mcp.McpClient(credentials.mcp_endpoint(), credentials.mcp_headers())


def probe():
    """Free tools/list check: confirms asin_list exists before any paid run."""
    c = client()
    info = c.handshake()
    return {**info, "asin_list": "asin_list" in c.tool_names, "tools": c.tool_names}


def _one_call(c, ticket_entry):
    """Perform exactly one asin_list call with the reserved arguments."""
    payload = c.call(ticket_entry["tool"], ticket_entry["args"])
    return payload


def collect_board(db, folder, board_id, day=None, trigger="schedule", c=None, cache_images=True):
    board = db.execute("SELECT * FROM boards WHERE id=?", (board_id,)).fetchone()
    if board is None:
        raise ValueError("榜单不存在。")
    if board["source"] == store.ARCHIVE_SOURCE:
        raise ValueError("该榜单为归档只读数据，不参与采集。")
    is_paged = board["source"] == paged.SOURCE
    c = c or client()
    results = []
    if is_paged:
        first = paged.reserve(db, folder, board_id, 0, day=day, trigger=trigger)
        db.commit()
        try:
            payload = _one_call(c, first)
        except Exception as exc:  # noqa: BLE001 - record, keep ticket for recover
            _record_failure(db, "page_runs", first["ticket"], exc)
            db.commit()
            return {"ok": False, "error": str(exc), "ticket": first["ticket"]}
        results.append(paged.ingest(db, folder, first["ticket"], payload, cache_images=cache_images))
        db.commit()
        if results[-1].get("next_cursor") == 100:
            second = paged.reserve(db, folder, board_id, 100, day=day, trigger=trigger)
            db.commit()
            try:
                payload = _one_call(c, second)
            except Exception as exc:  # noqa: BLE001
                _record_failure(db, "page_runs", second["ticket"], exc)
                db.commit()
                return {"ok": False, "error": str(exc), "ticket": second["ticket"], "first": results[0]}
            results.append(paged.ingest(db, folder, second["ticket"], payload, cache_images=cache_images))
            db.commit()
    else:
        entry = collector.reserve(db, folder, board_id, day=day, trigger=trigger)
        db.commit()
        try:
            payload = _one_call(c, entry)
        except Exception as exc:  # noqa: BLE001
            _record_failure(db, "runs", entry["ticket"], exc)
            db.commit()
            return {"ok": False, "error": str(exc), "ticket": entry["ticket"]}
        results.append(collector.ingest(db, folder, entry["ticket"], payload, cache_images=cache_images))
        db.commit()
    ok = all(r.get("state") in ("ok", "partial") for r in results)
    return {"ok": ok, "pages": results}


def collect_manual(db, folder, board_id, c=None, cache_images=True):
    """One ad-hoc capture outside the schedule; does not change the grid."""
    board = db.execute("SELECT * FROM boards WHERE id=?", (board_id,)).fetchone()
    if board is None:
        raise ValueError("榜单不存在。")
    if board["source"] == store.ARCHIVE_SOURCE:
        raise ValueError("该榜单为归档只读数据，不参与采集。")
    c = c or client()
    if board["source"] == paged.SOURCE:
        first = paged.reserve(db, folder, board_id, 0, trigger="manual")
        db.commit()
        payload = _one_call(c, first)
        result = paged.ingest(db, folder, first["ticket"], payload, cache_images=cache_images)
        db.commit()
        return {"ok": result.get("state") in ("ok", "partial"), "page": result}
    entry = collector.reserve_manual(db, folder, board_id)
    db.commit()
    payload = _one_call(c, entry)
    result = collector.ingest(db, folder, entry["ticket"], payload, cache_images=cache_images)
    db.commit()
    return {"ok": result.get("state") in ("ok", "partial"), "run": result}


def _record_failure(db, table, ticket, exc):
    db.execute(f"UPDATE {table} SET notes=COALESCE(notes,'') || ? WHERE ticket=?",
               (f" 调用失败：{str(exc)[:300]}", ticket))


def run_due(folder, day=None, dry_run=False):
    """Collect every board that is due today. Returns a per-board report."""
    day = day or store.today()
    report = {"day": day, "boards": [], "errors": []}
    with store.session(folder) as db:
        store.expire_periods(db, day)
        due = collector.pending(db, day) + paged.pending(db, day)
    if dry_run:
        report["boards"] = [{"board": b["id"], "title": b["title"], "source": b["source"]} for b in due]
        report["dry_run"] = True
        return report
    if not due:
        return report
    c = client()
    for board in due:
        try:
            with store.session(folder) as db:
                outcome = collect_board(db, folder, board["id"], day=day, c=c)
            report["boards"].append({"board": board["id"], "title": board["title"], **outcome})
        except Exception as exc:  # noqa: BLE001
            report["errors"].append({"board": board["id"], "error": str(exc),
                                     "trace": traceback.format_exc()[-1500:]})
    report["finished_at"] = datetime.now().isoformat(timespec="seconds")
    return report
