"""In-process background scheduler for the global selection radar cruise.

The cruise runs on the same wall-clock plan as the original Aion 05 workbench:
weekly category scan (Sun 03:00), daily enrich (05:30), go-tracker (05:50),
send-brief (08:30, disabled by config), monthly recap (1st 06:00).
"""
from __future__ import annotations

import json
import os
import threading
from datetime import datetime
from pathlib import Path

from .. import external_effects
from . import service

_TICK_SECONDS = 30.0
_CATCH_UP_MINUTES = 90
_THREAD: threading.Thread | None = None
_STOP = threading.Event()
_LOCK = threading.RLock()

_SCHEDULE = (
    # (mode, weekday_or_None, day_of_month_or_None, hour, minute, label)
    ("weekly-scan", 6, None, 3, 0, "每周日 03:00 类目扫描"),
    ("daily-enrich", None, None, 5, 30, "每天 05:30 候选深挖"),
    ("go-tracker", None, None, 5, 50, "每天 05:50 立项跟踪"),
    ("send-brief", None, None, 8, 30, "每天 08:30 早报"),
    ("monthly-recap", None, 1, 6, 0, "每月 1 日 06:00 月度复盘"),
)


def _state_path() -> Path:
    return service.root() / "cruise_schedule.json"


def _log_dir() -> Path:
    path = service.root() / "logs"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _read_state() -> dict:
    try:
        return json.loads(_state_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"runs": {}}


def _write_state(state: dict) -> None:
    path = _state_path()
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def _period_key(mode: str, now: datetime) -> str:
    if mode == "weekly-scan":
        iso = now.isocalendar()
        return f"{iso[0]}-W{iso[1]:02d}"
    if mode == "monthly-recap":
        return now.strftime("%Y-%m")
    return now.strftime("%Y-%m-%d")


def _schedule_due(mode: str, now: datetime) -> bool:
    for name, weekday, dom, hour, minute, _label in _SCHEDULE:
        if name != mode:
            continue
        if weekday is not None and now.weekday() != weekday:
            return False
        if dom is not None and now.day != dom:
            return False
        slot = hour * 60 + minute
        current = now.hour * 60 + now.minute
        # Allow a catch-up window right after the slot, but never trigger hours late
        # (e.g. a service started in the afternoon must not immediately spend quota).
        return slot <= current <= slot + _CATCH_UP_MINUTES
    return False


def _config() -> dict:
    try:
        path = service.root() / "config" / "cruise_config.json"
        if not path.is_file():
            path = Path(__file__).resolve().parent / "config" / "cruise_config.json"
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _credentials_ready() -> tuple[bool, str]:
    try:
        from .engine.gewu_auth import CredentialMissing, resolve_auth
        resolve_auth("sellersprite")
        return True, ""
    except Exception as exc:  # noqa: BLE001 - report the reason to the status surface
        return False, str(exc)


def run_mode(mode: str, extra_args=None, source: str = "manual") -> dict:
    if mode not in {"status", "weekly-scan", "daily-enrich", "go-tracker", "send-brief", "monthly-recap"}:
        raise ValueError("不支持的巡航模式")
    if mode == "send-brief" and _config().get("feishu_brief_enabled") is False:
        result = {"ok": True, "skipped": True, "reason": "feishu_brief_enabled=false"}
    elif mode in {"weekly-scan", "daily-enrich"}:
        ready, reason = _credentials_ready()
        if not ready:
            result = {"ok": False, "skipped": True, "reason": "credentials_missing", "detail": reason}
        else:
            result = service.run_engine(mode, extra_args=extra_args)
    else:
        result = service.run_engine(mode, extra_args=extra_args)
    now = datetime.now()
    with _LOCK:
        state = _read_state()
        runs = state.setdefault("runs", {})
        runs[mode] = {
            "period": _period_key(mode, now),
            "at": now.isoformat(timespec="seconds"),
            "source": source,
            "ok": bool(result.get("ok")),
            "skipped": bool(result.get("skipped")),
            "reason": result.get("reason") or "",
            "returncode": result.get("returncode"),
        }
        if mode == "daily-enrich" and result.get("ok") and not result.get("skipped"):
            try:
                rebuild = service.rebuild_report()
                runs[mode]["rebuild_ok"] = bool(rebuild.get("ok"))
            except Exception as exc:  # noqa: BLE001
                runs[mode]["rebuild_ok"] = False
                runs[mode]["rebuild_error"] = str(exc)[:300]
        state["updated_at"] = now.isoformat(timespec="seconds")
        _write_state(state)
    try:
        log = _log_dir() / f"{mode}.log"
        with log.open("a", encoding="utf-8") as fh:
            fh.write(f"[{now.isoformat(timespec='seconds')}] source={source} ok={result.get('ok')} "
                     f"skipped={result.get('skipped')} reason={result.get('reason', '')}\n")
            if result.get("stderr"):
                fh.write(result["stderr"][-1500:] + "\n")
    except OSError:
        pass
    return result


def _loop() -> None:
    while not _STOP.is_set():
        try:
            _tick()
        except Exception as exc:  # noqa: BLE001 - never kill the daemon thread
            try:
                with (_log_dir() / "scheduler.log").open("a", encoding="utf-8") as fh:
                    fh.write(f"[{datetime.now().isoformat(timespec='seconds')}] tick error: {exc}\n")
            except OSError:
                pass
        _STOP.wait(_TICK_SECONDS)


def _tick() -> None:
    now = datetime.now()
    state = _read_state()
    runs = state.get("runs") or {}
    for mode, _weekday, _dom, _hour, _minute, _label in _SCHEDULE:
        if mode == "send-brief" and _config().get("feishu_brief_enabled") is False:
            continue
        if not _schedule_due(mode, now):
            continue
        period = _period_key(mode, now)
        if (runs.get(mode) or {}).get("period") == period:
            continue
        run_mode(mode, source="schedule")


def start() -> None:
    global _THREAD
    if os.environ.get("GEWU_SELECTION_RADAR_SCHEDULER", "").strip().lower() in {"0", "off", "false"}:
        return
    if external_effects.profile() == "test" or not external_effects.effects_allowed():
        return
    with _LOCK:
        if _THREAD and _THREAD.is_alive():
            return
        _STOP.clear()
        _THREAD = threading.Thread(target=_loop, name="selection-radar-cruise", daemon=True)
        _THREAD.start()


def stop_all() -> None:
    _STOP.set()


def status() -> dict:
    state = _read_state()
    config = _config()
    ready, reason = _credentials_ready()
    upcoming = []
    for mode, weekday, dom, hour, minute, label in _SCHEDULE:
        enabled = not (mode == "send-brief" and config.get("feishu_brief_enabled") is False)
        upcoming.append({"mode": mode, "label": label, "enabled": enabled,
                         "hour": hour, "minute": minute})
    return {
        "running": bool(_THREAD and _THREAD.is_alive()),
        "scheduler_enabled": os.environ.get("GEWU_SELECTION_RADAR_SCHEDULER", "").strip().lower()
                             not in {"0", "off", "false"},
        "credentials_ready": ready,
        "credentials_reason": reason,
        "sorftime_paused": bool(config.get("sorftime_monthly_paused", False)),
        "feishu_brief_enabled": bool(config.get("feishu_brief_enabled", False)),
        "daily_max_mcp_calls": int(config.get("daily_max_mcp_calls", 50) or 0),
        "daily_new_target": int(config.get("daily_new_target", 5) or 0),
        "schedule": upcoming,
        "runs": state.get("runs") or {},
        "updated_at": state.get("updated_at") or "",
    }
