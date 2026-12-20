"""Payload parsers for Sorftime / SellerSprite / MCP content blocks / trend series."""

import json
import re
from datetime import date

from .errors import NoticeOnlyError, PayloadError, RateLimitError, VendorError
from .io_util import canonical_json

NOTICE_TEXT_MARKERS = ("迁移提醒", "迁移至 MCP", "接口下线", "服务迁移")

MCP_BUSINESS_MARKERS = ("code", "data", "doc")
SELLERSPRITE_OK = ("OK", "SUCCESS", "200", "0")


def _try_json(text):
    if not isinstance(text, str):
        return None
    try:
        return json.loads(text)
    except Exception:
        return None


def _text_of_block(block):
    if isinstance(block, dict):
        return block.get("text") if isinstance(block.get("text"), str) else None
    return block if isinstance(block, str) else None


def split_content_blocks(raw):
    """Normalize raw payload / MCP result / content-block list into text/json blocks."""
    blocks = []
    if isinstance(raw, str):
        blocks.append({"index": 0, "text": raw, "json": _try_json(raw)})
    elif isinstance(raw, list):
        if raw and all(isinstance(x, str) for x in raw):
            for i, item in enumerate(raw):
                blocks.append({"index": i, "text": item, "json": _try_json(item)})
        else:
            for i, item in enumerate(raw):
                if isinstance(item, dict) and isinstance(item.get("text"), str):
                    blocks.append({"index": i, "text": item["text"], "json": _try_json(item["text"])})
                else:
                    blocks.append({"index": i, "text": None, "json": item})
    elif isinstance(raw, dict):
        content = raw.get("content")
        if isinstance(content, list):
            for i, item in enumerate(content):
                text = _text_of_block(item)
                if text is not None:
                    blocks.append({"index": i, "text": text, "json": _try_json(text)})
                else:
                    blocks.append({"index": i, "text": None, "json": item})
        else:
            blocks.append({"index": 0, "text": None, "json": raw})
    else:
        raise PayloadError("不支持的返回体类型: %s" % type(raw).__name__)
    return blocks


def _is_notice_block(block):
    parsed = block.get("json")
    text = block.get("text") or ""
    if isinstance(parsed, dict):
        keys = {str(k).lower() for k in parsed.keys()}
        if "notice" in keys and not (keys & {"code", "data", "doc"}):
            return True
    if any(marker in text for marker in NOTICE_TEXT_MARKERS):
        return True
    low = text.lower().strip()
    if low.startswith("notice") or ("notice" in low and not text.lstrip().startswith("{")):
        return True
    return False


def extract_business_and_notices(raw, source=""):
    """Split MCP multi-content results into (business_payload, notices, meta).

    notices keep the original text verbatim and are isolated from business data.
    """
    blocks = split_content_blocks(raw)
    notices = []
    business_candidates = []
    plain_texts = []
    for block in blocks:
        if _is_notice_block(block):
            text = block.get("text")
            if text is None:
                text = canonical_json(block.get("json"))
            notices.append({"block_index": block["index"], "text": text, "parsed": block.get("json")})
            continue
        parsed = block.get("json")
        if isinstance(parsed, dict):
            business_candidates.append(parsed)
        elif parsed is not None:
            business_candidates.append(parsed)
        elif block.get("text"):
            plain_texts.append(block["text"])

    business = None
    if business_candidates:
        for cand in business_candidates:
            if isinstance(cand, dict) and any(k in cand for k in MCP_BUSINESS_MARKERS):
                business = cand
                break
        if business is None:
            business = business_candidates[0]
    meta = {
        "block_count": len(blocks),
        "text_block_count": sum(1 for b in blocks if b.get("text") is not None),
        "notice_block_count": len(notices),
        "plain_text_blocks": plain_texts,
    }
    if business is None and notices:
        raise NoticeOnlyError(
            "仅收到服务 notice，未收到业务数据（%s）" % source if source else "仅收到服务 notice，未收到业务数据"
        )
    if business is None:
        preview = (plain_texts[0][:120] if plain_texts else "")
        raise PayloadError("返回体中未找到业务 JSON%s" % (("，文本片段: " + preview) if preview else ""))
    return business, notices, meta


def extract_sorftime(raw, tool=""):
    business, notices, meta = extract_business_and_notices(raw, source="sorftime.%s" % tool)
    if not isinstance(business, dict) or "data" not in business:
        raise PayloadError("Sorftime %s 返回体缺少 data 字段" % tool)
    return {"data": business["data"], "doc": business.get("doc"), "notices": notices, "meta": meta}


def extract_sellersprite(raw, tool=""):
    business, notices, meta = extract_business_and_notices(raw, source="sellersprite.%s" % tool)
    if not isinstance(business, dict):
        raise PayloadError("SellerSprite %s 返回体不是对象" % tool)
    code = business.get("code")
    if code is not None and str(code).strip().upper() not in SELLERSPRITE_OK:
        message = str(business.get("message") or "")[:160]
        marker_text = ("%s %s" % (code, message)).upper()
        rate_markers = ("MAXIMUM_ACCESS", "ACCESS_PER_MINUTE", "RATE_LIMIT", "TOO_MANY_REQUEST", "LIMIT_EXCEEDED")
        if any(m in marker_text for m in rate_markers) or "每分钟访问已达上限" in message or "rate limit" in message.lower() or "too many requests" in message.lower():
            raise RateLimitError("SellerSprite %s 触发限流: code=%s message=%s" % (tool, code, message))
        raise VendorError("SellerSprite %s 业务状态异常: code=%s message=%s" % (tool, code, message))
    if "data" not in business:
        raise PayloadError("SellerSprite %s 返回体缺少 data 字段" % tool)
    return {"data": business["data"], "code": code, "message": business.get("message"), "notices": notices, "meta": meta}


def extract_notices_only(raw):
    """Collect notices without requiring business data (used for the global notice pass)."""
    try:
        business, notices, meta = extract_business_and_notices(raw)
    except NoticeOnlyError:
        blocks = split_content_blocks(raw)
        notices = []
        for block in blocks:
            if _is_notice_block(block):
                text = block.get("text")
                if text is None:
                    text = canonical_json(block.get("json"))
                notices.append({"block_index": block["index"], "text": text, "parsed": block.get("json")})
        return notices
    except PayloadError:
        return []
    return notices


# ---------------------------------------------------------------------------
# Numbers / dates
# ---------------------------------------------------------------------------

def num_or_none(value):
    """Keep numeric values (including 0/0.0); map null/empty/-- to None."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return value
    if isinstance(value, str):
        text = value.strip().replace(",", "")
        if text in ("", "--", "-", "N/A", "n/a", "null", "None"):
            return None
        try:
            if "." in text or "e" in text.lower():
                return float(text)
            return int(text)
        except ValueError:
            return None
    return None


def is_missing_value(value):
    if value is None:
        return True
    if isinstance(value, str) and value.strip() in ("", "--", "-", "N/A", "n/a", "null", "None"):
        return True
    return False


def price_missing_or_zero(value):
    if is_missing_value(value):
        return True
    num = num_or_none(value)
    if num is None:
        return True
    try:
        return float(num) <= 0.0
    except (TypeError, ValueError):
        return True


def month_token(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        text = str(value)
    elif isinstance(value, float):
        if not value.is_integer():
            return None
        text = str(int(value))
    elif isinstance(value, str):
        text = value.strip()
    else:
        return None
    if len(text) != 6 or not text.isdigit():
        return None
    mm = int(text[4:6])
    if mm < 1 or mm > 12:
        return None
    return text


def month_of_date(iso_date):
    """'2026-12-14' -> '202612'."""
    match = re.match(r"^(\d{4})-(\d{2})", str(iso_date or ""))
    if not match:
        return None
    return match.group(1) + match.group(2)


def shift_month(yyyymm, delta):
    year = int(yyyymm[0:4])
    month = int(yyyymm[4:6])
    total = year * 12 + (month - 1) + delta
    return "%04d%02d" % (total // 12, total % 12 + 1)


# ---------------------------------------------------------------------------
# Trend series parsing and summary
# ---------------------------------------------------------------------------

def _mk_point(raw_month, raw_value, idx):
    month = month_token(raw_month)
    value = num_or_none(raw_value)
    return {"month": month, "value": value, "raw_month": raw_month, "raw_value": raw_value, "idx": idx}


def parse_trend_series(data):
    """Parse Sorftime category_trend data in any observed shape.

    Supports flat [yyyyMM, value, ...], ["yyyyMM=value", ...], list of objects,
    and {month: value} mapping. Months are normalized to 'YYYYMM'.
    """
    raw_points = []
    shape = None
    if isinstance(data, list) and not data:
        return {"shape": "empty", "raw_count": 0, "points": [], "invalid_points": [], "duplicate_months": [], "issues": []}
    if isinstance(data, dict) and not data:
        return {"shape": "empty", "raw_count": 0, "points": [], "invalid_points": [], "duplicate_months": [], "issues": []}
    if isinstance(data, list):
        if data and all(isinstance(x, str) and "=" in x for x in data):
            shape = "key_value_strings"
            for i, token in enumerate(data):
                key, _, val = token.partition("=")
                raw_points.append(_mk_point(key, val, i))
        elif data and all(isinstance(x, dict) for x in data):
            shape = "object_list"
            for i, obj in enumerate(data):
                month_raw = obj.get("month", obj.get("ym", obj.get("date", obj.get("month_key"))))
                if "value" in obj:
                    value_raw = obj["value"]
                elif "index" in obj:
                    value_raw = obj["index"]
                else:
                    value_raw = obj.get("value_raw")
                raw_points.append(_mk_point(month_raw, value_raw, i))
        elif data and all(not isinstance(x, (list, dict)) for x in data):
            shape = "flat_pairs"
            if len(data) % 2 != 0:
                raise PayloadError("trend 扁平数组长度为奇数 (%d)，无法按 [月, 值] 成对解析" % len(data))
            for i in range(0, len(data), 2):
                raw_points.append(_mk_point(data[i], data[i + 1], i // 2))
        else:
            raise PayloadError("无法识别的 trend data 数组结构")
    elif isinstance(data, dict):
        shape = "month_map"
        for i, (k, v) in enumerate(data.items()):
            raw_points.append(_mk_point(k, v, i))
    else:
        raise PayloadError("trend data 必须是数组或对象")

    issues = []
    by_month = {}
    invalid_points = []
    duplicates = []
    for pt in raw_points:
        if pt["month"] is None:
            invalid_points.append({"raw_month": pt["raw_month"], "raw_value": pt["raw_value"]})
            issues.append("无法解析的月份: %r" % (pt["raw_month"],))
            continue
        if pt["value"] is None:
            invalid_points.append({"month": pt["month"], "raw_value": pt["raw_value"]})
            issues.append("月份 %s 的值不是数字: %r" % (pt["month"], pt["raw_value"]))
            continue
        if pt["month"] in by_month:
            duplicates.append(pt["month"])
            issues.append("月份 %s 重复出现，保留首次值" % pt["month"])
            continue
        by_month[pt["month"]] = pt["value"]

    points = [{"month": m, "value": by_month[m]} for m in sorted(by_month.keys())]
    return {
        "shape": shape,
        "raw_count": len(raw_points),
        "points": points,
        "invalid_points": invalid_points,
        "duplicate_months": sorted(set(duplicates)),
        "issues": issues,
    }


def build_trend_summary(series, config, sorftime_node_id=None, source_ref=None, scope="node"):
    """Compute complete-month analysis; partial months are listed but never used for judgement."""
    data_month = config.get("data_month")
    as_of_date = config.get("as_of_date")
    cutoff = data_month or month_of_date(as_of_date)
    explicit_partial = [m for m in (config.get("partial_months") or []) if month_token(m)]
    min_complete = int(config.get("min_complete_months", 24) or 24)

    points = series.get("points") or []
    current_month = month_of_date(as_of_date)
    partial_entries = []
    complete_map = {}
    for pt in points:
        month = pt["month"]
        reason = None
        if month in explicit_partial:
            reason = "configured_partial_month"
        elif current_month and month == current_month:
            reason = "current_incomplete_month"
        elif cutoff and month > cutoff:
            reason = "after_complete_data_month_cutoff"
        if reason:
            partial_entries.append({"month": month, "value": pt["value"], "reason": reason, "excluded_from_analysis": True})
        else:
            complete_map[month] = pt["value"]

    summary = {
        "status": "empty",
        "source": "sorftime.category_trend",
        "sorftime_node_id": sorftime_node_id,
        "scope": scope,
        "source_ref": source_ref,
        "shape_detected": series.get("shape"),
        "raw_point_count": len(points),
        "raw_points_with_invalid": series.get("invalid_points") or [],
        "duplicate_months": series.get("duplicate_months") or [],
        "issues": list(series.get("issues") or []),
        "analysis_cutoff_month": cutoff,
        "excluded_partial_months": partial_entries,
        "complete_count": 0,
        "complete_months": [],
        "complete_series": {},
        "missing_months_in_window": [],
        "internal_gap_months": [],
        "has_gaps": False,
        "peak_months_by_year": {},
        "trough_months_by_year": {},
        "recurring_peak_month": None,
        "seasonality_confirmed": False,
        "seasonality_label": "待核：无完整月数据",
        "peak_to_trough_ratio": None,
        "year_month_coverage": {},
        "notes": [],
    }
    if not complete_map:
        return summary

    complete_months = sorted(complete_map.keys())
    summary["complete_months"] = complete_months
    summary["complete_series"] = {m: complete_map[m] for m in complete_months}
    summary["complete_count"] = len(complete_months)
    summary["min_complete_month"] = complete_months[0]
    summary["max_complete_month"] = complete_months[-1]

    window = []
    if cutoff:
        for i in range(min_complete):
            window.append(shift_month(cutoff, -(min_complete - 1 - i)))
    else:
        for i in range(min_complete):
            window.append(shift_month(complete_months[-1], -(min_complete - 1 - i)))
    window_set = set(window)
    missing_window = [m for m in window if m not in complete_map]
    summary["analysis_window"] = window
    summary["missing_months_in_window"] = missing_window
    internal = []
    for i in range(len(complete_months) - 1):
        start, end = complete_months[i], complete_months[i + 1]
        cursor = shift_month(start, 1)
        while cursor < end:
            internal.append(cursor)
            cursor = shift_month(cursor, 1)
    summary["internal_gap_months"] = internal
    summary["has_gaps"] = bool(missing_window or internal)

    years = {}
    for month in complete_months:
        year = month[0:4]
        years.setdefault(year, []).append(month)
    peak_by_year = {}
    trough_by_year = {}
    for year in sorted(years.keys()):
        months = years[year]
        values = {m: complete_map[m] for m in months}
        vmax = max(values.values())
        vmin = min(values.values())
        peak_by_year[year] = [m for m in months if values[m] == vmax]
        trough_by_year[year] = [m for m in months if values[m] == vmin]
        summary["year_month_coverage"][year] = {
            "months_present": len(months),
            "full_year": len(months) == 12,
        }
    summary["peak_months_by_year"] = peak_by_year
    summary["trough_months_by_year"] = trough_by_year

    all_values = list(complete_map.values())
    vmax_all = max(all_values)
    vmin_all = min(all_values)
    if vmin_all and vmin_all > 0:
        summary["peak_to_trough_ratio"] = round(float(vmax_all) / float(vmin_all), 3)

    qualifying = [y for y in sorted(years.keys()) if len(years[y]) >= 6]
    peak_sets = {y: tuple(m[4:6] for m in peak_by_year[y]) for y in qualifying}
    recurring = None
    if len(qualifying) >= 2:
        distinct = set(peak_sets.values())
        if len(distinct) == 1 and len(next(iter(distinct))) == 1:
            recurring = next(iter(distinct))[0]
    summary["recurring_peak_month"] = recurring

    complete_ok = len(complete_months) >= min_complete and not summary["has_gaps"]
    confirmed = bool(recurring and complete_ok and len(qualifying) >= 2)
    summary["seasonality_confirmed"] = confirmed
    if confirmed:
        summary["status"] = "ok"
        label = "重复峰值已确认：每年 %s 月为峰值月" % recurring
        if any(not summary["year_month_coverage"][y]["full_year"] for y in qualifying):
            label += "（部分年份月份不全，详见 year_month_coverage）"
        summary["seasonality_label"] = label
    else:
        summary["status"] = "ok" if complete_ok else "incomplete_history"
        if len(qualifying) >= 2 and recurring is None:
            parts = []
            for y in qualifying:
                parts.append("%s=%s" % (y, "/".join("%02d月" % int(m[4:6]) for m in peak_by_year[y])))
            summary["seasonality_label"] = "未确认：年度峰值月份不一致（" + "，".join(parts) + "）"
        elif len(qualifying) == 1:
            y = qualifying[0]
            summary["seasonality_label"] = "待核：仅 %s 年有足够月份（峰值 %s），无法完成两年重复性比较" % (
                y,
                "/".join("%02d月" % int(m[4:6]) for m in peak_by_year[y]),
            )
        elif not qualifying:
            summary["seasonality_label"] = "待核：完整月不足，无法判断季节峰值"
        else:
            summary["seasonality_label"] = "待核：样本月份不齐，不生成已确认季节标签"

    if partial_entries:
        summary["notes"].append(
            "已将未完整月排除出月度判断（保留原值）: " + ", ".join(e["month"] for e in partial_entries)
        )
    if missing_window:
        summary["notes"].append("近 %d 个月窗口缺少月份: %s" % (min_complete, ", ".join(missing_window)))
    if internal:
        summary["notes"].append("序列内部断档: " + ", ".join(internal))
    for y in qualifying:
        cov = summary["year_month_coverage"][y]
        if not cov["full_year"]:
            summary["notes"].append("%s 年仅有 %d 个完整月，峰值比较以该年可得月份为准" % (y, cov["months_present"]))
    summary["notes"].append("Sorftime 趋势为类目趋势指数，不是订单量或销售额真值；当季销量仅作背景。")
    return summary


def parse_date_safe(value):
    if not isinstance(value, str):
        return None
    text = value.strip()
    if re.match(r"^\d{4}-\d{2}-\d{2}$", text):
        try:
            return date(int(text[0:4]), int(text[5:7]), int(text[8:10]))
        except ValueError:
            return None
    return None
