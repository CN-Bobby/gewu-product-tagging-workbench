#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""差评原声解析与「中文痛点 → 1688 改款抓手」自动归类。

全部结论均来自本地已落盘的真实差评文本（SellerSprite 负评 / Sorftime 低星评论），
不编造评论；未命中规则时给通用人工复核提示。
"""
from __future__ import annotations

import hashlib
import html as html_mod
import json
import re
from datetime import datetime, timezone
from pathlib import Path

PAIN_CLUSTERS = [
    {
        "key": "odor",
        "label": "刺鼻异味 / 胶水臭味",
        "patterns": r"\b(smell\w*|odor|stink\w*|skunk|weed|marijuana|fumes?|chemical)\b",
        "suggestion": "换无味环保胶/树脂（附 SDS 无毒报告），独立密封包装，开箱前无异味",
        "search_1688": "无味环保胶 ASTM D-4236 手工胶水 树脂",
    },
    {
        "key": "missing",
        "label": "缺件漏装 / 数量不足",
        "patterns": r"\b(missing|not included|didn'?t include|did not include|no .{0,18} included|only .{0,18} instead|fewer|not enough|short by)\b",
        "suggestion": "出厂称重 + 配件清单贴 + 分格独立包装，装箱前二次核数；工具/胶泥配足",
        "search_1688": "DIY 套装 分格收纳盒 配件包 工厂定制",
    },
    {
        "key": "packaging",
        "label": "包装 / 实物与主图落差",
        "patterns": r"\b(packag\w*|plastic box|pink box|as pictured|as shown|not as described|different from|came in)\b",
        "suggestion": "主图实拍真实包装，升级硬质彩盒/礼盒，避免透明廉价塑料盒造成落差",
        "search_1688": "硬质彩盒 礼盒定制 天地盖 包装厂",
    },
    {
        "key": "leak",
        "label": "漏液 / 破损",
        "patterns": r"\b(leak\w*|spill\w*|glue leaked|bottle broke|container broke)\b",
        "suggestion": "瓶口独立铝箔封口 + 加厚瓶壁 + 防漏内托，增加跌落测试",
        "search_1688": "铝箔封口 防漏瓶 定制内托 包装",
    },
    {
        "key": "brittle",
        "label": "易断 / 易裂 / 做工差",
        "patterns": r"\b(brittle|crack\w*|snapp\w*|snap\b|broke\b|broken\b|fell apart|fall apart|flimsy|cheaply made|poorly made|peel\w*|bent\b|durab\w*)\b",
        "suggestion": "关键受力件加固（加厚/金属/双锁扣），出厂抽检与防压包装",
        "search_1688": "加厚加固 双锁扣 五金配件 源头工厂",
    },
    {
        "key": "adhesive",
        "label": "粘性 / 固定不稳",
        "patterns": r"\b(doesn'?t stick|does not stick|didn'?t stick|not stick\w*|sticky|adhesive|slid\w*|slide\w*|slip\w*|stay in place|doesn'?t hold|did not hold|won'?t hold|won'?t stay|came off)\b",
        "suggestion": "升级 3M/高粘背胶或强磁/吸盘，清洁表面说明 + 固化时间标注",
        "search_1688": "3M 高粘背胶 强磁 吸盘 支架",
    },
    {
        "key": "seal_straw",
        "label": "杯盖 / 吸管 / 密封失效",
        "patterns": r"\b(straw\w* (?:break|crack|broke)|straw broke|leaks? around|seal\b|sucking air|lid (?:came|comes|open)|came open|opens? while)\b",
        "suggestion": "硅胶密封圈 + 双锁卡扣，吸管底部加固；出货做气密与开合寿命测试",
        "search_1688": "硅胶密封圈 双锁杯盖 加厚吸管配件",
    },
    {
        "key": "size",
        "label": "尺寸 / 容量与预期不符",
        "patterns": r"\b(too small|smaller|undersized|tiny|way small|very small|small\b|capacity)\b",
        "suggestion": "主图加比例尺与容量对比，增加加大版规格并明确尺寸表",
        "search_1688": "加大款 大容量 尺寸对比 定制",
    },
    {
        "key": "instructions",
        "label": "使用说明不清 / 上手难",
        "patterns": r"\b(instruction\w*|direction\w*|hard to use|difficult (?:for|to use)|confusing|not clear|how to use|complicated)\b",
        "suggestion": "附图文步骤卡 + 短视频二维码，关键步骤印在机身/内盖，降低上手门槛",
        "search_1688": "图文说明书 教程卡 二维码 印刷",
    },
    {
        "key": "ineffective",
        "label": "效果不达预期 / 过度宣传",
        "patterns": r"\b(doesn'?t work|does not work|didn'?t work|did not work|not working|doesn'?t perform|not effective|doesn'?t seem to work|waste of money|not worth|misleading|as advertised|doesn'?t do (?:anything|what)|do nothing|does nothing|no use|useless)\b",
        "suggestion": "收敛夸大宣传，补充真实实测对比与适用场景说明，提升核心性能",
        "search_1688": "升级配方 实测对比 场景说明 打样",
    },
    {
        "key": "fire_heat",
        "label": "耐热 / 安全隐患",
        "patterns": r"\b(fire|melt\w*|burn\w*|hazard\w*|dangerous|scald)\b",
        "suggestion": "改用耐高温材质（PPS/硅胶包边/金属件），明确功率分档与禁用场景并做认证",
        "search_1688": "耐高温材质 PPS 硅胶包边 食品级认证",
    },
    {
        "key": "qc_defect",
        "label": "质量不稳定 / 批次瑕疵",
        "patterns": r"\b(defect\w*|faulty|invalid|control line|expired?|expire\w*|dud|ruined|clog\w*|jam\w*|tangled?|extrusion|warp\w*|dried up|dry out|dries out|wrong color|colors? are wrong|nowhere near)\b",
        "suggestion": "加强来料与出厂全检，改进配方/密封防潮包装，批次可追溯",
        "search_1688": "来料全检 密封防潮包装 批次质检",
    },
    {
        "key": "seed",
        "label": "种子不发芽 / 发芽率低",
        "patterns": r"\b(germinat\w*|sprout\w*|didn'?t grow|not grow|dead seeds)\b",
        "suggestion": "标明发芽率与保质期，选用高发芽率种子 + 升级育苗块，附种植指南",
        "search_1688": "高发芽率种子 育苗块 种植套装",
    },
    {
        "key": "app_tech",
        "label": "App / 智能功能故障",
        "patterns": r"\b(qr code\w*|app\b|bluetooth|didn'?t connect|won'?t connect)\b",
        "suggestion": "二维码一物一码防重复，App 流程简化与兼容性测试，附离线替代方案",
        "search_1688": "一物一码 防伪二维码 蓝牙模块",
    },
    {
        "key": "grill_use",
        "label": "烹饪效果 / 粘锅糊底",
        "patterns": r"\b(grill marks?|doesn'?t leave|dries? (?:out|the)|dried out|stick\w* to the (?:pan|grill)|cook times?)\b",
        "suggestion": "抬高凸棱 + 加深导油槽，改善不粘涂层，附微波功率分档时间表与食谱卡",
        "search_1688": "压铸铝 陶瓷涂层 烤盘 不粘 定制",
    },
    {
        "key": "fit",
        "label": "尺寸 / 松紧不适配",
        "patterns": r"\b(fits? (?:too )?(?:loose|tight)|too long|too short|doesn'?t fit|not fit)\b",
        "suggestion": "增加可调节结构/多规格，主图给出适配尺寸区间",
        "search_1688": "可调节 多规格 适配 配件",
    },
]
COMPILED_CLUSTERS = [
    (c, re.compile(c["patterns"], re.I)) for c in PAIN_CLUSTERS
]

GENERIC_CLUSTER = {
    "key": "generic",
    "label": "综合做工 / 体验问题（需人工细读）",
    "suggestion": "逐条复核差评原声，锁定 Top1 痛点找 2 家 1688 工厂打样对比",
    "search_1688": "同款 改进款 源头工厂 打样",
}
HIGH_CONF_MIN_HITS = 2
HIGH_CONF_MIN_SHARE = 0.08
PAIN_RATING_LOW_MAX = 4.3
PAIN_MIN_NEG_SAMPLE = 8


def evaluate_pain_value(rating, neg_total, high_conf_count, high_conf_labels=None):
    """差评痛点改款雷达精准判定：评分 ≤ 4.3 或（≥2 个高置信痛点簇 且 真实负评 ≥ 8 条）。"""
    rating_val = None
    try:
        rating_val = float(rating) if rating is not None else None
    except Exception:
        rating_val = None
    rating_low = rating_val is not None and rating_val <= PAIN_RATING_LOW_MAX
    hc = int(high_conf_count or 0)
    neg = int(neg_total or 0)
    clusters_ok = hc >= 2
    sample_ok = neg >= PAIN_MIN_NEG_SAMPLE
    in_radar = bool(rating_low or (clusters_ok and sample_ok))
    if rating_low and clusters_ok and sample_ok:
        reason = "评分 %.1f ≤ 4.3；且命中 %d 个高置信痛点簇 + 真实负评 %d 条" % (rating_val, hc, neg)
    elif rating_low:
        reason = "评分 %.1f ≤ 4.3（低星客诉风险高）" % rating_val
    elif clusters_ok and sample_ok:
        reason = "评分 %.1f > 4.3，但命中 %d 个高置信痛点簇 + 真实负评 %d 条" % (rating_val if rating_val is not None else 0, hc, neg)
    else:
        missing = []
        if hc < 2:
            missing.append("高置信痛点簇 %d 个（需 ≥2）" % hc)
        if neg < PAIN_MIN_NEG_SAMPLE:
            missing.append("真实负评 %d 条（需 ≥8）" % neg)
        reason = "未达阈值：评分 %s > 4.3，%s" % (
            ("%.1f" % rating_val) if rating_val is not None else "—", "；".join(missing) or "证据不足")
    return {
        "in_radar": in_radar,
        "rating_low": rating_low,
        "rating": rating_val,
        "high_conf_count": hc,
        "high_conf_labels": list(high_conf_labels or []),
        "neg_total": neg,
        "clusters_ok": clusters_ok,
        "sample_sufficient": sample_ok,
        "rule": "评分 ≤ 4.3 或（高置信痛点簇 ≥ 2 且 真实负评 ≥ 8 条；高置信簇=命中 ≥2 条且占样本 ≥8%）",
        "reason": reason,
    }


def clean_text(text):
    if not text:
        return ""
    text = html_mod.unescape(str(text))
    text = re.sub(r"<\s*br\s*/?\s*>", " ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def _format_epoch_ms(ms):
    try:
        return datetime.fromtimestamp(float(ms) / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d")
    except Exception:
        return ""


def _format_sorftime_date(val):
    s = str(val or "").strip()
    if re.fullmatch(r"\d{8}", s):
        return "%s-%s-%s" % (s[:4], s[4:6], s[6:8])
    return s


def _extract_items_and_total(obj):
    if isinstance(obj, list):
        return [x for x in obj if isinstance(x, dict)], len(obj)
    if not isinstance(obj, dict):
        return [], 0
    for key in ("low_star_reviews", "items"):
        val = obj.get(key)
        if isinstance(val, list):
            total = obj.get("total") or obj.get("low_star_count") or len(val)
            return [x for x in val if isinstance(x, dict)], total
    if isinstance(obj.get("all_reviews"), list):
        items = [x for x in obj["all_reviews"] if isinstance(x, dict)]
        return items, obj.get("low_star_count") or len(items)
    for key in ("data", "raw_result"):
        if key in obj:
            items, total = _extract_items_and_total(obj[key])
            if items:
                return items, total
    return [], 0


def _normalize_sellersprite(it, source):
    star = it.get("star")
    try:
        star = float(star) if star is not None else None
    except Exception:
        star = None
    return {
        "review_id": str(it.get("reviewId") or it.get("review_id") or it.get("id") or "").strip(),
        "star": star,
        "title": clean_text(it.get("title")),
        "content": clean_text(it.get("content")),
        "date": _format_epoch_ms(it.get("date")),
        "author": it.get("author") or "",
        "verified": bool(it.get("verified")),
        "variants": it.get("skus") or [],
        "source": source,
    }


def _normalize_sorftime(it, source):
    star = it.get("star_rating")
    try:
        star = float(star) if star is not None else None
    except Exception:
        star = None
    return {
        "review_id": str(it.get("review_id") or it.get("reviewId") or it.get("id") or "").strip(),
        "star": star,
        "title": clean_text(it.get("title")),
        "content": clean_text(it.get("content")),
        "date": _format_sorftime_date(it.get("review_date")),
        "author": "",
        "verified": True,
        "variants": [it.get("variant_attribute")] if it.get("variant_attribute") else [],
        "source": source,
    }


def _dedupe_key(r):
    """R2 评论回补去重：优先 review_id，否则 title + date + sha1(text)。"""
    rid = re.sub(r"\W+", "", str((r or {}).get("review_id") or "").lower())
    if rid:
        return "rid:" + rid
    title_norm = re.sub(r"\W+", "", str((r or {}).get("title") or "").lower())
    date_norm = str((r or {}).get("date") or "").strip()
    text_hash = hashlib.sha1(str((r or {}).get("content") or "").strip().lower().encode("utf-8")).hexdigest()[:20]
    return "tdh:%s|%s|%s" % (title_norm, date_norm, text_hash)


def dedupe_reviews(reviews):
    """按 (review_id / title+date+text_hash) 对双源回补评论去重，保留首次出现顺序。"""
    out = []
    seen = set()
    for r in reviews or []:
        if not isinstance(r, dict):
            continue
        k = _dedupe_key(r)
        if k in seen:
            continue
        seen.add(k)
        out.append(r)
    return out


def load_negative_reviews(item, workspace_root=None, max_store=50):
    """合并 SellerSprite 负评与 04/T3 Sorftime 低星评论，去重后返回真实样本。"""
    paths = (item or {}).get("paths") or {}
    asin = (item or {}).get("asin") or ""
    merged = []
    seen = set()
    totals = []
    sources = []
    source_stats = []

    ss_path = paths.get("reviews_negative")
    if ss_path and Path(ss_path).is_file():
        try:
            raw = json.loads(Path(ss_path).read_text(encoding="utf-8"))
        except Exception:
            raw = None
        items, total = _extract_items_and_total(raw)
        norm = []
        for it in items:
            r = _normalize_sellersprite(it, "sellersprite.review")
            if r["star"] is not None and r["star"] > 3:
                continue
            norm.append(r)
        if norm:
            sources.append("SellerSprite 负评")
            source_stats.append({"name": "SellerSprite 负评", "total": int(total or len(norm)), "collected": len(norm)})
        if total:
            totals.append(int(total))
        for r in norm:
            k = _dedupe_key(r)
            if k and k not in seen:
                seen.add(k)
                merged.append(r)

    if workspace_root and asin:
        summary_path = (Path(workspace_root) / "data" / "legacy" / "04" / "T3-新品收集分析与早报脚本"
                        / "raw" / "reviews_summary.json")
        if summary_path.is_file():
            try:
                summary = json.loads(summary_path.read_text(encoding="utf-8"))
            except Exception:
                summary = {}
            rec = summary.get(asin) if isinstance(summary, dict) else None
            if isinstance(rec, dict):
                items = rec.get("low_star_reviews") or []
                norm = []
                for it in items:
                    r = _normalize_sorftime(it, "sorftime.product_reviews")
                    if r["star"] is not None and r["star"] > 3:
                        continue
                    norm.append(r)
                if norm:
                    sources.append("Sorftime 低星评论")
                    source_stats.append({"name": "Sorftime 低星评论",
                                         "total": int(rec.get("low_star_count") or len(norm)),
                                         "collected": len(norm)})
                low_count = rec.get("low_star_count")
                if low_count:
                    totals.append(int(low_count))
                for r in norm:
                    k = _dedupe_key(r)
                    if k and k not in seen:
                        seen.add(k)
                        merged.append(r)

    merged = dedupe_reviews(merged)
    merged.sort(key=lambda r: (r.get("star") if r.get("star") is not None else 9, r.get("date") or ""), reverse=False)
    # 1★ 优先，其次新鲜度
    merged.sort(key=lambda r: (r.get("star") if r.get("star") is not None else 9))
    neg_total = max(totals) if totals else len(merged)
    return {
        "asin": asin,
        "neg_total": neg_total,
        "neg_sampled": len(merged),
        "neg_stored": min(len(merged), max_store),
        "neg_sources": sources,
        "source_stats": source_stats,
        "source_label": " + ".join(sources) if sources else "无",
        "reviews": merged[:max_store],
        "all_reviews": merged,
    }


def analyze_pain_points(reviews):
    """基于真实差评文本做多标签关键词归桶（同一评论可命中多主题）。"""
    reviews = reviews or []
    hits = {c["key"]: {"count": 0, "quotes": []} for c in PAIN_CLUSTERS}
    for r in reviews:
        text = (r.get("title") or "") + " " + (r.get("content") or "")
        if not text.strip():
            continue
        for cluster, rx in COMPILED_CLUSTERS:
            if rx.search(text):
                rec = hits[cluster["key"]]
                rec["count"] += 1
                if len(rec["quotes"]) < 2:
                    quote = (r.get("content") or r.get("title") or "").strip()
                    if len(quote) > 220:
                        quote = quote[:220].rstrip() + "…"
                    rec["quotes"].append({"text": quote, "star": r.get("star"), "date": r.get("date") or ""})
                elif len(rec["quotes"]) < 2:
                    pass

    clusters = []
    for c in PAIN_CLUSTERS:
        rec = hits[c["key"]]
        if rec["count"] > 0:
            clusters.append({
                "key": c["key"],
                "label": c["label"],
                "count": rec["count"],
                "suggestion": c["suggestion"],
                "search_1688": c["search_1688"],
                "quotes": rec["quotes"],
            })
    clusters.sort(key=lambda x: (-x["count"], x["label"]))
    used_reviews = len(reviews)
    high_conf_all = [c for c in clusters
                     if c["count"] >= HIGH_CONF_MIN_HITS
                     and used_reviews > 0
                     and (c["count"] / float(used_reviews)) >= HIGH_CONF_MIN_SHARE]
    high_conf_labels = [c["label"] for c in high_conf_all]
    high_conf_count = len(high_conf_all)
    clusters = clusters[:4]
    if not clusters and reviews:
        first = reviews[0]
        quote = (first.get("content") or first.get("title") or "")[:220]
        clusters = [{
            "key": GENERIC_CLUSTER["key"],
            "label": GENERIC_CLUSTER["label"],
            "count": len(reviews),
            "suggestion": GENERIC_CLUSTER["suggestion"],
            "search_1688": GENERIC_CLUSTER["search_1688"],
            "quotes": [{"text": quote, "star": first.get("star"), "date": first.get("date") or ""}],
        }]
    return {
        "clusters": clusters,
        "cluster_count": len(clusters),
        "tags": [c["label"] for c in clusters],
        "review_count_used": used_reviews,
        "has_reviews": len(reviews) > 0,
        "high_conf_count": high_conf_count,
        "high_conf_labels": high_conf_labels,
        "high_conf_rule": "命中 ≥%d 条且占样本 ≥%d%%" % (HIGH_CONF_MIN_HITS, int(HIGH_CONF_MIN_SHARE * 100)),
    }


def star_distribution(reviews):
    dist = {"1": 0, "2": 0, "3": 0}
    for r in reviews or []:
        s = r.get("star")
        try:
            s = int(round(float(s)))
        except Exception:
            continue
        if 1 <= s <= 3:
            dist[str(s)] += 1
    return dist
