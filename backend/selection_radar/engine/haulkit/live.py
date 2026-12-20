"""Live MCP collection entry (run by ops; auth via env or existing MCP config only)."""

import json
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from .config import get_live_settings
from .errors import (
    AuthError,
    CaptchaRequiredError,
    HaulError,
    McpProtocolError,
    NoticeOnlyError,
    RateLimitError,
    TransientError,
    VendorError,
)
from .mcp_client import McpClient
from .parsers import extract_sellersprite
from .rawstore import CallStore

REQUIRED_TOOLS = {
    "sorftime": ["category_tree", "category_products", "category_trend"],
    "sellersprite": ["product_node", "market_research", "market_research_statistics"],
}

URL_KEYS = ("url", "serverUrl", "httpUrl", "endpoint")
HEADER_KEYS = ("headers", "httpHeaders", "requestHeaders")


def _slug(text):
    out = re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-")
    return out or "item"


def _expand(value):
    if isinstance(value, str):
        return os.path.expandvars(value)
    if isinstance(value, dict):
        return {k: _expand(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_expand(v) for v in value]
    return value


def _read_mcp_config(path, names):
    if not path or not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            top = json.load(fh)
    except Exception as exc:
        raise AuthError("既有 MCP 配置文件无法解析: %s" % exc.__class__.__name__)
    if not isinstance(top, dict):
        raise AuthError("既有 MCP 配置文件顶层不是对象")
    servers = top.get("mcpServers")
    if not isinstance(servers, dict):
        servers = top.get("servers")
    if not isinstance(servers, dict):
        servers = top
    for name in names:
        entry = servers.get(name)
        if isinstance(entry, dict):
            url = None
            for key in URL_KEYS:
                if isinstance(entry.get(key), str) and entry.get(key).strip():
                    url = entry[key].strip()
                    break
            headers = {}
            for key in HEADER_KEYS:
                if isinstance(entry.get(key), dict):
                    headers.update({str(k): str(v) for k, v in entry[key].items()})
                    break
            if not url:
                if entry.get("command"):
                    raise AuthError("MCP 配置 %s 使用本地命令行模式，原型仅支持 HTTP MCP 地址" % name)
                continue
            return {"url": _expand(url), "headers": _expand(headers), "entry_name": name}
    return None


def resolve_auth(live_cfg, source, mcp_config_path=None):
    """Resolve endpoint + headers from env first, then existing MCP config file.

    Never logs credentials; callers must not echo the returned values.
    """
    section = live_cfg.get(source) or {}
    url = None
    url_env = section.get("url_env") or ("HAUL_%s_URL" % source.upper())
    if os.environ.get(url_env):
        url = os.environ[url_env].strip()
    headers = {}
    headers_env = section.get("headers_env") or ("HAUL_%s_HEADERS" % source.upper())
    if os.environ.get(headers_env):
        raw_headers = os.environ[headers_env]
        try:
            parsed = json.loads(raw_headers)
        except Exception:
            raise AuthError("环境变量 %s 不是合法 JSON 对象（内容不回显）" % headers_env)
        if not isinstance(parsed, dict):
            raise AuthError("环境变量 %s 必须是 JSON 对象（内容不回显）" % headers_env)
        headers.update({str(k): str(v) for k, v in parsed.items()})
    token_env = section.get("token_env") or ("HAUL_%s_TOKEN" % source.upper())
    if os.environ.get(token_env):
        headers["Authorization"] = "Bearer " + os.environ[token_env].strip()
    if url:
        return {"url": url, "headers": headers, "auth_source": "env"}
    config_names = section.get("config_names") or (
        ["sellersprite-mcp", "sellersprite"] if source == "sellersprite" else [source]
    )
    entry = _read_mcp_config(mcp_config_path, config_names)
    if entry:
        return {"url": entry["url"], "headers": entry["headers"], "auth_source": "mcp_config:%s" % entry["entry_name"]}
    raise AuthError(
        "未提供 %s MCP 地址：请设置环境变量 %s / %s 或通过 --mcp-config 传入既有配置；不回显任何凭据"
        % (source, url_env, headers_env)
    )


def make_fault(route, category, source, tool, code, message, severity="warning", details=None):
    return {
        "route": route,
        "category": category,
        "source": source,
        "tool": tool,
        "code": code,
        "message": message,
        "severity": severity,
        "details": details or {},
    }


def _make_client(cfg_live, source, auth, transport=None, sleep_fn=None):
    return McpClient(
        source=source,
        url=auth["url"],
        headers=auth["headers"],
        timeout=float(cfg_live.get("timeout_sec", 30)),
        max_retries=int(cfg_live.get("max_retries", 2)),
        backoff_base=float(cfg_live.get("backoff_base_sec", 0.5)),
        protocol_version=cfg_live.get("protocol_version", "2024-11-05"),
        transport=transport,
        sleep_fn=sleep_fn,
        auth_source=auth["auth_source"],
    )


def actual_tool_name(live, source, logical):
    mapping = ((live.get(source) or {}).get("tool_map")) or {}
    name = mapping.get(logical)
    return name if isinstance(name, str) and name.strip() else logical


class RateLimiter:
    """Thread-safe minimum-interval limiter shared across all live network calls."""

    def __init__(self, min_interval=0.0, sleep_fn=None):
        self.min_interval = float(min_interval or 0.0)
        self.sleep_fn = sleep_fn or time.sleep
        self._lock = threading.Lock()
        self._next_allowed = 0.0

    def wait(self):
        if self.min_interval <= 0:
            return
        with self._lock:
            now = time.monotonic()
            delay = max(0.0, self._next_allowed - now)
            if delay > 0:
                self.sleep_fn(delay)
            self._next_allowed = time.monotonic() + self.min_interval


def _slice_cap(items, cap):
    if isinstance(cap, str) and cap.strip().lower() == "all":
        return list(items)
    try:
        n = int(cap)
    except (TypeError, ValueError):
        n = 0
    if n <= 0:
        return []
    return list(items[:n])


def fetch_live_bundle(cfg, out_dir, mcp_config_path=None, transport=None, sleep_fn=None, clients=None):
    live = get_live_settings(cfg)
    store = CallStore(out_dir)
    faults = []
    live_meta = {"calls_made": 0, "cache_hits": 0, "rate_limit_retries": 0, "server_info": {}, "auth_sources": {}, "source_status": {}}
    marketplace = cfg["marketplace"]
    data_month = cfg["data_month"]
    meta_lock = threading.RLock()
    client_locks = {source: threading.Lock() for source in ("sorftime", "sellersprite")}
    rate_limiter = RateLimiter(live.get("min_interval_sec", 0.0), sleep_fn=sleep_fn)
    max_tool_calls = int(live.get("max_tool_calls", 0) or 0)

    # 1. Build clients and handshake.
    if clients is None:
        clients = {}
        for source in ("sorftime", "sellersprite"):
            auth = resolve_auth(live, source, mcp_config_path)
            live_meta["auth_sources"][source] = auth["auth_source"]
            clients[source] = _make_client(live, source, auth, transport=transport, sleep_fn=sleep_fn)
    active_clients = {}
    for source, client in clients.items():
        try:
            info = client.handshake()
            required_actual = [actual_tool_name(live, source, name) for name in REQUIRED_TOOLS.get(source, [])]
            client.ensure_tools(required_actual)
            live_meta["server_info"][source] = dict(info, actual_tools=required_actual)
            live_meta["auth_sources"].setdefault(source, getattr(client, "auth_source", "injected"))
            active_clients[source] = client
            live_meta["source_status"][source] = "ready"
        except AuthError:
            raise
        except CaptchaRequiredError as exc:
            faults.append(make_fault("*", None, source, "handshake", exc.code, exc.message, "error"))
            live_meta["source_status"][source] = "captcha_blocked"
        except HaulError as exc:
            faults.append(make_fault("*", None, source, "handshake", exc.code, exc.message, "error"))
            live_meta["source_status"][source] = "unavailable"
    if not active_clients:
        raise AuthError("所有 MCP 来源均不可用；未发起任何业务调用")

    blocked = {}
    budget_exhausted = [False]
    inputs = []

    def reserve_call(source, tool, category):
        with meta_lock:
            if budget_exhausted[0]:
                return False
            if max_tool_calls and live_meta["calls_made"] >= max_tool_calls:
                budget_exhausted[0] = True
                faults.append(
                    make_fault(
                        "*", category, source, tool, "CALL_BUDGET_EXHAUSTED",
                        "达到 max_tool_calls=%d 上限，停止新调用；已完成调用已落盘，可复用同 --out 断点续跑" % max_tool_calls,
                        "warning",
                    )
                )
                return False
            live_meta["calls_made"] += 1
            return True

    def do_call(source, tool, arguments, scope, category=None, node_id_path=None, sorftime_node_id=None,
                input_id=None, target="category_root", sellersprite_node_id_path=None):
        client = active_clients.get(source)
        if client is None or source in blocked:
            return None
        actual = actual_tool_name(live, source, tool)
        key = store.call_key(source, actual, arguments)
        cached = store.lookup(key)
        if cached:
            with meta_lock:
                live_meta["cache_hits"] += 1
            rec = _input_record(
                cfg, out_dir, source, tool, arguments, scope, category, node_id_path, sorftime_node_id,
                input_id, key, cached["raw_result"], cached["meta"], cached=True,
                actual_tool=actual, target=target, sellersprite_node_id_path=sellersprite_node_id_path,
            )
            with meta_lock:
                inputs.append(rec)
            return rec
        rate_max_retries = max(0, int(live.get("rate_limit_max_retries", 3)))
        rate_base = float(live.get("rate_limit_backoff_base_sec", 5.0))
        rate_cap = float(live.get("rate_limit_backoff_max_sec", 30.0))
        sleep_wait = sleep_fn or time.sleep
        attempts = 0
        rate_retries = 0
        notice_retries = 0
        while True:
            if not reserve_call(source, tool, category):
                return None
            attempts += 1
            try:
                rate_limiter.wait()
                with client_locks.get(source, threading.Lock()):
                    raw_result = client.call_tool(actual, arguments)
                if source == "sellersprite":
                    try:
                        extract_sellersprite(raw_result, tool)
                    except NoticeOnlyError:
                        if notice_retries >= 1:
                            raise
                        notice_retries += 1
                        continue
                break
            except CaptchaRequiredError as exc:
                store.record_error(key, source, actual, arguments, exc.code, exc.message)
                with meta_lock:
                    faults.append(make_fault("*", category, source, tool, exc.code, exc.message, "error"))
                    blocked[source] = exc.code
                return None
            except AuthError:
                raise
            except RateLimitError as exc:
                if rate_retries >= rate_max_retries:
                    store.record_error(key, source, actual, arguments, exc.code, exc.message)
                    with meta_lock:
                        faults.append(make_fault("*", category, source, tool, exc.code, exc.message, "warning", {
                            "rate_limit_retries": rate_retries, "attempts": attempts,
                        }))
                    return None
                rate_retries += 1
                delay = min(rate_cap, rate_base * (2 ** (rate_retries - 1)))
                with meta_lock:
                    live_meta["rate_limit_retries"] = live_meta.get("rate_limit_retries", 0) + 1
                sleep_wait(delay)
                continue
            except NoticeOnlyError as exc:
                store.record_error(key, source, actual, arguments, exc.code, exc.message)
                with meta_lock:
                    faults.append(make_fault("*", category, source, tool, exc.code, exc.message, "warning"))
                return None
            except (TransientError, McpProtocolError, VendorError, HaulError) as exc:
                store.record_error(key, source, actual, arguments, exc.code, exc.message)
                with meta_lock:
                    faults.append(make_fault("*", category, source, tool, exc.code, exc.message, "warning"))
                return None
        extra = {
            "data_period": data_month,
            "actual_tool": actual,
            "server_name": (live_meta["server_info"].get(source) or {}).get("server_name"),
            "server_version": (live_meta["server_info"].get(source) or {}).get("server_version"),
            "protocol": (live_meta["server_info"].get(source) or {}).get("protocol"),
        }
        meta = store.record_success(key, source, actual, arguments, raw_result, extra_meta=extra)
        rec = _input_record(
            cfg, out_dir, source, tool, arguments, scope, category, node_id_path, sorftime_node_id,
            input_id, key, raw_result, meta, cached=False,
            actual_tool=actual, target=target, sellersprite_node_id_path=sellersprite_node_id_path,
        )
        with meta_lock:
            inputs.append(rec)
        return rec

    # 2. Sorftime category tree (once) + per-category calls.
    if "sorftime" in active_clients and "sorftime" not in blocked:
        do_call(
            "sorftime", "category_tree", {"amz_site": marketplace}, "US",
            input_id="sorftime.category_tree.%s" % marketplace,
        )

    leaf_cfg = (cfg.get("routes", {}).get("B") or {}).get("leaf_trend") or {}
    leaf_trend_enabled = bool(leaf_cfg.get("enabled", True))
    leaf_trend_max_cfg = leaf_cfg.get("max_per_category", live.get("sorftime_leaf_trend_max_per_category", 5))

    def process_category(cat):
        label = cat["label"]
        sf_node = cat["sorftime_node_id"]
        cat_slug = _slug(label)
        if "sorftime" in active_clients and "sorftime" not in blocked:
            do_call(
                "sorftime", "category_products", {"node_id": sf_node, "amz_site": marketplace},
                sf_node, category=label, sorftime_node_id=sf_node,
                input_id="sorftime.category_products.%s" % sf_node,
            )
            do_call(
                "sorftime", "category_trend", {"node_id": sf_node, "trend_index": 0, "amz_site": marketplace},
                sf_node, category=label, sorftime_node_id=sf_node,
                input_id="sorftime.category_trend.%s" % sf_node,
            )
        if "sellersprite" not in active_clients or "sellersprite" in blocked:
            return
        do_call(
            "sellersprite", "product_node",
            {"request": {"marketplace": marketplace, "keyword": label}},
            cat_slug, category=label, sorftime_node_id=sf_node,
            input_id="sellersprite.product_node.%s" % cat_slug,
        )
        max_pages = max(1, int(live.get("market_research_max_pages", 1)))
        page_size = max(1, int(live.get("market_research_page_size", 5)))
        leaf_items = []
        for page in range(1, max_pages + 1):
            if "sellersprite" in blocked:
                break
            rec = do_call(
                "sellersprite", "market_research",
                {
                    "request": {
                        "marketplace": marketplace,
                        "departmentKeyword": label,
                        "page": page,
                        "size": page_size,
                        "month": data_month,
                    }
                },
                "%s.p%d" % (cat_slug, page),
                category=label, sorftime_node_id=sf_node,
                input_id="sellersprite.market_research.%s.p%d" % (cat_slug, page),
            )
            if rec is None:
                break
            try:
                parsed = extract_sellersprite(rec["raw"], "market_research")["data"]
            except HaulError as exc:
                with meta_lock:
                    faults.append(make_fault("B", label, "sellersprite", "market_research", exc.code, exc.message, "warning"))
                break
            items = parsed.get("items") if isinstance(parsed, dict) else None
            if not isinstance(items, list) or not items:
                break
            leaf_items.extend(items)
            if not parsed.get("hasNextPage"):
                break

        unique_items = []
        seen_paths = set()
        for item in leaf_items:
            if not isinstance(item, dict):
                continue
            path = item.get("nodeIdPath")
            if not isinstance(path, str) or not path or path in seen_paths:
                continue
            seen_paths.add(path)
            unique_items.append(item)
        unique_items.sort(
            key=lambda it: (
                it.get("ranking") if isinstance(it.get("ranking"), (int, float)) else 10 ** 9,
                str(it.get("nodeIdPath")),
            )
        )
        leaf_paths = [it["nodeIdPath"] for it in unique_items]

        stats_paths = _slice_cap(leaf_paths, live.get("max_leaf_reports_per_category", 5))
        for path in stats_paths:
            if "sellersprite" in blocked:
                break
            stats_args = {
                "request": {
                    "marketplace": marketplace,
                    "nodeIdPath": path,
                    "month": data_month,
                    "newProduct": 6,
                    "topN": 10,
                }
            }
            do_call(
                "sellersprite", "market_research_statistics", stats_args, path,
                category=label, node_id_path=path,
                input_id="sellersprite.market_research_statistics.%s" % path,
            )
            if live.get("include_demand_trend"):
                do_call(
                    "sellersprite", "market_product_demand_trend", stats_args, path,
                    category=label, node_id_path=path,
                    input_id="sellersprite.market_product_demand_trend.%s" % path,
                )

        if leaf_trend_enabled and "sorftime" in active_clients:
            trend_paths = _slice_cap(leaf_paths, leaf_trend_max_cfg)
            for path in trend_paths:
                if "sorftime" in blocked:
                    break
                leaf_id = str(path).split(":")[-1]
                if not leaf_id:
                    continue
                do_call(
                    "sorftime", "category_trend",
                    {"node_id": leaf_id, "trend_index": 0, "amz_site": marketplace},
                    leaf_id, category=label, node_id_path=path, sorftime_node_id=leaf_id,
                    input_id="sorftime.category_trend.leaf.%s" % leaf_id,
                    target="leaf_market", sellersprite_node_id_path=path,
                )

    cats = list(cfg["categories"])
    max_concurrency = max(1, int(live.get("max_concurrency", 1) or 1))
    if max_concurrency > 1 and len(cats) > 1:
        with ThreadPoolExecutor(max_workers=min(max_concurrency, len(cats))) as pool:
            list(pool.map(process_category, cats))
    else:
        for cat in cats:
            process_category(cat)

    inputs.sort(key=lambda r: r["input_id"])
    faults.sort(key=lambda f: (
        f.get("route") or "", f.get("category") or "", f.get("source") or "", f.get("tool") or "",
        f.get("code") or "", f.get("message") or "",
    ))
    return {
        "mode": "live",
        "raw_dir": out_dir,
        "inputs": inputs,
        "extra_inputs": [],
        "faults": faults,
        "live_meta": live_meta,
    }


def _input_record(cfg, out_dir, source, tool, arguments, scope, category, node_id_path, sorftime_node_id,
                  input_id, key, raw_result, meta, cached, actual_tool=None, target="category_root",
                  sellersprite_node_id_path=None):
    rel_file = meta.get("raw_file")
    file_path = os.path.join(out_dir, rel_file) if rel_file else None
    return {
        "input_id": input_id or "%s.%s.%s" % (source, tool, scope),
        "source": source,
        "tool": tool,
        "actual_tool": actual_tool or tool,
        "scope": scope,
        "category": category,
        "sorftime_node_id": sorftime_node_id or (scope if source == "sorftime" else None),
        "node_id_path": node_id_path,
        "sellersprite_node_id_path": sellersprite_node_id_path,
        "target": target or "category_root",
        "arguments": arguments,
        "file": file_path,
        "rel_file": rel_file,
        "sha256": meta.get("raw_sha256"),
        "size": meta.get("raw_size"),
        "captured_at": meta.get("captured_at") or "",
        "data_period": meta.get("data_period") or cfg.get("data_month"),
        "raw": raw_result,
        "encoding": None,
        "read_error": None,
        "origin": "live",
        "call_key": key,
        "cached": cached,
    }
