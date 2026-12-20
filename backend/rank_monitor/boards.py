"""Board registration: detect site and node from the URL, resolve the category path.

V2 needs the full category path for ``categoryId`` — a short leaf node silently
returns zero rows. Registration resolves the path through one ``category_search``
call using the node's category name (from the page title or user input). When the
path cannot be confirmed the board is refused instead of silently collecting
nothing.
"""
import re
from urllib.parse import SplitResult, unquote, urlsplit

from .store import DOMAINS, ASIN, clean_text, now, today, valid_day

NODE_IN_PATH = re.compile(r"/(?:zgbs|gp/bestsellers)/([^/]+)/(\d+)(?:/|$)")
MAX_PAGES_DEFAULT = 1


def detect_site(url):
    parts = url if isinstance(url, SplitResult) else urlsplit(url)
    host = (parts.hostname or "").lower()
    for site, domain in DOMAINS.items():
        if host == domain:
            return site
    return None


def detect_node(url):
    path = (url if isinstance(url, SplitResult) else urlsplit(url)).path
    found = NODE_IN_PATH.search(path)
    if found:
        return found.group(2)
    # /gp/bestsellers/<department> without node is a department root, not a leaf
    return None


def parse_board_url(url):
    """Return (site, node, department) or raise ValueError with a readable reason."""
    if not isinstance(url, str) or not url.strip():
        raise ValueError("请填写 Amazon 榜单链接")
    parts = urlsplit(url.strip())
    if parts.scheme != "https":
        raise ValueError("榜单链接必须是 https")
    site = detect_site(parts)
    if site is None:
        raise ValueError("无法从域名识别站点；支持 " + "、".join(DOMAINS))
    node = detect_node(parts)
    if node is None:
        raise ValueError("链接里找不到类目节点；请使用 /zgbs/<部门>/<节点> 形式的榜单链接")
    department = NODE_IN_PATH.search(parts.path).group(1)
    return site, node, department


def category_name_from_url(url):
    """Amazon bestseller URLs look like .../Best-Sellers-Clothing-Shoes-Jewelry-Girls-Tankini-Sets/zgbs/fashion/..."""
    path = urlsplit(url.strip()).path
    match = re.search(r"/(?:Best-Sellers-|Bestsellers-)([^/]+)/", path)
    if not match:
        return None
    name = unquote(match.group(1)).replace("-", " ").strip()
    return name or None


def _structured(payload):
    if isinstance(payload.get("structuredContent"), dict):
        return payload["structuredContent"]
    if "items" in payload:
        return payload
    for part in payload.get("content", []) or []:
        if isinstance(part, dict) and part.get("type") == "text":
            try:
                value = __import__("json").loads(part["text"])
            except (KeyError, ValueError, TypeError):
                continue
            if isinstance(value, dict) and "items" in value:
                return value
    return {}


def resolve_category(client, site, node, keyword):
    """Find the full categoryId path ending at ``node`` through one category_search call."""
    args = {"marketplace": site, "keyword": keyword, "page": {"size": 20}}
    data = _structured(client.call("category_search", args))
    items = data.get("items") or []
    for item in items:
        if not isinstance(item, dict):
            continue
        path = item.get("categoryId")
        if isinstance(path, str) and path.split(":")[-1] == node:
            names = item.get("nodePath") or []
            raw = names[0] if names and isinstance(names[0], str) else (item.get("name") or "")
            label = raw.split(":")[-1].strip() or None
            return path, label
    return None, None


def keyword_candidates(category_name, slug_name):
    """Ordered search keywords: explicit name, then slug leaf suffixes, then full slug."""
    out = []

    def push(value):
        value = clean_text(value)
        if value and value not in out:
            out.append(value)

    push(category_name)
    if slug_name:
        words = slug_name.split()
        for n in (2, 1, 3, 4):
            if len(words) > n:
                push(" ".join(words[-n:]))
        push(slug_name)
    return out


def resolve_board(client, url, title=None, max_pages=None, category_name=None, max_attempts=4):
    """Validate the link and resolve the full category path through category_search.

    V2's category_search is word-sensitive: the whole slug usually matches nothing
    while the leaf name does. Up to ``max_attempts`` keywords are tried (each is a
    paid call), so a board is refused rather than stored with a path that would
    silently return zero rows.
    """
    site, node, department = parse_board_url(url)
    slug = category_name_from_url(url)
    candidates = keyword_candidates(category_name, slug)
    if not candidates:
        raise ValueError("无法从链接推断类目名称；请在名称里填写类目名后再登记。")
    tried = []
    for keyword in candidates[:max(1, int(max_attempts))]:
        tried.append(keyword)
        path, label = resolve_category(client, site, node, keyword)
        if path:
            name = clean_text(title) or label or f"{site} · {node}"
            return {
                "site": site,
                "node": node,
                "path": path,
                "title": name,
                "url": url.strip(),
                "node_label": label or department,
                "max_pages": int(max_pages or MAX_PAGES_DEFAULT),
                "keyword": keyword,
            }
    raise ValueError(f"没有找到节点 {node} 的完整类目路径（尝试关键词：{'、'.join(tried)}）；"
                     "请在名称里填写类目名（如 Tankini Sets）后重试。")


def add_board(db, resolved, start_day=None, interval_days=1, end_day=None):
    """Create or reuse a board and open a tracking period.

    A finished board that is resumed keeps its row and history; only a new period
    is appended. An active period is refused so two schedules cannot overlap.
    """
    start_day = start_day or today()
    if not valid_day(start_day):
        raise ValueError("开始日期应为 YYYY-MM-DD。")
    interval_days = int(interval_days)
    if interval_days < 1:
        raise ValueError("跟踪间隔至少 1 天。")
    if end_day:
        if not valid_day(end_day):
            raise ValueError("截止日期应为 YYYY-MM-DD。")
        if end_day < start_day:
            raise ValueError("截止日期不能早于开始日期。")

    board = db.execute("SELECT * FROM boards WHERE site=? AND node=?",
                       (resolved["site"], resolved["node"])).fetchone()
    if board is not None:
        active = db.execute("SELECT * FROM tracking_periods WHERE board=? AND status='active'",
                            (board["id"],)).fetchone()
        if active is not None:
            raise ValueError("该榜单已在跟踪中；请先结束当前跟踪期。")
        board_id = board["id"]
        db.execute("UPDATE boards SET title=?, path=?, node_label=? WHERE id=?",
                   (resolved["title"], resolved["path"], resolved.get("node_label"), board_id))
        resumed = True
    else:
        order = (db.execute("SELECT COALESCE(MAX(sort_order),0) FROM boards").fetchone()[0] or 0) + 1
        source = "sellersprite_paged" if int(resolved.get("max_pages") or 1) > 1 else "sellersprite"
        board_id = f"{resolved['site']}-{resolved['node']}"
        db.execute("""INSERT INTO boards(id,site,node,path,title,url,source,sort_order,node_label,max_pages,created_at)
                      VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                   (board_id, resolved["site"], resolved["node"], resolved["path"], resolved["title"],
                    resolved["url"], source, order, resolved.get("node_label"),
                    int(resolved.get("max_pages") or 1), now()))
        resumed = False
    cursor = db.execute("""INSERT INTO tracking_periods(board,start_day,interval_days,end_day,status,created_at)
                           VALUES (?,?,?,?,'active',?)""",
                        (board_id, start_day, interval_days, end_day or None, now()))
    return {"board": board_id, "period_id": cursor.lastrowid, "resumed": resumed,
            "start_day": start_day, "interval_days": interval_days, "end_day": end_day or None}


def end_period(db, board_id):
    active = db.execute("SELECT * FROM tracking_periods WHERE board=? AND status='active'",
                        (board_id,)).fetchone()
    if active is None:
        raise ValueError("该榜单没有进行中的跟踪期。")
    db.execute("UPDATE tracking_periods SET status='ended', closed_at=? WHERE id=?", (now(), active["id"]))
    return dict(active)


def list_boards(db):
    rows = db.execute("SELECT * FROM boards ORDER BY sort_order, id").fetchall()
    out = []
    for board in rows:
        item = dict(board)
        period = db.execute("""SELECT * FROM tracking_periods WHERE board=? ORDER BY id DESC LIMIT 1""",
                            (board["id"],)).fetchone()
        item["period"] = dict(period) if period else None
        item["period_count"] = db.execute("SELECT count(*) FROM tracking_periods WHERE board=?",
                                          (board["id"],)).fetchone()[0]
        item["snapshot_count"] = db.execute("SELECT count(*) FROM runs WHERE board=? AND state IN ('ok','partial')",
                                            (board["id"],)).fetchone()[0]
        item["last_day"] = db.execute("SELECT max(day) FROM runs WHERE board=? AND state IN ('ok','partial')",
                                      (board["id"],)).fetchone()[0]
        out.append(item)
    return out


def board_products(db, board_id, day=None):
    """First snapshot's rows, used to describe what the board actually sells."""
    day = day or db.execute("SELECT max(day) FROM runs WHERE board=? AND state IN ('ok','partial')",
                            (board_id,)).fetchone()[0]
    if not day:
        return None
    rows = db.execute("""SELECT title,brand,price,currency,small_rank FROM observations
                         WHERE board=? AND day=? ORDER BY position""", (board_id, day)).fetchall()
    return {"day": day, "rows": [dict(r) for r in rows]}
