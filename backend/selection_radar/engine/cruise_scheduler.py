#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""05 选品永动机三层节拍调度器（纯确定性 Python，零大模型 Token）。

模式（全部支持 --dry-run）：
  weekly-scan    每周 1 组（4/16 非电白名单根类目，4 周轮完 1 整圈）按 T0+T-1 滚动窗
                 SellerSprite product_research 双视角服务端直筛 + market_research(maxBrandCrn)
                 + Sorftime 原生 range（有分时；VendorError 单次熔断）；初筛入蓄水池，
                 已收录未毙单品 0 消耗累计 seen_months，同节点 ≥2 品牌自动聚合品类专题卡。
  daily-enrich   背压检查（未审阅 NEW ≥30 休眠 0 消耗）→ 每日 ≤5 审阅单元 / ≤50 MCP 调用硬闸门
                 → 深挖 + battery_guard 二次排雷（带电入黑名单并顺延补位）→ 重建工作台 + 早报。
  send-brief     纯 Python 调 lark-cli --as bot 推送 data/daily_brief_latest.md（绝不发空消息），落盘回执。
  go-tracker     读取 decisions_sync.json 老板 🟢Go 的 ASIN，轻量刷新 + 异动检测 + 品类拉黑同步。
  monthly-recap  月底结账复盘，生成 data/monthly_recap_YYYY-MM.md。
  status         一屏健康状态（可 --json）。
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import subprocess
import sys
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path

ENGINE = Path(__file__).resolve().parent
if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))
from runtime_paths import runtime_root, runtime_config_path  # noqa: E402

ROOT = runtime_root()
WS = ROOT

import battery_guard  # noqa: E402
import dedup_engine  # noqa: E402
import fetch_history  # noqa: E402
import screen_query  # noqa: E402

DEFAULT_CONFIG = runtime_config_path()
DEFAULT_DATA_DIR = ROOT / "data"
DEFAULT_STATE = DEFAULT_DATA_DIR / "cruise_state.json"
DEFAULT_QUEUE = DEFAULT_DATA_DIR / "candidate_queue.json"


def log(msg):
    print(msg, flush=True)


def _p(root=None, data_dir=None, config_path=None, state_path=None, queue_path=None, brief_path=None):
    root = Path(root) if root else ROOT
    data = Path(data_dir) if data_dir else root / "data"
    return {
        "root": root,
        "data_dir": data,
        "config": Path(config_path) if config_path else (root / "config" / "cruise_config.json"),
        "state": Path(state_path) if state_path else (data / "cruise_state.json"),
        "queue": Path(queue_path) if queue_path else (data / "candidate_queue.json"),
        "brief": Path(brief_path) if brief_path else (data / "daily_brief_latest.md"),
        "brief_log": data / "brief_send_log.jsonl",
        "recap_dir": data,
        "history_fetch": data / "history_fetch",
    }


def load_config(path=None):
    return dedup_engine.load_json(path or DEFAULT_CONFIG, {}) or {}


def validate_config(config):
    errs = []
    wl = config.get("whitelist_root_categories") or []
    if len(wl) != 16:
        errs.append("whitelist_root_categories must be 16, got %d" % len(wl))
    groups = config.get("weekly_groups") or []
    if len(groups) != 4:
        errs.append("weekly_groups must be 4, got %d" % len(groups))
    ids = [c.get("id") for c in wl]
    if len(set(ids)) != len(ids):
        errs.append("duplicate whitelist category ids")
    covered = []
    for gi, g in enumerate(groups):
        gids = g.get("category_ids") or []
        if len(gids) != int(config.get("weekly_categories_per_batch", 4)):
            errs.append("group %d size != weekly_categories_per_batch" % (gi + 1))
        covered.extend(gids)
    if sorted(covered) != sorted(ids):
        errs.append("weekly_groups do not exactly cover 16 whitelist categories")
    excluded_ids = {c.get("id") for c in (config.get("excluded_root_categories") or [])}
    if set(ids) & excluded_ids:
        errs.append("whitelist overlaps excluded_root_categories: %s" % sorted(set(ids) & excluded_ids))
    views = config.get("screen_views") or {}
    a = views.get(screen_query.VIEW_A) or {}
    b = views.get(screen_query.VIEW_B) or {}
    if (a.get("min_price") != 17.99 or a.get("max_listing_days") != 365 or a.get("max_ratings") != 1000
            or a.get("min_monthly_sales") != 300 or a.get("min_rating") != 3.8):
        errs.append("view A thresholds mismatch")
    if a.get("max_rating") is not None:
        errs.append("view A must not cap rating upper limit")
    if (b.get("min_price") != 17.99 or b.get("max_listing_days") != 730 or b.get("min_ratings") != 300
            or b.get("max_ratings") != 5000
            or b.get("min_monthly_sales") != 500 or b.get("min_rating") != 3.8):
        errs.append("view B thresholds mismatch")
    if int(config.get("view_b_max_listing_age_days", 0) or 0) != 730:
        errs.append("view_b_max_listing_age_days must be 730")
    if not isinstance(config.get("sorftime_monthly_paused"), bool):
        errs.append("sorftime_monthly_paused must be boolean")
    if not isinstance(config.get("feishu_brief_enabled"), bool):
        errs.append("feishu_brief_enabled must be boolean")
    if not (config.get("classic_old_category_rules") or []):
        errs.append("classic_old_category_rules must not be empty")
    if b.get("max_rating") is not None:
        errs.append("view B must not cap rating upper limit")
    if int(config.get("giant_max_ratings", 5000)) != 5000:
        errs.append("giant_max_ratings must be 5000")
    try:
        if int(config.get("sorftime_reserve_credits", 5000)) < 0:
            errs.append("sorftime_reserve_credits must be >= 0")
    except Exception:
        errs.append("sorftime_reserve_credits must be integer")
    gb = [str(x or "").strip().lower() for x in (config.get("giant_brand_blacklist") or [])]
    for brand in ("bedsure", "cgk", "beckham"):
        if brand not in gb:
            errs.append("giant_brand_blacklist missing %s" % brand)
    if int(config.get("cluster_min_brands", 2)) != 2:
        errs.append("cluster_min_brands must be 2")
    if "category_max_per_day" in config and config.get("category_max_per_day") not in (None, 0):
        errs.append("category_max_per_day must be removed (same-category daily cap abolished)")
    return errs


def load_state(path=None, root=None, data_dir=None, today=None):
    p = _p(root=root, data_dir=data_dir)
    state = dedup_engine.load_json(path or p["state"], None)
    if not isinstance(state, dict) or not state:
        state = dedup_engine.default_state(today)
    return dedup_engine.ensure_state(state, today)


def load_queue(path=None, root=None, data_dir=None):
    p = _p(root=root, data_dir=data_dir)
    q = dedup_engine.load_json(path or p["queue"], None)
    return dedup_engine.ensure_queue(q)


def save_state(state, path):
    state["updated_at"] = dedup_engine.now_iso()
    dedup_engine.save_json_atomic(Path(path), state)


def save_queue(queue, path):
    queue["updated_at"] = dedup_engine.now_iso()
    dedup_engine.save_json_atomic(Path(path), queue)


def load_decisions_raw(root=None, data_dir=None, decisions_path=None):
    if decisions_path:
        return dedup_engine.load_json(decisions_path, {}) or {}
    p = _p(root=root, data_dir=data_dir)
    for cand in (p["data_dir"] / "decisions_sync.json", p["data_dir"] / "decisions.json"):
        if cand.is_file():
            d = dedup_engine.load_json(cand, {})
            if isinstance(d, dict) and d:
                return d
    return {}


# ---------------------------------------------------------------------------
# Workspace -> state sync / bootstrap
# ---------------------------------------------------------------------------
def _batch_date_map(data_dir):
    out = {}
    batch_dir = Path(data_dir) / "batches"
    if not batch_dir.is_dir():
        return out
    for f in sorted(batch_dir.glob("*.json")):
        d = dedup_engine.load_json(f, {}) or {}
        gen_date = str(d.get("generated_at") or d.get("date") or "")[:10] or None
        for it in d.get("items") or []:
            if isinstance(it, dict) and it.get("asin"):
                out[it["asin"]] = it.get("new_date") or gen_date
    return out


def _shortlist_seen_months(data_dir):
    p = Path(data_dir) / "history_new_shortlist.json"
    d = dedup_engine.load_json(p, {}) or {}
    out = {}
    for it in d.get("items") or []:
        if not isinstance(it, dict) or not it.get("asin"):
            continue
        months = []
        for k in (it.get("units_by_month") or {}):
            mm = dedup_engine.yyyymm_to_iso(k)
            if mm and mm not in months:
                months.append(mm)
        if months:
            out[it["asin"]] = sorted(months)
    return out


def sync_state_from_workspace(state, today=None, config=None, root=None, data_dir=None, decisions_raw=None):
    p = _p(root=root, data_dir=data_dir)
    data_dir = p["data_dir"]
    today_s = dedup_engine.today_str(today)
    try:
        import build_workbench
        discovered, _sources = build_workbench.merge_discovered_items(data_dir, base_dir=p["root"])
    except Exception:
        discovered = []
    registry = dedup_engine.load_json(data_dir / "workbench_registry.json", {}) or {}
    new_asins = set(registry.get("new_asins") or [])
    batch_dates = _batch_date_map(data_dir)
    shortlist_months = _shortlist_seen_months(data_dir)
    manifest_doc = dedup_engine.load_json(data_dir / "stage1_clean_pool_manifest.json", {}) or {}
    stage1_date = str(manifest_doc.get("generated_at") or "")[:10] or None
    threshold = int((config or {}).get("evergreen_seen_months_threshold", 3))
    ledger = state.setdefault("asin_ledger", {})
    for it in discovered:
        asin = it.get("asin")
        if not asin:
            continue
        parent = ""
        try:
            dpath = (it.get("paths") or {}).get("asin_detail") or (it.get("paths") or {}).get("detail")
            if dpath and Path(dpath).is_file():
                raw = dedup_engine.load_json(dpath, {}) or {}
                if isinstance(raw.get("data"), dict):
                    raw = raw["data"]
                parent = str(raw.get("parent") or raw.get("parent_asin") or raw.get("parentAsin") or "")
        except Exception:
            parent = ""
        raw_leaf = str(it.get("leaf_node_id") or "").strip()
        leaf_val = raw_leaf if dedup_engine.is_concrete_leaf(raw_leaf) else ""
        meta = {
            "asin": asin, "title": it.get("title") or "", "brand": it.get("brand") or "",
            "parent_asin": parent, "leaf_node_id": leaf_val,
            "category_path": it.get("category_path") or "",
        }
        meta["category_key"] = dedup_engine.category_key(meta)
        rec = ledger.get(asin)
        if rec is None:
            rec = dedup_engine.upsert_ledger(
                state, asin, meta=meta, today=today, status="in_pool", is_new=(asin in new_asins),
                new_date=(it.get("new_date") or batch_dates.get(asin) or (stage1_date if asin in new_asins else None)))
        else:
            for k, v in meta.items():
                if v not in (None, ""):
                    if k == "parent_asin" and rec.get(k):
                        continue
                    rec[k] = v
            if rec.get("status") in (None, "", "candidate", "queued"):
                rec["status"] = "in_pool"
            if asin in new_asins:
                rec["is_new"] = True
                if not rec.get("new_date"):
                    rec["new_date"] = it.get("new_date") or batch_dates.get(asin) or stage1_date
        if not rec.get("seen_months"):
            seed_months = list(it.get("seen_months") or []) or shortlist_months.get(asin) or []
            rec["seen_months"] = sorted(set(dedup_engine.yyyymm_to_iso(m) for m in seed_months if m))
        rec["seen_count"] = len(rec["seen_months"])
        rec["evergreen_months"] = len(rec["seen_months"])
        rec["evergreen_cross_month"] = len(rec["seen_months"]) >= threshold
        if rec["status"] == "in_pool":
            dedup_engine.record_category_push(state, rec["category_key"], asin,
                                              today=(rec.get("new_date") or stage1_date or today_s))

    rej = dedup_engine.load_json(data_dir / "rejected_battery_audit.json", {}) or {}
    for it in rej.get("items") or []:
        asin = it.get("asin")
        if not asin:
            continue
        rec = ledger.get(asin)
        if rec is None:
            rec = dedup_engine.upsert_ledger(state, asin, meta={
                "asin": asin, "title": it.get("title") or "", "brand": it.get("brand") or "",
                "category_path": it.get("category") or "",
            }, today=today, status="rejected_battery", is_new=False)
        if rec.get("status") != "in_pool":
            rec["status"] = "rejected_battery"

    if config is not None:
        dedup_engine.refresh_category_cooldowns(state, today, config)
    if decisions_raw:
        dedup_engine.sync_decisions(state, decisions_raw, today=today, config=config)
    return state


def seed_pool_clusters(state, root=None, data_dir=None, today=None, config=None):
    p = _p(root=root, data_dir=data_dir)
    data_dir = p["data_dir"]
    try:
        import build_workbench
        discovered, _ = build_workbench.merge_discovered_items(data_dir, base_dir=p["root"])
    except Exception:
        return 0
    groups = {}
    for it in discovered:
        leaf = str(it.get("leaf_node_id") or "").strip()
        if dedup_engine.is_concrete_leaf(leaf):
            groups.setdefault("leaf:" + leaf, []).append(it)
    created = 0
    clusters = state.setdefault("clusters", {})
    ledger = state.get("asin_ledger") or {}
    for cat_key, items in groups.items():
        brands = {}
        for it in items:
            bkey = dedup_engine.normalize_brand(it.get("brand")) or ("asin:" + str(it.get("asin")))
            brands.setdefault(bkey, []).append(it)
        if len(brands) < int((config or {}).get("cluster_min_brands", 2)):
            continue
        reps = []
        for bkey, its in brands.items():
            for it in its:
                rec = ledger.get(it.get("asin")) or {}
                reps.append({
                    "asin": it.get("asin"), "title": it.get("title"), "brand": it.get("brand"),
                    "price": rec.get("price"), "rating": rec.get("rating"), "ratings": rec.get("ratings"),
                    "leaf_node_id": it.get("leaf_node_id"), "category_path": it.get("category_path"),
                    "seen_months": list(rec.get("seen_months") or []),
                    "evergreen_cross_month": bool(rec.get("evergreen_cross_month")),
                    "in_pool": True,
                })
        reps = reps[:int((config or {}).get("cluster_max_brands", 5))]
        cat_path = reps[0].get("category_path") or ""
        leaf_label = cat_path.split(":")[-1] if cat_path else cat_key
        market_metrics = {}
        for it in items:
            cr = (it.get("paths") or {}).get("category_report")
            if cr and Path(cr).is_file():
                raw = dedup_engine.load_json(cr, {}) or {}
                data = raw.get("data") if isinstance(raw.get("data"), dict) else raw
                if isinstance(data, dict):
                    for k in ("totalProducts", "totalUnits", "totalRevenue", "avgPrice", "avgRating", "avgRatings",
                              "avgProfit", "amazonSelfProportion", "top3BrandCrn", "top10ProductCrn"):
                        if k in data and data[k] is not None:
                            market_metrics[k] = data[k]
                    if market_metrics:
                        break
        cluster_id = "cluster:" + cat_key
        if cluster_id in clusters and clusters[cluster_id].get("status") == "pushed":
            continue
        clusters[cluster_id] = {
            "cluster_id": cluster_id, "kind": "niche_cluster", "status": "pushed",
            "category_key": cat_key, "leaf_node_id": cat_key.replace("leaf:", ""),
            "category_path": cat_path,
            "title": "🔥 品类机会专题 · %s（%d 品牌爆发）" % (leaf_label, len(brands)),
            "brand_count": len(brands), "brands": sorted(set(b.get("brand") or "" for b in reps)),
            "representatives": reps, "representative_asins": [r["asin"] for r in reps],
            "source_months": sorted(set(m for r in reps for m in (r.get("seen_months") or []))),
            "market_metrics": market_metrics, "dual_eval_status": "deep_evaluated",
            "cluster_rule": "同 leaf_node_id ≥%d 个不同品牌过筛高潜新品 → 合并品类机会专题卡（最多 Top%d）" % (
                int((config or {}).get("cluster_min_brands", 2)), int((config or {}).get("cluster_max_brands", 5))),
            "created_on": dedup_engine.today_str(today), "pushed_date": dedup_engine.today_str(today),
            "source": "existing_clean_pool_group",
        }
        created += 1
    return created


def compute_candidate_score(row):
    units = float(row.get("units_total_full") if row.get("units_total_full") is not None else (row.get("units") or 0))
    rating = float(row.get("rating") or 0)
    ratings = float(row.get("ratings") or 0)
    profit = float(row.get("profit") or 0)
    price = float(row.get("price") or 0)
    views = row.get("views_matched") or row.get("view_tags") or []
    bonus = 40.0 if screen_query.VIEW_A in views else 0.0
    return round(units * 0.5 + rating * 20.0 + max(0.0, 1000.0 - ratings) * 0.05 + profit * 0.2
                 + min(price, 100.0) * 0.2 + bonus, 1)


def seed_queue_from_history(state, queue, root=None, data_dir=None, today=None, config=None, limit=None):
    p = _p(root=root, data_dir=data_dir)
    data_dir = p["data_dir"]
    src = data_dir / "history_fetch" / "history_screened_candidates.json"
    doc = dedup_engine.load_json(src, {}) or {}
    passed = doc.get("passed") or []
    if not passed:
        return {"seeded": 0, "reason": "no_history_screened_file"}
    rows = []
    for it in passed:
        asin = it.get("asin")
        if not asin:
            continue
        node_path = str(it.get("node_id_path") or "")
        leaf = node_path.split(":")[-1] if node_path else ""
        months = [dedup_engine.yyyymm_to_iso(mk) for mk in (it.get("units_by_month") or {})]
        row = {
            "asin": asin, "title": it.get("title") or "", "brand": it.get("brand") or "",
            "parent_asin": it.get("parent_asin") or it.get("parent") or "",
            "price": it.get("price"), "rating": it.get("rating"), "ratings": it.get("ratings"),
            "units": it.get("units_total_full") if it.get("units_total_full") is not None else it.get("units"),
            "revenue": it.get("revenue"), "seller": it.get("seller"), "sellerId": it.get("sellerId"),
            "fulfillment": it.get("fulfillment") or "FBA", "fba": it.get("fba"), "profit": it.get("profit"),
            "available_date_ms": it.get("available_date_ms") or it.get("availableDate"),
            "category_path": it.get("category_path") or "", "node_id_path": node_path,
            "leaf_node_id": leaf, "bsr": it.get("bsr"), "variations": it.get("variations"),
            "source": "seed:history_screened_candidates",
            "months_seen": sorted(set(m for m in months if m)),
            "source_month": sorted(set(m for m in months if m))[-1] if months else None,
            "view_tags": [], "source_view": None,
        }
        row["listing_age_days"] = screen_query.listing_age_days(row, today=today)
        rows.append(row)
    rows.sort(key=lambda r: -compute_candidate_score(r))
    if limit:
        rows = rows[:int(limit)]
    passed_new = []
    rejected_counts = {}
    for row in rows:
        reasons, views = screen_query.local_second_screen(row, config, today=today)
        if reasons:
            for x in reasons:
                key = x.split(":")[0]
                rejected_counts[key] = rejected_counts.get(key, 0) + 1
            continue
        row["views_matched"] = views
        row["score"] = compute_candidate_score(row)
        passed_new.append(row)
    res = dedup_engine.process_screened_candidates(passed_new, state, queue, today, config,
                                                   months=dedup_engine.compute_rolling_window(today)["months"])
    return {"seeded_candidates": len(rows), "second_screen_passed": len(passed_new),
            "rejected_breakdown": rejected_counts, "result": res}


# ---------------------------------------------------------------------------
# Mode: weekly-scan
# ---------------------------------------------------------------------------
def weekly_group_for_cursor(config, cursor):
    groups = config.get("weekly_groups") or []
    if not groups:
        return 0, [], 0
    idx = int(cursor or 0) % len(groups)
    g = groups[idx]
    wl = {c["id"]: c for c in config.get("whitelist_root_categories") or []}
    cats = [wl[cid] for cid in (g.get("category_ids") or []) if cid in wl]
    return idx, cats, (idx + 1) % len(groups)


def parse_screen_receipts(files):
    rows = []
    for f in files or []:
        doc = dedup_engine.load_json(f, None)
        if not isinstance(doc, dict):
            continue
        if doc.get("tool") in ("product_research", "product_search_from_history"):
            rows.extend(screen_query.parse_screen_receipt(doc))
    return rows


def market_metrics_from_receipts(files):
    out = {}
    for f in files or []:
        doc = dedup_engine.load_json(f, None)
        if not isinstance(doc, dict) or doc.get("tool") != "market_research":
            continue
        metrics = screen_query.extract_market_metrics(doc.get("payload") or {})
        if metrics:
            metrics["month"] = doc.get("month")
            out[doc.get("category_id")] = metrics
    return out


def run_weekly_scan(config=None, state=None, queue=None, today=None, dry_run=False, root=None,
                    data_dir=None, state_path=None, queue_path=None, rows_override=None,
                    fetch_executor=None, include_sorftime=True, persist=True, decisions_raw=None):
    config = config or load_config()
    p = _p(root=root, data_dir=data_dir, state_path=state_path, queue_path=queue_path)
    today_d = dedup_engine.today_date(today)
    today_s = today_d.isoformat()
    window = dedup_engine.compute_rolling_window(today_d)
    decisions_raw = decisions_raw if decisions_raw is not None else load_decisions_raw(root=p["root"], data_dir=p["data_dir"])
    state = copy.deepcopy(state) if (dry_run and state is not None) else (state if state is not None else load_state(p["state"], today=today_d))
    queue = copy.deepcopy(queue) if (dry_run and queue is not None) else (queue if queue is not None else load_queue(p["queue"]))
    if state is None:
        state = dedup_engine.default_state(today_d)
    dedup_engine.ensure_state(state, today_d)
    dedup_engine.ensure_queue(queue)
    sync_state_from_workspace(state, today=today_d, config=config, root=p["root"], data_dir=p["data_dir"],
                              decisions_raw=decisions_raw)
    dedup_engine.refresh_category_cooldowns(state, today_d, config)

    cursor = int(state.get("category_cursor", 0))
    group_idx, cats, next_cursor = weekly_group_for_cursor(config, cursor)
    max_pages = int(config.get("max_pages_per_category_month", 2))
    sorftime_paused = bool(config.get("sorftime_monthly_paused", False))
    plan = screen_query.build_screen_plan(
        window["months"], cats, config, views=(screen_query.VIEW_A, screen_query.VIEW_B),
        max_pages=max_pages, include_sorftime=(include_sorftime and not sorftime_paused), today=today_d)
    invalid_jobs = [j for j in plan["jobs"] if not j.get("valid")]
    summary = {
        "mode": "weekly-scan", "dry_run": bool(dry_run), "today": today_s,
        "rolling_window": window,
        "category_cursor_before": cursor, "category_cursor_after": next_cursor,
        "group_index": group_idx + 1, "week_in_cycle": group_idx + 1,
        "categories_selected": [{"id": c["id"], "label": c["label"], "sorftime_node_id": c.get("sorftime_node_id")} for c in cats],
        "all_whitelist_count": len(config.get("whitelist_root_categories") or []),
        "excluded_blacklist_categories": len(config.get("excluded_root_categories") or []),
        "planned_calls": plan["job_count"],
        "planned_sellersprite": sum(1 for j in plan["jobs"] if j.get("source") == "sellersprite"),
        "planned_sorftime": sum(1 for j in plan["jobs"] if j.get("source") == "sorftime"),
        "sorftime_monthly_paused": sorftime_paused,
        "include_sorftime_requested": bool(include_sorftime),
        "planned_product_research": sum(1 for j in plan["jobs"] if j.get("tool") == "product_research"),
        "planned_market_research": sum(1 for j in plan["jobs"] if j.get("tool") == "market_research"),
        "invalid_jobs": len(invalid_jobs), "invalid_job_samples": invalid_jobs[:5],
    }
    if dry_run:
        unreviewed_new, _ = dedup_engine.count_unreviewed_new(state, decisions_raw)
        reserve = fetch_history.sorftime_reserve_credits(config)
        pre_sentinel = fetch_history.CreditSentinel(
            reserve_credits=reserve, credit_left=state.get("sorftime_credit_left"), name="weekly-scan")
        summary.update({
            "quota_used_today": dedup_engine.quota_used(state, today_d),
            "daily_max_mcp_calls": int(config.get("daily_max_mcp_calls", 50)),
            "sorftime_reserve_credits": reserve,
            "credit_sentinel_precheck": pre_sentinel.snapshot(),
            "queue_depth": sum(1 for it in queue["items"] if it.get("status") == "queued"),
            "unreviewed_new": unreviewed_new, "would_fetch": True,
        })
        return summary

    budget = max(0, int(config.get("daily_max_mcp_calls", 50)) - dedup_engine.quota_used(state, today_d))
    reserve = fetch_history.sorftime_reserve_credits(config)
    credit_sentinel = fetch_history.CreditSentinel(
        reserve_credits=reserve, credit_left=state.get("sorftime_credit_left"), name="weekly-scan")
    quota_lease = fetch_history.QuotaLease(limit=budget, name="weekly-scan", owner=today_s)
    fetch_summary = None
    receipts_files = []
    rows = list(rows_override or [])
    raw_row_count = len(rows)
    if fetch_executor is not None:
        fetch_summary = fetch_executor(plan, budget) or {}
        receipts_files = list(fetch_summary.get("files") or [])
    elif rows_override is None:
        call_fn = fetch_history.make_default_call_fn()
        fetch_summary = fetch_history.execute_screen_plan(
            plan, call_fn, p["history_fetch"], dry_run=False, force=False, budget_calls=budget,
            credit_sentinel=credit_sentinel, quota_lease=quota_lease)
        receipts_files = list(fetch_summary.get("files") or [])
    sentinel_snap = (fetch_summary or {}).get("credit_sentinel") or credit_sentinel.snapshot()
    lease_snap = (fetch_summary or {}).get("quota_lease") or quota_lease.snapshot()
    if sentinel_snap.get("credit_left") is not None:
        state["sorftime_credit_left"] = sentinel_snap["credit_left"]
    state["sorftime_credit_sentinel"] = sentinel_snap
    attempted = int((fetch_summary or {}).get("calls_attempted") or 0)
    if fetch_summary:
        dedup_engine.add_quota(state, today_d, attempted)

    if rows_override is None:
        raw_rows = parse_screen_receipts(receipts_files)
        agg = screen_query.aggregate_candidate_rows(raw_rows)
        rows = list(agg.values())
        raw_row_count = len(raw_rows)

    second_passed = []
    rejected_breakdown = {}
    for row in rows:
        reasons, views = screen_query.local_second_screen(row, config, today=today_d)
        if reasons:
            for rx in reasons:
                key = rx.split(":")[0]
                rejected_breakdown[key] = rejected_breakdown.get(key, 0) + 1
            continue
        row["views_matched"] = views
        row["score"] = compute_candidate_score(row)
        second_passed.append(row)

    market_map = market_metrics_from_receipts(receipts_files)
    if market_map:
        state.setdefault("market_snapshots", {})
        for cid, m in market_map.items():
            state["market_snapshots"].setdefault(cid, {})[window["t0"]] = m

    proc = dedup_engine.process_screened_candidates(second_passed, state, queue, today_d, config,
                                                    months=window["months"], window=window)
    dedup_engine.refresh_category_cooldowns(state, today_d, config)
    state["category_cursor"] = next_cursor
    state["week_scan_count"] = int(state.get("week_scan_count", 0)) + 1
    if next_cursor == 0:
        state["cycle_completed"] = int(state.get("cycle_completed", 0)) + 1
    summary.update({
        "fetch_summary": {k: fetch_summary.get(k) for k in (
            "calls_attempted", "calls_ok", "calls_failed", "skipped_existing",
            "budget_exhausted", "degraded_from_sorftime", "sorftime_circuit_broken",
            "sorftime_calls_attempted", "fallback_events", "credit_sentinel_skipped",
            "quota_lease_skipped", "quota_lease_exhausted")} if fetch_summary else {},
        "credit_sentinel": sentinel_snap,
        "quota_lease": lease_snap,
        "receipts_files": len(receipts_files), "rows_raw": raw_row_count,
        "second_screen_passed": len(second_passed), "rejected_breakdown": rejected_breakdown,
        "process_results": {k: proc.get(k) for k in (
            "candidates_in", "queued_single_count", "clusters_created_count", "clusters_merged_count",
            "reappeared_count", "promoted_evergreen_count", "family_duplicate_count",
            "skipped_killed_count", "skipped_rejected_battery_count", "clusters_created")},
        "promoted_evergreen_asins": proc.get("promoted_evergreen"),
        "queue_depth": sum(1 for it in queue["items"] if it.get("status") == "queued"),
        "quota_used_today": dedup_engine.quota_used(state, today_d),
    })
    state.setdefault("last_runs", {})["weekly-scan"] = {
        "at": dedup_engine.now_iso(), "today": today_s, "group_index": group_idx + 1,
        "categories": [c["id"] for c in cats], "window": window["months"],
        "queued_single": proc.get("queued_single_count", 0),
        "clusters_created": proc.get("clusters_created_count", 0),
        "reappeared": proc.get("reappeared_count", 0),
        "promoted_evergreen": proc.get("promoted_evergreen_count", 0),
        "calls_attempted": attempted,
    }
    state.setdefault("scan_history", []).append({
        "at": dedup_engine.now_iso(), "date": today_s, "month": window["t0"], "group_index": group_idx + 1,
        "categories": [c["id"] for c in cats], "window": window["months"],
        "queued_single": proc.get("queued_single_count", 0),
        "clusters_created": proc.get("clusters_created_count", 0),
        "reappeared": proc.get("reappeared_count", 0),
        "promoted_evergreen": proc.get("promoted_evergreen_count", 0),
        "calls_attempted": attempted,
    })
    if persist:
        save_state(state, p["state"])
        save_queue(queue, p["queue"])
    return summary


# ---------------------------------------------------------------------------
# Enrich default live path
# ---------------------------------------------------------------------------
def default_enrich_candidate(candidate, remaining_budget, context):
    calls = 0
    asin = candidate["asin"]
    data_dir = Path(context["data_dir"])
    t0_compact = str(context.get("window", {}).get("t0", "")).replace("-", "")[:6]
    d = data_dir / "enrich" / asin
    (d / "images").mkdir(parents=True, exist_ok=True)
    call_fn = context.get("call_fn") or fetch_history.make_default_call_fn()
    paths = {}
    budget = int(remaining_budget)

    def call(tool, args, fname):
        nonlocal calls, budget
        fp = d / fname
        if fp.is_file():
            old = dedup_engine.load_json(fp, {})
            if isinstance(old, dict) and old and "__error__" not in old:
                return old, False
        if budget <= 0:
            raise RuntimeError("QuotaBudgetExhausted")
        budget -= 1
        calls += 1
        payload = call_fn("sellersprite", tool, args)
        if isinstance(payload, dict) and payload.get("__error__"):
            raise RuntimeError(str(payload["__error__"])[:200])
        data = payload.get("data") if isinstance(payload, dict) and isinstance(payload.get("data"), dict) and "items" not in payload else payload
        fp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        return data, True

    try:
        detail, _ = call("asin_detail", {"marketplace": "US", "asin": asin}, "ss_asin_detail.json")
        paths["detail"] = str(d / "ss_asin_detail.json")
        paths["asin_detail"] = str(d / "ss_asin_detail.json")
        node_path = str(detail.get("nodeIdPath") or "")
        node_label = str(detail.get("nodeLabelPath") or candidate.get("category_path") or "")
        for tool, args, fname, key in [
            ("asin_sales_trend", {"marketplace": "US", "asin": asin}, "ss_asin_sales_trend.json", "trend"),
            ("keepa_info", {"marketplace": "US", "asin": asin}, "ss_keepa_info.json", "keepa"),
            ("review", {"marketplace": "US", "asin": asin, "starList": [1, 2, 3], "page": 1, "size": 20}, "ss_review_negative_p1.json", "reviews_negative"),
            ("review", {"marketplace": "US", "asin": asin, "starList": [4, 5], "page": 1, "size": 20}, "ss_review_positive_p1.json", "reviews_positive"),
            ("traffic_keyword", {"marketplace": "US", "asin": asin, "month": t0_compact, "page": 1, "size": 20}, "ss_traffic_keyword_%s_p1.json" % t0_compact, "traffic_terms"),
        ]:
            if budget <= 0:
                break
            try:
                call(tool, args, fname)
                paths[key] = str(d / fname)
            except Exception:
                continue
        if node_path and budget > 0:
            try:
                call("market_research_statistics", {"marketplace": "US", "month": t0_compact,
                                                    "nodeIdPath": node_path, "topN": 10},
                     "ss_market_research_statistics_%s.json" % t0_compact, "category_report")
                paths["category_report"] = str(d / ("ss_market_research_statistics_%s.json" % t0_compact))
            except Exception:
                pass
        images = []
        try:
            urls = []
            kp = dedup_engine.load_json(d / "ss_keepa_info.json", {}) or {}
            for u in kp.get("imageUrls") or []:
                u = str(u).replace("_AC_US200_", "_AC_SL1500_")
                if u not in urls:
                    urls.append(u)
            for u in (detail.get("zoomImageUrl"), detail.get("imageUrl")):
                if u:
                    u = str(u).replace("_AC_US200_", "_AC_SL1500_")
                    if u not in urls:
                        urls.append(u)
            for i, u in enumerate(urls[:5], start=1):
                dest = d / "images" / ("main_%02d.jpg" % i)
                if not dest.is_file():
                    try:
                        req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
                        with urllib.request.urlopen(req, timeout=20) as resp:
                            body = resp.read()
                        if len(body) > 1000:
                            dest.write_bytes(body)
                    except Exception:
                        continue
                if dest.is_file():
                    images.append(str(dest))
        except Exception:
            pass
        paths["images_dir"] = str(d / "images")
        meta = {
            "asin": asin, "title": detail.get("title") or candidate.get("title") or "",
            "brand": detail.get("brand") or candidate.get("brand") or "",
            "parent_asin": detail.get("parent") or candidate.get("parent_asin") or "",
            "category_path": node_label, "category_root": node_label.split(":")[0] if node_label else "",
            "leaf_node_id": str(detail.get("nodeId") or (node_path.split(":")[-1] if node_path else candidate.get("leaf_node_id") or "")),
            "price": detail.get("price"), "rating": detail.get("rating"), "ratings": detail.get("ratings"),
            "node_id_path": node_path,
        }
        raw_enrich_leaf = str(meta.get("leaf_node_id") or "").strip()
        if not dedup_engine.is_concrete_leaf(raw_enrich_leaf):
            cand_leaf = str(candidate.get("leaf_node_id") or "").strip()
            meta["leaf_node_id"] = cand_leaf if dedup_engine.is_concrete_leaf(cand_leaf) else ""
        return {"ok": True, "calls_used": calls, "meta": meta, "paths": paths, "images": images}
    except Exception as exc:
        return {"ok": False, "calls_used": calls, "error": "%s: %s" % (type(exc).__name__, str(exc)[:240]),
                "meta": {"asin": asin, "title": candidate.get("title"), "brand": candidate.get("brand")},
                "paths": paths, "images": []}


def _append_battery_rejected(data_dir, meta, paths, rec, asin, today):
    path = Path(data_dir) / "rejected_battery_audit.json"
    doc = dedup_engine.load_json(path, {}) or {
        "schema_version": "rejected-battery-audit-v1", "reject_rule": "双层零电池零电路", "total_audited": 0, "items": []}
    items = [x for x in (doc.get("items") or []) if x.get("asin") != asin]
    hits_intent = list(rec.get("layer1_hits") or []) + list(rec.get("layer2_detail_hits") or [])
    hits_review = list(rec.get("layer2_review_hits") or [])
    items.append({
        "asin": asin, "title": meta.get("title") or "", "brand": meta.get("brand") or "",
        "category": meta.get("category_root") or meta.get("category") or "",
        "category_path": meta.get("category_path") or "",
        "sources": ["cruise:daily_enrich:%s" % today],
        "files": [v for v in (paths or {}).values() if isinstance(v, str)],
        "product_intent_hits": hits_intent[:30], "review_hits": hits_review[:30],
        "review_hits_total": len(hits_review), "rejected_battery": True,
        "known_reject": False, "manual_review": None,
    })
    doc["items"] = items
    doc["total_audited"] = len(items)
    doc["rejected_count"] = len(items)
    dedup_engine.save_json_atomic(path, doc)
    return True


def _write_daily_batch(data_dir, today_s, new_items):
    if not new_items:
        return None
    batch_dir = Path(data_dir) / "batches"
    batch_dir.mkdir(parents=True, exist_ok=True)
    fp = batch_dir / ("cruise_daily_%s.json" % today_s.replace("-", ""))
    doc = dedup_engine.load_json(fp, {}) or {"schema_version": "cruise-daily-batch-v1", "generated_at": dedup_engine.now_iso(),
                                            "date": today_s, "items": []}
    existing = {it.get("asin"): it for it in doc.get("items") or [] if isinstance(it, dict)}
    for it in new_items:
        existing[it["asin"]] = it
    doc["items"] = list(existing.values())
    doc["updated_at"] = dedup_engine.now_iso()
    dedup_engine.save_json_atomic(fp, doc)
    return str(fp)


def _build_batch_item(asin, meta, paths, images, candidate, today_s, window, cluster_id=None):
    cat_path = meta.get("category_path") or candidate.get("category_path") or ""
    cat_root = meta.get("category_root") or (cat_path.split(":")[0] if cat_path else candidate.get("category_root") or "")
    leaf = str(meta.get("leaf_node_id") or candidate.get("leaf_node_id") or "").strip()
    if not dedup_engine.is_concrete_leaf(leaf):
        leaf = ""
    seen = candidate.get("seen_months") or candidate.get("source_months") or window.get("months") or []
    return {
        "asin": asin, "title": meta.get("title") or candidate.get("title") or "",
        "brand": meta.get("brand") or candidate.get("brand") or "",
        "parent_asin": meta.get("parent_asin") or candidate.get("parent_asin") or "",
        "category_root": cat_root, "category_path": cat_path, "leaf_node_id": leaf,
        "pool_status": "clean", "origin": "cruise:daily_enrich",
        "discovered_in": [today_s, "cruise_daily", "window:%s+%s" % (window.get("t0"), window.get("t_minus_1"))],
        "manual_review": None, "paths": paths or {}, "images": images or [],
        "image_count": len(images or []), "new_date": today_s,
        "seen_months": sorted(set(dedup_engine.yyyymm_to_iso(m) for m in seen if m)),
        "cluster_id": cluster_id,
        "selection": {"source": "cruise_daily_enrich", "score": candidate.get("score"),
                      "views_matched": candidate.get("views_matched") or candidate.get("view_tags") or [],
                      "window": window.get("months"), "queued_at": candidate.get("queued_at")},
    }


def _estimate_calls_for_item(item, config):
    base = int(config.get("estimated_mcp_calls_per_candidate", 7))
    if item.get("kind") == "niche_cluster":
        reps = item.get("representatives") or []
        limit = max(1, int(config.get("cluster_max_enrich_asins", 3)))
        return max(base, min(len(reps), limit) * base)
    return base


def build_daily_brief(config, state, queue, today, window, result):
    lines = ["# 亚马逊日常选品工作台 · 每日早报", ""]
    lines.append("- 日期：%s" % dedup_engine.today_str(today))
    lines.append("- 滚动查数窗：T0=%s + T-1=%s" % (window.get("t0"), window.get("t_minus_1")))
    lines.append("- 业务立项意义：%s" % window.get("business_label"))
    lines.append("")
    if result.get("asleep"):
        lines.append("## ⏸ 背压休眠（0 MCP 消耗）")
        lines.append("")
        lines.append("- 未审阅 NEW：**%d / %d**（已达休眠线）" % (
            result.get("unreviewed_new", 0), int(config.get("backpressure_max_unreviewed_new", 30))))
        lines.append("- 今日不补采、不重建；请先在工作台审阅并导出 `decisions_sync.json` 降低未审阅 NEW。")
        lines.append("")
    lines.append("## 一、运营状态")
    lines.append("")
    lines.append("- 今日审阅单元：**%d / %d**（品类爆发专题卡占 1 个主坑位）" % (
        result.get("units_reviewed", 0), result.get("daily_target", config.get("daily_new_target", 5))))
    lines.append("- 今日 MCP 调用：**%d / %d**" % (
        result.get("quota_used_today", dedup_engine.quota_used(state, today)), int(config.get("daily_max_mcp_calls", 50))))
    lines.append("- 蓄水池待挖：**%d** 单元（待深挖单品/专题）" % result.get("queue_depth", 0))
    lines.append("- 未审阅 NEW：**%d / %d** 休眠线" % (
        result.get("unreviewed_new", 0), int(config.get("backpressure_max_unreviewed_new", 30))))
    lines.append("- 冷却品类：**%d** 个（仅老板整品类拉黑或同节点连毙 ≥%d 款）" % (
        result.get("cooldown_count", 0), int(config.get("category_cooldown_reject_limit", 3))))
    if result.get("deferred_reason"):
        lines.append("- 本轮停止原因：`%s`" % result.get("deferred_reason"))
    lines.append("")
    lines.append("## 二、今日新进（%d 款）" % len(result.get("new_items") or []))
    lines.append("")
    if result.get("new_items"):
        lines.append("| ASIN | 品牌 | 标题 | 售价 | 评分 | 评数 | 月销 | 类目 | 在榜月 | 专题 |")
        lines.append("|---|---|---|---:|---|---:|---:|---|---|---|")
        for it in result["new_items"]:
            title = str(it.get("title") or "").replace("|", "\\|")[:60]
            lines.append("| %s | %s | %s | $%.2f | %.1f | %s | %s | %s | %s | %s |" % (
                it.get("asin"), it.get("brand") or "—", title, float(it.get("price") or 0),
                float(it.get("rating") or 0), it.get("ratings") or "—", int(it.get("units") or 0),
                (it.get("category_path") or "").split(":")[-1][:24], it.get("seen_months") or "—",
                it.get("cluster_id") or "单品"))
    else:
        lines.append("_本轮无新进单品（背压/额度/队列空或全部被二筛拦截）。_")
    lines.append("")
    if result.get("clusters_pushed"):
        lines.append("## 三、🔥 品类爆发专题（%d 张，各占 1 个审阅单元）" % len(result["clusters_pushed"]))
        lines.append("")
        for cl in result["clusters_pushed"]:
            lines.append("- **%s**（%d 个不同品牌）：%s" % (
                cl.get("title"), cl.get("brand_count", 0), " / ".join(cl.get("representative_asins") or [])))
        lines.append("")
    if result.get("battery_rejected"):
        lines.append("## 四、🛡️ 二次排雷拦截（已入黑名单，顺延补位）")
        lines.append("")
        for x in result["battery_rejected"]:
            lines.append("- `%s` %s — %s" % (x.get("asin"), (x.get("title") or "")[:50], x.get("reason") or ""))
        lines.append("")
    if result.get("skipped_cooldown") or result.get("skipped_notes"):
        lines.append("## 五、跳过/冷却备注")
        lines.append("")
        for x in (result.get("skipped_notes") or [])[:10]:
            lines.append("- %s" % x)
        if result.get("skipped_cooldown"):
            lines.append("- 冷却品类跳过候选：%d 个（蓄水池照记，不占每日名额；可手动解冻）" % result["skipped_cooldown"])
        lines.append("")
    lines.append("---")
    lines.append("纯 Python 状态机生成 · 零大模型 Token · 数据来自本地落盘与 MCP 实抓（若启用）")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# Mode: daily-enrich
# ---------------------------------------------------------------------------
def run_daily_enrich(config=None, state=None, queue=None, today=None, dry_run=False, daily_target=None,
                     max_calls=None, root=None, data_dir=None, state_path=None, queue_path=None,
                     brief_path=None, enrich_fn=None, build_fn=None, persist=True, decisions_raw=None):
    config = config or load_config()
    p = _p(root=root, data_dir=data_dir, state_path=state_path, queue_path=queue_path, brief_path=brief_path)
    brief_path = p["brief"]
    today_d = dedup_engine.today_date(today)
    today_s = today_d.isoformat()
    window = dedup_engine.compute_rolling_window(today_d)
    decisions_raw = decisions_raw if decisions_raw is not None else load_decisions_raw(root=p["root"], data_dir=p["data_dir"])
    state = copy.deepcopy(state) if (dry_run and state is not None) else (state if state is not None else load_state(p["state"], today=today_d))
    queue = copy.deepcopy(queue) if (dry_run and queue is not None) else (queue if queue is not None else load_queue(p["queue"]))
    if state is None:
        state = dedup_engine.default_state(today_d)
    dedup_engine.ensure_state(state, today_d)
    dedup_engine.ensure_queue(queue)
    sync_state_from_workspace(state, today=today_d, config=config, root=p["root"], data_dir=p["data_dir"],
                              decisions_raw=decisions_raw)
    dedup_engine.refresh_category_cooldowns(state, today_d, config)
    decisions = dedup_engine.normalize_decisions(decisions_raw)
    cfg_target = int(config.get("daily_new_target", 5))
    target = max(1, int(daily_target) if daily_target is not None else cfg_target)
    cfg_max = int(config.get("daily_max_mcp_calls", 50))
    max_calls_eff = min(cfg_max, int(max_calls)) if max_calls is not None else cfg_max
    used_today = dedup_engine.quota_used(state, today_d)
    remaining = max(0, max_calls_eff - used_today)
    bp_limit = int(config.get("backpressure_max_unreviewed_new", 30))
    unreviewed_new, unreviewed_asins = dedup_engine.count_unreviewed_new(state, decisions)
    queue_depth = sum(1 for it in queue["items"] if it.get("status") == "queued")
    cooldown_cats = [k for k, v in (state.get("category_ledger") or {}).items()
                     if dedup_engine.category_in_cooldown(state, k, today_d)]
    base_result = {
        "mode": "daily-enrich", "dry_run": bool(dry_run), "today": today_s, "rolling_window": window,
        "daily_target": target, "daily_max_mcp_calls": cfg_max, "max_calls_effective": max_calls_eff,
        "quota_used_before": used_today, "remaining_calls": remaining, "queue_depth": queue_depth,
        "unreviewed_new": unreviewed_new, "unreviewed_new_asins": unreviewed_asins,
        "backpressure_limit": bp_limit, "cooldown_count": len(cooldown_cats), "cooldown_categories": cooldown_cats,
        "asleep": False, "units_reviewed": 0, "new_items": [], "clusters_pushed": [],
        "battery_rejected": [], "skipped_cooldown": 0, "skipped_notes": [],
        "deferred_reason": None, "preview_items": [],
        "quota_skipped_keys": [], "quota_skipped_preview": [],
    }

    if unreviewed_new >= bp_limit:
        base_result["asleep"] = True
        base_result["deferred_reason"] = "backpressure_asleep"
        base_result["quota_used_today"] = used_today
        brief_md = build_daily_brief(config, state, queue, today_d, window, base_result)
        base_result["brief_markdown"] = brief_md
        if not dry_run:
            brief_path.parent.mkdir(parents=True, exist_ok=True)
            brief_path.write_text(brief_md, encoding="utf-8")
            state.setdefault("last_runs", {})["daily-enrich"] = {
                "at": dedup_engine.now_iso(), "today": today_s, "status": "asleep_backpressure",
                "unreviewed_new": unreviewed_new, "mcp_calls_used": 0, "new_count": 0}
            dedup_engine.ensure_daily(state, today_d).setdefault("runs", []).append({
                "mode": "daily-enrich", "status": "asleep_backpressure",
                "unreviewed_new": unreviewed_new, "mcp_calls": 0, "new_pushed": [], "clusters": []})
            if persist:
                save_state(state, p["state"])
                save_queue(queue, p["queue"])
        return base_result

    if dry_run:
        # 预算感知 + Skip-Ahead：跳过估算调用数 > 剩余额度的队首大专题，继续消费后面可承受项
        est_remaining = remaining
        chosen = []
        quota_skipped = []
        preview_skipped = []
        excluded_preview = set()
        while len(chosen) < target:
            cand_item, _cat, skipped = dedup_engine.pick_next_daily_candidate(
                state, queue, config, today_d, excluded_keys=excluded_preview)
            preview_skipped.extend(skipped or [])
            if cand_item is None:
                break
            key = dedup_engine.queue_key(cand_item)
            est = _estimate_calls_for_item(cand_item, config)
            if est_remaining < est:
                quota_skipped.append({"key": key, "estimated_calls": est, "remaining": est_remaining})
                excluded_preview.add(key)
                continue
            chosen.append(cand_item)
            excluded_preview.add(key)
            est_remaining -= est
        base_result["preview_items"] = [{
            "key": dedup_engine.queue_key(it), "kind": it.get("kind", "single"),
            "asin": it.get("asin"), "title": it.get("title"),
            "brand_count": it.get("brand_count"), "category_key": it.get("category_key"),
            "estimated_calls": _estimate_calls_for_item(it, config), "score": it.get("score"),
        } for it in chosen]
        base_result["dry_run_planned_units"] = len(chosen)
        base_result["skipped_count"] = len(preview_skipped)
        base_result["quota_skipped_preview"] = quota_skipped
        if quota_skipped and not chosen:
            base_result["deferred_reason"] = "quota_budget_preview"
        base_result["skipped_notes"] = ["额度不足跳过（Skip-Ahead）: %s（需 ~%d 次 / 剩余 %d）" % (
            q["key"], q["estimated_calls"], q["remaining"]) for q in quota_skipped] + [
            "%s: %s" % (s.get("asin") or s.get("key"), s.get("reason")) for s in preview_skipped]
        base_result["skipped_cooldown"] = sum(1 for s in preview_skipped if s.get("reason") == "category_cooldown")
        base_result["quota_used_today"] = used_today
        base_result["brief_markdown"] = build_daily_brief(config, state, queue, today_d, window, base_result)
        return base_result

    enrich_fn = enrich_fn or default_enrich_candidate
    data_dir_p = p["data_dir"]
    data_dir_p.mkdir(parents=True, exist_ok=True)
    daily = dedup_engine.ensure_daily(state, today_d)
    new_batch_items = []
    units_reviewed = 0
    calls_this_run = 0
    excluded_keys = set()
    rej_doc = dedup_engine.load_json(data_dir_p / "rejected_battery_audit.json", {}) or {}
    blacklist = {it.get("asin") for it in (rej_doc.get("items") or []) if it.get("asin")}
    context = {"root": p["root"], "data_dir": data_dir_p, "today": today_s, "window": window, "config": config}

    quota_skipped_keys = []
    while units_reviewed < target:
        if remaining <= 0:
            base_result["deferred_reason"] = "quota_exhausted"
            break
        # Skip-Ahead：若队首估算调用数 > 剩余额度，不 break，跳过并向后寻找可承受项
        item = None
        cat_key = None
        while True:
            cand_item, cand_cat, skipped = dedup_engine.pick_next_daily_candidate(
                state, queue, config, today_d, excluded_keys=excluded_keys)
            for s in skipped or []:
                if s.get("reason") == "category_cooldown":
                    base_result["skipped_cooldown"] += 1
                    base_result["skipped_notes"].append("冷却跳过 %s (%s)" % (s.get("asin") or s.get("key"), s.get("category_key")))
                else:
                    base_result["skipped_notes"].append("%s: %s" % (s.get("asin") or s.get("key"), s.get("reason")))
            if cand_item is None:
                break
            key0 = dedup_engine.queue_key(cand_item)
            est0 = _estimate_calls_for_item(cand_item, config)
            if remaining < est0:
                quota_skipped_keys.append({"key": key0, "estimated_calls": est0, "remaining": remaining})
                base_result["skipped_notes"].append(
                    "额度不足跳过（Skip-Ahead）: %s（需 ~%d 次调用 / 剩余 %d），保留在蓄水池" % (key0, est0, remaining))
                excluded_keys.add(key0)
                continue
            item, cat_key = cand_item, cand_cat
            break
        if item is None:
            if quota_skipped_keys:
                base_result["deferred_reason"] = "quota_exhausted"
            elif queue_depth and not base_result["deferred_reason"]:
                base_result["deferred_reason"] = "no_eligible_candidates"
            break
        key = dedup_engine.queue_key(item)
        excluded_keys.add(key)
        base_result["quota_skipped_keys"] = quota_skipped_keys

        if item.get("kind") == "niche_cluster":
            all_reps = item.get("representatives") or []
            enrich_limit = max(1, int(config.get("cluster_max_enrich_asins", 3)))
            reps = all_reps[:enrich_limit]
            enriched_reps = []
            enriched_meta_by_asin = {}
            cluster_rejected = []
            for rep in reps:
                if remaining <= 0:
                    base_result["deferred_reason"] = "quota_exhausted"
                    break
                cand = dict(rep)
                cand.setdefault("category_key", item.get("category_key"))
                cand.setdefault("leaf_node_id", item.get("leaf_node_id"))
                cand.setdefault("category_path", item.get("category_path"))
                cand["cluster_id"] = item.get("cluster_id")
                cand["seen_months"] = rep.get("seen_months") or item.get("seen_months") or window["months"]
                res = enrich_fn(cand, remaining, context) or {}
                used = int(res.get("calls_used") or 0)
                calls_this_run += used
                remaining -= used
                dedup_engine.add_quota(state, today_d, used)
                daily["mcp_calls"] = int(daily.get("mcp_calls", 0)) + used
                if not res.get("ok"):
                    base_result["skipped_notes"].append("深挖失败 %s: %s" % (cand.get("asin"), res.get("error")))
                    continue
                meta = res.get("meta") or cand
                paths = res.get("paths") or {}
                images = res.get("images") or []
                asin = cand.get("asin") or meta.get("asin")
                rec = battery_guard.audit_product(meta, paths=paths, blacklist=blacklist, workspace_root=str(p["root"]))
                if rec["rejected"]:
                    _append_battery_rejected(data_dir_p, meta, paths, rec, asin, today_s)
                    blacklist.add(asin)
                    u = dedup_engine.upsert_ledger(state, asin, meta=meta, today=today_d, status="rejected_battery")
                    u["rejected_reason"] = ";".join(rec.get("rejected_reasons") or [])
                    cluster_rejected.append(asin)
                    base_result["battery_rejected"].append({"asin": asin, "title": meta.get("title"), "reason": u["rejected_reason"]})
                    continue
                batch_item = _build_batch_item(asin, meta, paths, images, cand, today_s, window, cluster_id=item.get("cluster_id"))
                new_batch_items.append(batch_item)
                enriched_reps.append(rep)
                enriched_meta_by_asin[asin] = meta
                ledger_rec = dedup_engine.upsert_ledger(state, asin, meta=dict(meta, category_key=item.get("category_key")),
                                                        today=today_d, status="in_pool", is_new=True, new_date=today_s)
                ledger_rec["decision"] = None
                old_months = set(ledger_rec.get("seen_months") or [])
                new_months = set(dedup_engine.yyyymm_to_iso(m) for m in (cand.get("seen_months") or []) if m)
                ledger_rec["seen_months"] = sorted(old_months | new_months)
                ledger_rec["seen_count"] = len(ledger_rec["seen_months"])
                ledger_rec["evergreen_months"] = len(ledger_rec["seen_months"])
                ledger_rec["evergreen_cross_month"] = len(ledger_rec["seen_months"]) >= int(config.get("evergreen_seen_months_threshold", 3))
                ledger_rec["cluster_id"] = item.get("cluster_id")
                dedup_engine.record_category_push(state, item.get("category_key"), asin, today_d)
                daily.setdefault("categories_pushed", {})
                daily["categories_pushed"][item.get("category_key")] = daily["categories_pushed"].get(item.get("category_key"), 0) + 1
                if asin not in daily["new_pushed"]:
                    daily["new_pushed"].append(asin)
            if enriched_reps:
                units_reviewed += 1
                enriched_asins = set(enriched_meta_by_asin.keys())
                pending_asins = [r.get("asin") for r in all_reps
                                 if r.get("asin") not in enriched_asins and r.get("asin") not in cluster_rejected]
                item["status"] = "pushed"
                item["pushed_date"] = today_s
                item["pushed_asins"] = [r.get("asin") for r in enriched_reps]
                item["battery_rejected_asins"] = cluster_rejected
                item["pending_asins"] = pending_asins
                item["dual_eval_status"] = "deep_evaluated" if not pending_asins else "deep_evaluated_round1"
                cid = item.get("cluster_id")
                reps_out = []
                for rep in all_reps:
                    asin0 = rep.get("asin")
                    r2 = dict(rep)
                    if asin0 in enriched_meta_by_asin:
                        m = enriched_meta_by_asin[asin0]
                        for k in ("title", "brand", "price", "rating", "ratings"):
                            if m.get(k) not in (None, ""):
                                r2[k] = m.get(k)
                        r2["in_pool"] = True
                        r2["enriched"] = True
                        r2["pending_deep_eval"] = False
                    elif asin0 in cluster_rejected:
                        r2["in_pool"] = False
                        r2["enriched"] = False
                        r2["rejected_battery"] = True
                        r2["pending_deep_eval"] = False
                    else:
                        r2["in_pool"] = False
                        r2["enriched"] = False
                        r2["pending_deep_eval"] = True
                    reps_out.append(r2)
                all_brands = item.get("brands") or sorted(set((r.get("brand") or "") for r in all_reps if r.get("brand")))
                cluster_doc = {
                    "cluster_id": cid, "kind": "niche_cluster", "status": "pushed",
                    "category_key": item.get("category_key"), "leaf_node_id": item.get("leaf_node_id"),
                    "category_path": item.get("category_path"), "title": item.get("title"),
                    "brand_count": item.get("brand_count") or len(all_brands), "brands": all_brands,
                    "representatives": reps_out,
                    "representative_asins": [r.get("asin") for r in all_reps],
                    "enriched_asins": [r.get("asin") for r in enriched_reps],
                    "pending_asins": pending_asins,
                    "battery_rejected_asins": cluster_rejected,
                    "cluster_max_enrich_asins": enrich_limit,
                    "source_months": item.get("source_months") or window["months"],
                    "market_metrics": (state.get("market_snapshots") or {}).get(item.get("category_key")) or item.get("market_metrics") or {},
                    "dual_eval_status": item["dual_eval_status"], "cluster_rule": item.get("cluster_rule"),
                    "created_on": item.get("queued_date") or today_s, "pushed_date": today_s,
                }
                state.setdefault("clusters", {})[cid] = cluster_doc
                base_result["clusters_pushed"].append({
                    "cluster_id": cid, "title": item.get("title"),
                    "brand_count": cluster_doc["brand_count"],
                    "representative_asins": cluster_doc["representative_asins"],
                    "enriched_asins": cluster_doc["enriched_asins"],
                    "pending_asins": pending_asins,
                    "full_scan_representatives": len(all_reps)})
                for r in enriched_reps:
                    asin0 = r.get("asin")
                    m = enriched_meta_by_asin.get(asin0) or {}
                    base_result["new_items"].append({
                        "asin": asin0, "brand": m.get("brand") or r.get("brand"), "title": m.get("title") or r.get("title"),
                        "price": m.get("price") if m.get("price") is not None else r.get("price"),
                        "rating": m.get("rating") if m.get("rating") is not None else r.get("rating"),
                        "ratings": m.get("ratings") if m.get("ratings") is not None else r.get("ratings"),
                        "units": r.get("units"), "revenue": r.get("revenue"),
                        "category_path": m.get("category_path") or r.get("category_path") or item.get("category_path"),
                        "seen_months": r.get("seen_months") or [], "cluster_id": cid})
            else:
                item["status"] = "failed_all_reps"
            continue

        cand = item
        cand.setdefault("category_key", cat_key)
        res = enrich_fn(cand, remaining, context) or {}
        used = int(res.get("calls_used") or 0)
        calls_this_run += used
        remaining -= used
        dedup_engine.add_quota(state, today_d, used)
        daily["mcp_calls"] = int(daily.get("mcp_calls", 0)) + used
        if not res.get("ok"):
            base_result["skipped_notes"].append("深挖失败 %s: %s" % (cand.get("asin"), res.get("error")))
            if remaining <= 0:
                base_result["deferred_reason"] = "quota_exhausted"
                break
            continue
        meta = res.get("meta") or cand
        paths = res.get("paths") or {}
        images = res.get("images") or []
        asin = cand.get("asin") or meta.get("asin")
        rec = battery_guard.audit_product(meta, paths=paths, blacklist=blacklist, workspace_root=str(p["root"]))
        if rec["rejected"]:
            _append_battery_rejected(data_dir_p, meta, paths, rec, asin, today_s)
            blacklist.add(asin)
            u = dedup_engine.upsert_ledger(state, asin, meta=meta, today=today_d, status="rejected_battery")
            u["rejected_reason"] = ";".join(rec.get("rejected_reasons") or [])
            item["status"] = "battery_rejected"
            item["rejected_reason"] = u["rejected_reason"]
            base_result["battery_rejected"].append({"asin": asin, "title": meta.get("title"), "reason": u["rejected_reason"]})
            continue
        batch_item = _build_batch_item(asin, meta, paths, images, cand, today_s, window, cluster_id=cand.get("cluster_id"))
        new_batch_items.append(batch_item)
        units_reviewed += 1
        item["status"] = "pushed"
        item["pushed_date"] = today_s
        ledger_rec = dedup_engine.upsert_ledger(state, asin, meta=dict(meta, category_key=cat_key),
                                                today=today_d, status="in_pool", is_new=True, new_date=today_s)
        ledger_rec["decision"] = None
        old_months = set(ledger_rec.get("seen_months") or [])
        new_months = set(dedup_engine.yyyymm_to_iso(m) for m in (cand.get("seen_months") or []) if m)
        ledger_rec["seen_months"] = sorted(old_months | new_months)
        ledger_rec["seen_count"] = len(ledger_rec["seen_months"])
        ledger_rec["evergreen_months"] = len(ledger_rec["seen_months"])
        ledger_rec["evergreen_cross_month"] = len(ledger_rec["seen_months"]) >= int(config.get("evergreen_seen_months_threshold", 3))
        dedup_engine.record_category_push(state, cat_key, asin, today_d)
        daily.setdefault("categories_pushed", {})
        daily["categories_pushed"][cat_key] = daily["categories_pushed"].get(cat_key, 0) + 1
        if asin not in daily["new_pushed"]:
            daily["new_pushed"].append(asin)
        base_result["new_items"].append({
            "asin": asin, "brand": meta.get("brand"), "title": meta.get("title"),
            "price": meta.get("price") or cand.get("price"), "rating": meta.get("rating") or cand.get("rating"),
            "ratings": meta.get("ratings") or cand.get("ratings"), "units": cand.get("units"),
            "revenue": cand.get("revenue"), "category_path": meta.get("category_path") or cand.get("category_path"),
            "seen_months": ledger_rec["seen_months"], "cluster_id": cand.get("cluster_id")})

    batch_file = _write_daily_batch(data_dir_p, today_s, new_batch_items) if new_batch_items else None
    rebuild_info = None
    if build_fn is not None:
        rebuild_info = build_fn() or {"ok": True, "injected": True}
    else:
        try:
            import build_workbench
            res = build_workbench.build(
                data_dir=data_dir_p, out_path=p["root"] / "亚马逊日常选品工作台.html",
                workspace_root=p["root"], registry_path=data_dir_p / "workbench_registry.json",
                decisions_path=data_dir_p / "decisions.json", update_registry=True)
            rebuild_info = {"ok": True, "stats": res["manifest"]["stats"],
                            "output": res["manifest"]["output"], "bytes": res["manifest"]["output_bytes"]}
        except Exception as exc:
            rebuild_info = {"ok": False, "error": "%s: %s" % (type(exc).__name__, str(exc)[:200])}

    dedup_engine.refresh_category_cooldowns(state, today_d, config)
    base_result["units_reviewed"] = units_reviewed
    base_result["mcp_calls_this_run"] = calls_this_run
    base_result["quota_used_today"] = dedup_engine.quota_used(state, today_d)
    base_result["queue_depth"] = sum(1 for it in queue["items"] if it.get("status") == "queued")
    base_result["batch_file"] = batch_file
    base_result["rebuild"] = rebuild_info
    base_result["cooldown_count"] = sum(1 for k, v in (state.get("category_ledger") or {}).items()
                                        if dedup_engine.category_in_cooldown(state, k, today_d))
    brief_md = build_daily_brief(config, state, queue, today_d, window, base_result)
    base_result["brief_markdown"] = brief_md
    brief_path.parent.mkdir(parents=True, exist_ok=True)
    brief_path.write_text(brief_md, encoding="utf-8")
    status = "ok" if not base_result["deferred_reason"] else base_result["deferred_reason"]
    state.setdefault("last_runs", {})["daily-enrich"] = {
        "at": dedup_engine.now_iso(), "today": today_s, "status": status,
        "units_reviewed": units_reviewed, "new_count": len(new_batch_items),
        "clusters_pushed": len(base_result["clusters_pushed"]), "battery_rejected": len(base_result["battery_rejected"]),
        "mcp_calls_this_run": calls_this_run, "quota_used_today": base_result["quota_used_today"],
        "brief_path": str(brief_path), "batch_file": batch_file}
    daily.setdefault("runs", []).append({
        "mode": "daily-enrich", "at": dedup_engine.now_iso(), "status": status,
        "units_reviewed": units_reviewed, "mcp_calls": calls_this_run,
        "new_pushed": [it["asin"] for it in new_batch_items],
        "clusters": [c["cluster_id"] for c in base_result["clusters_pushed"]],
        "battery_rejected": [x["asin"] for x in base_result["battery_rejected"]],
        "deferred_reason": base_result["deferred_reason"]})
    if persist:
        save_state(state, p["state"])
        save_queue(queue, p["queue"])
    return base_result


# ---------------------------------------------------------------------------
# Mode: send-brief
# ---------------------------------------------------------------------------
def run_send_brief(config=None, state=None, today=None, dry_run=False, root=None, data_dir=None,
                   brief_path=None, state_path=None, sender_fn=None, persist=True):
    config = config or load_config()
    p = _p(root=root, data_dir=data_dir, state_path=state_path, brief_path=brief_path)
    brief_path = p["brief"]
    today_d = dedup_engine.today_date(today)
    text = brief_path.read_text(encoding="utf-8") if brief_path.is_file() else ""
    text = (text or "").strip()
    slack = config.get("slack_brief") or {}
    lark_bin = slack.get("lark_bin", "lark-cli")
    as_identity = slack.get("as", "bot")
    chat_id = slack.get("chat_id", "oc_b14969ddc6281be297472afd89627fcb")
    app_id = slack.get("app_id", "cli_aac3b02b65f8dcc2")
    result = {"mode": "send-brief", "dry_run": bool(dry_run), "today": today_d.isoformat(),
              "brief_path": str(brief_path), "brief_chars": len(text), "sent": False,
              "as": as_identity, "chat_id": chat_id, "app_id": app_id, "lark_bin": lark_bin}
    if config.get("feishu_brief_enabled") is False:
        result.update({
            "skipped": True, "would_send": False, "status": "SKIPPED (feishu_brief_enabled=false)",
            "reason": "feishu_brief_enabled=false", "lark_called": False,
            "local_brief_path": str(brief_path), "local_brief_written": bool(brief_path.is_file()),
        })
        if state is not None:
            state.setdefault("last_runs", {})["send-brief"] = {
                "at": dedup_engine.now_iso(), "today": today_d.isoformat(), "ok": True,
                "skipped": True, "reason": "feishu_brief_enabled=false", "brief_chars": len(text)}
            if persist and state_path:
                save_state(state, state_path)
        return result
    if not text:
        result["reason"] = "empty_brief"
        result["would_send"] = False
        return result
    key_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()[:10]
    idempotency_key = ("aion05-brief-%s-%s" % (today_d.strftime("%Y%m%d"), key_hash))[:50]
    cmd = [lark_bin, "im", "+messages-send", "--as", as_identity, "--chat-id", chat_id,
           "--markdown", "-", "--idempotency-key", idempotency_key]
    result["command"] = cmd
    result["idempotency_key"] = idempotency_key
    if dry_run:
        result["would_send"] = True
        return result
    if sender_fn is not None:
        sent = sender_fn(cmd, text, slack) or {}
        ok = bool(sent.get("ok", True))
        returncode = sent.get("returncode", 0)
        stdout = sent.get("stdout", "")
        stderr = sent.get("stderr", "")
    else:
        try:
            proc = subprocess.run(cmd, input=text, capture_output=True, text=True,
                                  encoding="utf-8", errors="replace", timeout=90, cwd=str(p["root"]))
            ok = proc.returncode == 0
            returncode = proc.returncode
            stdout = proc.stdout or ""
            stderr = proc.stderr or ""
        except Exception as exc:
            ok, returncode, stdout, stderr = False, -1, "", "%s: %s" % (type(exc).__name__, str(exc)[:240])
    receipt = {
        "schema_version": "brief-send-receipt-v1", "at": dedup_engine.now_iso(),
        "today": today_d.isoformat(), "ok": ok, "returncode": returncode,
        "as": as_identity, "chat_id": chat_id, "app_id": app_id,
        "brief_path": str(brief_path), "brief_chars": len(text), "brief_sha256": key_hash,
        "idempotency_key": idempotency_key, "stdout_tail": (stdout or "")[-600:],
        "stderr_tail": (stderr or "")[-600:]}
    log_path = p["brief_log"]
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(receipt, ensure_ascii=False) + "\n")
    result.update({"sent": bool(ok), "ok": bool(ok), "returncode": returncode,
                   "receipt_log": str(log_path), "receipt": receipt})
    if state is not None:
        state.setdefault("last_runs", {})["send-brief"] = {
            "at": receipt["at"], "today": today_d.isoformat(), "ok": bool(ok),
            "returncode": returncode, "chat_id": chat_id, "as": as_identity,
            "brief_chars": len(text), "idempotency_key": idempotency_key}
        if persist and state_path:
            save_state(state, state_path)
    return result


# ---------------------------------------------------------------------------
# Mode: go-tracker
# ---------------------------------------------------------------------------
def load_snapshot_from_workspace(root=None, data_dir=None):
    p = _p(root=root, data_dir=data_dir)
    snap = {}
    try:
        import build_workbench
        discovered, _ = build_workbench.merge_discovered_items(p["data_dir"], base_dir=p["root"])
        for it in discovered:
            m = build_workbench.extract_metrics(it, base_dir=p["root"])
            snap[it["asin"]] = {
                "asin": it["asin"], "title": it.get("title"), "brand": it.get("brand"),
                "price": m.get("price"), "rating": m.get("rating"), "ratings": m.get("ratings_count"),
                "monthly_sales": m.get("monthly_sales_detail"), "bsr_rank": m.get("bsr_rank"),
                "category_path": it.get("category_path"), "leaf_node_id": str(it.get("leaf_node_id") or "")}
    except Exception:
        pass
    return snap


def run_go_tracker(config=None, state=None, today=None, dry_run=False, root=None, data_dir=None,
                   state_path=None, decisions_raw=None, snapshot_override=None, persist=True):
    config = config or load_config()
    p = _p(root=root, data_dir=data_dir, state_path=state_path)
    today_d = dedup_engine.today_date(today)
    state = copy.deepcopy(state) if (dry_run and state is not None) else (state if state is not None else load_state(p["state"], today=today_d))
    if state is None:
        state = dedup_engine.default_state(today_d)
    dedup_engine.ensure_state(state, today_d)
    decisions_raw = decisions_raw if decisions_raw is not None else load_decisions_raw(root=p["root"], data_dir=p["data_dir"])
    sync_state_from_workspace(state, today=today_d, config=config, root=p["root"], data_dir=p["data_dir"],
                              decisions_raw=decisions_raw)
    sync_stats = dedup_engine.sync_decisions(state, decisions_raw, today=today_d, config=config)
    decisions = dedup_engine.normalize_decisions(decisions_raw)
    go_asins = sorted([asin for asin, rec in decisions.items() if rec.get("decision") == "go"])
    if not go_asins:
        go_asins = sorted([asin for asin, rec in (state.get("asin_ledger") or {}).items() if rec.get("decision") == "go"])
    snapshot = snapshot_override if snapshot_override is not None else load_snapshot_from_workspace(p["root"], p["data_dir"])
    tracker = state.setdefault("go_tracker", {})
    ledger = state.get("asin_ledger") or {}
    records = []
    anomalies_total = 0
    for asin in go_asins:
        cur = snapshot.get(asin)
        rec_ledger = ledger.get(asin) or {}
        if cur is None and rec_ledger:
            cur = {"asin": asin, "title": rec_ledger.get("title"), "brand": rec_ledger.get("brand"),
                   "price": rec_ledger.get("price"), "rating": rec_ledger.get("rating"),
                   "ratings": rec_ledger.get("ratings"), "monthly_sales": None, "bsr_rank": None,
                   "category_path": rec_ledger.get("category_path"), "leaf_node_id": rec_ledger.get("leaf_node_id")}
        prev = tracker.get(asin) or {}
        baseline = prev.get("baseline") or cur or {"asin": asin}
        last = prev.get("last_snapshot") or baseline
        anomalies = []
        if cur and last:
            p0, p1 = float(last.get("price") or 0), float(cur.get("price") or 0)
            if p0 > 0 and p1 > 0 and abs(p1 - p0) / p0 >= 0.10:
                anomalies.append({"type": "price_change", "from": p0, "to": p1, "pct": round((p1 - p0) / p0 * 100, 1)})
            r0, r1 = float(last.get("rating") or 0), float(cur.get("rating") or 0)
            if r0 > 0 and r1 > 0 and (r1 - r0) <= -0.2:
                anomalies.append({"type": "rating_drop", "from": r0, "to": r1})
            s0, s1 = float(last.get("monthly_sales") or 0), float(cur.get("monthly_sales") or 0)
            if s0 > 0 and s1 > 0 and (s1 - s0) / s0 <= -0.30:
                anomalies.append({"type": "sales_drop_30pct", "from": s0, "to": s1, "pct": round((s1 - s0) / s0 * 100, 1)})
        status = rec_ledger.get("status")
        if status == "killed":
            anomalies.append({"type": "killed_after_go"})
        elif not cur:
            anomalies.append({"type": "missing_from_pool"})
        if rec_ledger.get("evergreen_cross_month") and not prev.get("evergreen_cross_month"):
            anomalies.append({"type": "promoted_cross_month_evergreen", "seen_months": rec_ledger.get("seen_months")})
        anomalies_total += len(anomalies)
        entry = {"asin": asin, "decision": "go",
                 "note": (decisions.get(asin) or {}).get("note") or rec_ledger.get("decision_note") or "",
                 "first_go_on": prev.get("first_go_on") or today_d.isoformat(),
                 "last_checked": today_d.isoformat(), "baseline": baseline, "last_snapshot": cur,
                 "anomalies": anomalies, "check_count": int(prev.get("check_count", 0)) + 1,
                 "evergreen_cross_month": bool(rec_ledger.get("evergreen_cross_month")),
                 "seen_months": list(rec_ledger.get("seen_months") or []), "status": status or "unknown"}
        tracker[asin] = entry
        records.append(entry)
    out_path = p["data_dir"] / "go_tracker_latest.json"
    out_doc = {"schema_version": "go-tracker-latest-v1", "generated_at": dedup_engine.now_iso(),
               "today": today_d.isoformat(), "go_count": len(go_asins),
               "anomalies_total": anomalies_total, "items": records, "sync_stats": sync_stats}
    if not dry_run:
        dedup_engine.save_json_atomic(out_path, out_doc)
        state.setdefault("last_runs", {})["go-tracker"] = {
            "at": dedup_engine.now_iso(), "today": today_d.isoformat(), "go_count": len(go_asins),
            "anomalies_total": anomalies_total, "sync_stats": sync_stats, "out": str(out_path)}
        if persist:
            save_state(state, p["state"])
    return {"mode": "go-tracker", "dry_run": bool(dry_run), "today": today_d.isoformat(),
            "go_count": len(go_asins), "go_asins": go_asins, "anomalies_total": anomalies_total,
            "items": records, "sync_stats": sync_stats,
            "cooldown_count": sum(1 for k, v in (state.get("category_ledger") or {}).items()
                                  if dedup_engine.category_in_cooldown(state, k, today_d)),
            "out": str(out_path)}


# ---------------------------------------------------------------------------
# Mode: monthly-recap
# ---------------------------------------------------------------------------
def run_monthly_recap(config=None, state=None, queue=None, today=None, month=None, dry_run=False,
                      root=None, data_dir=None, state_path=None, queue_path=None, persist=True):
    config = config or load_config()
    p = _p(root=root, data_dir=data_dir, state_path=state_path, queue_path=queue_path)
    today_d = dedup_engine.today_date(today)
    window = dedup_engine.compute_rolling_window(today_d)
    month = month or window["t0"]
    state = copy.deepcopy(state) if (dry_run and state is not None) else (state if state is not None else load_state(p["state"], today=today_d))
    queue = copy.deepcopy(queue) if (dry_run and queue is not None) else (queue if queue is not None else load_queue(p["queue"]))
    if state is None:
        state = dedup_engine.default_state(today_d)
    dedup_engine.ensure_state(state, today_d)
    dedup_engine.ensure_queue(queue)
    prefix = month + "-"
    ledger = state.get("asin_ledger") or {}
    new_items = [rec for asin, rec in ledger.items()
                 if rec.get("status") == "in_pool" and rec.get("is_new")
                 and str(rec.get("new_date") or rec.get("first_seen") or "").startswith(prefix)]
    new_items.sort(key=lambda r: (str(r.get("new_date") or ""), r.get("asin")))
    scans = [s for s in state.get("scan_history") or []
             if str(s.get("month") or s.get("date") or "").startswith(month)
             or str(s.get("date") or "").startswith(prefix)]
    groups_done = sorted(set(int(s.get("group_index") or 0) for s in scans if s.get("group_index")))
    days = sorted([ds for ds in (state.get("daily_ledger") or {}) if ds.startswith(prefix)])
    daily_runs = []
    total_calls = 0
    for ds in days:
        dd = state["daily_ledger"][ds]
        total_calls += int(dd.get("mcp_calls") or 0)
        daily_runs.extend(dd.get("runs") or [])
    clusters = [c for c in (state.get("clusters") or {}).values()
                if str(c.get("pushed_date") or c.get("created_on") or "").startswith(prefix)]
    kills = [asin for asin, rec in ledger.items()
             if rec.get("status") == "killed" and str(rec.get("killed_on") or rec.get("decision_updated_at") or "").startswith(prefix)]
    evergreen = [asin for asin, rec in ledger.items()
                 if rec.get("status") == "in_pool" and rec.get("evergreen_cross_month")]
    cooldown_cats = [k for k, v in (state.get("category_ledger") or {}).items()
                     if dedup_engine.category_in_cooldown(state, k, today_d)]
    queue_depth = sum(1 for it in queue.get("items") or [] if it.get("status") == "queued")
    summary = {
        "month": month, "weeks_scanned": len(groups_done), "groups_scanned": groups_done,
        "categories_covered": sorted(set(cid for s in scans for cid in (s.get("categories") or []))),
        "new_count": len(new_items), "new_asins": [r["asin"] for r in new_items],
        "clusters_pushed": len(clusters), "cluster_ids": [c.get("cluster_id") for c in clusters],
        "kills": len(kills), "kill_asins": sorted(kills),
        "evergreen_cross_month": len(evergreen), "evergreen_asins": sorted(evergreen),
        "mcp_calls_total": total_calls, "active_days": len(days),
        "queue_depth": queue_depth, "cooldown_categories": cooldown_cats,
    }
    lines = ["# 亚马逊日常选品工作台 · 月度结账复盘（%s）" % month, ""]
    lines.append("- 生成时间：%s" % dedup_engine.now_iso())
    lines.append("- 月度循环边界：1 个自然月 = 4 周 = 4 组 ×4 非电白名单根类目（16 类全覆盖）")
    lines.append("- 本月完成周次：**%d / 4**（已完成分组：%s）" % (len(groups_done), groups_done or "—"))
    lines.append("- 覆盖类目：%s" % ("、".join(summary["categories_covered"]) or "—"))
    lines.append("")
    lines.append("## 一、本月新进（%d 款）" % len(new_items))
    lines.append("")
    if new_items:
        lines.append("| ASIN | 品牌 | 标题 | 售价 | 评分 | 在榜月 | 专题 |")
        lines.append("|---|---|---|---:|---|---|---|")
        for r in new_items:
            lines.append("| %s | %s | %s | %s | %s | %s | %s |" % (
                r["asin"], r.get("brand") or "—", str(r.get("title") or "")[:55],
                ("$%.2f" % r["price"]) if r.get("price") is not None else "—",
                ("%.1f" % r["rating"]) if r.get("rating") is not None else "—",
                ",".join(r.get("seen_months") or []) or "—", r.get("cluster_id") or "单品"))
    else:
        lines.append("_本月暂无新进单品。_")
    lines.append("")
    lines.append("## 二、🔥 品类爆发专题（%d 张）" % len(clusters))
    lines.append("")
    for c in clusters:
        lines.append("- **%s**（%d 品牌）：%s" % (c.get("title"), c.get("brand_count") or 0,
                                               " / ".join(c.get("representative_asins") or [])))
    if not clusters:
        lines.append("_本月暂无专题卡。_")
    lines.append("")
    lines.append("## 三、老板拍板与冷却")
    lines.append("")
    lines.append("- 本月毙掉：**%d** 款（%s）" % (len(kills), "、".join(sorted(kills)) or "—"))
    lines.append("- 当前冷却品类：**%d** 个（%s）" % (len(cooldown_cats), "、".join(cooldown_cats) or "—"))
    lines.append("- 跨月常青自证（≥3 月）：**%d** 款（%s）" % (len(evergreen), "、".join(sorted(evergreen)) or "—"))
    lines.append("")
    lines.append("## 四、额度与运营健康")
    lines.append("")
    lines.append("- 本月 MCP 调用合计：**%d**（每日硬上限 %d）" % (total_calls, int(config.get("daily_max_mcp_calls", 50))))
    lines.append("- 活跃运营天数：%d 天 · 蓄水池当前待挖：%d 单元" % (len(days), queue_depth))
    lines.append("- 背压线：未审阅 NEW ≥ %d 自动休眠 0 消耗" % int(config.get("backpressure_max_unreviewed_new", 30)))
    lines.append("")
    lines.append("## 五、下月计划")
    lines.append("")
    groups = config.get("weekly_groups") or [{}]
    nxt = (int(state.get("category_cursor", 0)) % max(1, len(groups))) + 1
    lines.append("- 从第 %d 组（%s）继续 4 周轮巡，滚动窗自动切换为新 T0+T-1。" % (nxt, groups[nxt - 1].get("labels")))
    lines.append("- 继续仅按老板决策冷却：整品类拉黑 / 同节点连毙 ≥3 款才进入 60 天冷却。")
    lines.append("")
    content = "\n".join(lines)
    out_path = p["recap_dir"] / ("monthly_recap_%s.md" % month)
    if not dry_run:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(content, encoding="utf-8")
        state.setdefault("last_runs", {})["monthly-recap"] = {
            "at": dedup_engine.now_iso(), "month": month, "summary": summary, "out": str(out_path)}
        if persist:
            save_state(state, p["state"])
    return {"mode": "monthly-recap", "dry_run": bool(dry_run), "month": month,
            "path": str(out_path), "bytes": len(content.encode("utf-8")),
            "summary": summary, "markdown_preview": content[:600]}


# ---------------------------------------------------------------------------
# Mode: status + bootstrap
# ---------------------------------------------------------------------------
def compute_status(config=None, state=None, queue=None, today=None, root=None, data_dir=None,
                   decisions_raw=None, sync_workspace=True):
    config = config or load_config()
    p = _p(root=root, data_dir=data_dir)
    today_d = dedup_engine.today_date(today)
    window = dedup_engine.compute_rolling_window(today_d)
    if state is None:
        state = load_state(p["state"], today=today_d)
    state = copy.deepcopy(state)
    dedup_engine.ensure_state(state, today_d)
    queue = queue if queue is not None else load_queue(p["queue"])
    decisions_raw = decisions_raw if decisions_raw is not None else load_decisions_raw(root=p["root"], data_dir=p["data_dir"])
    if sync_workspace:
        sync_state_from_workspace(state, today=today_d, config=config, root=p["root"], data_dir=p["data_dir"],
                                  decisions_raw=decisions_raw)
    dedup_engine.refresh_category_cooldowns(state, today_d, config)
    decisions = dedup_engine.normalize_decisions(decisions_raw)
    unreviewed_new, unreviewed_asins = dedup_engine.count_unreviewed_new(state, decisions)
    queued = [it for it in queue.get("items") or [] if it.get("status") == "queued"]
    cooldown_cats = [(k, v) for k, v in (state.get("category_ledger") or {}).items()
                     if dedup_engine.category_in_cooldown(state, k, today_d)]
    scans = [s for s in state.get("scan_history") or [] if str(s.get("month") or s.get("date") or "").startswith(window["t0"] + "-")]
    groups_done = sorted(set(int(s.get("group_index") or 0) for s in scans if s.get("group_index")))
    cursor = int(state.get("category_cursor", 0)) % max(1, len(config.get("weekly_groups") or [1]))
    return {
        "mode": "status", "today": today_d.isoformat(), "rolling_window": window,
        "whitelist_categories": len(config.get("whitelist_root_categories") or []),
        "excluded_blacklist_categories": len(config.get("excluded_root_categories") or []),
        "month_progress": {"month": window["t0"], "weeks_done": len(groups_done), "weeks_total": 4,
                           "groups_done": groups_done, "next_group": cursor + 1,
                           "categories_done": sorted(set(cid for s in scans for cid in (s.get("categories") or [])))},
        "queue_depth": len(queued),
        "queue_singles": sum(1 for it in queued if it.get("kind", "single") == "single"),
        "queue_clusters": sum(1 for it in queued if it.get("kind") == "niche_cluster"),
        "unreviewed_new": unreviewed_new, "unreviewed_new_asins": unreviewed_asins,
        "backpressure_limit": int(config.get("backpressure_max_unreviewed_new", 30)),
        "backpressure_asleep": unreviewed_new >= int(config.get("backpressure_max_unreviewed_new", 30)),
        "cooldown_count": len(cooldown_cats),
        "cooldown_categories": [{"category_key": k, "cooldown_until": v.get("cooldown_until"),
                                 "trigger": v.get("cooldown_trigger")} for k, v in cooldown_cats],
        "quota": {"date": dedup_engine.ensure_quota(state, today_d).get("date"),
                  "mcp_calls_used": dedup_engine.quota_used(state, today_d),
                  "daily_max_mcp_calls": int(config.get("daily_max_mcp_calls", 50))},
        "pool_clean": sum(1 for r in (state.get("asin_ledger") or {}).values() if r.get("status") == "in_pool"),
        "pool_rejected_battery": sum(1 for r in (state.get("asin_ledger") or {}).values() if r.get("status") == "rejected_battery"),
        "pool_killed": sum(1 for r in (state.get("asin_ledger") or {}).values() if r.get("status") == "killed"),
        "clusters_total": len(state.get("clusters") or {}),
        "clusters_pushed": sum(1 for c in (state.get("clusters") or {}).values() if c.get("status") == "pushed"),
        "evergreen_cross_month": sum(1 for r in (state.get("asin_ledger") or {}).values()
                                     if r.get("status") == "in_pool" and r.get("evergreen_cross_month")),
        "last_runs": state.get("last_runs") or {},
        "daily_target": int(config.get("daily_new_target", 5)),
    }


def format_status_text(s):
    w = s["rolling_window"]
    mp = s["month_progress"]
    lines = [
        "⚙️ 05 亚马逊日常选品永动机 · 健康状态",
        "  日期：%s" % s["today"],
        "  滚动窗：T0=%s + T-1=%s（%s）" % (w["t0"], w["t_minus_1"], w["business_label"]),
        "  本月 4 周类目进度：第 %d/4 组待扫 · 已完成 %d/4 周（%s）" % (
            mp["next_group"], mp["weeks_done"], "、".join(mp["categories_done"]) or "—"),
        "  类目空间：白名单 %d 个（4 组×4/周）· 永久排除黑名单 %d 个（0 消耗）" % (
            s["whitelist_categories"], s["excluded_blacklist_categories"]),
        "  蓄水池待挖：%d 单元（单品 %d + 品类专题 %d）" % (s["queue_depth"], s["queue_singles"], s["queue_clusters"]),
        "  未审阅 NEW：%d / %d 休眠线（%s）" % (
            s["unreviewed_new"], s["backpressure_limit"], "⏸ 背压休眠" if s["backpressure_asleep"] else "✅ 正常"),
        "  冷却品类：%d 个（仅老板整品类拉黑 / 连毙 ≥3 款触发）" % s["cooldown_count"],
        "  今日额度：%d / %d MCP 调用" % (s["quota"]["mcp_calls_used"], s["quota"]["daily_max_mcp_calls"]),
        "  池子：干净 %d · 排雷黑名单 %d · 已毙掉 %d · 跨月常青 %d" % (
            s["pool_clean"], s["pool_rejected_battery"], s["pool_killed"], s["evergreen_cross_month"]),
        "  品类专题：%d 张（已深评估 %d）" % (s["clusters_total"], s["clusters_pushed"]),
    ]
    lr = s.get("last_runs") or {}
    if lr:
        lines.append("  最近运行：")
        for k in ("weekly-scan", "daily-enrich", "send-brief", "go-tracker", "monthly-recap"):
            if k in lr:
                r = lr[k]
                lines.append("    - %s: %s %s" % (k, r.get("at", ""), r.get("status") or ("ok" if r.get("ok") else "")))
    else:
        lines.append("  最近运行：暂无")
    return "\n".join(lines)


def bootstrap_state(root=None, today=None, config=None, seed_queue=True, seed_queue_limit=None):
    config = config or load_config()
    p = _p(root=root)
    today_d = dedup_engine.today_date(today)
    state = load_state(p["state"], today=today_d)
    queue = load_queue(p["queue"])
    decisions_raw = load_decisions_raw(root=p["root"], data_dir=p["data_dir"])
    sync_state_from_workspace(state, today=today_d, config=config, root=p["root"], data_dir=p["data_dir"],
                              decisions_raw=decisions_raw)
    c1 = seed_pool_clusters(state, root=p["root"], data_dir=p["data_dir"], today=today_d, config=config)
    seed_info = None
    if seed_queue and not queue.get("items"):
        seed_info = seed_queue_from_history(state, queue, root=p["root"], data_dir=p["data_dir"],
                                            today=today_d, config=config, limit=seed_queue_limit)
    dedup_engine.refresh_category_cooldowns(state, today_d, config)
    save_state(state, p["state"])
    save_queue(queue, p["queue"])
    if not p["brief"].is_file():
        window = dedup_engine.compute_rolling_window(today_d)
        st = compute_status(config=config, state=state, queue=queue, today=today_d, root=p["root"], data_dir=p["data_dir"])
        md = ["# 亚马逊日常选品工作台 · 每日早报（初始化）", "",
              "- 日期：%s" % today_d.isoformat(),
              "- 滚动查数窗：T0=%s + T-1=%s" % (window["t0"], window["t_minus_1"]),
              "- 业务立项意义：%s" % window["business_label"],
              "- 状态：永动机 P1 已就绪；蓄水池 %d 单元，未审阅 NEW %d / %d 休眠线，冷却品类 %d。"
              % (st["queue_depth"], st["unreviewed_new"], st["backpressure_limit"], st["cooldown_count"]),
              "- 下次自动巡航：weekly-scan 周日 03:00 / daily-enrich 每日 05:30 / send-brief 每日 08:30（计划任务脚本见 scripts/）。", ""]
        p["brief"].parent.mkdir(parents=True, exist_ok=True)
        p["brief"].write_text("\n".join(md), encoding="utf-8")
    return {"state_path": str(p["state"]), "queue_path": str(p["queue"]), "pool_clusters_created": c1,
            "seed_info": seed_info, "queue_depth": sum(1 for it in queue["items"] if it.get("status") == "queued")}


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def parse_args(argv=None):
    ap = argparse.ArgumentParser(description="05 亚马逊日常选品永动机调度器")
    ap.add_argument("--mode", choices=["weekly-scan", "daily-enrich", "send-brief", "go-tracker", "monthly-recap", "status"],
                    default="status")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--daily-target", type=int, default=None)
    ap.add_argument("--max-calls", type=int, default=None)
    ap.add_argument("--month", default=None, help="monthly-recap 月份 yyyy-MM")
    ap.add_argument("--today", default=None, help="覆盖系统日期 yyyy-MM-DD（测试/复盘用）")
    ap.add_argument("--json", action="store_true", help="status 输出 JSON")
    ap.add_argument("--root", default=None)
    ap.add_argument("--data-dir", default=None)
    ap.add_argument("--config", default=None)
    ap.add_argument("--state", default=None)
    ap.add_argument("--queue", default=None)
    ap.add_argument("--brief", default=None)
    ap.add_argument("--decisions", default=None)
    ap.add_argument("--no-sorftime", action="store_true", help="weekly-scan 不计划 Sorftime 同步")
    ap.add_argument("--unfreeze-category", default=None, help="手动解冻某品类（category_key 或 leaf:<id>）")
    ap.add_argument("--relock-category", default=None, help="撤销手动解冻")
    ap.add_argument("--bootstrap", action="store_true", help="仅初始化状态/蓄水池/早报")
    return ap.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    root = Path(args.root) if args.root else ROOT
    p = _p(root=root, data_dir=args.data_dir, config_path=args.config, state_path=args.state,
           queue_path=args.queue, brief_path=args.brief)
    config = load_config(p["config"])
    cfg_errs = validate_config(config)
    if cfg_errs and args.mode != "status":
        log("CONFIG WARN: " + "; ".join(cfg_errs))
    today = args.today

    if args.unfreeze_category or args.relock_category:
        st = load_state(p["state"], today=today)
        if args.unfreeze_category:
            dedup_engine.unfreeze_category(st, args.unfreeze_category, today)
        if args.relock_category:
            dedup_engine.relock_category(st, args.relock_category, today)
        if not args.dry_run:
            dedup_engine.refresh_category_cooldowns(st, today, config)
            save_state(st, p["state"])

    if args.bootstrap:
        info = bootstrap_state(root=root, today=today, config=config)
        print(json.dumps(info, ensure_ascii=False, indent=2))
        return 0

    if args.mode == "status":
        st = load_state(p["state"], today=today) if p["state"].is_file() else None
        q = load_queue(p["queue"]) if p["queue"].is_file() else None
        if not args.dry_run and st is None:
            # 首次运行自动初始化（只写本地状态/蓄水池/早报）
            bootstrap_state(root=root, today=today, config=config)
            st = load_state(p["state"], today=today)
            q = load_queue(p["queue"])
        status = compute_status(config=config, state=st, queue=q, today=today,
                                root=root, data_dir=p["data_dir"],
                                decisions_raw=load_decisions_raw(root=root, data_dir=p["data_dir"]))
        if args.json:
            print(json.dumps(status, ensure_ascii=False, indent=2))
        else:
            print(format_status_text(status))
        return 0

    if args.mode == "weekly-scan":
        out = run_weekly_scan(
            config=config, today=today, dry_run=args.dry_run, root=root, data_dir=p["data_dir"],
            state_path=p["state"], queue_path=p["queue"],
            include_sorftime=not args.no_sorftime,
            decisions_raw=load_decisions_raw(root=root, data_dir=p["data_dir"], decisions_path=args.decisions))
        print(json.dumps(out, ensure_ascii=False, indent=2, default=str))
        return 0

    if args.mode == "daily-enrich":
        out = run_daily_enrich(
            config=config, today=today, dry_run=args.dry_run, daily_target=args.daily_target,
            max_calls=args.max_calls, root=root, data_dir=p["data_dir"], state_path=p["state"],
            queue_path=p["queue"], brief_path=p["brief"],
            decisions_raw=load_decisions_raw(root=root, data_dir=p["data_dir"], decisions_path=args.decisions))
        print(json.dumps(out, ensure_ascii=False, indent=2, default=str))
        return 0

    if args.mode == "send-brief":
        st = load_state(p["state"], today=today) if p["state"].is_file() else None
        out = run_send_brief(config=config, state=st, today=today, dry_run=args.dry_run,
                             root=root, data_dir=p["data_dir"], brief_path=p["brief"],
                             state_path=p["state"])
        if out.get("skipped") and out.get("reason") == "feishu_brief_enabled=false":
            print("SKIPPED (feishu_brief_enabled=false)")
            return 0
        print(json.dumps(out, ensure_ascii=False, indent=2, default=str))
        return 0

    if args.mode == "go-tracker":
        st = load_state(p["state"], today=today) if p["state"].is_file() else None
        out = run_go_tracker(config=config, state=st, today=today, dry_run=args.dry_run,
                             root=root, data_dir=p["data_dir"], state_path=p["state"],
                             decisions_raw=load_decisions_raw(root=root, data_dir=p["data_dir"], decisions_path=args.decisions))
        print(json.dumps(out, ensure_ascii=False, indent=2, default=str))
        return 0

    if args.mode == "monthly-recap":
        st = load_state(p["state"], today=today) if p["state"].is_file() else None
        q = load_queue(p["queue"]) if p["queue"].is_file() else None
        out = run_monthly_recap(config=config, state=st, queue=q, today=today, month=args.month,
                                dry_run=args.dry_run, root=root, data_dir=p["data_dir"],
                                state_path=p["state"], queue_path=p["queue"])
        print(json.dumps(out, ensure_ascii=False, indent=2, default=str))
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
