"""SellerSprite credential access for the rank monitor.

Shares the ``sellersprite/mcp_secret_key`` already stored in the Gewu workbench
DPAPI vault; ``SELLERSPRITE_MCP_SECRET_KEY`` is only a fallback for isolated runs.
The rank monitor uses SellerSprite MCP V2 (``asin_list``), which has a different
endpoint from the keyword-research V1 constant.
"""
from __future__ import annotations

import os

DEFAULT_MCP_URL = "https://mcp.sellersprite.com/v2/mcp"


def _vault_secret():
    try:
        from ..keyword_research import credentials as kw_credentials
        return kw_credentials.read_secret() or ""
    except Exception:  # noqa: BLE001 - fall through to the env fallback
        return ""


def read_secret():
    return _vault_secret() or os.environ.get("SELLERSPRITE_MCP_SECRET_KEY", "").strip()


def status():
    configured = bool(read_secret())
    if _vault_secret():
        source = "gewu_vault"
    elif configured:
        source = "env"
    else:
        source = "unavailable"
    return {"configured": configured, "source": source}


def mcp_endpoint():
    if not read_secret():
        raise RuntimeError("尚未配置 SellerSprite MCP 密钥：请在格物 总设置 → SellerSprite 中填写")
    override = os.environ.get("SELLERSPRITE_MCP_URL", "").strip()
    return (override or DEFAULT_MCP_URL).rstrip("/")


def mcp_headers():
    secret = read_secret()
    if not secret:
        raise RuntimeError("尚未配置 SellerSprite MCP 密钥：请在格物 总设置 → SellerSprite 中填写")
    return {"secret-key": secret}
