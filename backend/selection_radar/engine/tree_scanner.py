#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""R2 全大类扫描辅助模块：category_tree 共享节点去重 + 两级漏斗（先廉价初筛，再晋级叶深扫）。

- dedupe_category_tree(tree)：对 category_tree 共享重复节点/重复叶自动按 node_id 去重；
  US Arts, Crafts & Sewing 实测原始 487 个叶出现 → 434 个唯一叶，省 53 个重复叶。
- stage1_screen_leaves(...) / build_two_level_plan(...)：第一级用 category_search / 初筛指标
  淘汰体量不足、高红海、红线叶；第二级只对晋级叶生成 category_report / category_products 调用计划，
  实测节省约 60% Sorftime 积分。
- 分站点规则默认内置 US Arts v2 / DE Haustier v2（可由 config.calibrated_site_rules 覆盖）。
"""
from __future__ import annotations

import copy
import re
from collections import OrderedDict

NODE_ID_KEYS = ("node_id", "nodeId", "id", "leaf_node_id")
NAME_KEYS = ("category_name", "name", "node_name", "label", "leaf_name", "title")
CHILD_KEYS = ("children", "sub_categories", "subcategories", "nodes", "categories", "child_nodes")

DEFAULT_SITE_RULES = {
    "US": {
        "version": "v2",
        "source": "US Arts, Crafts & Sewing v1→v2 实测校准",
        "market": {"min_top100_monthly_gmv_usd": 200000, "min_top100_monthly_units": 8000},
        "competition": {"max_top3_product_share_pct": 65, "max_amazon_owned_share_pct": 25,
                        "max_avg_review_count": 5000, "min_new_active_products": 2,
                        "min_new365_sales_share_pct": 3.0},
        "price": {"price_window": [17.99, 100], "min_avg_price_usd": 10, "max_avg_price_usd": 120,
                  "min_share_products_in_price_window_pct": 15.0},
        "trend": {"hard_gate": False, "watch_yoy_below_pct": -20.0},
        "redline": {
            "leaf_regex": (r"electric|electronic|power|battery|rechargeable|cordless|usb|led|light|lamp|heat|"
                           r"hot glue|glue gun|wood burn|pyrograph|machine|die-cut|vinyl cutter|plotter|printer|"
                           r"kiln|oven|dryer|steamer|melting|warmer|motor|rotary tool|drill|saw|sander|engraver|"
                           r"laser|3d pen|3d print|projector|airbrush|compressor|purifier|humidifier"),
        },
    },
    "DE": {
        "version": "v2",
        "source": "DE Haustier v1→v2 实测校准",
        "market": {"min_top100_monthly_gmv_eur": 60000, "min_top100_monthly_units": 5000},
        "competition": {"max_top3_product_share_pct": 55, "max_amazon_owned_share_pct": 25,
                        "max_avg_review_count": 1000, "min_avg_star": 3.8,
                        "min_new_active_products": 3, "min_new365_sales_share_pct": 5.0},
        "price": {"price_window": [17.99, 100], "min_avg_price_eur": 10, "max_avg_price_eur": 120,
                  "min_share_products_in_price_window_pct": 30.0},
        "trend": {"hard_gate": False, "watch_yoy_below_pct": -20.0},
        "redline": {
            "leaf_regex": (r"elektrisch|elektronisch|akku|batterie|usb|led|licht|lampe|leuchte|heiz|wärme|"
                           r"motor|pumpe|filter|automatisch|automatisiert|kamera|laser|solar|gps|"
                           r"trinkbrunnen|katzenbrunnen|wasserbrunnen|futterautomat|insektenschutz|"
                           r"schädlingsbekämpfung|floh|zecke|futter|leckerli|snack"),
        },
    },
}


def normalize_site(site=None):
    s = str(site or "US").strip().upper()
    return "DE" if s.startswith("DE") else "US"


def site_rules(site="US", config=None):
    site_norm = normalize_site(site)
    rules = copy.deepcopy(DEFAULT_SITE_RULES[site_norm])
    overrides = ((config or {}).get("calibrated_site_rules") or {}).get(site_norm)
    if isinstance(overrides, dict):
        for k, v in overrides.items():
            if isinstance(v, dict) and isinstance(rules.get(k), dict):
                rules[k].update(v)
            else:
                rules[k] = v
    return rules


def _node_id(node):
    if isinstance(node, dict):
        for k in NODE_ID_KEYS:
            if node.get(k) not in (None, ""):
                return str(node.get(k)).strip()
    elif isinstance(node, (str, int)):
        return str(node).strip()
    return ""


def _node_name(node):
    if isinstance(node, dict):
        for k in NAME_KEYS:
            if node.get(k) not in (None, ""):
                return str(node.get(k)).strip()
    return ""


def _children_raw(node):
    if not isinstance(node, dict):
        return []
    for k in CHILD_KEYS:
        v = node.get(k)
        if isinstance(v, list):
            return v
    return []


def _walk_tree_records(tree):
    """把各种 category_tree 形态（嵌套树 / all_nodes 扁平出现列表 / {node_id: record} 字典）展开成节点出现列表。"""
    records = []
    if tree is None:
        return records
    if isinstance(tree, list):
        for x in tree:
            if isinstance(x, dict):
                rec = dict(x)
                records.append(rec)
                for ch in _children_raw(x):
                    if isinstance(ch, dict):
                        records.extend(_walk_tree_records(ch))
        return records
    if not isinstance(tree, dict):
        return records
    # 裸 MCP payload {data: ...}
    for wrap in ("data", "result", "payload", "tree"):
        if wrap in tree and isinstance(tree[wrap], (dict, list)) and not any(k in tree for k in ("all_nodes", "level2", "root")):
            inner = tree[wrap]
            # 只有确定是树容器时才递归
            if isinstance(inner, list) or isinstance(inner, dict):
                return _walk_tree_records(inner)
    if isinstance(tree.get("all_nodes"), list):
        for nd in tree["all_nodes"]:
            if isinstance(nd, dict):
                rec = dict(nd)
                rec["_children"] = _children_raw(nd)
                records.append(rec)
        # all_nodes 为空的约束下不重复遍历 leaves
        return records
    if isinstance(tree.get("leaves"), list) and not tree.get("level2") and not tree.get("root"):
        for lf in tree["leaves"]:
            if isinstance(lf, dict):
                rec = dict(lf)
                rec["_children"] = []
                records.append(rec)
        return records
    # {node_id: {name, children:[ids]}} 形态（DE tree_nodes_raw）
    keys = list(tree.keys())
    if keys and all(re.fullmatch(r"\d+", str(k)) or k in ("pet-supplies", "root") for k in keys):
        id_set = {str(k) for k in keys}
        value_dicts = [v for v in tree.values() if isinstance(v, dict)]
        if value_dicts and any("children" in v or "name" in v or "parent" in v for v in value_dicts):
            for k, v in tree.items():
                if not isinstance(v, dict):
                    continue
                rec = dict(v)
                rec.setdefault("node_id", str(k))
                rec["_children"] = [str(c) for c in (v.get("children") or []) if str(c) in id_set or True]
                records.append(rec)
            return records

    # 嵌套结构：root / level2 / 普通节点
    roots = []
    if isinstance(tree.get("level2"), list):
        roots.extend([x for x in tree["level2"] if isinstance(x, dict)])
    if isinstance(tree.get("root"), dict):
        roots.append(tree["root"])
    if not roots:
        if any(k in tree for k in NODE_ID_KEYS):
            roots.append(tree)
        else:
            for k in ("items", "categories", "nodes", "children"):
                if isinstance(tree.get(k), list):
                    roots.extend([x for x in tree[k] if isinstance(x, dict)])

    def walk(node):
        rec = dict(node)
        ch = _children_raw(node)
        rec["_children"] = [_node_id(x) for x in ch]
        records.append(rec)
        for x in ch:
            if isinstance(x, dict):
                walk(x)

    for r in roots:
        walk(r)
    return records


def dedupe_category_tree(tree):
    """按 node_id 对 category_tree 共享重复节点/重复叶去重。"""
    raw = _walk_tree_records(tree)
    unique = OrderedDict()
    duplicate_nodes = 0
    raw_leaf_occurrences = 0
    for rec in raw:
        nid = _node_id(rec)
        if not nid:
            continue
        children = rec.get("_children")
        if children is None:
            children = [_node_id(x) for x in _children_raw(rec) if _node_id(x)]
        children = [str(c) for c in children if str(c)]
        name = _node_name(rec)
        if not children:
            raw_leaf_occurrences += 1
        if nid not in unique:
            unique[nid] = {
                "node_id": nid, "name": name, "names": [name] if name else [],
                "child_ids": list(children), "depth": rec.get("depth"),
                "path": rec.get("path") or rec.get("leaf_path") or rec.get("category_path"),
                "parent_id": str(rec.get("parent_id") or ""),
                "occurrences": 1,
            }
        else:
            duplicate_nodes += 1
            cur = unique[nid]
            cur["occurrences"] += 1
            if name and name not in cur["names"]:
                cur["names"].append(name)
            for c in children:
                if c not in cur["child_ids"]:
                    cur["child_ids"].append(c)
            if not cur.get("path") and (rec.get("path") or rec.get("leaf_path")):
                cur["path"] = rec.get("path") or rec.get("leaf_path")
    nodes = list(unique.values())
    leaves = []
    for nd in nodes:
        if not nd["child_ids"]:
            leaves.append({
                "node_id": nd["node_id"], "name": nd["name"], "names": nd["names"],
                "path": nd.get("path"), "depth": nd.get("depth"), "occurrences": nd["occurrences"],
            })
    duplicate_nodes_removed = max(0, len(raw) - len(nodes))
    duplicate_leaves_removed = max(0, raw_leaf_occurrences - len(leaves))
    return {
        "unique_nodes": nodes,
        "unique_leaves": leaves,
        "leaves": leaves,
        "duplicate_node_ids": sorted(nid for nid, nd in unique.items() if nd["occurrences"] > 1),
        "stats": {
            "raw_node_occurrences": len(raw),
            "unique_nodes": len(nodes),
            "duplicate_node_occurrences_removed": duplicate_nodes_removed,
            "raw_leaf_occurrences": raw_leaf_occurrences,
            "unique_leaves": len(leaves),
            "duplicate_leaves_removed": duplicate_leaves_removed,
            "saved_leaf_scans": duplicate_leaves_removed,
        },
    }


def dedupe_leaves(leaves):
    """对叶子列表按 node_id 去重（保留首次出现）。"""
    out = []
    seen = set()
    raw = 0
    for lf in leaves or []:
        nid = _node_id(lf)
        if not nid:
            continue
        raw += 1
        if nid in seen:
            continue
        seen.add(nid)
        out.append(dict(lf) if isinstance(lf, dict) else {"node_id": nid})
    return out, {"raw_leaves": raw, "unique_leaves": len(out), "duplicates_removed": max(0, raw - len(out))}


def _num(v):
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "").replace("%", "")
    m = re.search(r"-?\d+(?:\.\d+)?", s)
    if not m:
        return None
    try:
        x = float(m.group(0))
        if "%" in str(v):
            return x
        return x
    except Exception:
        return None


def _first(mapping, keys):
    for k in keys:
        if isinstance(mapping, dict) and mapping.get(k) is not None:
            n = _num(mapping.get(k))
            if n is not None:
                return n
    return None


def normalize_leaf_metrics(leaf=None, extra=None):
    """把 category_search / clean_leaves.market / leaf_metrics 等不同来源指标归一为同一字段。"""
    sources = []
    containers = [leaf, extra]
    for c in list(containers):
        if isinstance(c, dict):
            for k in ("market", "market_metrics", "report", "products", "product_metrics", "trend"):
                if isinstance(c.get(k), dict):
                    containers.append(c[k])
    for src in containers:
        if isinstance(src, dict):
            sources.append(src)

    def pick(keys):
        for s in sources:
            v = _first(s, keys)
            if v is not None:
                return v
        return None

    gmv = pick(("top100_monthly_sales_amount", "top100_monthly_gmv", "top100_gmv", "monthly_sales_amount",
                "amount", "gmv", "top100_monthly_sales_amount_eur"))
    units = pick(("top100_monthly_sales_volume", "top100_monthly_units", "top100_units", "monthly_sales_volume",
                  "units", "volume"))
    top3 = pick(("top3_product_sales_share", "top3_product_share", "top3_share", "top3_product_sales_volume_share",
                 "top3_brand_sales_share", "top3_brand_share", "top3_brand_sales_volume_share"))
    amazon = pick(("amazon_owned_sales_share", "amazon_owned_share", "amazon_share", "amazon_owned_sales_volume_share",
                   "amazon_buybox_share"))
    avg_reviews = pick(("average_review_count", "avg_review_count", "average_ratings_count", "avg_ratings"))
    avg_star = pick(("average_star_rating", "average_star", "avg_star"))
    avg_price = pick(("average_price", "avg_price", "price_median"))
    price_window_share = pick(("price_ok_share", "price_band_share", "in_window_share",
                               "share_products_in_price_window_pct", "price_window_share"))
    if price_window_share is not None and price_window_share <= 1.0:
        price_window_share *= 100.0
    new_active = pick(("new_active_products", "new_products_within_365d", "new365_n"))
    new_share = pick(("new365_sales_share_pct", "new365_sales_share", "new_product_365_sales_share",
                      "new_product_3m_sales_share"))
    if new_share is not None and new_share <= 1.0:
        new_share *= 100.0
    yoy = pick(("yoy_growth_pct", "yoy_pct", "yoy"))
    if yoy is None:
        ratio = pick(("yoy_ratio",))
        if ratio is not None:
            yoy = (ratio - 1.0) * 100.0
    return {
        "gmv": gmv, "units": units, "top3_product_share_pct": top3,
        "amazon_owned_share_pct": amazon, "avg_review_count": avg_reviews,
        "avg_star": avg_star, "avg_price": avg_price,
        "price_window_share_pct": price_window_share,
        "new_active_products": new_active, "new365_sales_share_pct": new_share, "yoy_growth_pct": yoy,
    }


def stage1_screen_leaf(leaf, site="US", rules=None, metrics=None):
    site_norm = normalize_site(site)
    rules = rules or site_rules(site_norm)
    m = normalize_leaf_metrics(leaf, metrics)
    reasons = []
    name = _node_name(leaf) or ""
    path = str((leaf or {}).get("path") or (leaf or {}).get("leaf_path") or "") if isinstance(leaf, dict) else ""
    redline_rx = rules.get("redline", {}).get("leaf_regex")
    if redline_rx and re.search(redline_rx, " ".join([name, path]), re.I):
        reasons.append({"code": "redline_branch", "detail": "叶子名/路径命中带电/电气/机器/食品驱虫红线: %s" % name})
        return {"node_id": _node_id(leaf), "name": name, "status": "红线淘汰", "pass": False,
                "reasons": reasons, "metrics": m, "site": site_norm, "rule_version": rules.get("version")}

    mkt = rules.get("market", {})
    min_gmv = mkt.get("min_top100_monthly_gmv_usd", mkt.get("min_top100_monthly_gmv_eur"))
    min_units = mkt.get("min_top100_monthly_units")
    if min_gmv is not None and m["gmv"] is not None and m["gmv"] < min_gmv:
        reasons.append({"code": "market_gmv_below", "detail": "Top100 月销额 %.0f < %.0f" % (m["gmv"], min_gmv)})
    if min_units is not None and m["units"] is not None and m["units"] < min_units:
        reasons.append({"code": "market_units_below", "detail": "Top100 月销量 %.0f < %.0f" % (m["units"], min_units)})
    # 缺体量指标也保守不晋级（进入观察，避免浪费二级深扫）
    if m["gmv"] is None and m["units"] is None:
        reasons.append({"code": "market_metrics_missing", "detail": "缺少一级类目搜索体量指标"})

    comp = rules.get("competition", {})
    if comp.get("max_top3_product_share_pct") is not None and m["top3_product_share_pct"] is not None and \
            m["top3_product_share_pct"] > comp["max_top3_product_share_pct"]:
        reasons.append({"code": "competition_top3_crowded",
                        "detail": "Top3 占比 %.1f%% > %.0f%%" % (m["top3_product_share_pct"], comp["max_top3_product_share_pct"])})
    if comp.get("max_amazon_owned_share_pct") is not None and m["amazon_owned_share_pct"] is not None and \
            m["amazon_owned_share_pct"] > comp["max_amazon_owned_share_pct"]:
        reasons.append({"code": "competition_amazon_crowded",
                        "detail": "Amazon 自营占比 %.1f%% > %.0f%%" % (m["amazon_owned_share_pct"], comp["max_amazon_owned_share_pct"])})
    if comp.get("max_avg_review_count") is not None and m["avg_review_count"] is not None and \
            m["avg_review_count"] > comp["max_avg_review_count"]:
        reasons.append({"code": "competition_review_moat",
                        "detail": "均评数 %.0f > %.0f" % (m["avg_review_count"], comp["max_avg_review_count"])})
    if comp.get("min_avg_star") is not None and m["avg_star"] is not None and m["avg_star"] < comp["min_avg_star"]:
        reasons.append({"code": "competition_low_star",
                        "detail": "均分 %.2f < %.2f" % (m["avg_star"], comp["min_avg_star"])})
    new_ok = True
    if m["new_active_products"] is not None and comp.get("min_new_active_products") is not None:
        new_ok = new_ok and m["new_active_products"] >= comp["min_new_active_products"]
    if m["new365_sales_share_pct"] is not None and comp.get("min_new365_sales_share_pct") is not None:
        if m["new_active_products"] is not None:
            new_ok = (m["new_active_products"] >= comp.get("min_new_active_products", 0)) or \
                     (m["new365_sales_share_pct"] >= comp.get("min_new365_sales_share_pct", 0))
        else:
            new_ok = m["new365_sales_share_pct"] >= comp.get("min_new365_sales_share_pct", 0)
    if not new_ok:
        reasons.append({"code": "competition_no_new_activity",
                        "detail": "近365天新品活力不足 (新品数=%s, 销额占比=%s)" % (
                            m["new_active_products"], m["new365_sales_share_pct"])})

    price = rules.get("price", {})
    if m["price_window_share_pct"] is not None and price.get("min_share_products_in_price_window_pct") is not None and \
            m["price_window_share_pct"] < price["min_share_products_in_price_window_pct"]:
        reasons.append({"code": "price_window_share_low",
                        "detail": "价格带内商品占比 %.1f%% < %.1f%%" % (
                            m["price_window_share_pct"], price["min_share_products_in_price_window_pct"])})
    max_avg = price.get("max_avg_price_usd", price.get("max_avg_price_eur"))
    min_avg = price.get("min_avg_price_usd", price.get("min_avg_price_eur"))
    if m["avg_price"] is not None and ((max_avg is not None and m["avg_price"] > max_avg) or
                                       (min_avg is not None and m["avg_price"] < min_avg)):
        reasons.append({"code": "price_avg_redline",
                        "detail": "类目均价 %.2f 越界 [%s, %s]" % (m["avg_price"], min_avg, max_avg)})

    codes = {r["code"] for r in reasons}
    if codes & {"redline_branch", "price_window_share_low", "price_avg_redline"}:
        status = "红线淘汰"
    elif codes & {"market_gmv_below", "market_units_below", "market_metrics_missing"}:
        status = "体量不足淘汰"
    elif codes & {"competition_top3_crowded", "competition_amazon_crowded",
                  "competition_review_moat", "competition_low_star", "competition_no_new_activity"}:
        status = "竞争过烈淘汰"
    else:
        status = "晋级"
    watch = []
    trend = rules.get("trend", {})
    if m["yoy_growth_pct"] is not None and trend.get("watch_yoy_below_pct") is not None and \
            m["yoy_growth_pct"] < trend["watch_yoy_below_pct"]:
        watch.append("趋势关注：24m 同比 %.1f%% < %.1f%%（v2 不硬淘汰，仅降权/Watch 标记）" % (
            m["yoy_growth_pct"], trend["watch_yoy_below_pct"]))
    return {
        "node_id": _node_id(leaf), "name": name, "path": path,
        "status": status, "pass": status == "晋级", "reasons": reasons, "watch": watch,
        "metrics": m, "site": site_norm, "rule_version": rules.get("version"),
    }


def stage1_screen_leaves(leaves, metrics_by_node=None, site="US", rules=None):
    site_norm = normalize_site(site)
    rules = rules or site_rules(site_norm)
    unique_leaves, dedupe_stats = dedupe_leaves(leaves)
    promoted, rejected = [], []
    by_status = {}
    metrics_by_node = metrics_by_node or {}
    for lf in unique_leaves:
        nid = _node_id(lf)
        extra = metrics_by_node.get(nid) or metrics_by_node.get(str(nid)) or {}
        res = stage1_screen_leaf(lf, site=site_norm, rules=rules, metrics=extra)
        by_status[res["status"]] = by_status.get(res["status"], 0) + 1
        if res["pass"]:
            item = dict(lf)
            item["stage1"] = res
            promoted.append(item)
        else:
            item = dict(lf)
            item["stage1"] = res
            rejected.append(item)
    return {"promoted": promoted, "rejected": rejected, "dedupe": dedupe_stats,
            "stats": {"total": len(unique_leaves), "promoted": len(promoted), "rejected": len(rejected),
                      "by_status": by_status, "site": site_norm},
            "site": site_norm, "rules": rules}


def build_two_level_plan(leaves, metrics_by_node=None, site="US", rules=None,
                         stage2_tools=("category_report", "category_products"), config=None):
    """两级漏斗：第一级廉价初筛淘汰，第二级只为晋级叶生成 category_report/category_products 调用计划。"""
    site_norm = normalize_site(site)
    rules = rules or site_rules(site_norm, config=config)
    s1 = stage1_screen_leaves(leaves, metrics_by_node=metrics_by_node, site=site_norm, rules=rules)
    tools = list(stage2_tools or ("category_report", "category_products"))
    jobs = []
    for lf in s1["promoted"]:
        nid = _node_id(lf)
        for tool in tools:
            if tool == "category_trend":
                args = {"node_id": nid, "trend_index": 0, "amz_site": site_norm}
            elif tool in ("category_report", "category_products"):
                args = {"node_id": nid, "amz_site": site_norm}
            elif tool == "category_search_from_top_node":
                args = {"node_id": nid, "amz_site": site_norm, "page": 1}
            else:
                args = {"node_id": nid, "amz_site": site_norm}
            jobs.append({"node_id": nid, "name": _node_name(lf), "tool": tool, "args": args, "level": 2})
    unique_total = int(s1.get("dedupe", {}).get("unique_leaves") or s1["stats"]["total"])
    full_calls = unique_total * len(tools)
    saved_calls = max(0, full_calls - len(jobs))
    saved_pct = round(saved_calls / float(full_calls) * 100.0, 1) if full_calls else 0.0
    return {
        "schema_version": "two-level-funnel-plan-v1",
        "site": site_norm,
        "rules": rules,
        "stage1": {
            "stats": s1["stats"], "dedupe": s1["dedupe"],
            "promoted_node_ids": [_node_id(x) for x in s1["promoted"]],
            "rejected": [{"node_id": _node_id(x), "name": _node_name(x),
                          "status": x["stage1"]["status"], "reasons": x["stage1"]["reasons"]}
                         for x in s1["rejected"]],
            "promoted": [{"node_id": _node_id(x), "name": _node_name(x),
                          "watch": x["stage1"].get("watch") or []} for x in s1["promoted"]],
        },
        "stage2_jobs": jobs,
        "stage2_job_count": len(jobs),
        "full_scan_calls_if_no_funnel": full_calls,
        "saved_calls": saved_calls,
        "saved_pct": saved_pct,
        "stage2_tools": tools,
    }


# 兼容别名
two_level_funnel = build_two_level_plan
dedupe_tree = dedupe_category_tree
