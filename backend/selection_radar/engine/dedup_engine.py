#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""永动机去重与生命周期引擎（单品 + 品类双层）。

核心能力：
1. T0+T-1 滚动查数窗口计算（含 1 月跨年回退上年 12 月）；
2. 单品级去重：精确 ASIN（在池/队列/黑名单/已毙掉永不重复花钱、不重复标 NEW）、
   父体/变体家族（parent_asin）与同品牌+高相似度标题词指纹归并到代表单品；
3. 跨月连榜常青自证：已收录未毙掉单品再次上榜 0 深挖成本追加 seen_months，
   跨 ≥3 个不同自然月自动晋升「实测跨月常青」；已毙掉静默跳过永不复活；
4. 品类级去重与冷却：叶子品类（缺失回退核心品类词簇）单日最多 1 个新名额；
   60 天内推送满 3 款或老板连毙 3 款进入 60 天冷却（蓄水池照记、不占每日名额，可手动解冻）。
"""
from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta
from pathlib import Path

STATE_SCHEMA = "cruise-state-v1"
QUEUE_SCHEMA = "candidate-queue-v1"

STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is",
    "it", "of", "on", "or", "the", "to", "with", "your", "you", "our", "this", "that",
    "pack", "pcs", "piece", "pieces", "set", "new", "gift", "gifts", "size", "color",
    "colors", "count", "style", "model", "up", "out", "off", "over", "all", "one",
}


def today_date(today=None) -> date:
    if today is None:
        return date.today()
    if isinstance(today, datetime):
        return today.date()
    if isinstance(today, date):
        return today
    s = str(today).strip()[:10]
    return datetime.strptime(s, "%Y-%m-%d").date()


def today_str(today=None) -> str:
    return today_date(today).isoformat()


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def yyyymm_to_iso(m):
    s = str(m).replace("-", "")
    if len(s) >= 6 and s[:6].isdigit():
        return "%s-%s" % (s[:4], s[4:6])
    return str(m)


def iso_to_yyyymm(m):
    return str(m).replace("-", "")[:6]


def month_add(year, month, delta):
    idx = year * 12 + (month - 1) + delta
    y, m = divmod(idx, 12)
    return y, m + 1


def compute_rolling_window(today=None) -> dict:
    """T0（当前月）+ T-1（上一个完整自然月）滚动窗口与业务立项意义。"""
    d = today_date(today)
    y, m = d.year, d.month
    py, pm = month_add(y, m, -1)
    t0 = "%04d-%02d" % (y, m)
    t_minus_1 = "%04d-%02d" % (py, pm)
    # 服务明年 [T-1 ~ T+1]：以明年同月为中心 ±1 个月（当前 12 月 → 2027-11 ~ 2028-01）
    ny, nm = y + 1, m
    sy, sm = month_add(ny, nm, -1)
    ey, em = month_add(ny, nm, 1)
    next_window = ["%04d-%02d" % (sy, sm), "%04d-%02d" % (ey, em)]
    label = "服务明年 [%s ~ %s] 旺季立项（领先 9–12 个月）" % (next_window[0], next_window[1])
    return {
        "today": d.isoformat(),
        "t0": t0,
        "t_minus_1": t_minus_1,
        "months": [t0, t_minus_1],
        "months_compact": [t0.replace("-", ""), t_minus_1.replace("-", "")],
        "next_year_window": next_window,
        "business_label": label,
        "mode": "T0+T-1",
        "note": "历史 24 个月曲线仅辅助判断季节峰谷与同比，不作为海选入口",
    }


# ---------------------------------------------------------------------------
# 标题 / 品类标准化
# ---------------------------------------------------------------------------
def normalize_text(s) -> str:
    s = str(s or "").lower()
    s = s.replace("&", " and ")
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def title_tokens(title):
    toks = [t for t in normalize_text(title).split(" ") if len(t) >= 2 and t not in STOPWORDS]
    out = []
    for t in toks:
        if t.endswith("s") and len(t) > 3:
            t = t[:-1]
        if t not in out:
            out.append(t)
    return out


def title_fingerprint(title) -> str:
    return " ".join(sorted(title_tokens(title)))


def title_similarity(a, b) -> float:
    ta = title_tokens(a) if isinstance(a, str) else set(a or [])
    tb = title_tokens(b) if isinstance(b, str) else set(b or [])
    sa, sb = set(ta), set(tb)
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / float(len(sa | sb))


def normalize_brand(brand) -> str:
    return normalize_text(brand)


def is_concrete_leaf(leaf) -> bool:
    s = str(leaf or "").strip()
    return bool(s) and s.isdigit()


def category_key(meta) -> str:
    meta = meta or {}
    leaf = str(meta.get("leaf_node_id") or "").strip()
    if is_concrete_leaf(leaf):
        return "leaf:" + leaf
    asin = str(meta.get("asin") or "").strip()
    if asin:
        # 没有具体数字叶子（含仅根 slug）→ 每 ASIN 独立键，绝不参与多品牌品类专题聚合
        return "noleaf:" + asin
    path = str(meta.get("category_path") or meta.get("category") or "").strip()
    if path:
        last = path.split(":")[-1]
        toks = title_tokens(last) or [t for t in normalize_text(last).split(" ") if t]
        if toks:
            return "cat:" + "-".join(sorted(toks))
    return "cat:unknown"


# ---------------------------------------------------------------------------
# State / queue structure
# ---------------------------------------------------------------------------
def default_state(today=None) -> dict:
    ts = now_iso()
    return {
        "schema_version": STATE_SCHEMA,
        "created_at": ts,
        "updated_at": ts,
        "category_cursor": 0,
        "week_scan_count": 0,
        "cycle_completed": 0,
        "asin_ledger": {},
        "family_aliases": {},
        "category_ledger": {},
        "daily_ledger": {},
        "quota": {"date": today_str(today), "mcp_calls_used": 0},
        "go_tracker": {},
        "clusters": {},
        "market_snapshots": {},
        "last_runs": {},
        "scan_history": [],
    }


def ensure_state(state, today=None) -> dict:
    if not isinstance(state, dict) or not state:
        return default_state(today)
    base = default_state(today)
    for k, v in base.items():
        if k not in state or state[k] is None:
            state[k] = v
    state.setdefault("schema_version", STATE_SCHEMA)
    return state


def default_queue() -> dict:
    return {
        "schema_version": QUEUE_SCHEMA,
        "updated_at": now_iso(),
        "items": [],
    }


def ensure_queue(queue) -> dict:
    if not isinstance(queue, dict) or not isinstance(queue.get("items"), list):
        return default_queue()
    queue.setdefault("schema_version", QUEUE_SCHEMA)
    return queue


def queue_by_asin(queue) -> dict:
    return {it.get("asin"): it for it in (queue or {}).get("items") or [] if isinstance(it, dict) and it.get("asin")}


def ensure_daily(state, today):
    ds = today_str(today)
    daily = state["daily_ledger"].setdefault(ds, {})
    daily.setdefault("new_pushed", [])
    daily.setdefault("categories_pushed", {})
    daily.setdefault("mcp_calls", 0)
    daily.setdefault("runs", [])
    return daily


def ensure_quota(state, today):
    ds = today_str(today)
    q = state.setdefault("quota", {})
    if q.get("date") != ds:
        q.clear()
        q.update({"date": ds, "mcp_calls_used": 0})
    q.setdefault("mcp_calls_used", 0)
    return q


def quota_used(state, today) -> int:
    return int(ensure_quota(state, today).get("mcp_calls_used", 0))


def add_quota(state, today, calls: int) -> int:
    q = ensure_quota(state, today)
    q["mcp_calls_used"] = int(q.get("mcp_calls_used", 0)) + max(0, int(calls or 0))
    return q["mcp_calls_used"]


# ---------------------------------------------------------------------------
# Ledger helpers
# ---------------------------------------------------------------------------
def ledger_entry(asin, meta, today, status="candidate", months=None, threshold=3, new_date=None, is_new=False):
    months = sorted(set(yyyymm_to_iso(m) for m in (months or []) if m))
    return {
        "asin": asin,
        "title": (meta or {}).get("title") or "",
        "brand": (meta or {}).get("brand") or "",
        "parent_asin": (meta or {}).get("parent_asin") or (meta or {}).get("parent") or "",
        "leaf_node_id": str((meta or {}).get("leaf_node_id") or ""),
        "category_path": (meta or {}).get("category_path") or "",
        "category_key": (meta or {}).get("category_key") or category_key(meta),
        "price": (meta or {}).get("price"),
        "rating": (meta or {}).get("rating"),
        "ratings": (meta or {}).get("ratings"),
        "status": status,
        "decision": None,
        "is_new": bool(is_new),
        "new_date": new_date or today_str(today),
        "first_seen": today_str(today),
        "last_seen": today_str(today),
        "seen_months": months,
        "seen_count": len(months),
        "evergreen_months": len(months),
        "evergreen_cross_month": len(months) >= threshold,
    }


def upsert_ledger(state, asin, meta=None, today=None, status=None, is_new=None, new_date=None):
    ledger = state["asin_ledger"]
    rec = ledger.get(asin)
    if rec is None:
        rec = ledger_entry(asin, meta or {"asin": asin}, today, status=status or "candidate",
                           new_date=new_date, is_new=bool(is_new))
        ledger[asin] = rec
    else:
        for k in ("title", "brand", "parent_asin", "leaf_node_id", "category_path", "category_key",
                  "price", "rating", "ratings"):
            if meta and meta.get(k) not in (None, ""):
                rec[k] = meta.get(k)
        if status:
            rec["status"] = status
        if is_new is not None:
            rec["is_new"] = bool(is_new)
        if new_date:
            rec["new_date"] = new_date
    rec.setdefault("decision", None)
    rec.setdefault("seen_months", [])
    rec.setdefault("seen_count", len(rec["seen_months"]))
    rec.setdefault("evergreen_months", len(rec["seen_months"]))
    rec.setdefault("evergreen_cross_month", len(rec["seen_months"]) >= 3)
    return rec


def record_month_seen(state, asin, months, today=None, threshold=3, meta=None):
    """已收录单品再次上榜：0 深挖成本追加 seen_months，达到阈值自动晋升跨月常青。"""
    rec = state["asin_ledger"].get(asin)
    if rec is None:
        rec = upsert_ledger(state, asin, meta=meta or {"asin": asin}, today=today, status="candidate")
    if rec.get("status") == "killed":
        return {
            "asin": asin, "skipped": "killed_never_revive", "promoted": False,
            "evergreen_cross_month": bool(rec.get("evergreen_cross_month")),
            "seen_months": list(rec.get("seen_months") or []), "added_months": [],
        }
    if rec.get("status") == "rejected_battery":
        return {
            "asin": asin, "skipped": "rejected_battery_blacklist", "promoted": False,
            "evergreen_cross_month": bool(rec.get("evergreen_cross_month")),
            "seen_months": list(rec.get("seen_months") or []), "added_months": [],
        }
    if rec.get("status") == "rejected_giant":
        return {
            "asin": asin, "skipped": "rejected_giant_moat", "promoted": False,
            "evergreen_cross_month": bool(rec.get("evergreen_cross_month")),
            "seen_months": list(rec.get("seen_months") or []), "added_months": [],
        }
    before = list(rec.get("seen_months") or [])
    before_evergreen = bool(rec.get("evergreen_cross_month"))
    norm_in = sorted(set(yyyymm_to_iso(m) for m in (months or []) if m))
    added = [m for m in norm_in if m not in before]
    after = sorted(set(before) | set(norm_in))
    rec["seen_months"] = after
    rec["seen_count"] = len(after)
    rec["evergreen_months"] = len(after)
    rec["evergreen_cross_month"] = len(after) >= threshold
    rec["last_seen"] = today_str(today)
    if meta:
        for k in ("title", "brand", "parent_asin", "leaf_node_id", "category_path", "category_key"):
            if meta.get(k) not in (None, ""):
                rec[k] = meta.get(k)
    promoted = bool(rec["evergreen_cross_month"] and not before_evergreen)
    return {
        "asin": asin, "skipped": None, "added_months": added,
        "seen_months": after, "evergreen_cross_month": rec["evergreen_cross_month"],
        "evergreen_months": len(after), "promoted": promoted,
    }


def evergreen_label(rec) -> str:
    n = int(rec.get("evergreen_months") or len(rec.get("seen_months") or []))
    if n >= 3 and rec.get("evergreen_cross_month"):
        return "🟢 实测跨月常青（连续/累计在榜 %d 月）" % n
    if n > 0:
        return "📅 在榜 %d 月" % n
    return ""


# ---------------------------------------------------------------------------
# Family dedup index
# ---------------------------------------------------------------------------
class FamilyIndex:
    def __init__(self, state, threshold=0.72):
        self.state = state
        self.threshold = threshold
        self.by_parent = {}
        self.by_brand = {}
        self.by_asin = {}
        for asin, rec in (state.get("asin_ledger") or {}).items():
            self.add(asin, rec)

    def add(self, asin, rec):
        if not asin:
            return
        rec = rec or {}
        self.by_asin[asin] = rec
        parent = str(rec.get("parent_asin") or "").strip()
        if parent:
            self.by_parent.setdefault(parent, asin)
        brand = normalize_brand(rec.get("brand"))
        if brand:
            self.by_brand.setdefault(brand, []).append(asin)

    def find_family_duplicate(self, asin, meta):
        parent = str((meta or {}).get("parent_asin") or (meta or {}).get("parent") or "").strip()
        if parent and parent in self.by_parent:
            rep = self.by_parent[parent]
            if rep != asin:
                return {"duplicate_of": rep, "reason": "parent_asin_family"}
        brand = normalize_brand((meta or {}).get("brand"))
        title = (meta or {}).get("title") or ""
        if brand and title and brand in self.by_brand:
            best_rep, best_sim = None, 0.0
            for rep in self.by_brand[brand]:
                if rep == asin:
                    continue
                rec = self.by_asin.get(rep) or {}
                if str(rec.get("status") or "") == "rejected_battery":
                    continue
                sim = title_similarity(title, rec.get("title") or "")
                if sim > best_sim:
                    best_sim, best_rep = sim, rep
            if best_rep and best_sim >= self.threshold:
                return {"duplicate_of": best_rep, "reason": "brand_title_similarity",
                        "similarity": round(best_sim, 3)}
        return None


def register_family_alias(state, asin, duplicate_of, reason, today=None, similarity=None):
    aliases = state.setdefault("family_aliases", {})
    entry = {"duplicate_of": duplicate_of, "reason": reason, "on": today_str(today)}
    if similarity is not None:
        entry["similarity"] = similarity
    aliases[asin] = entry
    return entry


# ---------------------------------------------------------------------------
# Category cooldown & push tracking
# ---------------------------------------------------------------------------
def _parse_date(s):
    try:
        return datetime.strptime(str(s)[:10], "%Y-%m-%d").date()
    except Exception:
        return None


def _cat_rec(state, cat_key):
    return state.setdefault("category_ledger", {}).setdefault(cat_key, {
        "pushes": [], "kills": [], "cooldown_started_on": None,
        "cooldown_until": None, "manual_unfreeze": False,
        "category_blacklisted": False,
    })


def record_category_push(state, cat_key, asin, today=None):
    """仅记录推送审计；最终规格已废除按推送量自动冷却。"""
    rec = _cat_rec(state, cat_key or "cat:unknown")
    ds = today_str(today)
    if not any(p.get("asin") == asin for p in rec.get("pushes") or []):
        rec.setdefault("pushes", []).append({"asin": asin, "date": ds})
    return rec


def record_category_kill(state, cat_key, asin, today=None):
    rec = _cat_rec(state, cat_key or "cat:unknown")
    ds = today_str(today)
    if not any(k.get("asin") == asin for k in rec.get("kills") or []):
        rec.setdefault("kills", []).append({"asin": asin, "date": ds})
    return rec


def blacklist_category(state, cat_key, today=None, reason="boss_category_blacklist", days=None, by="boss"):
    """老板明确「🔴 整品类拉黑」：节点进入冷却期（默认 60 天）。"""
    d = today_date(today)
    rec = _cat_rec(state, cat_key)
    rec["category_blacklisted"] = True
    rec["blacklist_reason"] = reason
    rec["blacklist_by"] = by
    rec["blacklisted_on"] = rec.get("blacklisted_on") or d.isoformat()
    rec["manual_unfreeze"] = False
    rec["cooldown_started_on"] = d.isoformat()
    rec["cooldown_until"] = (d + timedelta(days=int(days if days is not None else 60))).isoformat()
    rec["cooldown_trigger"] = reason
    rec["in_cooldown"] = True
    return rec


def refresh_category_cooldowns(state, today, config):
    """刷新品类冷却账本（最终规格）：仅老板整品类拉黑 或 60天内连毙同节点 ≥3 款才冷却；不按推送量封杀。"""
    d = today_date(today)
    ds = d.isoformat()
    days = int(config.get("category_cooldown_days", 60))
    kill_limit = int(config.get("category_cooldown_reject_limit", 3))
    cutoff = d - timedelta(days=days)
    out = {}
    for cat_key, rec in (state.get("category_ledger") or {}).items():
        pushes = [p for p in rec.get("pushes") or []
                  if (pd := _parse_date(p.get("date"))) is not None and pd >= cutoff and pd <= d]
        kills = [k for k in rec.get("kills") or []
                 if (kd := _parse_date(k.get("date"))) is not None and kd >= cutoff and kd <= d]
        rec["push_count_60d"] = len(pushes)
        rec["kill_count_60d"] = len(kills)
        manual = bool(rec.get("manual_unfreeze"))
        if manual:
            rec["cooldown_until"] = None
            rec["cooldown_started_on"] = None
            in_cd = False
            trigger = None
        else:
            boss_blacklisted = bool(rec.get("category_blacklisted"))
            kills_trigger = len(kills) >= kill_limit
            trigger = "boss_category_blacklist" if boss_blacklisted else ("consecutive_reject_limit" if kills_trigger else None)
            until = _parse_date(rec.get("cooldown_until"))
            if trigger:
                if until is None or until < d:
                    # 整品类拉黑：持续有效（到期自动续冷却直到手动解冻）；连毙 3 款：从首次触发起 60 天
                    rec["cooldown_started_on"] = rec.get("cooldown_started_on") if boss_blacklisted and rec.get("cooldown_started_on") else ds
                    rec["cooldown_until"] = (d + timedelta(days=days)).isoformat() if boss_blacklisted else ((_parse_date(rec["cooldown_started_on"]) or d) + timedelta(days=days)).isoformat()
                    until = _parse_date(rec["cooldown_until"])
                in_cd = until is not None and until >= d
                rec["cooldown_trigger"] = trigger
            else:
                if until is not None and until < d:
                    rec["cooldown_until"] = None
                    rec["cooldown_started_on"] = None
                in_cd = until is not None and until >= d
                rec["cooldown_trigger"] = None
        rec["in_cooldown"] = in_cd
        out[cat_key] = {
            "in_cooldown": in_cd,
            "manual_unfreeze": manual,
            "category_blacklisted": bool(rec.get("category_blacklisted")),
            "cooldown_until": rec.get("cooldown_until"),
            "push_count_60d": len(pushes),
            "kill_count_60d": len(kills),
            "cooldown_trigger": rec.get("cooldown_trigger"),
        }
    return out


def category_in_cooldown(state, cat_key, today) -> bool:
    rec = (state.get("category_ledger") or {}).get(cat_key)
    if not rec or rec.get("manual_unfreeze"):
        return False
    until = _parse_date(rec.get("cooldown_until"))
    if until is not None and until >= today_date(today):
        return True
    if rec.get("category_blacklisted") and not rec.get("manual_unfreeze"):
        return True
    return False


def unfreeze_category(state, cat_key, today=None):
    rec = _cat_rec(state, cat_key)
    rec["manual_unfreeze"] = True
    rec["unfrozen_at"] = today_str(today)
    rec["cooldown_until"] = None
    rec["in_cooldown"] = False
    return rec


def relock_category(state, cat_key, today=None):
    rec = _cat_rec(state, cat_key)
    rec["manual_unfreeze"] = False
    rec["relocked_at"] = today_str(today)
    return rec


def sync_category_blacklist(state, raw, today=None, config=None):
    """从 decisions_sync.json 的 category_blacklist 同步老板「整品类拉黑」。"""
    today = today_date(today)
    days = int((config or {}).get("category_cooldown_days", 60))
    items = []
    if isinstance(raw, dict):
        bl = raw.get("category_blacklist") or raw.get("blacklisted_categories")
        if isinstance(bl, dict):
            for k, v in bl.items():
                if isinstance(v, dict):
                    items.append(dict(v, category_key=v.get("category_key") or k))
                else:
                    items.append({"category_key": k})
        elif isinstance(bl, list):
            items.extend([x for x in bl if x])
    elif isinstance(raw, list):
        items = raw
    done = []
    for it in items:
        if isinstance(it, str):
            cat_key = it
        elif isinstance(it, dict):
            cat_key = it.get("category_key") or it.get("key") or ""
            if not cat_key:
                leaf = it.get("leaf_node_id") or it.get("node_id")
                if leaf:
                    cat_key = "leaf:" + str(leaf)
            if not cat_key and it.get("category_path"):
                cat_key = category_key({"category_path": it.get("category_path")})
        else:
            continue
        if not cat_key:
            continue
        blacklist_category(state, cat_key, today=today, days=days,
                           reason="boss_category_blacklist", by="boss")
        done.append(cat_key)
    if config is not None:
        refresh_category_cooldowns(state, today, config)
    return done


# ---------------------------------------------------------------------------
# Decisions sync
# ---------------------------------------------------------------------------
def normalize_decisions(raw):
    """兼容 decisions_sync.json / decisions.json / 直接 {asin: {decision,note}|str}。"""
    out = {}
    if not isinstance(raw, dict):
        return out
    decisions = raw.get("decisions")
    if decisions is None:
        # 允许直接传 {asin: {...}|"go"} 映射（排除元数据键）
        meta_keys = {"schema_version", "exported_at", "target_months", "hide_killed",
                     "go_asins", "watch_asins", "kill_asins", "killed_asins", "decisions",
                     "category_blacklist", "blacklisted_categories", "note", "summary"}
        if any(k not in meta_keys for k in raw.keys()):
            decisions = {k: v for k, v in raw.items() if k not in meta_keys}
    if isinstance(decisions, dict):
        for asin, rec in decisions.items():
            if isinstance(rec, str):
                out[asin] = {"decision": rec, "note": ""}
            elif isinstance(rec, dict):
                out[asin] = {"decision": rec.get("decision"), "note": rec.get("note") or "",
                             "updatedAt": rec.get("updatedAt")}
    if isinstance(decisions, list):
        for rec in decisions:
            if isinstance(rec, dict) and rec.get("asin"):
                out[rec["asin"]] = {"decision": rec.get("decision"), "note": rec.get("note") or ""}
    for key, dec in (("go_asins", "go"), ("watch_asins", "watch"), ("kill_asins", "kill"),
                     ("killed_asins", "kill")):
        for asin in raw.get(key) or []:
            rec = out.setdefault(str(asin), {"decision": dec, "note": ""})
            if not rec.get("decision"):
                rec["decision"] = dec
    return out


def sync_decisions(state, decisions, today=None, config=None):
    """把老板拍板同步进生命周期账本：kill 永远静默跳过并计入品类连毙账本；并同步整品类拉黑。"""
    today = today_date(today)
    raw = decisions
    if isinstance(raw, (dict, list)):
        sync_category_blacklist(state, raw, today=today, config=None)
        decisions = normalize_decisions(raw)
    elif decisions is None:
        decisions = {}
    stats = {"go": 0, "watch": 0, "kill": 0, "killed_new": 0}
    for asin, rec in (decisions or {}).items():
        dec = rec.get("decision") if isinstance(rec, dict) else rec
        note = rec.get("note") or "" if isinstance(rec, dict) else ""
        if dec not in ("go", "watch", "kill"):
            continue
        ledger = state["asin_ledger"]
        entry = ledger.get(asin)
        if entry is None:
            entry = upsert_ledger(state, asin, meta={"asin": asin}, today=today, status="in_pool")
        entry["decision"] = dec
        entry["decision_note"] = note
        entry["decision_updated_at"] = (rec.get("updatedAt") if isinstance(rec, dict) else None) or now_iso()
        stats[dec] = stats.get(dec, 0) + 1
        if dec == "kill":
            if entry.get("status") != "killed":
                stats["killed_new"] += 1
            entry["status"] = "killed"
            entry["killed_on"] = entry.get("killed_on") or today.isoformat()
            cat_key = entry.get("category_key") or category_key(entry)
            entry["category_key"] = cat_key
            record_category_kill(state, cat_key, asin, today)
        elif entry.get("status") == "killed" and entry.get("decision") in ("go", "watch"):
            entry["status"] = "in_pool"
            entry.pop("killed_on", None)
    if config is not None:
        refresh_category_cooldowns(state, today, config)
    return stats


def count_unreviewed_new(state, decisions=None):
    """未审阅 NEW = 在池新进且老板尚未拍板(go/watch/kill)的数量（背压计算口径）。"""
    decisions = normalize_decisions(decisions) if decisions is not None else {}
    count = 0
    asins = []
    for asin, rec in (state.get("asin_ledger") or {}).items():
        if rec.get("status") != "in_pool" or not rec.get("is_new"):
            continue
        dec = (decisions.get(asin) or {}).get("decision") or rec.get("decision")
        if dec in ("go", "watch", "kill"):
            continue
        count += 1
        asins.append(asin)
    return count, sorted(asins)


# ---------------------------------------------------------------------------
# Candidate classification & queue ingestion
# ---------------------------------------------------------------------------
def classify_existing(asin, state):
    rec = (state.get("asin_ledger") or {}).get(asin)
    if not rec:
        return None
    status = rec.get("status")
    if status == "killed":
        return {"duplicate": True, "duplicate_of": asin, "reason": "killed_never_revive", "action": "skip"}
    if status == "rejected_battery":
        return {"duplicate": True, "duplicate_of": asin, "reason": "rejected_battery_blacklist", "action": "skip"}
    if status == "rejected_giant":
        return {"duplicate": True, "duplicate_of": asin, "reason": "rejected_giant_moat", "action": "skip"}
    if status == "in_pool":
        return {"duplicate": True, "duplicate_of": asin, "reason": "exact_asin_in_pool", "action": "reappear"}
    if status in ("queued", "candidate"):
        return {"duplicate": True, "duplicate_of": asin, "reason": "exact_asin_in_queue", "action": "update"}
    return None


def queue_key(item):
    if not isinstance(item, dict):
        return ""
    if item.get("kind") == "niche_cluster":
        return str(item.get("cluster_id") or "")
    return str(item.get("asin") or "")


def pick_next_daily_candidate(state, queue, config, today, excluded_asins=None, excluded_keys=None):
    """从蓄水池按分数挑下一个审阅单元（不设同品类单日上限；仅冷却/去重/黑名单过滤）。"""
    today = today_date(today)
    excluded_asins = set(excluded_asins or [])
    excluded_keys = set(excluded_keys or [])
    ledger = state.get("asin_ledger") or {}
    candidates = [it for it in (queue or {}).get("items") or [] if isinstance(it, dict) and it.get("status") == "queued"]
    candidates.sort(key=lambda x: (-(float(x.get("score") or 0)), queue_key(x)))
    skipped = []
    for it in candidates:
        key = queue_key(it)
        if key in excluded_keys:
            continue
        asin = it.get("asin")
        if asin and asin in excluded_asins:
            continue
        if it.get("kind") == "niche_cluster":
            ck = str(it.get("category_key") or "")
            cleaf = str(it.get("leaf_node_id") or (ck[5:] if ck.startswith("leaf:") else ""))
            if not is_concrete_leaf(cleaf):
                skipped.append({"key": key, "reason": "invalid_cluster_leaf"})
                continue
            reps = it.get("representatives") or []
            usable = []
            for rep in reps:
                rec = ledger.get(rep.get("asin"))
                if rec and rec.get("status") in ("killed", "rejected_battery", "rejected_giant", "in_pool"):
                    continue
                usable.append(rep)
            if not usable:
                skipped.append({"key": key, "asin": asin, "reason": "all_cluster_reps_blocked"})
                continue
            cat_key = it.get("category_key") or category_key(it)
            if category_in_cooldown(state, cat_key, today):
                skipped.append({"key": key, "asin": asin, "reason": "category_cooldown",
                                "category_key": cat_key,
                                "cooldown_until": (state["category_ledger"].get(cat_key) or {}).get("cooldown_until")})
                continue
            return it, cat_key, skipped
        rec = ledger.get(asin) if asin else None
        if rec:
            if rec.get("status") == "killed":
                skipped.append({"asin": asin, "reason": "killed_never_revive"})
                continue
            if rec.get("status") == "rejected_battery":
                skipped.append({"asin": asin, "reason": "rejected_battery_blacklist"})
                continue
            if rec.get("status") == "rejected_giant":
                skipped.append({"asin": asin, "reason": "rejected_giant_moat"})
                continue
            if rec.get("status") == "in_pool":
                skipped.append({"asin": asin, "reason": "already_in_pool"})
                continue
            if rec.get("status") == "family_alias":
                skipped.append({"asin": asin, "reason": "family_alias"})
                continue
        cat_key = it.get("category_key") or category_key(it)
        if category_in_cooldown(state, cat_key, today):
            skipped.append({"asin": asin, "reason": "category_cooldown", "category_key": cat_key,
                            "cooldown_until": (state["category_ledger"].get(cat_key) or {}).get("cooldown_until")})
            continue
        return it, cat_key, skipped
    return None, None, skipped


def preview_daily_selection(state, queue, config, today, target):
    """dry-run 用：不修改状态，模拟选出 target 个审阅单元（cluster 卡占 1 个主坑位）及跳过原因。"""
    today = today_date(today)
    ledger = state.get("asin_ledger") or {}
    selected, skipped = [], []
    candidates = [it for it in (queue or {}).get("items") or [] if isinstance(it, dict) and it.get("status") == "queued"]
    candidates.sort(key=lambda x: (-(float(x.get("score") or 0)), queue_key(x)))
    for it in candidates:
        if len(selected) >= target:
            break
        if it.get("kind") == "niche_cluster":
            ck = str(it.get("category_key") or "")
            cleaf = str(it.get("leaf_node_id") or (ck[5:] if ck.startswith("leaf:") else ""))
            if not is_concrete_leaf(cleaf):
                skipped.append({"key": queue_key(it), "reason": "invalid_cluster_leaf"})
                continue
            reps = it.get("representatives") or []
            usable = [r for r in reps if not (ledger.get(r.get("asin")) or {}).get("status") in ("killed", "rejected_battery", "rejected_giant", "in_pool")]
            if not usable:
                skipped.append({"key": queue_key(it), "reason": "all_cluster_reps_blocked"})
                continue
            cat_key = it.get("category_key") or category_key(it)
            if category_in_cooldown(state, cat_key, today):
                skipped.append({"key": queue_key(it), "reason": "category_cooldown", "category_key": cat_key})
                continue
            selected.append(it)
            continue
        asin = it.get("asin")
        rec = ledger.get(asin)
        if rec and rec.get("status") in ("killed", "rejected_battery", "rejected_giant", "in_pool", "family_alias"):
            skipped.append({"asin": asin, "reason": rec.get("status")})
            continue
        cat_key = it.get("category_key") or category_key(it)
        if category_in_cooldown(state, cat_key, today):
            skipped.append({"asin": asin, "reason": "category_cooldown", "category_key": cat_key})
            continue
        selected.append(it)
    return selected, skipped


def build_queue_item(candidate, state, today, months, threshold=3, window=None):
    asin = candidate["asin"]
    raw_leaf = str(candidate.get("leaf_node_id") or "").strip()
    leaf = raw_leaf if is_concrete_leaf(raw_leaf) else ""
    meta = {
        "asin": asin, "title": candidate.get("title"), "brand": candidate.get("brand"),
        "parent_asin": candidate.get("parent_asin") or candidate.get("parent") or "",
        "leaf_node_id": leaf,
        "category_path": candidate.get("category_path") or "",
    }
    cat_key = category_key(meta)
    meta["category_key"] = cat_key
    candidate["leaf_node_id"] = leaf
    candidate["category_key"] = cat_key
    rec = upsert_ledger(state, asin, meta=meta, today=today, status="candidate", is_new=False)
    if months:
        record_month_seen(state, asin, months, today=today, threshold=threshold, meta=meta)
    item = dict(candidate)
    item.update({
        "kind": "single",
        "asin": asin,
        "category_key": cat_key,
        "status": "queued",
        "queued_at": now_iso(),
        "queued_date": today_str(today),
        "seen_months": list(rec.get("seen_months") or []),
        "source_window": window or {},
        "duplicate_of": None,
    })
    return item, rec


def _rep_from_candidate(c):
    return {
        "asin": c.get("asin"), "title": c.get("title"), "brand": c.get("brand"),
        "parent_asin": c.get("parent_asin") or c.get("parent") or "",
        "price": c.get("price"), "rating": c.get("rating"), "ratings": c.get("ratings"),
        "units": c.get("units_total_full") if c.get("units_total_full") is not None else c.get("units"),
        "revenue": c.get("revenue"), "score": float(c.get("score") or 0),
        "category_path": c.get("category_path") or "",
        "node_id_path": c.get("node_id_path") or "",
        "leaf_node_id": c.get("leaf_node_id") or "",
        "months_seen": list(c.get("months_seen") or []),
        "views_matched": list(c.get("views_matched") or c.get("view_tags") or []),
        "source": c.get("source"),
    }


def _cluster_from_candidates(cat_key, candidates, config, today, months, existing=None):
    min_brands = int(config.get("cluster_min_brands", 2))
    max_brands = int(config.get("cluster_max_brands", 5))
    brand_best = {}
    for c in candidates:
        bk = normalize_brand(c.get("brand")) or ("asin:" + str(c.get("asin")))
        cur = brand_best.get(bk)
        if cur is None or float(c.get("score") or 0) > float(cur.get("score") or 0):
            brand_best[bk] = c
    reps_cand = sorted(brand_best.values(), key=lambda x: -(float(x.get("score") or 0)))[:max_brands]
    reps = [_rep_from_candidate(c) for c in reps_cand]
    rep_asins = [r["asin"] for r in reps]
    overflow = sorted(set(c.get("asin") for c in candidates) - set(rep_asins))
    brand_names = sorted(set((c.get("brand") or "").strip() for c in candidates if (c.get("brand") or "").strip()))
    if existing:
        brand_names = sorted(set(brand_names) | set(existing.get("brands") or []))
    brand_count_total = max(len(brand_best), int((existing or {}).get("brand_count") or 0), len(brand_names))
    leaf_id = ""
    for c in candidates:
        if is_concrete_leaf(c.get("leaf_node_id")):
            leaf_id = str(c["leaf_node_id"]).strip()
            break
    cat_path = next((c.get("category_path") for c in candidates if c.get("category_path")), "")
    leaf_label = cat_path.split(":")[-1] if cat_path else cat_key
    src_months = sorted(set(m for c in candidates for m in (c.get("months_seen") or []) if m))
    if not src_months and months:
        src_months = sorted(set(months))
    all_views = sorted(set(v for c in candidates for v in (c.get("views_matched") or c.get("view_tags") or []) if v))
    cluster_id = "cluster:" + cat_key
    scores = [float(c.get("score") or 0) for c in reps_cand] or [0.0]
    score = round(sum(scores) / len(scores) + min(20.0, len(brand_best) * 4.0), 1)
    item = {
        "kind": "niche_cluster",
        "cluster_id": cluster_id,
        "asin": None,
        "category_key": cat_key,
        "leaf_node_id": leaf_id,
        "category_path": cat_path,
        "title": "🔥 品类机会专题 · %s（%d 品牌爆发）" % (leaf_label, brand_count_total),
        "brand_count": brand_count_total,
        "brands": brand_names,
        "cluster_min_brands": min_brands,
        "cluster_max_brands": max_brands,
        "representatives": reps,
        "representative_asins": rep_asins,
        "candidate_count": len(candidates),
        "overflow_asins": overflow,
        "source_months": src_months,
        "seen_months": src_months,
        "view_tags": all_views,
        "score": score,
        "status": "queued",
        "queued_at": (existing or {}).get("queued_at") or now_iso(),
        "queued_date": (existing or {}).get("queued_date") or today_str(today),
        "cluster_rule": "同 leaf_node_id 出现 ≥%d 个不同品牌过筛高潜新品 → 合并为 1 张品类机会专题卡（最多 Top%d 不同品牌）" % (min_brands, max_brands),
        "market_metrics": (existing or {}).get("market_metrics") or {},
        "common_pain": (existing or {}).get("common_pain") or {},
        "dual_eval_status": "pending_deep_eval",
        "source_window": (existing or {}).get("source_window") or {},
    }
    return item, reps_cand, brand_best


def process_screened_candidates(candidates, state, queue, today, config, months=None, window=None):
    """批量处理初筛通过候选：去重/再上榜 seen_months/同节点多品牌爆发合并专题卡。

    彻底废除同品类单日限1：同 leaf_node_id ≥ cluster_min_brands 个不同品牌时合并为 1 张专题卡。
    """
    today = today_date(today)
    threshold = int(config.get("evergreen_seen_months_threshold", 3))
    sim_threshold = float(config.get("title_similarity_threshold", 0.72))
    min_brands = int(config.get("cluster_min_brands", 2))
    results = {
        "candidates_in": len(candidates or []),
        "queued_single": [], "clusters_created": [], "clusters_merged": [],
        "reappeared_existing": [], "promoted_evergreen": [], "family_duplicates": [],
        "skipped_killed": [], "skipped_rejected_battery": [], "skipped_rejected_giant": [],
        "queue_updated": [], "duplicate_existing": [],
    }
    fidx = FamilyIndex(state, threshold=sim_threshold)
    accepted = []

    for cand in sorted(candidates or [], key=lambda x: -(float(x.get("score") or 0))):
        asin = cand.get("asin")
        if not asin:
            continue
        months_in = cand.get("months_seen") or months or []
        raw_leaf = str(cand.get("leaf_node_id") or "").strip()
        leaf = raw_leaf if is_concrete_leaf(raw_leaf) else ""
        meta = {
            "asin": asin, "title": cand.get("title"), "brand": cand.get("brand"),
            "parent_asin": cand.get("parent_asin") or cand.get("parent") or "",
            "leaf_node_id": leaf,
            "category_path": cand.get("category_path") or "",
            "price": cand.get("price"), "rating": cand.get("rating"), "ratings": cand.get("ratings"),
        }
        # 无具体数字叶子（含仅有根 slug）→ 每 ASIN 独立 noleaf:<asin>，绝不参与多品牌专题聚合
        meta["category_key"] = "leaf:" + leaf if leaf else "noleaf:" + str(asin)
        cand["leaf_node_id"] = leaf
        cand["category_key"] = meta["category_key"]
        existing = classify_existing(asin, state)
        if existing:
            reason = existing["reason"]
            if reason == "killed_never_revive":
                results["skipped_killed"].append(asin)
                continue
            if reason == "rejected_battery_blacklist":
                results["skipped_rejected_battery"].append(asin)
                continue
            if reason == "rejected_giant_moat":
                results["skipped_rejected_giant"].append(asin)
                continue
            if reason == "exact_asin_in_pool":
                rr = record_month_seen(state, asin, months_in, today=today, threshold=threshold, meta=meta)
                if rr.get("skipped"):
                    if rr["skipped"] == "rejected_giant_moat":
                        results["skipped_rejected_giant"].append(asin)
                    elif rr["skipped"] == "rejected_battery_blacklist":
                        results["skipped_rejected_battery"].append(asin)
                    else:
                        results["skipped_killed"].append(asin)
                    continue
                results["reappeared_existing"].append({"asin": asin, "seen_months": rr.get("seen_months"),
                                                       "added_months": rr.get("added_months"),
                                                       "evergreen_cross_month": rr.get("evergreen_cross_month")})
                if rr.get("promoted"):
                    results["promoted_evergreen"].append(asin)
                continue
            if reason == "exact_asin_in_queue":
                rr = record_month_seen(state, asin, months_in, today=today, threshold=threshold, meta=meta)
                qitem = queue_by_asin(queue).get(asin)
                if qitem is not None:
                    qitem["seen_months"] = rr.get("seen_months") or qitem.get("seen_months")
                    qitem["last_seen"] = today_str(today)
                else:
                    # 可能属于某个专题卡代表
                    for q in (queue or {}).get("items") or []:
                        if q.get("kind") == "niche_cluster":
                            for rep in q.get("representatives") or []:
                                if rep.get("asin") == asin:
                                    rep["months_seen"] = rr.get("seen_months") or rep.get("months_seen")
                                    rep_q_months = set(q.get("seen_months") or []) | set(rr.get("seen_months") or [])
                                    q["seen_months"] = sorted(rep_q_months)
                                    if rr.get("evergreen_cross_month"):
                                        rep["evergreen_cross_month"] = True
                                        rep["evergreen_months"] = rr.get("evergreen_months")
                results["queue_updated"].append({"asin": asin, "seen_months": rr.get("seen_months")})
                if rr.get("promoted"):
                    results["promoted_evergreen"].append(asin)
                continue

        fam = fidx.find_family_duplicate(asin, meta)
        if fam:
            register_family_alias(state, asin, fam["duplicate_of"], fam["reason"],
                                  today=today, similarity=fam.get("similarity"))
            results["family_duplicates"].append({"asin": asin, "duplicate_of": fam["duplicate_of"],
                                                 "reason": fam["reason"], "similarity": fam.get("similarity")})
            continue
        fidx.add(asin, {"asin": asin, "title": cand.get("title"), "brand": cand.get("brand"),
                        "parent_asin": meta["parent_asin"], "status": "precheck"})
        accepted.append(cand)

    groups = {}
    for c in accepted:
        groups.setdefault(c["category_key"], []).append(c)

    for cat_key, group in groups.items():
        brands = set(normalize_brand(c.get("brand")) or ("asin:" + str(c.get("asin"))) for c in group)
        existing_cluster = None
        clusterable = cat_key.startswith("leaf:") and is_concrete_leaf(cat_key[5:])
        if clusterable:
            for q in (queue or {}).get("items") or []:
                if q.get("kind") == "niche_cluster" and q.get("status") == "queued" and q.get("category_key") == cat_key:
                    existing_cluster = q
                    break
        if clusterable and (len(brands) >= min_brands or existing_cluster is not None):
            base_candidates = []
            if existing_cluster:
                for rep in existing_cluster.get("representatives") or []:
                    base_candidates.append(dict(rep, score=rep.get("score") or 0, units_total_full=rep.get("units")))
            merged_candidates = list(group) + base_candidates
            # 重新按品牌折叠代表
            cluster_item, reps_cand, brand_best = _cluster_from_candidates(
                cat_key, merged_candidates, config, today, months, existing=existing_cluster)
            if existing_cluster:
                existing_cluster.update(cluster_item)
                cluster_item = existing_cluster
                results["clusters_merged"].append({"cluster_id": cluster_item["cluster_id"],
                                                   "brand_count": cluster_item["brand_count"],
                                                   "representative_asins": cluster_item["representative_asins"]})
            else:
                queue["items"].append(cluster_item)
                results["clusters_created"].append({"cluster_id": cluster_item["cluster_id"],
                                                    "title": cluster_item["title"],
                                                    "brand_count": cluster_item["brand_count"],
                                                    "representative_asins": cluster_item["representative_asins"]})
            # 更新代表单品生命周期账本（0 深挖：仅登记 candidate + seen_months）
            for rep_cand in reps_cand:
                rep_meta = {
                    "asin": rep_cand.get("asin"), "title": rep_cand.get("title"), "brand": rep_cand.get("brand"),
                    "parent_asin": rep_cand.get("parent_asin") or "", "leaf_node_id": rep_cand.get("leaf_node_id") or "",
                    "category_path": rep_cand.get("category_path") or "", "category_key": cat_key,
                    "price": rep_cand.get("price"), "rating": rep_cand.get("rating"), "ratings": rep_cand.get("ratings"),
                }
                upsert_ledger(state, rep_cand.get("asin"), meta=rep_meta, today=today, status="candidate", is_new=False)
                record_month_seen(state, rep_cand.get("asin"), rep_cand.get("months_seen") or months or [],
                                  today=today, threshold=threshold, meta=rep_meta)
        else:
            for cand in group:
                item, rec = build_queue_item(cand, state, today,
                                             cand.get("months_seen") or months or [],
                                             threshold=threshold, window=window or cand.get("source_window"))
                queue["items"].append(item)
                results["queued_single"].append(cand["asin"])

    results["reappeared_count"] = len(results["reappeared_existing"])
    results["promoted_evergreen_count"] = len(results["promoted_evergreen"])
    results["family_duplicate_count"] = len(results["family_duplicates"])
    results["queued_single_count"] = len(results["queued_single"])
    results["clusters_created_count"] = len(results["clusters_created"])
    results["clusters_merged_count"] = len(results["clusters_merged"])
    results["skipped_killed_count"] = len(results["skipped_killed"])
    results["skipped_rejected_battery_count"] = len(results["skipped_rejected_battery"])
    results["skipped_rejected_giant_count"] = len(results["skipped_rejected_giant"])
    return results


def handle_incoming_candidate(candidate, state, queue, today, months, config):
    """单候选兼容入口：内部复用批量处理逻辑。"""
    res = process_screened_candidates([candidate], state, queue, today, config, months=months)
    if res["reappeared_existing"]:
        return {"action": "reappeared", "asin": candidate["asin"], "seen_update": res["reappeared_existing"][0]}
    if res["queue_updated"]:
        return {"action": "queue_updated", "asin": candidate["asin"], "seen_update": res["queue_updated"][0]}
    if res["family_duplicates"]:
        return {"action": "family_duplicate", **res["family_duplicates"][0]}
    if res["skipped_killed"]:
        return {"action": "skipped", "reason": "killed_never_revive", "asin": candidate["asin"]}
    if res["skipped_rejected_battery"]:
        return {"action": "skipped", "reason": "rejected_battery_blacklist", "asin": candidate["asin"]}
    if res["skipped_rejected_giant"]:
        return {"action": "skipped", "reason": "rejected_giant_moat", "asin": candidate["asin"]}
    if res["queued_single"]:
        return {"action": "queued", "asin": candidate["asin"]}
    if res["clusters_created"] or res["clusters_merged"]:
        return {"action": "cluster_queued", "asin": candidate["asin"], "clusters": res["clusters_created"] + res["clusters_merged"]}
    return {"action": "noop", "asin": candidate.get("asin")}


def save_json_atomic(path, obj):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def load_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return default
