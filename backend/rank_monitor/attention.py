"""Read-only daily, weekly and four-week attention summaries.

The statistical rules are kept exactly as the original workbench defined them:
weekly views need at least five complete days per week for the same
representative child ASIN, and a weekly rise needs a median improvement of at
least 3 positions and 20%. On a low-frequency grid those thresholds are simply
not met, and the coverage block says so instead of relaxing the rule.
"""
from collections import defaultdict
from datetime import date, timedelta
from hashlib import sha256
import json
from pathlib import Path
from statistics import median

from . import report, store
from .mcp import structured
from .paged import SOURCE as PAGED_SOURCE
from .store import identity, today

EVENT_LABELS = (
    ("rank_up", "小类 BSR 明显上升"),
    ("rank_down", "小类 BSR 明显回落"),
    ("top20_entry", "进入小类前 20"),
    ("price_change", "售价变化"),
    ("coupon_change", "Coupon 变化"),
    ("prime_change", "Prime 价变化"),
    ("first_seen", "首次入样"),
    ("confirmed_new", "新确认"),
    ("further_rise", "进一步上升"),
    ("exit", "退出关注"),
    ("weekly_up", "最近完成周上涨"),
)
EVENT_LABEL_BY_CODE = dict(EVENT_LABELS)
VERIFIED_STRUCTURE_TAGS = frozenset()


def _parse_day(value, field="as_of"):
    try:
        result = date.fromisoformat(value)
    except (TypeError, ValueError):
        raise ValueError(f"Invalid {field}") from None
    if result.isoformat() != value:
        raise ValueError(f"Invalid {field}")
    return result


def _weeks(as_of, count):
    days_since_sunday = (as_of.weekday() + 1) % 7 or 7
    last_sunday = as_of - timedelta(days=days_since_sunday)
    newest_start = last_sunday - timedelta(days=6)
    return [(newest_start - timedelta(days=7 * (count - 1 - i)),
             last_sunday - timedelta(days=7 * (count - 1 - i))) for i in range(count)]


def _daterange(start, end):
    for offset in range((end - start).days + 1):
        yield (start + timedelta(days=offset)).isoformat()


def _life(db, board):
    start, end = store.period_life(db, board["id"])
    if not start:
        return None, None
    return _parse_day(start, "monitoring start"), (_parse_day(end, "monitoring end") if end else None)


def _in_life(db, board, start, end):
    life_start, life_end = _life(db, board)
    if life_start is None:
        return None, None
    low = max(start, life_start)
    high = min(end, life_end) if life_end else end
    return (low, high) if low <= high else (None, None)


def _board_list(db, site=""):
    rows = db.execute("SELECT id,site,title,source,sort_order FROM boards ORDER BY sort_order,id")
    return [dict(row) for row in rows if not site or row["site"] == site]


def _complete_days(db, board, start, end):
    if start is None or end is None:
        return set()
    return {row[0] for row in db.execute(
        "SELECT day FROM runs WHERE board=? AND day BETWEEN ? AND ? AND state='ok' AND comparable=1",
        (board, start.isoformat(), end.isoformat()))}


def _coverage(db, board, start, end, week_ranges=()):
    low, high = _in_life(db, board, start, end)
    expected = (high - low).days + 1 if low else 0
    available = _complete_days(db, board["id"], low, high)
    if expected == 0:
        life_start, life_end = _life(db, board)
        state = ("not_started" if life_start and end < life_start else
                 "ended" if life_end and start > life_end else "unavailable")
        label = {"not_started": "尚未到监控窗口", "ended": "监控期已结束", "unavailable": "没有监控窗口"}[state]
    elif len(available) == expected:
        state, label = "complete", "覆盖完整"
    elif not available:
        state, label = "insufficient_coverage", "暂无完整可比快照"
    else:
        state, label = "insufficient_coverage", f"覆盖不足（{len(available)}/{expected} 日）"
    weeks = []
    for week_start, week_end in week_ranges:
        wl, wh = _in_life(db, board, week_start, week_end)
        wexpected = (wh - wl).days + 1 if wl else 0
        wd = _complete_days(db, board["id"], wl, wh)
        if not wexpected:
            wstate, wlabel = "outside_lifetime", "不在监控期"
        elif len(wd) == wexpected and len(wd) >= 5:
            wstate, wlabel = "complete", "覆盖完整"
        elif len(wd) < 5:
            wstate, wlabel = "below_threshold", f"覆盖 {len(wd)}/{wexpected} 日，未到每周 5 日门槛"
        else:
            wstate, wlabel = "insufficient_coverage", f"覆盖不足（{len(wd)}/{wexpected} 日）"
        weeks.append(dict(label=f"{week_start.isoformat()}–{week_end.isoformat()}",
                          start=week_start.isoformat(), end=week_end.isoformat(),
                          days_available=len(wd), days_expected=wexpected, state=wstate, state_label=wlabel))
    return dict(board=board["id"], board_title=board["title"], site=board["site"],
                days_available=len(available), days_expected=expected, state=state, state_label=label, weeks=weeks)


def _snapshots(db, boards, start, end):
    result = {board["id"]: defaultdict(dict) for board in boards}
    if not boards or start is None or end is None or start > end:
        return result
    ids = [board["id"] for board in boards]
    marks = ",".join("?" for _ in ids)
    labels = report.label_lookup(db)
    query = report.SELECT + f""" JOIN runs r ON r.board=o.board AND r.day=o.day
        WHERE o.board IN ({marks}) AND o.day BETWEEN ? AND ?
        AND r.state='ok' AND r.comparable=1 ORDER BY o.board,o.day,o.position"""
    for source in db.execute(query, [*ids, start.isoformat(), end.isoformat()]):
        row = report.full_row(source, labels)
        result[row["board"]][row["day"]].setdefault(identity(row), row)
    return result


def _ranked(row):
    return row is not None and type(row.get("small_rank")) is int and row["small_rank"] > 0


def _score_weeks(board, snapshots, ranges):
    daily = snapshots[board["id"]]
    week_maps = [{day: daily.get(day, {}) for day in _daterange(start, end)} for start, end in ranges]
    parents = set().union(*(set(row) for week in week_maps for row in week.values())) if week_maps else set()
    scores = {}
    for parent in parents:
        children = {row["asin"] for week in week_maps for values in week.values()
                    for row in [values.get(parent)] if _ranked(row)}
        eligible = []
        for child in children:
            per_week = []
            for week in week_maps:
                matched = [values[parent] for values in week.values()
                           if parent in values and _ranked(values[parent]) and values[parent]["asin"] == child]
                if len(matched) < 5:
                    break
                per_week.append(matched)
            if len(per_week) == len(week_maps):
                eligible.append((sum(map(len, per_week)), child, per_week))
        if not eligible:
            continue
        _, child, per_week = max(eligible, key=lambda candidate: (candidate[0], candidate[1]))
        ranks = [median(row["small_rank"] for row in week) for week in per_week]
        evidence = [dict(day=row["day"], small_rank=row["small_rank"], price=row.get("price"),
                         currency=row.get("currency"), asin=row["asin"]) for week in per_week for row in week]
        scores[parent] = dict(child=child, week_ranks=ranks, weeks=per_week, evidence=evidence)
    return scores


def _weekly_candidates(board, snapshots, ranges):
    result = {}
    for parent, score in _score_weeks(board, snapshots, ranges).items():
        previous, current = score["week_ranks"]
        gain = previous - current
        percent = (gain / previous * 100) if previous else 0
        if gain < 3 or percent < 20:
            continue
        last = max(score["weeks"][-1], key=lambda row: row["day"])
        item = dict(last)
        item.update(previous_rank=None, events=["最近完成周 BSR 中位数上升"], event_codes=["weekly_up"],
                    reason=(f"同一代表子 ASIN {score['child']} 两周各有至少 5 个完整日；"
                            f"BSR 中位数 {previous:g}→{current:g}，改善 {gain:g} 位（{percent:.1f}%）。"),
                    weekly_previous=previous, weekly_current=current, weekly_gain=gain, weekly_percent=percent,
                    week_ranks=score["week_ranks"], evidence=score["evidence"], confirmed=False)
        result[parent] = item
    return result


def _persistent_candidates(board, snapshots, ranges):
    result = {}
    for parent, score in _score_weeks(board, snapshots, ranges).items():
        ranks = score["week_ranks"]
        changes = [current - previous for previous, current in zip(ranks, ranks[1:])]
        improvements = sum(change < 0 for change in changes)
        if improvements < 2 or any(change > 0 for change in changes):
            continue
        last = max(score["weeks"][-1], key=lambda row: row["day"])
        item = dict(last)
        item.update(previous_rank=None, events=["最近四个已结束周持续改善"], event_codes=["monthly_persistent"],
                    reason=(f"同一代表子 ASIN {score['child']} 四周各有至少 5 个完整日；周 BSR 中位数 "
                            f"{'→'.join(f'{rank:g}' for rank in ranks)}，其中 {improvements} 次改善且无周回落。"),
                    weekly_previous=ranks[-2], weekly_current=ranks[-1], weekly_gain=ranks[-2] - ranks[-1],
                    weekly_percent=((ranks[-2] - ranks[-1]) / ranks[-2] * 100) if ranks[-2] else 0,
                    week_ranks=ranks, evidence=score["evidence"], confirmed=False)
        result[parent] = item
    return result


def _run_ok(db, board, day):
    row = db.execute("SELECT state,comparable FROM runs WHERE board=? AND day=?", (board, day)).fetchone()
    return bool(row and row["state"] == "ok" and row["comparable"] == 1)


def _seen_parents(db, board, before):
    return {row[0] for row in db.execute("""SELECT DISTINCT coalesce(o.parent,o.asin)
        FROM observations o JOIN runs r ON r.board=o.board AND r.day=o.day
        WHERE o.board=? AND o.day<? AND r.state='ok' AND r.comparable=1""", (board, before))}


def _daily_signals(db, board, snapshots, as_of):
    """Compare the two most recent complete snapshots, whatever their spacing.

    The original only compared adjacent calendar days. On a weekly grid there is
    no yesterday, so the previous complete capture is used and the evidence rows
    carry their own dates.
    """
    current_day = as_of.isoformat()
    if not _run_ok(db, board["id"], current_day):
        return {}
    previous_row = db.execute("""SELECT day FROM runs WHERE board=? AND day<? AND state='ok' AND comparable=1
                                 ORDER BY day DESC LIMIT 1""", (board["id"], current_day)).fetchone()
    if not previous_row:
        return {}
    previous_day = previous_row["day"]
    today_rows = snapshots.get(board["id"], {}).get(current_day, {})
    yesterday = snapshots.get(board["id"], {}).get(previous_day, {})
    seen = _seen_parents(db, board["id"], previous_day)
    signals = {}
    for parent, row in today_rows.items():
        old = yesterday.get(parent)
        events = []
        codes = []
        reasons = []
        if old is None:
            if parent not in seen:
                events.append("首次入样")
                codes.append("first_seen")
                reasons.append("来源为当日完整快照，且此前完整快照中未出现该父体。")
            else:
                continue
        elif old["asin"] != row["asin"]:
            continue
        else:
            before, after = old.get("small_rank"), row.get("small_rank")
            if type(before) is int and before > 0 and type(after) is int and after > 0:
                gain = before - after
                percent = gain / before * 100
                if gain >= 3 and percent >= 20:
                    events.append("小类 BSR 明显上升")
                    codes.append("rank_up")
                    reasons.append(f"同一代表子 ASIN 小类 BSR {before}→{after}，改善 {gain} 位（{percent:.1f}%）。")
                elif -gain >= 3 and (-gain) / before >= 0.20:
                    events.append("小类 BSR 明显回落")
                    codes.append("rank_down")
                    reasons.append(f"同一代表子 ASIN 小类 BSR {before}→{after}，回落 {-gain} 位（{(-gain) / before * 100:.1f}%）。")
                if before > 20 >= after:
                    events.append("进入小类前 20")
                    codes.append("top20_entry")
                    reasons.append(f"小类 BSR 从 {before} 进入前 20，当前为 {after}。")
            if old.get("currency") == row.get("currency") and old.get("price") is not None and row.get("price") is not None and old["price"] != row["price"]:
                events.append("售价变化")
                codes.append("price_change")
                reasons.append(f"同币种售价 {old['currency']} {old['price']:g}→{row['price']:g}。")
            if old.get("coupon") != row.get("coupon") and (old.get("coupon") is not None or row.get("coupon") is not None):
                events.append("Coupon 变化")
                codes.append("coupon_change")
                reasons.append("Coupon 原文发生变化。")
            if old.get("prime_price") != row.get("prime_price") and (old.get("prime_price") is not None or row.get("prime_price") is not None):
                events.append("Prime 价变化")
                codes.append("prime_change")
                reasons.append("Prime 价格发生变化。")
        if not codes:
            continue
        item = dict(row)
        evidence = []
        if old:
            evidence.append(dict(day=previous_day, small_rank=old.get("small_rank"), price=old.get("price"),
                                 currency=old.get("currency"), coupon=old.get("coupon"),
                                 prime_price=old.get("prime_price"), asin=old["asin"]))
        evidence.append(dict(day=current_day, small_rank=row.get("small_rank"), price=row.get("price"),
                             currency=row.get("currency"), coupon=row.get("coupon"),
                             prime_price=row.get("prime_price"), asin=row["asin"]))
        item.update(previous_rank=old.get("small_rank") if old else None, events=events, event_codes=codes,
                    reason=" ".join(reasons), weekly_previous=None, weekly_current=None, weekly_gain=None,
                    weekly_percent=None, week_ranks=[], evidence=evidence, confirmed=False)
        signals[parent] = item
    return signals


def _archive_items(path, expected_sha, folder, cursor):
    if not path or not expected_sha or not folder:
        return {}
    root = Path(folder).resolve()
    source = (root / path).resolve()
    if source != root and root not in source.parents:
        return {}
    try:
        body = source.read_bytes()
    except OSError:
        return {}
    if sha256(body).hexdigest() != expected_sha:
        return {}
    try:
        payload = json.loads(body.decode("utf-8-sig"))
        raw_items = structured(payload).get("items")
        if not isinstance(raw_items, list):
            return {}
        parsed = {}
        for offset, item in enumerate(raw_items, 1):
            if not isinstance(item, dict):
                continue
            asin, seller_id = item.get("asin"), item.get("sellerId")
            if isinstance(asin, str) and isinstance(seller_id, str) and seller_id.strip():
                parsed[cursor + offset] = (asin, seller_id.strip())
    except (UnicodeDecodeError, ValueError, TypeError):
        return {}
    return parsed


def _seller_ids(db, board, day, folder):
    metadata = db.execute("SELECT source FROM boards WHERE id=?", (board,)).fetchone()
    if not metadata:
        return {}
    if metadata["source"] == PAGED_SOURCE:
        files = db.execute("""SELECT raw_path,raw_sha,cursor FROM page_runs
            WHERE board=? AND day=? AND state='ok' ORDER BY cursor""", (board, day))
    else:
        files = db.execute("""SELECT raw_path,raw_sha,0 AS cursor FROM runs
            WHERE board=? AND day=? AND state='ok' AND comparable=1""", (board, day))
    result = {}
    for row in files:
        result.update(_archive_items(row["raw_path"], row["raw_sha"], folder, row["cursor"]))
    return result


def _attach_seller(db, item, folder, request_cache=None):
    request_cache = request_cache if request_cache is not None else {}
    cache_key = (item["board"], item["day"])
    if cache_key not in request_cache:
        request_cache[cache_key] = _seller_ids(db, item["board"], item["day"], folder)
    mapping = request_cache[cache_key]
    match = mapping.get(item["position"])
    seller_id = match[1] if match and match[0] == item["asin"] else None
    item["seller_id"] = seller_id
    item["seller_identity"] = f"seller:{seller_id}" if seller_id else None
    return item


def _group(kind, name, board, metadata, rows):
    return dict(kind=kind, name=name, board=board, board_title=metadata["title"],
                site=metadata["site"], count=len(rows), items=rows)


def _groups(items, entity, board_meta, include_price=False):
    result = []
    by_board = defaultdict(list)
    for item in items:
        by_board[item["board"]].append(item)
    for board, rows in by_board.items():
        metadata = board_meta[board]
        if include_price:
            prices = defaultdict(list)
            for item in rows:
                if item.get("price") is not None and item.get("currency"):
                    prices[report.price_band(item["price"], item["currency"])].append(item)
            result.extend(_group("price_band", name, board, metadata, values)
                          for name, values in sorted(prices.items(), key=lambda pair: report.price_band_order(pair[0])))
        buckets = defaultdict(list)
        names = {}
        for item in rows:
            product = identity(item)
            if entity == "link":
                key = ("link", product)
                name = item.get("title") or item["asin"]
            elif entity == "brand":
                name = item.get("brand") or "未识别品牌"
                key = ("brand", name)
            elif item.get("seller_id"):
                name = item.get("seller_name") or item["seller_id"]
                key = ("seller", item["seller_id"])
            else:
                name = "未识别店铺"
                key = ("seller_unknown", product)
            buckets[key].append(item)
            names[key] = name
        for key, values in sorted(buckets.items(), key=lambda pair: (-len(pair[1]), str(pair[0]))):
            result.append(_group(entity, names[key], board, metadata, values))
    return result


def _segments(items, board_meta):
    if not VERIFIED_STRUCTURE_TAGS:
        return []
    by_tag = defaultdict(list)
    for item in items:
        for label in item.get("labels", []):
            if label in VERIFIED_STRUCTURE_TAGS:
                by_tag[item["board"], label].append(item)
    return [_group("structure", label, board, board_meta[board], rows)
            for (board, label), rows in by_tag.items()]


def _confirmed_transitions(db, boards, snapshots, as_of, weekly_now, persistent_now):
    previous_day = as_of - timedelta(days=1)
    weekly_before_ranges = _weeks(previous_day, 2)
    persistent_before_ranges = _weeks(previous_day, 4)
    results = []
    enough_four_weeks = False
    for board in boards:
        bid = board["id"]
        daily = _daily_signals(db, board, snapshots, as_of)
        windows_advanced = (weekly_before_ranges != _weeks(as_of, 2) or
                            persistent_before_ranges != _weeks(as_of, 4))
        if windows_advanced:
            weekly_before = _weekly_candidates(board, snapshots, weekly_before_ranges)
            persistent_before = _persistent_candidates(board, snapshots, persistent_before_ranges)
            before = set(weekly_before) & set(persistent_before)
        else:
            weekly_before = weekly_now[bid]
            persistent_before = persistent_now[bid]
            before = set(weekly_before) & set(persistent_before)
        now_set = set(weekly_now[bid]) & set(persistent_now[bid])
        weekly_scores = _score_weeks(board, snapshots, _weeks(as_of, 2))
        persistent_scores = _score_weeks(board, snapshots, _weeks(as_of, 4))
        today_rows = snapshots[bid].get(as_of.isoformat(), {})
        eligible = {parent for parent in set(weekly_scores) & set(persistent_scores)
                    if parent in today_rows and
                    weekly_scores[parent]["child"] == persistent_scores[parent]["child"] == today_rows[parent]["asin"]}
        counts = [sum(day in snapshots[bid] for day in _daterange(start, end))
                  for start, end in _weeks(as_of, 4)]
        enough_four_weeks = enough_four_weeks or all(count >= 5 for count in counts)
        for parent in now_set & eligible:
            row = today_rows.get(parent)
            if row is None or weekly_now[bid][parent]["asin"] != row["asin"] or persistent_now[bid][parent]["asin"] != row["asin"]:
                continue
            signal = daily.get(parent)
            if parent not in before:
                item = dict(row)
                weekly_item = weekly_now[bid][parent]
                persistent_item = persistent_now[bid][parent]
                item.update(confirmed=True, previous_rank=signal.get("previous_rank") if signal else None,
                            events=[*weekly_item["events"], "新确认"],
                            event_codes=[*weekly_item["event_codes"], "confirmed_new"],
                            reason=persistent_item["reason"] + " 最近两周也达到周上涨门槛；双重确认首次出现在本日数据中。",
                            weekly_previous=weekly_item["weekly_previous"],
                            weekly_current=weekly_item["weekly_current"], weekly_gain=weekly_item["weekly_gain"],
                            weekly_percent=weekly_item["weekly_percent"], week_ranks=persistent_item["week_ranks"],
                            evidence=persistent_item["evidence"] + (
                                signal["evidence"] if signal else [dict(day=as_of.isoformat(),
                                    small_rank=row.get("small_rank"), price=row.get("price"),
                                    currency=row.get("currency"), asin=row["asin"])]))
                results.append(("新确认", item))
            elif signal and "rank_up" in signal["event_codes"]:
                signal["confirmed"] = True
                signal["events"].append("进一步上升")
                signal["event_codes"].append("further_rise")
                results.append(("进一步上升", signal))
        for parent in (before - now_set) & eligible:
            signal = daily.get(parent)
            same_child_before = (parent in weekly_before and parent in persistent_before and
                                 weekly_before[parent]["asin"] == persistent_before[parent]["asin"] == today_rows[parent]["asin"])
            if (same_child_before and signal and "rank_down" in signal["event_codes"] and
                    today_rows[parent]["asin"] == signal["asin"]):
                signal["confirmed"] = False
                signal["events"].append("退出关注")
                signal["event_codes"].append("exit")
                signal["reason"] += " 明确排名回落，因此退出双重确认关注。"
                results.append(("退出", signal))
    return results, enough_four_weeks


def dashboard(db, params, folder=None):
    params = params or {}
    tab = params.get("tab") or "daily"
    if tab not in {"daily", "weekly", "monthly"}:
        raise ValueError("Invalid attention tab")
    default_day = db.execute(
        "SELECT max(day) FROM runs WHERE state IN ('ok','partial')").fetchone()[0]
    as_of = _parse_day(params.get("as_of") or default_day or today())
    site = params.get("site") or ""
    requested_board = params.get("board") or ""
    entity = params.get("entity") or "link"
    event = params.get("event") or ""
    if entity not in {"link", "brand", "seller"}:
        raise ValueError("Invalid attention entity")
    if event and event not in EVENT_LABEL_BY_CODE:
        raise ValueError("Invalid attention event")
    all_boards = _board_list(db, site)
    if requested_board and not any(board["id"] == requested_board for board in all_boards):
        if any(board["id"] == requested_board for board in _board_list(db)):
            requested_board = ""
        else:
            raise ValueError("Invalid attention board")
    boards = [board for board in all_boards if not requested_board or board["id"] == requested_board]
    board_meta = {board["id"]: board for board in boards}
    if tab == "daily":
        period_start, period_end = as_of - timedelta(days=1), as_of
        week_ranges = []
        label = f"{as_of.isoformat()} 日报"
        load_start = as_of - timedelta(days=35)
    else:
        week_ranges = _weeks(as_of, 2 if tab == "weekly" else 4)
        period_start, period_end = week_ranges[0][0], week_ranges[-1][1]
        label = "最近两个已结束自然周" if tab == "weekly" else "最近四个已结束自然周"
        load_start = period_start
    period = dict(start=period_start.isoformat(), end=period_end.isoformat(), label=label)
    coverage = [_coverage(db, board, period_start, period_end, week_ranges) for board in boards]
    snapshots = _snapshots(db, boards, load_start, period_end)
    items = []
    brief = []
    groups = []
    segments = []
    notices = []
    brief_state = "no_signal"
    state = "ready"
    seller_cache = {}
    enough_tab_window = bool(coverage) and any(
        bool(row["weeks"]) and all(week["days_available"] >= 5 and week["days_expected"] > 0
                                   for week in row["weeks"]) for row in coverage)
    if tab == "daily":
        for board in boards:
            signals = _daily_signals(db, board, snapshots, as_of).values()
            for item in signals:
                item["seller_id"] = None
                item["seller_identity"] = None
                items.append(item)
        two_ranges = _weeks(as_of, 2)
        four_ranges = _weeks(as_of, 4)
        weekly_now = {board["id"]: _weekly_candidates(board, snapshots, two_ranges) for board in boards}
        persistent_now = {board["id"]: _persistent_candidates(board, snapshots, four_ranges) for board in boards}
        transitions, enough_four_weeks = _confirmed_transitions(
            db, boards, snapshots, as_of, weekly_now, persistent_now)
        for change, item in transitions:
            item["brief_change"] = change
            item["url"] = item.get("open_url")
            item["current_rank"] = item.get("small_rank")
            item.setdefault("evidence", [])
            brief.append(dict(change=change, title=item.get("title"), board=item["board"],
                              board_title=item["board_title"], site=item["site"], asin=item["asin"],
                              parent=item.get("parent"), current_rank=item.get("current_rank"),
                              previous_rank=item.get("previous_rank"), evidence=item["evidence"],
                              url=item.get("url"), reason=item.get("reason"), event_codes=item.get("event_codes", [])))
        if event:
            items = [item for item in items if event in item["event_codes"]]
            brief = [entry for entry in brief if event in entry["event_codes"]]
        today_ready = any(_run_ok(db, board["id"], as_of.isoformat()) for board in boards)
        previous_ready = any(
            db.execute("SELECT 1 FROM runs WHERE board=? AND day<? AND state='ok' AND comparable=1",
                       (board["id"], as_of.isoformat())).fetchone() for board in boards)
        if as_of >= _parse_day(today()) and not today_ready:
            brief_state = "not_settled"
            notices.append("基准日快照尚未结算；不会把缺采或换子体解释为竞品走弱。")
        elif not (today_ready and previous_ready) or not enough_four_weeks:
            brief_state = "insufficient_coverage"
            notices.append("双重确认需要最近完成周上涨和最近四周持续证据；当前覆盖未达到对应观察门槛。")
        elif not brief:
            brief_state = "no_signal"
            notices.append("当前覆盖已达到观察门槛，但没有新确认、进一步上升或明确转弱的退出信号。")
        if not today_ready:
            notices.append("选定基准日没有完整可比快照；日报事件为空。")
    elif tab == "weekly":
        for board in boards:
            items.extend(_weekly_candidates(board, snapshots, week_ranges).values())
        if not items:
            notices.append("最近两个已结束自然周没有达标候选；每周需同一代表子 ASIN 各有至少 5 个完整日，"
                           "且 BSR 中位数改善至少 3 位和 20%。")
            state = "no_signal" if enough_tab_window else "insufficient_coverage"
        for item in items:
            _attach_seller(db, item, folder, seller_cache)
        groups = _groups(items, entity, board_meta)
    else:
        weekly_latest = _weeks(as_of, 2)
        for board in boards:
            persistent = _persistent_candidates(board, snapshots, week_ranges)
            weekly = _weekly_candidates(board, snapshots, weekly_latest)
            for parent, item in persistent.items():
                item["confirmed"] = parent in weekly
                if item["confirmed"]:
                    item["events"].append("最近完成周上涨确认")
                    item["event_codes"].append("weekly_up")
                items.append(item)
        if not items:
            notices.append("最近四个已结束自然周没有持续候选；每周需同一代表子 ASIN 至少 5 个完整日，"
                           "周中位数至少两次改善且无周回落。")
            state = "no_signal" if enough_tab_window else "insufficient_coverage"
        for item in items:
            _attach_seller(db, item, folder, seller_cache)
        groups = _groups(items, entity, board_meta, include_price=True)
        segments = _segments(items, board_meta)
        if not segments:
            notices.append("暂无已复核的结构标签，未按普通收藏或任意手工标签分组。")
    return dict(tab=tab, as_of=as_of.isoformat(), site=site, board=requested_board, entity=entity, event=event,
                boards=[dict(id=board["id"], site=board["site"], title=board["title"]) for board in all_boards],
                coverage=coverage, period=period, items=items, brief=brief, brief_state=brief_state,
                state=brief_state if tab == "daily" else state,
                event_options=[dict(code=code, label=label) for code, label in EVENT_LABELS],
                groups=groups, segments=segments, notices=notices)
