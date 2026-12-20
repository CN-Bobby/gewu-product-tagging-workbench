"""Two separately receipted pages in one daily snapshot (100 + 100 rows)."""
import hashlib
import json
import uuid

from . import store
from .collector import (
    TOOL, archive_response, cache_row_images, insert_observations, normalize, options, structured,
)
from .store import atomic_write, clean_text, json_bytes, now, today, valid_day

SOURCE = "sellersprite_paged"
TARGET_ROWS = 200
PAGE_SIZE = 100


def board_config(entry, source, order, site, node, path, title):
    return (f"{site}-{node}", site, node, path, title, entry["url"], source, order)


def pending(db, day=None):
    day = day or today()
    result = []
    for board in db.execute("SELECT * FROM boards WHERE source=? ORDER BY sort_order", (SOURCE,)):
        period = store.active_period(db, board["id"])
        if not period or not store.due_today(period, day):
            continue
        first = db.execute("SELECT * FROM page_runs WHERE board=? AND day=? AND cursor=0",
                           (board["id"], day)).fetchone()
        second = db.execute("SELECT * FROM page_runs WHERE board=? AND day=? AND cursor=100",
                            (board["id"], day)).fetchone()
        if second is not None:
            continue
        if first is None:
            cursor = 0
        elif first["next_cursor"] == 100:
            cursor = 100
        else:
            continue
        result.append({**dict(board), "period_id": period["id"], "cursor": cursor})
    return result


def reserve(db, folder, board_id, cursor, day=None, trigger="schedule"):
    day = day or today()
    db.execute("BEGIN IMMEDIATE")
    board = next((b for b in pending(db, day) if b["id"] == board_id and b["cursor"] == cursor), None)
    if board is None:
        raise ValueError("该页未到采集顺序、当天已登记或已结束返回。")
    ticket, sent, args = uuid.uuid4().hex, now(), options(board, cursor)
    raw = f"raw/{board_id}/{day}/page-{cursor:03}/response.json"
    if cursor == 0:
        db.execute("""INSERT INTO runs(board,day,ticket,state,submitted_at,args,notes,period_id,trigger)
                      VALUES (?,?,?,'reserved',?,?,?,?,?)""",
                   (board_id, day, "daily-" + ticket, sent, json.dumps({"target_rows": TARGET_ROWS}),
                    "等待第 1 页回执。", board["period_id"], trigger))
    db.execute("""INSERT INTO page_runs(board,day,cursor,ticket,state,submitted_at,args,raw_path)
                  VALUES (?,?,?,?,'reserved',?,?,?)""",
               (board_id, day, cursor, ticket, sent, json.dumps(args), raw))
    request = dict(ticket=ticket, board=board_id, day=day, tool=TOOL, args=args,
                   submitted_at=sent, response_path=str(folder / raw))
    atomic_write((folder / raw).with_name("request.json"), json_bytes(request))
    return request


def ingest(db, folder, ticket, payload=None, cache_images=False):
    run = db.execute("SELECT * FROM page_runs WHERE ticket=?", (ticket,)).fetchone()
    if run is None:
        raise ValueError("无对应分页登记。")
    payload, body = archive_response(folder / run["raw_path"], payload)
    if run["state"] != "reserved":
        return dict(run)
    result = structured(payload)
    bill = result.get("billing") or {}
    charged = bill.get("chargedUnits")
    charged = charged if type(charged) is int and charged >= 0 else None
    cursor = run["cursor"]
    window = result.get("page") or {}
    raw_items = result.get("items")
    items = raw_items if isinstance(raw_items, list) else []
    valid = (not payload.get("isError") and isinstance(raw_items, list) and len(items) <= PAGE_SIZE
             and result.get("dataMode") == "NEAR_30_DAYS" and result.get("dataMonth") is None
             and isinstance(window, dict) and window.get("cursor", cursor) == cursor and not window.get("truncated"))
    board = dict(db.execute("SELECT * FROM boards WHERE id=?", (run["board"],)).fetchone())
    rows = [row for pos, item in enumerate(items, cursor + 1)
            if valid and charged is not None and isinstance(item, dict)
            and (row := normalize(item, board, run["day"], pos))]
    follows = (valid and cursor == 0 and len(items) == PAGE_SIZE and charged is not None
               and window.get("hasMore") is True and window.get("nextCursor") == PAGE_SIZE)
    state = "unknown" if charged is None else "failed" if not valid or not rows else (
        "ok" if len(rows) == PAGE_SIZE else "partial")
    notes = f"返回 {len(items)} 行，目标节点核验 {len(rows)} 行。"
    if not valid:
        notes += " 响应窗口、口径或分页深度未通过校验。"
    if state == "unknown":
        notes += " 缺少计费信息，等待核对。"
    if valid and cursor == 0 and charged is not None and not follows:
        notes += (" 来源报告没有下一页。" if window.get("hasMore") is False
                  else " 下一页起点未获确认。")
    if cache_images and rows:
        cache_row_images(folder, rows)
    db.execute("BEGIN IMMEDIATE")
    current = db.execute("SELECT * FROM page_runs WHERE ticket=?", (ticket,)).fetchone()
    if current["state"] != "reserved":
        return dict(current)
    insert_observations(db, rows)
    db.execute("""UPDATE page_runs SET state=?,received_at=?,raw_sha=?,request_id=?,charged=?,remaining=?,
                  input_rows=?,valid_rows=?,next_cursor=?,notes=? WHERE ticket=?""",
               (state, now(), hashlib.sha256(body).hexdigest(), clean_text(bill.get("requestId")), charged,
                bill.get("remainingUnits"), len(items), len(rows), PAGE_SIZE if follows else None, notes, ticket))
    update_daily(db, run["board"], run["day"])
    return dict(db.execute("SELECT * FROM page_runs WHERE ticket=?", (ticket,)).fetchone())


def update_daily(db, board, day):
    pages = db.execute("SELECT * FROM page_runs WHERE board=? AND day=? ORDER BY cursor", (board, day)).fetchall()
    received = [p for p in pages if p["received_at"]]
    valid_rows, distinct_children = db.execute(
        "SELECT count(*),count(DISTINCT asin) FROM observations WHERE board=? AND day=?", (board, day)).fetchone()
    input_rows = sum(p["input_rows"] for p in received)
    charges = [p["charged"] for p in received if p["charged"] is not None]
    complete = valid_rows == distinct_children == TARGET_ROWS and all(p["state"] == "ok" for p in pages)
    state = "ok" if complete else "unknown" if any(p["state"] == "unknown" for p in received) else (
        "partial" if valid_rows or (pages[0]["next_cursor"] and len(received) < 2) else "failed")
    notes = f"已归档 {len(received)} / 2 页，目标节点核验 {valid_rows} / {TARGET_ROWS} 行。"
    if valid_rows != distinct_children:
        notes += f" 有 {valid_rows - distinct_children} 条重复子体。"
    if len(received) < 2 and pages[0]["next_cursor"] is None:
        notes += " " + pages[0]["notes"]
    last = received[-1]
    db.execute("""UPDATE runs SET state=?,received_at=?,charged=?,remaining=?,input_rows=?,notes=?,comparable=?
                  WHERE board=? AND day=?""",
               (state, last["received_at"], sum(charges) if charges else None, last["remaining"], input_rows,
                notes, int(complete), board, day))


def unresolved(db):
    return [dict(row) for row in db.execute(
        "SELECT board,day,cursor,ticket,state,raw_path FROM page_runs WHERE state IN ('reserved','unknown')")]


def recover(db, folder):
    tickets = db.execute("SELECT ticket,raw_path FROM page_runs WHERE state='reserved' AND raw_path IS NOT NULL").fetchall()
    recovered = []
    for row in tickets:
        if (folder / row["raw_path"]).is_file():
            recovered.append(ingest(db, folder, row["ticket"], cache_images=True))
            db.commit()
    return recovered
