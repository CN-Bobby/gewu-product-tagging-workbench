"""Credential bridge for the selection radar MCP calls.

Uses Gewu Workbench's own vault (SellerSprite key / Sorftime endpoint+key from 总设置) first,
then falls back to environment variables for isolated engine runs. No credential is ever logged.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

_PROJECT_ROOT = Path(__file__).resolve().parents[3]
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))


class CredentialMissing(RuntimeError):
    code = "AUTH_NOT_CONFIGURED"


def _sellersprite_auth():
    try:
        from backend.keyword_research import credentials as kw_credentials
        secret = kw_credentials.read_secret()
        if secret:
            return {"url": kw_credentials.DEFAULT_MCP_URL, "headers": {"secret-key": secret},
                    "auth_source": "gewu_vault:sellersprite"}
    except Exception:
        pass
    url = os.environ.get("HAUL_SELLERSPRITE_URL", "").strip()
    headers = {}
    if os.environ.get("HAUL_SELLERSPRITE_HEADERS"):
        import json
        headers.update(json.loads(os.environ["HAUL_SELLERSPRITE_HEADERS"]))
    if os.environ.get("HAUL_SELLERSPRITE_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["HAUL_SELLERSPRITE_TOKEN"].strip()
    if url:
        return {"url": url, "headers": headers, "auth_source": "env"}
    raise CredentialMissing("尚未配置 SellerSprite MCP 密钥，请在 总设置 → SellerSprite 中填写")


def _sorftime_auth():
    try:
        from backend.xunlongjue import settings as sf_settings
        endpoint, key = sf_settings.connection()
        separator = '&' if '?' in endpoint else '?'
        return {"url": endpoint + separator + "key=" + key, "headers": {},
                "auth_source": "gewu_vault:sorftime"}
    except Exception as exc:
        if isinstance(exc, ValueError):
            pass
        else:
            pass
    url = os.environ.get("HAUL_SORFTIME_URL", "").strip()
    headers = {}
    if os.environ.get("HAUL_SORFTIME_HEADERS"):
        import json
        headers.update(json.loads(os.environ["HAUL_SORFTIME_HEADERS"]))
    if os.environ.get("HAUL_SORFTIME_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["HAUL_SORFTIME_TOKEN"].strip()
    if url:
        return {"url": url, "headers": headers, "auth_source": "env"}
    raise CredentialMissing("尚未配置 Sorftime 端点与 API Key，请在 总设置 → Sorftime 中填写")


def resolve_auth(source: str):
    source = str(source or "").lower()
    if source == "sorftime":
        return _sorftime_auth()
    if source == "sellersprite":
        return _sellersprite_auth()
    raise CredentialMissing("未知的 MCP 来源: %s" % source)
