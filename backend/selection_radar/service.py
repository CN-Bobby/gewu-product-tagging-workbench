"""Storage, decisions and build helpers for the global selection radar."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path

from ..db import STORAGE

_LOCK = threading.RLock()
_ENGINE_DIR = Path(__file__).resolve().parent / "engine"


def root() -> Path:
    path = Path(STORAGE) / "selection-radar"
    path.mkdir(parents=True, exist_ok=True)
    return path


def data_dir() -> Path:
    path = root() / "data"
    path.mkdir(parents=True, exist_ok=True)
    return path


def report_path() -> Path:
    return root() / "亚马逊日常选品工作台.html"


def decisions_path() -> Path:
    return data_dir() / "decisions_sync.json"


def manifest_path() -> Path:
    return root() / "build_manifest.json"


def python_executable() -> str:
    return str(Path(sys.executable))


def _engine_env() -> dict:
    env = dict(os.environ)
    env["GEWU_SELECTION_RADAR_HOME"] = str(root())
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return env


def _read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def _now() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


# ---------------------------------------------------------------------------
# Decisions (global, server-side)
# ---------------------------------------------------------------------------

def read_decisions() -> dict:
    doc = _read_json(decisions_path(), None)
    if isinstance(doc, dict):
        return doc
    return {"schema_version": "workbench-decisions-sync-v1", "decisions": {}, "category_blacklist": []}


def _normalize_blacklist(raw) -> list:
    out = []
    if isinstance(raw, dict):
        for key, value in raw.items():
            item = dict(value) if isinstance(value, dict) else {}
            item.setdefault("category_key", key)
            out.append(item)
    elif isinstance(raw, list):
        for entry in raw:
            if isinstance(entry, dict) and entry.get("category_key"):
                out.append(entry)
            elif isinstance(entry, str) and entry:
                out.append({"category_key": entry})
    return out


def save_decisions(decisions: dict, category_blacklist=None, target_months=None) -> dict:
    if not isinstance(decisions, dict):
        raise ValueError("决策内容格式无效")
    clean = {}
    for asin, rec in decisions.items():
        if not isinstance(asin, str) or len(asin) > 32:
            continue
        if isinstance(rec, dict):
            clean[asin] = {"decision": rec.get("decision"), "note": rec.get("note") or "",
                           "updatedAt": rec.get("updatedAt") or _now()}
        elif isinstance(rec, str):
            clean[asin] = {"decision": rec, "note": "", "updatedAt": _now()}
    blacklist = _normalize_blacklist(category_blacklist)
    payload = {
        "schema_version": "workbench-decisions-sync-v1",
        "exported_at": _now(),
        "today": datetime.now().date().isoformat(),
        "decisions": clean,
        "go_asins": [a for a, r in clean.items() if r.get("decision") == "go"],
        "watch_asins": [a for a, r in clean.items() if r.get("decision") == "watch"],
        "kill_asins": [a for a, r in clean.items() if r.get("decision") == "kill"],
        "category_blacklist": blacklist,
    }
    payload["killed_asins"] = payload["kill_asins"]
    payload["go_count"] = len(payload["go_asins"])
    payload["watch_count"] = len(payload["watch_asins"])
    payload["kill_count"] = len(payload["kill_asins"])
    if isinstance(target_months, list):
        payload["target_months"] = target_months
    with _LOCK:
        _atomic_write(decisions_path(), json.dumps(payload, ensure_ascii=False, indent=2))
    return payload


def update_decision(asin: str, decision: str | None, note: str = "") -> dict:
    asin = str(asin or "").strip().upper()
    if not asin or len(asin) > 32:
        raise ValueError("ASIN 无效")
    if decision not in (None, "", "go", "watch", "kill"):
        raise ValueError("决策值无效")
    with _LOCK:
        doc = read_decisions()
        decisions = dict(doc.get("decisions") or {})
        if decision in (None, ""):
            decisions.pop(asin, None)
        else:
            decisions[asin] = {"decision": decision, "note": str(note or "")[:2000], "updatedAt": _now()}
        return save_decisions(decisions, doc.get("category_blacklist"), doc.get("target_months"))


def save_decision_document(body: dict) -> dict:
    body = body or {}
    decisions = body.get("decisions")
    if not isinstance(decisions, dict):
        raise ValueError("决策内容格式无效")
    blacklist = body.get("category_blacklist")
    if isinstance(blacklist, dict):
        # workbench.js stores it as {category_key: {...}}; convert via save_decisions
        pass
    target_months = body.get("target_months")
    if target_months is not None and not isinstance(target_months, list):
        raise ValueError("目标月份格式无效")
    with _LOCK:
        return save_decisions(decisions, blacklist, target_months)


def update_category_blacklist(key: str, blacklisted: bool, note: str = "") -> dict:
    key = str(key or "").strip()
    if not key or len(key) > 200:
        raise ValueError("品类键无效")
    with _LOCK:
        doc = read_decisions()
        current = _normalize_blacklist(doc.get("category_blacklist"))
        current = [x for x in current if x.get("category_key") != key]
        if blacklisted:
            current.append({"category_key": key, "category_blacklisted": True, "note": str(note or "")[:500],
                            "updatedAt": _now()})
        return save_decisions(doc.get("decisions") or {}, current, doc.get("target_months"))


# ---------------------------------------------------------------------------
# Status summary
# ---------------------------------------------------------------------------

def _decision_counts(doc: dict) -> dict:
    decisions = doc.get("decisions") or {}
    counts = {"go": 0, "watch": 0, "kill": 0, "pending": 0}
    for rec in decisions.values():
        value = rec.get("decision") if isinstance(rec, dict) else rec
        if value in ("go", "watch", "kill"):
            counts[value] += 1
    return counts


def load_manifest() -> dict:
    return _read_json(manifest_path(), {}) or {}


def status() -> dict:
    manifest = load_manifest()
    decisions = read_decisions()
    stats = manifest.get("stats") or {}
    decision_counts = _decision_counts(decisions)
    clean = int(stats.get("clean_count") or 0)
    decided = decision_counts["go"] + decision_counts["watch"] + decision_counts["kill"]
    pending = max(0, clean - decided)
    report = report_path()
    try:
        from . import cruise
        cruise_status = cruise.status()
    except Exception as exc:  # pragma: no cover - defensive status surface
        cruise_status = {"error": str(exc)}
    return {
        "generated_at": manifest.get("generated_at") or "",
        "workbench_version": manifest.get("workbench_version") or "",
        "clean_count": clean,
        "rejected_count": int(stats.get("rejected_battery_count") or 0),
        "battery_leaks": int(stats.get("battery_leaks_in_pool") or 0),
        "new_count": int(stats.get("new_count") or 0),
        "radar_counts": stats.get("radar_counts") or {},
        "site_counts": stats.get("site_counts") or {},
        "groups_count": int(stats.get("groups_count") or 0),
        "clusters_count": int(stats.get("clusters_count") or 0),
        "decision_counts": decision_counts,
        "pending_review": pending,
        "report_ready": report.is_file(),
        "report_bytes": report.stat().st_size if report.is_file() else 0,
        "cruise": cruise_status,
        "decisions_updated_at": decisions.get("exported_at") or "",
    }


# ---------------------------------------------------------------------------
# Engine invocations
# ---------------------------------------------------------------------------

def run_engine(mode: str, extra_args=None, timeout: float = 900.0) -> dict:
    """Run cruise_scheduler in a subprocess with the Gewu runtime paths."""
    command = [python_executable(), str(_ENGINE_DIR / "cruise_scheduler.py"), "--mode", mode, "--json"]
    if extra_args:
        command.extend(extra_args)
    completed = subprocess.run(command, capture_output=True, text=True, timeout=timeout,
                               cwd=str(root()), env=_engine_env(), encoding="utf-8", errors="replace")
    output = (completed.stdout or "").strip()
    try:
        parsed = json.loads(output) if output else None
    except ValueError:
        parsed = None
    return {"ok": completed.returncode == 0, "returncode": completed.returncode,
            "result": parsed, "stdout": output[-4000:], "stderr": (completed.stderr or "")[-2000:]}


def rebuild_report() -> dict:
    with _LOCK:
        command = [python_executable(), str(_ENGINE_DIR / "build_workbench.py"),
                   "--out", str(report_path())]
        completed = subprocess.run(command, capture_output=True, text=True, timeout=600.0,
                                   cwd=str(root()), env=_engine_env(), encoding="utf-8", errors="replace")
        output = (completed.stdout or "").strip()
        try:
            parsed = json.loads(output) if output else None
        except ValueError:
            parsed = None
        return {"ok": completed.returncode == 0, "returncode": completed.returncode,
                "result": parsed, "stdout": output[-4000:], "stderr": (completed.stderr or "")[-2000:]}


def read_report() -> str | None:
    path = report_path()
    if not path.is_file():
        return None
    return path.read_text(encoding="utf-8")


_REPORT_CACHE: dict = {"key": None, "html": None}


def report_html_for_web() -> str | None:
    """Serve the built single-file workbench with a server-side decisions bridge injected."""
    path = report_path()
    if not path.is_file():
        return None
    stat = path.stat()
    cache_key = (stat.st_mtime_ns, stat.st_size, decisions_path().stat().st_mtime_ns if decisions_path().is_file() else 0)
    if _REPORT_CACHE.get("key") == cache_key:
        return _REPORT_CACHE["html"]
    html = path.read_text(encoding="utf-8")
    bridge = _decisions_bridge_html(read_decisions())
    marker = "<script>window.__WORKBENCH_DATA__"
    index = html.rfind(marker)
    if index >= 0:
        html = html[:index] + bridge + html[index:]
    else:
        html = html.replace("</body>", bridge + "</body>")
    _REPORT_CACHE.update({"key": cache_key, "html": html})
    return html


def _decisions_bridge_html(doc: dict) -> str:
    payload = json.dumps(doc, ensure_ascii=False).replace("</", "<\\/")
    return (
        "<script>(function(){"
        "var KEY='amz-daily-workbench:v2';"
        "var server=" + payload + ";"
        "function local(){try{return JSON.parse(localStorage.getItem(KEY)||'{}')||{}}catch(e){return {}}}"
        "var cur=local();"
        "var merged={decisions:{},categoryBlacklist:{},targetMonths:cur.targetMonths||[],hideKilled:!!cur.hideKilled};"
        "function newer(a,b){return (a&&a.updatedAt||'')>=(b&&b.updatedAt||'')}"
        "Object.keys(cur.decisions||{}).forEach(function(k){merged.decisions[k]=cur.decisions[k]});"
        "Object.keys(server.decisions||{}).forEach(function(k){"
        "var s=server.decisions[k],c=merged.decisions[k];"
        "if(!c||newer(s,c))merged.decisions[k]=s;"
        "});"
        "Object.keys(cur.categoryBlacklist||{}).forEach(function(k){merged.categoryBlacklist[k]=cur.categoryBlacklist[k]});"
        "(Array.isArray(server.category_blacklist)?server.category_blacklist:[]).forEach(function(it){"
        "if(it&&it.category_key)merged.categoryBlacklist[it.category_key]=it;});"
        "try{localStorage.setItem(KEY,JSON.stringify(merged))}catch(e){}"
        "try{"
        "var orig=Storage.prototype.setItem;"
        "Storage.prototype.setItem=function(k,v){"
        "orig.apply(this,arguments);"
        "if(k===KEY){try{var parsed=JSON.parse(v),body={decisions:parsed.decisions||{},"
        "category_blacklist:Object.keys(parsed.categoryBlacklist||{}).map(function(key){"
        "return Object.assign({category_key:key},parsed.categoryBlacklist[key]||{})}),"
        "target_months:parsed.targetMonths};"
        "fetch('/api/selection-radar/decisions',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).catch(function(){});"
        "}catch(e){}}"
        "};"
        "}catch(e){}"
        "})();</script>"
    )
