#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""阶段 3 运维实跑：历史月榜与增量补采脚本（按 docs/mcp_historical_capabilities.md 契约）。

能力：
  --source auto|sellersprite|sorftime   主数据源；auto 优先 Sorftime，积分耗尽自动无感降级 SellerSprite
  --months 2026-09,2026-10,2026-11,2026-12  历史月份列表（yyyy-MM）
  --dry-run                             只输出调用计划，不联网、不消耗积分
  --enrich-asins B0...,B0...            增量补采新 ASIN 的 detail / trend / 负评

默认不修改任何已有文件（增量：已存在回执默认跳过，--force 才覆盖）。
绝不打印/落盘任何凭据；凭据仅由既有 03 haulkit 配置在内存中解析。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from runtime_paths import runtime_root
ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))
ROOT = runtime_root()
WS = ROOT
PROTO = ENGINE_DIR
DEFAULT_MANIFEST = ROOT / "data" / "stage1_clean_pool_manifest.json"
DEFAULT_OUT = ROOT / "data" / "history_fetch"
DEFAULT_MONTHS = "2026-09,2026-10,2026-11,2026-12"
DEFAULT_TARGET_FALLBACK = {
    "node_id": "289822",
    "node_id_path": "1055398:284507:289814:19343857011:289822",
    "name": "Grill Pans",
    "category_root": "Kitchen & Dining",
}


def default_rolling_months(today=None) -> list[str]:
    """默认滚动窗：T0（当前月）+ T-1（上一个完整自然月），含 1 月回退上年 12 月。"""
    from datetime import date as _date
    try:
        sys.path.insert(0, str(ROOT / "engine"))
        from dedup_engine import compute_rolling_window
        return compute_rolling_window(today)["months"]
    except Exception:
        d = today if isinstance(today, _date) else _date.today()
        y, m = d.year, d.month
        pm = m - 1 if m > 1 else 12
        py = y if m > 1 else y - 1
        return ["%04d-%02d" % (y, m), "%04d-%02d" % (py, pm)]


class QuotaExhaustedError(RuntimeError):
    """Sorftime 积分耗尽（自动降级触发条件）。"""


QUOTA_MARKERS = (
    "积分不足", "升级您的套餐", "余额不足", "额度不足",
    "insufficient credit", "insufficient quota", "quota exceeded",
    "out of credits", "no credits",
)
QUOTA_BROAD_PATTERN = re.compile(r"\b(?:quota|credits?|insufficient)\b|积分不足|余额不足|额度不足|配额不足", re.I)


def is_quota_message(text, broad=True) -> bool:
    low = str(text or "").lower()
    if any(m.lower() in low for m in QUOTA_MARKERS):
        return True
    if broad:
        return bool(QUOTA_BROAD_PATTERN.search(str(text or "")))
    return False


def is_vendor_error(exc) -> bool:
    """识别 haulkit VendorError（含子类 / code=VENDOR_ERROR）。"""
    if exc is None:
        return False
    if any(cls.__name__ == "VendorError" for cls in type(exc).__mro__):
        return True
    if getattr(exc, "code", None) == "VENDOR_ERROR":
        return True
    return False


def _exc_text(exc) -> str:
    parts = [str(exc), str(getattr(exc, "message", "") or "")]
    details = getattr(exc, "details", None)
    if details:
        try:
            parts.append(json.dumps(details, ensure_ascii=False))
        except Exception:
            parts.append(str(details))
    return " ".join(p for p in parts if p)


def is_quota_or_vendor_error(exc) -> bool:
    """积分/配额耗尽判定：QuotaExhaustedError、VendorError 或常见关键词。"""
    if isinstance(exc, QuotaExhaustedError):
        return True
    if is_vendor_error(exc):
        return True
    return is_quota_message(_exc_text(exc), broad=True)


# ---------------------------------------------------------------------------
# R2：Sorftime 积分哨兵（Credit Sentinel）+ 并发额度租约（Quota Lease）
# ---------------------------------------------------------------------------
DEFAULT_SORFTIME_RESERVE_CREDITS = 5000
DEEP_DIVE_TOOLS = {"product_content", "product_reviews", "product_trend", "product_traffic_terms",
                   "product_detail", "asin_detail", "asin_sales_trend", "keepa_info", "review", "traffic_keyword"}
CREDIT_KEYS = ("credit_left", "credits_left", "credit_balance", "remaining_credits", "remaining_credit",
               "credits_remaining", "balance_credits", "credit_remaining", "available_credits")


def extract_credit_snapshot(payload):
    """递归从 Sorftime 回执/响应中提取积分水位（credit_left 等字段）。"""
    found = {}

    def walk(obj, depth=0):
        if depth > 8:
            return
        if isinstance(obj, dict):
            for k in CREDIT_KEYS:
                if k in obj and k not in found:
                    v = obj.get(k)
                    if isinstance(v, (int, float)) and not isinstance(v, bool):
                        found[k] = float(v)
                    elif isinstance(v, str):
                        m = re.search(r"-?\d+(?:\.\d+)?", v)
                        if m:
                            found[k] = float(m.group(0))
            for v in obj.values():
                if isinstance(v, (dict, list)):
                    walk(v, depth + 1)
        elif isinstance(obj, list):
            for v in obj:
                if isinstance(v, (dict, list)):
                    walk(v, depth + 1)
        elif isinstance(obj, str) and len(obj) < 20000:
            for key in CREDIT_KEYS:
                m = re.search(r'"%s"\s*:\s*(-?\d+(?:\.\d+)?)' % re.escape(key), obj)
                if m and key not in found:
                    found[key] = float(m.group(1))
    walk(payload)
    credit_left = None
    for k in CREDIT_KEYS:
        if k in found:
            credit_left = found[k]
            break
    return {"credit_left": credit_left, "fields": found}


def is_credit_exhausted_payload(payload):
    """Sorftime 响应中出现 积分不足 / credit_left<=0 / VendorError 即视为耗尽。"""
    if isinstance(payload, dict):
        for k in CREDIT_KEYS:
            v = payload.get(k)
            if isinstance(v, (int, float)) and not isinstance(v, bool) and v <= 0:
                return True
        for key in ("error", "message", "msg", "isError", "error_message"):
            if payload.get(key) and is_quota_message(str(payload.get(key)), broad=True):
                return True
    snap = extract_credit_snapshot(payload)
    if snap.get("credit_left") is not None and snap["credit_left"] <= 0:
        return True
    try:
        txt = json.dumps(payload, ensure_ascii=False) if not isinstance(payload, str) else payload
    except Exception:
        txt = str(payload)
    return is_quota_message(txt, broad=True)


class CreditSentinel:
    """Sorftime 积分哨兵：低于保留水位（默认 5000）停止广撒网，积分锁留给 product_content/product_reviews 深挖收口。"""

    def __init__(self, reserve_credits=DEFAULT_SORFTIME_RESERVE_CREDITS, credit_left=None, name="sorftime"):
        self.name = name
        self.reserve_credits = max(0, int(reserve_credits))
        self.credit_left = float(credit_left) if isinstance(credit_left, (int, float)) else None
        self.broad_stopped = bool(self.credit_left is not None and self.credit_left <= self.reserve_credits)
        self.exhausted = bool(self.credit_left is not None and self.credit_left <= 0)
        self.observations = []
        self.blocked_broad = 0
        self.blocked_deep = 0

    def update_from_payload(self, payload):
        snap = extract_credit_snapshot(payload)
        if snap.get("credit_left") is not None:
            self.credit_left = float(snap["credit_left"])
            if self.credit_left <= 0:
                self.exhausted = True
                self.broad_stopped = True
            elif self.credit_left <= self.reserve_credits:
                self.broad_stopped = True
        if is_credit_exhausted_payload(payload):
            self.mark_exhausted("payload_credit_exhausted")
        self.observations.append({"credit_left": self.credit_left, "fields": snap.get("fields") or {}})
        if len(self.observations) > 50:
            self.observations = self.observations[-50:]
        return snap

    def mark_exhausted(self, reason="quota_or_vendor_error"):
        self.credit_left = 0.0 if self.credit_left is None else min(self.credit_left, 0.0)
        self.exhausted = True
        self.broad_stopped = True
        self.observations.append({"credit_left": 0.0, "event": reason})
        return self

    def allow_call(self, tool="", is_deep=None):
        if self.credit_left is None:
            return True
        deep = (str(tool) in DEEP_DIVE_TOOLS) if is_deep is None else bool(is_deep)
        floor = 0 if deep else self.reserve_credits
        if self.credit_left <= floor:
            if deep:
                self.blocked_deep += 1
                if self.credit_left <= 0:
                    self.exhausted = True
            else:
                self.blocked_broad += 1
                self.broad_stopped = True
            return False
        return True

    def snapshot(self):
        return {
            "name": self.name,
            "reserve_credits": self.reserve_credits,
            "credit_left": self.credit_left,
            "broad_scan_allowed": bool(self.credit_left is None or self.credit_left > self.reserve_credits),
            "broad_scan_stopped": bool(self.broad_stopped),
            "exhausted": bool(self.exhausted),
            "blocked_broad_calls": self.blocked_broad,
            "blocked_deep_calls": self.blocked_deep,
            "observations": self.observations[-10:],
            "rule": "剩余积分 ≤ sorftime_reserve_credits(%d) 停止广撒网；积分 ≤0 连深挖也停机；积分不足 0 重试熔断" % self.reserve_credits,
        }


class QuotaLease:
    """并发任务级额度租约：按任务分配调用配额上限，防多站点并发抢光共享积分。"""

    def __init__(self, limit=None, name="default", used=0, owner=None):
        self.name = name
        self.owner = owner
        self.limit = None if limit is None else max(0, int(limit))
        self.used = max(0, int(used or 0))
        self.exhausted = False

    @property
    def remaining(self):
        if self.limit is None:
            return None
        return max(0, self.limit - self.used)

    def allow(self, n=1):
        if self.limit is None:
            return True
        if self.used + max(0, int(n)) <= self.limit:
            return True
        self.exhausted = True
        return False

    def consume(self, n=1):
        self.used += max(0, int(n))
        if self.limit is not None and self.used >= self.limit:
            self.exhausted = True
        return self.used

    def snapshot(self):
        return {
            "name": self.name, "owner": self.owner,
            "limit": self.limit, "used": self.used, "remaining": self.remaining,
            "exhausted": bool(self.exhausted),
        }


def sorftime_reserve_credits(config=None):
    try:
        return max(0, int((config or {}).get("sorftime_reserve_credits", DEFAULT_SORFTIME_RESERVE_CREDITS)))
    except Exception:
        return DEFAULT_SORFTIME_RESERVE_CREDITS


def normalize_months(raw) -> list[str]:
    if isinstance(raw, (list, tuple)):
        parts = [str(x).strip() for x in raw if str(x).strip()]
    else:
        parts = [x.strip() for x in str(raw or "").split(",") if x.strip()]
    out = []
    for p in parts:
        p = p.replace("/", "-")
        if not re.fullmatch(r"\d{4}-\d{2}", p):
            raise ValueError("月份格式必须是 yyyy-MM，收到: %r" % p)
        mm = int(p[5:7])
        if not (1 <= mm <= 12):
            raise ValueError("非法月份: %r" % p)
        if p not in out:
            out.append(p)
    if not out:
        raise ValueError("至少需要提供 1 个 yyyy-MM 月份")
    return out


def parse_asins(raw) -> list[str]:
    if isinstance(raw, (list, tuple)):
        parts = [str(x).strip() for x in raw if str(x).strip()]
    else:
        parts = [x.strip() for x in str(raw or "").split(",") if x.strip()]
    out = []
    for p in parts:
        if p and p not in out:
            out.append(p)
    return out


def _load_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return None


def build_targets(manifest_path=None) -> list[dict]:
    """从阶段 1 干净池 manifest 自动提取去重叶子类目 + 完整 nodeIdPath。"""
    manifest = _load_json(manifest_path or DEFAULT_MANIFEST)
    targets = {}
    if isinstance(manifest, dict):
        for it in manifest.get("items") or []:
            if not isinstance(it, dict):
                continue
            node_id = str(it.get("leaf_node_id") or "").strip()
            if not node_id:
                continue
            asin = it.get("asin") or ""
            node_path = ""
            for key in ("asin_detail", "detail"):
                p = (it.get("paths") or {}).get(key)
                if p and Path(p).is_file():
                    d = _load_json(p) or {}
                    d = d.get("data") if isinstance(d.get("data"), dict) else d
                    if isinstance(d, dict) and d.get("nodeIdPath"):
                        node_path = str(d["nodeIdPath"])
                        break
            if node_id in targets:
                if node_path and not targets[node_id].get("node_id_path"):
                    targets[node_id]["node_id_path"] = node_path
                continue
            targets[node_id] = {
                "node_id": node_id,
                "node_id_path": node_path or node_id,
                "name": it.get("category_path") or it.get("category_root") or node_id,
                "category_root": it.get("category_root") or "",
                "source_asin": asin,
            }
    if not targets:
        targets[DEFAULT_TARGET_FALLBACK["node_id"]] = dict(DEFAULT_TARGET_FALLBACK)
    return list(targets.values())


def load_targets(targets_path=None) -> list[dict]:
    if not targets_path:
        return build_targets()
    data = _load_json(targets_path)
    if isinstance(data, dict):
        data = data.get("targets")
    if not isinstance(data, list) or not data:
        raise ValueError("targets 文件需为数组或 {items/targets: [...]}: %s" % targets_path)
    out = []
    for t in data:
        if not isinstance(t, dict) or not t.get("node_id"):
            continue
        out.append({
            "node_id": str(t.get("node_id")),
            "node_id_path": str(t.get("node_id_path") or t.get("nodeIdPath") or t.get("node_id")),
            "name": t.get("name") or t.get("category_path") or str(t.get("node_id")),
            "category_root": t.get("category_root") or "",
        })
    if not out:
        raise ValueError("targets 为空")
    return out


def ss_competitor_args(month: str, target: dict, page: int = 1, size: int = 100, site: str = "US") -> dict:
    """SellerSprite competitor_lookup 入参（包在 request 内，nodeIdPath 必须完整）。"""
    node_path = target.get("node_id_path") or target["node_id"]
    if ":" not in str(node_path) and not re.fullmatch(r"\d+", str(node_path)):
        raise ValueError("SellerSprite 需要完整 nodeIdPath（含冒号）或数值根节点 id，当前为 %r" % node_path)
    return {
        "request": {
            "marketplace": site,
            "month": month.replace("-", ""),
            "nodeIdPath": str(node_path),
            "page": page,
            "size": size,
            "variation": "Y",
            "order": {"field": "total_units", "desc": True},
        }
    }


def sf_history_args(month: str, target: dict, page: int = 1, site: str = "US") -> dict:
    """Sorftime product_search_from_history 入参（平铺，search_time=yyyy-MM）。"""
    return {
        "search_time": month,
        "node_id": str(target["node_id"]),
        "page": page,
        "amz_site": site,
    }


def build_plan(months, targets, source="auto", max_pages=3, enrich_asins=None, site="US") -> dict:
    """生成调用计划（dry-run 与实跑共享），含每类 job 的 primary/fallback 源与契约参数。"""
    if source not in ("auto", "sellersprite", "sorftime"):
        raise ValueError("source 必须是 auto|sellersprite|sorftime")
    months = normalize_months(months)
    enrich_asins = parse_asins(enrich_asins)
    jobs = []

    if enrich_asins:
        for asin in enrich_asins:
            add_ss_detail = {
                "kind": "enrich", "asin": asin, "month": None, "target": None,
                "primary_source": "sellersprite", "fallback_source": None,
                "primary": {"tool": "asin_detail", "args": {"marketplace": site, "asin": asin}},
                "fallback": None, "pages": 1,
            }
            add_trend = {
                "kind": "enrich", "asin": asin, "month": None, "target": None,
                "primary_source": "sorftime" if source in ("auto", "sorftime") else "sellersprite",
                "fallback_source": "sellersprite" if source != "sellersprite" else None,
                "primary": ({"tool": "product_trend", "args": {
                    "asin": asin, "type": "SalesVolume", "period": "Monthly",
                    "query_start": "2024-12-01", "query_end": datetime.now().strftime("%Y-%m-%d"),
                    "amz_site": site}} if source in ("auto", "sorftime")
                    else {"tool": "asin_sales_trend", "args": {"marketplace": site, "asin": asin}}),
                "fallback": ({"tool": "asin_sales_trend", "args": {"marketplace": site, "asin": asin}}
                             if source != "sellersprite" else None),
                "pages": 1,
            }
            add_reviews = {
                "kind": "enrich", "asin": asin, "month": None, "target": None,
                "primary_source": "sorftime" if source in ("auto", "sorftime") else "sellersprite",
                "fallback_source": "sellersprite" if source != "sellersprite" else None,
                "primary": ({"tool": "product_reviews", "args": {
                    "asin": asin, "page": 1, "star": "1,2,3", "amz_site": site}}
                    if source in ("auto", "sorftime")
                    else {"tool": "review", "args": {
                        "marketplace": site, "asin": asin, "starList": [1, 2, 3], "page": 1, "size": 20}}),
                "fallback": ({"tool": "review", "args": {
                    "marketplace": site, "asin": asin, "starList": [1, 2, 3], "page": 1, "size": 20}}
                    if source != "sellersprite" else None),
                "pages": 1,
            }
            jobs.extend([add_ss_detail, add_trend, add_reviews])
            if source in ("auto", "sorftime"):
                jobs.append({
                    "kind": "enrich", "asin": asin, "month": None, "target": None,
                    "primary_source": "sorftime", "fallback_source": None,
                    "primary": {"tool": "product_content", "args": {"asin": asin, "amz_site": site}},
                    "fallback": None, "pages": 1,
                })
        return {
            "mode": "enrich",
            "source_requested": source,
            "months": [months[0]] if months else [],
            "enrich_asins": enrich_asins,
            "site": site,
            "max_pages": 1,
            "jobs": jobs,
            "fallback_policy": "sorftime→sellersprite on quota exhausted",
        }

    for month in months:
        for target in targets:
            try:
                ss_tpl = ss_competitor_args(month, target, page=1, size=100, site=site)
                ss_error = None
            except ValueError as exc:
                ss_tpl = None
                ss_error = str(exc)
            if source == "sellersprite":
                primary_source, fallback_source = "sellersprite", None
                primary = {"tool": "competitor_lookup", "args": ss_tpl} if ss_tpl else None
                fallback = None
            elif source == "sorftime":
                primary_source, fallback_source = "sorftime", "sellersprite"
                primary = {"tool": "product_search_from_history", "args": sf_history_args(month, target, 1, site)}
                fallback = {"tool": "competitor_lookup", "args": ss_tpl} if ss_tpl else None
            else:  # auto
                primary_source, fallback_source = "sorftime", "sellersprite"
                primary = {"tool": "product_search_from_history", "args": sf_history_args(month, target, 1, site)}
                fallback = {"tool": "competitor_lookup", "args": ss_tpl} if ss_tpl else None
            jobs.append({
                "kind": "history", "month": month, "target": target,
                "primary_source": primary_source,
                "primary": primary,
                "fallback_source": fallback_source,
                "fallback": fallback,
                "pages": max(1, int(max_pages)),
                "target_error": ss_error,
            })
    return {
        "mode": "history",
        "source_requested": source,
        "months": months,
        "targets": targets,
        "site": site,
        "max_pages": max_pages,
        "jobs": jobs,
        "fallback_policy": "sorftime→sellersprite on quota exhausted",
    }


def make_default_call_fn():
    """真实 MCP 调用：凭据来自格物总设置（DPAPI vault），任何凭据只在内存中。"""
    if str(ENGINE_DIR) not in sys.path:
        sys.path.insert(0, str(ENGINE_DIR))
    from haulkit.mcp_client import McpClient
    from haulkit.parsers import extract_sorftime, extract_sellersprite
    from gewu_auth import resolve_auth

    clients = {}

    def get_client(source):
        if source not in clients:
            auth = resolve_auth(source)
            # 积分不足零重试：Sorftime 传输层不重试，命中配额/VendorError 立即会话级熔断
            client = McpClient(source=source, url=auth["url"], headers=auth["headers"],
                               timeout=60, max_retries=(0 if source == "sorftime" else 2), backoff_base=1.5)
            client.handshake()
            clients[source] = client
        return clients[source]

    def call(source, tool, args):
        client = get_client(source)
        try:
            raw = client.call_tool(tool, args)
        except Exception as exc:
            if source == "sorftime" and is_quota_or_vendor_error(exc):
                raise QuotaExhaustedError("VendorError/Quota: " + _exc_text(exc)[:280]) from exc
            raise
        raw_text = json.dumps(raw, ensure_ascii=False)
        if is_quota_message(raw_text, broad=False):
            raise QuotaExhaustedError(raw_text[:300])
        payload = extract_sorftime(raw, tool) if source == "sorftime" else extract_sellersprite(raw, tool)
        payload_text = json.dumps(payload, ensure_ascii=False)
        if is_quota_message(payload_text, broad=False):
            raise QuotaExhaustedError(payload_text[:300])
        if source == "sorftime" and is_credit_exhausted_payload(payload):
            raise QuotaExhaustedError("Sorftime credit_left<=0 / quota exhausted: " + payload_text[:240])
        return payload

    return call


def _extract_items(payload):
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        if isinstance(payload.get("items"), list):
            return payload["items"]
        d = payload.get("data")
        if isinstance(d, dict):
            if isinstance(d.get("items"), list):
                return d["items"]
            if isinstance(d.get("data"), list):
                return d["data"]
        if isinstance(d, list):
            return d
    return []


def _extract_has_next(payload):
    if isinstance(payload, dict):
        if isinstance(payload.get("hasNextPage"), bool):
            return payload["hasNextPage"]
        d = payload.get("data")
        if isinstance(d, dict) and isinstance(d.get("hasNextPage"), bool):
            return d["hasNextPage"]
        pages = payload.get("pages") or (d.get("pages") if isinstance(d, dict) else None)
        page = payload.get("page") or (d.get("page") if isinstance(d, dict) else None)
        if isinstance(pages, int) and isinstance(page, int):
            return page < pages
    return None


def _slug_target(target):
    return str((target or {}).get("node_id") or "node").replace(":", "_")


def _expect_more(payload, source, page, page_size):
    has_next = _extract_has_next(payload)
    if has_next is not None:
        return bool(has_next)
    return len(_extract_items(payload)) >= page_size


def _receipt_name(kind, src, month, target, page, asin, tool):
    if kind == "history":
        return "%s_%s_%s_p%d.json" % ("sf" if src == "sorftime" else "ss",
                                     str(month).replace("-", ""), _slug_target(target), page)
    return "%s_%s_%s.json" % ("sf" if src == "sorftime" else "ss", asin, tool)


def execute_plan(plan, call_fn, out_dir, dry_run=False, force=False, max_pages=None,
                 credit_sentinel=None, quota_lease=None):
    """执行计划。call_fn(source, tool, args) -> payload（或抛 QuotaExhaustedError）。"""
    out_dir = Path(out_dir)
    summary = {
        "schema_version": "history-fetch-run-v1",
        "generated_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
        "mode": plan.get("mode"),
        "source_requested": plan.get("source_requested"),
        "months": plan.get("months") or [],
        "targets": [{"node_id": t.get("node_id"), "node_id_path": t.get("node_id_path"), "name": t.get("name")}
                    for t in (plan.get("targets") or [])],
        "enrich_asins": plan.get("enrich_asins") or [],
        "site": plan.get("site") or "US",
        "max_pages": max_pages or plan.get("max_pages") or 3,
        "fallback_policy": plan.get("fallback_policy"),
        "source_used": {},
        "calls_attempted": 0,
        "calls_ok": 0,
        "calls_failed": 0,
        "skipped_existing": 0,
        "fallback_events": 0,
        "degraded_from_sorftime": False,
        "sorftime_circuit_broken": False,
        "sorftime_calls_attempted": 0,
        "credit_sentinel_skipped": 0,
        "quota_lease_skipped": 0,
        "quota_lease_exhausted": False,
        "credit_sentinel": None,
        "quota_lease": None,
        "files": [],
        "errors": [],
    }
    if dry_run:
        planned = []
        for job in plan.get("jobs") or []:
            pages = min(int(summary["max_pages"]), int(job.get("pages") or 1)) if job.get("kind") == "history" else 1
            for page in range(1, pages + 1):
                for role in ("primary", "fallback"):
                    call = job.get(role)
                    src = job.get("primary_source") if role == "primary" else job.get("fallback_source")
                    if not call or not src:
                        continue
                    args = json.loads(json.dumps(call["args"]))
                    if job["kind"] == "history" and src == "sorftime":
                        args["page"] = page
                    elif job["kind"] == "history" and src == "sellersprite":
                        args["request"]["page"] = page
                    planned.append({
                        "month": job.get("month"), "asin": job.get("asin"),
                        "node_id": (job.get("target") or {}).get("node_id"),
                        "source": src, "role": role, "page": page,
                        "tool": call["tool"], "args": args,
                    })
        summary.update({
            "dry_run": True,
            "planned_calls": planned,
            "planned_call_count": len(planned),
            "planned_sorftime_calls": sum(1 for x in planned if x["source"] == "sorftime"),
            "planned_sellersprite_calls": sum(1 for x in planned if x["source"] == "sellersprite"),
        })
        return summary

    out_dir.mkdir(parents=True, exist_ok=True)
    clients_used = set()
    sorftime_dead = False
    sentinel = credit_sentinel
    lease = quota_lease
    max_pages_cap = int(max_pages or plan.get("max_pages") or 3)

    for job in plan.get("jobs") or []:
        kind = job.get("kind")
        month = job.get("month")
        target = job.get("target")
        asin = job.get("asin")
        pages = 1 if kind == "enrich" else min(max_pages_cap, int(job.get("pages") or 1))
        page = 1
        while page <= pages:
            completed = False
            sources_to_try = []
            if job.get("primary_source") == "sorftime" and not sorftime_dead:
                if job.get("primary"):
                    sources_to_try.append(("primary", "sorftime", job["primary"]))
                if job.get("fallback_source") == "sellersprite" and job.get("fallback"):
                    sources_to_try.append(("fallback", "sellersprite", job["fallback"]))
            elif job.get("fallback_source") == "sellersprite" and job.get("fallback"):
                sources_to_try.append(("fallback", "sellersprite", job["fallback"]))
            elif job.get("primary_source") == "sellersprite" and job.get("primary"):
                sources_to_try.append(("primary", "sellersprite", job["primary"]))
            elif job.get("primary_source") == "sorftime" and job.get("primary") and not sorftime_dead:
                sources_to_try.append(("primary", "sorftime", job["primary"]))

            # 积分哨兵：低于保留水位停止广撒网；深挖接口保留配额
            if sentinel is not None and sources_to_try:
                kept = []
                for role, src, call in sources_to_try:
                    if src == "sorftime":
                        is_deep = (kind == "enrich") or (call.get("tool") in DEEP_DIVE_TOOLS)
                        if not sentinel.allow_call(call.get("tool"), is_deep=is_deep):
                            summary["credit_sentinel_skipped"] += 1
                            continue
                    kept.append((role, src, call))
                sources_to_try = kept

            if not force and sources_to_try:
                existing = None
                for role, src, call in sources_to_try:
                    fname = _receipt_name(kind, src, month, target, page, asin, call["tool"])
                    fp = out_dir / fname
                    if fp.is_file():
                        existing = fp
                        break
                if existing is not None:
                    summary["skipped_existing"] += 1
                    summary["files"].append(str(existing))
                    if kind == "history":
                        page += 1
                    else:
                        page = pages + 1
                    continue

            for role, src, call in sources_to_try:
                args = json.loads(json.dumps(call["args"]))
                if kind == "history":
                    if src == "sorftime":
                        args["page"] = page
                    else:
                        args["request"]["page"] = page
                tool = call["tool"]
                fname = _receipt_name(kind, src, month, target, page, asin, tool)
                fpath = out_dir / fname
                if fpath.is_file() and not force:
                    summary["skipped_existing"] += 1
                    summary["files"].append(str(fpath))
                    completed = True
                    if kind == "history":
                        page += 1
                    else:
                        page = pages + 1
                    break
                if lease is not None:
                    if not lease.allow(1):
                        summary["quota_lease_skipped"] += 1
                        summary["quota_lease_exhausted"] = True
                        completed = True
                        page = pages + 1
                        break
                    lease.consume(1)
                try:
                    summary["calls_attempted"] += 1
                    if src == "sorftime":
                        summary["sorftime_calls_attempted"] += 1
                    try:
                        payload = call_fn(src, tool, args)
                    except Exception as exc:
                        # 关键修复：VendorError（如 Sorftime isError 积分不足）与配额错误统一折算为熔断信号（0 重试）
                        if src == "sorftime" and is_quota_or_vendor_error(exc):
                            raise QuotaExhaustedError("%s: %s" % (type(exc).__name__, _exc_text(exc)[:260])) from exc
                        raise
                    if isinstance(payload, dict) and payload.get("__error__"):
                        txt = str(payload.get("__error__"))
                        if is_quota_message(txt, broad=True):
                            raise QuotaExhaustedError(txt)
                        raise RuntimeError(txt)
                    if src == "sorftime":
                        if sentinel is not None:
                            sentinel.update_from_payload(payload)
                        if is_credit_exhausted_payload(payload):
                            raise QuotaExhaustedError("Sorftime credit_left<=0 / quota exhausted: " +
                                                      json.dumps(payload, ensure_ascii=False)[:240])
                    rec = {
                        "schema_version": "history-fetch-call-v1",
                        "captured_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
                        "kind": kind, "month": month, "target": target, "asin": asin,
                        "source": src, "role": role, "tool": tool, "args": args,
                        "payload": payload,
                    }
                    out_dir.mkdir(parents=True, exist_ok=True)
                    fpath.write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
                    summary["calls_ok"] += 1
                    summary["source_used"][src] = summary["source_used"].get(src, 0) + 1
                    summary["files"].append(str(fpath))
                    clients_used.add(src)
                    completed = True
                    if kind == "history":
                        page_size = 20 if src == "sorftime" else 100
                        if not _expect_more(payload, src, page, page_size):
                            page = pages + 1
                        else:
                            page += 1
                    else:
                        page += 1
                    break
                except QuotaExhaustedError as exc:
                    summary["calls_failed"] += 1
                    summary["degraded_from_sorftime"] = True
                    summary["sorftime_circuit_broken"] = True
                    summary["fallback_events"] += 1
                    sorftime_dead = True
                    if sentinel is not None:
                        sentinel.mark_exhausted("quota_or_vendor_error")
                    summary["errors"].append({
                        "type": "quota_exhausted", "source": src, "tool": tool,
                        "month": month, "node_id": (target or {}).get("node_id"),
                        "asin": asin, "message": str(exc)[:240],
                        "action": ("circuit_break_sorftime_and_degrade_to_sellersprite"
                                   if job.get("fallback") else "circuit_break_sorftime_no_fallback"),
                    })
                    if src == "sellersprite":
                        completed = True
                        page = pages + 1
                        break
                    if not job.get("fallback"):
                        completed = True
                        page = pages + 1
                        break
                    continue
                except Exception as exc:
                    summary["calls_failed"] += 1
                    summary["errors"].append({
                        "type": type(exc).__name__, "source": src, "tool": tool,
                        "month": month, "node_id": (target or {}).get("node_id"),
                        "asin": asin, "message": str(exc)[:300],
                    })
                    break
            if not completed:
                page += 1
            if kind == "enrich":
                break

    summary["source_used_list"] = sorted(summary["source_used"].keys())
    if sentinel is not None:
        summary["credit_sentinel"] = sentinel.snapshot()
    if lease is not None:
        summary["quota_lease"] = lease.snapshot()
    manifest_path = out_dir / "history_fetch_manifest.json"
    manifest_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    summary["manifest_path"] = str(manifest_path)
    return summary


def execute_screen_plan(plan, call_fn, out_dir, dry_run=False, force=False, budget_calls=None,
                        credit_sentinel=None, quota_lease=None):
    """执行 screen_query.build_screen_plan：SellerSprite product_research/market_research 主抓 + Sorftime 原生 range 同步。

    - Sorftime VendorError/配额耗尽/credit_left<=0 只熔断 Sorftime 通道一次（0 重试），不影响 SellerSprite 主抓；
    - CreditSentinel：剩余积分 ≤ sorftime_reserve_credits(默认 5000) 停止广撒网，把积分留给深挖收口；
    - QuotaLease：任务级并发配额租约，防止多站点并发抢光共享积分；
    - budget_calls 为本次硬上限（含失败尝试），触顶立即停机不再调用；
    - 回执幂等：已存在文件默认跳过（--force 覆盖）。
    """
    out_dir = Path(out_dir)
    cats_by_id = {c.get("id"): c for c in plan.get("categories") or []}
    summary = {
        "schema_version": "screen-fetch-run-v1",
        "generated_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
        "months": plan.get("months") or [],
        "views": plan.get("views") or [],
        "categories": plan.get("categories") or [],
        "budget_calls": budget_calls,
        "calls_ok": 0,
        "calls_failed": 0,
        "calls_attempted": 0,
        "skipped_existing": 0,
        "skipped_sorftime_circuit": 0,
        "credit_sentinel_skipped": 0,
        "quota_lease_skipped": 0,
        "quota_lease_exhausted": False,
        "credit_sentinel": None,
        "quota_lease": None,
        "budget_exhausted": False,
        "degraded_from_sorftime": False,
        "sorftime_circuit_broken": False,
        "sorftime_calls_attempted": 0,
        "fallback_events": 0,
        "source_used": {},
        "files": [],
        "errors": [],
    }
    jobs = plan.get("jobs") or []
    if dry_run:
        planned = []
        for job in jobs:
            planned.append({
                "source": job.get("source"), "tool": job.get("tool"), "month": job.get("month"),
                "category_id": job.get("category_id"), "view": job.get("view"),
                "page": job.get("page"), "role": job.get("role"),
                "args": job.get("args"), "valid": job.get("valid"), "errors": job.get("errors") or [],
            })
        summary.update({
            "dry_run": True,
            "planned_calls": planned,
            "planned_call_count": len(planned),
            "planned_sellersprite": sum(1 for x in planned if x["source"] == "sellersprite"),
            "planned_sorftime": sum(1 for x in planned if x["source"] == "sorftime"),
            "planned_product_research": sum(1 for x in planned if x["tool"] == "product_research"),
            "planned_market_research": sum(1 for x in planned if x["tool"] == "market_research"),
            "invalid_jobs": sum(1 for x in planned if not x["valid"]),
        })
        return summary

    out_dir.mkdir(parents=True, exist_ok=True)
    sorftime_dead = False
    budget = None if budget_calls is None else max(0, int(budget_calls))
    sentinel = credit_sentinel
    lease = quota_lease

    for job in jobs:
        if not job.get("valid") or not job.get("args"):
            summary["errors"].append({"type": "invalid_args", "tool": job.get("tool"),
                                      "category_id": job.get("category_id"), "errors": job.get("errors")})
            continue
        src, tool = job.get("source"), job.get("tool")
        if src == "sorftime" and sorftime_dead:
            summary["skipped_sorftime_circuit"] += 1
            continue
        if budget is not None and summary["calls_attempted"] >= budget:
            summary["budget_exhausted"] = True
            break
        month = job.get("month")
        month_c = str(month or "").replace("-", "")
        cat_id = str(job.get("category_id") or "cat")
        view = job.get("view") or "market"
        page = int(job.get("page") or 1)
        fname = "screen_%s_%s_%s_%s_%s_p%d.json" % (
            "ss" if src == "sellersprite" else "sf", tool, month_c, cat_id, view, page)
        fpath = out_dir / fname
        if fpath.is_file() and not force:
            summary["skipped_existing"] += 1
            summary["files"].append(str(fpath))
            continue
        # 积分哨兵：低于保留水位停止 Sarftime 广撒网（SellerSprite 主抓继续）
        if src == "sorftime" and sentinel is not None and not sentinel.allow_call(tool, is_deep=False):
            summary["credit_sentinel_skipped"] += 1
            continue
        if lease is not None:
            if not lease.allow(1):
                summary["quota_lease_skipped"] += 1
                summary["quota_lease_exhausted"] = True
                break
            lease.consume(1)
        summary["calls_attempted"] += 1
        if src == "sorftime":
            summary["sorftime_calls_attempted"] += 1
        try:
            try:
                payload = call_fn(src, tool, job["args"])
            except Exception as exc:
                if src == "sorftime" and is_quota_or_vendor_error(exc):
                    raise QuotaExhaustedError("%s: %s" % (type(exc).__name__, _exc_text(exc)[:260])) from exc
                raise
            if isinstance(payload, dict) and payload.get("__error__"):
                txt = str(payload.get("__error__"))
                if is_quota_message(txt, broad=True):
                    raise QuotaExhaustedError(txt)
                raise RuntimeError(txt)
            if src == "sorftime":
                if sentinel is not None:
                    sentinel.update_from_payload(payload)
                if is_credit_exhausted_payload(payload):
                    raise QuotaExhaustedError("Sorftime credit_left<=0 / quota exhausted: " +
                                              json.dumps(payload, ensure_ascii=False)[:240])
            target = cats_by_id.get(job.get("category_id")) or {}
            rec = {
                "schema_version": "screen-fetch-call-v1",
                "captured_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
                "source": src, "tool": tool, "month": month,
                "category_id": job.get("category_id"), "view": job.get("view"),
                "page": page, "role": job.get("role"), "target": target,
                "args": job["args"], "payload": payload,
            }
            fpath.write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
            summary["calls_ok"] += 1
            summary["source_used"][src] = summary["source_used"].get(src, 0) + 1
            summary["files"].append(str(fpath))
        except QuotaExhaustedError as exc:
            summary["calls_failed"] += 1
            summary["degraded_from_sorftime"] = True
            summary["sorftime_circuit_broken"] = True
            summary["fallback_events"] += 1
            sorftime_dead = True
            if sentinel is not None:
                sentinel.mark_exhausted("quota_or_vendor_error")
            summary["errors"].append({
                "type": "quota_exhausted", "source": src, "tool": tool,
                "month": month, "category_id": job.get("category_id"),
                "message": str(exc)[:240],
                "action": "circuit_break_sorftime_keep_sellersprite_primary",
            })
        except Exception as exc:
            summary["calls_failed"] += 1
            summary["errors"].append({
                "type": type(exc).__name__, "source": src, "tool": tool,
                "month": month, "category_id": job.get("category_id"),
                "message": str(exc)[:300],
            })

    summary["source_used_list"] = sorted(summary["source_used"].keys())
    if sentinel is not None:
        summary["credit_sentinel"] = sentinel.snapshot()
    if lease is not None:
        summary["quota_lease"] = lease.snapshot()
    manifest_path = out_dir / "screen_fetch_manifest.json"
    manifest_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    summary["manifest_path"] = str(manifest_path)
    return summary


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description="历史月榜与增量补采（Sorftime → SellerSprite 自动降级）")
    ap.add_argument("--source", choices=["auto", "sellersprite", "sorftime"], default="auto")
    ap.add_argument("--months", default=None, help="yyyy-MM 逗号分隔；默认按系统当前日期动态计算 T0+T-1 滚动窗")
    ap.add_argument("--dry-run", action="store_true", help="只打印调用计划，不联网")
    ap.add_argument("--max-pages", type=int, default=3, help="每个 (月份, 类目) 最多翻页数")
    ap.add_argument("--out", default=str(DEFAULT_OUT), help="回执与 manifest 输出目录")
    ap.add_argument("--targets", default=None, help="自定义 targets JSON（默认从阶段1 manifest 自动提取）")
    ap.add_argument("--enrich-asins", default="", help="增量补采 ASIN 列表（逗号分隔），提供后进入 enrich 模式")
    ap.add_argument("--force", action="store_true", help="覆盖已存在回执")
    ap.add_argument("--site", default="US")
    ap.add_argument("--plan-out", default=None, help="把 dry-run 计划/执行摘要另存为 JSON")
    return ap.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    months = normalize_months(args.months) if args.months else default_rolling_months()
    enrich_asins = parse_asins(args.enrich_asins)
    targets = [] if enrich_asins else load_targets(args.targets)
    plan = build_plan(months, targets, source=args.source, max_pages=args.max_pages,
                      enrich_asins=enrich_asins, site=args.site)
    if args.dry_run:
        summary = execute_plan(plan, call_fn=None, out_dir=args.out, dry_run=True,
                               force=args.force, max_pages=args.max_pages)
        summary["dry_run"] = True
        text = json.dumps(summary, ensure_ascii=False, indent=2)
        if args.plan_out:
            Path(args.plan_out).parent.mkdir(parents=True, exist_ok=True)
            Path(args.plan_out).write_text(text, encoding="utf-8")
        print(text)
        return 0

    call_fn = make_default_call_fn()
    summary = execute_plan(plan, call_fn=call_fn, out_dir=args.out, dry_run=False,
                           force=args.force, max_pages=args.max_pages)
    text = json.dumps(summary, ensure_ascii=False, indent=2)
    if args.plan_out:
        Path(args.plan_out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.plan_out).write_text(text, encoding="utf-8")
    print(text)
    return 0 if summary.get("calls_failed", 0) == 0 or summary.get("fallback_events", 0) > 0 else 1


if __name__ == "__main__":
    sys.exit(main())
