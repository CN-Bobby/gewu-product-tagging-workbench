"""Idempotent call store: raw payloads, completed keys, call index."""

import json
import os
import threading

from .io_util import canonical_json, ensure_dir, now_iso, sha256_bytes, sha256_text, write_json_atomic

MCP_SCHEMA_TAG = "haul-mcp-index-v1"


class CallStore:
    """Stores completed live calls by stable key; reruns skip finished requests."""

    def __init__(self, out_dir):
        self.out_dir = os.path.abspath(out_dir)
        self.raw_dir = os.path.join(self.out_dir, "raw")
        self.calls_dir = os.path.join(self.out_dir, "calls")
        self._lock = threading.RLock()
        ensure_dir(self.raw_dir)
        ensure_dir(self.calls_dir)
        self.completed_path = os.path.join(self.calls_dir, "completed.json")
        self.index_path = os.path.join(self.calls_dir, "index.jsonl")
        self.completed = self._load_completed()

    def _load_completed(self):
        if not os.path.isfile(self.completed_path):
            return {}
        try:
            with open(self.completed_path, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    @staticmethod
    def call_key(source, tool, arguments):
        blob = canonical_json({"v": MCP_SCHEMA_TAG, "source": source, "tool": tool, "arguments": arguments})
        return sha256_text(blob)

    def lookup(self, key):
        with self._lock:
            entry = self.completed.get(key)
            if not entry:
                return None
            raw_path = os.path.join(self.out_dir, entry["raw_file"]) if not os.path.isabs(entry["raw_file"]) else entry["raw_file"]
            if not os.path.isfile(raw_path):
                return None
            try:
                with open(raw_path, "r", encoding="utf-8") as fh:
                    payload = json.load(fh)
                return {"raw_result": payload.get("raw_result"), "meta": entry, "raw_file": raw_path}
            except Exception:
                return None

    def record_success(self, key, source, tool, arguments, raw_result, extra_meta=None):
        with self._lock:
            return self._record_success_locked(key, source, tool, arguments, raw_result, extra_meta)

    def _record_success_locked(self, key, source, tool, arguments, raw_result, extra_meta=None):
        rel_raw = "raw/%s_%s.json" % (key[:16], _safe_name(tool))
        abs_raw = os.path.join(self.out_dir, rel_raw)
        captured_at = now_iso()
        raw_doc = {
            "call_key": key,
            "source": source,
            "tool": tool,
            "arguments": arguments,
            "captured_at": captured_at,
            "raw_result": raw_result,
        }
        write_json_atomic(abs_raw, raw_doc)
        with open(abs_raw, "rb") as fh:
            blob = fh.read()
        entry = {
            "call_key": key,
            "source": source,
            "tool": tool,
            "arguments": arguments,
            "captured_at": captured_at,
            "raw_file": rel_raw,
            "raw_sha256": sha256_bytes(blob),
            "raw_size": len(blob),
            "schema_tag": MCP_SCHEMA_TAG,
        }
        if extra_meta:
            entry.update({k: v for k, v in extra_meta.items() if k not in ("authorization", "headers", "token", "url")})
        self.completed[key] = entry
        write_json_atomic(self.completed_path, self.completed)
        self._append_index(
            {
                "event": "call_completed",
                "call_key": key,
                "source": source,
                "tool": tool,
                "arguments": arguments,
                "captured_at": captured_at,
                "status": "ok",
                "raw_file": rel_raw,
                "raw_sha256": entry["raw_sha256"],
                "data_period": entry.get("data_period"),
                "schema_tag": MCP_SCHEMA_TAG,
            }
        )
        return entry

    def record_error(self, key, source, tool, arguments, code, message):
        with self._lock:
            self._append_index(
                {
                    "event": "call_failed",
                    "call_key": key,
                    "source": source,
                    "tool": tool,
                    "arguments": arguments,
                    "captured_at": now_iso(),
                    "status": "error",
                    "error_code": code,
                    "error_message": str(message)[:240],
                    "schema_tag": MCP_SCHEMA_TAG,
                }
            )

    def _append_index(self, record):
        with open(self.index_path, "a", encoding="utf-8", newline="\n") as fh:
            fh.write(canonical_json(record) + "\n")


def _safe_name(name):
    return "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in str(name))[:40]
