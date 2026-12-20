"""Server-rendered views for the rank monitor, mounted in the Gewu workbench iframe."""

import csv
import hashlib
import io
import json
import re
from collections import Counter
from html import escape
from pathlib import Path
from urllib.parse import parse_qs, urlencode

from . import attention as attention_mod
from . import boards as boards_mod
from . import report, runner, scheduler, store
from .store import ASIN, DOMAINS, json_bytes, meta, now

PREFIX = "/api/rank-monitor"
NAV = {"today": "监控总览", "details": "榜单明细", "attention": "关注工作台",
       "history": "商品历史", "pivot": "自选透视", "audit": "采集账本", "boards": "榜单管理"}
STATES = {"ok": "已入库", "partial": "部分有效", "failed": "采集失败", "unknown": "扣费待核",
          "reserved": "已登记", "reference": "原榜参考"}
FILTERS = {"q": "商品、品牌或 ASIN", "board": "榜单", "day": "快照日期", "from": "起始日", "to": "截止日",
           "brand": "品牌", "fulfillment": "销售形式", "seller_country": "卖家所属地",
           "listed_month": "上架月份", "listed_from": "起始上架月", "listed_to": "截止上架月",
           "small_bucket": "小类 BSR", "price_bucket": "价格带",
           "change": "样本变化", "tag": "商品收藏或标签"}
FIELDS = {
    "day": "采集日", "board_title": "榜单", "position": "样本位次", "title": "商品",
    "parent": "父体 ASIN", "asin": "代表子体 ASIN", "small_rank": "小类 BSR", "rank_trend": "日过程",
    "big_rank": "大类 BSR",
    "change": "变化", "small_delta": "小类 BSR 升降", "big_delta": "大类 BSR 升降",
    "price": "售价", "currency": "币种", "coupon": "Coupon 原文", "prime_price": "Prime 价",
    "list_price": "原价（未采集）", "deal_price": "Deal（未采集）", "brand": "品牌",
    "listed": "上架时间", "seller_country": "卖家所属地", "fulfillment": "销售形式",
    "seller_name": "Buy Box 卖家", "monthly_sales": "估算月销量", "rating": "评分",
    "rating_count": "评分人数", "image_status": "主图状态", "open_url": "商品链接", "labels": "手工标签",
}
MEDIA = {"jpeg": "image/jpeg", "png": "image/png", "gif": "image/gif", "webp": "image/webp", "avif": "image/avif"}
GRID_FIELDS = {key: label for key, label in FIELDS.items()
               if key not in {"board_title", "open_url", "image_status", "labels"}}
GRID_FIELDS["favorite"] = "收藏"
DETAIL_PARAMS = set(FILTERS) | {"columns", "sort", "trend"}


def h(value):
    return escape(str(value), quote=True) if value is not None else "—"


def url(view="", **values):
    return PREFIX + "/page?" + urlencode({"view": view, **{k: v for k, v in values.items() if v}})



def link(label, target, kind=""):
    return f'<a class="{kind}" href="{h(target)}">{h(label)}</a>'


def external(label, target):
    return f'<a href="{h(target)}" target="_blank" rel="noopener noreferrer">{h(label)}</a>'


def hidden(values):
    return "".join(f'<input type="hidden" name="{h(k)}" value="{h(v)}">' for k, v in values.items() if v)


def select(name, title, options, selected="", default="全部"):
    entries = ([("", default)] if default else []) + list(options)
    markup = "".join(f'<option value="{h(key)}"{" selected" if key == selected else ""}>{h(label)}</option>'
                     for key, label in entries)
    return f'<label>{h(title)}<select name="{h(name)}">{markup}</select></label>'


def table(headers, records, empty="当前范围内没有记录。", controls=None):
    head = ("".join(controls) if controls is not None else
            "".join(f'<th scope="col">{h(label)}</th>' for label in headers))
    rows = "".join("<tr>" + "".join(f"<td>{cell}</td>" for cell in record) + "</tr>" for record in records)
    if not rows:
        rows = f'<tr><td class="empty" colspan="{len(headers)}">{h(empty)}</td></tr>'
    return f'<div class="table"><table><thead><tr>{head}</tr></thead><tbody>{rows}</tbody></table></div>'


def layout(view, body):
    navigation = "".join(link(title, url(key), "selected" if key == view else "") for key, title in NAV.items())
    has_images = view in {"details", "history", "attention", "today", "boards"}
    script = f'<script src="{PREFIX}/assets/details.js" defer></script><script src="{PREFIX}/assets/forms.js" defer></script>'
    preview = '''<dialog id="image-preview" aria-label="商品主图">
      <div class="image-preview-content">
        <form method="dialog"><button class="subtle" autofocus>关闭</button></form>
        <img alt="">
      </div>
    </dialog>''' if has_images else ""
    return f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>{h(NAV[view])} | 榜单监控</title><link rel="stylesheet" href="{PREFIX}/assets/theme.css">{script}
    </head><body><aside><div class="brand">榜单<br>监控工作台</div><div class="env">工作台 · 榜单监控</div>
    <nav aria-label="工作台">{navigation}</nav></aside><main><h1>{h(NAV[view])}</h1>{body}</main>{preview}</body></html>"""


def overview(db, params, folder):
    data = report.summary(db, params.get("day"))
    picker = select("day", "快照日期", [(d, d) for d in data["dates"]], data["day"], "今天")
    out = f'<form class="filters">{hidden({"view":"today"})}{picker}<button>查看</button></form>'
    if data.get("day_adjusted"):
        out += f'<p class="muted">所选日期没有快照，已显示最近快照日 {h(data["day"])}。</p>'
    out += '<section class="cards" aria-label="榜单覆盖">'
    for board in data["boards"]:
        run = board["run"] or {}
        status = STATES.get(run.get("state"), "当天无快照")
        count = run.get("valid_rows", 0)
        target = 100 * max(1, int(board.get("max_pages") or 1))
        snapshot_day = data["day"] if run else (board["last"] or data["day"])
        content = link("查看快照", url("details", board=board["id"], day=snapshot_day), "button")
        if board["last"] and board["last"] != data["day"]:
            content += link("最近快照", url("details", board=board["id"], day=board["last"]))
        period = board.get("period") or {}
        if period:
            deadline = period.get("end_day") or "不设截止"
            period_line = (f'{h(period.get("start_day"))} 起 · 每 {h(period.get("interval_days"))} 天'
                           f' · 截止 {h(deadline)} · {h(period.get("status"))}')
        else:
            period_line = "尚未设置跟踪期"
        next_due = board.get("next_due") or "—"
        out += f"""<article><header><span class="muted">{h(board["site"])} · {h(board["node"])}</span>
        <span class="status">{h(status)}</span></header><h2>{h(board["title"])}</h2>
        <div class="metric">{count}<small> / {target} 有效行</small></div>
        <dl><div><dt>去重商品</dt><dd>{h(run.get("parents"))}</dd></div>
        <div><dt>小类 BSR</dt><dd>{h(run.get("small_count"))}</dd></div>
        <div><dt>带售价</dt><dd>{h(run.get("priced"))}</dd></div>
        <div><dt>本地主图</dt><dd>{h(run.get("images"))}</dd></div>
        <div><dt>实扣</dt><dd>{h(run.get("charged"))}</dd></div></dl>
        <p class="muted">跟踪期：{period_line}<br>下次计划：{h(next_due)}</p>
        <p class="muted">{h(run.get("notes") or "等待采集记录")}</p>
        <footer>{content}{external("Amazon 原榜", board["url"])}</footer></article>"""
    if not data["boards"]:
        out += '<p class="empty">还没有榜单。请到「榜单管理」添加一个 Amazon 榜单链接。</p>'
    return out + "</section>"


def board_admin(db, params, folder):
    status = scheduler.status(folder)
    credential = _credential_state()
    out = '<section class="home-card"><h2>添加榜单</h2>'
    out += '<p class="muted">粘贴 Amazon 榜单链接（形如 https://www.amazon.com/zgbs/…/<节点>）。'
    out += '站点和类目节点从链接识别，类目全路径会通过一次免费的类目查询确认。</p>'
    out += f'''<form class="filters" method="post" action="{PREFIX}/boards/add" data-confirm="登记会调用一次类目查询（消耗 1 次额度），继续？">
      <label>榜单链接<input name="url" required placeholder="https://www.amazon.com/zgbs/…" size="52"></label>
      <label>名称（可选）<input name="title" maxlength="80" placeholder="留空则用类目名"></label>
      <label>类目名（解析路径用）<input name="category_name" maxlength="80" placeholder="如 Tankini Sets；留空则从链接推断"></label>
      <label>开始日期<input type="date" name="start_day" value="{h(store.today())}"></label>
      <label>每几天跟一次<input type="number" name="interval_days" min="1" max="365" value="1" required></label>
      <label>采集页数<select name="max_pages"><option value="1" selected>1 页（前 100）</option><option value="2">2 页（前 200）</option></select></label>
      <label>截止日期（可空）<input type="date" name="end_day"></label>
      <button>登记并开始跟踪</button></form>'''
    out += f'<p class="muted">SellerSprite 密钥：{"已配置" if credential["configured"] else "未配置"}'
    out += f'（来源：{h(credential["source"])}）。调度：{"运行中" if status["running"] else "未运行"}'
    out += f'，最近采集日 {h(status.get("last_day") or "—")}。</p></section>'

    rows = boards_mod.list_boards(db)
    if rows:
        out += '<h2>已登记榜单</h2><section class="cards">'
        for board in rows:
            period = board.get("period") or {}
            if period:
                period_text = (f'{h(period.get("start_day"))} 起 · 每 {h(period.get("interval_days"))} 天'
                               f' · 截止 {h(period.get("end_day") or "不设")} · {h(period.get("status"))}')
            else:
                period_text = "无跟踪期"
            next_due = store.next_due_day(period) if period.get("status") == "active" else "—"
            actions = ""
            if period.get("status") == "active":
                actions += (f'<form method="post" action="{PREFIX}/boards/end" data-confirm="结束该榜单当前跟踪期？历史数据会保留。">'
                            f'{hidden({"board": board["id"]})}<button class="subtle">结束跟踪</button></form>')
            if board.get("source") != store.ARCHIVE_SOURCE:
                actions += (f'<form method="post" action="{PREFIX}/boards/collect" data-confirm="立即采集一次会消耗一次卖家精灵调用，继续？">'
                            f'{hidden({"board": board["id"]})}<button class="subtle">立即采集</button></form>')
            archive_tag = "归档只读" if board.get("source") == store.ARCHIVE_SOURCE else (board.get("node_label") or "")
            out += f'''<article><header><span class="muted">{h(board["site"])} · {h(board["node"])}</span>
              <span class="status">{h(archive_tag)}</span></header>
              <h2>{h(board["title"])}</h2>
              <dl><div><dt>跟踪期</dt><dd>{period_text}</dd></div>
              <div><dt>下次计划</dt><dd>{h(next_due)}</dd></div>
              <div><dt>快照数</dt><dd>{h(board.get("snapshot_count"))}</dd></div>
              <div><dt>最近采集</dt><dd>{h(board.get("last_day") or "—")}</dd></div>
              <div><dt>历史跟踪期</dt><dd>{h(board.get("period_count"))}</dd></div></dl>
              <footer>{link("查看快照", url("details", board=board["id"]))}{external("Amazon 原榜", board["url"])}{actions}</footer>
              </article>'''
        out += '</section>'
    notices = params.get("notice")
    if notices:
        out = f'<div class="alert" role="status">{h(notices)}</div>' + out
    return out


def _credential_state():
    from . import credentials
    try:
        return credentials.status()
    except Exception as exc:  # noqa: BLE001
        return {"configured": False, "source": "error", "error": str(exc)}


def attention(db, params, folder):
    data = attention_mod.dashboard(db, params, folder=folder)
    tab = data.get("tab", params.get("tab", "daily"))
    scope = {k: params.get(k, "") for k in ("site", "board", "as_of", "entity", "event") if params.get(k)}
    scope["tab"] = tab
    out = '<div class="board-tabs attention-tabs" aria-label="关注周期">'
    for key, label in (("daily", "每日关注"), ("weekly", "每周关注"), ("monthly", "月度汇总")):
        target = url("attention", **{**scope, "tab": key})
        out += f'<a href="{h(target)}"{" aria-current=page" if key == tab else ""}>{label}</a>'
    out += '</div>'
    boards = data.get("boards", [])
    sites = sorted({b.get("site", "") for b in boards if b.get("site")})
    boardopts = [(b.get("id", ""), f'{b.get("site", "")} · {b.get("title", b.get("id", ""))}') for b in boards]
    preserved = {"view": "attention", "tab": tab}
    if tab == "daily":
        preserved["entity"] = params.get("entity")
    else:
        preserved["event"] = params.get("event")
    form = '<form class="filters attention-filters" method="get">' + hidden(preserved)
    form += select("site", "站点", [(s, s) for s in sites], data.get("site", params.get("site", "")))
    form += select("board", "榜单", boardopts, data.get("board", params.get("board", "")))
    if tab == "daily":
        event_options = [(e.get("code", ""), e.get("label", e.get("code", ""))) for e in data.get("event_options", [])]
        form += select("event", "信号", event_options, params.get("event", ""))
    else:
        form += select("entity", "按对象汇总", [("link", "商品"), ("brand", "品牌"), ("seller", "店铺")],
                       params.get("entity", "link"), "")
    form += (f'<label>{"日期" if tab == "daily" else "周期截至"}'
             f'<input type="date" name="as_of" value="{h(data.get("as_of", params.get("as_of", "")))}"></label>'
             f'<button>查看</button>')
    form += '</form>' + f'<p class="muted attention-period">{h((data.get("period") or {}).get("label", ""))}</p>'
    coverage = data.get("coverage", [])
    if coverage:
        out += '<div class="coverage-list">' + ''.join(_attention_coverage(c) for c in coverage) + '</div>'
    out += form
    notices = data.get("notices", [])
    if notices:
        out += '<ul class="attention-notices">' + ''.join(f'<li>{h(n)}</li>' for n in notices) + '</ul>'
    if tab == "daily":
        brief = data.get("brief", [])
        out += '<section class="attention-brief"><h2>今日简报</h2>'
        if brief:
            out += '<div class="attention-brief-items">' + ''.join(_attention_brief_item(x, params) for x in brief) + '</div>'
        else:
            empty = {"no_signal": "当前范围内没有双确认变动", "not_settled": "尚未到确认窗口",
                     "insufficient_coverage": "覆盖不足，暂不能判断双确认变动"}.get(
                data.get("brief_state"), "当前范围内没有双确认变动")
            out += '<p class="empty">' + h(empty) + '</p>'
        out += '</section><h2>今日信号</h2>'
        items = data.get("items", [])
        if isinstance(items, dict):
            items = [i for group in items.values() for i in (group if isinstance(group, list) else [])]
        out += '<div class="attention-items">'
        for row in items:
            out += _attention_item(row, params)
        if not items:
            out += '<p class="empty">当前范围内没有可核验信号。</p>'
        out += '</div>'
    elif tab == "weekly":
        if params.get("entity", "link") == "link":
            out += '<h2>商品周变化</h2>' + _attention_items_table(data.get("items", []), params)
        else:
            out += f'<h2>{h("品牌" if params.get("entity") == "brand" else "店铺")}周变化</h2>'
            out += _attention_groups(data.get("groups", []), params)
    else:
        out += '<h2>近四个已结算周</h2>' + _attention_groups(data.get("segments", []), params, segments=True)
        out += _attention_groups(data.get("groups", []), params)
    export_link = link("导出 JSON", url("attention", **{**scope, "export": "json"}), "button")
    return out + f'<div class="toolbar"><span></span>{export_link}</div>'


def _attention_item(row, params):
    row = dict(row)
    row.setdefault("image_asset", None)
    row.setdefault("image_status", "")
    row.setdefault("title", "商品")
    row.setdefault("open_url", "")
    row.setdefault("board", params.get("board", ""))
    row.setdefault("site", params.get("site", ""))
    ev = row.get("evidence", [])
    details = ('<details><summary>查看近期证据</summary><ul>' + ''.join(_evidence_line(e) for e in ev) + '</ul></details>'
               if ev else '')
    events = row.get("events", [])
    if isinstance(events, str):
        events = [events]
    history_id = row.get("parent") or row.get("asin", "")
    history = link("商品历史", url("history", board=row["board"], asin=history_id)) if history_id else ""
    fav = favorite(row, {"view": "attention", **{k: v for k, v in params.items() if k in ("tab", "site", "board", "as_of", "event")}}) if row.get("site") in DOMAINS and (row.get("parent") or row.get("asin")) else ""
    return (f'<article class="attention-item">{product(row)}<div class="attention-data">'
            f'<strong>{h("、".join(events) if events else "信号")}</strong><p>{h(row.get("reason"))}</p>'
            f'<p>BSR：{h(row.get("previous_rank"))} → {h(row.get("small_rank"))} · 价格：{h(row.get("price"))}</p>'
            f'{details}<p>{history} {fav}</p></div></article>')


def _attention_brief_item(item, params):
    if not isinstance(item, dict):
        return f'<p>{h(item)}</p>'
    evidence = item.get("evidence", [])
    proof = ('<details><summary>当前与历史证据</summary><ul>' + ''.join(_evidence_line(e) for e in evidence) + '</ul></details>'
             if evidence else '')
    product_link = external(item.get("title", "商品"), item["url"]) if item.get("url") else h(item.get("title"))
    identity = item.get("parent") or item.get("asin") or ""
    history = link("完整商品历史", url("history", board=item.get("board", params.get("board", "")), asin=identity)) if identity else ""
    return (f'<article><strong>{h(item.get("change"))} · {product_link}</strong><p>{h(item.get("reason"))}</p>'
            f'<p>{h(item.get("previous_rank"))} → {h(item.get("current_rank"))} BSR</p>{proof}<p>{history}</p></article>')


def _evidence_line(e):
    price = f'{h(e.get("currency"))} {h(e.get("price"))}' if e.get("price") is not None else "价格无记录"
    coupon = f'Coupon {h(e.get("coupon"))}' if e.get("coupon") else "Coupon 无记录"
    prime = f'Prime {h(e.get("prime_price"))}' if e.get("prime_price") is not None else "Prime 无记录"
    return f'<li>{h(e.get("day"))} · BSR {h(e.get("small_rank"))} · {price} · {coupon} · {prime}</li>'


def _attention_coverage(row):
    label = f'{h(row.get("site"))} · {h(row.get("board_title", row.get("board")))}：{h(row.get("state_label", row.get("state")))}'
    weeks = row.get("weeks", [])
    if weeks:
        content = ('<details><summary>逐周覆盖</summary><ul>' + ''.join(
            f'<li>{h(w.get("label"))}（{h(w.get("start"))} 至 {h(w.get("end"))}）：'
            f'{h(w.get("days_available"))}/{h(w.get("days_expected"))} 天 · {h(w.get("state_label", w.get("state")))}</li>'
            for w in weeks) + '</ul></details>')
    else:
        content = f'（{h(row.get("days_available"))}/{h(row.get("days_expected"))} 天）'
    return f'<div>{label} {content}</div>'


def _attention_items_table(items, params):
    if not isinstance(items, list):
        items = []
    rows = []
    for r in items:
        ident = r.get("parent") or r.get("asin", "")
        title = external(r.get("title", "商品"), r["open_url"]) if r.get("open_url") else h(r.get("title"))
        ranks = r.get("week_ranks", [])
        trend = " → ".join(map(str, ranks)) if isinstance(ranks, list) else h(ranks)
        ev = r.get("evidence", [])
        proof = '<details><summary>证据</summary><ul>' + ''.join(_evidence_line(e) for e in ev) + '</ul></details>' if ev else ""
        rows.append([title, h(r.get("weekly_previous")), h(r.get("weekly_current")), h(r.get("weekly_gain")), h(trend),
                     proof + (link("商品历史", url("history", board=r.get("board", params.get("board", "")), asin=ident)) if ident else "")])
    return table(["商品", "前一周 BSR 中位数", "最近完成周 BSR 中位数", "改善", "BSR 走势", "证据/历史"], rows,
                 "本周期没有足够覆盖的商品记录。")


def _attention_groups(groups, params, segments=False):
    if not isinstance(groups, list):
        return ""
    out = '<section class="attention-groups">'
    for g in groups:
        its = g.get("items", [])
        kind_label = {"price_band": "价格带", "link": "商品", "brand": "品牌", "seller": "店铺",
                      "seller_unknown": "未识别店铺", "structure": "结构标签"}.get(g.get("kind"), g.get("kind", "分组"))
        context = f'{g.get("site", "")} · {g.get("board_title", g.get("board", ""))}'
        out += f'<details><summary>{h(kind_label)}：{h(g.get("name"))} · {h(context)} · {h(g.get("count", len(its)))} 项</summary>'
        out += '<ul>' + ''.join(_attention_group_item(i, g) for i in its) + '</ul></details>'
    return out + '</section>'


def _attention_group_item(item, group):
    title = external(item.get("title", "商品"), item["open_url"]) if item.get("open_url") else h(item.get("title"))
    identity = item.get("parent") or item.get("asin") or ""
    hist = link("商品历史", url("history", board=item.get("board", group.get("board", "")), asin=identity)) if identity else ""
    evidence = item.get("evidence", [])
    proof = '<details><summary>BSR 证据</summary><ul>' + ''.join(_evidence_line(e) for e in evidence) + '</ul></details>' if evidence else ""
    ranks = item.get("week_ranks", [])
    if isinstance(ranks, list) and len(ranks) == 4:
        state = "同时达到最近完成周上涨确认" if item.get("confirmed") else "未同时达到最近完成周上涨确认"
        weekly = ' · 四个已结束周 BSR 中位数 ' + " → ".join(map(str, ranks)) + f'（{state}）'
    else:
        weekly = (f' · 前一周/最近完成周 BSR {h(item.get("weekly_previous"))} → {h(item.get("weekly_current"))}'
                  f'（改善 {h(item.get("weekly_gain"))}）'
                  if item.get("weekly_previous") is not None or item.get("weekly_current") is not None else "")
    return f'<li>{title} · {h(item.get("brand"))} · {h(item.get("seller_name"))}{weekly} {hist} {proof}</li>'


def filter_form(db, params, view, extra=""):
    if view == "details":
        fixed = {"view": view, **{k: params.get(k) for k in ("board", "columns", "sort", "trend")}}
        filters = []
    else:
        fixed = {"view": view}
        data = report.summary(db)
        filters = [select("board", "榜单", [(b["id"], b["title"]) for b in data["boards"]], params.get("board"))]
    for key in ("day", "from", "to"):
        filters.append(f'<label>{h(FILTERS[key])}<input type="date" name="{key}" value="{h(params.get(key, ""))}"></label>')
    for key in ("q", "brand"):
        filters.append(f'<label>{h(FILTERS[key])}<input name="{key}" value="{h(params.get(key, ""))}"></label>')
    scope = {k: params[k] for k in ("board", "day", "from", "to") if k in params}
    scoped_rows, previous = report.rows(db, scope, with_changes=view == "details", with_trends=False)
    available = scoped_rows + previous
    for key, options, order in (
        ("seller_country", {r["seller_country"] or "待核" for r in available}, lambda v: (v == "待核", v)),
        ("price_bucket", {r["price_bucket"] for r in available}, report.price_band_order),
    ):
        choices = [(value, value) for value in sorted(options, key=order)]
        selected = params.get(key, "")
        if selected and selected not in options:
            choices.append((selected, selected))
        filters.append(select(key, FILTERS[key], choices, selected))
    month_controls = []
    for key in ("listed_from", "listed_to"):
        value = params.get(key) or params.get("listed_month", "")
        month_controls.append(f'<label>{h(FILTERS[key])}<input type="month" name="{key}" value="{h(value)}"></label>')
    filters.append(f'<fieldset class="month-range"><legend>上架月份区间</legend>{"".join(month_controls)}</fieldset>')
    filters.append(select("fulfillment", "销售形式", [(v, v) for v in ("AMZ", "FBA", "FBM", "待核")], params.get("fulfillment")))
    filters.append(select("small_bucket", "小类 BSR",
                          [(v, v) for v in ("1–10", "11–20", "21–30", "31–50", "51–100", "101+", "待核")],
                          params.get("small_bucket")))
    tags = [r[0] for r in db.execute("SELECT DISTINCT label FROM labels ORDER BY label")]
    tags = list(dict.fromkeys(["收藏", *tags]))
    filters.append(select("tag", "商品收藏或标签", [(v, v) for v in tags], params.get("tag")))
    if view == "details":
        changes = ("基线", "首次观察", "回归样本", "代表子体变化", "上升", "下降", "持平", "排名待核", "本次未见")
        filters.append(select("change", "样本变化", [(v, v) for v in changes], params.get("change")))
    return f'<form class="filters" method="get">{hidden(fixed)}{"".join(filters)}{extra}<button>应用</button></form>'


def profiles(db, params):
    options = [(r[0], r[0]) for r in db.execute("SELECT name FROM profiles ORDER BY name")]
    load = f'<form>{hidden({"view":"details"})}{select("profile","收藏筛选",options,"","请选择")}<button>载入</button></form>'
    saved = {k: v for k, v in params.items() if k in DETAIL_PARAMS}
    save = f'''<form action="{PREFIX}/profile" method="post">{hidden(saved)}
        <label>筛选名称<input name="name" required maxlength="80"></label><button>保存筛选</button></form>'''
    return f'<div class="profiles">{load}{save}</div>'


def favorite(row, params):
    saved = "收藏" in row.get("labels", [])
    item = {"site": row["site"], "identity": row["parent"] or row["asin"], "return": url(**params)}
    return f'<form method="post" action="{PREFIX}/favorite">{hidden(item)}<button class="subtle">{"取消收藏" if saved else "收藏"}</button></form>'


def product(row):
    asset = row["image_asset"]
    image = (f'<button type="button" class="image-thumb" data-image-title="{h(row["title"])}" aria-label="放大商品主图">'
             f'<img loading="lazy" src="{PREFIX}/media/{h(asset)}" alt=""></button>' if asset else
             '<span class="placeholder">无图</span>')
    target = row["open_url"]
    title = external(row["title"], target) if target else h(row["title"])
    return f'<div class="product">{image}<div>{title}<small>{h(row["image_status"])}</small></div></div>'


def details_table(records, params, grid=None):
    fields = (GRID_FIELDS if grid else
              {k: v for k, v in FIELDS.items() if k not in {"open_url", "image_status", "labels"}} | {"favorite": "收藏"})
    cells = []
    for row in records:
        values = []
        for key in fields:
            if key == "title":
                values.append(product(row))
            elif (key == "parent" and row["parent"]) or (key == "asin" and not row["parent"]):
                values.append(link(row[key], url("history", board=row["board"], asin=row[key])))
            elif key == "favorite":
                values.append(favorite(row, params))
            elif key == "rank_trend" and row.get(key):
                kind = "rank-trend strict" if row[key] == "逐日上升" else "rank-trend"
                start, end = row["trend_start_rank"], row["small_rank"]
                values.append(f'<span class="{kind}">{h(row[key])}</span><small class="rank-path">{start} → {end}</small>')
            else:
                values.append(h(row.get(key)))
        cells.append(values)
    if not grid:
        return table(list(fields.values()), cells)
    options, selected, sort = grid
    controls = []
    for key, label in fields.items():
        direction = "ascending" if sort == key else "descending" if sort == "-" + key else ""
        arrow = {"ascending": " ↑", "descending": " ↓"}.get(direction, "")
        sort_attr = f' aria-sort="{direction}"' if direction else ""
        active = " grid-active" if key in selected else ""
        candidates = json.dumps(options[key], ensure_ascii=False, separators=(",", ":"))
        controls.append(f'''<th scope="col"{sort_attr}>
            <button type="button" class="grid-head{active}" data-column="{key}"
              data-title="{h(label)}" data-options="{h(candidates)}" aria-label="{h(label)}筛选与排序"
              aria-haspopup="dialog" aria-expanded="false" aria-controls="column-menu">{h(label)}{arrow}<span aria-hidden="true">▾</span></button></th>''')
    return table(list(fields.values()), cells, controls=controls)


def detail_scope(db, params, boards):
    filters = {k: v for k, v in params.items() if k in DETAIL_PARAMS}
    board = next((b for b in boards if b["id"] == filters.get("board")), boards[0])
    filters["board"] = board["id"]
    if board["last"] and not any(filters.get(k) for k in ("day", "from", "to")):
        filters["day"] = board["last"]
    return filters


def grid_value(row, key):
    if key == "favorite":
        return "已收藏" if "收藏" in row["labels"] else "未收藏"
    return row.get(key)


def grid_token(value):
    if value is None or value == "":
        return "_"
    return hashlib.sha256(str(value).encode("utf-8")).hexdigest()[:16]


def grid_order(value):
    return value if isinstance(value, (int, float)) else str(value).casefold()


def grid_options(rows):
    options = {}
    for key in GRID_FIELDS:
        counts = Counter(grid_value(row, key) for row in rows)
        options[key] = [(grid_token(value), "（空白）" if value is None or value == "" else str(value), counts[value])
                        for value in sorted(counts, key=lambda value: (value is None, grid_order(value)))]
    return options


def grid_state(params):
    raw = json.loads(params.get("columns") or "{}")
    if not isinstance(raw, dict):
        raise ValueError("Invalid column selection")
    selected = {}
    for key, values in raw.items():
        if key not in GRID_FIELDS or not isinstance(values, list) or any(
                not isinstance(v, str) or not re.fullmatch(r"_|[0-9a-f]{16}", v) for v in values):
            raise ValueError("Invalid column selection")
        selected[key] = set(values)
    sort = params.get("sort", "")
    if sort and sort.removeprefix("-") not in GRID_FIELDS:
        raise ValueError("Invalid column sort")
    return selected, sort


def grid_rows(rows, selected, sort):
    visible = [row for row in rows if all(grid_token(grid_value(row, key)) in allowed
                                          for key, allowed in selected.items())]
    if not sort:
        return visible
    key = sort.removeprefix("-")
    filled = [row for row in visible if grid_value(row, key) not in (None, "")]
    filled.sort(key=lambda row: grid_order(grid_value(row, key)), reverse=sort.startswith("-"))
    return filled + [row for row in visible if grid_value(row, key) in (None, "")]


def details(db, params, folder=None):
    boards = report.summary(db)["boards"]
    if not boards:
        return '<p class="empty">等待配置榜单。请到「榜单管理」添加。</p>'
    filters = detail_scope(db, params, boards)
    rows, missing = report.rows(db, filters)
    selected, sort = grid_state(filters)
    rows_shown = grid_rows(rows, selected, sort)
    missing_shown = grid_rows(missing, selected, sort)
    tabs = "".join(
        f'<a href="{h(url("details", board=b["id"], trend=filters.get("trend")))}"'
        f'{" aria-current=page" if b["id"] == filters["board"] else ""}>{h(b["title"])}</a>' for b in boards
    )
    out = f'<div class="board-tabs" aria-label="切换榜单">{tabs}</div>'
    trends = (("", "全部商品"), ("improving", "过程持续提升（含逐日上升）"), ("strict", "逐日上升过程"))
    trend_links = "".join(
        f'<a href="{h(url("details", **{**filters, "trend": value}))}"'
        f'{" aria-current=page" if value == filters.get("trend", "") else ""}>{h(label)}</a>'
        for value, label in trends
    )
    out += f'<div class="board-tabs" aria-label="日过程筛选">{trend_links}</div>'
    out += profiles(db, filters) + filter_form(db, filters, "details")
    chips = []
    for key, values in selected.items():
        other = {k: sorted(v) for k, v in selected.items() if k != key}
        remove = url("details", **{**filters, "columns": json.dumps(other, separators=(",", ":")) if other else ""})
        chips.append(link(f'{GRID_FIELDS[key]} · {len(values)} 项 ×', remove, "filter-chip"))
    if chips:
        clear = url("details", **{**filters, "columns": ""})
        chips.append(link("清除列筛选", clear))
    out += f'<div class="toolbar"><p>显示 {len(rows_shown)} / {len(rows)} 条商品快照</p>{link("导出明细 CSV", url("details", export="csv", **filters), "button")}</div>'
    if chips:
        out += f'<div class="filter-chips" aria-label="已应用的列筛选">{"".join(chips)}</div>'
    out += '<div id="detail-grid" data-url="' + h(url("details", **filters)) + '">'
    combined = grid_options(rows + missing)
    out += details_table(rows_shown, {"view": "details", **filters}, (combined, selected, sort))
    if missing_shown:
        out += '<h2>本次未见 · 上期记录</h2>' + details_table(
            missing_shown, {"view": "details", **filters}, (combined, selected, sort))
    return out + '''</div><dialog id="column-menu" aria-labelledby="column-menu-title">
        <h2 id="column-menu-title"></h2>
        <div class="column-actions">
          <button type="button" class="subtle" data-sort="asc">↑ 升序</button>
          <button type="button" class="subtle" data-sort="desc">↓ 降序</button>
          <button type="button" class="subtle" data-sort="clear">恢复默认顺序</button>
        </div>
        <label>搜索筛选值<input type="search" id="column-search" autocomplete="off"></label>
        <div class="column-actions">
          <button type="button" class="subtle" id="column-all">全选可见</button>
          <button type="button" class="subtle" id="column-none">清空勾选</button>
        </div>
        <div class="column-options"></div>
        <div class="column-actions column-footer">
          <button type="button" class="subtle" id="column-reset">清除此列筛选</button>
          <button type="button" class="subtle" id="column-cancel">取消</button>
          <button type="button" id="column-apply">应用</button>
        </div>
      </dialog>'''


def history(db, params, folder=None):
    data = report.summary(db)
    board = params.get("board", "")
    asin = params.get("asin", "").strip().upper()
    picker = select("board", "榜单", [(b["id"], b["title"]) for b in data["boards"]], board, "请选择")
    form = f'''<form class="filters">{hidden({"view":"history"})}{picker}
        <label>父体或代表子体 ASIN<input name="asin" value="{h(asin)}" maxlength="10" required></label><button>查询</button></form>'''
    if not (board and asin):
        return form
    records = report.history(db, board, asin)
    toolbar = f'<div class="toolbar"><p>{len(records)} 次观察</p>{link("导出历史 CSV", url("history", board=board, asin=asin, export="csv"), "button")}</div>'
    return form + toolbar + details_table(records, {"view": "history", "board": board, "asin": asin})


def pivot_data(db, params):
    row_keys = [params.get("row") or "board_title"]
    if params.get("row2") and params["row2"] not in row_keys:
        row_keys.append(params["row2"])
    return report.pivot(db, params, row_keys, params.get("column") or "date", params.get("measure") or "parents")


def pivot(db, params, folder=None):
    dims = report.DIMENSIONS.items()
    forms = select("row", "行维度", dims, params.get("row", "board_title"), None)
    forms += select("row2", "第二行维度", dims, params.get("row2"), "无")
    forms += select("column", "列维度", dims, params.get("column", "date"), None)
    forms += select("measure", "指标", report.MEASURES.items(), params.get("measure", "parents"), None)
    result = pivot_data(db, params)
    filters = {k: v for k, v in params.items() if k in FILTERS or k in {"row", "row2", "column", "measure"}}
    download = link("导出透视 CSV", url("pivot", export="csv", **filters), "button")
    return (filter_form(db, params, "pivot", forms)
            + f'<div class="toolbar"><p>{h(report.MEASURES[params.get("measure") or "parents"])}</p>{download}</div>'
            + table(result["headings"] + result["columns"], ([h(v) for v in (*r["label"], *r["values"])] for r in result["rows"])))


def audit(db):
    data = report.audit(db)
    runs = data["runs"]
    setup = data["setup"]
    rows = ((r["day"], r["title"], STATES.get(r["state"], r["state"]), r["input_rows"], r["charged"],
             r["remaining"], r["request_id"], r["notes"], r["raw_path"]) for r in runs)
    receipts = ((r["received_at"], r["node"], r["charged"], r["remaining"], r["request_id"], r["evidence"]) for r in setup)
    pages = ((p["day"], p["title"], f'{p["cursor"] + 1}–{p["cursor"] + 100}', STATES.get(p["state"], p["state"]),
              p["input_rows"], p["charged"], p["remaining"], p["request_id"], p["raw_path"], p["notes"]) for p in data["pages"])
    page_table = ("<h2>分页回执</h2>" + table(
        ["日期", "榜单", "样本行范围", "状态", "返回行数", "实扣", "余额", "请求编号", "归档", "备注"],
        (map(h, p) for p in pages))) if data["pages"] else ""
    return (f'<div class="toolbar"><p>正式采集实扣 <strong>{data["usage"]}</strong> 次 · 初始化实扣 <strong>{data["setup_usage"]}</strong> 次</p>'
            f'{link("导出账本 CSV", url("audit", export="csv"), "button")}</div>'
            + table(["日期", "榜单", "状态", "返回行数", "实扣", "余额", "请求编号", "备注", "归档"], (map(h, r) for r in rows))
            + page_table
            + "<h2>初始化回执</h2>"
            + table(["时间", "节点", "实扣", "余额", "请求编号", "归档"], (map(h, r) for r in receipts)))


def csv_bytes(headers, records):
    def cell(value):
        if isinstance(value, list):
            value = ", ".join(value)
        if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
            return "'" + value
        return value
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    writer.writerow(headers)
    writer.writerows([cell(v) for v in row] for row in records)
    return output.getvalue().encode("utf-8-sig")


def export(db, view, params, folder=None):
    if view == "attention":
        return json_bytes(attention_mod.dashboard(db, params, folder=folder))
    if view == "pivot":
        data = pivot_data(db, params)
        return csv_bytes(data["headings"] + data["columns"], ((*r["label"], *r["values"]) for r in data["rows"]))
    if view == "audit":
        data = report.audit(db, params.get("source"))
        headers = ["类型", "日期", "榜单/节点", "状态", "返回行数", "实扣", "余额", "请求编号", "归档"]
        rows = [("正式采集", r["day"], r["title"], r["state"], r["input_rows"], r["charged"], r["remaining"],
                 r["request_id"], r["raw_path"]) for r in data["runs"] if r["source"] != report.PAGED_SOURCE]
        rows.extend((f'分页 {p["cursor"] + 1}–{p["cursor"] + 100}', p["day"], p["title"], p["state"], p["input_rows"],
                     p["charged"], p["remaining"], p["request_id"], p["raw_path"]) for p in data["pages"])
        rows.extend(("初始化", r["received_at"], r["node"], "", None, r["charged"], r["remaining"],
                     r["request_id"], r["evidence"]) for r in data["setup"])
        return csv_bytes(headers, rows)
    if view == "history":
        records = report.history(db, params.get("board", ""), params.get("asin", "").strip().upper())
    else:
        current, missing = report.rows(db, params)
        selected, sort = grid_state(params)
        records = grid_rows(current, selected, sort) + grid_rows(missing, selected, sort)
    return csv_bytes(FIELDS.values(), ([r.get(k) for k in FIELDS] for r in records))


def parameters(query):
    return {k: v[-1] for k, v in parse_qs(query, max_num_fields=40).items()}


PAGES = {"today": lambda db, p, f: overview(db, p, f), "details": details, "attention": attention,
         "history": history, "pivot": pivot, "boards": lambda db, p, f: board_admin(db, p, f)}


def handle_get(folder, params):
    """Render one workbench view or an export. Returns a small tuple the FastAPI router adapts."""
    view = params.get("view", "today")
    if view == "monthly":
        return ("redirect", url("attention", tab="monthly", **{k: params.get(k) for k in ("site", "board", "as_of")}))
    if view not in NAV:
        raise KeyError("view")
    with store.session(folder) as db:
        if params.get("profile") and view == "details":
            saved = db.execute("SELECT filters FROM profiles WHERE name=?", (params["profile"],)).fetchone()
            params = parameters(saved[0]) if saved else {}
        if view == "attention" and params.get("export") == "json":
            return ("download", "application/json; charset=utf-8", "attention.json",
                    export(db, view, params, folder))
        if params.get("export") == "csv" and view != "today":
            if view == "details":
                boards = report.summary(db)["boards"]
                if boards:
                    params = detail_scope(db, params, boards)
            return ("download", "text/csv; charset=utf-8", view + ".csv", export(db, view, params, folder))
        body = audit(db) if view == "audit" else PAGES[view](db, params, folder)
        html = layout(view, body)
    return ("html", html)


def handle_action(db, folder, action, params):
    """Apply one POSTed form action and return the page URL to redirect back to."""
    if action == "profile":
        name = params.get("name", "").strip()
        if not 0 < len(name) <= 80:
            raise ValueError("筛选名称无效。")
        keys = {k: v for k, v in params.items() if k in DETAIL_PARAMS}
        db.execute("INSERT OR REPLACE INTO profiles VALUES (?,?,?)", (name, urlencode(keys), now()))
        return url("details", **keys)
    if action == "favorite":
        site = params.get("site", "")
        identity_value = params.get("identity", "")
        if site not in DOMAINS or not ASIN.fullmatch(identity_value):
            raise ValueError("收藏对象无效。")
        key = (site, identity_value, "收藏")
        removed = db.execute("DELETE FROM labels WHERE site=? AND identity=? AND label=?", key)
        if not removed.rowcount:
            db.execute("INSERT INTO labels VALUES (?,?,?)", key)
        target = params.get("return", "")
        if not target.startswith(PREFIX + "/page") or any(c in target for c in "\r\n"):
            target = url("today")
        return target
    if action == "boards/add":
        return _handle_add(db, folder, params)
    if action == "boards/end":
        boards_mod.end_period(db, params.get("board", ""))
        return url("boards", notice="已结束该榜单的跟踪期，历史数据保留。")
    if action == "boards/collect":
        return _handle_collect(db, folder, params)
    raise KeyError("action")


def _handle_add(db, folder, params):
    from . import boards as boards_mod_local
    from . import mcp
    from . import credentials
    client = mcp.McpClient(credentials.mcp_endpoint(), credentials.mcp_headers())
    resolved = boards_mod_local.resolve_board(client, params.get("url", ""), params.get("title"),
                                              max_pages=int(params.get("max_pages") or 1),
                                              category_name=params.get("category_name") or None)
    start_day = params.get("start_day") or store.today()
    interval = int(params.get("interval_days") or 1)
    end_day = params.get("end_day") or None
    result = boards_mod_local.add_board(db, resolved, start_day=start_day, interval_days=interval, end_day=end_day)
    db.commit()
    label = "已恢复跟踪（沿用原榜单与历史）" if result["resumed"] else "已新增榜单"
    notice = f'{label}：{resolved["title"]} · 每 {interval} 天 · 截止 {end_day or "不设"}'
    return url("boards", notice=notice)


def _handle_collect(db, folder, params):
    board_id = params.get("board", "")
    outcome = runner.collect_manual(db, folder, board_id)
    db.commit()
    notice = f"{board_id} 立即采集完成" if outcome.get("ok") else f"{board_id} 采集未完成，请到采集账本查看"
    return url("boards", notice=notice)
