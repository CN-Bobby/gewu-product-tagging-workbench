"""Request tickets, node validation and immutable response archives."""
import hashlib
import json
import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from . import store
from .store import ASIN, DOMAINS, atomic_write, clean_text, json_bytes, now, read_json, today

FIELDS = ["asin", "parent", "title", "brand", "imageUrl", "price", "currency", "bsr", "bsrId",
          "subcategories", "rating", "reviewCount", "availableDate", "sellerNation", "fulfillment",
          "sellerName", "sellerId", "coupon", "primePrice", "monthlySales", "nodeIdPath"]
TOOL = "asin_list"
COLS = """board day position asin parent title brand price currency coupon prime_price list_price
deal_price big_rank big_node small_rank rating rating_count listed seller_country fulfillment seller_name
monthly_sales image_url image_asset image_status""".split()

IMAGE_KINDS = {
    b"\xff\xd8\xff": "jpeg",
    b"\x89PNG\r\n\x1a\n": "png",
    b"GIF87a": "gif",
    b"GIF89a": "gif",
}


def image_kind(body):
    for magic, kind in IMAGE_KINDS.items():
        if body.startswith(magic):
            return kind
    if body[:4] == b"RIFF" and body[8:12] == b"WEBP":
        return "webp"
    if body[4:8] == b"ftyp" and body[8:12] in (b"avif", b"avis"):
        return "avif"
    return None


def options(board, cursor=0):
    """V2 asin_list: flat arguments, full category path (short node returns nothing)."""
    return dict(marketplace=board["site"], categoryId=board["path"], categoryIdExact=True,
                bestSellingVariant=True, orderField="total_units", desc=True,
                page={"cursor": cursor, "size": 100}, includeFields=list(FIELDS))


def pending(db, day=None):
    """Boards whose grid day is today and that have no run yet."""
    day = day or today()
    result = []
    for board in db.execute("SELECT * FROM boards WHERE source NOT IN ('sellersprite_paged', ?) "
                           "ORDER BY sort_order, id", (store.ARCHIVE_SOURCE,)):
        period = store.active_period(db, board["id"])
        if not period or not store.due_today(period, day):
            continue
        if db.execute("SELECT 1 FROM runs WHERE board=? AND day=?", (board["id"], day)).fetchone():
            continue
        result.append({**dict(board), "period_id": period["id"]})
    return result


def reserve(db, folder, board_id, day=None, trigger="schedule"):
    day = day or today()
    db.execute("BEGIN IMMEDIATE")
    board = next((b for b in pending(db, day) if b["id"] == board_id), None)
    if board is None:
        raise ValueError("该榜单当天不在排期内或已登记。")
    ticket, args, sent = uuid.uuid4().hex, options(board), now()
    raw = f"raw/{board_id}/{day}/response.json"
    db.execute("""INSERT INTO runs(board,day,ticket,state,submitted_at,args,raw_path,period_id,trigger)
                  VALUES (?,?,?,'reserved',?,?,?,?,?)""",
               (board_id, day, ticket, sent, json.dumps(args), raw, board["period_id"], trigger))
    entry = dict(ticket=ticket, board=board_id, day=day, tool=TOOL, args=args,
                 submitted_at=sent, response_path=str(folder / raw))
    atomic_write(folder / raw.replace("response.json", "request.json"), json_bytes(entry))
    return entry


def reserve_manual(db, folder, board_id, day=None):
    """Ad-hoc capture outside the grid; still one run per board per day."""
    day = day or today()
    db.execute("BEGIN IMMEDIATE")
    board = db.execute("SELECT * FROM boards WHERE id=?", (board_id,)).fetchone()
    if board is None:
        raise ValueError("榜单不存在。")
    if db.execute("SELECT 1 FROM runs WHERE board=? AND day=?", (board_id, day)).fetchone():
        raise ValueError("该榜单今天已有采集记录。")
    period = store.active_period(db, board_id) or store.latest_period(db, board_id)
    ticket, args, sent = uuid.uuid4().hex, options(board), now()
    raw = f"raw/{board_id}/{day}/response.json"
    db.execute("""INSERT INTO runs(board,day,ticket,state,submitted_at,args,raw_path,period_id,trigger)
                  VALUES (?,?,?,'reserved',?,?,?,?,?)""",
               (board_id, day, ticket, sent, json.dumps(args), raw, period["id"] if period else None, "manual"))
    entry = dict(ticket=ticket, board=board_id, day=day, tool=TOOL, args=args,
                 submitted_at=sent, response_path=str(folder / raw))
    atomic_write(folder / raw.replace("response.json", "request.json"), json_bytes(entry))
    return entry


def number(value):
    return value if type(value) in (float, int) and 0 <= value < 1e14 else None


def rank(value):
    return value if type(value) is int and value > 0 else None


def listing_date(value):
    try:
        return date.fromisoformat(value).isoformat()
    except (TypeError, ValueError):
        return None


def cdn(url):
    if not isinstance(url, str):
        return False
    try:
        p = urlsplit(url)
        host = p.hostname or ""
        return p.scheme == "https" and not p.username and p.port in (None, 443) and (
            host in {"m.media-amazon.com", "images-amazon.com", "images.amazon.com"} or
            host.endswith(".ssl-images-amazon.com") or host.endswith(".media-amazon.com"))
    except ValueError:
        return False


class CDNRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, url):
        if not cdn(url):
            raise ValueError("unsupported image redirect")
        return super().redirect_request(request, response, code, message, headers, url)


def image_file(folder, url):
    if not cdn(url):
        return None
    try:
        opener = build_opener(CDNRedirect())
        with opener.open(Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=7) as response:
            body = response.read(5_000_001)
        if not body or len(body) > 5_000_000:
            return None
        kind = image_kind(body)
        if kind is None:
            return None
        item = f"{hashlib.sha256(body).hexdigest()}.{kind}"
        target = folder / "media" / item
        if not target.exists():
            atomic_write(target, body)
        return item
    except (URLError, OSError, ValueError):
        return None


def cache_assets(folder, urls, workers=8):
    urls = list(dict.fromkeys(url for url in urls if url))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        return dict(zip(urls, pool.map(lambda url: image_file(folder, url), urls)))


def cache_row_images(folder, rows):
    assets = cache_assets(folder, (row["image_url"] for row in rows))
    for row in rows:
        row["image_asset"] = assets.get(row["image_url"])
        if row["image_asset"]:
            row["image_status"] = "已保存"


def retry_images(db, folder, day):
    missing = db.execute("""SELECT DISTINCT image_url FROM observations
                            WHERE day=? AND image_asset IS NULL AND image_url IS NOT NULL""", (day,)).fetchall()
    cached = dict(db.execute("""SELECT image_url,image_asset FROM observations
                               WHERE day=? AND image_asset IS NOT NULL""", (day,)))
    targets = [row[0] for row in missing]
    cached.update(cache_assets(folder, (url for url in targets if url not in cached), workers=4))
    updates = [(cached[url], day, url) for url in targets if cached.get(url)]
    db.executemany("""UPDATE observations SET image_asset=?,image_status='已保存'
                      WHERE day=? AND image_url=? AND image_asset IS NULL""", updates)
    return dict(day=day, recovered_urls=len(updates), missing_urls=len(targets) - len(updates))


def normalize(item, board, day, position):
    asin = item.get("asin") or ""
    title = clean_text(item.get("title"))
    if not isinstance(asin, str) or not ASIN.fullmatch(asin) or not title:
        return None
    sub = [s for s in item.get("subcategories") or []
           if isinstance(s, dict) and str(s.get("code")) == board["node"]]
    path = str(item.get("nodeIdPath") or "")
    if not sub and path.split(":")[-1] != board["node"]:
        return None
    kind = str(item.get("fulfillment") or "").upper()
    seller_type = str(item.get("sellerType") or "").upper()
    seller_name = clean_text(item.get("sellerName"))
    amazon_seller = seller_name and seller_name.casefold() == DOMAINS[board["site"]].removeprefix("www.")
    country = str(item.get("sellerNation") or "").upper()
    parent = item.get("parent") or ""
    url = item.get("imageUrl") if cdn(item.get("imageUrl")) else None
    return dict(board=board["id"], day=day, position=position, asin=asin,
                parent=parent if isinstance(parent, str) and ASIN.fullmatch(parent) else None, title=title,
                brand=clean_text(item.get("brand")), price=number(item.get("price")),
                currency=clean_text(item.get("currency")),
                coupon=item["coupon"] if isinstance(item.get("coupon"), str) and item["coupon"].strip() else None,
                prime_price=number(item.get("primePrice")), list_price=None, deal_price=None,
                big_rank=rank(item.get("bsr")), big_node=clean_text(item.get("bsrId")),
                small_rank=next((rank(s.get("rank")) for s in sub if rank(s.get("rank"))), None),
                rating=number(item.get("rating")), rating_count=number(item.get("reviewCount")),
                listed=listing_date(item.get("availableDate")),
                seller_country=country if re.fullmatch(r"[A-Z]{2}", country) else None,
                fulfillment="AMZ" if seller_type == "AMAZON" or kind == "AMZ" or amazon_seller else (
                    kind if kind in {"FBA", "FBM"} else None),
                seller_name=seller_name, monthly_sales=number(item.get("monthlySales")),
                image_url=url, image_asset=None, image_status="未取得副本" if url else "未返回有效主图")


def archive_response(path, payload):
    payload = read_json(path) if payload is None else payload
    body = json_bytes(payload)
    if path.exists():
        if read_json(path) != payload:
            raise ValueError("原始响应已保存且内容不同。")
        body = path.read_bytes()
    else:
        atomic_write(path, body)
    return payload, body


def insert_observations(db, rows):
    db.executemany(f"INSERT INTO observations({','.join(COLS)}) VALUES ({','.join('?' for _ in COLS)})",
                   [tuple(r.get(col) for col in COLS) for r in rows])


def ingest(db, folder, ticket, payload=None, cache_images=False):
    run = db.execute("SELECT * FROM runs WHERE ticket=?", (ticket,)).fetchone()
    if run is None:
        raise ValueError("无对应请求登记。")
    payload, body = archive_response(folder / run["raw_path"], payload)
    if run["state"] != "reserved":
        return dict(run)
    data = structured(payload)
    bill = data.get("billing") or {}
    charged = bill.get("chargedUnits")
    charged = charged if type(charged) is int and charged >= 0 else None
    items = data.get("items")
    actual = items if isinstance(items, list) else []
    valid = (not payload.get("isError") and isinstance(items, list) and len(items) <= 100 and
             data.get("dataMode") == "NEAR_30_DAYS" and data.get("dataMonth") is None)
    board = dict(db.execute("SELECT * FROM boards WHERE id=?", (run["board"],)).fetchone())
    rows = [row for i, item in enumerate(actual, 1)
            if valid and isinstance(item, dict) and (row := normalize(item, board, run["day"], i))]
    page = data.get("page") or {}
    comparable = bool(rows) and len(rows) == len(actual) and not page.get("truncated") and (
        len(rows) == 100 or page.get("hasMore") is False)
    state = "unknown" if charged is None else "failed" if not rows else "ok" if comparable else "partial"
    if state == "unknown":
        rows = []
    notes = f"返回 {len(actual)} 行，目标节点核验 {len(rows)} 行。"
    if not valid:
        notes += " 数据窗口或响应形状未通过校验。"
    if state == "unknown":
        notes += " 缺少计费回执，等待核对。"
    if rows and cache_images:
        cache_row_images(folder, rows)
    db.execute("BEGIN IMMEDIATE")
    current = db.execute("SELECT * FROM runs WHERE ticket=?", (ticket,)).fetchone()
    if current["state"] != "reserved":
        return dict(current)
    insert_observations(db, rows)
    db.execute("""UPDATE runs SET state=?,received_at=?,raw_sha=?,request_id=?,charged=?,remaining=?,
                   input_rows=?,notes=?,comparable=? WHERE ticket=?""",
               (state, now(), hashlib.sha256(body).hexdigest(), clean_text(bill.get("requestId")), charged,
                bill.get("remainingUnits"), len(actual), notes, int(state == "ok"), ticket))
    return dict(db.execute("SELECT * FROM runs WHERE ticket=?", (ticket,)).fetchone())


def structured(payload):
    from .mcp import structured as unwrap
    return unwrap(payload)


def recover(db, folder):
    """Re-ingest reserved runs whose raw response already exists on disk."""
    tickets = db.execute("SELECT ticket,raw_path FROM runs WHERE state='reserved' AND raw_path IS NOT NULL").fetchall()
    recovered = []
    for row in tickets:
        if (folder / row["raw_path"]).is_file():
            recovered.append(ingest(db, folder, row["ticket"], cache_images=True))
            db.commit()
    return recovered
