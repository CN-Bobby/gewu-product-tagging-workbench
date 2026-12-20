"""Import the 2026-12-19 production archive (GitHub backup branch) into the rank monitor.

The archive holds eight production boards and 84 board/day snapshots. It is imported
read-only (source=archive): nothing enters the collection queue and no SellerSprite
call is made. Images are copied from the recorded Amazon URLs into the local media
folder so the pages render offline.
"""
from __future__ import annotations

import csv
import hashlib
import html
import json
from collections import defaultdict
from pathlib import Path

from . import collector, store
from .store import atomic_write, json_bytes, now

ARCHIVE_TITLES = {
    "DE-26911351031": "德国站 · 成人 COS 服",
    "DE-2860618031": "德国站 · 热水袋",
    "UK-26911345031": "英国站 · 成人 COS 服",
    "UK-2826695031": "英国站 · 热水袋",
    "US-115815321011": "Girls’ Tankini Sets",
    "US-1288631011": "Girls’ One-Pieces",
    "US-23709664011": "Girls’ Bikini Sets",
    "US-6259173011": "Girls’ Rash Guard Sets",
}

# Verified full category paths from the released workbench configuration.
ARCHIVE_PATHS = {
    "US-115815321011": "7141123011:7147442011:1040664:3455751:1288632011:6259171011:115815321011",
    "US-23709664011": "7141123011:7147442011:1040664:3455751:1288632011:6259170011:23709664011",
    "US-1288631011": "7141123011:7147442011:1040664:3455751:1288631011",
    "US-6259173011": "7141123011:7147442011:1040664:3455751:23771258011:6259173011",
    "DE-2860618031": "64187031:2860338031:2860613031:2860618031",
    "UK-2826695031": "65801031:2825219031:2826691031:2826695031",
}

BOARD_URLS = {
    "US-115815321011": "https://www.amazon.com/Best-Sellers-Clothing-Shoes-Jewelry-Girls-Tankini-Sets/zgbs/fashion/115815321011",
    "US-23709664011": "https://www.amazon.com/Best-Sellers-Clothing-Shoes-Jewelry-Girls-Bikini-Sets/zgbs/fashion/23709664011",
    "US-1288631011": "https://www.amazon.com/gp/bestsellers/fashion/1288631011",
    "US-6259173011": "https://www.amazon.com/Best-Sellers-Clothing-Shoes-Jewelry-Girls-Rash-Guard-Sets/zgbs/fashion/6259173011",
    "DE-2860618031": "https://www.amazon.de/-/en/gp/bestsellers/drugstore/2860618031",
    "UK-2826695031": "https://www.amazon.co.uk/Best-Sellers-Health-Personal-Care-Hot-Water-Bottles/zgbs/drugstore/2826695031",
    "DE-26911351031": "https://www.amazon.de/gp/bestsellers/toys/26911351031",
    "UK-26911345031": "https://www.amazon.co.uk/gp/bestsellers/kids/26911345031",
}

# Two boards exist only as sanitized exports (no observations in the archive extract).
EXPORT_BOARDS = {
    "US-2420212011": {"title": "Boys' Skiing & Snowboarding Socks", "day": "2026-12-18"},
    "US-3256921011": {"title": "Advent Calendars", "day": "2026-12-19"},
}

def _number(value, kind):
    if value is None or value == "":
        return None
    try:
        return int(value) if kind == "int" else float(value)
    except (TypeError, ValueError):
        return None


def _text(value):
    if value is None:
        return None
    text = html.unescape(str(value)).strip()
    return text or None


def _rows(path):
    with Path(path).open(encoding="utf-8-sig", newline="") as stream:
        yield from csv.DictReader(stream)


def _image_key(url):
    return hashlib.sha256(url.encode("utf-8")).hexdigest()


def import_observations(folder, csv_path, cache_images=True, media_root=None):
    folder = Path(folder)
    rows_by_board = defaultdict(list)
    for raw in _rows(csv_path):
        rows_by_board[raw["board"]].append(raw)
    media_root = Path(media_root) if media_root else folder
    # Download each distinct image URL once (in parallel) before touching the database.
    assets = {}
    if cache_images:
        from concurrent.futures import ThreadPoolExecutor
        urls = list(dict.fromkeys(
            _text(item.get("image_url")) for items in rows_by_board.values() for item in items
            if _text(item.get("image_url"))))
        (media_root / "media").mkdir(parents=True, exist_ok=True)
        with ThreadPoolExecutor(max_workers=16) as pool:
            assets = dict(zip(urls, pool.map(lambda url: collector.image_file(media_root, url), urls)))
        print(f"images: {sum(1 for v in assets.values() if v)} / {len(urls)} cached", flush=True)
    imported = {}
    with store.session(folder) as db:
        for board_id, items in sorted(rows_by_board.items()):
            site, node = board_id.split("-", 1)
            title = ARCHIVE_TITLES.get(board_id) or f"{site} · {node}"
            days = sorted({item["day"] for item in items})
            rows_per_day = max(len([i for i in items if i["day"] == d]) for d in days)
            max_pages = max(1, (rows_per_day + 99) // 100)
            if db.execute("SELECT 1 FROM boards WHERE id=?", (board_id,)).fetchone() is None:
                order = (db.execute("SELECT COALESCE(MAX(sort_order),0) FROM boards").fetchone()[0] or 0) + 1
                db.execute("""INSERT INTO boards(id,site,node,path,title,url,source,sort_order,node_label,max_pages,created_at)
                              VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                           (board_id, site, node, ARCHIVE_PATHS.get(board_id, node), title,
                            BOARD_URLS.get(board_id, f"https://www.amazon.com/zgbs/{node}"),
                            store.ARCHIVE_SOURCE, order, None, max_pages, now()))
            else:
                db.execute("UPDATE boards SET source=?, title=?, max_pages=? WHERE id=?",
                           (store.ARCHIVE_SOURCE, title, max_pages, board_id))
            imported[board_id] = {"days": days, "rows": 0}
            by_day = defaultdict(list)
            for item in items:
                by_day[item["day"]].append(item)
            for day, day_items in sorted(by_day.items()):
                ticket = "archive-" + hashlib.sha256(f"{board_id}|{day}".encode()).hexdigest()[:24]
                raw = f"raw/{board_id}/{day}/response.json"
                payload = {"source": "production-archive-2026-12-19", "board": board_id, "day": day,
                           "items": day_items}
                body = json_bytes(payload)
                if not (folder / raw).is_file():
                    atomic_write(folder / raw, body)
                db.execute("""INSERT INTO runs(board,day,ticket,state,submitted_at,received_at,args,raw_path,
                              raw_sha,request_id,charged,remaining,input_rows,notes,comparable,period_id,trigger)
                              VALUES (?,?,?,'ok',?,?,?,?,?,?,NULL,NULL,?,?,1,NULL,'archive')
                              ON CONFLICT(board,day) DO UPDATE SET state='ok', input_rows=excluded.input_rows,
                              comparable=1, trigger='archive', raw_path=excluded.raw_path,
                              raw_sha=excluded.raw_sha, notes=excluded.notes""",
                           (board_id, day, ticket, now(), now(), "{}", raw,
                            hashlib.sha256(body).hexdigest(), f"archive:{board_id}:{day}",
                            len(day_items), "生产归档数据（2026-12-19 备份分支导入）。"))
                rows = []
                for item in day_items:
                    image_url = _text(item.get("image_url"))
                    asset = assets.get(image_url) if cache_images and image_url else None
                    rows.append(dict(
                        board=board_id, day=day, position=int(item["position"]),
                        asin=item["asin"], parent=_text(item.get("parent")),
                        title=html.unescape(item["title"]), brand=_text(item.get("brand")),
                        price=_number(item.get("price"), "real"),
                        currency=_text(item.get("currency")), coupon=_text(item.get("coupon")),
                        prime_price=_number(item.get("prime_price"), "real"), list_price=None, deal_price=None,
                        big_rank=_number(item.get("big_rank"), "int"), big_node=_text(item.get("big_node")),
                        small_rank=_number(item.get("small_rank"), "int"),
                        rating=_number(item.get("rating"), "real"),
                        rating_count=_number(item.get("rating_count"), "int"),
                        listed=_text(item.get("listed")), seller_country=_text(item.get("seller_country")),
                        fulfillment=_text(item.get("fulfillment")), seller_name=None,
                        monthly_sales=_number(item.get("monthly_sales"), "int"),
                        image_url=image_url, image_asset=asset,
                        image_status="已保存" if asset else ("未取得副本" if image_url else "未返回有效主图")))
                if not cache_images:
                    existing = {r["position"]: r["image_asset"] for r in db.execute(
                        "SELECT position, image_asset FROM observations WHERE board=? AND day=?",
                        (board_id, day))}
                    for row in rows:
                        if row["image_asset"] is None and existing.get(row["position"]):
                            row["image_asset"] = existing[row["position"]]
                            row["image_status"] = "已保存"
                db.execute("DELETE FROM observations WHERE board=? AND day=?", (board_id, day))
                collector.insert_observations(db, rows)
                imported[board_id]["rows"] += len(rows)
    return imported


def import_export(folder, board_id, csv_path, day, title, path_prefix="", cache_images=True, assets=None):
    """Import one sanitized export as a read-only single-day snapshot."""
    folder = Path(folder)
    site, node = board_id.split("-", 1)
    items = list(_rows(csv_path))
    if assets is None:
        assets = {}
        if cache_images:
            from concurrent.futures import ThreadPoolExecutor
            urls = list(dict.fromkeys(_text(item.get("image_url")) for item in items if _text(item.get("image_url"))))
            (folder / "media").mkdir(parents=True, exist_ok=True)
            with ThreadPoolExecutor(max_workers=16) as pool:
                assets = dict(zip(urls, pool.map(lambda url: collector.image_file(folder, url), urls)))
    pages = max(1, (len(items) + 99) // 100)
    with store.session(folder) as db:
        if db.execute("SELECT 1 FROM boards WHERE id=?", (board_id,)).fetchone() is None:
            order = (db.execute("SELECT COALESCE(MAX(sort_order),0) FROM boards").fetchone()[0] or 0) + 1
            db.execute("""INSERT INTO boards(id,site,node,path,title,url,source,sort_order,node_label,max_pages,created_at)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                       (board_id, site, node, path_prefix or node, title,
                        f"https://www.amazon.com/zgbs/{node}", store.ARCHIVE_SOURCE, order, None,
                        pages, now()))
        else:
            db.execute("UPDATE boards SET source=?, title=?, max_pages=? WHERE id=?",
                       (store.ARCHIVE_SOURCE, title, pages, board_id))
        ticket = "archive-" + hashlib.sha256(f"{board_id}|{day}".encode()).hexdigest()[:24]
        raw = f"raw/{board_id}/{day}/response.json"
        payload = {"source": "production-export", "board": board_id, "day": day, "items": items}
        body = json_bytes(payload)
        if not (folder / raw).is_file():
            atomic_write(folder / raw, body)
        db.execute("""INSERT INTO runs(board,day,ticket,state,submitted_at,received_at,args,raw_path,raw_sha,
                      request_id,charged,remaining,input_rows,notes,comparable,period_id,trigger)
                      VALUES (?,?,?,'ok',?,?,?,?,?,?,NULL,NULL,?,?,1,NULL,'archive')
                      ON CONFLICT(board,day) DO UPDATE SET state='ok', input_rows=excluded.input_rows,
                      comparable=1, trigger='archive'""",
                   (board_id, day, ticket, now(), now(), "{}", raw, hashlib.sha256(body).hexdigest(),
                    f"archive:{board_id}:{day}", len(items), "生产导出数据（2026-12-19 备份分支导入）。"))
        rows = []
        for item in items:
            image_url = _text(item.get("image_url"))
            asset = assets.get(image_url) if image_url else None
            sub = item.get("subcategories")
            small = item.get("small_rank") or item.get("small_bsr")
            if not small and sub:
                try:
                    parsed = json.loads(sub)
                    small = next((s.get("rank") for s in parsed if str(s.get("code")) == node), None)
                except (ValueError, TypeError):
                    small = None
            rows.append(dict(
                board=board_id, day=day, position=int(item["position"]), asin=item["asin"],
                parent=_text(item.get("parent")), title=html.unescape(item["title"]), brand=_text(item.get("brand")),
                price=_number(item.get("price"), "real"), currency=_text(item.get("currency")),
                coupon=_text(item.get("coupon")),
                prime_price=_number(item.get("prime_price") or item.get("primePrice"), "real"),
                list_price=None, deal_price=None,
                big_rank=_number(item.get("big_rank") or item.get("bsr"), "int"),
                big_node=_text(item.get("big_node") or item.get("bsrId")),
                small_rank=_number(small, "int"),
                rating=_number(item.get("rating"), "real"),
                rating_count=_number(item.get("rating_count") or item.get("reviewCount"), "int"),
                listed=_text(item.get("listed") or item.get("availableDate")),
                seller_country=_text(item.get("seller_country") or item.get("sellerNation")),
                fulfillment=_text(item.get("fulfillment")), seller_name=None,
                monthly_sales=_number(item.get("monthly_sales") or item.get("monthlySales"), "int"),
                image_url=image_url, image_asset=asset,
                image_status="已保存" if asset else ("未取得副本" if image_url else "未返回有效主图")))
        if not cache_images:
            existing = {r["position"]: r["image_asset"] for r in db.execute(
                "SELECT position, image_asset FROM observations WHERE board=? AND day=?", (board_id, day))}
            for row in rows:
                if row["image_asset"] is None and existing.get(row["position"]):
                    row["image_asset"] = existing[row["position"]]
                    row["image_status"] = "已保存"
        db.execute("DELETE FROM observations WHERE board=? AND day=?", (board_id, day))
        collector.insert_observations(db, rows)
    return {"board": board_id, "day": day, "rows": len(rows)}


def import_all(archive_dir, folder, cache_images=True):
    archive_dir = Path(archive_dir)
    folder = Path(folder)
    result = {"observations": import_observations(
        folder, archive_dir / "production-observations.csv", cache_images=cache_images)}
    exports = {}
    assets = {}
    if cache_images:
        from concurrent.futures import ThreadPoolExecutor
        urls = []
        for board_id in EXPORT_BOARDS:
            for name in sorted(archive_dir.glob(f"export-{board_id}-*.csv")):
                urls.extend(_text(row.get("image_url")) for row in _rows(name))
        urls = list(dict.fromkeys(u for u in urls if u))
        (folder / "media").mkdir(parents=True, exist_ok=True)
        with ThreadPoolExecutor(max_workers=16) as pool:
            assets = dict(zip(urls, pool.map(lambda url: collector.image_file(folder, url), urls)))
        print(f"export images: {sum(1 for v in assets.values() if v)} / {len(urls)} cached", flush=True)
    for board_id, meta in EXPORT_BOARDS.items():
        for name in sorted(archive_dir.glob(f"export-{board_id}-*.csv")):
            day = "-".join(name.stem.rsplit("-", 3)[-3:])
            prefix = ""
            if board_id == "US-3256921011":
                prefix = "1055398:13679381:3256921011"
            exports[f"{board_id}@{day}"] = import_export(folder, board_id, name, day, meta["title"], prefix,
                                                        cache_images=cache_images, assets=assets)
    result["exports"] = exports
    result["periods"] = ensure_periods(folder)
    return result


def ensure_periods(folder):
    """Give every archived board a closed tracking period spanning its snapshot days."""
    folder = Path(folder)
    created = 0
    with store.session(folder) as db:
        for board in db.execute("SELECT id FROM boards WHERE source=?", (store.ARCHIVE_SOURCE,)).fetchall():
            board_id = board["id"]
            first, last = db.execute(
                "SELECT min(day), max(day) FROM runs WHERE board=? AND state IN ('ok','partial')",
                (board_id,)).fetchone()
            if not first:
                continue
            existing = db.execute(
                "SELECT id FROM tracking_periods WHERE board=? AND status='active'", (board_id,)).fetchone()
            if existing or db.execute("SELECT 1 FROM tracking_periods WHERE board=?", (board_id,)).fetchone():
                continue
            db.execute("""INSERT INTO tracking_periods(board,start_day,interval_days,end_day,status,created_at,closed_at,note)
                          VALUES (?,?,?,?,'ended',?,?,?)""",
                       (board_id, first, 1, last, now(), now(), "生产归档数据（2026-12-19 备份导入，只读）。"))
            created += 1
    return created
