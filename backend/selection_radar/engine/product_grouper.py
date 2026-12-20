#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""V4.2 机会组聚合器（Opportunity Groups）。

双层合并同类产品，彻底消灭左栏重复水钻 / 马克笔 / 同款变体堆叠：
  第一层：同站点 + 产品核心形态族（可配置正则：水钻套装 / 马克笔与画笔套装 / 钻石画套装 /
          烧烤笼 / 贴纸手账 / 宠物磨牙咬胶 / 宠物碗垫 等）
  第二层：同站点 + 同 leaf_node_id + 标题核心词相似度（Jaccard ≥ 阈值）兜底
只在「同站点」内合并；跨叶节点但同核心形态族（如 3 款水钻跨 17269957011 / 12896171）
合并为 1 个机会组；组内保留全部单品明细（供右侧组内切换与横向对比），绝不丢数据。
"""
from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

from runtime_paths import runtime_config_path
DEFAULT_CONFIG_PATH = runtime_config_path()

_STOP = {
    "the", "and", "for", "with", "of", "to", "in", "on", "a", "an", "by", "from", "or",
    "kit", "kits", "set", "sets", "pack", "packs", "pcs", "piece", "pieces", "color", "colors",
    "new", "gift", "gifts", "men", "women", "kids", "adults", "diy", "large", "mini",
}

DEFAULT_RULES = {
    "title_similarity_threshold": 0.55,
    "fallback_same_leaf_similarity": True,
    "min_members": 2,
    "families": [
        {"id": "rhinestone_kit", "label": "水钻套装", "priority": 10,
         "include": r"\b(?:rhinestones?|bedazzl\w*|jelly\s+gems?)\b", "exclude": ""},
        {"id": "grill_basket", "label": "烧烤笼", "priority": 15,
         "include": r"\bgrill\s+basket\b", "exclude": ""},
        {"id": "diamond_painting_kit", "label": "钻石画套装", "priority": 20,
         "include": r"\bdiamond\s+(?:painting|art)\b|\bgem\s+art\b", "exclude": r"rhinestone|bedazzl"},
        {"id": "3d_printer_filament", "label": "3D打印PLA耗材", "priority": 25,
         "include": r"\b3d\s+printer\s+filament\b|\bpla(?:\+)?\s*[\d.]*\b.*\bfilament\b|\bfilament\b.*\bpla\b", "exclude": r"bulb|light|lamp"},
        {"id": "marker_brush_kit", "label": "马克笔与画笔套装", "priority": 30,
         "include": r"\bmarkers?\b|\bpaint\s+pens?\b|\bwatercolor\s+(?:kit|set)\b|\bbrush\s*(?:&|and)\s*sketchbook\b",
         "exclude": ""},
        {"id": "sticker_journal_kit", "label": "贴纸手账", "priority": 40,
         "include": r"\bstickers?\b|\bscrapbook\w*\b|\bjunk\s+journal\w*\b|\bjournaling\b", "exclude": ""},
        {"id": "canvas_yarn_bag", "label": "可定制帆布毛线/钩针包", "priority": 45,
         "include": r"\b(?:canvas\s+)?yarn\s+(?:storage\s+)?bag\b|\bpersonalized\s+crochet\s+bag\b|\bcrochet\s+(?:yarn\s+)?bag\b.*\b(?:canvas|yarn|personalized)\b", "exclude": r"bulb|light|lamp"},
        {"id": "pet_chew_toy", "label": "宠物磨牙咬胶", "priority": 50,
         "include": r"\b(?:chew|teether|teething|squeak)\w*\b|\b(?:dog|cat|puppy)\s+(?:toy|toys)\b", "exclude": ""},
        {"id": "pet_bowl_mat", "label": "宠物碗垫", "priority": 60,
         "include": r"\b(?:pet|dog|cat)\s+(?:bowl|feeder|placemat|mat)\b|\bslow\s+feeder\b|\blitter\s+mat\b", "exclude": ""},
    ],
}


def load_rules(config=None):
    cfg = config
    if not isinstance(cfg, dict):
        try:
            cfg = json.loads(DEFAULT_CONFIG_PATH.read_text(encoding="utf-8"))
        except Exception:
            cfg = {}
    rules = (cfg or {}).get("opportunity_group_rules") or {}
    merged = dict(DEFAULT_RULES)
    merged.update({k: v for k, v in rules.items() if k in ("title_similarity_threshold", "fallback_same_leaf_similarity", "min_members")})
    families = rules.get("families")
    if isinstance(families, list) and families:
        merged["families"] = families
    merged["families"] = sorted(
        [f for f in merged["families"] if isinstance(f, dict) and f.get("id")],
        key=lambda f: (int(f.get("priority") or 999), str(f.get("id"))))
    return merged


def _tokens(title):
    words = re.findall(r"[a-z0-9äöüß]+", str(title or "").lower())
    return {w for w in words if len(w) >= 2 and w not in _STOP}


def title_similarity(a, b):
    ta, tb = _tokens(a), _tokens(b)
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / float(len(ta | tb))


def match_family(item, families):
    title = str((item or {}).get("title") or "")
    for fam in families:
        inc = fam.get("include")
        exc = fam.get("exclude")
        try:
            if inc and not re.search(inc, title, re.I):
                continue
            if exc and re.search(exc, title, re.I):
                continue
        except re.error:
            continue
        return fam
    return None


def _verdict_rank(v):
    return {"Go": 0, "Watch": 1, "NoGo": 2}.get(v, 3)


def _best_member_sort_key(it):
    c = (it or {}).get("commercial") or {}
    return (
        _verdict_rank(c.get("verdict")),
        -float(c.get("total_score") or 0),
        -float(it.get("monthly_sales") or 0),
        str(it.get("asin") or ""),
    )


def _style_meta(styles, it, label):
    styles = styles if isinstance(styles, dict) else {}
    st = styles.get(it.get("asin")) if isinstance(styles.get(it.get("asin")), dict) else {}
    style_label = str(st.get("label") or "").strip()
    diff = str(st.get("diff") or "").strip()
    if not style_label:
        style_label = str(it.get("brand") or "").strip() or ("%s 款" % (label or "同类"))
    return style_label, diff


def _member_summary(it, styles=None, family_label=""):
    c = (it or {}).get("commercial") or {}
    pain = ((it or {}).get("reviews") or {}).get("pain") or {}
    style_label, appearance_diff = _style_meta(styles, it, family_label)
    return {
        "asin": it.get("asin"),
        "site": str(it.get("site") or "US").upper(),
        "title": it.get("title") or "",
        "brand": it.get("brand") or "",
        "price": it.get("price"),
        "currency": it.get("currency") or (("EUR" if str(it.get("site") or "US").upper() == "DE" else "USD")),
        "rating": it.get("rating"),
        "ratings_count": it.get("ratings_count"),
        "monthly_sales": it.get("monthly_sales"),
        "verdict": c.get("verdict") or "",
        "verdict_label": c.get("verdict_label") or "",
        "total_score": round(float(c.get("total_score") or 0), 1),
        "leaf_node_id": str(it.get("leaf_node_id") or ""),
        "category_path": it.get("category_path") or "",
        "pain_labels": [str(x.get("label") or "") for x in (pain.get("clusters") or []) if isinstance(x, dict) and x.get("label")][:3],
        "classic_old_follower": bool(c.get("classic_old_follower")),
        "classic_old_badge": c.get("classic_old_badge") or "",
        "pending_deep_verification": bool(c.get("pending_deep_verification")),
        "style_label": style_label,
        "appearance_diff": appearance_diff,
        "launch_date": it.get("launch_date") or "",
        "listing_url": it.get("listing_url") or "",
        "bestseller_url": it.get("bestseller_url") or "",
        "cn_short_name": it.get("cn_short_name") or "",
        "cn_intro": it.get("cn_intro") or "",
        "first_seen_date": it.get("first_seen_date") or "",
        "is_new": bool(it.get("is_new")),
    }


def _common_pains(members):
    counts = Counter()
    for it in members:
        pain = ((it or {}).get("reviews") or {}).get("pain") or {}
        for cl in pain.get("clusters") or []:
            if not isinstance(cl, dict):
                continue
            label = str(cl.get("label") or "").strip()
            if not label:
                continue
            counts[label] += int(cl.get("count") or 1)
    return [{"label": k, "count": v} for k, v in counts.most_common(4)]


def _group_payload(key, meta, members):
    members_sorted = sorted(members, key=_best_member_sort_key)
    non_nogo = [m for m in members_sorted if ((m.get("commercial") or {}).get("verdict") != "NoGo")]
    rep = (non_nogo or members_sorted)[0]
    rep_c = rep.get("commercial") or {}
    verdict = rep_c.get("verdict") or "Watch"
    scores = [float(((m.get("commercial") or {}).get("total_score")) or 0) for m in members_sorted]
    prices = [float(m.get("price")) for m in members if m.get("price") is not None]
    sales = sum(float(m.get("monthly_sales") or 0) for m in members)
    ratings = sum(float(m.get("ratings_count") or 0) for m in members)
    site = meta["site"]
    family = meta["family"]
    label = family.get("label") or family.get("id") or "同类机会组"
    leaf_ids = sorted({str(m.get("leaf_node_id") or "") for m in members if m.get("leaf_node_id")})
    match_kind = meta.get("match") or "family"
    if match_kind == "family":
        reason = "同站点 %s + 核心形态族「%s」%d 款合并讨论%s" % (
            site, label, len(members),
            ("（跨 %d 个叶节点：%s）" % (len(leaf_ids), ", ".join(leaf_ids))) if len(leaf_ids) > 1 else "")
    else:
        reason = "同站点 %s + 同叶 %s + 标题核心词相似度 ≥ 阈值，%d 款合并讨论" % (
            site, ", ".join(leaf_ids) or "—", len(members))
    return {
        "group_id": meta["group_id"],
        "site": site,
        "family_id": family.get("id") or meta["group_id"],
        "label": label,
        "title": "📦 合并讨论 · %s（共 %d 款）" % (label, len(members)),
        "match_kind": match_kind,
        "member_asins": [m["asin"] for m in members_sorted],
        "member_count": len(members),
        "representative_asin": rep.get("asin"),
        "representative": _member_summary(rep, family.get("styles"), label),
        "members": [_member_summary(m, family.get("styles"), label) for m in members_sorted],
        "verdict": verdict,
        "verdict_label": rep_c.get("verdict_label") or verdict,
        "total_score": round(float(rep_c.get("total_score") or 0), 1),
        "best_score": round(max(scores) if scores else 0.0, 1),
        "avg_score": round(sum(scores) / len(scores), 1) if scores else 0.0,
        "leaf_node_ids": leaf_ids,
        "price_min": min(prices) if prices else None,
        "price_max": max(prices) if prices else None,
        "monthly_sales_total": int(sales),
        "ratings_total": int(ratings),
        "common_pains": _common_pains(members_sorted),
        "merge_reason": reason,
    }


def build_groups(items, config=None):
    """把 items 聚合成机会组；同时原地给每个 item 写入 opportunity_group 轻量索引。"""
    rules = load_rules(config)
    min_members = max(2, int(rules.get("min_members") or 2))
    families = rules.get("families") or []
    threshold = float(rules.get("title_similarity_threshold") or 0.55)

    buckets = {}
    ungrouped = []
    for it in items or []:
        site = str(it.get("site") or "US").upper()
        fam = match_family(it, families)
        if fam:
            key = ("family", site, fam.get("id"))
            b = buckets.setdefault(key, {"site": site, "family": fam, "members": [], "match": "family"})
            b["members"].append(it)
        else:
            ungrouped.append(it)

    if rules.get("fallback_same_leaf_similarity", True):
        by_leaf = {}
        for it in ungrouped:
            leaf = str(it.get("leaf_node_id") or "")
            site = str(it.get("site") or "US").upper()
            if leaf:
                by_leaf.setdefault((site, leaf), []).append(it)
        for (site, leaf), arr in by_leaf.items():
            if len(arr) < 2:
                continue
            visited = set()
            for start in arr:
                if start.get("asin") in visited:
                    continue
                comp = [start]
                visited.add(start.get("asin"))
                stack = [start]
                while stack:
                    cur = stack.pop()
                    for other in arr:
                        if other.get("asin") in visited:
                            continue
                        if title_similarity(cur.get("title"), other.get("title")) >= threshold:
                            visited.add(other.get("asin"))
                            comp.append(other)
                            stack.append(other)
                if len(comp) >= min_members:
                    key = ("leaf", site, leaf)
                    b = buckets.setdefault(key, {
                        "site": site,
                        "family": {"id": "leaf_%s" % leaf, "label": "同叶相似款"},
                        "members": [], "match": "leaf_similarity",
                    })
                    b["members"].extend(comp)

    groups = []
    for key, meta in buckets.items():
        members = meta["members"]
        if len(members) < min_members:
            continue
        kind, site, fid = key
        if kind == "family":
            gid = "grp:%s:%s" % (site.lower(), fid)
        else:
            gid = "grp:%s:leaf:%s" % (site.lower(), fid)
        meta["group_id"] = gid
        payload = _group_payload(key, meta, members)
        groups.append(payload)

    # item 索引（轻量，不重复内嵌图片/正文）
    by_gid = {g["group_id"]: g for g in groups}
    for it in items or []:
        it["opportunity_group"] = None
    for g in groups:
        for m in g["members"]:
            it = next((x for x in (items or []) if x.get("asin") == m["asin"] and
                       str(x.get("site") or "US").upper() == g["site"]), None)
            if it is None:
                continue
            it["opportunity_group"] = {
                "group_id": g["group_id"],
                "label": g["label"],
                "title": g["title"],
                "member_count": g["member_count"],
                "member_asins": g["member_asins"],
                "representative_asin": g["representative_asin"],
                "is_representative": it.get("asin") == g["representative_asin"],
                "site": g["site"],
            }
    groups.sort(key=lambda g: (
        _verdict_rank(g.get("verdict")), -float(g.get("total_score") or 0),
        -float((g.get("representative") or {}).get("monthly_sales") or 0), g["group_id"]))
    return groups


def summarize_groups(groups, items, config=None):
    """给前端/审计用的分组统计。"""
    merged_items = sum(g.get("member_count", 0) for g in groups or [])
    return {
        "schema_version": "opportunity-groups-summary-v1",
        "groups_count": len(groups or []),
        "merged_items_count": merged_items,
        "cards_saved": len(groups or []) * 0 + sum(max(0, int(g.get("member_count", 0)) - 1) for g in groups or []),
        "items_count": len(items or []),
        "cards_count": len(items or []) - sum(max(0, int(g.get("member_count", 0)) - 1) for g in groups or []),
        "rules": load_rules(config),
    }
