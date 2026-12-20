"""Read models for the dashboard, saved views and a reusable pivot."""
from collections import defaultdict
from datetime import date, timedelta
from itertools import groupby
from statistics import median

from . import store
from .paged import SOURCE as PAGED_SOURCE
from .store import identity, product_url, today

DIMENSIONS = {"date": "采集日", "board_title": "榜单", "brand": "品牌", "seller_country": "卖家所属地",
              "fulfillment": "销售形式", "listed_month": "上架月份", "small_bucket": "小类 BSR 区间",
              "price_bucket": "价格带", "tag": "手工标签"}
MEASURES = {"parents": "去重父体数", "rows": "展示行数", "top30": "小类 BSR ≤ 30 父体数",
            "median_rank": "小类 BSR 中位数"}


def bucket(value):
    if value is None:
        return "待核"
    return next((name for end, name in [(10, "1–10"), (20, "11–20"), (30, "21–30"), (50, "31–50"),
                                        (100, "51–100")] if value <= end), "101+")


def price_band(value, currency, usd_step=5):
    if value is None or not currency:
        return "待核"
    cut = {"USD": usd_step, "GBP": 5, "EUR": 5, "JPY": 3000}.get(currency, 50)
    step = int(value // cut)
    return f"{currency} {step * cut}–{(step + 1) * cut - 0.01:g}"


def price_band_order(value):
    currency, _, limits = value.partition(" ")
    return (not limits, currency, float(limits.split("–", 1)[0]) if limits else 0)


def full_row(row, labels):
    r = dict(row)
    r["open_url"] = product_url(r["site"], r["asin"])
    r["labels"] = labels.get((r["site"], identity(r)), [])
    r["small_bucket"] = bucket(r["small_rank"])
    r["listed_month"] = r["listed"][:7] if r["listed"] else "待核"
    r["price_bucket"] = price_band(r["price"], r["currency"])
    return r


def label_lookup(db):
    out = defaultdict(list)
    for row in db.execute("SELECT * FROM labels ORDER BY label"):
        out[(row["site"], row["identity"])].append(row["label"])
    return out


def distinct_products(records):
    unique = {}
    for row in records:
        unique.setdefault((row["board"], row["day"], identity(row)), row)
    return list(unique.values())


SELECT = """SELECT o.*, b.site,b.source,b.title AS board_title,b.node,b.url AS board_url
            FROM observations o JOIN boards b ON b.id=o.board"""


def add_rank_trends(db, records):
    """Mark each snapshot using only grid days inside the board's tracking periods.

    A "day process" requires consecutive captures, so it only applies to daily
    boards; for a weekly grid the same check would compare 7-day steps and is
    therefore skipped rather than mislabelled.
    """
    boards = defaultdict(list)
    for row in records:
        if row["source"] in ("sellersprite", PAGED_SOURCE, store.ARCHIVE_SOURCE):
            boards[row["board"]].append(row)
    for board, target in boards.items():
        period = store.latest_period(db, board)
        if not period or int(period["interval_days"]) != 1:
            continue
        first = date.fromisoformat(period["start_day"])
        target_by_day = defaultdict(dict)
        for row in target:
            target_by_day[row["day"]][identity(row)] = row
        observations = db.execute("""
            SELECT o.day,o.asin,o.parent,o.small_rank FROM observations o
            JOIN runs r ON r.board=o.board AND r.day=o.day
            WHERE o.board=? AND o.day BETWEEN ? AND ? AND r.state='ok' AND r.comparable=1
            ORDER BY o.day,o.position
        """, (board, period["start_day"], max(target_by_day)))
        previous = {}
        for offset, (day, observed) in enumerate(groupby(observations, key=lambda r: r["day"])):
            if day != (first + timedelta(days=offset)).isoformat():
                break
            representatives = {}
            for row in observed:
                representatives.setdefault(identity(row), row)
            current = {}
            for key, row in representatives.items():
                rank = row["small_rank"]
                if not rank:
                    continue
                if offset == 0:
                    current[key] = (row["asin"], rank, rank, 0)
                    continue
                prior = previous.get(key)
                if prior is None or row["asin"] != prior[0] or rank > prior[2]:
                    continue
                rises = prior[3] + (rank < prior[2])
                current[key] = (row["asin"], prior[1], rank, rises)
                record = target_by_day[day].get(key)
                if record is not None and rises >= 2:
                    record["rank_trend"] = "逐日上升" if rises == offset else "持续提升"
                    record["trend_start_rank"] = prior[1]
            previous = current


def changed(db, entries, board, day):
    before = db.execute(
        "SELECT day,comparable FROM runs WHERE board=? AND day<? AND state IN ('ok','partial') ORDER BY day DESC LIMIT 1",
        (board, day)).fetchone()
    active = db.execute("SELECT comparable FROM runs WHERE board=? AND day=?", (board, day)).fetchone()
    baseline = (db.execute(SELECT + " WHERE o.board=? AND o.day=? ORDER BY o.position",
                           (board, before["day"])).fetchall() if before else [])
    previous = {}
    for row in baseline:
        previous.setdefault(identity(row), row)
    seen = {identity(row) for row in db.execute("SELECT parent,asin FROM observations WHERE board=? AND day<?",
                                                (board, day))}
    live = {identity(r) for r in entries}
    for row in entries:
        ident = identity(row)
        old = previous.get(ident)
        row.update(previous_day=before["day"] if before else None, change="基线", small_delta=None, big_delta=None)
        if not before:
            continue
        if old is None:
            row["change"] = "回归样本" if ident in seen and before["comparable"] else (
                "首次观察" if ident not in seen else "上期样本不完整")
            continue
        if old["asin"] != row["asin"]:
            row["change"] = "代表子体变化"
            continue
        if row["small_rank"] and old["small_rank"]:
            row["small_delta"] = old["small_rank"] - row["small_rank"]
        if row["big_node"] and row["big_node"] == old["big_node"] and row["big_rank"] and old["big_rank"]:
            row["big_delta"] = old["big_rank"] - row["big_rank"]
        d = row["small_delta"]
        row["change"] = "上升" if d and d > 0 else "下降" if d and d < 0 else "持平" if d == 0 else "排名待核"
    missing = []
    if active and active["comparable"]:
        missing = [dict(old, change="本次未见", previous_day=old["day"], small_delta=None, big_delta=None,
                        open_url=product_url(old["site"], old["asin"]))
                   for ident, old in previous.items() if ident not in live]
    return entries, missing


def rows(db, filters, with_changes=True, with_trends=True):
    listed_from = filters.get("listed_from") or ""
    listed_to = filters.get("listed_to") or ""
    for bound in (listed_from, listed_to):
        if bound and date.fromisoformat(bound + "-01").isoformat()[:7] != bound:
            raise ValueError("Invalid listing month")
    if listed_from and listed_to and listed_from > listed_to:
        raise ValueError("Listing start month must precede the end month")
    where = []
    args = []
    for key, col in (("board", "o.board"), ("day", "o.day"), ("from", "o.day"), ("to", "o.day")):
        if filters.get(key):
            op = ">=" if key == "from" else "<=" if key == "to" else "="
            where.append(f"{col}{op}?")
            args.append(filters[key])
    if not filters.get("board"):
        if filters.get("source") == "sellersprite":
            where.append("b.source='sellersprite'")
        else:
            where.append("b.source IN ('sellersprite',?,?)")
            args.extend((PAGED_SOURCE, store.ARCHIVE_SOURCE))
    text = SELECT + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY o.day DESC,o.board,o.position"
    lookup = label_lookup(db)
    records = distinct_products(full_row(r, lookup) for r in db.execute(text, args))
    if with_trends:
        add_rank_trends(db, records)
    missing = []
    if with_changes and filters.get("board") and filters.get("day"):
        records, missing = changed(db, records, filters["board"], filters["day"])
        missing = [full_row(row, lookup) for row in missing]
    q = filters.get("q", "").strip().casefold()
    trend = filters.get("trend")
    if trend not in (None, "", "improving", "strict"):
        raise ValueError("Invalid rank trend")

    def match(r):
        if trend and (not r.get("rank_trend") or (trend == "strict" and r["rank_trend"] != "逐日上升")):
            return False
        if q and q not in " ".join(str(r.get(k) or "") for k in ("title", "brand", "asin", "parent")).casefold():
            return False
        month = r["listed_month"]
        if (listed_from or listed_to) and (not r["listed"] or (listed_from and month < listed_from)
                                           or (listed_to and month > listed_to)):
            return False
        selected_band = filters.get("price_bucket")
        if selected_band and selected_band != r["price_bucket"]:
            if r["currency"] != "USD" or selected_band != price_band(r["price"], "USD", usd_step=20):
                return False
        return all(not filters.get(k) or (filters[k] in r["labels"] if k == "tag" else (r.get(k) or "待核") == filters[k])
                   for k in ("brand", "seller_country", "fulfillment", "listed_month", "small_bucket", "change", "tag"))
    return [r for r in records if match(r)], [r for r in missing if match(r)]


def summary(db, day=None):
    day = day or today()
    cards = []
    for board in db.execute("SELECT * FROM boards ORDER BY sort_order"):
        b = dict(board)
        r = db.execute("""SELECT r.*,count(o.asin) AS valid_rows,count(DISTINCT coalesce(o.parent,o.asin)) AS parents,
                          count(o.small_rank) AS small_count,count(o.price) AS priced,count(o.image_asset) AS images
                          FROM runs r LEFT JOIN observations o ON o.board=r.board AND o.day=r.day
                          WHERE r.board=? AND r.day=? GROUP BY r.ticket""", (b["id"], day)).fetchone()
        last = db.execute("SELECT max(day) FROM runs WHERE board=? AND state IN ('ok','partial')", (b["id"],)).fetchone()[0]
        period = store.latest_period(db, b["id"])
        cards.append(dict(b, run=dict(r) if r else None, last=last, period=period,
                          next_due=store.next_due_day(period)))
    dates = sorted({r[0] for r in db.execute(
        "SELECT DISTINCT day FROM runs WHERE state IN ('ok','partial')")}, reverse=True)
    adjusted = False
    if day not in dates and dates:
        day = dates[0]
        adjusted = True
        cards = []
        for board in db.execute("SELECT * FROM boards ORDER BY sort_order"):
            b = dict(board)
            r = db.execute("""SELECT r.*,count(o.asin) AS valid_rows,count(DISTINCT coalesce(o.parent,o.asin)) AS parents,
                              count(o.small_rank) AS small_count,count(o.price) AS priced,count(o.image_asset) AS images
                              FROM runs r LEFT JOIN observations o ON o.board=r.board AND o.day=r.day
                              WHERE r.board=? AND r.day=? GROUP BY r.ticket""", (b["id"], day)).fetchone()
            last = db.execute("SELECT max(day) FROM runs WHERE board=? AND state IN ('ok','partial')",
                              (b["id"],)).fetchone()[0]
            period = store.latest_period(db, b["id"])
            cards.append(dict(b, run=dict(r) if r else None, last=last, period=period,
                              next_due=store.next_due_day(period)))
    return dict(day=day, today=today(), day_adjusted=adjusted, boards=cards, dates=dates,
                dimensions=DIMENSIONS, measures=MEASURES)


def history(db, board, asin):
    ref = db.execute("""SELECT o.parent,o.asin,b.site FROM observations o JOIN boards b ON b.id=o.board
                        WHERE o.board=? AND (o.asin=? OR o.parent=?) ORDER BY o.day DESC LIMIT 1""",
                     (board, asin, asin)).fetchone()
    if not ref:
        return []
    lookup = label_lookup(db)
    records = distinct_products(full_row(row, lookup) for row in db.execute(
        SELECT + " WHERE o.board=? AND coalesce(o.parent,o.asin)=? ORDER BY o.day,o.position",
        (board, identity(ref))))
    add_rank_trends(db, records)
    return records


def audit(db, source=None):
    where = " WHERE b.source=?" if source else ""
    args = (source,) if source else ()
    runs = [dict(r) for r in db.execute("SELECT r.*,b.title,b.source FROM runs r JOIN boards b ON b.id=r.board"
                                        + where + " ORDER BY r.day DESC,r.received_at DESC,r.submitted_at DESC", args)]
    pages = [dict(r) for r in db.execute("SELECT r.*,b.title FROM page_runs r JOIN boards b ON b.id=r.board"
                                         + where + " ORDER BY r.day DESC,r.received_at DESC,r.submitted_at DESC", args)]
    setup_where = " WHERE node IN (SELECT node FROM boards WHERE source=?)" if source else ""
    setup = [dict(r) for r in db.execute("SELECT * FROM setup_receipts" + setup_where + " ORDER BY received_at,request_id", args)]
    return dict(runs=runs, pages=pages, setup=setup,
                usage=sum(r["charged"] or 0 for r in runs if r["state"] != "reference"),
                setup_usage=sum(r["charged"] or 0 for r in setup))


def pivot(db, filters, row_keys, column, measure):
    if not 1 <= len(row_keys) <= 2 or any(k not in DIMENSIONS for k in row_keys) or column not in DIMENSIONS or measure not in MEASURES:
        raise ValueError("请选择有效的透视维度和指标。")
    records, _ = rows(db, filters, with_changes=False, with_trends=False)
    by = defaultdict(list)

    def values(item, key):
        if key == "tag":
            return item["labels"] or ["未标注"]
        if key == "date":
            return [item["day"]]
        return [item.get(key) or "待核"]

    for item in records:
        keys = [()]
        for field in row_keys:
            keys = [(*partial, value) for partial in keys for value in values(item, field)]
        for key in keys:
            for col in values(item, column):
                by[key, col].append(item)
    labels = sorted({key[0] for key in by}, key=lambda values: tuple(
        price_band_order(value) if field == "price_bucket" else value for field, value in zip(row_keys, values)))
    columns = sorted({key[1] for key in by}, key=price_band_order if column == "price_bucket" else None)

    def stat(items):
        if measure == "rows":
            return len(items)
        unique = {}
        for item in sorted(items, key=lambda r: r["position"]):
            if item["parent"]:
                unique.setdefault((item["site"], item["board"], item["day"], item["parent"]), item)
        if measure == "parents":
            return len(unique)
        ranks = [r["small_rank"] for r in unique.values() if r["small_rank"] is not None]
        if measure == "top30":
            return sum(rank <= 30 for rank in ranks)
        return median(ranks) if ranks else None
    return dict(headings=[DIMENSIONS[k] for k in row_keys], columns=columns,
                rows=[dict(label=key, values=[stat(by.get((key, col), [])) for col in columns]) for key in labels])
