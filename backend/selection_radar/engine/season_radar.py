#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""24 个月季节趋势解析与「9–12 月前置时间」三大雷达打分引擎。

诚实口径：
- 未完整月（默认 202612）不参与峰谷比 / 占比 / 同比计算，只作为图表斜纹提示；
- 缺失值（-1）不伪造为 0，单独计入 missing；
- 完整月数 < 12 的标记 insufficient_history=True（前端显示「趋势数据不足」）；
- 新品无 24 个月产品趋势时，旺季判断显式混合 / 兜底类目 24 个月趋势，并标注口径。
"""
from __future__ import annotations

import json
import re
from datetime import date
from pathlib import Path

PARTIAL_MONTHS_DEFAULT = ["202612"]
SPRING_SUMMER_MONTHS = [1, 2, 3, 4, 5, 6]
TARGET_MONTHS_DEFAULT = [9, 10, 11, 12]
RHYTHM_DEFAULT = "12月打样改款 → 明年5-6月大货 → 8月入仓 → 9-12月吃旺季"
SPRING_SUMMER_WARNING = "春夏短季（今年12月立项已赶不上明年春夏，仅作后年参考）"


def _to_int_month(month_str: str) -> int:
    s = str(month_str).replace("-", "")
    return int(s[4:6])


def _month_index(month_str: str) -> int:
    s = str(month_str).replace("-", "")
    return int(s[:4]) * 12 + int(s[4:6]) - 1


def _from_index(idx: int) -> str:
    y, m = divmod(idx, 12)
    return "%04d%02d" % (y, m + 1)


def _round(v, n=3):
    if v is None:
        return None
    return round(float(v), n)


def _flat_pairs_to_series(arr):
    out = {}
    if not isinstance(arr, (list, tuple)):
        return out
    for i in range(0, len(arr) - 1, 2):
        month = str(arr[i]).replace("-", "")
        if not re.fullmatch(r"\d{6}", month):
            continue
        val = arr[i + 1]
        try:
            val = float(val) if val is not None else None
        except Exception:
            val = None
        if val is not None and val < 0:
            val = None
        out[month] = val
    return out


def parse_trend_json(obj):
    """解析 Sorftime product_trend / category_trend 或 SellerSprite asin_sales_trend。

    返回 {"raw_series": {yyyyMM: value|None}, "source_kind": "sorftime"|"sellersprite", "missing": int}
    value=None 代表源里 -1 / null。
    """
    raw_series = {}
    source_kind = "unknown"
    if isinstance(obj, dict):
        # SellerSprite
        pts = obj.get("salesTrendPoints")
        if isinstance(pts, list):
            source_kind = "sellersprite"
            for p in pts:
                if not isinstance(p, dict):
                    continue
                month = str(p.get("month") or "").replace("-", "")
                if not re.fullmatch(r"\d{6}", month):
                    continue
                val = p.get("childUnitSales")
                if val is None:
                    val = p.get("parentUnitSales")
                try:
                    val = float(val) if val is not None else None
                except Exception:
                    val = None
                if val is not None and val < 0:
                    val = None
                raw_series[month] = val
            return {"raw_series": raw_series, "source_kind": source_kind,
                    "missing": sum(1 for v in raw_series.values() if v is None)}

        # Sorftime extracted: {"data": {"data": [...]}}
        data = obj.get("data")
        if isinstance(data, dict) and isinstance(data.get("data"), list):
            source_kind = "sorftime"
            raw_series = _flat_pairs_to_series(data["data"])
        elif isinstance(data, list):
            # category_trend raw parsed: {"doc":..., "data":[...]}
            source_kind = "sorftime"
            raw_series = _flat_pairs_to_series(data)
        elif isinstance(obj.get("raw_result"), dict):
            # 03 raw wrapper
            for blk in obj["raw_result"].get("content") or []:
                if isinstance(blk, dict) and blk.get("type") == "text":
                    try:
                        payload = json.loads(blk.get("text") or "{}")
                    except Exception:
                        continue
                    got = parse_trend_json(payload)
                    if got["raw_series"]:
                        return got
    elif isinstance(obj, list):
        source_kind = "sorftime"
        raw_series = _flat_pairs_to_series(obj)

    missing = sum(1 for v in raw_series.values() if v is None)
    return {"raw_series": raw_series, "source_kind": source_kind, "missing": missing}


def load_trend(path):
    try:
        obj = json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return {"raw_series": {}, "source_kind": "missing", "missing": 0}
    return parse_trend_json(obj)


def compute_profile(series, partial_months=None, missing_months=0, source_points=None):
    """基于有效月销量序列计算季节画像。series: {yyyyMM: value>=0}"""
    partial = set(partial_months or PARTIAL_MONTHS_DEFAULT)
    clean = {}
    for k, v in (series or {}).items():
        try:
            v = float(v)
        except Exception:
            continue
        if v >= 0:
            clean[str(k).replace("-", "")] = v
    full = {k: v for k, v in clean.items() if k not in partial}
    months = sorted(full)
    n = len(months)
    total = sum(full.values())
    out = {
        "source_points": source_points if source_points is not None else len(clean) + missing_months,
        "raw_months": len(clean) + missing_months,
        "missing_months": missing_months,
        "full_months": n,
        "range": [months[0], months[-1]] if months else [],
        "window_months": n,
        "peak_month": None,
        "peak_value": None,
        "trough_month": None,
        "trough_value": None,
        "peak_trough_ratio": None,
        "total_window_sales": total,
        "nov_dec_share_pct": 0.0,
        "q4_share_pct": 0.0,
        "sep_dec_share_pct": 0.0,
        "spring_summer_share_pct": 0.0,
        "apr_jun_share_pct": 0.0,
        "calendar_share_pct": {str(m): round(100.0 / 12, 3) for m in range(1, 13)},
        "calendar_observed_months": [],
        "observed_month_share_pct": {},
        "peak_calendar_month": None,
        "yoy_growth_pct": None,
        "yoy_basis": None,
        "yoy_note": None,
        "insufficient_history": n < 12,
        "reliable": n >= 12,
        "recent_growth_pct": None,
    }
    if not months:
        out["insufficient_history"] = True
        out["reliable"] = False
        return out

    if total > 0:
        peak_m = max(full, key=lambda k: full[k])
        trough_m = min(full, key=lambda k: full[k])
        out.update({
            "peak_month": peak_m,
            "peak_value": full[peak_m],
            "trough_month": trough_m,
            "trough_value": full[trough_m],
            "peak_trough_ratio": round(full[peak_m] / max(full[trough_m], 1e-9), 3) if full[trough_m] > 0 else round(full[peak_m] / 1.0, 3),
        })

        def share(ms):
            return round(100.0 * sum(full[k] for k in months if _to_int_month(k) in ms) / total, 2)

        out["nov_dec_share_pct"] = share([11, 12])
        out["q4_share_pct"] = share([10, 11, 12])
        out["sep_dec_share_pct"] = share([9, 10, 11, 12])
        out["spring_summer_share_pct"] = share(SPRING_SUMMER_MONTHS)
        out["apr_jun_share_pct"] = share([4, 5, 6])

        # 自然月画像（跨年同月均值），并对未观测自然月按观测月均值补平到全年 100% 口径
        by_month = {}
        for k, v in full.items():
            by_month.setdefault(_to_int_month(k), []).append(v)
        observed = sorted(by_month)
        avg = {m: sum(vs) / len(vs) for m, vs in by_month.items()}
        avg_total = sum(avg.values())
        if avg_total > 0:
            obs_count = len(observed)
            scale = obs_count / 12.0
            cal = {}
            obs_share = {}
            for m in range(1, 13):
                if m in avg:
                    s = round(avg[m] / avg_total * 100.0 * scale, 3)
                    obs_share[str(m)] = round(avg[m] / avg_total * 100.0, 2)
                else:
                    s = round(100.0 / 12.0, 3)
                cal[str(m)] = s
            out["calendar_share_pct"] = cal
            out["calendar_observed_months"] = observed
            out["observed_month_share_pct"] = obs_share
            out["peak_calendar_month"] = max(observed, key=lambda m: avg[m])

    # 同比：最近 12 个完整连续月 vs 前 12 个完整连续月
    idxs = sorted(_month_index(m) for m in months)
    if len(idxs) >= 24:
        last12 = idxs[-12:]
        prev12 = idxs[-24:-12]
        contiguous = (last12[-1] - last12[0] == 11 and prev12[-1] - prev12[0] == 11 and last12[0] - prev12[-1] == 1)
        if contiguous:
            last_sum = sum(full[_from_index(i)] for i in last12)
            prev_sum = sum(full[_from_index(i)] for i in prev12)
            if prev_sum > 0:
                out["yoy_growth_pct"] = round((last_sum / prev_sum - 1.0) * 100.0, 2)
                out["yoy_basis"] = "%s..%s vs %s..%s" % (
                    _from_index(last12[0]), _from_index(last12[-1]),
                    _from_index(prev12[0]), _from_index(prev12[-1]))
    if out["yoy_growth_pct"] is None:
        out["yoy_note"] = "insufficient complete months in both 12m windows"

    # 近期爬坡：最近完整月 vs 倒数第 3 个完整月
    if len(idxs) >= 3:
        last_val = full[_from_index(idxs[-1])]
        base_val = full[_from_index(idxs[-3])]
        if base_val > 0:
            out["recent_growth_pct"] = round((last_val / base_val - 1.0) * 100.0, 2)

    return out


def build_chart_grid(series, partial_months=None):
    """生成 24 个完整月 + 未完整月的诚实图表序列（缺数据为 None，绝不插值编造）。"""
    partial = set(partial_months or PARTIAL_MONTHS_DEFAULT)
    clean = {str(k).replace("-", ""): float(v) for k, v in (series or {}).items()
             if v is not None and float(v) >= 0}
    full_months = sorted(m for m in clean if m not in partial)
    partial_present = sorted(m for m in clean if m in partial)
    if not full_months and not partial_present:
        return []
    end_full = full_months[-1] if full_months else partial_present[-1]
    end_idx = _month_index(end_full)
    start_idx = end_idx - 23
    grid = []
    for i in range(start_idx, end_idx + 1):
        m = _from_index(i)
        val = clean.get(m)
        grid.append({
            "month": m,
            "yearMonth": "%s-%s" % (m[:4], m[4:]),
            "value": val,
            "partial": False,
            "missing": val is None,
        })
    for m in partial_present:
        grid.append({
            "month": m,
            "yearMonth": "%s-%s" % (m[:4], m[4:]),
            "value": clean.get(m),
            "partial": True,
            "missing": m not in clean,
        })
    return grid


def load_profile_from_file(path, partial_months=None):
    parsed = load_trend(path)
    raw = parsed["raw_series"]
    valid = {k: v for k, v in raw.items() if v is not None and v >= 0}
    profile = compute_profile(valid, partial_months=partial_months,
                              missing_months=parsed["missing"],
                              source_points=len(raw))
    chart = build_chart_grid(raw, partial_months=partial_months)
    return {"profile": profile, "chart": chart, "series": raw, "source_kind": parsed["source_kind"]}


def short_season_warning(profile, prefix=""):
    """识别 1–6 月春夏短季脉冲（需跨年且 4–6 月至少 2 个月显著放量，排除单月上市脉冲）。"""
    if not profile:
        return None
    n = profile.get("full_months") or 0
    if n < 18:
        return None
    peak_cal = profile.get("peak_calendar_month")
    if not peak_cal or not (1 <= int(peak_cal) <= 6):
        return None
    if (profile.get("spring_summer_share_pct") or 0) < 55:
        return None
    obs = profile.get("observed_month_share_pct") or {}
    warm_months = sum(1 for m in ("4", "5", "6") if (obs.get(m) or 0) >= 8.0)
    if warm_months < 2:
        return None
    return SPRING_SUMMER_WARNING


def seasonality_label(profile, prefix=""):
    """季节画像标签（中文）。"""
    if not profile:
        return "趋势数据不足"
    if not profile.get("reliable"):
        return "趋势数据不足（仅 %d 个完整月）" % (profile.get("full_months") or 0)
    q4 = profile.get("q4_share_pct") or 0
    pt = profile.get("peak_trough_ratio") or 0
    peak_cal = profile.get("peak_calendar_month")
    if short_season_warning(profile):
        return "春夏短季脉冲型"
    if q4 >= 45:
        return "Q4 旺季爆发型"
    if q4 >= 33:
        return "Q4 偏旺旺季型"
    if pt <= 3.5 and q4 <= 33:
        return "全年均衡常青型"
    if peak_cal in (1, 2, 3, 4, 5, 6) and (profile.get("spring_summer_share_pct") or 0) >= 45:
        return "春夏偏旺型"
    return "温和季节型"


def _calendar_target_share(profile, months):
    cal = (profile or {}).get("calendar_share_pct") or {}
    return sum(float(cal.get(str(m), 0.0)) for m in months)


def target_heat(product_profile, category_profile, months):
    """目标旺季月份热度：可信单品24m > 单品部分月混合类目 > 类目兜底。"""
    months = sorted(set(int(m) for m in months)) or TARGET_MONTHS_DEFAULT
    prod_obs = len((product_profile or {}).get("calendar_observed_months") or [])
    p_share = _calendar_target_share(product_profile, months)
    c_share = _calendar_target_share(category_profile, months)
    if (product_profile or {}).get("reliable") and prod_obs == 12:
        return round(p_share, 2), "单品24个月完整趋势"
    if prod_obs >= 4:
        return round(0.65 * p_share + 0.35 * c_share, 2), "单品趋势数据不足：65%% 单品上市以来 + 35%% 类目24个月"
    return round(c_share, 2), "单品趋势数据不足：改用类目24个月兜底"


def build_rhythm(target_months, current_month=12):
    months = sorted(set(int(m) for m in target_months)) or TARGET_MONTHS_DEFAULT
    if months == TARGET_MONTHS_DEFAULT:
        return RHYTHM_DEFAULT
    first = months[0]
    lead = (current_month - first) % 12
    if lead == 0:
        lead = 12
    return "提前 9–12 个月打样改款 → 提前 3–4 个月大货 → 提前 1 个月入仓 → 目标月 %s 吃旺季" % "/".join("%d月" % m for m in months)


def evergreen_eval(product_profile, category_profile):
    p = product_profile or {}
    c = category_profile or {}
    p_obs = len(p.get("calendar_observed_months") or [])
    p_yoy = p.get("yoy_growth_pct")
    confirmed = bool(
        p.get("reliable") and p_obs == 12
        and (p.get("peak_trough_ratio") or 999) <= 4.5
        and (p.get("q4_share_pct") or 100) <= 35
        and (p_yoy is None or p_yoy >= 0)
    )
    if confirmed:
        return {
            "in_evergreen": True,
            "status": "confirmed",
            "confidence": "高（单品 24 个月趋势）",
            "reason": "峰谷比 %.2f ≤ 4.5，Q4 占比 %.1f%% ≤ 35%%，全年 12 个月均衡" % (
                p.get("peak_trough_ratio") or 0, p.get("q4_share_pct") or 0),
        }
    p_obs_shares = p.get("observed_month_share_pct") or {}
    watch = bool(
        p_obs >= 6
        and (p.get("peak_trough_ratio") or 999) <= 5.0
        and (p.get("q4_share_pct") or 100) <= 35
        and (c.get("peak_trough_ratio") or 999) <= 3.0
        and (c.get("q4_share_pct") or 100) <= 35
        and (c.get("yoy_growth_pct") is None or c.get("yoy_growth_pct") >= 0)
    )
    if watch:
        return {
            "in_evergreen": True,
            "status": "watch",
            "confidence": "中（类目 24 个月常青兜底，单品趋势数据不足）",
            "reason": "单品仅 %d 个完整月但月度平稳；类目峰谷比 %.2f、Q4 占比 %.1f%% 均常青" % (
                p.get("full_months") or 0, c.get("peak_trough_ratio") or 0, c.get("q4_share_pct") or 0),
        }
    if not p.get("reliable"):
        reason = "趋势数据不足（单品仅 %d 个完整月），不硬凑常青" % (p.get("full_months") or 0)
    elif (p.get("peak_trough_ratio") or 0) > 4.5:
        reason = "峰谷比 %.1f 偏高，存在明显单季节脉冲" % (p.get("peak_trough_ratio") or 0)
    elif (p.get("q4_share_pct") or 0) > 35:
        reason = "Q4 占比 %.1f%% 偏高，依赖年末旺季" % (p.get("q4_share_pct") or 0)
    else:
        reason = "同比衰退，不符合常青刚需"
    return {"in_evergreen": False, "status": "no", "confidence": "—", "reason": reason}


def evaluate_item_radar(product_profile, category_profile, neg_total=0, pain_cluster_count=0,
                        curated=False, target_months=None, current_month=12):
    """对单个商品计算三大时间雷达 + 短季预警（Python 侧默认口径，供测试与清单审计）。"""
    months = sorted(set(int(m) for m in (target_months or TARGET_MONTHS_DEFAULT)))
    p = product_profile or {}
    c = category_profile or {}
    heat, heat_basis = target_heat(p, c, months)
    uniform = len(months) / 12.0 * 100.0
    prod_obs = len(p.get("calendar_observed_months") or [])
    peak_cal = p.get("peak_calendar_month") if prod_obs >= 4 else c.get("peak_calendar_month")
    peak_in_target = bool(peak_cal and int(peak_cal) in months)

    yoy_val = p.get("yoy_growth_pct")
    yoy_basis = "产品 24 个月同比"
    if yoy_val is None:
        yoy_val = c.get("yoy_growth_pct")
        yoy_basis = "新品无产品同比，参考类目 24 个月同比"
    not_declining = bool(yoy_val is not None and yoy_val >= -5.0)

    review_hook = bool((neg_total or 0) > 0 and ((pain_cluster_count or 0) > 0 or curated))
    target_pass = bool(not_declining and review_hook and (heat >= 38.0 or (peak_in_target and heat >= 33.4)))

    # 目标旺季立项雷达 0-100 分
    season_pts = max(0.0, min(55.0, (heat - uniform) / max(1e-6, 100.0 - uniform) * 55.0))
    if yoy_val is None:
        yoy_pts = 0.0
    else:
        yoy_pts = max(0.0, min(20.0, (yoy_val + 10.0) / 50.0 * 20.0))
    review_pts = 0.0
    if review_hook:
        review_pts = min(15.0, 5.0 + min(10.0, (pain_cluster_count or 0) * 3.0))
    conf_pts = 10.0 if (p.get("reliable") and prod_obs == 12) else (6.0 if prod_obs >= 4 else 3.0)
    target_score = round(season_pts + yoy_pts + review_pts + conf_pts, 1)

    if not not_declining:
        verdict = "同比衰退：暂缓立项"
    elif not review_hook:
        verdict = "缺真实差评改款抓手：先补评论证据"
    elif not target_pass:
        verdict = "目标旺季热度不足：仅作观察"
    elif heat_basis == "单品 24 个月完整趋势":
        verdict = "旺季命中 + 同比未衰退 + 有差评抓手：可立项打样"
    else:
        verdict = "旺季信号命中（单品趋势数据不足，已结合类目兜底）：建议先补 24 月趋势再拍板"

    short_warn = short_season_warning(p)
    if not short_warn and not p.get("reliable"):
        cat_warn = short_season_warning(c)
        if cat_warn:
            short_warn = cat_warn

    # 自定义目标月份的对齐分（与前端 JS 公式一致）
    season_align = max(0.0, min(100.0, (heat - uniform) / max(1e-6, 100.0 - uniform) * 100.0))
    yoy_component = 0.0 if yoy_val is None else max(0.0, min(100.0, (yoy_val + 20.0) / 80.0 * 100.0))
    recent = p.get("recent_growth_pct")
    recent_component = 50.0 if recent is None else max(0.0, min(100.0, (recent + 50.0) / 200.0 * 100.0))
    momentum_score = round(0.45 * yoy_component + 0.35 * season_align + 0.20 * recent_component, 1)

    return {
        "target": {
            "in_radar": target_pass,
            "months": months,
            "heat_pct": heat,
            "uniform_pct": round(uniform, 2),
            "heat_basis": heat_basis,
            "peak_calendar_month": peak_cal,
            "peak_in_target": peak_in_target,
            "yoy_pct": yoy_val,
            "yoy_basis": yoy_basis,
            "not_declining": not_declining,
            "review_hook": review_hook,
            "score": target_score,
            "verdict": verdict,
            "rhythm": build_rhythm(months, current_month=current_month),
        },
        "momentum": {
            "in_radar": bool(p.get("yoy_growth_pct") is not None and p.get("yoy_growth_pct") >= 10.0),
            "score": momentum_score,
            "yoy_pct": p.get("yoy_growth_pct"),
            "yoy_basis": "产品 24 个月同比" if p.get("yoy_growth_pct") is not None else "无产品同比（上市不足 24 个月）",
            "yoy_black_horse": bool(p.get("yoy_growth_pct") is not None and p.get("yoy_growth_pct") >= 10.0),
            "category_yoy_pct": c.get("yoy_growth_pct"),
            "recent_growth_pct": recent,
            "rule": "具备 24 个月真实产品同比且 YoY ≥ +10%（缺同比/负增长不纳入计数）",
        },
        "evergreen": evergreen_eval(p, c),
        "in_pain": bool((neg_total or 0) > 0 and ((pain_cluster_count or 0) > 0 or curated)),
        "short_season_warning": short_warn,
        "seasonality_label": seasonality_label(p),
        "category_seasonality_label": seasonality_label(c),
    }


def month_label(months):
    ms = sorted(set(int(m) for m in months))
    return "、".join("%d月" % m for m in ms)
