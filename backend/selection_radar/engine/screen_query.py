#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""永动机远端 MCP 服务端直筛查询构造 + 本地二筛（严格对齐真实 inputSchema）。

- SellerSprite product_research：双视角服务端直筛（View A 纯新品破局 / View B 高销改款）
- SellerSprite market_research：类目大盘品牌集中度上限 maxBrandCrn 等
- Sorftime product_search_from_history：原生 range 参数（有额度时同步）
- 本地 Python 二筛：78 条零电池/零电路正则 + 护肤/EPA/110V + 自营/FBA + 0 价异常 + 大牌黑名单
"""
from __future__ import annotations

import html as html_mod
import json
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import tree_scanner

ROOT = Path(__file__).resolve().parents[1]
WS = ROOT
ASSETS_DIR = Path(__file__).resolve().parent.parent / "assets"


def _runtime_root():
    import os
    env = os.environ.get("GEWU_SELECTION_RADAR_HOME")
    if env:
        return Path(env)
    try:
        from backend.db import STORAGE
        return STORAGE / "selection-radar"
    except Exception:
        return Path(__file__).resolve().parents[3] / "local-dev-data" / "selection-radar"


_DATA_ROOT = _runtime_root()
SS_TOOLS_PATH = _DATA_ROOT / "data" / "mcp_tools_sellersprite.json"
SF_TOOLS_PATH = _DATA_ROOT / "data" / "mcp_tools_sorftime.json"
FILTERS_PATH = ASSETS_DIR / "filters-us.json"

VIEW_A = "view_a_new_breakout"
VIEW_B = "view_b_high_sales_revamp"

# 本地二筛 78 条零电池/零电路正则（保持与 battery_guard 同源口径并扩展）
BATTERY_CIRCUIT_REGEXES = [
    # --- battery / lithium / cell (12) ---
    r"\bbatter(?:y|ies)\b", r"\bbattery\s+(?:powered|operated|included|required|compartment|pack)\b",
    r"\blithium(?:\s+ion)?\b", r"\bli[\s-]?ion\b", r"\blipo\b", r"\balkaline\b",
    r"\b(?:aa|aaa|coin|button)\s+(?:cell|battery)\b", r"\bcr\d{4}\b", r"\b18\d{3}\b",
    r"\b21\d{3}\b", r"\b(?:nimh|nicd|lead[\s-]acid)\b", r"\bpower\s+(?:cell|pack|bank)\b",
    # --- recharge / charger / usb / cables / adapters (13) ---
    r"\brechargeable\b", r"\brecharg(?:e|es|ed|ing)\b", r"\bcharg(?:er|ing|ed|e)\b",
    r"\bcharging\s+(?:cable|dock|station|pad|port|case)\b", r"\busb\b", r"\busb[\s-]*c\b",
    r"\btype[\s-]*c\b", r"\bmicro[\s-]*usb\b", r"\b(?:ac|dc)\s+adapter\b",
    r"\bpower\s+adapter\b", r"\bpower\s+cord\b", r"\bpower\s+supply\b", r"\bwall\s+charger\b",
    # --- plug / voltage / wattage / electric (13) ---
    r"\bplug[\s-]*in\b", r"\bcorded\b", r"\bcordless\b", r"\bwall\s+plug\b",
    r"\boutlet\b", r"\bplug\b", r"\bvoltage\b", r"\b\d{2,3}\s?v(?:olt)?s?\b",
    r"\b\d{2,5}\s?w(?:att)?s?\b", r"\b110\s?v\b", r"\b120\s?v\b", r"\b220\s?v\b", r"\b240\s?v\b",
    # --- electric / electronic / motor (10) ---
    r"\belectric(?:al|ity)?\b", r"\belectronic(?:s)?\b", r"\bmotor(?:ized|s)?\b",
    r"\bservo\b", r"\bstepper\b", r"\bactuator\b", r"\bsolenoid\b", r"\btransformer\b",
    r"\binverter\b", r"\bgenerator\b",
    # --- wireless / bluetooth / sensor / digital (12) ---
    r"\bbluetooth\b", r"\bwi[\s-]?fi\b", r"\bwireless\b", r"\bnfc\b", r"\brfid\b",
    r"\binfrared\b", r"\bremote\s+control\b", r"\bsensors?\b", r"\bthermometer\b",
    r"\bdigital\b", r"\blcd\b", r"\boled\b",
    # --- LED / lamp / light / heating / appliance (14) ---
    r"\bled\b", r"\blamp(?:s)?\b", r"\bheadlamp\b", r"\bflashlight\b", r"\blighting\b",
    r"\bstring\s+lights?\b", r"\bnight\s+light\b", r"\bgrow\s+light\b", r"\blight\s+bulb\b",
    r"\bheated\b", r"\bheating\b", r"\bheater\b", r"\bwarming\s+(?:mat|pad|tray|plate|blanket|element)\b",
    r"\bappliances?\b",
    # --- circuit / ultrasonic / other electrical (4) ---
    r"\bcircuit(?:ry)?\b", r"\bpcb\b", r"\bmicrochips?\b", r"\bultrasonic\b|\bvibrat(?:or|ing|ion)\b",
]
assert len(BATTERY_CIRCUIT_REGEXES) == 78, len(BATTERY_CIRCUIT_REGEXES)
BATTERY_CIRCUIT_COMPILED = [(i, re.compile(rx, re.I)) for i, rx in enumerate(BATTERY_CIRCUIT_REGEXES)]

REDLINE_PATTERNS = [
    ("redline_skincare", re.compile(r"\beye\s+patches?\b|\bwrinkle\s+(?:pads?|patches?|cream|serum)\b|\b(?:skincare|skin care|serum|moisturizer|cosmetic)\b", re.I)),
    ("redline_epa", re.compile(r"\b(?:pesticides?|insecticides?|repell?ents?|rodenticides?|herbicides?)\b|\bpest\s+control\b|\brodent\b", re.I)),
    ("redline_110v", re.compile(r"\b(?:toasters?|blenders?|air\s+fryers?|microwave\s+ovens?|coffee\s+makers?|kettles?|irons?|heaters?)\b", re.I)),
]


def load_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return default


def load_schemas(data_dir=None):
    data_dir = Path(data_dir) if data_dir else _DATA_ROOT / "data"
    ss = load_json(data_dir / "mcp_tools_sellersprite.json") or {}
    sf = load_json(data_dir / "mcp_tools_sorftime.json") or {}
    ss_tools = {t["name"]: t for t in (ss.get("tools") or []) if isinstance(t, dict) and t.get("name")}
    sf_tools = {t["name"]: t for t in (sf.get("tools") or []) if isinstance(t, dict) and t.get("name")}
    return ss_tools, sf_tools


def get_schema(tool_name, source="sellersprite", data_dir=None):
    ss_tools, sf_tools = load_schemas(data_dir)
    tool = (ss_tools if source == "sellersprite" else sf_tools).get(tool_name)
    return (tool or {}).get("inputSchema")


def _type_ok(value, schema_type):
    if schema_type == "string":
        return isinstance(value, str)
    if schema_type == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if schema_type == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if schema_type == "boolean":
        return isinstance(value, bool)
    if schema_type == "array":
        return isinstance(value, list)
    if schema_type == "object":
        return isinstance(value, dict)
    return True


def validate_tool_args(tool_name, args, source="sellersprite", data_dir=None):
    """用真实 inputSchema 校验参数：未知字段 / 缺失必填 / 枚举 / 类型。"""
    schema = get_schema(tool_name, source=source, data_dir=data_dir)
    if not schema:
        return ["unknown_tool:%s:%s" % (source, tool_name)]
    errors = []
    props = schema.get("properties") or {}
    required = schema.get("required") or []
    if not isinstance(args, dict):
        return ["args_not_object"]

    def check(obj, sch, path=""):
        p = sch.get("properties") or {}
        for req in sch.get("required") or []:
            if req not in obj or obj[req] in (None, ""):
                errors.append("missing_required:%s%s" % (path, req))
        for k, v in obj.items():
            if k not in p:
                errors.append("unknown_field:%s%s" % (path, k))
                continue
            sub = p[k]
            t = sub.get("type")
            if t and not _type_ok(v, t):
                # allow int for number
                if not (t == "number" and isinstance(v, int) and not isinstance(v, bool)):
                    errors.append("type_mismatch:%s%s expected=%s got=%s" % (path, k, t, type(v).__name__))
                    continue
            if sub.get("enum") and v not in sub["enum"]:
                errors.append("enum_invalid:%s%s value=%r" % (path, k, v))
            if t == "object" and isinstance(v, dict):
                check(v, sub, path + k + ".")
            if t == "array" and isinstance(v, list) and isinstance(sub.get("items"), dict):
                it_t = sub["items"].get("type")
                if it_t and any(not _type_ok(x, it_t) for x in v):
                    errors.append("array_item_type_mismatch:%s%s" % (path, k))

    check(args, schema)
    return sorted(set(errors))


def schema_property_names(tool_name, source="sellersprite", data_dir=None, nested="request"):
    schema = get_schema(tool_name, source=source, data_dir=data_dir) or {}
    props = schema.get("properties") or {}
    if nested and nested in props:
        return set((props[nested].get("properties") or {}).keys())
    return set(props.keys())


def _view_cfg(config, view_key):
    views = (config or {}).get("screen_views") or {}
    return views.get(view_key) or {}


def _node_path_for_sellersprite(target):
    p = (target or {}).get("sellersprite_node_id_path") or (target or {}).get("node_id_path") or ""
    if p:
        return str(p)
    return ""


def build_product_research_args(view_key, month_iso, target, config, page=1, size=100, site="US"):
    """SellerSprite product_research 服务端直筛（字段严格对齐 inputSchema）。"""
    node_path = _node_path_for_sellersprite(target)
    if not node_path:
        raise ValueError("target %s 缺少 sellersprite_node_id_path" % (target or {}).get("id"))
    v = _view_cfg(config, view_key)
    req = {
        "marketplace": site,
        "month": str(month_iso).replace("-", "")[:6],
        "nodeIdPath": node_path,
        "nodeIdPathEqual": False,
        "page": int(page),
        "size": int(size),
        "variation": "N",  # 包含变体，本地做变体马甲折叠
        "order": {"field": "total_units", "desc": True},
        "minPrice": float(v.get("min_price", 17.99)),
        "maxPrice": float(v.get("max_price", 100.0)),
        "minUnits": int(v.get("min_monthly_sales", 300)),
        "minRating": float(v.get("min_rating", 3.8)),
    }
    if view_key == VIEW_A:
        req["maxRatings"] = int(v.get("max_ratings", 1000))
        # 上架 ≤365 天：SellerSprite product_research 以上架月数 availableMonth=12 表达（不设 maxRating 上限）
        req["availableMonth"] = int(v.get("available_month", 12))
    elif view_key == VIEW_B:
        req["minRatings"] = int(v.get("min_ratings", 300))
        # 视角 B：V4.2 收紧上架 ≤730 天（2 年内，availableMonth=24）+ 评论天花板 maxRatings=5000；不卡评分上限
        req["maxRatings"] = int(v.get("max_ratings", 5000))
        if v.get("max_listing_days") is not None:
            req["availableMonth"] = int(v["max_listing_days"]) // 30
    if v.get("max_rating") is not None:
        req["maxRating"] = float(v["max_rating"])
    return {"request": req}


def build_market_research_args(month_iso, target, config, page=1, size=5, site="US"):
    node_path = _node_path_for_sellersprite(target)
    if not node_path:
        raise ValueError("target %s 缺少 sellersprite_node_id_path" % (target or {}).get("id"))
    req = {
        "marketplace": site,
        "month": str(month_iso).replace("-", "")[:6],
        "nodeIdPath": node_path,
        "page": int(page),
        "size": int(size),
        "maxBrandCrn": float((config or {}).get("market_research_max_brand_crn", 55.0)),
        "maxAmazonSelfProportion": float((config or {}).get("market_research_max_amazon_self_pct", 35.0)),
        "minAvgRating": float((config or {}).get("market_research_min_avg_rating", 3.8)),
        "minAvgPrice": float((config or {}).get("market_research_min_avg_price", 17.99)),
        "maxAvgPrice": float((config or {}).get("market_research_max_avg_price", 100.0)),
        "order": {"field": "total_units", "desc": True},
    }
    return {"request": req}


def build_sorftime_history_args(view_key, month_iso, target, config, page=1, site="US", today=None):
    """Sorftime product_search_from_history 原生 range 参数（无 4.3 星级上限）。"""
    v = _view_cfg(config, view_key)
    today_d = today if isinstance(today, date) else date.today()
    node_id = (target or {}).get("sorftime_node_id") or (target or {}).get("node_id") or ""
    args = {
        "search_time": str(month_iso)[:7],
        "node_id": str(node_id),
        "page": int(page),
        "amz_site": site,
        "price_range_min": float(v.get("min_price", 17.99)),
        "price_range_max": float(v.get("max_price", 100.0)),
        "month_sale_volume_range_min": int(v.get("min_monthly_sales", 300)),
        "star_range_min": float(v.get("min_rating", 3.8)),
    }
    if view_key == VIEW_A:
        args["comment_count_range_max"] = int(v.get("max_ratings", 1000))
        days = int(v.get("max_listing_days", 365))
        args["online_date_range_min"] = (today_d - timedelta(days=days)).isoformat()
        args["online_date_range_max"] = today_d.isoformat()
    elif view_key == VIEW_B:
        args["comment_count_range_min"] = int(v.get("min_ratings", 300))
        args["comment_count_range_max"] = int(v.get("max_ratings", 5000))
        if v.get("max_listing_days") is not None:
            days = int(v["max_listing_days"])
            args["online_date_range_min"] = (today_d - timedelta(days=days)).isoformat()
            args["online_date_range_max"] = today_d.isoformat()
    if v.get("max_rating") is not None:
        args["star_range_max"] = float(v["max_rating"])
    return args


# ---------------------------------------------------------------------------
# R2：category_search 两级漏斗 + category_tree 共享节点去重（复用 tree_scanner）
# ---------------------------------------------------------------------------
def dedupe_category_tree(tree):
    return tree_scanner.dedupe_category_tree(tree)


def extract_category_search_metrics(payload):
    """从 category_search_from_top_node / category_search_all 回执提取 node_id → 一级指标。"""
    items = []
    if isinstance(payload, list):
        items = [x for x in payload if isinstance(x, dict)]
    elif isinstance(payload, dict):
        for key in ("data", "items", "categories", "list", "result"):
            v = payload.get(key)
            if isinstance(v, list):
                items = [x for x in v if isinstance(x, dict)]
                break
            if isinstance(v, dict):
                for k2 in ("items", "categories", "list"):
                    if isinstance(v.get(k2), list):
                        items = [x for x in v[k2] if isinstance(x, dict)]
                        break
                if items:
                    break
    out = {}
    for it in items:
        nid = str(it.get("node_id") or it.get("nodeId") or it.get("id") or "").strip()
        if nid:
            out[nid] = it
    return out


def build_two_level_category_plan(leaves, category_search_payload=None, metrics_by_node=None,
                                  site="US", config=None, stage2_tools=("category_report", "category_products")):
    """两级漏斗：先用廉价 category_search/初筛指标淘汰，再只为晋级叶安排 category_report/category_products。"""
    metrics = dict(metrics_by_node or {})
    if category_search_payload is not None:
        metrics.update(extract_category_search_metrics(category_search_payload))
    return tree_scanner.build_two_level_plan(
        leaves, metrics_by_node=metrics, site=site, config=config, stage2_tools=stage2_tools)


def build_screen_plan(months, categories, config, views=(VIEW_A, VIEW_B), max_pages=2,
                      include_sorftime=True, today=None, site="US"):
    """生成远端直筛调用计划（SellerSprite product_research + market_research + Sorftime 可选）。"""
    jobs = []
    for month in months:
        for cat in categories:
            target = dict(cat)
            target.setdefault("id", cat.get("id") or cat.get("node_id"))
            for view in views:
                for page in range(1, max(1, int(max_pages)) + 1):
                    try:
                        args = build_product_research_args(view, month, target, config, page=page, site=site)
                        err = validate_tool_args("product_research", args, "sellersprite")
                    except Exception as exc:
                        args, err = None, [str(exc)]
                    jobs.append({
                        "source": "sellersprite", "tool": "product_research",
                        "month": month, "category_id": target.get("id"),
                        "view": view, "page": page, "args": args, "valid": not err, "errors": err,
                        "role": "primary_direct_screen",
                    })
                if include_sorftime and not bool((config or {}).get('sorftime_monthly_paused', False)):
                    try:
                        args = build_sorftime_history_args(view, month, target, config, page=1,
                                                           site=site, today=today)
                        err = validate_tool_args("product_search_from_history", args, "sorftime")
                    except Exception as exc:
                        args, err = None, [str(exc)]
                    jobs.append({
                        "source": "sorftime", "tool": "product_search_from_history",
                        "month": month, "category_id": target.get("id"),
                        "view": view, "page": 1, "args": args, "valid": not err, "errors": err,
                        "role": "sorftime_native_range_sync",
                    })
            try:
                margs = build_market_research_args(month, target, config, page=1, site=site)
                merr = validate_tool_args("market_research", margs, "sellersprite")
            except Exception as exc:
                margs, merr = None, [str(exc)]
            jobs.append({
                "source": "sellersprite", "tool": "market_research",
                "month": month, "category_id": target.get("id"),
                "view": None, "page": 1, "args": margs, "valid": not merr, "errors": merr,
                "role": "market_brand_concentration",
            })
    return {
        "schema_version": "screen-plan-v1",
        "months": list(months),
        "categories": [{"id": c.get("id"), "label": c.get("label"),
                        "sorftime_node_id": c.get("sorftime_node_id"),
                        "sellersprite_node_id_path": c.get("sellersprite_node_id_path")} for c in categories],
        "views": list(views),
        "sorftime_monthly_paused": bool((config or {}).get("sorftime_monthly_paused", False)),
        "include_sorftime_effective": bool(include_sorftime and not (config or {}).get("sorftime_monthly_paused", False)),
        "max_pages": max_pages,
        "jobs": jobs,
        "job_count": len(jobs),
    }


# ---------------------------------------------------------------------------
# 本地二筛
# ---------------------------------------------------------------------------
def _filters_rules():
    filters = load_json(FILTERS_PATH) or {}
    brand_pats = []
    for r in filters.get("brand_rules") or []:
        for pat in r.get("patterns") or []:
            brand_pats.append((r.get("id"), pat.lower()))
    return filters, brand_pats


def scan_battery_circuit(text):
    hits = []
    if not text:
        return hits
    for idx, rx in BATTERY_CIRCUIT_COMPILED:
        m = rx.search(str(text))
        if m:
            hits.append({"rule_index": idx, "pattern": rx.pattern, "match": m.group(0)})
    return hits


def _to_float(v, default=None):
    try:
        if v is None:
            return default
        x = float(v)
        return x if x == x else default
    except Exception:
        return default


def _parse_available_ms(row):
    ms = row.get("available_date_ms") or row.get("availableDate")
    if isinstance(ms, (int, float)) and ms > 0:
        return int(ms)
    s = row.get("online_date") or row.get("available_date")
    if s:
        try:
            return int(datetime.strptime(str(s)[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp() * 1000)
        except Exception:
            return None
    return None


def listing_age_days(row, today=None):
    ms = _parse_available_ms(row)
    if not ms:
        return None
    d = today if isinstance(today, date) else date.today()
    today_ms = int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp() * 1000)
    return max(0, (today_ms - ms) // 86400000)


def matches_view(row, view_key, config, today=None):
    v = _view_cfg(config, view_key)
    if not v:
        return False
    price = _to_float(row.get("price"))
    units = _to_float(row.get("units_total_full") if row.get("units_total_full") is not None else row.get("units"))
    rating = _to_float(row.get("rating"))
    ratings = _to_float(row.get("ratings"))
    if price is None or price < float(v.get("min_price", 17.99)) or price > float(v.get("max_price", 100.0)):
        return False
    if units is None or units < float(v.get("min_monthly_sales", 300)):
        return False
    if rating is None or rating < float(v.get("min_rating", 3.8)):
        return False
    if v.get("max_rating") is not None and rating > float(v["max_rating"]):
        return False
    if view_key == VIEW_A:
        if ratings is None or ratings > float(v.get("max_ratings", 1000)):
            return False
        age = row.get("listing_age_days")
        if age is None:
            age = listing_age_days(row, today=today)
        if age is None or age > int(v.get("max_listing_days", 365)):
            return False
    elif view_key == VIEW_B:
        if ratings is None or ratings < float(v.get("min_ratings", 300)):
            return False
        if ratings > float(v.get("max_ratings", 5000)):
            return False
        max_days = v.get("max_listing_days")
        if max_days is not None:
            age = row.get("listing_age_days")
            if age is None:
                age = listing_age_days(row, today=today)
            if age is None or age > int(max_days):
                return False
    return True


def _classic_old_rule(row, config):
    leaf = str(row.get("leaf_node_id") or row.get("leaf") or "")
    title = str(row.get("title") or "").lower()
    for rule in (config or {}).get("classic_old_category_rules") or []:
        if not isinstance(rule, dict):
            continue
        if leaf and leaf in [str(x) for x in (rule.get("leaf_node_ids") or [])]:
            return rule
        for kw in rule.get("title_keywords") or []:
            k = str(kw or "").strip().lower()
            if k and k in title:
                return rule
    return None


def classic_old_status(row, config, today=None):
    """V4.2 经典老品类排除：老链接剔除；2024 后新跟卖同款降级 Watch 并标注审慎。"""
    rule = _classic_old_rule(row, config)
    if not rule:
        return {"matched": False}
    d = today if isinstance(today, date) else date.today()
    age = row.get("listing_age_days")
    if age is None:
        age = listing_age_days(row, today=d)
    ms = _parse_available_ms(row)
    launch = None
    if ms:
        launch = datetime.fromtimestamp(ms / 1000.0, timezone.utc).date().isoformat()
    cutoff = str(rule.get("listing_cutoff_date") or "2024-01-01")[:10]
    max_age = int(rule.get("max_listing_age_days") or (config or {}).get("view_b_max_listing_age_days", 730))
    old = bool((launch and launch[:10] < cutoff) or (age is not None and age > max_age))
    return {
        "matched": True, "rule_id": rule.get("id") or "classic_old_category",
        "label": rule.get("label") or "", "launch_date": launch,
        "listing_age_days": age, "max_listing_age_days": max_age,
        "listing_cutoff_date": cutoff, "is_old_listing": old,
        "excluded": bool(rule.get("exclude_old_listings", True) and old),
        "is_new_follower": not old,
        "badge": rule.get("new_follower_badge") or "⏳ 经典老品类跟卖（审慎）",
        "new_follower_verdict": rule.get("new_follower_verdict") or "Watch",
    }


def _view_b_other_thresholds_ok(row, v):
    price = _to_float(row.get("price"))
    units = _to_float(row.get("units_total_full") if row.get("units_total_full") is not None else row.get("units"))
    rating = _to_float(row.get("rating"))
    ratings = _to_float(row.get("ratings"))
    if price is None or price < float(v.get("min_price", 17.99)) or price > float(v.get("max_price", 100.0)):
        return False
    if units is None or units < float(v.get("min_monthly_sales", 500)):
        return False
    if rating is None or rating < float(v.get("min_rating", 3.8)):
        return False
    if v.get("max_rating") is not None and rating > float(v["max_rating"]):
        return False
    if ratings is None or ratings < float(v.get("min_ratings", 300)):
        return False
    if ratings > float(v.get("max_ratings", 5000)):
        return False
    return True


def local_second_screen(row, config, today=None):
    """本地二筛：返回 (reasons, views_matched)。reasons 为空即通过。"""
    reasons = []
    title = html_mod.unescape(str(row.get("title") or ""))
    brand = str(row.get("brand") or "")
    category_path = str(row.get("category_path") or "")
    price = _to_float(row.get("price"))
    if price is None or price <= 0:
        reasons.append("zero_price_anomaly")
    # 78 条零电池/零电路正则（标题 + 类目 + 品牌）
    hits = scan_battery_circuit(" ".join([title, category_path, brand]))
    if hits:
        reasons.append("battery_circuit_78:" + hits[0]["pattern"][:60])
    # 护肤 / EPA / 110V 红线
    scan_text = " ".join([title, category_path])
    for rid, rx in REDLINE_PATTERNS:
        if rx.search(scan_text):
            reasons.append(rid)
    # V4.2 非电硬红线：食品/化学品/香薰蜡块/医疗诊断试纸（标题 + 类目路径，配置化永久词库）
    scan_low = scan_text.lower()
    non_electric = (config or {}).get("non_electric_redline_rules") or {}
    if non_electric.get("enabled", True):
        for cat_id, cat_cfg in (non_electric.get("categories") or {}).items():
            kws = [str(k or "").strip().lower() for k in (cat_cfg.get("category_keywords") or []) if str(k or "").strip()]
            if any(k in scan_low for k in kws):
                reasons.append(cat_id)
    # V4.2 经典老爆款品类排除表：老链接剔除；新跟卖打标（进入 Watch 审慎）
    classic = classic_old_status(row, config, today=today)
    if classic.get("matched"):
        row["classic_old_rule_id"] = classic.get("rule_id")
        row["classic_old_launch_date"] = classic.get("launch_date")
        if classic.get("excluded"):
            reasons.append("classic_old_category:%s" % classic.get("rule_id"))
        elif classic.get("is_new_follower"):
            row["classic_old_follower"] = True
            row["classic_old_badge"] = classic.get("badge")
    # 大牌 / IP / 敏感类目黑名单（只读复用 03 filters-us.json）
    filters, brand_pats = _filters_rules()
    b_low = brand.lower()
    for rid, pat in brand_pats:
        if re.search(r"(?<![a-z0-9])" + re.escape(pat) + r"(?![a-z0-9])", b_low):
            reasons.append("brand:%s" % rid)
            break
    for r in filters.get("title_rules") or []:
        for pat in r.get("patterns") or []:
            if re.search(pat, title, re.I):
                reasons.append("title:%s" % r.get("id"))
                break
        else:
            continue
        break
    ## 超大品牌黑名单（配置化，追加 Bedsure / CGK / Beckham）
    giant_brands = config.get("giant_brand_blacklist") or ["Bedsure", "CGK", "Beckham"]
    for gb in giant_brands:
        gb_s = str(gb or "").strip().lower()
        if gb_s and gb_s in b_low:
            reasons.append("giant_brand_blacklist:%s" % gb_s)
            break
    for r in filters.get("category_rules") or []:
        if any(str(pat).lower() in category_path.lower() for pat in (r.get("patterns") or [])):
            reasons.append("category:%s" % r.get("id"))
            break
    # 自营 / FBA 份额本地防线
    seller = str(row.get("seller") or row.get("sellerName") or "")
    seller_id = str(row.get("sellerId") or row.get("seller_id") or "")
    if "amazon" in seller.lower() or seller_id == "ATVPDKIKX0DER":
        reasons.append("amazon_self_operated")
    fulfillment = str(row.get("fulfillment") or "").upper()
    if fulfillment and fulfillment not in ("FBA", "AMZ"):
        reasons.append("non_fba:" + fulfillment)
    fba_fee = _to_float(row.get("fba_fee") if row.get("fba_fee") is not None else row.get("fba"))
    if fba_fee is not None and price and price > 0 and fba_fee / price > 0.45:
        reasons.append("fba_fee_ratio_gt_45pct")
    # 巨头护城河本地拦截：评论 > 5,000 且非极低分痛点（rating > 4.3 或无评分）→ 中小卖家切不进去
    giant_max = float(config.get("giant_max_ratings", 5000))
    giant_low_thr = float(config.get("giant_low_score_pain_max_rating", 4.3))
    ratings_val = _to_float(row.get("ratings"))
    rating_val = _to_float(row.get("rating"))
    if ratings_val is not None and ratings_val > giant_max and (rating_val is None or rating_val > giant_low_thr):
        reasons.append("giant_moat_ratings_gt_%d" % int(giant_max))
    # 双视角精确门槛
    views = []
    if matches_view(row, VIEW_A, config, today=today):
        views.append(VIEW_A)
    if matches_view(row, VIEW_B, config, today=today):
        views.append(VIEW_B)
    if not views:
        reasons.append("not_in_view_a_or_b")
        vb = _view_cfg(config, VIEW_B)
        if vb and _view_b_other_thresholds_ok(row, vb) and vb.get("max_listing_days") is not None:
            age = row.get("listing_age_days")
            if age is None:
                age = listing_age_days(row, today=today)
            if age is not None and age > int(vb["max_listing_days"]):
                reasons.append("view_b_listing_age_gt_%dd" % int(vb["max_listing_days"]))
    row["views_matched"] = views
    return sorted(set(reasons)), views


def is_concrete_leaf(value) -> bool:
    """只认纯数字叶子节点 id；根 slug（如 home-garden）或空值一律不算具体叶子。"""
    s = str(value or "").strip()
    return bool(s) and s.isdigit()


def _last_numeric_segment(path):
    for part in reversed(str(path or "").split(":")):
        p = part.strip()
        if p.isdigit():
            return p
    return ""


def _deepest_sorftime_numeric_node(value):
    """Sorftime 真实 sub_category（如 [["Name","14978414011",29,"20261215"]]）→ 最深数字节点 id。"""
    best = ""

    def is_node_token(tok):
        s = str(tok or "").strip()
        return s.isdigit() and len(s) >= 4 and not re.fullmatch(r"20\d{6}", s)

    def walk(v):
        nonlocal best
        if isinstance(v, dict):
            for key in ("node_id", "nodeId", "node_id_path", "nodeIdPath", "leaf_node_id"):
                if v.get(key) is not None:
                    s = flatten_text(v.get(key))
                    cand = _last_numeric_segment(s) if ":" in s else (s.strip() if s.strip().isdigit() else "")
                    if cand:
                        best = cand
            for x in v.values():
                walk(x)
        elif isinstance(v, (list, tuple)):
            if len(v) >= 2 and isinstance(v[1], (str, int)) and not isinstance(v[1], bool) and is_node_token(v[1]):
                best = str(v[1]).strip()
                for x in v[2:]:
                    if isinstance(x, (list, tuple, dict)):
                        walk(x)
                return
            for x in v:
                if isinstance(x, (list, tuple, dict)):
                    walk(x)
                elif isinstance(x, str) and is_node_token(x):
                    best = x.strip()
        elif isinstance(v, str):
            s = v.strip()
            cand = _last_numeric_segment(s) if ":" in s else (s if is_node_token(s) else "")
            if cand:
                best = cand

    walk(value)
    return best


def normalize_product_research_item(it, month=None, view=None):
    asin = flatten_text(it.get("asin"))
    node_path = flatten_text(it.get("nodeIdPath"))
    leaf = _last_numeric_segment(node_path)
    node_id = flatten_text(it.get("nodeId"))
    if is_concrete_leaf(node_id) and (not leaf or (":" not in node_path and node_id != leaf)):
        leaf = node_id
    if not is_concrete_leaf(leaf):
        leaf = ""
    price = _to_float(it.get("averagePrice") if it.get("averagePrice") not in (None, -1) else it.get("price"))
    return {
        "asin": asin,
        "title": html_mod.unescape(flatten_text(it.get("title"))).strip(),
        "brand": flatten_text(it.get("brand")),
        "parent_asin": flatten_text(it.get("parent") or it.get("parent_asin")),
        "price": price,
        "units": int(it.get("units") or 0) if it.get("units") is not None else None,
        "revenue": _to_float(it.get("revenue")),
        "rating": _to_float(it.get("rating")),
        "ratings": int(it.get("ratings") or 0) if it.get("ratings") is not None else None,
        "seller": flatten_text(it.get("sellerName") or it.get("seller")),
        "sellerId": flatten_text(it.get("sellerId")),
        "fulfillment": flatten_text(it.get("fulfillment")) or None,
        "fba": _to_float(it.get("fba")),
        "profit": _to_float(it.get("profit")),
        "available_date_ms": it.get("availableDate"),
        "category_path": flatten_text(it.get("nodeLabelPath")),
        "node_id_path": node_path,
        "leaf_node_id": leaf,
        "bsr": it.get("bsr"),
        "variations": it.get("variations"),
        "image_url": flatten_text(it.get("imageUrl")),
        "source": "sellersprite.product_research",
        "source_view": view,
        "source_month": month,
        "months_seen": [month] if month else [],
        "view_tags": [view] if view else [],
    }


def flatten_text(value, sep=":"):
    """安全递归扁平化任意值（str/list[list[...]]/dict/int/float/bool/None）为字符串，根治 join TypeError。"""
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, dict):
        parts = []
        for k, v in value.items():
            s = flatten_text(v, sep)
            if s and s not in parts:
                parts.append(s)
        return sep.join(parts)
    if isinstance(value, (list, tuple, set)):
        parts = []
        for x in value:
            s = flatten_text(x, sep)
            if s and s not in parts:
                parts.append(s)
        return sep.join(parts)
    return str(value)


def _flatten_category(value):
    """Sorftime category / sub_category 可能是 list[str]、list[list[...]]、dict 或 None → 类目路径文本。"""
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        for key in ("name", "label", "category_name", "title", "path"):
            if value.get(key):
                return flatten_text(value.get(key))
        return flatten_text(value)
    if isinstance(value, (list, tuple)):
        if value and all(isinstance(x, str) for x in value):
            return ":".join(x.strip() for x in value if x and x.strip())
        parts = []
        for item in value:
            if isinstance(item, (list, tuple)):
                # 真实 Sorftime sub_category: [name, node_id, rank, date]，取首个非数字名称
                name = ""
                for x in item:
                    if isinstance(x, str) and not x.strip().isdigit() and not re.fullmatch(r"\d{8}", x.strip()):
                        name = x.strip()
                        break
                if not name:
                    name = flatten_text(item)
                if name and name not in parts:
                    parts.append(name)
            elif isinstance(item, dict):
                s = _flatten_category(item)
                if s and s not in parts:
                    parts.append(s)
            elif item is not None:
                s = flatten_text(item)
                if s and s not in parts:
                    parts.append(s)
        return ":".join(parts)
    return flatten_text(value)


def normalize_sorftime_item(it, target=None, month=None, view=None):
    asin = flatten_text(it.get("asin"))
    node_path = (target or {}).get("sellersprite_node_id_path") or flatten_text(it.get("node_id_path"))
    # 叶子只认真实最深层数字节点：item 自带数字 leaf / 数字 nodeIdPath / sub_category 最深数字节点；
    # 绝不回退 target 根 slug（home-garden 等）或根路径，否则会把跨叶商品混聚成假专题。
    leaf = ""
    raw_leaf = flatten_text(it.get("leaf_node_id"))
    if is_concrete_leaf(raw_leaf):
        leaf = raw_leaf
    if not leaf:
        item_path = flatten_text(it.get("nodeIdPath") or it.get("node_id_path"))
        if item_path:
            cand = _last_numeric_segment(item_path)
            if is_concrete_leaf(cand):
                leaf = cand
    if not leaf:
        leaf = _deepest_sorftime_numeric_node(it.get("sub_category"))
    if not is_concrete_leaf(leaf):
        leaf = ""
    cat_path = _flatten_category(it.get("category_path")) if it.get("category_path") else ""
    if not cat_path:
        cat = _flatten_category(it.get("category"))
        sub = _flatten_category(it.get("sub_category"))
        cat_path = ":".join(x for x in [cat, sub] if x)
    price = _to_float(flatten_text(it.get("price")) if it.get("price") is not None else None)
    # 真实 Sorftime 回执：ratings 字段为星级(重复/浮点)，rating_count 为评分数；兼容多种命名
    star = None
    for key in ("star_rating", "rating", "ratings"):
        if it.get(key) is not None:
            v = _to_float(it.get(key))
            if v is not None and v <= 5.5:
                star = v
                break
    rating_count = None
    for key in ("rating_count", "ratings_count", "comment_count", "review_count"):
        if it.get(key) is not None:
            try:
                rating_count = int(float(it.get(key)))
            except Exception:
                rating_count = None
            break
    return {
        "asin": asin,
        "title": html_mod.unescape(flatten_text(it.get("title"))).strip(),
        "brand": flatten_text(it.get("brand")),
        "parent_asin": flatten_text(it.get("parent_asin") or it.get("parent")),
        "price": price,
        "units": int(it.get("monthly_sales_volume") or 0) if it.get("monthly_sales_volume") is not None else None,
        "revenue": _to_float(it.get("monthly_sales_amount")),
        "rating": star,
        "ratings": rating_count,
        "seller": flatten_text(it.get("buybox_seller") or it.get("seller_name") or it.get("seller")),
        "sellerId": flatten_text(it.get("buybox_seller_id") or it.get("seller_id")),
        "fulfillment": "FBA" if it.get("is_fba") else None,
        "fba": _to_float(it.get("fba_fee")),
        "profit": _to_float(it.get("profit")),
        "available_date_ms": _parse_available_ms({"online_date": flatten_text(it.get("online_date"))}),
        "category_path": cat_path,
        "node_id_path": node_path,
        "leaf_node_id": leaf,
        "bsr": it.get("subcategory_rank") or it.get("category_rank"),
        "variations": it.get("variation_count"),
        "image_url": flatten_text(it.get("main_image")),
        "source": "sorftime.product_search_from_history",
        "source_view": view,
        "source_month": month,
        "months_seen": [month] if month else [],
        "view_tags": [view] if view else [],
    }


def aggregate_candidate_rows(rows):
    """把同 ASIN 多行（双视角/双月份/双源）合并为一条，保留月份集合与视角集合。"""
    out = {}
    for r in rows or []:
        asin = (r or {}).get("asin")
        if not asin:
            continue
        cur = out.get(asin)
        if cur is None:
            cur = dict(r)
            cur["months_seen"] = sorted(set(r.get("months_seen") or ([r["source_month"]] if r.get("source_month") else [])))
            cur["view_tags"] = sorted(set(r.get("view_tags") or ([r["source_view"]] if r.get("source_view") else [])))
            cur["source_views"] = list(cur["view_tags"])
            out[asin] = cur
        else:
            for m in r.get("months_seen") or ([r["source_month"]] if r.get("source_month") else []):
                if m and m not in cur["months_seen"]:
                    cur["months_seen"].append(m)
            cur["months_seen"].sort()
            for v in r.get("view_tags") or ([r["source_view"]] if r.get("source_view") else []):
                if v and v not in cur["view_tags"]:
                    cur["view_tags"].append(v)
            cur["view_tags"].sort()
            cur["source_views"] = list(cur["view_tags"])
            if r.get("source") and r["source"] not in str(cur.get("source") or ""):
                cur["source"] = (cur.get("source") or "") + "+" + r["source"]
            for k in ("units", "revenue", "price", "rating", "ratings", "profit", "fba"):
                if r.get(k) is not None and (cur.get(k) is None or (isinstance(r[k], (int, float)) and r[k] > cur[k] and k in ("units", "revenue", "ratings"))):
                    cur[k] = r[k]
            if not cur.get("title") and r.get("title"):
                cur["title"] = r["title"]
            if not cur.get("category_path") and r.get("category_path"):
                cur["category_path"] = r["category_path"]
            if not cur.get("parent_asin") and r.get("parent_asin"):
                cur["parent_asin"] = r["parent_asin"]
    for cur in out.values():
        cur["months_seen_count"] = len(cur.get("months_seen") or [])
        if cur.get("units") is not None:
            cur["units_total_full"] = cur["units"]
        cur.setdefault("listing_age_days", listing_age_days(cur))
    return out


def _extract_payload_items(payload):
    if isinstance(payload, list):
        return [x for x in payload if isinstance(x, dict)]
    if isinstance(payload, dict):
        d = payload.get("data")
        if isinstance(d, list):
            return [x for x in d if isinstance(x, dict)]
        if isinstance(d, dict):
            if isinstance(d.get("items"), list):
                return [x for x in d["items"] if isinstance(x, dict)]
            if isinstance(d.get("data"), list):
                return [x for x in d["data"] if isinstance(x, dict)]
        if isinstance(payload.get("items"), list):
            return [x for x in payload["items"] if isinstance(x, dict)]
    return []


def parse_screen_receipt(doc):
    """解析 execute_screen_plan 落盘回执 → 归一化候选行列表。"""
    if not isinstance(doc, dict):
        return []
    source = doc.get("source") or ""
    tool = doc.get("tool") or ""
    args = doc.get("args") or {}
    payload = doc.get("payload") or {}
    req = args.get("request") if isinstance(args.get("request"), dict) else args
    month = None
    if isinstance(req, dict):
        m = req.get("month") or req.get("search_time")
        if m:
            s = str(m).replace("-", "")[:6]
            month = "%s-%s" % (s[:4], s[4:6])
    items = _extract_payload_items(payload)
    if tool == "product_research":
        view = doc.get("view")
        return [normalize_product_research_item(it, month=month, view=view) for it in items]
    if tool == "product_search_from_history":
        view = doc.get("view")
        target = doc.get("target") or {}
        return [normalize_sorftime_item(it, target=target, month=month, view=view) for it in items]
    return []


def extract_market_metrics(payload):
    """从 market_research 回执提取同类目大盘指标。"""
    if not isinstance(payload, dict):
        return None
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    items = data.get("items") if isinstance(data, dict) else []
    if not items:
        return None
    it = items[0]
    keys = ["nodeLabelName", "nodeIdPath", "nodeLabelPath", "totalProducts", "totalUnits", "totalRevenue",
            "avgUnits", "avgRevenue", "avgPrice", "avgRatings", "avgRating", "avgProfit", "avgBsr",
            "amazonSelfProportion", "ebcProportion", "fbaProportion", "fbmProportion",
            "top3ProductCrn", "top3BrandCrn", "top10ProductCrn", "top10BrandCrn",
            "l1NewRatio", "l3NewRatio", "l6NewRatio", "l12NewRatio", "returnRatio", "avgReturnRatio"]
    metrics = {k: it.get(k) for k in keys if k in it}
    metrics["month"] = None
    return metrics
