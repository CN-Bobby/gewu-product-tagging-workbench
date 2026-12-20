"""Configuration loading and validation for the haul prototype."""

import copy
import json
import os

from .errors import ConfigError
from .io_util import canonical_json, sha256_text

CONFIG_SCHEMA = "haul-config-v1"

DEFAULT_ROUTES = {
    "A": {"enabled": True, "top_n": 10},
    "B": {
        "enabled": True,
        "top_n": 5,
        "strict_trend_matches": [],
        "leaf_trend": {
            "enabled": True,
            "provider": "sorftime.category_trend",
            "max_per_category": 5,
            "require_tree_pedigree": True,
        },
    },
    "C": {"enabled": True, "top_n": 10, "max_children": 8},
}

DEFAULT_LIVE = {
    "protocol_version": "2024-11-05",
    "timeout_sec": 30,
    "max_retries": 2,
    "backoff_base_sec": 0.5,
    "market_research_max_pages": 1,
    "market_research_page_size": 5,
    "max_leaf_reports_per_category": 5,
    "sorftime_leaf_trend_max_per_category": 5,
    "include_demand_trend": False,
    "max_concurrency": 1,
    "min_interval_sec": 0.0,
    "max_tool_calls": 0,
    "rate_limit_max_retries": 3,
    "rate_limit_backoff_base_sec": 5.0,
    "rate_limit_backoff_max_sec": 30.0,
    "sorftime": {
        "config_names": ["sorftime"],
        "url_env": "HAUL_SORFTIME_URL",
        "headers_env": "HAUL_SORFTIME_HEADERS",
        "token_env": "HAUL_SORFTIME_TOKEN",
        "tool_map": {},
    },
    "sellersprite": {
        "config_names": ["sellersprite-mcp", "sellersprite"],
        "url_env": "HAUL_SELLERSPRITE_URL",
        "headers_env": "HAUL_SELLERSPRITE_HEADERS",
        "token_env": "HAUL_SELLERSPRITE_TOKEN",
        "tool_map": {},
    },
}


def load_config(path):
    if not path or not os.path.isfile(path):
        raise ConfigError("配置文件不存在: %s" % path)
    try:
        with open(path, "r", encoding="utf-8") as fh:
            raw = json.load(fh)
    except Exception as exc:
        raise ConfigError("配置文件无法解析: %s" % exc.__class__.__name__)
    if not isinstance(raw, dict):
        raise ConfigError("配置顶层必须是 JSON 对象")
    cfg = copy.deepcopy(raw)
    cfg.setdefault("schema_version", CONFIG_SCHEMA)
    if cfg["schema_version"] != CONFIG_SCHEMA:
        raise ConfigError("不支持的配置版本: %s" % cfg["schema_version"])
    cfg.setdefault("marketplace", "US")
    cfg.setdefault("partial_months", [])
    cfg.setdefault("new_listing_days", 365)

    for key in ("as_of_date", "data_month"):
        if not isinstance(cfg.get(key), str) or not cfg[key]:
            raise ConfigError("缺少配置字段: %s" % key)

    cats = cfg.get("categories")
    if not isinstance(cats, list) or not cats:
        raise ConfigError("categories 必须是非空数组")
    for i, cat in enumerate(cats):
        for fld in ("label", "sorftime_node_id"):
            if not isinstance(cat.get(fld), str) or not cat[fld].strip():
                raise ConfigError("categories[%d] 缺少 %s" % (i, fld))
        # SellerSprite root path may be resolved at live time from product_node when not pre-known.
        if cat.get("sellersprite_node_id_path") is None:
            cat["sellersprite_node_id_path"] = ""
        elif not isinstance(cat["sellersprite_node_id_path"], str):
            raise ConfigError("categories[%d].sellersprite_node_id_path 必须是字符串" % i)

    routes = cfg.setdefault("routes", {})
    for route_id, default in DEFAULT_ROUTES.items():
        route = routes.setdefault(route_id, {})
        for k, v in default.items():
            if isinstance(v, dict) and isinstance(route.get(k), dict):
                merged = copy.deepcopy(v)
                merged.update(route[k])
                route[k] = merged
            else:
                route.setdefault(k, copy.deepcopy(v))
    cfg["config_path"] = os.path.abspath(path)
    cfg["config_dir"] = os.path.dirname(os.path.abspath(path))
    cfg["config_hash"] = sha256_text(canonical_json({k: v for k, v in raw.items()}))
    return cfg


def get_live_settings(cfg):
    live = copy.deepcopy(DEFAULT_LIVE)
    user_live = cfg.get("live") or {}
    for key, value in user_live.items():
        if key in ("sorftime", "sellersprite") and isinstance(value, dict):
            live[key].update(value)
        else:
            live[key] = value
    return live