"""User-level workbench settings kept in one launcher config file.

The same file is read by `scripts/local-dev.ps1` and the desktop launcher: it records the data
directory and the optional Reasonix executable path, so a normal restart applies a change.
"""
from __future__ import annotations

import json
import os
from pathlib import Path


def config_path() -> Path:
    override = os.environ.get("GEWU_WORKBENCH_CONFIG")
    if override:
        return Path(override)
    local_app_data = os.environ.get("LOCALAPPDATA")
    base = Path(local_app_data) if local_app_data else Path.home() / "AppData" / "Local"
    return base / "GeWuWorkbench" / "workbench.json"


def read() -> dict:
    path = config_path()
    try:
        doc = json.loads(path.read_text(encoding="utf-8-sig"))
        return doc if isinstance(doc, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(doc: dict) -> None:
    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def _valid_directory(value: str) -> Path:
    text = str(value or "").strip().strip('"')
    if not text:
        raise ValueError("请填写数据目录路径")
    path = Path(text)
    if not path.is_absolute():
        raise ValueError("数据目录必须是绝对路径，例如 <盘符>:\\目录\\local-dev-data")
    if any(char in text for char in "\r\n\0"):
        raise ValueError("数据目录路径格式无效")
    return path


def configured_data_dir() -> str:
    return str(read().get("data_dir") or "")


def current_storage() -> str:
    try:
        from .db import STORAGE
        return str(STORAGE)
    except Exception:
        return ""


def save_data_dir(value: str) -> dict:
    path = _valid_directory(value)
    doc = read()
    doc["data_dir"] = str(path)
    _save(doc)
    return data_dir_status(current_storage())


def data_dir_status(current_storage: str) -> dict:
    doc = read()
    configured = str(doc.get("data_dir") or "")
    current = str(current_storage)
    effective = configured or current
    return {
        "data_dir": effective,
        "configured": bool(configured),
        "current_data_dir": current,
        "config_path": str(config_path()),
        "restart_required": bool(configured) and os.path.normcase(os.path.abspath(configured))
                              != os.path.normcase(os.path.abspath(current)),
    }


def configured_reasonix_exe() -> str:
    return str(read().get("reasonix_exe") or "")


def save_reasonix_exe(value: str) -> dict:
    text = str(value or "").strip().strip('"')
    if text:
        path = Path(text)
        if not path.is_absolute():
            raise ValueError("Reasonix 程序路径必须是绝对路径")
        if not path.is_file():
            raise ValueError(f"找不到 Reasonix 程序：{text}")
    doc = read()
    if text:
        doc["reasonix_exe"] = text
    else:
        doc.pop("reasonix_exe", None)
    _save(doc)
    from . import harness
    return harness.presence()
