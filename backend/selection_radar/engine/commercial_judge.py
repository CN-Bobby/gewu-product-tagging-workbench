#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""三大商业判断评分引擎（US / DE 双站点差异化阈值）。

① 市场体量够（market_size）：类目大盘体量 / 单品月销与月销额，按 US/DE 差异化阈值量化 0–100；
② 竞争不过于激烈（competition）：Top3/Top10 集中度、自营占比、评论壁垒 ≤5000、新品破局信号；
③ 有差异化空间（differentiation）：真实差评痛点密度 + 可落地 1688 改款抓手。

输出自动综合裁定 🟢 Go / 🟡 Watch / 🔴 NoGo，同时兼容直接读取夜战双路产出的商业终裁结论/评分。
全部为离线确定性规则打分，每条分数均附可追溯证据原文。
"""
from __future__ import annotations

import datetime
import json
import math
import re
from pathlib import Path

from runtime_paths import runtime_config_path

DEFAULT_CONFIG_PATH = runtime_config_path()
_CONFIG_CACHE = {"mtime": None, "data": {}}


def load_config(config=None):
    """读取 cruise_config.json（带 mtime 缓存）；也允许测试直接传 dict。"""
    if isinstance(config, dict) and config:
        return config
    try:
        mtime = DEFAULT_CONFIG_PATH.stat().st_mtime
        if _CONFIG_CACHE["mtime"] != mtime:
            _CONFIG_CACHE["data"] = json.loads(DEFAULT_CONFIG_PATH.read_text(encoding="utf-8"))
            _CONFIG_CACHE["mtime"] = mtime
        return _CONFIG_CACHE["data"]
    except Exception:
        return _CONFIG_CACHE["data"] or {}

SITE_PROFILES = {
    "US": {
        "code": "US", "label": "🇺🇸 美国站", "currency": "USD", "symbol": "$", "fx_eur_usd": 1.0,
        # 类目 Top100 月销售额（美元）
        "cat_revenue_strong": 3000000.0, "cat_revenue_mid": 800000.0, "cat_revenue_min": 200000.0,
        # 单品月销/月销额
        "item_sales_strong": 1500, "item_sales_mid": 500, "item_sales_min": 200,
        "item_revenue_strong": 60000.0, "item_revenue_mid": 20000.0, "item_revenue_min": 5000.0,
        "top3_ok": 40.0, "top3_crowded": 65.0,
        "top10_ok": 65.0, "top10_crowded": 85.0,
        "amazon_self_ok": 20.0, "amazon_self_bad": 50.0,
        "ratings_barrier": 5000,
        "new_listing_days": 365,
    },
    "DE": {
        "code": "DE", "label": "🇩🇪 德国站", "currency": "EUR", "symbol": "€", "fx_eur_usd": 1.08,
        # 德国站体量阈值按站点购买力/盘子差异下调（更适配德国中小类目切入）
        "cat_revenue_strong": 1000000.0, "cat_revenue_mid": 300000.0, "cat_revenue_min": 80000.0,
        "item_sales_strong": 600, "item_sales_mid": 250, "item_sales_min": 100,
        "item_revenue_strong": 25000.0, "item_revenue_mid": 8000.0, "item_revenue_min": 2000.0,
        "top3_ok": 45.0, "top3_crowded": 72.0,
        "top10_ok": 70.0, "top10_crowded": 88.0,
        "amazon_self_ok": 22.0, "amazon_self_bad": 55.0,
        "ratings_barrier": 5000,
        "new_listing_days": 365,
    },
}

DIMENSION_META = {
    "market_size": {"key": "market_size", "label": "① 市场体量够", "short_label": "体量"},
    "competition": {"key": "competition", "label": "② 竞争不过于激烈", "short_label": "竞争"},
    "differentiation": {"key": "differentiation", "label": "③ 有差异化空间", "short_label": "差异化"},
}

VERDICT_LABELS = {"Go": "🟢 Go", "Watch": "🟡 Watch", "NoGo": "🔴 NoGo"}
PENDING_WATCH_LABEL = "🟡 Watch（待深挖复核）"
HONEST_VERDICT_RULE = ("诚实终裁硬门禁：pending_deep_verification（缺少真实 product_content 属性核验或真实买家差评原声）"
                       "最高只能给 🟡 Watch（待深挖复核），严禁直接 🟢 Go")


def _pending_status(value):
    s = str(value or "").strip().lower()
    if not s:
        return False
    return any(x in s for x in ("pending", "blocked", "quota", "not_started", "not_started",
                                 "not_run", "notrun", "incomplete", "missing", "todo", "未执行", "待深挖", "待补"))


def _assess_deep_verification(item, overnight=None):
    """诚实终裁证据审查：必须同时具备真实属性核验 + 真实买家差评痛点提炼。"""
    merged = dict(item or {})
    if isinstance(overnight, dict):
        for k, v in overnight.items():
            if k not in merged or merged.get(k) in (None, "", [], {}):
                merged[k] = v
    dd = merged.get("deep_dive") if isinstance(merged.get("deep_dive"), dict) else {}
    ba = merged.get("battery_audit") if isinstance(merged.get("battery_audit"), dict) else {}
    reasons = []
    missing = []
    pending_flag = False
    for key in ("pending_deep_verification", "pending_deep_verify", "deep_verification_pending"):
        if merged.get(key) is True:
            pending_flag = True
            reasons.append("explicit:%s=true" % key)
    if merged.get("deep_verified") is False:
        pending_flag = True
        reasons.append("explicit:deep_verified=false")

    dd_status = dd.get("status") or merged.get("deep_dive_status")
    if dd_status and _pending_status(dd_status):
        pending_flag = True
        reasons.append("deep_dive.status=%s" % dd_status)
    ba_status = ba.get("status") or merged.get("battery_audit_status")
    if ba_status and _pending_status(ba_status):
        pending_flag = True
        reasons.append("battery_audit.status=%s" % ba_status)
    for k in ("product_content_scan", "reviews_scan", "deep_scan"):
        st = ba.get(k) if k in ba else merged.get(k)
        if st is not None and _pending_status(st):
            pending_flag = True
            reasons.append("%s=%s" % (k, st))
    if dd:
        if "product_content" in dd and not dd.get("product_content"):
            pending_flag = True
            if "product_content" not in missing:
                missing.append("product_content")
            reasons.append("deep_dive.product_content=null")
        if "product_reviews" in dd and not dd.get("product_reviews"):
            pending_flag = True
            if "product_reviews" not in missing:
                missing.append("product_reviews")
            reasons.append("deep_dive.product_reviews=null")

    attr_raw = (merged.get("property") or merged.get("product_info") or merged.get("attributes")
                or merged.get("product_content") or dd.get("product_content"))
    attr_ok = bool(attr_raw) and not (isinstance(attr_raw, (list, dict, str)) and len(attr_raw) == 0)
    if not attr_ok:
        if "product_content/property" not in missing:
            missing.append("product_content/property")

    reviews = merged.get("reviews") if isinstance(merged.get("reviews"), dict) else {}
    neg_total = _first_num(reviews.get("neg_total"), merged.get("neg_total"),
                           merged.get("reviews_negative_count"), merged.get("negative_reviews_count"))
    pain_clusters = []
    if isinstance(reviews.get("pain"), dict):
        pain_clusters = reviews["pain"].get("clusters") or []
    if not pain_clusters:
        pain_clusters = (merged.get("pain_clusters") or merged.get("pain_points")
                         or merged.get("overnight_pain_hooks") or merged.get("pain_hooks") or [])
    review_items = reviews.get("items") or merged.get("review_items") or []
    pr = dd.get("product_reviews")
    if isinstance(pr, dict):
        if not neg_total:
            neg_total = _first_num(pr.get("neg_total"), pr.get("total"), pr.get("negative_count"), pr.get("count"))
        if not review_items:
            review_items = pr.get("items") or pr.get("reviews") or []
    reviews_ok = bool(neg_total is not None and float(neg_total) > 0 and (pain_clusters or review_items))
    if not reviews_ok:
        if neg_total is None or float(neg_total or 0) <= 0:
            if "reviews_negative" not in missing:
                missing.append("reviews_negative")
        else:
            if "pain_points/review_items" not in missing:
                missing.append("pain_points/review_items")

    has_verification_context = bool(
        merged.get("is_overnight") or merged.get("overnight_source") or merged.get("overnight_site")
        or merged.get("overnight_source_file") or dd or ba or merged.get("deep_verified") is not None
        or merged.get("pending_deep_verification") is not None)
    if has_verification_context:
        verified = bool(not pending_flag and attr_ok and reviews_ok)
    else:
        # 既有 17 款历史干净池已在阶段 1 完成完整双层排雷与真实评论核对，按既有深挖通过处理
        verified = bool(not pending_flag)
    if merged.get("deep_verified") is True and not pending_flag and attr_ok and reviews_ok:
        verified = True
    if not verified:
        if missing and not reasons:
            reasons.append("missing=" + ",".join(missing))
        elif missing:
            reasons.append("missing=" + ",".join(missing))
    return {
        "verified": verified,
        "pending": not verified,
        "attribute_evidence": attr_ok,
        "review_evidence": reviews_ok,
        "neg_total": neg_total,
        "pain_cluster_count": len(pain_clusters or []),
        "missing": missing,
        "reasons": reasons,
        "rule": HONEST_VERDICT_RULE,
    }


def normalize_site(site=None) -> str:
    s = str(site or "US").strip().upper()
    if s.startswith("DE") or s in ("AMAZON.DE", "GERMANY"):
        return "DE"
    return "US"


def normalize_currency(currency=None, site=None) -> str:
    c = str(currency or "").strip().upper()
    if c in ("EUR", "€"):
        return "EUR"
    if c in ("USD", "$"):
        return "USD"
    return "EUR" if normalize_site(site) == "DE" else "USD"


def site_profile(site=None) -> dict:
    return SITE_PROFILES[normalize_site(site)]


def _num(v):
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "")
    if not s:
        return None
    m = re.search(r"-?\d+(?:\.\d+)?", s)
    if not m:
        return None
    try:
        return float(m.group(0))
    except Exception:
        return None


def _first_num(*vals):
    for v in vals:
        n = _num(v)
        if n is not None:
            return n
    return None


def _clamp(v, lo=0.0, hi=100.0):
    return round(max(lo, min(hi, float(v))), 1)


def _scale_score(value, lo, hi):
    """lo→0 分，hi→100 分，对数平滑（适用于金额/销量跨数量级）。"""
    if value is None or value <= 0:
        return 0.0
    lo = max(1e-6, float(lo))
    hi = max(lo * 1.01, float(hi))
    v = max(lo, float(value))
    if v >= hi:
        return 100.0
    return round((math.log(v) - math.log(lo)) / (math.log(hi) - math.log(lo)) * 100.0, 1)


def _pct_val(v):
    n = _num(v)
    if n is None:
        return None
    if 0 <= n <= 1.0:
        return round(n * 100.0, 2)
    return round(n, 2)


def _extract_market_metrics(item, market_metrics=None):
    mm = {}
    for src in ((item or {}).get("market_metrics"), market_metrics):
        if isinstance(src, dict):
            for k, v in src.items():
                if v is not None and k not in mm:
                    mm[k] = v
    if not mm:
        # 直接字段兜底（夜战 manifest 可能拍平）
        mm = dict(item or {})
    return mm


def _cat_revenue(mm):
    return _first_num(
        mm.get("total_revenue"), mm.get("monthly_revenue_total"),
        mm.get("top100_monthly_sales_amount"), mm.get("monthly_sales_amount"),
        mm.get("category_monthly_revenue"), mm.get("category_revenue"),
        mm.get("market_monthly_revenue"),
    )


def _cat_units(mm):
    return _first_num(
        mm.get("total_units"), mm.get("monthly_sales_volume"),
        mm.get("top100_monthly_sales_volume"), mm.get("category_monthly_sales"),
        mm.get("category_units"),
    )


def score_market_size(item, site=None, market_metrics=None):
    item = item or {}
    site_norm = normalize_site(site or item.get("site"))
    prof = SITE_PROFILES[site_norm]
    cur = prof["symbol"]
    mm = _extract_market_metrics(item, market_metrics)
    evidence = []

    cat_rev = _cat_revenue(mm)
    cat_units = _cat_units(mm)
    item_sales = _first_num(item.get("monthly_sales"), item.get("units"), item.get("monthly_units"))
    item_rev = _first_num(item.get("monthly_revenue"), item.get("revenue"))
    price = _num(item.get("price"))
    if item_rev is None and item_sales is not None and price is not None:
        item_rev = item_sales * price

    components = []
    if cat_rev is not None and cat_rev > 0:
        rev_score = _scale_score(cat_rev, prof["cat_revenue_min"] * 0.5, prof["cat_revenue_strong"])
        components.append((rev_score, 0.55))
        evidence.append({
            "source": "类目大盘", "field": "total_revenue/top100_monthly_sales_amount",
            "text": "类目月销售额估算 %s%s（%s 阈值：强≥%s%s / 中≥%s%s / 弱<%s%s）" % (
                cur, format(cat_rev, ",.0f"), site_norm, cur, format(prof["cat_revenue_strong"], ",.0f"),
                cur, format(prof["cat_revenue_mid"], ",.0f"), cur, format(prof["cat_revenue_min"], ",.0f")),
        })
    if cat_units is not None and cat_units > 0:
        unit_score = _scale_score(cat_units, prof["item_sales_min"] * 20, prof["item_sales_strong"] * 400)
        components.append((unit_score, 0.20))
        evidence.append({
            "source": "类目大盘", "field": "total_units/top100_monthly_sales_volume",
            "text": "类目月销量估算 %s 件（%s 站点体量参考）" % (format(cat_units, ",.0f"), site_norm),
        })
    if item_sales is not None and item_sales > 0:
        sales_score = _scale_score(item_sales, prof["item_sales_min"] * 0.5, prof["item_sales_strong"])
        components.append((sales_score, 0.25))
        evidence.append({
            "source": "单品月销", "field": "monthly_sales",
            "text": "单品月销估算 %s 件（%s 阈值：强≥%s / 中≥%s）" % (
                format(item_sales, ",.0f"), site_norm,
                format(prof["item_sales_strong"], ","), format(prof["item_sales_mid"], ",")),
        })
    if item_rev is not None and item_rev > 0:
        item_rev_score = _scale_score(item_rev, prof["item_revenue_min"] * 0.5, prof["item_revenue_strong"])
        components.append((item_rev_score, 0.25))
        evidence.append({
            "source": "单品月销额", "field": "monthly_revenue",
            "text": "单品月销额估算 %s%s（%s 阈值：强≥%s%s / 中≥%s%s）" % (
                cur, format(item_rev, ",.1f"), site_norm, cur, format(prof["item_revenue_strong"], ",.0f"),
                cur, format(prof["item_revenue_mid"], ",.0f")),
        })

    if components:
        wsum = sum(w for _, w in components)
        score = sum(s * w for s, w in components) / wsum
    else:
        score = 20.0
        evidence.append({"source": "数据缺失", "field": "market size",
                         "text": "缺少类目大盘与单品月销数据，按保守 20 分处理（数据缺失）"})

    if score >= 70:
        grade = "体量充足"
    elif score >= 45:
        grade = "体量中等"
    else:
        grade = "体量偏小"
    return {
        "key": "market_size", "label": DIMENSION_META["market_size"]["label"], "short_label": "体量",
        "score": _clamp(score), "grade": grade, "evidence": evidence,
        "site": site_norm, "currency": prof["currency"],
        "thresholds": {k: prof[k] for k in ("cat_revenue_strong", "cat_revenue_mid", "item_sales_strong",
                                             "item_sales_mid", "item_revenue_strong", "item_revenue_mid")},
        "summary": "%s：%s（%s 分）" % (grade, evidence[0]["text"] if evidence else "—", _clamp(score)),
    }


def _new_signal(item, site_norm, prof):
    item = item or {}
    sig = item.get("new_entry_signal")
    launch_age = _num(item.get("listing_age_days"))
    if launch_age is None:
        age_years = _num(item.get("listing_age_years"))
        if age_years is not None:
            launch_age = age_years * 365
    if launch_age is None and item.get("launch_date"):
        try:
            import datetime
            ld = datetime.date.fromisoformat(str(item.get("launch_date"))[:10])
            launch_age = (datetime.date(2026, 12, 15) - ld).days
        except Exception:
            launch_age = None
    is_new = bool(item.get("is_new")) or (launch_age is not None and launch_age <= prof["new_listing_days"])
    views = item.get("views_matched") or item.get("view_tags") or item.get("source_views") or []
    view_a = any("view_a" in str(v).lower() or "new_breakout" in str(v).lower() for v in views)
    if sig is None:
        sig = bool(is_new or view_a or item.get("new_product_signal"))
    return {
        "new_signal": bool(sig or is_new or view_a),
        "launch_age_days": int(launch_age) if launch_age is not None else None,
        "view_a": view_a,
        "is_new": is_new,
    }


def score_competition(item, site=None, market_metrics=None):
    item = item or {}
    site_norm = normalize_site(site or item.get("site"))
    prof = SITE_PROFILES[site_norm]
    mm = _extract_market_metrics(item, market_metrics)
    evidence = []

    top3 = _first_num(item.get("top3_brand_crn"), item.get("top3_brand_share"),
                      mm.get("top3_brand_crn"), mm.get("top3_brand_sales_volume_share"),
                      mm.get("top3BrandCrn"))
    top3 = _pct_val(top3)
    top10 = _first_num(item.get("top10_brand_crn"), item.get("top10_brand_share"),
                       mm.get("top10_brand_crn"), mm.get("top10_brand_sales_volume_share"),
                       mm.get("top10BrandCrn"))
    top10 = _pct_val(top10)
    amazon_pct = _first_num(item.get("amazon_self_pct"), item.get("amazon_owned_share"),
                            mm.get("amazon_self_pct"), mm.get("amazon_owned_sales_volume_share"),
                            mm.get("amazonSelfProportion"))
    amazon_pct = _pct_val(amazon_pct)
    ratings = _first_num(item.get("ratings_count"), mm.get("average_ratings_count"))
    rating = _num(item.get("rating"))
    new_sig = _new_signal(item, site_norm, prof)
    brand_count = _first_num(item.get("brand_count"), mm.get("brand_count"))

    penalty = 0.0
    if top3 is not None:
        if top3 > prof["top3_crowded"]:
            penalty += min(40.0, 22.0 + (top3 - prof["top3_crowded"]) * 0.9)
        elif top3 > prof["top3_ok"]:
            penalty += (top3 - prof["top3_ok"]) / max(1e-6, (prof["top3_crowded"] - prof["top3_ok"])) * 22.0
        evidence.append({
            "source": "类目集中度", "field": "top3_brand_sales_volume_share",
            "text": "Top3 品牌集中度 %.1f%%（%s 阈值：可控≤%.0f%% / 激烈≥%.0f%%）" % (
                top3, site_norm, prof["top3_ok"], prof["top3_crowded"]),
        })
    else:
        evidence.append({"source": "类目集中度", "field": "top3_brand_crn",
                         "text": "Top3 品牌集中度缺失，按中性占位评估（数据缺失）"})

    if top10 is not None:
        if top10 > prof["top10_crowded"]:
            penalty += min(18.0, 8.0 + (top10 - prof["top10_crowded"]) * 0.6)
        elif top10 > prof["top10_ok"]:
            penalty += (top10 - prof["top10_ok"]) / max(1e-6, (prof["top10_crowded"] - prof["top10_ok"])) * 10.0
        evidence.append({
            "source": "类目集中度", "field": "top10_brand_sales_volume_share",
            "text": "Top10 品牌集中度 %.1f%%（%s 阈值：可控≤%.0f%% / 激烈≥%.0f%%）" % (
                top10, site_norm, prof["top10_ok"], prof["top10_crowded"]),
        })

    if amazon_pct is not None:
        if amazon_pct > prof["amazon_self_bad"]:
            penalty += min(22.0, 10.0 + (amazon_pct - prof["amazon_self_bad"]) * 0.8)
        elif amazon_pct > prof["amazon_self_ok"]:
            penalty += (amazon_pct - prof["amazon_self_ok"]) / max(1e-6, (prof["amazon_self_bad"] - prof["amazon_self_ok"])) * 10.0
        evidence.append({
            "source": "自营占比", "field": "amazon_owned_sales_volume_share",
            "text": "Amazon 自营销售占比 %.1f%%（%s 阈值：健康≤%.0f%% / 风险≥%.0f%%）" % (
                amazon_pct, site_norm, prof["amazon_self_ok"], prof["amazon_self_bad"]),
        })

    if ratings is not None:
        if ratings > prof["ratings_barrier"]:
            penalty += 32.0
            evidence.append({
                "source": "评论壁垒", "field": "ratings_count",
                "text": "头部在架评分数 %s 条 > 评论天花板 %d：评论护城河高，中小卖家难切入" % (
                    format(ratings, ",.0f"), prof["ratings_barrier"]),
            })
        elif ratings > 1000:
            penalty += min(12.0, (ratings - 1000) / 4000.0 * 12.0)
            evidence.append({
                "source": "评论壁垒", "field": "ratings_count",
                "text": "评分数 %s 条（≤%d 可切入，当前处于 1k–5k 中等壁垒）" % (
                    format(ratings, ",.0f"), prof["ratings_barrier"]),
            })
        else:
            evidence.append({
                "source": "评论壁垒", "field": "ratings_count",
                "text": "评分数 %s 条 ≤ 1000：评论壁垒低，符合中小卖家切入窗口" % format(ratings, ",.0f"),
            })
    if new_sig["new_signal"]:
        penalty = max(0.0, penalty - 8.0)
        evidence.append({
            "source": "新品破局信号", "field": "launch_date/is_new/views",
            "text": "新品破局信号：%s（上架 %s 天，View A=%s）→ 类目存在新进入窗口" % (
                "是" if new_sig["is_new"] else "是（夜战/视角信号）",
                new_sig["launch_age_days"] if new_sig["launch_age_days"] is not None else "未知",
                "是" if new_sig["view_a"] else "否"),
        })
    if brand_count is not None:
        evidence.append({"source": "类目品牌数", "field": "brand_count",
                         "text": "类目在架品牌数 %s 个" % format(brand_count, ",.0f")})

    score = _clamp(100.0 - penalty)
    if score >= 68:
        grade = "竞争可控"
    elif score >= 45:
        grade = "竞争中等"
    else:
        grade = "竞争激烈"
    return {
        "key": "competition", "label": DIMENSION_META["competition"]["label"], "short_label": "竞争",
        "score": score, "grade": grade, "evidence": evidence,
        "site": site_norm, "currency": prof["currency"],
        "metrics": {
            "top3_brand_concentration_pct": top3, "top10_brand_concentration_pct": top10,
            "amazon_self_pct": amazon_pct, "ratings_count": ratings, "rating": rating,
            "new_entry_signal": new_sig["new_signal"], "brand_count": brand_count,
        },
        "thresholds": {k: prof[k] for k in ("top3_ok", "top3_crowded", "top10_ok", "top10_crowded",
                                             "amazon_self_ok", "amazon_self_bad", "ratings_barrier")},
        "summary": "%s（%s 分）" % (grade, score),
    }


def _extract_hooks(item):
    item = item or {}
    hooks = []
    seen = set()

    def push(label, suggestion, search="", count=None, source="reviews"):
        lab = str(label or "").strip()
        sug = str(suggestion or "").strip()
        sea = str(search or "").strip()
        key = (lab.lower(), sug.lower(), sea.lower())
        if not (lab or sug or sea) or key in seen:
            return
        seen.add(key)
        hooks.append({"label": lab or "痛点改款", "suggestion": sug or "人工复核后对接 1688 打样",
                      "search_1688": sea or sug or "同款 改进款 源头工厂 打样",
                      "count": count, "source": source})

    # 1) 真实差评痛点聚类
    pain = ((item.get("reviews") or {}).get("pain") or {})
    for c in pain.get("clusters") or []:
        if isinstance(c, dict):
            push(c.get("label"), c.get("suggestion"), c.get("search_1688"), c.get("count"), "reviews.pain")
    for c in item.get("pain_clusters") or []:
        if isinstance(c, dict):
            push(c.get("label"), c.get("suggestion") or c.get("action"), c.get("search_1688") or c.get("search"), c.get("count"), "overnight.pain_clusters")
    # 2) 夜战显式 1688 / 差异化抓手
    for key in ("overnight_pain_hooks", "pain_hooks", "1688_hooks", "differentiation_hooks", "hooks"):
        for c in item.get(key) or []:
            if isinstance(c, str):
                push("差异化抓手", c, "", None, "overnight.%s" % key)
            elif isinstance(c, dict):
                push(c.get("label") or c.get("pain") or c.get("name"),
                     c.get("suggestion") or c.get("action") or c.get("hook") or c.get("improvement"),
                     c.get("search_1688") or c.get("search") or c.get("keyword"),
                     c.get("count"), "overnight.%s" % key)
    # 3) 03 终审参考卡
    cur = item.get("curated") or {}
    if cur.get("differentiation"):
        push("03 终审差异化", cur.get("differentiation"), cur.get("differentiation"), None, "curated")
    # 4) 夜战单项字段
    for key in ("differentiation", "1688_hook", "action_hook", "overnight_differentiation"):
        if item.get(key):
            push("差异化空间", item.get(key), item.get(key), None, "overnight.%s" % key)
    return hooks


def score_differentiation(item, site=None, market_metrics=None):
    item = item or {}
    site_norm = normalize_site(site or item.get("site"))
    prof = SITE_PROFILES[site_norm]
    evidence = []
    reviews = item.get("reviews") or {}
    pain = reviews.get("pain") or {}
    rating = _num(item.get("rating"))
    neg_total = _first_num(reviews.get("neg_total"), item.get("neg_total"), item.get("negative_reviews_count"))
    clusters = pain.get("clusters") or item.get("pain_clusters") or []
    if not clusters and item.get("overnight_pain_hooks"):
        clusters = item.get("overnight_pain_hooks")
    high_conf = _first_num(pain.get("high_conf_count"), item.get("high_conf_count"))
    if high_conf is None:
        high_conf = sum(1 for c in clusters if isinstance(c, dict) and (_num(c.get("count")) or 0) >= 2)
    hooks = _extract_hooks(item)

    score = 0.0
    if rating is not None:
        if rating <= 4.3:
            score += 22.0
            evidence.append({"source": "评分痛点", "field": "rating",
                             "text": "评分 %.1f★ ≤ 4.3：低分痛点明确，改款切入空间大" % rating})
        elif rating <= 4.5:
            score += 12.0
            evidence.append({"source": "评分痛点", "field": "rating",
                             "text": "评分 %.1f★（4.3–4.5）：存在一定改款空间" % rating})
        else:
            evidence.append({"source": "评分痛点", "field": "rating",
                             "text": "评分 %.1f★ > 4.5：基础口碑较好，需靠结构/材质/视觉微创新" % rating})
    if neg_total is not None:
        if neg_total >= 20:
            score += 15.0
        elif neg_total >= 8:
            score += 10.0
        elif neg_total > 0:
            score += 5.0
        evidence.append({"source": "差评样本", "field": "neg_total",
                         "text": "真实负评 %s 条%s" % (
                             format(neg_total, ",.0f"),
                             "（≥8 条，可支撑痛点密度判断）" if neg_total >= 8 else "（样本偏少，需补采）")})
    else:
        evidence.append({"source": "差评样本", "field": "neg_total",
                         "text": "差评样本缺失（数据缺失，差异化证据不足）"})
    n_clusters = len([c for c in clusters if isinstance(c, dict) or c])
    if n_clusters >= 2:
        score += 18.0
    elif n_clusters == 1:
        score += 10.0
    if n_clusters:
        names = [str((c.get("label") if isinstance(c, dict) else c) or "") for c in clusters]
        evidence.append({
            "source": "痛点聚类", "field": "pain.clusters",
            "text": "识别 %d 类真实痛点：%s" % (n_clusters, "、".join([x for x in names if x][:4]) or "—"),
        })
    else:
        evidence.append({"source": "痛点聚类", "field": "pain.clusters",
                         "text": "无可用痛点聚类（需补采评论或夜战痛点结论）"})
    hc = int(high_conf or 0)
    if hc >= 2:
        score += 14.0
    elif hc == 1:
        score += 7.0
    if hc:
        evidence.append({"source": "高置信痛点簇", "field": "high_conf_count",
                         "text": "高置信痛点簇 %d 个（命中≥2条且占样本≥8%%）" % hc})
    if hooks:
        if len(hooks) >= 2:
            score += 18.0
        else:
            score += 12.0
        h0 = hooks[0]
        evidence.append({
            "source": "1688 改款抓手", "field": "action_hooks",
            "text": "可落地改款抓手 %d 条：%s → %s（1688 搜索词：%s）" % (
                len(hooks), h0.get("label"), h0.get("suggestion"), h0.get("search_1688")),
        })
    else:
        evidence.append({"source": "1688 改款抓手", "field": "action_hooks",
                         "text": "暂无可落地 1688 改款抓手（缺少差评痛点/夜战差异化结论）"})

    score = _clamp(score)
    if score >= 65:
        grade = "差异化空间大"
    elif score >= 42:
        grade = "有改款空间"
    else:
        grade = "差异化证据不足"
    return {
        "key": "differentiation", "label": DIMENSION_META["differentiation"]["label"], "short_label": "差异化",
        "score": score, "grade": grade, "evidence": evidence,
        "site": site_norm, "currency": prof["currency"],
        "action_hooks": hooks[:8],
        "metrics": {
            "rating": rating, "neg_total": neg_total, "high_conf_count": hc,
            "pain_cluster_count": n_clusters, "hook_count": len(hooks),
        },
        "summary": "%s（%s 分）" % (grade, score),
    }


def _launch_date_str(item):
    item = item or {}
    for key in ("launch_date", "online_date", "available_date", "availableDate"):
        val = item.get(key)
        if val in (None, ""):
            continue
        if isinstance(val, (int, float)) and val > 0:
            try:
                ms = float(val)
                if ms > 1e12:
                    ms = ms / 1000.0
                return datetime.datetime.fromtimestamp(ms, datetime.timezone.utc).date().isoformat()
            except Exception:
                continue
        try:
            return datetime.date.fromisoformat(str(val)[:10]).isoformat()
        except Exception:
            continue
    return None


def launch_age_days_for(item, today=None):
    item = item or {}
    age = _num(item.get("listing_age_days"))
    if age is not None:
        return int(age)
    age_years = _num(item.get("listing_age_years"))
    if age_years is not None:
        return int(age_years * 365)
    ld = _launch_date_str(item)
    if not ld:
        return None
    ref = today if isinstance(today, datetime.date) else datetime.date(2026, 12, 15)
    try:
        return max(0, (ref - datetime.date.fromisoformat(ld)).days)
    except Exception:
        return None


def classic_old_rule_for(item, config=None):
    """按配置的经典老爆款品类排除表匹配（叶节点或标题关键词）。"""
    cfg = load_config(config)
    leaf = str((item or {}).get("leaf_node_id") or "")
    title = str((item or {}).get("title") or "").lower()
    for rule in cfg.get("classic_old_category_rules") or []:
        if not isinstance(rule, dict):
            continue
        leaves = [str(x) for x in (rule.get("leaf_node_ids") or [])]
        if leaf and leaf in leaves:
            return rule
        for kw in rule.get("title_keywords") or []:
            k = str(kw or "").strip().lower()
            if k and k in title:
                return rule
    return None


def classic_old_status(item, config=None, today=None):
    """经典老品类判定：老链接→剔除出池；2024 后新跟卖同款→降级 Watch 并标注审慎。"""
    cfg = load_config(config)
    rule = classic_old_rule_for(item, cfg)
    if not rule:
        return {"matched": False}
    age = launch_age_days_for(item, today=today)
    launch = _launch_date_str(item)
    cutoff = str(rule.get("listing_cutoff_date") or "2024-01-01")[:10]
    max_age = int(rule.get("max_listing_age_days") or cfg.get("view_b_max_listing_age_days", 730))
    old_by_date = bool(launch and launch[:10] < cutoff)
    old_by_age = bool(age is not None and age > max_age)
    is_old = old_by_date or old_by_age
    return {
        "matched": True,
        "rule_id": rule.get("id") or "classic_old_category",
        "label": rule.get("label") or "",
        "classic_period": rule.get("classic_period") or "",
        "launch_date": launch,
        "listing_age_days": age,
        "max_listing_age_days": max_age,
        "listing_cutoff_date": cutoff,
        "is_old_listing": is_old,
        "excluded": bool(rule.get("exclude_old_listings", True) and is_old),
        "is_new_follower": not is_old,
        "new_follower_verdict": rule.get("new_follower_verdict") or "Watch",
        "badge": rule.get("new_follower_badge") or "⏳ 经典老品类跟卖（审慎）",
        "reason": rule.get("reason") or "",
    }


def _view_b_age_guard(item, overnight=None, config=None):
    """视角 B 上架年限上限（默认 730 天/2 年内）：超龄老爆款直接 NoGo。"""
    cfg = load_config(config)
    merged = dict(item or {})
    if isinstance(overnight, dict):
        for k, v in overnight.items():
            if k not in merged or merged.get(k) in (None, "", [], {}):
                merged[k] = v
    max_age = int(cfg.get("view_b_max_listing_age_days") or 730)
    views = []
    for k in ("views_matched", "view_tags", "source_views", "views"):
        val = merged.get(k)
        if isinstance(val, (list, tuple)):
            views.extend(str(x) for x in val)
        elif val:
            views.append(str(val))
    view_b = any("view_b" in v.lower() or "high_sales_revamp" in v.lower() for v in views)
    age = launch_age_days_for(merged)
    if not view_b:
        return {"triggered": False, "view_b": False, "max_listing_age_days": max_age,
                "listing_age_days": age}
    triggered = bool(age is not None and age > max_age)
    return {"triggered": triggered, "view_b": True, "max_listing_age_days": max_age,
            "listing_age_days": age,
            "reason": ("视角B上架年限红线：上架 %s 天 > %d 天（2 年内），按老爆款降级 NoGo"
                       % (age, max_age)) if triggered else ""}


def _legacy_moat_guard(item, overnight=None):
    """V4 精选降级：>5000 评老品 / App-Connected / 强专利老品不进入首推 Go（降级 NoGo 或沉底）。"""
    merged = dict(item or {})
    if isinstance(overnight, dict):
        for k, v in overnight.items():
            if k not in merged or merged.get(k) in (None, "", [], {}):
                merged[k] = v
    text_parts = []
    for key in ("title", "brand", "description"):
        if merged.get(key):
            text_parts.append(str(merged.get(key)))
    cur = merged.get("curated")
    if isinstance(cur, dict):
        for key in ("headline", "differentiation", "summary"):
            if cur.get(key):
                text_parts.append(str(cur.get(key)))
    text = " ".join(text_parts)
    ratings = _first_num(item.get("ratings_count"), merged.get("ratings_count"))
    flags = []
    if ratings is not None and float(ratings) > 5000:
        flags.append("ratings_gt_5000")
    if re.search(r"app[\s\-]?connected|app[\s\-]?enabled|smart\s+app|proprietary\s+app|patent(?:ed)?",
                 text, re.I):
        flags.append("app_connected_or_patented")
    return {
        "triggered": bool(flags),
        "flags": flags,
        "ratings_count": ratings,
        "reason": ("V4 精选降级：%s（>5,000 评 / App-Connected / 强专利老品降级 NoGo，优先展示低评零电池真 Go 好品）"
                   % ",".join(flags)) if flags else "",
    }


def _extract_explicit_verdict(item):
    item = item or {}
    candidates = []
    for k in ("commercial_verdict", "final_verdict", "business_verdict", "verdict",
              "commercial_decision", "overnight_verdict", "recommendation", "verdict_label"):
        if item.get(k) not in (None, "", {}):
            candidates.append((k, item.get(k)))
    for nest_key in ("commercial", "judgement", "judgment", "final_judgement", "final_judgment",
                     "commercial_judge", "business_judgement"):
        nest = item.get(nest_key)
        if isinstance(nest, dict):
            for k in ("verdict", "final_verdict", "decision", "label", "result", "conclusion"):
                if nest.get(k) not in (None, "", {}):
                    candidates.append(("%s.%s" % (nest_key, k), nest.get(k)))
            break
    for field, raw in candidates:
        if isinstance(raw, dict):
            raw = raw.get("verdict") or raw.get("decision") or raw.get("label") or raw.get("result")
        if raw is None:
            continue
        s = str(raw).strip().lower()
        if not s:
            continue
        if any(x in s for x in ("nogo", "no-go", "no_go", "no go", "reject", "kill", "🔴", "否决", "不做", "淘汰", "pass")):
            return {"verdict": "NoGo", "source": "overnight_verdict", "field": field, "raw": str(raw)}
        if any(x in s for x in ("watch", "hold", "pending", "🟡", "观望", "待定", "观察")):
            return {"verdict": "Watch", "source": "overnight_verdict", "field": field, "raw": str(raw)}
        if any(x in s for x in ("go", "approve", "green", "🟢", "立项", "通过", "可做")):
            return {"verdict": "Go", "source": "overnight_verdict", "field": field, "raw": str(raw)}
    return None


def _extract_explicit_scores(item):
    item = item or {}
    raw = None
    for src in (item.get("commercial_scores"), item.get("scores"), item.get("dimension_scores"),
                (item.get("commercial") or {}).get("scores") if isinstance(item.get("commercial"), dict) else None):
        if isinstance(src, dict) and src:
            raw = src
            break
    if not raw:
        return {}
    out = {}
    aliases = {
        "market_size": ("market_size", "market", "marketSize", "volume", "market_volume", "体量", "市场规模"),
        "competition": ("competition", "competitive", "competition_score", "竞争"),
        "differentiation": ("differentiation", "differentiation_score", "diff", "differentiation_space", "差异化"),
    }
    for key, names in aliases.items():
        for n in names:
            if n in raw and raw[n] is not None:
                if isinstance(raw[n], dict):
                    val = _first_num(raw[n].get("score"), raw[n].get("value"))
                else:
                    val = _num(raw[n])
                if val is not None:
                    out[key] = _clamp(val)
                break
    return out


def evaluate_item(item, site=None, currency=None, market_metrics=None, overnight=None, config=None):
    item = item or {}
    site_norm = normalize_site(site or item.get("site") or (overnight or {}).get("site"))
    cur = normalize_currency(currency or item.get("currency") or (overnight or {}).get("currency"), site_norm)
    merged_for_explicit = dict(item)
    if isinstance(overnight, dict):
        for k, v in overnight.items():
            if k not in merged_for_explicit or merged_for_explicit.get(k) in (None, "", []):
                merged_for_explicit[k] = v
    market = score_market_size(item, site_norm, market_metrics)
    competition = score_competition(item, site_norm, market_metrics)
    differentiation = score_differentiation(item, site_norm, market_metrics)

    # 兼容夜战双路产出的商业维度评分（若提供则直接采用并保留证据）
    explicit_scores = _extract_explicit_scores(merged_for_explicit)
    dims = {"market_size": market, "competition": competition, "differentiation": differentiation}
    for k, v in explicit_scores.items():
        if k in dims:
            dims[k]["auto_score"] = dims[k]["score"]
            dims[k]["score"] = _clamp(v)
            dims[k]["source"] = "overnight_scores"
            dims[k]["evidence"].insert(0, {
                "source": "夜战双路商业终裁", "field": "commercial_scores.%s" % k,
                "text": "直接读取夜战商业评分 %s 分（自动规则分 %s）" % (_clamp(v), dims[k].get("auto_score")),
            })
            dims[k]["summary"] = "%s（%s 分 · 夜战终裁）" % (dims[k].get("grade"), _clamp(v))

    total = round(0.35 * dims["market_size"]["score"] + 0.30 * dims["competition"]["score"]
                  + 0.35 * dims["differentiation"]["score"], 1)
    reasons = []
    if dims["market_size"]["score"] < 35:
        reasons.append("市场体量不足")
    if dims["competition"]["score"] < 40:
        reasons.append("竞争过于激烈/评论壁垒过高")
    if dims["differentiation"]["score"] < 40:
        reasons.append("差异化空间证据不足")
    if dims["market_size"]["score"] >= 60 and dims["competition"]["score"] >= 55 and dims["differentiation"]["score"] >= 55 and total >= 58:
        auto_verdict = "Go"
    elif dims["market_size"]["score"] >= 45 and total >= 42 and not reasons:
        auto_verdict = "Watch"
    elif dims["market_size"]["score"] >= 45 and total >= 48:
        auto_verdict = "Watch"
    else:
        auto_verdict = "NoGo"
    if dims["competition"]["score"] < 35 and dims["differentiation"]["score"] < 55:
        auto_verdict = "NoGo"
        if "竞争过于激烈/评论壁垒过高" not in reasons:
            reasons.append("竞争过于激烈/评论壁垒过高")

    explicit = _extract_explicit_verdict(merged_for_explicit)
    if explicit:
        verdict = explicit["verdict"]
        source = explicit["source"]
        reasons = ["兼容夜战商业终裁：%s=%s" % (explicit["field"], explicit["raw"])] + reasons
    else:
        verdict = auto_verdict
        source = "auto_rules"
        if verdict == "Go":
            reasons = ["三维均达标：体量 %.1f / 竞争 %.1f / 差异化 %.1f" % (
                dims["market_size"]["score"], dims["competition"]["score"], dims["differentiation"]["score"])] + reasons
        elif verdict == "Watch":
            reasons = ["存在短板待验证：体量 %.1f / 竞争 %.1f / 差异化 %.1f" % (
                dims["market_size"]["score"], dims["competition"]["score"], dims["differentiation"]["score"])] + reasons
        else:
            reasons = reasons or ["综合分不足（%.1f）：暂不建议投入" % total]

    # 诚实终裁硬门禁：pending_deep_verification 候选最高只能 Watch，严禁直接 Go
    deep_verify = _assess_deep_verification(merged_for_explicit, overnight)
    raw_verdict = verdict
    capped_from_go = False
    if verdict == "Go" and deep_verify["pending"]:
        verdict = "Watch"
        capped_from_go = True
        source = (source + "_capped_pending") if source != "auto_rules" else "auto_rules_capped_pending"
        reasons = [
            "诚实终裁硬门禁：pending_deep_verification → 🟢 Go 封顶为 🟡 Watch（待深挖复核）"
            "（缺少真实 product_content 属性核验或真实买家差评原声）"
        ] + reasons
    elif deep_verify["pending"] and verdict == "Watch":
        reasons = ["待深挖复核：完成 product_content 属性核验 + 真实买家差评痛点提炼后才允许评估 Go"] + reasons
    legacy = _legacy_moat_guard(item, overnight)
    legacy_downgraded = False
    if legacy["triggered"] and verdict != "NoGo":
        legacy_downgraded = True
        reasons = [legacy["reason"]] + reasons
        verdict = "NoGo"
        source = (source + "_legacy_moat_downgrade") if source != "auto_rules" else "auto_rules_legacy_moat_downgrade"
    # V4.2 经典老品类跟卖防线：老链接兜底 NoGo；2024 后新跟卖同款降级 Watch 并显式打标
    cfg = load_config(config)
    classic_info = classic_old_status(merged_for_explicit, cfg)
    classic_old_follower = False
    classic_old_excluded = False
    classic_badge = ""
    if classic_info.get("matched"):
        if classic_info.get("excluded"):
            classic_old_excluded = True
            reasons = ["经典老品类排除：%s（上架 %s / %s 天，超过 %d 天或早于 %s）→ 剔除默认推荐池" % (
                classic_info.get("label"), classic_info.get("launch_date") or "未知",
                classic_info.get("listing_age_days"), classic_info.get("max_listing_age_days"),
                classic_info.get("listing_cutoff_date"))] + reasons
            if verdict != "NoGo":
                source = (source + "_classic_old_excluded") if source != "auto_rules" else "auto_rules_classic_old_excluded"
            verdict = "NoGo"
        elif classic_info.get("is_new_follower"):
            classic_old_follower = True
            classic_badge = classic_info.get("badge") or "⏳ 经典老品类跟卖（审慎）"
            reasons = ["%s：%s（上架 %s / %s 天 ≤ %d 天，按老品类跟卖降级 %s）" % (
                classic_badge, classic_info.get("label") or "经典老品类",
                classic_info.get("launch_date") or "未知", classic_info.get("listing_age_days"),
                classic_info.get("max_listing_age_days"), classic_info.get("new_follower_verdict") or "Watch")] + reasons
            if verdict == "Go":
                verdict = classic_info.get("new_follower_verdict") or "Watch"
                source = (source + "_classic_old_follower") if source != "auto_rules" else "auto_rules_classic_old_follower"
    # V4.2 视角 B 上架年限红线（<=730 天）
    vb_age = _view_b_age_guard(merged_for_explicit, overnight, cfg)
    view_b_age_excluded = False
    if vb_age.get("triggered") and verdict != "NoGo":
        view_b_age_excluded = True
        reasons = [vb_age.get("reason") or "视角B上架年限红线"] + reasons
        source = (source + "_view_b_age_guard") if source != "auto_rules" else "auto_rules_view_b_age_guard"
        verdict = "NoGo"
    verdict_label = VERDICT_LABELS[verdict]
    if deep_verify["pending"] and verdict == "Watch":
        verdict_label = PENDING_WATCH_LABEL
    pending_badge = ""
    if deep_verify["pending"]:
        pending_badge = "待补评论/属性复核 · 封顶 Watch"

    hooks = dims["differentiation"].get("action_hooks") or []
    return {
        "engine_version": "commercial-judge-v2-r2",
        "site": site_norm,
        "site_label": SITE_PROFILES[site_norm]["label"],
        "currency": cur,
        "currency_symbol": "€" if cur == "EUR" else "$",
        "verdict": verdict,
        "verdict_label": verdict_label,
        "verdict_source": source,
        "raw_verdict": raw_verdict,
        "verdict_capped_from_go": capped_from_go,
        "legacy_downgraded": legacy_downgraded,
        "legacy_moat_guard": legacy,
        "classic_old_follower": classic_old_follower,
        "classic_old_excluded": classic_old_excluded,
        "classic_old_badge": classic_badge,
        "classic_old_rule": classic_info if classic_info.get("matched") else None,
        "view_b_age_excluded": view_b_age_excluded,
        "view_b_max_listing_age_days": int(cfg.get("view_b_max_listing_age_days") or 730),
        "auto_verdict": auto_verdict,
        "explicit_verdict": explicit,
        "deep_verified": bool(deep_verify["verified"]),
        "pending_deep_verification": bool(deep_verify["pending"]),
        "pending_badge": pending_badge,
        "deep_verification": deep_verify,
        "honest_verdict_rule": HONEST_VERDICT_RULE,
        "total_score": total,
        "weights": {"market_size": 0.35, "competition": 0.30, "differentiation": 0.35},
        "dimensions": {
            "market_size": dims["market_size"],
            "competition": dims["competition"],
            "differentiation": dims["differentiation"],
        },
        "scores": {
            "market_size": dims["market_size"]["score"],
            "competition": dims["competition"]["score"],
            "differentiation": dims["differentiation"]["score"],
        },
        "action_hooks": hooks,
        "hook_1688": hooks[0] if hooks else {
            "label": "待补评论证据", "suggestion": "暂无差评抓手，先补采评论或夜战痛点结论",
            "search_1688": "同款 改进款 源头工厂 打样", "source": "fallback"},
        "reasons": reasons,
        "evidence": (
            [{"dimension": "market_size", **e} for e in dims["market_size"]["evidence"]]
            + [{"dimension": "competition", **e} for e in dims["competition"]["evidence"]]
            + [{"dimension": "differentiation", **e} for e in dims["differentiation"]["evidence"]]
        ),
    }


# 兼容别名
evaluate_commercial = evaluate_item
score_commercial = evaluate_item
