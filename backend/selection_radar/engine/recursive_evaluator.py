#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""递归自改进审计器：扫描当前池子 / 淘汰审计 / 全大类覆盖台账，自动诊断并给出参数校准建议。

输出：
  data/recursive_audit_latest.json
  data/recursive_audit_latest.md

后续每轮夜战/永动机迭代可直接复跑（离线，不调用任何付费 MCP），把 suggestions 作为下一轮规则进化输入。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import Counter, OrderedDict
from datetime import date, datetime
from pathlib import Path

for _stream in (sys.stdout, sys.stderr):
    try:
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

from runtime_paths import runtime_root, runtime_config_path
ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))
ROOT = runtime_root()
WS = ROOT
DEFAULT_DATA_DIR = ROOT / "data"
DEFAULT_CONFIG_PATH = runtime_config_path()
AUDIT_SCHEMA = "recursive-audit-v1"


def _read_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return default


def _today(today=None):
    if today:
        return str(today)[:10]
    return date.today().isoformat()


def _site_of(obj):
    s = str((obj or {}).get("site") or (obj or {}).get("marketplace") or "US").strip().upper()
    return "DE" if s.startswith("DE") else "US"


def _pct(num, den):
    return round((float(num) / float(den) * 100.0), 1) if den else 0.0


def _now_iso():
    return datetime.now().astimezone().isoformat(timespec="seconds")


V1_TO_V2_CHANGES = [
    {"id": "v2-viewB-maxRatings", "title": "视角 B 补中小卖家评论天花板 maxRatings=5000",
     "scope": "screen_query / commercial_judge", "detail": "SellerSprite product_research 与 Sorftime comment_count_range_max 均 ≤5000；保留 $17.99 下限且不设 4.3 星级上限。"},
    {"id": "v2-giant-moat", "title": "全池巨头护城河 + Bedsure/CGK/Beckham 黑名单",
     "scope": "screen_query / dedup_engine / commercial_judge", "detail": "评论 >5000 且非极低分痛点（rating>4.3 或缺失）拦截；3 款万评巨人移出并归档，轨迹写入 revalidation_20261215.json。"},
    {"id": "v2-leaf-cluster-guard", "title": "根 slug 禁止跨叶聚类",
     "scope": "screen_query / dedup_engine / build_workbench", "detail": "叶子只认 Sorftime 最深 sub_category 数字节点或 SellerSprite nodeIdPath 数字；无叶候选 noleaf:<asin> 独立处理。"},
    {"id": "v2-de-bilingual-battery", "title": "英德双语零电池 + 德站食品/驱虫红线",
     "scope": "battery_guard", "detail": "保留英语 78 正则与属性键；DE 站点新增 Akku/Batterie/Aufladbar/USB/LED/Elektrisch/Netzteil/Ladekabel/Motor/Wärme/Heiz/Stecker/GPS/Automatisch 及 Batterien erforderlich/Stromquelle/Spannung 属性键与 Lebensmittel/Insektenschutz 红线。"},
    {"id": "v2-commercial-judge", "title": "三大商业判断评分引擎（US/DE 差异化阈值）",
     "scope": "commercial_judge / build_workbench / workbench.js", "detail": "市场体量够 / 竞争不过于激烈 / 有差异化空间三维 0–100 量化 + 证据原文 + Go/Watch/NoGo 自动裁定，并兼容夜战双路商业终裁。"},
    {"id": "v2-multisite-overnight", "title": "US+DE 双站点融合与夜战清单自动吸收",
     "scope": "build_workbench", "detail": "自动扫描 data/overnight_20261215/*_overnight_manifest.json，按 (site, asin) 联合去重，不覆盖既有 17 款干净池。"},
    {"id": "v2-recursive-auditor", "title": "递归自改进审计器",
     "scope": "recursive_evaluator", "detail": "自动诊断误杀率、带电漏网率、体量/竞争分布偏移、数据缺失率、大类覆盖，生成 JSON/MD 与参数校准建议。"},
    {"id": "v2-feishu-off", "title": "程序级关闭飞书推送总开关",
     "scope": "cruise_scheduler", "detail": "feishu_brief_enabled=false 时 send-brief 仅保留本地 daily_brief_latest.md，打印 SKIPPED 并退出码 0，不调用 lark-cli。"},
]

# R2：US/DE 夜战 v1→v2 业务校准（实测验证过的分站点规则，代码化沉淀）
CALIBRATED_SITE_CALIBRATIONS = [
    {
        "site": "US", "root": "Arts, Crafts & Sewing", "from_version": "v1", "to_version": "v2",
        "scope": "US Arts, Crafts & Sewing clean leaves（400 干净叶，batch1 160 叶实测校准）",
        "rules": {
            "market": {"min_top100_monthly_gmv_usd": 200000, "min_top100_monthly_units": 8000},
            "competition": {"max_top3_product_share_pct": 65, "max_amazon_owned_share_pct": 25,
                            "max_avg_review_count": 5000, "min_new_active_products": 2,
                            "min_new365_sales_share_pct": 3.0},
            "price": {"price_window": [17.99, 100], "min_avg_price_usd": 10, "max_avg_price_usd": 120,
                      "min_share_products_in_price_window_pct": 15.0},
            "trend": {"hard_gate": False, "watch_yoy_below_pct": -20.0},
        },
        "changes": [
            "价格带由 avg_price∈[15,100] 一刀切 → Top100 中 $17.99–100 商品占比≥15% + 均价 10–120 护栏（避免误杀低客单大市场，39 个样本）",
            "Top3 产品集中度 ≤45% → ≤65%，并新增近 365 天新品活力门槛（新品≥2 款或新品销额占比≥3%，避免死水红海）",
            "体量月销量门槛 10,000 → 8,000（GMV $200k 底线保留）",
            "24 个月趋势同比 < -20% 不再直接淘汰，改为趋势关注/Watch 降权",
        ],
        "replay": {"v1_pass": 38, "v2_pass": 86, "newly_promoted": 48, "v1_pass_lost": 0,
                   "full_tree_v2_pass": 161, "full_tree_total": 434},
    },
    {
        "site": "DE", "root": "Haustier (pet-supplies)", "from_version": "v1", "to_version": "v2",
        "scope": "DE Haustier 345 合规叶，首 138 叶实测校准，全量 345 叶 v2 复跑",
        "rules": {
            "market": {"min_top100_monthly_gmv_eur": 60000, "min_top100_monthly_units": 5000},
            "competition": {"max_top3_product_share_pct": 55, "max_amazon_owned_share_pct": 25,
                            "max_avg_review_count": 1000, "min_avg_star": 3.8,
                            "min_new_active_products": 3, "min_new365_sales_share_pct": 5.0},
            "price": {"price_window": [17.99, 100], "min_avg_price_eur": 10, "max_avg_price_eur": 120,
                      "min_share_products_in_price_window_pct": 30.0},
            "trend": {"hard_gate": False, "watch_yoy_below_pct": -20.0},
        },
        "changes": [
            "体量线由美站经验 15,000 件 / €200,000 → 月销≥5,000 且月额≥€60,000（DE 约为美站 25–35%，v1 命中仅 4/139=2.9%）",
            "竞争线：Top3≤55%、Amazon 自营≤25%、平均评论≤1,000、平均星级≥3.8",
            "价格带占比≥30%（DE 实测中位数 0.33，沿用美站 0.35 会切掉一半以上合格叶子）",
            "新品证据：近 365 天新品≥3 且新品销额占比≥5%",
            "德语红线词库补全 Akku/Batterie/LED/USB/Netzteil/Ladekabel/Stecker/Wärme/Heiz/GPS/Automatisch/Trinkbrunnen/Katzenbrunnen/Wasserbrunnen/Futterautomat 等 + 否定语境/非电纺织品白名单",
        ],
        "replay": {"v1_pass_batch1": 4, "v2_pass_batch1": 13, "batch1_total": 139,
                   "full_tree_v2_pass": 42, "full_tree_total": 345},
    },
]

# R2：9 项程序与业务标准自改进（US 393 叶 + DE 345 叶夜战真实产物递归提炼）
R2_IMPROVEMENTS = [
    {"id": "r2-1-honest-verdict-gate", "title": "诚实终裁铁律（pending_deep_verification 封顶 Watch）",
     "scope": "commercial_judge",
     "detail": "pending_deep_verification（缺真实 product_content 属性核验或真实买家差评原声）最高只能 🟡 Watch（待深挖复核），严禁直接 🟢 Go；未深挖项标注「待补评论/属性复核 · 封顶 Watch」。"},
    {"id": "r2-2-de-redline-evolution", "title": "德语红线词库递归进化 + 否定/白名单防误杀",
     "scope": "battery_guard",
     "detail": "固化 Trinkbrunnen/Katzenbrunnen/Wasserbrunnen/Futterautomat 及 rejected_battery*.json 高频新词（English light-up/machine tools 等），并加 Batterien: Nein / Wärmedecke/Thermofutter/Futterstellen 否定与白名单防误杀。"},
    {"id": "r2-3-credit-sentinel", "title": "Sorftime 积分哨兵（Credit Sentinel）",
     "scope": "fetch_history / cruise_scheduler / config",
     "detail": "sorftime_reserve_credits=5000 水位预检：剩余积分 ≤ 保留水位自动停止广撒网扫描，把积分锁留给 product_content + product_reviews 深挖收口；状态/早报/审计输出哨兵快照。"},
    {"id": "r2-4-quota-lease-zero-retry", "title": "并发额度租约预检 + 积分不足 0 重试熔断",
     "scope": "fetch_history / cruise_scheduler",
     "detail": "QuotaLease 按任务分配本次调用配额上限，防 US/DE 并发抢光共享积分；Sorftime 积分不足/credit_left<=0/VendorError 立刻 0 重试触发会话级熔断（McpClient max_retries=0）。"},
    {"id": "r2-5-two-level-funnel", "title": "category_search 两级漏斗",
     "scope": "tree_scanner / screen_query",
     "detail": "一级先用廉价 category_search/初筛指标淘汰体量不足、高红海、红线叶；二级只为晋级叶生成 category_report/category_products 调用计划，US 实测省约 68% 积分（DE 约 88%）。"},
    {"id": "r2-6-tree-shared-dedupe", "title": "category_tree 共享节点/重复叶去重",
     "scope": "tree_scanner / screen_query",
     "detail": "自动对 category_tree 共享重复节点按 node_id 去重并合并 children；US Arts 实测 487 叶出现 → 434 唯一叶，省 53 个重复叶扫描。"},
    {"id": "r2-7-cross-site-calibrator", "title": "跨站点自动校准器（US Arts + DE Haustier v1→v2）",
     "scope": "recursive_evaluator / config",
     "detail": "沉淀 US（GMV≥$200k/units≥8k/Top3≤65%+新品活力/价格带占比≥15%）与 DE（月销≥5k/€60k/Top3≤55%/价格带≥30%/新品≥3且占比≥5%）实测校准规则到 config.calibrated_site_rules 与 recursive_audit."},
    {"id": "r2-8-review-backfill-dedup", "title": "评论回补去重（review_id / title+date+text_hash）",
     "scope": "pain_insights",
     "detail": "双源回补按 review_id 优先、否则 title + date + sha1(text) 去重，防止 SellerSprite/Sorftime 双源回补产生重复差评计数。"},
    {"id": "r2-9-v31-full-fusion", "title": "工作台 V3.1 全量融合渲染 + 递归演进时间轴",
     "scope": "build_workbench / templates",
     "detail": "融合 US 18 款（72 实拍图 + 6 多品牌专题 + 待深挖徽章）+ DE 16 款（80 图 + 4 德站专题）+ 既有 17 款；未深挖封顶 Watch 不误标 Go；递归面板展示 R1→US/DE v1→v2→R2 9 项改进完整时间轴。"},
]


def _normalize_root_label(s):
    return re.sub(r"[^a-z0-9]+", " ", str(s or "").lower()).strip()


def load_calibrated_site_rules(data_dir=None, config=None):
    """沉淀 US/DE 分站点校准规则：config.calibrated_site_rules 为基线，校验收到的夜战 calibrated_rules.json。"""
    config = config or {}
    cfg_rules = config.get("calibrated_site_rules") or {}
    out = {"US": None, "DE": None, "sources": [], "calibrations": CALIBRATED_SITE_CALIBRATIONS}
    for site in ("US", "DE"):
        base = next((c for c in CALIBRATED_SITE_CALIBRATIONS if c["site"] == site), None)
        merged = json.loads(json.dumps(base["rules"])) if base else {}
        if isinstance(cfg_rules.get(site), dict):
            for k, v in cfg_rules[site].items():
                if isinstance(v, dict) and isinstance(merged.get(k), dict):
                    merged[k].update(v)
                else:
                    merged[k] = v
        out[site] = {"version": (base or {}).get("to_version", "v2"), "rules": merged,
                     "root": (base or {}).get("root"), "source": (base or {}).get("scope")}
    # 校正：读取夜战落盘的 calibrated_rules.json 作为证据来源（只读）
    root = Path(data_dir or DEFAULT_DATA_DIR) / "overnight_20261215"
    if root.is_dir():
        for fp in sorted(root.rglob("calibrated_rules.json")):
            doc = _read_json(fp, {}) or {}
            doc_site = str(doc.get("site") or "").strip().upper()
            fp_low = str(fp).replace("\\", "/").lower()
            if doc_site.startswith("DE"):
                site = "DE"
            elif doc_site.startswith("US"):
                site = "US"
            elif "de_haustier" in fp_low or "haustier" in fp_low or "de_overnight" in fp_low:
                site = "DE"
            elif "arts" in fp_low or "us_arts" in fp_low or "us_overnight" in fp_low:
                site = "US"
            elif str(doc.get("root") or "").lower().find("haustier") >= 0:
                site = "DE"
            else:
                site = "US"
            out["sources"].append({
                "file": str(fp), "site": site,
                "version": doc.get("schema_version") or doc.get("version"),
                "calibrated_at": doc.get("calibrated_at") or doc.get("created_at"),
                "has_v1": bool(doc.get("v1") or doc.get("hard_gates")),
                "has_v2": bool(doc.get("v2") or doc.get("version")),
            })
            if out.get(site):
                out[site]["calibrated_file"] = str(fp)
    return out


def _whitelist_roots(config):
    out = []
    for c in (config or {}).get("whitelist_root_categories") or []:
        if isinstance(c, dict) and c.get("id"):
            out.append({"id": str(c.get("id")), "label": c.get("label") or str(c.get("id"))})
    return out


def _coverage_site(site_code, roots, items, state):
    root_ids = [r["id"] for r in roots]
    root_labels = {}
    for r in roots:
        root_labels[_normalize_root_label(r["label"])] = r["id"]
        root_labels[_normalize_root_label(r["id"])] = r["id"]
    root_labels.update({
        "haustier": "pet-supplies", "haustier pet supplies": "pet-supplies", "pet supplies": "pet-supplies",
        "arts crafts sewing": "arts-crafts-sewing", "arts crafts": "arts-crafts-sewing",
        "arts crafts and sewing": "arts-crafts-sewing", "arts crafts sewing supplies": "arts-crafts-sewing",
        "arts-crafts": "arts-crafts-sewing", "arts-crafts-sewing": "arts-crafts-sewing",
    })
    scanned = set()
    for h in (state or {}).get("scan_history") or []:
        if not isinstance(h, dict):
            continue
        hsite = _site_of(h)
        if hsite != site_code:
            continue
        for c in h.get("categories") or []:
            cid = str(c)
            if cid in root_ids:
                scanned.add(cid)
    for it in items or []:
        if _site_of(it) != site_code:
            continue
        cand = str(it.get("category_root_id") or "").strip()
        if cand in root_ids:
            scanned.add(cand)
        for label in (it.get("category_root"), it.get("root_category"), it.get("category_root_label"),
                      (it.get("category_path") or "").split(":")[0]):
            norm = _normalize_root_label(label)
            if not norm:
                continue
            if norm in root_labels:
                scanned.add(root_labels[norm])
                break
            matched = False
            for k, cid in root_labels.items():
                if k and (k in norm or norm in k):
                    scanned.add(cid)
                    matched = True
                    break
            if matched:
                break
        for c in it.get("whitelist_categories") or []:
            if str(c) in root_ids:
                scanned.add(str(c))
            elif _normalize_root_label(c) in root_labels:
                scanned.add(root_labels[_normalize_root_label(c)])
            elif str(c) in ("arts-crafts", "arts_crafts", "arts-crafts-sewing"):
                scanned.add("arts-crafts-sewing")
            elif str(c).lower() in ("haustier", "pet-supplies", "pet_supplies"):
                scanned.add("pet-supplies")
    ordered = [r for r in root_ids if r in scanned]
    pending = [r for r in root_ids if r not in scanned]
    return {
        "site": site_code,
        "total_categories": len(root_ids),
        "scanned_categories": ordered,
        "scanned_count": len(ordered),
        "pending_categories": pending,
        "pending_count": len(pending),
        "progress_pct": _pct(len(ordered), len(root_ids)),
        "label": "🇺🇸 美国站 US" if site_code == "US" else "🇩🇪 德国站 DE",
    }


def _diagnose_rejected(rejected, payload_stats):
    by_site = Counter()
    reason_counter = Counter()
    weak_review_only = []
    for r in rejected or []:
        if not isinstance(r, dict):
            continue
        by_site[_site_of(r)] += 1
        for reason in r.get("rejected_reasons") or []:
            reason_counter[str(reason)] += 1
        hc = r.get("hit_counts") or {}
        intent = int(hc.get("product_intent") or 0)
        l1 = int(hc.get("layer1") or 0)
        l2d = int(hc.get("layer2_detail") or 0)
        l2r = int(hc.get("layer2_review") or 0)
        if l2r > 0 and intent == 0 and l1 == 0 and l2d == 0:
            weak_review_only.append(r.get("asin"))
    total = len(rejected or [])
    false_kill_rate = _pct(len(weak_review_only), total)
    clean_count = int((payload_stats or {}).get("clean_count") or 0)
    leaks = int((payload_stats or {}).get("battery_leaks_in_pool") or 0)
    leak_rate = _pct(leaks, clean_count + leaks if (clean_count + leaks) else clean_count)
    return {
        "battery_rejected_total": total,
        "by_site": dict(by_site),
        "reasons_top": [{"reason": k, "count": v} for k, v in reason_counter.most_common(12)],
        "review_only_rejects": len(weak_review_only),
        "review_only_asins": sorted(a for a in weak_review_only if a),
        "false_kill_rate_pct": false_kill_rate,
        "battery_leaks_in_pool": leaks,
        "battery_leak_rate_pct": leak_rate,
        "rejected_giant_ledger_count": None,
    }


def _distribution(items):
    dims = ("market_size", "competition", "differentiation")
    buckets = {d: {"high": 0, "mid": 0, "low": 0} for d in dims}
    sums = {d: 0.0 for d in dims}
    missing_commercial = 0
    for it in items or []:
        comm = it.get("commercial") or {}
        sc = comm.get("scores") or {}
        if not sc:
            missing_commercial += 1
        for d in dims:
            v = sc.get(d)
            if v is None:
                continue
            sums[d] += float(v)
            if float(v) >= 70:
                buckets[d]["high"] += 1
            elif float(v) >= 45:
                buckets[d]["mid"] += 1
            else:
                buckets[d]["low"] += 1
    n = len(items or [])
    avg = {d: (round(sums[d] / n, 1) if n else 0.0) for d in dims}
    shares = {
        "market_low_share_pct": _pct(buckets["market_size"]["low"], n),
        "market_high_share_pct": _pct(buckets["market_size"]["high"], n),
        "competition_crowded_share_pct": _pct(buckets["competition"]["low"], n),
        "competition_high_share_pct": _pct(buckets["competition"]["high"], n),
        "differentiation_low_share_pct": _pct(buckets["differentiation"]["low"], n),
        "differentiation_high_share_pct": _pct(buckets["differentiation"]["high"], n),
    }
    flags = []
    if n and shares["market_low_share_pct"] > 55.0:
        flags.append("market_distribution_shift_low")
    if n and shares["competition_crowded_share_pct"] > 55.0:
        flags.append("competition_distribution_shift_crowded")
    if n and shares["differentiation_low_share_pct"] > 55.0:
        flags.append("differentiation_distribution_shift_weak")
    return {
        "item_count": n,
        "missing_commercial_count": missing_commercial,
        "averages": avg,
        "buckets": buckets,
        "shares": shares,
        "flags": flags,
    }


def _missing_diagnostics(items):
    fields = ["price", "rating", "ratings_count", "monthly_sales", "monthly_revenue", "category_path", "leaf_node_id"]
    total = len(items or [])
    per_field = OrderedDict()
    missing_cells = 0
    items_any = set()
    for f in fields:
        miss = 0
        for it in items or []:
            v = it.get(f)
            if v in (None, "", []):
                miss += 1
                items_any.add(it.get("asin"))
            elif isinstance(v, (int, float)) and v == 0 and f in ("price", "monthly_sales", "monthly_revenue"):
                miss += 1
                items_any.add(it.get("asin"))
        per_field[f] = {"missing": miss, "total": total, "missing_pct": _pct(miss, total)}
        missing_cells += miss
    return {
        "fields": per_field,
        "items_with_missing_any": len(items_any),
        "items_with_missing_any_pct": _pct(len(items_any), total),
        "missing_cell_rate_pct": _pct(missing_cells, total * len(fields)),
    }


def _build_suggestions(audit):
    sug = []
    diag = audit.get("diagnostics") or {}
    cov = audit.get("coverage") or {}
    rejected = diag.get("rejected") or {}
    dist = diag.get("distribution") or {}
    miss = diag.get("missing_data") or {}
    verdicts = audit.get("verdict_counts") or {}
    total = max(1, int(audit.get("summary", {}).get("total_items") or 0))

    if float(rejected.get("battery_leak_rate_pct") or 0) > 0:
        sug.append({
            "priority": "critical", "target": "battery_guard 零电池防线",
            "action": "主池检出带电漏网，立即补充对应语种正则/属性键并重跑双层排雷",
            "suggested_value": "battery_leaks_in_pool=0", "evidence": "当前漏网率 %.1f%%" % float(rejected.get("battery_leak_rate_pct") or 0),
        })
    if float(rejected.get("false_kill_rate_pct") or 0) >= 15.0:
        sug.append({
            "priority": "high", "target": "battery_guard 评论二筛口径",
            "action": "仅评论命中的拦截占比偏高，对否定语境/外部环境词增加人工复核白名单，降低误杀率",
            "suggested_value": "review_only_manual_review=true",
            "evidence": "仅评论命中拦截 %s 款，占拦截 %.1f%%" % (rejected.get("review_only_rejects"), rejected.get("false_kill_rate_pct")),
        })
    pending = int((audit.get("summary") or {}).get("pending_deep_verification_count") or 0)
    if pending > 0:
        sug.append({
            "priority": "high", "target": "待深挖复核收口（诚实终裁封顶项）",
            "action": "用 Sorftime 积分哨兵保留额度优先补 product_content 属性表 + product_reviews 真实差评；未深挖项继续保持封顶 🟡 Watch，严禁直接 🟢 Go",
            "suggested_value": "sorftime_reserve_credits=5000; pending_cap=Watch",
            "evidence": "当前 pending_deep_verification %d 款（deep_verified %s 款）" % (
                pending, (audit.get("summary") or {}).get("deep_verified_count", 0)),
        })
    for site in ("US", "DE"):
        cs = cov.get(site) or {}
        if site == "DE" and int(cs.get("scanned_count") or 0) == 0:
            sug.append({
                "priority": "high", "target": "DE 站点大类覆盖",
                "action": "待夜战 DE 产物落盘后放入 data/overnight_20261215/*_overnight_manifest.json 并重建工作台",
                "suggested_value": "de_scan_coverage≥1/16",
                "evidence": "当前 DE 已盘透大类 0/%d" % int(cs.get("total_categories") or 16),
            })
        elif int(cs.get("pending_count") or 0) > 0:
            sug.append({
                "priority": "medium", "target": "%s 大类覆盖" % site,
                "action": "按 4 组×4 类周轮巡继续补齐剩余根类目",
                "suggested_value": "%s scanned_categories=%d/%d" % (site, int(cs.get("scanned_count") or 0), int(cs.get("total_categories") or 16)),
                "evidence": "尚待盘点 %s" % ",".join(cs.get("pending_categories") or [])[:180],
            })
    if float(miss.get("missing_cell_rate_pct") or 0) > 25.0:
        sug.append({
            "priority": "medium", "target": "数据缺失率",
            "action": "对 price/rating/ratings/monthly_sales 缺失的夜战线索先走本地详情补采，再进入商业终裁",
            "suggested_value": "enrich_missing_fields_first=true",
            "evidence": "字段缺失率 %.1f%%（%d 款至少缺 1 项）" % (float(miss.get("missing_cell_rate_pct") or 0), int(miss.get("items_with_missing_any") or 0)),
        })
    if float((dist.get("shares") or {}).get("market_low_share_pct") or 0) > 55.0:
        sug.append({
            "priority": "medium", "target": "commercial_judge.market_size 阈值",
            "action": "体量低分占比偏高：按站点把体量阈值下调 10–15% 或改用类目大盘兜底，避免误杀中小类目",
            "suggested_value": "market_threshold_scale=0.88",
            "evidence": "体量低分占比 %.1f%%，均值 %.1f" % (float((dist.get("shares") or {}).get("market_low_share_pct") or 0), float((dist.get("averages") or {}).get("market_size") or 0)),
        })
    if float((dist.get("shares") or {}).get("competition_crowded_share_pct") or 0) > 55.0:
        sug.append({
            "priority": "medium", "target": "commercial_judge.competition 阈值",
            "action": "竞争激烈占比偏高：提高 Top3/Top10 集中度与评论壁垒惩罚权重，或收紧上游 maxRatings/集中度门槛",
            "suggested_value": "top3_ok=-5pt; ratings_barrier=5000",
            "evidence": "竞争低分占比 %.1f%%，均值 %.1f" % (float((dist.get("shares") or {}).get("competition_crowded_share_pct") or 0), float((dist.get("averages") or {}).get("competition") or 0)),
        })
    if float((dist.get("shares") or {}).get("differentiation_low_share_pct") or 0) > 55.0:
        sug.append({
            "priority": "medium", "target": "差异化证据链",
            "action": "差异化低分占比偏高：扩大负评采样页数/合并夜战痛点结论，确保每条线索有可落地 1688 改款抓手",
            "suggested_value": "review_sampling_pages+=1; overnight_pain_hooks_required=true",
            "evidence": "差异化低分占比 %.1f%%，均值 %.1f" % (float((dist.get("shares") or {}).get("differentiation_low_share_pct") or 0), float((dist.get("averages") or {}).get("differentiation") or 0)),
        })
    go_share = _pct(int(verdicts.get("Go") or 0), total)
    nogo_share = _pct(int(verdicts.get("NoGo") or 0), total)
    if verdicts and go_share < 5.0 and nogo_share > 55.0:
        sug.append({
            "priority": "medium", "target": "商业综合裁定阈值",
            "action": "Go 占比过低：复核三维权重与 Go 阈值（建议先人工抽检 3 款 NoGo），校准后再发夜战",
            "suggested_value": "go_threshold=total>=55 and dims>=52",
            "evidence": "Go %d / Watch %d / NoGo %d（Go 占比 %.1f%%）" % (
                int(verdicts.get("Go") or 0), int(verdicts.get("Watch") or 0), int(verdicts.get("NoGo") or 0), go_share),
        })
    if float(rejected.get("false_kill_rate_pct") or 0) < 15.0 and not any(s["priority"] == "critical" for s in sug):
        sug.append({
            "priority": "ok", "target": "零电池/巨头护城河",
            "action": "当前漏网率 0 且误杀率可控，保持规则并继续每轮记录可审计证据",
            "suggested_value": "no_change",
            "evidence": "误杀率 %.1f%%，漏网率 %.1f%%" % (float(rejected.get("false_kill_rate_pct") or 0), float(rejected.get("battery_leak_rate_pct") or 0)),
        })
    if not sug:
        sug.append({
            "priority": "ok", "target": "全链路健康度",
            "action": "本轮未发现需要校准的异常项，保持当前规则并持续采样复盘",
            "suggested_value": "no_change", "evidence": "池子 %d 款，诊断项全部正常" % total,
        })
    return sug


def diagnose_payload(payload, data_dir=None, state=None, config=None, rejected_audit=None, today=None):
    data_dir = Path(data_dir or DEFAULT_DATA_DIR)
    payload = payload or {}
    items = payload.get("items") or []
    rejected = payload.get("rejected") or []
    meta = payload.get("meta") or {}
    stats = meta.get("stats") or {}
    if state is None:
        state = _read_json(data_dir / "cruise_state.json", {}) or {}
    if config is None:
        config = _read_json(DEFAULT_CONFIG_PATH, {}) or {}
    if rejected_audit is None:
        rejected_audit = _read_json(data_dir / "rejected_battery_audit.json", {}) or {}

    site_counts = Counter(_site_of(it) for it in items)
    currency_counts = Counter(str(it.get("currency") or ("EUR" if _site_of(it) == "DE" else "USD")).upper() for it in items)
    verdict_counter = Counter((it.get("commercial") or {}).get("verdict") or "Unknown" for it in items)
    verdict_counts = {k: int(verdict_counter.get(k, 0)) for k in ("Go", "Watch", "NoGo")}
    if verdict_counter.get("Unknown"):
        verdict_counts["Unknown"] = int(verdict_counter["Unknown"])

    diag_rej = _diagnose_rejected(rejected, stats)
    # 状态账本中的 rejected_giant 数量（P3 巨人护城河永久拒绝）
    ledger = (state or {}).get("asin_ledger") or {}
    diag_rej["rejected_giant_ledger_count"] = sum(1 for r in ledger.values() if isinstance(r, dict) and r.get("status") == "rejected_giant")

    roots = _whitelist_roots(config)
    coverage = {
        "US": _coverage_site("US", roots, items, state),
        "DE": _coverage_site("DE", roots, items, state),
        "total_categories_per_site": len(roots),
    }
    dist = _distribution(items)
    missing = _missing_diagnostics(items)
    pending_deep = sum(1 for it in items if (it.get("commercial") or {}).get("pending_deep_verification"))
    deep_verified = sum(1 for it in items if (it.get("commercial") or {}).get("deep_verified"))
    site_calibrations = load_calibrated_site_rules(data_dir=data_dir, config=config)
    r2_titles = [x["title"] for x in R2_IMPROVEMENTS]
    audit = {
        "schema_version": AUDIT_SCHEMA,
        "generated_at": _now_iso(),
        "today": _today(today),
        "summary": {
            "total_items": len(items),
            "by_site": {"US": int(site_counts.get("US", 0)), "DE": int(site_counts.get("DE", 0))},
            "by_currency": dict(currency_counts),
            "verdict_counts": verdict_counts,
            "go_share_pct": _pct(verdict_counts.get("Go", 0), len(items)),
            "pending_deep_verification_count": pending_deep,
            "deep_verified_count": deep_verified,
            "rejected_battery_count": len(rejected),
            "clusters_count": len(payload.get("clusters") or []),
            "battery_leaks_in_pool": int(stats.get("battery_leaks_in_pool") or 0),
            "audited_total": int(stats.get("audited_total") or len(items)),
            "new_count": int(stats.get("new_count") or sum(1 for it in items if it.get("is_new"))),
        },
        "diagnostics": {
            "rejected": diag_rej,
            "distribution": dist,
            "missing_data": missing,
        },
        "coverage": coverage,
        "calibrated_site_rules": site_calibrations,
        "rule_evolution": {
            "from_version": "v1",
            "to_version": "v2",
            "at": _today(today),
            "changes": V1_TO_V2_CHANGES,
            "site_calibrations": CALIBRATED_SITE_CALIBRATIONS,
            "r2_improvements": R2_IMPROVEMENTS,
            "timeline": [
                {"phase": "R1 架构升级", "version": "v1 → v2 程序架构",
                 "items": [x["title"] for x in V1_TO_V2_CHANGES]},
                {"phase": "US/DE 夜战 v1→v2 业务校准", "version": "v1 → v2 分站点阈值",
                 "items": ["US Arts, Crafts & Sewing：价格带改占比≥15%、Top3≤65%+新品活力、units≥8k、趋势不硬淘汰",
                           "DE Haustier：月销≥5k/€60k、Top3≤55%、自营≤25%、均评≤1k、价格带≥30%、新品≥3且占比≥5%"]},
                {"phase": "R2 9 项程序与标准自改进", "version": "R2",
                 "items": r2_titles},
            ],
        },
        "inputs": {
            "data_dir": str(data_dir),
            "rejected_audit_file": str(data_dir / "rejected_battery_audit.json"),
            "rejected_audit_items": len((rejected_audit or {}).get("items") or []),
            "state_ledger_count": len(ledger),
        },
    }
    audit["suggestions"] = _build_suggestions(audit)
    audit["health"] = {
        "battery_defense": "ok" if diag_rej["battery_leak_rate_pct"] == 0 else "critical",
        "false_kill_watch": "warn" if diag_rej["false_kill_rate_pct"] >= 15.0 else "ok",
        "distribution_flags": dist.get("flags") or [],
        "pending_suggestions": sum(1 for s in audit["suggestions"] if s.get("priority") in ("high", "critical", "medium")),
    }
    return audit


def render_markdown(audit):
    s = audit.get("summary") or {}
    d = (audit.get("diagnostics") or {})
    rej = d.get("rejected") or {}
    dist = d.get("distribution") or {}
    miss = d.get("missing_data") or {}
    cov = audit.get("coverage") or {}
    lines = []
    lines.append("# 🔁 05 工作台递归自改进审计报告")
    lines.append("")
    lines.append("- 生成时间：%s" % audit.get("generated_at"))
    lines.append("- 审计日：%s · schema：%s" % (audit.get("today"), audit.get("schema_version")))
    lines.append("- 主池干净零电池：%d 款（US %d / DE %d；币种 %s）" % (
        int(s.get("total_items") or 0), int((s.get("by_site") or {}).get("US") or 0),
        int((s.get("by_site") or {}).get("DE") or 0), json.dumps(s.get("by_currency") or {}, ensure_ascii=False)))
    vc = s.get("verdict_counts") or {}
    lines.append("- 商业裁定分布：🟢 Go %d · 🟡 Watch %d · 🔴 NoGo %d（Go 占比 %.1f%%；待深挖复核 %s 款）" % (
        int(vc.get("Go") or 0), int(vc.get("Watch") or 0), int(vc.get("NoGo") or 0), float(s.get("go_share_pct") or 0),
        s.get("pending_deep_verification_count", 0)))
    lines.append("- 诚实终裁：deep_verified %s 款 · pending_deep_verification %s 款（未深挖最高封顶 🟡 Watch）" % (
        s.get("deep_verified_count", 0), s.get("pending_deep_verification_count", 0)))
    lines.append("- 排雷审计：%d 款拦截 · 带电漏网 %d · 漏网率 %.1f%% · 仅评论命中误杀率 %.1f%%" % (
        int(rej.get("battery_rejected_total") or 0), int(rej.get("battery_leaks_in_pool") or 0),
        float(rej.get("battery_leak_rate_pct") or 0), float(rej.get("false_kill_rate_pct") or 0)))
    lines.append("- 品类专题：%d 张 · 状态账本永久拒绝巨人/违规：%s 款" % (
        int(s.get("clusters_count") or 0), rej.get("rejected_giant_ledger_count")))
    lines.append("")
    lines.append("## 一、诊断指标")
    lines.append("")
    lines.append("| 诊断项 | 结果 |")
    lines.append("|---|---|")
    lines.append("| 误杀率（仅评论命中/拦截总数） | %.1f%%（%s 款） |" % (
        float(rej.get("false_kill_rate_pct") or 0), rej.get("review_only_rejects")))
    lines.append("| 带电漏网率 | %.1f%%（主池漏网 %s 款） |" % (
        float(rej.get("battery_leak_rate_pct") or 0), rej.get("battery_leaks_in_pool")))
    for dim, label in (("market_size", "体量"), ("competition", "竞争"), ("differentiation", "差异化")):
        buckets = ((dist.get("buckets") or {}).get(dim) or {})
        lines.append("| %s 分布（高/中/低） | %s / %s / %s（均值 %.1f） |" % (
            label, buckets.get("high", 0), buckets.get("mid", 0), buckets.get("low", 0),
            float((dist.get("averages") or {}).get(dim) or 0)))
    lines.append("| 分布偏移 flags | %s |" % (", ".join(dist.get("flags") or []) or "无"))
    lines.append("| 数据缺失率 | %.1f%%（%s 款至少缺 1 项） |" % (
        float(miss.get("missing_cell_rate_pct") or 0), miss.get("items_with_missing_any")))
    lines.append("")
    lines.append("## 二、全大类覆盖台账")
    lines.append("")
    lines.append("| 站点 | 已盘透 | 待盘点 | 进度 |")
    lines.append("|---|---:|---:|---:|")
    for code in ("US", "DE"):
        c = cov.get(code) or {}
        lines.append("| %s | %d / %d | %d | %.1f%% |" % (
            c.get("label") or code, int(c.get("scanned_count") or 0), int(c.get("total_categories") or 0),
            int(c.get("pending_count") or 0), float(c.get("progress_pct") or 0)))
    lines.append("")
    lines.append("## 三、v1 → v2 规则迭代变更")
    lines.append("")
    for ch in (audit.get("rule_evolution") or {}).get("changes") or []:
        lines.append("- **%s**（%s）：%s" % (ch.get("title"), ch.get("scope"), ch.get("detail")))
    lines.append("")
    lines.append("### 3.1 US/DE 夜战 v1→v2 分站点业务校准（R2 沉淀）")
    lines.append("")
    for cal in (audit.get("rule_evolution") or {}).get("site_calibrations") or []:
        lines.append("- **%s · %s**（%s → %s，%s）" % (
            cal.get("site"), cal.get("root"), cal.get("from_version"), cal.get("to_version"), cal.get("scope")))
        for change in cal.get("changes") or []:
            lines.append("  - %s" % change)
        rep = cal.get("replay") or {}
        if rep:
            lines.append("  - 回放：%s" % json.dumps(rep, ensure_ascii=False))
    lines.append("")
    lines.append("### 3.2 R1 架构升级 → US/DE v1→v2 业务校准 → R2 9 项程序与标准自改进时间轴")
    lines.append("")
    for stage in (audit.get("rule_evolution") or {}).get("timeline") or []:
        lines.append("- **%s**（%s）：%s" % (stage.get("phase"), stage.get("version"), "；".join(stage.get("items") or [])))
    lines.append("")
    lines.append("### 3.3 R2 9 项递归改进落地清单")
    lines.append("")
    for i, imp in enumerate((audit.get("rule_evolution") or {}).get("r2_improvements") or [], 1):
        lines.append("%d. **%s**（%s）：%s" % (i, imp.get("title"), imp.get("scope"), imp.get("detail")))
    lines.append("")
    lines.append("## 四、可执行参数校准建议")
    lines.append("")
    for i, sug in enumerate(audit.get("suggestions") or [], 1):
        lines.append("%d. [%s] **%s** → %s（建议参数：`%s`；证据：%s）" % (
            i, str(sug.get("priority") or "info").upper(), sug.get("target"), sug.get("action"),
            sug.get("suggested_value"), sug.get("evidence")))
    lines.append("")
    lines.append("---")
    lines.append("生成器：engine/recursive_evaluator.py（离线，0 付费 MCP）。")
    return "\n".join(lines)


def _atomic_write_text(path, text):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp.%d" % os.getpid())
    try:
        tmp.write_text(text, encoding="utf-8")
        os.replace(str(tmp), str(path))
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except Exception:
                pass


def write_audit(audit, out_dir=None):
    out_dir = Path(out_dir or DEFAULT_DATA_DIR)
    out_dir.mkdir(parents=True, exist_ok=True)
    json_path = out_dir / "recursive_audit_latest.json"
    md_path = out_dir / "recursive_audit_latest.md"
    _atomic_write_text(json_path, json.dumps(audit, ensure_ascii=False, indent=2))
    _atomic_write_text(md_path, render_markdown(audit))
    return {"json_path": str(json_path), "md_path": str(md_path)}


def generate_audit(payload, data_dir=None, out_dir=None, state=None, config=None, rejected_audit=None, today=None):
    audit = diagnose_payload(payload, data_dir=data_dir, state=state, config=config,
                             rejected_audit=rejected_audit, today=today)
    paths = write_audit(audit, out_dir=out_dir or data_dir or DEFAULT_DATA_DIR)
    audit["output_files"] = paths
    return audit


def evaluate_workspace(data_dir=None, workspace_root=None, today=None, out_dir=None):
    """独立 CLI：基于工作台数据构建内存 payload → 诊断并落盘 JSON/MD。"""
    engine_dir = str(Path(__file__).resolve().parent)
    if engine_dir not in sys.path:
        sys.path.insert(0, engine_dir)
    import build_workbench
    payload = build_workbench.process_pool(
        data_dir=data_dir or DEFAULT_DATA_DIR,
        workspace_root=workspace_root or WS,
        registry_path=Path(data_dir or DEFAULT_DATA_DIR) / "workbench_registry.json",
        decisions_path=Path(data_dir or DEFAULT_DATA_DIR) / "decisions.json",
        update_registry=False, max_edge=160, quality=45, today=today,
        write_recursive=False,
    )
    return generate_audit(payload, data_dir=data_dir or DEFAULT_DATA_DIR,
                          out_dir=out_dir or data_dir or DEFAULT_DATA_DIR, today=today)


def main(argv=None):
    ap = argparse.ArgumentParser(description="05 工作台递归自改进审计器（离线）")
    ap.add_argument("--data-dir", default=str(DEFAULT_DATA_DIR))
    ap.add_argument("--workspace-root", default=str(WS))
    ap.add_argument("--today", default=None)
    ap.add_argument("--out-dir", default=None)
    args = ap.parse_args(argv)
    audit = evaluate_workspace(data_dir=args.data_dir, workspace_root=args.workspace_root,
                               today=args.today, out_dir=args.out_dir)
    print(json.dumps({
        "ok": True,
        "json": audit["output_files"]["json_path"],
        "markdown": audit["output_files"]["md_path"],
        "summary": audit["summary"],
        "suggestions": audit["suggestions"],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
