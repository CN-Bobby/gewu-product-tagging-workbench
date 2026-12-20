"""Workbench integration for the rank monitor: data folder and scheduler lifecycle."""
from __future__ import annotations

from pathlib import Path

from .. import external_effects
from ..db import STORAGE
from . import collector, credentials, paged, report, scheduler, store


def root() -> Path:
    path = Path(STORAGE) / "rank-monitor"
    path.mkdir(parents=True, exist_ok=True)
    return path


def start_scheduler() -> None:
    if external_effects.profile() == "test" or not external_effects.effects_allowed():
        return
    scheduler.start(root())


def stop_scheduler() -> None:
    scheduler.stop()


def status() -> dict:
    folder = root()
    with store.session(folder) as db:
        boards = report.summary(db)["boards"]
        due = collector.pending(db) + paged.pending(db)
    active = [b for b in boards if (b.get("period") or {}).get("status") == "active"]
    next_due = min((b["next_due"] for b in active if b.get("next_due")), default=None)
    last_day = max((b["last"] for b in boards if b.get("last")), default=None)
    return {
        "boards": len(boards),
        "active": len(active),
        "due_today": [b["id"] for b in due],
        "next_due": next_due,
        "last_day": last_day,
        "credential": credentials.status(),
        "scheduler": scheduler.status(folder),
        "data_dir": str(folder),
    }
