"""Runtime path resolution for the selection radar engine inside Gewu Workbench."""
from __future__ import annotations

import os
from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent.parent
ENGINE_DIR = Path(__file__).resolve().parent
ASSETS_DIR = PACKAGE_DIR / "assets"
DEFAULT_CONFIG_PATH = PACKAGE_DIR / "config" / "cruise_config.json"


def runtime_root() -> Path:
    env = os.environ.get("GEWU_SELECTION_RADAR_HOME")
    if env:
        return Path(env)
    try:
        from backend.db import STORAGE
        return Path(STORAGE) / "selection-radar"
    except Exception:
        return PACKAGE_DIR.parents[1] / "local-dev-data" / "selection-radar"


def runtime_data_dir() -> Path:
    return runtime_root() / "data"


def runtime_config_path() -> Path:
    candidate = runtime_root() / "config" / "cruise_config.json"
    return candidate if candidate.is_file() else DEFAULT_CONFIG_PATH


def runtime_config_file(name: str) -> Path | None:
    """A local-only config asset (overrides/notes) if present; never tracked in git."""
    candidate = runtime_root() / "config" / name
    return candidate if candidate.is_file() else None
