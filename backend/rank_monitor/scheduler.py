"""Background scheduler: once a day, collect every board whose grid day is today.

The grid is anchored on each period's start day, so the same (board, day) can
never be collected twice no matter how often the loop wakes up or restarts.
Missed days are not backfilled: SellerSprite returns the board as it is now, so a
late capture would be mislabelled as an earlier day.
"""
import json
import os
import threading
import traceback
from datetime import datetime
from pathlib import Path

from . import runner, store

_TICK_SECONDS = 60.0
_THREAD = None
_STOP = threading.Event()
_LOCK = threading.RLock()


def _state_path(folder):
    return Path(folder) / "schedule_state.json"


def _log(folder, message):
    logs = Path(folder) / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    with (logs / "scheduler.log").open("a", encoding="utf-8") as fh:
        fh.write(f"[{datetime.now().isoformat(timespec='seconds')}] {message}\n")


def _read_state(folder):
    try:
        return json.loads(_state_path(folder).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _write_state(folder, state):
    path = _state_path(folder)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def due_window(folder, now=None):
    """Collect when the local clock is inside the 0:00-8:00 window, once per day."""
    now = now or datetime.now()
    state = _read_state(folder)
    today = now.date().isoformat()
    if state.get("last_day") == today:
        return False
    minutes = now.hour * 60 + now.minute
    return 0 <= minutes <= 8 * 60


def tick(folder, now=None):
    now = now or datetime.now()
    if not due_window(folder, now):
        return None
    state = _read_state(folder)
    today = now.date().isoformat()
    try:
        report = runner.run_due(folder, today)
        state["last_day"] = today
        state["last_report"] = {k: v for k, v in report.items() if k != "trace"}
        state["updated_at"] = now.isoformat(timespec="seconds")
        _write_state(folder, state)
        _log(folder, f"collected {len(report.get('boards', []))} boards, "
                     f"{len(report.get('errors', []))} errors")
        return report
    except Exception as exc:  # noqa: BLE001 - never kill the daemon thread
        _log(folder, "tick error: " + str(exc))
        _log(folder, traceback.format_exc()[-1500:])
        return {"error": str(exc)}


def _loop(folder):
    while not _STOP.is_set():
        try:
            tick(folder)
        except Exception as exc:  # noqa: BLE001
            _log(folder, "loop error: " + str(exc))
        _STOP.wait(_TICK_SECONDS)


def start(folder):
    global _THREAD
    if os.environ.get("RANKMON_SCHEDULER", "").strip().lower() in {"0", "off", "false"}:
        return False
    with _LOCK:
        if _THREAD and _THREAD.is_alive():
            return True
        _STOP.clear()
        _THREAD = threading.Thread(target=_loop, args=(folder,), name="rankmon-scheduler", daemon=True)
        _THREAD.start()
        return True


def stop():
    _STOP.set()


def status(folder):
    state = _read_state(folder)
    return {
        "running": bool(_THREAD and _THREAD.is_alive()),
        "enabled": os.environ.get("RANKMON_SCHEDULER", "").strip().lower() not in {"0", "off", "false"},
        "last_day": state.get("last_day"),
        "last_report": state.get("last_report"),
        "updated_at": state.get("updated_at"),
    }
