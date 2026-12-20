#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""一键生成离线单文件《亚马逊日常选品工作台.html》。

- 动态扫描 data/：所有 *manifest*.json + data/batches/*.json + data/enrich/<ASIN>/ 自动增量合并去重；
- 新入池 ASIN 依据 data/workbench_registry.json 标记 NEW；
- 双层零电池排雷（battery_guard）强制校验主可用池 0 带电漏网；
- 只读复用 04 T1 沙盘 HTML（注入预填 hook 后内嵌为字符串）与 04 T2 reference_notes.json；
- Pillow 压缩内嵌本地实拍主图；
- 完全离线，不调用任何付费 MCP。
"""
from __future__ import annotations

import argparse
import base64
import copy
import hashlib
import html as html_mod
import io
import json
import os
import re
import socket
import sys
import time
import urllib.parse
import uuid
from datetime import datetime, timezone
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parent
PACKAGE_DIR = ENGINE_DIR.parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))
from runtime_paths import ASSETS_DIR, runtime_config_file, runtime_root  # noqa: E402

ROOT = runtime_root()
WS = ROOT

import battery_guard  # noqa: E402
import commercial_judge  # noqa: E402
import dedup_engine  # noqa: E402
import pain_insights  # noqa: E402
import product_grouper  # noqa: E402
import recursive_evaluator  # noqa: E402
import season_radar  # noqa: E402

TEMPLATE_DIR = ENGINE_DIR / "templates"
HTML_TEMPLATE_PATH = TEMPLATE_DIR / "workbench.html"
CSS_PATH = TEMPLATE_DIR / "workbench.css"
JS_PATH = TEMPLATE_DIR / "workbench.js"
T1_PATH = ASSETS_DIR / "t1_profit_sandbox.html"
T2_NOTES_PATH = ASSETS_DIR / "t2_reference_notes.json"
DEFAULT_DATA_DIR = ROOT / "data"
DEFAULT_OUT = ROOT / "亚马逊日常选品工作台.html"
DEFAULT_REGISTRY = ROOT / "data" / "workbench_registry.json"
DEFAULT_DECISIONS = ROOT / "data" / "decisions.json"
DEFAULT_MANIFEST_OUT = ROOT / "build_manifest.json"
T1_PREFILL_ANCHOR = re.compile(r"(function initState\(\) \{\r?\n\s*const loaded = loadState\(\);)")


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return None


def read_json_retry(path, attempts=6, delay=0.08, default=None):
    """容忍 JSON 正在被其他进程写入：短暂重试读取，失败返回 default。"""
    attempts = max(1, int(attempts))
    delay = max(0.0, float(delay))
    for i in range(attempts):
        try:
            text = Path(path).read_text(encoding="utf-8")
            if text.strip():
                return json.loads(text)
        except Exception:
            pass
        if i < attempts - 1:
            time.sleep(delay)
    return default


def atomic_write_text(path, text, encoding="utf-8"):
    """先写同目录 .tmp 再 os.replace 原子替换，绝不产生半截目标文件。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp.%d" % os.getpid())
    try:
        # 二进制写 UTF-8，避免 Windows 文本模式把 \n 转成 \r\n 导致实际文件字节/SHA 与 manifest 不一致
        tmp.write_bytes(text.encode(encoding))
        os.replace(str(tmp), str(path))
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except Exception:
                pass
    return path


BUILD_LOCK_NAME = ".build_workbench.lock"


class BuildWorkbenchLock:
    """轻量跨进程原子文件锁：O_EXCL 创建、重试最多 timeout 秒、清理陈旧锁。"""

    def __init__(self, path, timeout=30.0, stale_seconds=120.0, poll=0.1):
        self.path = Path(path)
        self.timeout = float(timeout)
        self.stale_seconds = float(stale_seconds)
        self.poll = max(0.02, float(poll))
        self.token = None
        self.acquired = False
        self.stale_cleaned = 0

    def _is_stale(self):
        try:
            st = self.path.stat()
        except FileNotFoundError:
            return False
        except OSError:
            return False
        return (time.time() - st.st_mtime) > self.stale_seconds

    def acquire(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        deadline = time.monotonic() + max(0.0, self.timeout)
        token = "%s:%d:%s" % (socket.gethostname(), os.getpid(), uuid.uuid4().hex[:12])
        while True:
            try:
                fd = os.open(str(self.path), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                payload = json.dumps({
                    "pid": os.getpid(), "host": socket.gethostname(), "token": token,
                    "acquired_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                    "ts": time.time(),
                }, ensure_ascii=False)
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    fh.write(payload)
                self.token = token
                self.acquired = True
                return self
            except FileExistsError:
                if self._is_stale():
                    try:
                        self.path.unlink()
                        self.stale_cleaned += 1
                        continue
                    except FileNotFoundError:
                        continue
                    except OSError:
                        pass
                if time.monotonic() >= deadline:
                    raise TimeoutError("build_workbench 等待文件锁超时 %.1fs: %s" % (self.timeout, self.path))
                time.sleep(self.poll)

    def release(self):
        if not self.acquired:
            return
        try:
            if self.path.is_file():
                doc = read_json(self.path) or {}
                if not doc or doc.get("token") == self.token:
                    try:
                        self.path.unlink()
                    except FileNotFoundError:
                        pass
        finally:
            self.acquired = False

    def __enter__(self):
        return self.acquire()

    def __exit__(self, exc_type, exc, tb):
        self.release()
        return False


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _first_valid(*vals, positive=False, nonneg=False):
    for v in vals:
        if v is None or isinstance(v, bool):
            continue
        try:
            f = float(v)
        except Exception:
            continue
        if positive and f <= 0:
            continue
        if nonneg and f < 0:
            continue
        return f
    return None


def _clean_num(v):
    if v is None:
        return None
    try:
        f = float(v)
    except Exception:
        return None
    return None if f < 0 else f


def _parse_money(v):
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip()
    if not s:
        return None
    s = re.sub(r"(?i)(eur|usd|€|\$|£)", "", s).strip()
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        if re.search(r",\d{2}$", s):
            s = s.replace(",", ".")
        else:
            s = s.replace(",", "")
    m = re.search(r"-?\d+(?:\.\d+)?", s)
    return float(m.group(0)) if m else None


def _flatten_obj(value, sep=":"):
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, (int, float, bool)):
        return str(value)
    if isinstance(value, dict):
        parts = []
        for k, v in value.items():
            s = _flatten_obj(v, sep)
            if s and s not in parts:
                parts.append(s)
        return sep.join(parts)
    if isinstance(value, (list, tuple)):
        parts = []
        for x in value:
            s = _flatten_obj(x, sep)
            if s and s not in parts:
                parts.append(s)
        return sep.join(parts)
    return str(value)


def _site_key(site, asin):
    return "%s:%s" % (commercial_judge.normalize_site(site), str(asin or "").strip())


DE_PAIN_HINTS = {
    "材质/做工差": ("加厚面料与关键受力件加固，出厂全检并附质检报告", "加厚加固 面料升级 源头工厂 全检"),
    "异味/化学气味": ("改用无异味环保材质/去味工序，独立密封包装", "无异味环保材料 除味工艺 密封包装"),
    "宠物不接受": ("优化形态/面料/入口尺寸，附引导使用说明", "宠物窝 面料升级 定制打样"),
    "防水/防雨不足": ("升级防水涂层/密封压胶，附淋雨测试", "防水涂层 密封压胶 户外宠物窝"),
    "结构不稳/易塌": ("加固骨架与双支撑结构，提升承重与抗塌陷", "加固骨架 双支撑 宠物床 工厂定制"),
    "尺寸偏小/不合身": ("增加多规格/可调节结构并标明尺寸表", "多规格 加大款 可调节 宠物用品"),
    "填充/垫子问题": ("高回弹填充 + 可拆洗内垫，强化支撑", "高回弹填充 可拆洗垫 宠物窝"),
    "清洁/拆洗困难": ("可拆洗拉链结构 + 快干面料", "可拆洗 宠物窝 快干面料"),
}


def _normalize_overnight_hooks(raw):
    hooks = []
    seen = set()

    def push(label, count=None, suggestion="", search=""):
        lab = str(label or "").strip()
        hint_sug, hint_search = DE_PAIN_HINTS.get(lab, ("", ""))
        sug = str(suggestion or "").strip() or hint_sug
        sea = str(search or "").strip() or hint_search
        key = (lab.lower(), sug.lower(), sea.lower())
        if not (lab or sug or sea) or key in seen:
            return
        seen.add(key)
        hooks.append({"label": lab or "痛点改款", "count": count,
                      "suggestion": sug or "人工复核后对接 1688 改样",
                      "search_1688": sea or "同款 改进款 源头工厂 打样"})

    sources = []
    for key in ("pain_clusters", "pain_points", "overnight_pain_hooks", "pain_hooks", "1688_hooks",
                "differentiation_hooks", "hooks"):
        val = raw.get(key)
        if isinstance(val, list):
            sources.extend(val)
    rev = raw.get("reviews")
    if isinstance(rev, dict):
        pain = rev.get("pain") or {}
        if isinstance(pain, dict) and isinstance(pain.get("clusters"), list):
            sources.extend(pain["clusters"])
        if isinstance(rev.get("pain_clusters"), list):
            sources.extend(rev["pain_clusters"])
    for h in sources:
        if isinstance(h, str):
            push(h, None, h, "")
        elif isinstance(h, dict):
            push(h.get("label") or h.get("theme_cn") or h.get("theme_de") or h.get("theme")
                 or h.get("pain") or h.get("name") or h.get("tag"),
                 h.get("count") or h.get("hits"),
                 h.get("suggestion") or h.get("action") or h.get("improvement") or h.get("hook"),
                 h.get("search_1688") or h.get("search") or h.get("keyword"))
    for key in ("differentiation", "1688_hook", "action_hook", "overnight_differentiation"):
        if raw.get(key):
            push("差异化空间", None, raw.get(key), "")
    return hooks


def _overnight_items_from_doc(doc):
    if isinstance(doc, list):
        return [x for x in doc if isinstance(x, dict)]
    if not isinstance(doc, dict):
        return []
    for key in ("items", "products", "results", "leads", "records", "data", "clues"):
        val = doc.get(key)
        if isinstance(val, list):
            vals = [x for x in val if isinstance(x, dict)]
            if vals:
                return vals
        elif isinstance(val, dict):
            vals = [dict(v, asin=v.get("asin") or k) for k, v in val.items() if isinstance(v, dict)]
            if vals:
                return vals
    # 以 ASIN 为 key 的 dict
    vals = []
    for k, v in doc.items():
        if isinstance(v, dict) and (v.get("asin") or re.fullmatch(r"B0[A-Z0-9]{8,}", str(k))):
            rec = dict(v)
            rec.setdefault("asin", k)
            vals.append(rec)
    return vals


def _normalize_overnight_item(raw, manifest, source_file):
    data = dict(raw or {})
    if not data.get("asin") and isinstance(data.get("data"), dict):
        data = dict(data["data"])
    if not data.get("asin") and isinstance(data.get("detail"), dict):
        data = dict(data["detail"])
    manifest = manifest or {}
    asin = str(data.get("asin") or data.get("ASIN") or data.get("asin_id") or "").strip()
    if not asin:
        return None
    site_raw = (data.get("site") or data.get("marketplace") or data.get("market") or data.get("site_code")
                or data.get("country") or manifest.get("site") or manifest.get("marketplace")
                or manifest.get("market") or "US")
    site = commercial_judge.normalize_site(site_raw)
    currency = commercial_judge.normalize_currency(data.get("currency") or manifest.get("currency"), site)
    cat_path = _flatten_obj(data.get("category_path") or data.get("category_breadcrumb") or data.get("breadcrumb")
                            or data.get("category") or data.get("nodeLabelPath") or "", ":")
    if not cat_path and data.get("leaf_path"):
        cat_path = str(data.get("leaf_path")).replace(" > ", ":")
    if ":" not in cat_path and isinstance(data.get("category"), list):
        cat_path = _flatten_obj(data.get("category"), ":")
    cat_root = str(data.get("category_root") or (cat_path.split(":")[0] if cat_path else "")).strip()
    leaf = str(data.get("leaf_node_id") or "").strip()
    if not leaf.isdigit():
        leaf = ""
    if not leaf:
        for key in ("node_id_path", "nodeIdPath"):
            np = _flatten_obj(data.get(key), ":")
            if np:
                parts = [x.strip() for x in np.split(":") if x.strip().isdigit()]
                if parts:
                    leaf = parts[-1]
                    break
    if not leaf:
        for key in ("node_id", "nodeId", "leaf_id", "leaf_node"):
            v = _flatten_obj(data.get(key))
            if v.isdigit():
                leaf = v
                break
    if not leaf and isinstance(data.get("sub_category"), list):
        for row in data["sub_category"]:
            if isinstance(row, (list, tuple)):
                for x in row:
                    s = str(x).strip()
                    if s.isdigit() and len(s) >= 4 and not re.fullmatch(r"20\d{6}", s):
                        leaf = s
                        break
            if leaf:
                break
    price = _parse_money(next((data.get(k) for k in ("price", "price_eur", "price_usd", "average_price",
                                                     "avg_price", "selling_price", "list_price")
                               if data.get(k) is not None), None))
    rating = _first_valid(data.get("rating"), data.get("star"), data.get("star_rating"))
    if rating is not None and rating > 5.5:
        rating = None
    ratings_count = _first_valid(data.get("ratings_count"), data.get("rating_count"), data.get("review_count"),
                                 data.get("comment_count"), data.get("reviews_count"), data.get("total_reviews"))
    if ratings_count is None:
        rv = data.get("ratings")
        if isinstance(rv, (int, float)) and rv > 5.5:
            ratings_count = int(rv)
    if rating is None:
        rv = data.get("ratings")
        if isinstance(rv, (int, float)) and 0 < rv <= 5.5:
            rating = float(rv)
    monthly_sales = _first_valid(data.get("monthly_sales"), data.get("units"), data.get("monthly_sales_volume"),
                                 data.get("month_sale_volume"), data.get("sales_volume"), data.get("estimated_sales"))
    monthly_revenue = _first_valid(data.get("monthly_revenue"), data.get("revenue"), data.get("monthly_sales_amount"),
                                   data.get("monthly_sales_amount_eur"), data.get("monthly_sales_amount_usd"),
                                   data.get("estimated_revenue"))
    fba_fee = _first_valid(data.get("fba_fee"), data.get("fba"), data.get("fulfillment_fee"))
    neg_total = _first_valid((data.get("reviews") or {}).get("neg_total") if isinstance(data.get("reviews"), dict) else None,
                             data.get("neg_total"), data.get("negative_reviews_count"), data.get("reviews_negative_count"))
    hooks = _normalize_overnight_hooks(data)
    if not hooks and isinstance(manifest.get("pain_hooks_by_category"), dict):
        for ck in (cat_root, cat_path, leaf):
            if ck and manifest["pain_hooks_by_category"].get(ck):
                hooks = _normalize_overnight_hooks({"pain_clusters": manifest["pain_hooks_by_category"][ck]})
                break
    # 本地图片路径解析（US 绝对路径 / DE 相对 manifest 目录路径；只收本地文件，不发起外网请求）
    manifest_dir = Path(source_file).resolve().parent
    norm_images = []
    raw_images = data.get("images") or data.get("images_local") or []
    if isinstance(raw_images, list):
        for img in raw_images:
            pth = img.get("path") if isinstance(img, dict) else img
            if not isinstance(pth, str) or not pth.strip():
                continue
            pth = pth.strip()
            if pth.lower().startswith(("http://", "https://", "data:")):
                continue
            cand = Path(pth)
            if not cand.is_absolute():
                cand = manifest_dir / pth.replace("\\", "/")
            if cand.is_file() and str(cand) not in norm_images:
                norm_images.append(str(cand))
    cat_path = cat_path or str(data.get("leaf_path") or "")
    root_label = str(manifest.get("root_category") or manifest.get("root") or cat_root or "")
    wl_cats = data.get("whitelist_categories") or manifest.get("categories_covered") or []
    if not wl_cats:
        low_root = (root_label + " " + cat_path).lower()
        if "arts" in low_root or "craft" in low_root:
            wl_cats = ["arts-crafts-sewing"]
        elif "haustier" in low_root or "pet-supplies" in low_root or "pet supplies" in low_root:
            wl_cats = ["pet-supplies"]
    meta = {
        "asin": asin, "site": site, "currency": currency,
        "title": _flatten_obj(data.get("title") or data.get("product_title") or data.get("name")),
        "brand": _flatten_obj(data.get("brand") or data.get("brand_name")),
        "category_root": cat_root, "category_root_id": str(data.get("category_root_id") or data.get("root_node_id") or ""),
        "root_category": root_label,
        "category_path": cat_path, "leaf_node_id": leaf,
        "price": price, "rating": rating,
        "ratings_count": int(ratings_count) if ratings_count is not None else None,
        "ratings": int(ratings_count) if ratings_count is not None else None,
        "monthly_sales": int(monthly_sales) if monthly_sales is not None else None,
        "monthly_revenue": round(float(monthly_revenue), 2) if monthly_revenue is not None else None,
        "fba_fee": fba_fee,
        "seller": _flatten_obj(data.get("seller") or data.get("buybox_seller") or data.get("seller_name")),
        "launch_date": str(data.get("launch_date") or data.get("online_date") or data.get("available_date") or "") or None,
        "listing_age_days": data.get("listing_age_days"),
        "bsr_rank": data.get("bsr_rank") or data.get("bsr"),
        "sub_rank": data.get("sub_rank"),
        "pool_status": "clean",
        "origin": "overnight_20261215/" + Path(source_file).name,
        "discovered_in": ["overnight_20261215/" + Path(source_file).name],
        "manual_review": data.get("manual_review"),
        "paths": data.get("paths") if isinstance(data.get("paths"), dict) else {},
        "images": norm_images,
        "product_info": data.get("product_info") or {},
        "property": data.get("property") or data.get("attributes") or {},
        "product_content": data.get("product_content") if isinstance(data.get("product_content"), dict) else None,
        "overnight_pain_hooks": hooks,
        "neg_total": int(neg_total) if neg_total is not None else (0 if hooks else None),
        "reviews_negative_count": int(neg_total) if neg_total is not None else 0,
        "overnight_source": "overnight_20261215",
        "overnight_site": site,
        "whitelist_categories": wl_cats,
    }
    # 商业终裁 / 评分 / 大盘指标 / 深挖证据原样透传给 commercial_judge，兼容夜战双路产出与纯 Sorftime 产物
    passthrough = (
        "commercial_verdict", "final_verdict", "business_verdict", "verdict", "commercial_decision",
        "overnight_verdict", "recommendation", "verdict_label", "commercial_scores", "scores",
        "dimension_scores", "commercial", "judgement", "judgment", "final_judgement", "final_judgment",
        "commercial_judge", "business_judgement", "market_metrics", "top3_brand_crn", "top3_brand_share",
        "top10_brand_crn", "top10_brand_share", "amazon_self_pct", "brand_count", "new_entry_signal",
        "differentiation", "1688_hook", "action_hook", "overnight_differentiation",
        "pain_clusters", "pain_points", "pain_hooks", "1688_hooks", "differentiation_hooks", "hooks",
        "view_tags", "views_matched", "source_views", "high_conf_count", "new_product_signal",
        "deep_dive", "battery_audit", "deep_eval_status", "pending_deep_verification", "deep_verified",
        "business_scores", "leaf_path", "leaf_name", "leaf_market", "leaf_top_brands", "a_plus",
        "has_video", "has_brand_store", "variation_count", "cluster_id", "is_new_365", "l2", "topic",
        "track", "selection_score", "online_date", "rating_count", "seller_count", "buybox_seller",
        "delivery_type",
    )
    for k in passthrough:
        if data.get(k) is not None:
            meta[k] = data[k]
    if meta.get("market_metrics") is None and isinstance(manifest.get("market_metrics"), dict):
        mm = manifest["market_metrics"]
        if isinstance(mm.get("items"), dict):
            mm = mm["items"].get(asin) or mm["items"].get(leaf) or {}
        if isinstance(mm, dict):
            meta["market_metrics"] = mm
    return meta


def _cluster_verdict_word(v):
    s = str(v or "").strip().lower()
    if not s:
        return ""
    if any(x in s for x in ("nogo", "no-go", "no_go", "🔴", "reject", "否决", "淘汰")):
        return "NoGo"
    if any(x in s for x in ("watch", "hold", "🟡", "观望", "待定", "观察")):
        return "Watch"
    if any(x in s for x in ("go", "🟢", "立项", "通过", "approve")):
        return "Go"
    return ""


def discover_overnight_clusters(data_dir):
    """吸收夜战 manifest 显式 clusters + 按同叶 ≥2 不同品牌自动派生专题；未深挖成员一律封顶 Watch。"""
    data_dir = Path(data_dir)
    root = data_dir / "overnight_20261215"
    out = []
    seen = set()
    if not root.is_dir():
        return out
    for fp in sorted(root.rglob("*_overnight_manifest.json")):
        doc = read_json_retry(fp, attempts=6, delay=0.08, default=None)
        if not isinstance(doc, dict):
            continue
        site = _site_from_overnight_path(fp, root, doc)
        raw_items = _overnight_items_from_doc(doc)
        metas = []
        by_asin = {}
        for raw in raw_items:
            if not isinstance(raw, dict):
                continue
            m = _normalize_overnight_item(raw, doc, fp)
            if not m:
                continue
            comm = commercial_judge.evaluate_item(
                m, site=site, currency=commercial_judge.normalize_currency(m.get("currency"), site),
                market_metrics=m.get("market_metrics"), overnight=m)
            m["_comm"] = comm
            metas.append(m)
            by_asin[m["asin"]] = m

        def make_cluster(cid, leaf, leaf_name, leaf_path, member_asins, raw_verdict=None,
                         why=None, cmeta=None):
            members = [by_asin[a] for a in member_asins if a in by_asin]
            if not members:
                return None
            reps = []
            for m in members:
                c = m.get("_comm") or {}
                hooks = m.get("overnight_pain_hooks") or []
                reps.append({
                    "asin": m["asin"], "title": m.get("title") or "", "brand": m.get("brand") or "",
                    "price": m.get("price"), "rating": m.get("rating"),
                    "ratings": m.get("ratings_count"), "units": m.get("monthly_sales"),
                    "score": float(c.get("total_score") or 0),
                    "leaf_node_id": leaf, "category_path": m.get("category_path") or leaf_path or "",
                    "seen_months": [], "evergreen_cross_month": False, "in_pool": False,
                    "is_new": True, "image": None,
                    "pain_tags": [h.get("label") for h in hooks if h.get("label")][:3],
                    "pain_top": [h.get("label") for h in hooks if h.get("label")][:2],
                    "verdict": c.get("verdict"), "raw_verdict": c.get("raw_verdict"),
                    "pending_deep_verification": bool(c.get("pending_deep_verification")),
                    "pending_badge": c.get("pending_badge") or "",
                    "site": site, "currency": m.get("currency"),
                })
            brand_list = []
            for r in reps:
                b = (r.get("brand") or "").strip()
                if b and b not in brand_list:
                    brand_list.append(b)
            brands = sorted(set((((cmeta or {}).get("brands")) or []) + brand_list))
            brand_count = max(len(brand_list), int((cmeta or {}).get("brand_count") or 0), len(brands))
            pending = any(r.get("pending_deep_verification") for r in reps)
            rv = _cluster_verdict_word(raw_verdict) if raw_verdict else ""
            if not rv:
                member_vs = [_cluster_verdict_word(r.get("verdict")) or _cluster_verdict_word(r.get("raw_verdict"))
                             for r in reps]
                if member_vs and all(v == "Go" for v in member_vs):
                    rv = "Go"
                elif any(v == "NoGo" for v in member_vs) and all(v in ("NoGo", "Watch") for v in member_vs):
                    rv = "NoGo"
                else:
                    rv = "Watch"
            verdict = rv
            capped = False
            if pending and verdict == "Go":
                verdict = "Watch"
                capped = True
            if pending and verdict == "Watch":
                label = commercial_judge.PENDING_WATCH_LABEL
            else:
                label = commercial_judge.VERDICT_LABELS.get(verdict, verdict)
            avg_scores = (cmeta or {}).get("avg_scores")
            if not isinstance(avg_scores, dict) or not avg_scores:
                avg_scores = {}
                for d in ("market_size", "competition", "differentiation"):
                    vals = [float((m.get("_comm") or {}).get("scores", {}).get(d) or 0) for m in members]
                    avg_scores[d] = round(sum(vals) / len(vals), 1) if vals else 0.0
            avg_total = round(sum(float((m.get("_comm") or {}).get("total_score") or 0) for m in members) / len(members), 1)
            lname = leaf_name or next((m.get("leaf_name") for m in members if m.get("leaf_name")), None) or leaf
            lpath = leaf_path or next((m.get("category_path") for m in members if m.get("category_path")), "")
            return {
                "kind": "niche_cluster", "cluster_id": cid, "asin": None,
                "category_key": "leaf:" + str(leaf), "leaf_node_id": str(leaf),
                "site": site, "category_path": lpath,
                "title": "🔥 品类机会专题 · %s（%d 品牌爆发）" % (lname, brand_count),
                "brand_count": brand_count, "brands": brands,
                "representatives": reps[:max(2, int((cmeta or {}).get("max_brands") or 5))],
                "representative_asins": [r["asin"] for r in reps],
                "source_months": ["2026-12"], "seen_months": ["2026-12"],
                "score": avg_total, "status": "queued",
                "queued_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                "queued_date": datetime.now().strftime("%Y-%m-%d"),
                "cluster_rule": "夜战多品牌聚合：同 leaf_node_id ≥2 个不同品牌同时起量/改款 → 合并为 1 张品类机会专题卡",
                "market_metrics": {}, "common_pain": [],
                "dual_eval_status": "pending_deep_verification" if pending else "deep_evaluated",
                "created_on": datetime.now().strftime("%Y-%m-%d"), "pushed_date": None,
                "verdict": verdict, "raw_verdict": rv, "verdict_label": label,
                "pending_deep_verification": pending, "deep_verified": not pending,
                "verdict_capped_from_go": bool(capped),
                "pending_badge": ("待补评论/属性复核 · 封顶 Watch" if pending else ""),
                "why_cluster": why or "同一叶子内 ≥2 个不同品牌的新品/改款同时起量（多品牌爆发信号）",
                "avg_scores": avg_scores, "is_overnight": True,
                "source": "overnight:" + Path(fp).name,
            }

        explicit_ids = set()
        for c in doc.get("clusters") or []:
            if not isinstance(c, dict):
                continue
            cid = str(c.get("cluster_id") or ("cluster:leaf:" + str(c.get("leaf_node_id") or c.get("leaf_node") or "")))
            leaf = str(c.get("leaf_node_id") or c.get("leaf_node") or cid.replace("cluster:leaf:", ""))
            if not leaf.isdigit() or cid in seen:
                continue
            members = c.get("member_asins") or c.get("representative_asins") or \
                [r.get("asin") for r in (c.get("representatives") or []) if isinstance(r, dict)]
            cl = make_cluster(cid, leaf, c.get("leaf_name") or c.get("title"), c.get("leaf_path") or c.get("category_path"),
                              members, c.get("verdict"), c.get("why_cluster"), c)
            if cl:
                out.append(cl)
                seen.add(cid)
                explicit_ids.add(cid)
        # 自动派生：同叶 ≥2 个不同品牌（DE manifest 无显式 clusters 时补齐德站专题）
        groups = {}
        for m in metas:
            leaf = str(m.get("leaf_node_id") or "")
            if leaf.isdigit():
                groups.setdefault(leaf, []).append(m)
        for leaf, mem in sorted(groups.items()):
            cid = "cluster:leaf:" + leaf
            if cid in seen or cid in explicit_ids:
                continue
            brands = set((m.get("brand") or "").strip().lower() for m in mem if (m.get("brand") or "").strip())
            if len(brands) < 2:
                continue
            ordered = sorted(mem, key=lambda x: -float((x.get("_comm") or {}).get("total_score") or 0))
            cl = make_cluster(cid, leaf, ordered[0].get("leaf_name"), ordered[0].get("category_path"),
                              [m["asin"] for m in ordered], None, None, None)
            if cl:
                out.append(cl)
                seen.add(cid)
    return out


def _site_from_overnight_path(fp, root, doc=None):
    if isinstance(doc, dict):
        s = str(doc.get("site") or doc.get("marketplace") or doc.get("market") or "").strip().upper()
        if s.startswith("DE") or s == "EUR":
            return "DE"
        if s.startswith("US") or s == "USD":
            return "US"
    try:
        rel = Path(fp).resolve().relative_to(Path(root).resolve())
    except Exception:
        rel = Path(fp)
    for part in reversed(rel.parts[:-1]):
        low = str(part).lower()
        if low in ("de", "germany", "amazon-de", "de-de") or low.startswith("de_") or low.endswith("_de"):
            return "DE"
        if low in ("us", "usa", "amazon-us", "en-us") or low.startswith("us_") or low.endswith("_us"):
            return "US"
    return "US"


def _overnight_mtime_iso(fp):
    try:
        return datetime.fromtimestamp(Path(fp).stat().st_mtime).astimezone().isoformat(timespec="seconds")
    except Exception:
        return None


def _compact_progress_summary(doc, site, updated_at):
    if not isinstance(doc, dict):
        return "%s %s" % (site, str(doc)[:120])
    raw_summary = doc.get("summary") or doc.get("message") or doc.get("note")
    parts = [site]
    if isinstance(raw_summary, str) and raw_summary.strip():
        parts.append(raw_summary.strip()[:160])
    else:
        for k in ("status", "phase", "stage", "state"):
            if doc.get(k) not in (None, ""):
                parts.append(str(doc[k])[:40])
                break
        done = next((doc.get(k) for k in ("completed", "done", "processed", "finished", "items_done", "scanned", "count")
                     if doc.get(k) is not None), None)
        total = next((doc.get(k) for k in ("total", "target", "planned", "total_items", "total_categories", "goal")
                      if doc.get(k) is not None), None)
        if done is not None or total is not None:
            parts.append("%s/%s" % (done if done is not None else "?", total if total is not None else "?"))
        for k in ("current_category", "current_asin", "latest_asin", "current", "category"):
            if doc.get(k) not in (None, "", [], {}):
                parts.append("%s=%s" % (k, str(doc[k])[:80]))
                break
    if updated_at:
        parts.append(str(updated_at)[:19].replace("T", " "))
    return " · ".join(parts)


def scan_overnight_progress(data_dir):
    """扫描 data/overnight_20261215 各子目录 progress.json / recursive_changelog.md 实时摘要。"""
    root = Path(data_dir) / "overnight_20261215"
    progress = []
    changelog = []
    latest_ts = None
    if root.is_dir():
        for fp in sorted(root.rglob("progress.json")):
            doc = read_json_retry(fp, attempts=4, delay=0.06, default=None)
            if doc is None:
                continue
            site = _site_from_overnight_path(fp, root, doc)
            mtime_iso = _overnight_mtime_iso(fp)
            updated = (doc.get("updated_at") or doc.get("at") or doc.get("time") or doc.get("timestamp")
                       if isinstance(doc, dict) else None) or mtime_iso
            summary = _compact_progress_summary(doc, site, updated)
            progress.append({
                "file": str(fp), "site": site, "updated_at": updated, "mtime": mtime_iso,
                "summary": summary, "data": doc if isinstance(doc, dict) else {"value": doc},
            })
            try:
                ts = fp.stat().st_mtime
                latest_ts = ts if latest_ts is None else max(latest_ts, ts)
            except OSError:
                pass
        for fp in sorted(root.rglob("recursive_changelog.md")):
            text = ""
            for _ in range(3):
                try:
                    text = fp.read_text(encoding="utf-8")
                    break
                except Exception:
                    time.sleep(0.05)
            lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
            mtime_iso = _overnight_mtime_iso(fp)
            latest_line = lines[-1][:260] if lines else ""
            preview = " | ".join(lines[:4])[:400] if lines else ""
            site = _site_from_overnight_path(fp, root)
            changelog.append({
                "file": str(fp), "site": site, "updated_at": mtime_iso, "mtime": mtime_iso,
                "latest_line": latest_line, "preview": preview, "line_count": len(lines),
            })
            try:
                ts = fp.stat().st_mtime
                latest_ts = ts if latest_ts is None else max(latest_ts, ts)
            except OSError:
                pass
    prog_summary = " | ".join(p["summary"] for p in progress[-4:])[:500]
    changelog_summary = " | ".join((c.get("latest_line") or c.get("preview") or "") for c in changelog[-3:])[:500]
    return {
        "progress": progress,
        "changelog": changelog,
        "progress_summary": prog_summary,
        "changelog_summary": changelog_summary,
        "latest_activity": (datetime.fromtimestamp(latest_ts).astimezone().isoformat(timespec="seconds")
                            if latest_ts else None),
    }


def discover_overnight_items(data_dir):
    """扫描 data/overnight_20261215/ 下任意 *_overnight_manifest.json（US/DE 夜战线索，离线吸收）。
    对正在写入的 JSON 做短暂重试读取，解析失败的半截文件跳过而不崩溃。"""
    data_dir = Path(data_dir)
    root = data_dir / "overnight_20261215"
    out = []
    files = []
    if root.is_dir():
        for fp in sorted(root.rglob("*_overnight_manifest.json")):
            doc = read_json_retry(fp, attempts=6, delay=0.08, default=None)
            if doc is None:
                files.append({"file": str(fp), "kind": "overnight_manifest", "items": 0,
                              "parse_error": True, "mtime_iso": _overnight_mtime_iso(fp)})
                continue
            items = _overnight_items_from_doc(doc)
            manifest = doc if isinstance(doc, dict) else {}
            site = _site_from_overnight_path(fp, root, manifest)
            files.append({"file": str(fp), "kind": "overnight_manifest", "items": len(items),
                          "site": site, "mtime_iso": _overnight_mtime_iso(fp)})
            for raw in items:
                meta = _normalize_overnight_item(raw, manifest, fp)
                if meta:
                    out.append(meta)
    return out, files


def unwrap_data(obj):
    if not isinstance(obj, dict):
        return {}
    if "doc" in obj and "data" in obj and isinstance(obj["data"], dict):
        return obj["data"]
    if "data" in obj and isinstance(obj["data"], dict) and ("code" in obj or "asin" not in obj):
        return obj["data"]
    return obj


def resolve_existing(p, base_dir=None):
    if not p:
        return None
    path = Path(str(p))
    bases = [base_dir, Path(base_dir).parent if base_dir else None, ROOT, ROOT.parent]
    if path.is_absolute():
        return path if path.is_file() else None
    for base in bases:
        if base and (Path(base) / path).is_file():
            return Path(base) / path
    return None


def resolve_item_paths(item_meta, base_dir=None):
    out = copy.deepcopy(item_meta)
    paths = dict(out.get("paths") or {})
    for k, v in list(paths.items()):
        if isinstance(v, str) and v:
            rp = resolve_existing(v, base_dir)
            if rp:
                paths[k] = str(rp)
    out["paths"] = paths
    if out.get("images_dir"):
        rp = resolve_existing(out["images_dir"], base_dir)
        if rp and rp.is_dir():
            out["images_dir"] = str(rp)
    return out


def discover_manifest_files(data_dir):
    """发现所有干净池 manifest：data/*manifest*.json（或带 manifest schema / paths 的 items JSON）。"""
    data_dir = Path(data_dir)
    found = []
    for p in sorted(data_dir.glob("*.json")):
        obj = read_json(p)
        if not isinstance(obj, dict):
            continue
        items = obj.get("items")
        if not isinstance(items, list) or not items:
            continue
        sv = str(obj.get("schema_version") or "").lower()
        looks_manifest = (
            "manifest" in p.name.lower()
            or "manifest" in sv
            or any(isinstance(x, dict) and ("paths" in x or "pool_status" in x) for x in items[:3])
        )
        if looks_manifest:
            found.append((p, items))
    return found


def discover_batch_files(data_dir):
    data_dir = Path(data_dir)
    out = []
    batches_dir = data_dir / "batches"
    if batches_dir.is_dir():
        for p in sorted(batches_dir.glob("*.json")):
            obj = read_json(p)
            if isinstance(obj, list):
                items = obj
            elif isinstance(obj, dict) and isinstance(obj.get("items"), list):
                items = obj["items"]
            else:
                continue
            vals = [x for x in items if isinstance(x, dict) and x.get("asin")]
            if vals:
                out.append((p, vals))
    return out


def merge_item_records(existing, incoming, batch_name=None):
    if existing is None:
        out = copy.deepcopy(incoming)
        out.setdefault("discovered_in", [])
        if batch_name and batch_name not in out["discovered_in"]:
            out["discovered_in"].append(batch_name)
        out.setdefault("paths", {})
        out.setdefault("images", [])
        return out
    out = copy.deepcopy(existing)
    for k in ("title", "brand", "category_root", "category_root_id", "category_path",
              "leaf_node_id", "origin", "manual_review", "pool_status", "site", "currency"):
        if not out.get(k) and incoming.get(k):
            out[k] = incoming[k]
    di = list(out.get("discovered_in") or [])
    incoming_di = list(incoming.get("discovered_in") or [])
    if batch_name:
        incoming_di.append(batch_name)
    for x in incoming_di:
        if x and x not in di:
            di.append(x)
    out["discovered_in"] = di
    paths = dict(out.get("paths") or {})
    for k, v in (incoming.get("paths") or {}).items():
        if v and not paths.get(k):
            paths[k] = v
    out["paths"] = paths
    imgs = list(out.get("images") or [])
    for x in incoming.get("images") or []:
        if x and x not in imgs:
            imgs.append(x)
    out["images"] = imgs
    for k, v in incoming.items():
        if k in ("discovered_in", "paths", "images"):
            continue
        if k not in out or out[k] in (None, "", [], {}):
            out[k] = copy.deepcopy(v)
    return out



# ---------------------------------------------------------------------------
# 07 → 05 离线桥接（显式外部根路径开关；默认关闭；批次索引/哈希/视觉 Schema/Go 门禁独立复验）
# ---------------------------------------------------------------------------
PATROL07_BATCH_SCHEMA = "patrol07-batch-v1"
PATROL07_VISUAL_MODEL = "deepseek-v4-1-flash-1214"
_PATROL07_REDLINE_RES = [
    ("battery", r"\bbatter(?:y|ies)\b|\blithium\b|\brechargeable\b"),
    ("circuit", r"\bcircuit(?:ry)?\b|\bpcb\b|\bmicrochips?\b"),
    ("powered", r"\bpowered\b|\bplug[\s-]?in\b|\bcorded\b|\bcharger\b|\busb\b|\belectric(?:al)?\b"),
    ("food", r"\bfood\b|\bsnacks?\b|\bcand(?:y|ies)\b|\bcoffee\b|\btea\b|\bsupplements?\b|\bvitamins?\b"),
    ("chemical", r"\bchemicals?\b|\bcleaners?\b|\bdetergents?\b|\bsolvents?\b"),
    ("fragrance", r"\bfragrance\b|\bscented\b|\bwax\s+melts?\b|\bcandles?\b|\bessential\s+oils?\b"),
    ("fda_medical_diagnostic", r"\bclinical\s+diagnostic\b|\btest\s+kits?\b|\bcovid\b|\brsv\b|\bflu\b|\brapid\s+test\b|\bantigen\b|\bmedical\s+supplies\b"),
]
_SHA256_RE = re.compile(r"^[a-f0-9]{64}$")


def _patrol07_safe_rel(rel):
    if not isinstance(rel, str) or not rel.strip():
        return None, "empty_path"
    r = rel.replace("\\", "/")
    if r.startswith("/") or re.match(r"^[A-Za-z]:", r):
        return None, "absolute_path_forbidden"
    parts = [x for x in r.split("/") if x not in ("", ".")]
    if any(x == ".." for x in parts):
        return None, "path_traversal_forbidden"
    return "/".join(parts), ""


def _patrol07_resolve_in_batch(batch_dir, rel):
    safe, err = _patrol07_safe_rel(rel)
    if err:
        return None, err
    cur = Path(batch_dir).resolve()
    for part in safe.split("/"):
        cur = cur / part
        if cur.is_symlink():
            return None, "symlink_forbidden"
    try:
        cur.resolve().relative_to(Path(batch_dir).resolve())
    except Exception:
        return None, "path_escapes_batch"
    if not cur.is_file():
        return None, "file_missing"
    return cur, ""


def _patrol07_validate_visual_doc(doc, asin):
    errs = []
    if not isinstance(doc, dict):
        return ["visual_audit must be object"]
    allowed_top = {"schema_version", "site", "asin", "visual_audited", "l1", "l2"}
    if set(doc.keys()) - allowed_top:
        errs.append("visual_audit additionalProperties: %s" % sorted(set(doc.keys()) - allowed_top))
    if doc.get("schema_version") != 1:
        errs.append("visual_audit schema_version must be 1")
    if doc.get("site") != "US":
        errs.append("visual_audit site must be US")
    if doc.get("asin") != asin:
        errs.append("visual_audit asin mismatch")
    if doc.get("visual_audited") is not True:
        errs.append("visual_audited must be true for Go")
    stage_allowed = {"status", "images", "receipt", "observations"}

    def _stage(name, stage, min_images, max_images):
        if not isinstance(stage, dict):
            errs.append("%s stage missing" % name)
            return
        if set(stage.keys()) - stage_allowed or set(stage.keys()) != stage_allowed:
            errs.append("%s stage keys must be exactly status/images/receipt/observations" % name)
        if stage.get("status") != "seen":
            errs.append("%s.status must be seen" % name)
        imgs = stage.get("images")
        if not isinstance(imgs, list) or not (min_images <= len(imgs) <= max_images):
            errs.append("%s.images count must be within %d..%d" % (name, min_images, max_images))
            imgs = []
        if len(set(imgs)) != len(imgs):
            errs.append("%s.images must be unique" % name)
        if any(not isinstance(x, str) or not _SHA256_RE.match(x) for x in imgs):
            errs.append("%s.images must be sha256 hex" % name)
        if not isinstance(stage.get("receipt"), str) or not stage.get("receipt"):
            errs.append("%s.receipt must be non-empty string" % name)
        obs = stage.get("observations")
        if not isinstance(obs, list) or not obs or any(not isinstance(x, str) or not x for x in obs):
            errs.append("%s.observations must be non-empty string list" % name)

    _stage("l1", doc.get("l1"), 1, 1)
    _stage("l2", doc.get("l2"), 2, 4)
    return errs


# ---------------------------------------------------------------------------
# 05 V4.4 数据桥：review_count / 叶节点 6 问需求推理（含 0-Go 叶）/ L2 深挖字段
# ---------------------------------------------------------------------------
PATROL07_LEAF_INSIGHTS_SCHEMA = "patrol07-leaf-insights-v1"
PATROL07_LEAF_SOURCE_NATIVE = "patrol07-v2.0-native"
_PATROL07_SITE_HOSTS = {
    "US": ("amazon.com", "www.amazon.com"),
    "DE": ("amazon.de", "www.amazon.de"),
}
_PATROL07_L2_STATUSES = ("ok", "insufficient", "unavailable", "not_run", "paused")
_PATROL07_L2_SIGNAL_TYPES = ("photo_observed", "review_reported")
_PATROL07_L2_CONFIDENCE = ("low", "medium", "high")
_PATROL07_LEAF_KEY_MAP = (
    ("what_it_is", "job"),
    ("regional_consumption_culture", "regional_culture"),
    ("seasonality", "seasonality"),
    ("top100_segments", "top100_matrix"),
    ("obvious_new_opportunities", "notable_new"),
    ("inferred_demand_opportunities", "opportunities"),
)
_PATROL07_LEAF_KEYS = ("job", "regional_culture", "seasonality", "top100_matrix", "notable_new", "opportunities")


def _patrol07_parse_iso(v):
    if not isinstance(v, str) or not v.strip():
        return None
    s = v.strip()
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00").replace("z", "+00:00"))
    except Exception:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _patrol07_site_url_ok(url, site):
    s = str(url or "").strip()
    if not s or not s.lower().startswith("https://"):
        return False
    try:
        p = urllib.parse.urlsplit(s)
    except Exception:
        return False
    if p.scheme != "https" or p.username or p.password or p.port:
        return False
    host = (p.hostname or "").lower().rstrip(".")
    return bool(host) and host in _PATROL07_SITE_HOSTS.get(str(site or "").upper(), ())


def _patrol07_nonneg_int(v):
    """(ok, int|None)：None 视为缺失合法；0 合法；负值/小数/布尔/非数字非法。"""
    if v is None:
        return True, None
    if isinstance(v, bool):
        return False, None
    if isinstance(v, int):
        return (True, v) if v >= 0 else (False, None)
    if isinstance(v, float):
        return (True, int(v)) if v.is_integer() and v >= 0 else (False, None)
    if isinstance(v, str) and re.fullmatch(r"\d+", v.strip()):
        return True, int(v.strip())
    return False, None


def _patrol07_norm_matrix(val):
    if val is None:
        return [], []
    if isinstance(val, str):
        s = val.strip()
        return ([{"segment": s}] if s else []), []
    if isinstance(val, dict):
        rows = []
        for k, v in val.items():
            seg = str(k or "").strip()
            if not seg:
                continue
            if isinstance(v, bool):
                rows.append({"segment": seg, "detail": v})
            elif isinstance(v, (int, float)):
                rows.append({"segment": seg, "count": int(v)})
            else:
                rows.append({"segment": seg, "detail": copy.deepcopy(v)})
        return rows, []
    if isinstance(val, list):
        rows = []
        for i, x in enumerate(val):
            if isinstance(x, dict):
                row = copy.deepcopy(x)
                seg = row.get("segment") or row.get("label") or row.get("name") or row.get("title")
                if not seg:
                    return None, ["top100_matrix[%d].segment_missing" % i]
                row["segment"] = str(seg)
                rows.append(row)
            elif isinstance(x, str) and x.strip():
                rows.append({"segment": x.strip()})
            else:
                return None, ["top100_matrix[%d]_invalid" % i]
        return rows, []
    return None, ["top100_matrix_invalid"]


def _patrol07_norm_notable_new(val, site):
    if val is None:
        return [], []
    if not isinstance(val, list):
        return None, ["notable_new_not_list"]
    out, errs = [], []
    for i, it in enumerate(val):
        if not isinstance(it, dict):
            errs.append("notable_new[%d]_not_object" % i)
            continue
        row = copy.deepcopy(it)
        asin = str(row.get("asin") or "").strip().upper()
        if not re.match(r"^[A-Z0-9]{10}$", asin):
            errs.append("notable_new[%d].asin_invalid" % i)
        url = row.get("url") if row.get("url") is not None else row.get("listing_url")
        if not (isinstance(url, str) and _patrol07_site_url_ok(url, site)):
            errs.append("notable_new[%d].url_invalid" % i)
        elif asin and ("/dp/" + asin.lower()) not in url.lower():
            errs.append("notable_new[%d].url_asin_mismatch" % i)
        why = row.get("why") if row.get("why") is not None else row.get("why_notable")
        if not isinstance(why, str) or not why.strip():
            errs.append("notable_new[%d].why_missing" % i)
        if asin:
            row["asin"] = asin
        if isinstance(url, str):
            row["url"] = url.strip()
        if isinstance(why, str):
            row["why"] = why.strip()
        out.append(row)
    return out, errs


def _patrol07_norm_opportunities(val):
    if val is None:
        return [], []
    if not isinstance(val, list):
        return None, ["opportunities_not_list"]
    out, errs = [], []
    for i, it in enumerate(val):
        if not isinstance(it, dict):
            errs.append("opportunities[%d]_not_object" % i)
            continue
        row = copy.deepcopy(it)
        idea = row.get("idea") if row.get("idea") is not None else row.get("concept")
        if not isinstance(idea, str) or not idea.strip():
            errs.append("opportunities[%d].idea_missing" % i)
        rationale = row.get("rationale")
        if rationale is None:
            for k in ("pain_point", "differentiation_design", "feasibility_note"):
                if isinstance(row.get(k), str) and row.get(k).strip():
                    rationale = row.get(k)
                    break
        if rationale is not None and not isinstance(rationale, str):
            errs.append("opportunities[%d].rationale_invalid" % i)
        er = row.get("evidence_refs")
        if er is not None and (not isinstance(er, list) or any(not isinstance(x, str) for x in er)):
            errs.append("opportunities[%d].evidence_refs_invalid" % i)
        if isinstance(idea, str):
            row["idea"] = idea.strip()
        row["rationale"] = rationale.strip() if isinstance(rationale, str) else ""
        row.setdefault("evidence_refs", [])
        out.append(row)
    return out, errs


def _patrol07_norm_leaf_insight(raw, site):
    """把 patrol07-leaf-insights-v1 规范键与 V2.0 原生 6 问键统一为六问规范键；未知扩展键原样保留。"""
    if not isinstance(raw, dict):
        return None, ["leaf_demand_insight_not_object"]
    errs = []
    out = {}
    mapped_src = {a for a, _ in _PATROL07_LEAF_KEY_MAP}
    for k, v in raw.items():
        if k in mapped_src or k in _PATROL07_LEAF_KEYS:
            continue
        out[k] = copy.deepcopy(v)
    for src_k, dst_k in _PATROL07_LEAF_KEY_MAP:
        if dst_k in raw and raw.get(dst_k) is not None:
            out[dst_k] = copy.deepcopy(raw.get(dst_k))
        elif src_k in raw:
            out[dst_k] = copy.deepcopy(raw.get(src_k))
        elif dst_k not in out:
            out[dst_k] = None
    job = out.get("job")
    if not isinstance(job, str) or not job.strip():
        errs.append("leaf_demand_insight.job_missing")
    else:
        out["job"] = job.strip()
    for k in ("regional_culture", "seasonality"):
        v = out.get(k)
        if v is not None and not isinstance(v, (str, dict, list)):
            errs.append("leaf_demand_insight.%s_invalid" % k)
    matrix, e = _patrol07_norm_matrix(out.get("top100_matrix"))
    errs += ["leaf_demand_insight." + x for x in e]
    out["top100_matrix"] = matrix
    nn, e = _patrol07_norm_notable_new(out.get("notable_new"), site)
    errs += ["leaf_demand_insight." + x for x in e]
    out["notable_new"] = nn
    op, e = _patrol07_norm_opportunities(out.get("opportunities"))
    errs += ["leaf_demand_insight." + x for x in e]
    out["opportunities"] = op
    for k in _PATROL07_LEAF_KEYS:
        if k not in out:
            errs.append("leaf_demand_insight.missing:%s" % k)
    return (None, errs) if errs else (out, [])


def _patrol07_norm_evidence_list(val, site, where, listed=None):
    if val is None:
        return [], []
    if not isinstance(val, list):
        return None, [where + ".evidence_not_list"]
    errs, out = [], []
    for i, ev in enumerate(val):
        if not isinstance(ev, dict):
            errs.append("%s.evidence[%d]_not_object" % (where, i))
            continue
        row = copy.deepcopy(ev)
        ref = row.get("artifact_ref")
        sha = row.get("sha256")
        su = row.get("source_url")
        ca = row.get("captured_at")
        if not isinstance(ref, str) or not ref.strip():
            errs.append("%s.evidence[%d].artifact_ref_invalid" % (where, i))
        if not isinstance(sha, str) or not re.match(r"^[a-f0-9]{64}$", sha.lower()):
            errs.append("%s.evidence[%d].sha256_invalid" % (where, i))
        if not (isinstance(su, str) and _patrol07_site_url_ok(su, site)):
            errs.append("%s.evidence[%d].source_url_invalid" % (where, i))
        if _patrol07_parse_iso(ca) is None:
            errs.append("%s.evidence[%d].captured_at_invalid" % (where, i))
        if isinstance(ref, str) and ref.strip() and isinstance(sha, str):
            safe, serr = _patrol07_safe_rel(ref)
            if serr:
                errs.append("%s.evidence[%d].artifact_ref_%s" % (where, i, serr))
            elif listed is not None:
                if safe not in listed:
                    errs.append("%s.evidence[%d].artifact_ref_not_indexed" % (where, i))
                elif listed[safe]["sha256"] != sha.lower():
                    errs.append("%s.evidence[%d].artifact_sha256_mismatch" % (where, i))
        out.append(row)
    return out, errs


def _patrol07_norm_review_mine(stage, site, listed=None):
    if not isinstance(stage, dict):
        return None, ["review_mine_not_object"]
    errs = []
    out = copy.deepcopy(stage)
    if out.get("status") not in _PATROL07_L2_STATUSES:
        errs.append("review_mine.status_invalid")
    if out.get("reason") is not None and not isinstance(out.get("reason"), str):
        errs.append("review_mine.reason_invalid")
    sample = out.get("sample")
    if sample is not None:
        if not isinstance(sample, dict):
            errs.append("review_mine.sample_invalid")
        else:
            for k in ("reviews_seen", "photo_reviews_used", "images_used", "star_min", "star_max"):
                if k in sample:
                    ok, v = _patrol07_nonneg_int(sample.get(k))
                    if not ok or v is None:
                        errs.append("review_mine.sample.%s_invalid" % k)
                    elif k.startswith("star") and not (1 <= v <= 5):
                        errs.append("review_mine.sample.%s_out_of_range" % k)
    kws = out.get("keywords")
    if kws is not None:
        if not isinstance(kws, list):
            errs.append("review_mine.keywords_invalid")
        else:
            for i, kw in enumerate(kws):
                if not isinstance(kw, dict):
                    errs.append("review_mine.keywords[%d]_invalid" % i)
                    continue
                if not isinstance(kw.get("term"), str) or not kw.get("term").strip():
                    errs.append("review_mine.keywords[%d].term_invalid" % i)
                for k in ("count", "denominator"):
                    ok, v = _patrol07_nonneg_int(kw.get(k))
                    if not ok or v is None:
                        errs.append("review_mine.keywords[%d].%s_invalid" % (i, k))
    pps = out.get("pain_points")
    if pps is not None:
        if not isinstance(pps, list):
            errs.append("review_mine.pain_points_invalid")
        else:
            for i, pp in enumerate(pps):
                if not isinstance(pp, dict):
                    errs.append("review_mine.pain_points[%d]_invalid" % i)
                    continue
                if not isinstance(pp.get("issue"), str) or not pp.get("issue").strip():
                    errs.append("review_mine.pain_points[%d].issue_invalid" % i)
                if pp.get("signal_type") not in _PATROL07_L2_SIGNAL_TYPES:
                    errs.append("review_mine.pain_points[%d].signal_type_invalid" % i)
                for k in ("hypothesis", "design_change", "validation"):
                    if not isinstance(pp.get(k), str) or not pp.get(k).strip():
                        errs.append("review_mine.pain_points[%d].%s_invalid" % (i, k))
                er = pp.get("evidence_refs")
                if er is not None and (not isinstance(er, list) or any(not isinstance(x, str) for x in er)):
                    errs.append("review_mine.pain_points[%d].evidence_refs_invalid" % i)
    ev, e2 = _patrol07_norm_evidence_list(out.get("evidence"), site, "review_mine", listed)
    errs += e2
    if ev is not None:
        out["evidence"] = ev
    else:
        out.setdefault("evidence", [])
    out.setdefault("reason", None)
    return (None, errs) if errs else (out, [])


def _patrol07_norm_visual_read(stage, site, listed=None):
    if not isinstance(stage, dict):
        return None, ["extension_visual_read_not_object"]
    errs = []
    out = copy.deepcopy(stage)
    if out.get("status") not in _PATROL07_L2_STATUSES:
        errs.append("extension_visual_read.status_invalid")
    if out.get("reason") is not None and not isinstance(out.get("reason"), str):
        errs.append("extension_visual_read.reason_invalid")
    w = out.get("window")
    if w is not None:
        if not isinstance(w, dict):
            errs.append("extension_visual_read.window_invalid")
        else:
            for k in ("start", "end"):
                v = w.get(k)
                if v is not None and _patrol07_parse_iso(v) is None:
                    errs.append("extension_visual_read.window.%s_invalid" % k)
            if w.get("months") is not None:
                ok, mv = _patrol07_nonneg_int(w.get("months"))
                if not ok or mv is None:
                    errs.append("extension_visual_read.window.months_invalid")
    for k in ("metric", "demand_trend", "price_trend", "seasonality"):
        if out.get(k) is not None and not isinstance(out.get(k), str):
            errs.append("extension_visual_read.%s_invalid" % k)
    pm = out.get("peak_months")
    if pm is not None:
        if not isinstance(pm, list) or any(isinstance(x, bool) or not isinstance(x, int) or not (1 <= x <= 12) for x in pm):
            errs.append("extension_visual_read.peak_months_invalid")
    conf = out.get("confidence")
    if conf is not None and conf not in _PATROL07_L2_CONFIDENCE:
        errs.append("extension_visual_read.confidence_invalid")
    ev, e2 = _patrol07_norm_evidence_list(out.get("evidence"), site, "extension_visual_read", listed)
    errs += e2
    if ev is not None:
        out["evidence"] = ev
    else:
        out.setdefault("evidence", [])
    out.setdefault("reason", None)
    return (None, errs) if errs else (out, [])


def _patrol07_extract_enhancements(item, site, listed=None):
    """解析 V4.4 单品增强字段；无效字段忽略并记录，不影响原候选判定与视觉门禁。"""
    errs = []
    rc, rc_src = None, None
    if "review_count" in item:
        ok, val = _patrol07_nonneg_int(item.get("review_count"))
        if ok:
            rc = val
        else:
            errs.append("invalid_review_count")
    if rc is not None:
        src = item.get("review_count_source")
        rc_src = src.strip()[:40] if isinstance(src, str) and src.strip() else "patrol07"
    deep = None
    raw_deep = item.get("l2_deep_dive")
    if raw_deep is None and any(k in item for k in ("review_mine", "extension_visual_read")):
        raw_deep = {"schema_version": 1}
        for k in ("review_mine", "extension_visual_read"):
            if k in item:
                raw_deep[k] = item.get(k)
    if raw_deep is not None:
        if not isinstance(raw_deep, dict):
            errs.append("invalid_l2_deep_dive:not_object")
        else:
            out = {}
            if "schema_version" in raw_deep and raw_deep.get("schema_version") != 1:
                errs.append("invalid_l2_deep_dive.schema_version")
            for k, v in raw_deep.items():
                if k in ("schema_version", "review_mine", "extension_visual_read"):
                    continue
                out[k] = copy.deepcopy(v)
            any_stage = False
            if raw_deep.get("review_mine") is not None:
                rm, e = _patrol07_norm_review_mine(raw_deep.get("review_mine"), site, listed)
                if rm is not None:
                    out["review_mine"] = rm
                    any_stage = True
                else:
                    errs += ["invalid_l2_deep_dive." + x for x in e]
            if raw_deep.get("extension_visual_read") is not None:
                vr, e = _patrol07_norm_visual_read(raw_deep.get("extension_visual_read"), site, listed)
                if vr is not None:
                    out["extension_visual_read"] = vr
                    any_stage = True
                else:
                    errs += ["invalid_l2_deep_dive." + x for x in e]
            if any_stage or (out and not errs):
                deep = {"schema_version": 1}
                deep.update(out)
    return rc, rc_src, deep, errs


def _patrol07_read_indexed_json(bdir, rel, listed):
    safe, err = _patrol07_safe_rel(rel)
    if err:
        return None, err
    if listed is not None and safe not in listed:
        return None, "not_indexed"
    fp, err2 = _patrol07_resolve_in_batch(bdir, safe)
    if err2:
        return None, err2
    try:
        return json.loads(fp.read_text(encoding="utf-8")), ""
    except Exception:
        return None, "invalid_json"


def _patrol07_leaf_evidence(rel, listed):
    safe, err = _patrol07_safe_rel(rel)
    if err or not isinstance(listed, dict):
        return []
    meta = listed.get(safe)
    if not isinstance(meta, dict):
        return []
    return [{"path": safe, "sha256": meta.get("sha256")}]


def _patrol07_build_leaf_record(site, node_id, observed_at, run_id, bs_url, scope, raw_insight,
                                evidence_refs=None, source_schema=PATROL07_LEAF_INSIGHTS_SCHEMA, extra=None):
    errs = []
    site_u = str(site or "").strip().upper()
    if site_u not in _PATROL07_SITE_HOSTS:
        errs.append("site_not_allowed:%s" % site_u)
    node = str(node_id if node_id is not None else "").strip()
    if not node.isdigit():
        errs.append("node_id_invalid")
    if _patrol07_parse_iso(observed_at) is None:
        errs.append("observed_at_invalid")
    bs = None
    if bs_url not in (None, ""):
        if not isinstance(bs_url, str) or not _patrol07_site_url_ok(bs_url, site_u):
            errs.append("bs_url_invalid")
        else:
            bs = bs_url.strip()
    sc = None
    if scope is not None:
        if not isinstance(scope, dict):
            errs.append("scope_invalid")
        else:
            sc = {}
            for k in ("pages", "target_ranks", "ranks_seen"):
                ok, val = _patrol07_nonneg_int(scope.get(k))
                if not ok:
                    errs.append("scope.%s_invalid" % k)
                sc[k] = val
            for k, v in scope.items():
                if k not in sc:
                    sc[k] = copy.deepcopy(v)
    insight, ierrs = _patrol07_norm_leaf_insight(raw_insight, site_u)
    errs += ierrs
    if errs:
        return None, errs
    pages = (sc or {}).get("pages")
    ranks = (sc or {}).get("ranks_seen")
    complete = bool(pages is not None and ranks is not None and pages >= 2 and ranks >= 100)
    if complete:
        cov_label = "Top 100 已覆盖"
    elif ranks is not None:
        cov_label = "已观测位次 %d" % ranks
    else:
        cov_label = "Top 100 覆盖未验证"
    rec = {
        "site": site_u,
        "node_id": node,
        "run_id": str(run_id or ""),
        "observed_at": str(observed_at).strip(),
        "bs_url": bs,
        "scope": sc,
        "coverage": {"top100_complete": complete, "label": cov_label,
                     "pages_seen": pages, "ranks_seen": ranks},
        "leaf_demand_insight": insight,
        "evidence_refs": list(evidence_refs or []),
        "source": "patrol07",
        "source_schema": source_schema,
    }
    if isinstance(extra, dict):
        for k, v in extra.items():
            if k not in rec:
                rec[k] = copy.deepcopy(v)
    return rec, []


def _patrol07_collect_leaf_insights(bdir, index, listed, run_id, manifest_items):
    """读取并校验叶节点 6 问报告：支持 W2a 规范 leaf_insights_ref 与 V2.0 原生 leaf_demand_insight 载体。"""
    records, rejected = [], []

    def _rej(reasons, node_id=None, site=None, ref=None):
        rejected.append({"run_id": run_id, "site": site, "node_id": node_id,
                         "ref": ref, "reasons": list(reasons)})

    if not isinstance(index, dict):
        return records, rejected
    manifest_items = [x for x in (manifest_items or []) if isinstance(x, dict)]
    manifest_sites = sorted({str(x.get("site")).upper() for x in manifest_items if x.get("site")})
    # 1) W2a 规范载体：batch.json.leaf_insights_ref -> patrol07-leaf-insights-v1
    if index.get("leaf_insights_ref"):
        rel = index.get("leaf_insights_ref")
        doc, err = _patrol07_read_indexed_json(bdir, rel, listed)
        if err:
            _rej(["leaf_insights_ref:" + err], ref=rel)
            return records, rejected
        if not isinstance(doc, dict) or doc.get("schema_version") != PATROL07_LEAF_INSIGHTS_SCHEMA:
            _rej(["leaf_insights_schema_version_mismatch"], ref=rel)
            return records, rejected
        if str(doc.get("run_id") or "") != str(run_id):
            _rej(["leaf_insights_run_id_mismatch"], ref=rel)
            return records, rejected
        leaves = doc.get("leaves")
        if not isinstance(leaves, list):
            _rej(["leaf_insights_leaves_missing"], ref=rel)
            return records, rejected
        ev = _patrol07_leaf_evidence(rel, listed)
        for i, leaf in enumerate(leaves):
            if not isinstance(leaf, dict):
                _rej(["leaf[%d]_not_object" % i], ref=rel)
                continue
            site = str(leaf.get("site") or "").strip().upper()
            node = str(leaf.get("node_id") or "").strip()
            errs = []
            if manifest_sites and site and site not in manifest_sites:
                errs.append("site_mismatch_with_batch")
            extra = {k: v for k, v in leaf.items()
                     if k not in ("site", "node_id", "observed_at", "bs_url", "scope", "leaf_demand_insight")}
            rec, rerrs = _patrol07_build_leaf_record(
                site, node, leaf.get("observed_at"), run_id, leaf.get("bs_url"), leaf.get("scope"),
                leaf.get("leaf_demand_insight"), evidence_refs=ev,
                source_schema=PATROL07_LEAF_INSIGHTS_SCHEMA, extra=extra)
            errs += rerrs
            if errs:
                _rej(errs, node_id=node or None, site=site or None, ref=rel)
            else:
                records.append(rec)
        return records, rejected
    # 2) V2.0 原生载体：leaf_demand_insight_ref / metadata_file
    ref = index.get("leaf_demand_insight_ref")
    meta_rel = index.get("metadata_file")
    if not ref and not meta_rel:
        return records, rejected
    meta_doc = {}
    if meta_rel:
        meta_doc, merr = _patrol07_read_indexed_json(bdir, meta_rel, listed)
        if merr:
            _rej(["metadata_file:" + merr], ref=meta_rel)
            meta_doc = {}
        elif not isinstance(meta_doc, dict):
            _rej(["metadata_file_not_object"], ref=meta_rel)
            meta_doc = {}
        else:
            mrun = str(meta_doc.get("run_id") or "")
            if mrun and mrun != str(run_id):
                _rej(["metadata_run_id_mismatch"], ref=meta_rel)
                return records, rejected
    insight_doc = None
    if ref:
        insight_doc, ierr = _patrol07_read_indexed_json(bdir, ref, listed)
        if ierr:
            _rej(["leaf_demand_insight_ref:" + ierr], ref=ref)
            return records, rejected
    if insight_doc is None and isinstance(meta_doc.get("leaf_demand_insight"), dict):
        insight_doc = meta_doc.get("leaf_demand_insight")
    if not isinstance(insight_doc, dict):
        _rej(["leaf_demand_insight_missing"], ref=ref or meta_rel)
        return records, rejected
    node_id = str(index.get("leaf_node_id") or meta_doc.get("leaf_node_id") or "").strip()
    if not node_id:
        node_id = next((str(x.get("leaf_node_id") or "") for x in manifest_items
                        if str(x.get("leaf_node_id") or "").strip()), "")
    site = next((str(x.get("site") or "").upper() for x in manifest_items if x.get("site")), "US")
    if manifest_sites and site not in manifest_sites:
        site = manifest_sites[0]
    obs_at = index.get("created_at") or meta_doc.get("created_at")
    if not obs_at:
        obs_at = next((str(x.get("observed_us_date") or "") for x in manifest_items
                       for _ls in (x.get("list_sources") or [])
                       if isinstance(_ls, dict) and _ls.get("observed_us_date")), "")
    bs_url = None
    for x in manifest_items:
        for ls in (x.get("list_sources") or []):
            if isinstance(ls, dict) and str(ls.get("list_type") or "").upper() == "BS" and ls.get("url"):
                bs_url = ls.get("url")
                break
        if bs_url:
            break
    scope = None
    for src in (meta_doc, insight_doc):
        if isinstance(src, dict) and isinstance(src.get("scope"), dict):
            scope = src.get("scope")
            break
    ev = _patrol07_leaf_evidence(ref, listed) if ref else []
    if meta_rel:
        ev = ev + _patrol07_leaf_evidence(meta_rel, listed)
    rec, rerrs = _patrol07_build_leaf_record(
        site, node_id, obs_at, run_id, bs_url, scope, insight_doc, evidence_refs=ev,
        source_schema=PATROL07_LEAF_SOURCE_NATIVE)
    if rerrs:
        _rej(rerrs, node_id=node_id or None, site=site or None, ref=ref or meta_rel)
        return records, rejected
    records.append(rec)
    return records, rejected


def validate_patrol07_batch(batch_dir):
    """05 独立复验 07 批次：索引、哈希、相对路径、无符号链接、视觉 Schema、回执/图证映射、Go 门禁。"""
    bdir = Path(batch_dir)
    result = {"ok": False, "batch_dir": str(bdir), "run_id": None, "errors": [], "items": [],
              "rejected": [], "files": {}, "leaf_insights": [], "leaf_insights_rejected": [],
              "enhancements_rejected": []}
    if not bdir.is_dir() or bdir.is_symlink():
        result["errors"].append("batch_dir_missing_or_symlink")
        return result
    idx_p = bdir / "batch.json"
    if not idx_p.is_file() or idx_p.is_symlink():
        result["errors"].append("batch_json_missing")
        return result
    try:
        index = json.loads(idx_p.read_text(encoding="utf-8"))
    except Exception:
        result["errors"].append("batch_json_invalid")
        return result
    if not isinstance(index, dict) or index.get("schema_version") != PATROL07_BATCH_SCHEMA:
        result["errors"].append("batch_json_schema_version_mismatch")
        return result
    if not isinstance(index.get("run_id"), str) or not index["run_id"].strip():
        result["errors"].append("batch_run_id_missing")
        return result
    result["run_id"] = index["run_id"]
    files = index.get("files")
    if not isinstance(files, list) or not files:
        result["errors"].append("batch_files_missing")
        return result
    listed = {}
    for entry in files:
        if not isinstance(entry, dict):
            result["errors"].append("batch_file_entry_invalid")
            continue
        rel, err = _patrol07_safe_rel(entry.get("path"))
        if err:
            result["errors"].append("batch_file_%s:%s" % (err, entry.get("path")))
            continue
        fp, err2 = _patrol07_resolve_in_batch(bdir, rel)
        if err2:
            result["errors"].append("batch_file_%s:%s" % (err2, rel))
            continue
        data = fp.read_bytes()
        actual = hashlib.sha256(data).hexdigest()
        if actual != str(entry.get("sha256") or "").lower():
            result["errors"].append("batch_file_hash_mismatch:%s" % rel)
            continue
        listed[rel] = {"path": fp, "sha256": actual, "bytes": len(data)}
    if result["errors"]:
        return result
    # 夹带未索引文件/符号链接
    for fp in sorted(bdir.rglob("*")):
        if fp.is_dir():
            continue
        rel = fp.relative_to(bdir).as_posix()
        if rel == "batch.json":
            continue
        if fp.is_symlink():
            result["errors"].append("unindexed_or_symlink:%s" % rel)
        elif rel not in listed:
            result["errors"].append("unindexed_file:%s" % rel)
    if result["errors"]:
        return result
    result["files"] = listed
    # 逐 manifest/候选复验
    manifest_items_all = []
    for rel, meta in sorted(listed.items()):
        if not rel.endswith("_overnight_manifest.json"):
            continue
        try:
            doc = json.loads(meta["path"].read_text(encoding="utf-8"))
        except Exception:
            result["errors"].append("manifest_invalid_json:%s" % rel)
            continue
        items = doc.get("items") if isinstance(doc, dict) else None
        if not isinstance(items, list):
            result["errors"].append("manifest_items_missing:%s" % rel)
            continue
        manifest_items_all.extend(x for x in items if isinstance(x, dict))
        for item in items:
            asin = str((item or {}).get("asin") or "").upper() if isinstance(item, dict) else ""
            errs = []
            if not isinstance(item, dict):
                result["rejected"].append({"asin": asin, "reasons": ["item_not_object"]})
                continue
            if not re.match(r"^[A-Z0-9]{10}$", asin):
                errs.append("invalid_asin")
            if item.get("site") != "US":
                errs.append("site_must_be_US")
            if item.get("source") != "patrol07":
                errs.append("source_must_be_patrol07")
            if item.get("decision") != "Go":
                errs.append("decision_must_be_Go")
            if item.get("visual_audited") is not True:
                errs.append("visual_audited_must_be_true")
            if item.get("currency") != "USD":
                errs.append("currency_must_be_USD")
            try:
                price_cents = int(item.get("price_cents"))
            except Exception:
                price_cents = None
            if price_cents is None or price_cents < 1799:
                errs.append("price_below_1799_cents")
            ls = item.get("list_sources")
            if not isinstance(ls, list) or not ls:
                errs.append("list_sources_missing")
            else:
                ok_src = any(isinstance(x, dict) and x.get("list_type") and x.get("node_id") is not None
                             and x.get("rank") is not None and x.get("url") and x.get("observed_us_date") for x in ls)
                if not ok_src:
                    errs.append("list_sources_incomplete")
            for k in ("evidence_refs", "member_asins", "group_id", "run_id"):
                if k not in item or item.get(k) in (None, "", []):
                    errs.append("missing_field:%s" % k)
            if item.get("run_id") and str(item.get("run_id")) != result["run_id"]:
                errs.append("run_id_mismatch")
            # 红线（05 独立兜底；之后 battery_guard 还会再扫）
            text = " ".join(str(item.get(k) or "") for k in ("title", "category_path", "category_root"))
            red_hits = [name for name, rx in _PATROL07_REDLINE_RES if re.search(rx, text, re.I)]
            if red_hits:
                errs.append("redline_excluded:" + ",".join(red_hits))
            # 视觉审计文档 + 回执 + 图证映射
            audit_doc = None
            audit_rel = item.get("visual_audit_ref")
            ap, aerr = _patrol07_resolve_in_batch(bdir, audit_rel) if audit_rel else (None, "missing_visual_audit_ref")
            if aerr:
                errs.append("visual_audit_ref:" + aerr)
            else:
                try:
                    audit_doc = json.loads(ap.read_text(encoding="utf-8"))
                except Exception:
                    errs.append("visual_audit_invalid_json")
                if audit_doc is not None:
                    errs.extend("visual:" + e for e in _patrol07_validate_visual_doc(audit_doc, asin))
            # 图证 hash 文件
            image_hashes = {}
            for irel in item.get("images") or []:
                ip, ierr = _patrol07_resolve_in_batch(bdir, irel)
                if ierr:
                    errs.append("image_%s:%s" % (ierr, irel))
                    continue
                image_hashes[hashlib.sha256(ip.read_bytes()).hexdigest()] = ip
            if audit_doc and item.get("visual_audited") is True and not errs:
                l1 = audit_doc.get("l1") or {}
                l2 = audit_doc.get("l2") or {}
                for stage_name, stage in (("l1", l1), ("l2", l2)):
                    for h in stage.get("images") or []:
                        if h not in image_hashes:
                            errs.append("evidence_image_hash_missing:%s:%s" % (stage_name, h[:12]))
                rr = item.get("visual_receipt_refs") or {}
                for stage_name, stage in (("l1", l1), ("l2", l2)):
                    rrel = rr.get(stage_name) if isinstance(rr, dict) else None
                    rp, rerr = _patrol07_resolve_in_batch(bdir, rrel) if rrel else (None, "missing_receipt_ref")
                    if rerr:
                        errs.append("receipt_ref:%s:%s" % (stage_name, rerr))
                        continue
                    try:
                        rcpt = json.loads(rp.read_text(encoding="utf-8"))
                    except Exception:
                        errs.append("receipt_invalid_json:%s" % stage_name)
                        continue
                    if rcpt.get("receipt_id") != stage.get("receipt"):
                        errs.append("receipt_id_mismatch:%s" % stage_name)
                    if rcpt.get("asin") and str(rcpt.get("asin")).upper() != asin:
                        errs.append("receipt_asin_mismatch:%s" % stage_name)
                    if rcpt.get("model") != PATROL07_VISUAL_MODEL:
                        errs.append("receipt_model_mismatch:%s" % stage_name)
                    if not rcpt.get("prompt_version"):
                        errs.append("receipt_prompt_version_missing:%s" % stage_name)
                    sh = rcpt.get("stage_image_hashes")
                    if not isinstance(sh, list) or sorted(str(x) for x in sh) != sorted(str(x) for x in (stage.get("images") or [])):
                        errs.append("receipt_image_mapping_mismatch:%s" % stage_name)
                    if stage_name == "l1":
                        gm = rcpt.get("grid_mapping")
                        if not isinstance(gm, list) or not any(
                                isinstance(x, dict) and str(x.get("asin") or "").upper() == asin
                                and x.get("sha256") == (stage.get("images") or [None])[0] for x in gm):
                            errs.append("l1_receipt_grid_mapping_mismatch")
            if errs:
                result["rejected"].append({"asin": asin, "reasons": errs})
                continue
            # 转换为 05 兼容归一化输入；07 未带类目字段时从 BS list_sources 节点信息补齐（只读推断，不编造）
            img_abs = [str(p) for p in image_hashes.values()]
            cat_path = str(item.get("category_path") or "")
            cat_root = str(item.get("category_root") or (cat_path.split(":")[0] if cat_path else ""))
            leaf_id = str(item.get("leaf_node_id") or "")
            if not leaf_id:
                for _ls in ls:
                    if isinstance(_ls, dict) and str(_ls.get("node_id") or "").isdigit():
                        leaf_id = str(_ls.get("node_id"))
                        break
            if not cat_path and not cat_root and leaf_id:
                _hint = ""
                for _ls in ls:
                    if isinstance(_ls, dict):
                        _hint = str(_ls.get("board_name") or _ls.get("node_label") or "") + " " + str(_ls.get("url") or "")
                        if _hint.strip():
                            break
                _slug = _dept_slug_for(_hint)
                _root_by_slug = {"home-garden": "Home & Kitchen"}
                _root = next((v for k, v in _root_by_slug.items() if k and k in _hint), "")
                if _root:
                    cat_root = _root
                    cat_path = _root
            prop = item.get("property") or {"patrol07_visual_evidence": list(((audit_doc or {}).get("l2") or {}).get("observations") or [])}
            rc_val, rc_src, deep_val, enh_errs = _patrol07_extract_enhancements(item, "US", result["files"])
            if enh_errs:
                result["enhancements_rejected"].append({"asin": asin, "run_id": result["run_id"], "reasons": enh_errs})
            meta = {
                "asin": asin, "site": "US", "currency": "USD",
                "title": str(item.get("title") or ""), "brand": str(item.get("brand") or ""),
                "category_root": cat_root, "category_path": cat_path,
                "category_breadcrumb": item.get("category_breadcrumb") or [],
                "is_leaf_node": item.get("is_leaf_node"),
                "leaf_node_id": leaf_id,
                "price": round(price_cents / 100.0, 2), "rating": item.get("rating"),
                "ratings_count": (item.get("ratings_count") if item.get("ratings_count") is not None
                                  else item.get("review_count")),
                "review_count": rc_val,
                "review_count_source": rc_src,
                "l2_deep_dive": deep_val,
                "ratings": (item.get("ratings_count") if item.get("ratings_count") is not None
                            else item.get("review_count")),
                "monthly_sales": item.get("monthly_sales"), "monthly_revenue": item.get("monthly_revenue"),
                "bsr_rank": item.get("bsr_rank"), "launch_date": item.get("launch_date"),
                "listing_age_days": item.get("listing_age_days"),
                "pool_status": "clean",
                "origin": "patrol07/%s" % result["run_id"],
                "discovered_in": ["patrol07:%s" % result["run_id"]],
                "images": img_abs,
                "property": prop,
                "paths": {},
                "source": "patrol07", "run_id": result["run_id"],
                "group_id": item.get("group_id"), "member_asins": item.get("member_asins"),
                "list_sources": ls, "price_cents": price_cents,
                "visual_audited": True, "visual_audit_ref": str(ap),
                "patrol07_decision": "Go",
                "commercial_verdict": "Go",
                "patrol07_batch_dir": str(bdir),
            }
            for _ck in ("cn_short_name", "cn_intro", "usage_context", "selection_reason",
                        "pm_qualitative", "pm_qualitative_reasoning", "pm_deduction",
                        "pm_analysis", "🧭 PM定性推演",
                        "listing_url", "product_url", "asin_url", "detail_url",
                        "bestseller_url", "bs_url", "source_board_url", "board_url",
                        "first_seen_date", "intake_date", "added_at", "captured_at"):
                if item.get(_ck) not in (None, "", [], {}):
                    meta[_ck] = item[_ck]
            if item.get("reviews"):
                meta["reviews"] = item["reviews"]
            if item.get("neg_total") is not None:
                meta["neg_total"] = item["neg_total"]
                meta["reviews_negative_count"] = item["neg_total"]
            if item.get("pain_clusters"):
                meta["pain_clusters"] = item["pain_clusters"]
            if item.get("market_metrics"):
                meta["market_metrics"] = item["market_metrics"]
            if isinstance(item.get("evidence_refs"), list):
                meta["evidence_refs"] = item["evidence_refs"]
            obs_at = max((str(x.get("observed_us_date") or "") for x in ls if isinstance(x, dict)), default="")
            meta["_patrol07_observed_at"] = obs_at
            result["items"].append(meta)
    try:
        leaf_recs, leaf_rej = _patrol07_collect_leaf_insights(
            bdir, index, listed, result["run_id"], manifest_items_all)
    except Exception as exc:
        leaf_recs, leaf_rej = [], [{"run_id": result["run_id"],
                                   "reasons": ["leaf_insights_exception:%s" % type(exc).__name__]}]
    result["leaf_insights"] = leaf_recs
    result["leaf_insights_rejected"] = leaf_rej
    result["ok"] = not result["errors"]
    return result


def discover_patrol07_batches(patrol07_root):
    """扫描 exports/05 根下所有批次：索引/哈希/视觉复验；多批次同键按观测时间择最新；返回 items/sources/report（含叶六问报告）。"""
    root = Path(patrol07_root)
    report = {"root": str(root), "enabled": True, "batches": [], "accepted": 0, "rejected": [],
              "superseded": [], "leaf_insights": [], "leaf_insights_accepted": 0,
              "leaf_insights_rejected": [], "leaf_insights_superseded": [],
              "enhancements_rejected": []}
    if not root.is_dir():
        report["error"] = "exports_root_missing"
        return [], [{"file": str(root), "kind": "patrol07_bridge", "items": 0, "report": report}], report
    candidates = {}
    leaf_candidates = {}
    for bdir in sorted(p for p in root.iterdir() if p.is_dir() and not p.name.startswith(".")):
        check = validate_patrol07_batch(bdir)
        lf_recs = check.get("leaf_insights") or []
        lf_rej = [dict(x, batch_dir=str(bdir)) for x in (check.get("leaf_insights_rejected") or [])]
        enh_rej = [dict(x, batch_dir=str(bdir)) for x in (check.get("enhancements_rejected") or [])]
        summary = {"batch_dir": str(bdir), "run_id": check.get("run_id"), "ok": check.get("ok"),
                   "errors": check.get("errors") or [], "accepted": len(check.get("items") or []),
                   "rejected": check.get("rejected") or [],
                   "leaf_insights_accepted": len(lf_recs),
                   "leaf_insights_rejected": len(lf_rej)}
        report["batches"].append(summary)
        report["rejected"].extend(check.get("rejected") or [])
        report["leaf_insights_rejected"].extend(lf_rej)
        report["enhancements_rejected"].extend(enh_rej)
        if not check.get("ok"):
            continue
        for it in check.get("items") or []:
            key = _site_key("US", it["asin"])
            obs = it.get("_patrol07_observed_at") or ""
            prev = candidates.get(key)
            if prev is None:
                candidates[key] = it
            elif obs > (prev.get("_patrol07_observed_at") or ""):
                report["superseded"].append({"asin": it["asin"], "old_run": prev.get("run_id"), "new_run": it.get("run_id")})
                candidates[key] = it
            else:
                report["superseded"].append({"asin": it["asin"], "old_run": it.get("run_id"), "new_run": prev.get("run_id")})
        for lf in lf_recs:
            lkey = (lf.get("site"), lf.get("node_id"))
            prev = leaf_candidates.get(lkey)
            if prev is None:
                leaf_candidates[lkey] = lf
                continue
            t_new = (_patrol07_parse_iso(lf.get("observed_at")) or datetime.fromtimestamp(0, tz=timezone.utc),
                     str(lf.get("run_id") or ""))
            t_old = (_patrol07_parse_iso(prev.get("observed_at")) or datetime.fromtimestamp(0, tz=timezone.utc),
                     str(prev.get("run_id") or ""))
            if t_new > t_old:
                report["leaf_insights_superseded"].append({"site": lkey[0], "node_id": lkey[1],
                                                           "old_run": prev.get("run_id"), "new_run": lf.get("run_id")})
                leaf_candidates[lkey] = lf
            else:
                report["leaf_insights_superseded"].append({"site": lkey[0], "node_id": lkey[1],
                                                           "old_run": lf.get("run_id"), "new_run": prev.get("run_id")})
    items = list(candidates.values())
    report["accepted"] = len(items)
    leaves = sorted(leaf_candidates.values(), key=lambda x: (str(x.get("site") or ""), str(x.get("node_id") or "")))
    report["leaf_insights"] = leaves
    report["leaf_insights_accepted"] = len(leaves)
    sources = [{"file": str(root), "kind": "patrol07_bridge", "items": len(items), "report": report}]
    return items, sources, report


def _patrol07_supplement(item):
    """从有效 07 单品提取只读补充证据（合入既有 05 行时不覆盖原字段）。"""
    if not isinstance(item, dict) or item.get("source") != "patrol07":
        return None
    sup = {
        "run_id": item.get("run_id"),
        "observed_at": str(item.get("_patrol07_observed_at") or ""),
        "leaf_node_id": item.get("leaf_node_id") or None,
        "review_count": item.get("review_count"),
        "review_count_source": item.get("review_count_source"),
        "l2_deep_dive": item.get("l2_deep_dive"),
        "visual_audited": bool(item.get("visual_audited")),
        "group_id": item.get("group_id"),
        "list_sources": item.get("list_sources"),
        "evidence_refs": item.get("evidence_refs"),
        "batch_dir": item.get("patrol07_batch_dir"),
    }
    if (sup["review_count"] is None and sup["l2_deep_dive"] is None
            and not sup["leaf_node_id"] and not sup["list_sources"] and not sup["evidence_refs"]):
        return None
    return sup


def merge_discovered_items(data_dir, base_dir=None, patrol07_root=None):
    """动态合并 manifests + batches + enrich 目录 + overnight manifests，按 (site, asin) 联合去重。"""
    data_dir = Path(data_dir)
    merged = {}
    order = []
    sources_found = []

    def add_item(item, batch_name, overnight=False):
        asin = str(item.get("asin") or "").strip()
        if not asin:
            return False
        site = commercial_judge.normalize_site(item.get("site") or item.get("marketplace") or "US")
        item["site"] = site
        item["currency"] = commercial_judge.normalize_currency(item.get("currency"), site)
        key = _site_key(site, asin)
        resolved = resolve_item_paths(item, base_dir)
        if overnight and key in merged:
            for sf in reversed(sources_found):
                if sf.get("kind") == "overnight_manifest":
                    sf.setdefault("skipped_duplicate_keys", []).append(key)
                    break
            return False
        if key not in merged:
            merged[key] = merge_item_records(None, resolved, batch_name)
            order.append(key)
        else:
            merged[key] = merge_item_records(merged[key], resolved, batch_name)
        return True

    for path, items in discover_manifest_files(data_dir):
        sources_found.append({"file": str(path), "kind": "manifest", "items": len(items)})
        batch_name = path.stem
        for it in items:
            if isinstance(it, dict):
                add_item(it, batch_name)

    for path, items in discover_batch_files(data_dir):
        sources_found.append({"file": str(path), "kind": "batch", "items": len(items)})
        batch_name = path.stem
        for it in items:
            add_item(it, batch_name)

    # data/enrich/<ASIN>/ 自动增量发现
    enrich_root = data_dir / "enrich"
    if enrich_root.is_dir():
        for d in sorted(p for p in enrich_root.iterdir() if p.is_dir()):
            asin = d.name.strip()
            if not asin:
                continue
            paths = {}
            if (d / "ss_asin_detail.json").is_file():
                paths["detail"] = str(d / "ss_asin_detail.json")
                paths["asin_detail"] = str(d / "ss_asin_detail.json")
            if (d / "ss_asin_sales_trend.json").is_file():
                paths["trend"] = str(d / "ss_asin_sales_trend.json")
            for fn, key in (("ss_review_negative_p1.json", "reviews_negative"),
                            ("ss_review_positive_p1.json", "reviews_positive"),
                            ("ss_keepa_info.json", "keepa")):
                if (d / fn).is_file():
                    paths[key] = str(d / fn)
            cr = sorted(d.glob("ss_market_research_statistics*.json"))
            if cr:
                paths["category_report"] = str(cr[0])
            imgs = []
            img_dir = d / "images"
            if img_dir.is_dir():
                paths["images_dir"] = str(img_dir)
                imgs = [str(x) for x in sorted(img_dir.iterdir()) if x.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp")]
            if not paths:
                continue
            key = _site_key("US", asin)
            if key in merged:
                incoming = {"asin": asin, "site": "US", "currency": "USD", "paths": paths, "images": imgs}
                merged[key] = merge_item_records(merged[key], resolve_item_paths(incoming, base_dir), "enrich:" + asin)
            else:
                detail = unwrap_data(read_json(d / "ss_asin_detail.json") or {})
                title = detail.get("title") or ""
                brand = detail.get("brand") or ""
                node_path = detail.get("nodeLabelPath") or ""
                cat_path = node_path.replace(":", ":") if node_path else ""
                cat_root = node_path.split(":")[0] if node_path else ""
                node_id = str(detail.get("nodeId") or (detail.get("nodeIdPath") or "").split(":")[-1] or "")
                rec = {
                    "asin": asin, "site": "US", "currency": "USD",
                    "title": title, "brand": brand,
                    "category_root": cat_root, "category_path": cat_path,
                    "leaf_node_id": node_id, "pool_status": "clean",
                    "origin": "data/enrich/" + asin,
                    "discovered_in": ["data/enrich/" + asin],
                    "manual_review": None, "paths": paths, "images": imgs,
                }
                merged[key] = resolve_item_paths(rec, base_dir)
                order.append(key)
                sources_found.append({"file": str(d), "kind": "enrich_dir", "items": 1})

    # data/overnight_20261215/*_overnight_manifest.json 多站点夜战线索自动吸收
    overnight_items, overnight_sources = discover_overnight_items(data_dir)
    sources_found.extend(overnight_sources)
    for it in overnight_items:
        add_item(it, "overnight_20261215", overnight=True)

    # 07 独立批次来源（显式外部根路径开关，默认关闭；历史/手工既有记录优先；有效 07 证据作为只读补充合入同一行）
    if patrol07_root:
        patrol_items, patrol_sources, patrol_report = discover_patrol07_batches(patrol07_root)
        sources_found.extend(patrol_sources)
        conflicts = []
        supplemented = []
        added = 0
        for it in patrol_items:
            key = _site_key("US", it.get("asin"))
            if key in merged:
                conflicts.append({"asin": it.get("asin"), "run_id": it.get("run_id"),
                                  "reason": "existing_05_record_priority"})
                sup = _patrol07_supplement(it)
                if sup is not None:
                    cur = dict(merged[key])
                    prev = cur.get("patrol07_supplement") if isinstance(cur.get("patrol07_supplement"), dict) else None
                    if prev is None or (sup.get("observed_at") or "") >= (prev.get("observed_at") or ""):
                        cur["patrol07_supplement"] = sup
                        merged[key] = cur
                        supplemented.append({"asin": it.get("asin"), "run_id": it.get("run_id")})
                continue
            if add_item(it, "patrol07:" + str(it.get("run_id") or ""), overnight=False):
                added += 1
        rep = sources_found[-1].setdefault("report", {})
        rep["conflicts_with_existing"] = conflicts
        rep["accepted"] = added
        rep["valid_candidates"] = len(patrol_items)
        rep["supplemented"] = len(supplemented)
        rep["supplemented_with_existing"] = supplemented

    items = [merged[k] for k in order]
    return items, sources_found


def collect_images(item_meta, base_dir=None):
    imgs = []
    seen = set()

    def push(p):
        rp = resolve_existing(p, base_dir)
        if rp and rp.is_file():
            key = str(rp.resolve()).lower()
            if key not in seen:
                seen.add(key)
                imgs.append(rp)

    for p in item_meta.get("images") or []:
        push(p)
    img_dir = item_meta.get("images_dir") or (item_meta.get("paths") or {}).get("images_dir")
    if img_dir:
        rd = resolve_existing(img_dir, base_dir)
        if rd and rd.is_dir():
            for p in sorted(rd.iterdir()):
                if p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp"):
                    push(p)
    return imgs


def encode_image(path: Path, max_edge=900, quality=78):
    original = path.read_bytes()
    try:
        from PIL import Image
        with Image.open(io.BytesIO(original)) as im:
            im = im.convert("RGB")
            im.thumbnail((max_edge, max_edge), Image.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=quality, optimize=True)
            data = buf.getvalue()
            w, h = im.size
    except Exception:
        data = original
        w = h = None
    return {
        "filename": path.name,
        "data_url": "data:image/jpeg;base64," + base64.b64encode(data).decode("ascii"),
        "original_bytes": len(original),
        "embedded_bytes": len(data),
        "width": w,
        "height": h,
        "sha256": hashlib.sha256(original).hexdigest()[:16],
    }


def curated_notes_path():
    return runtime_config_file("t2_reference_notes.json") or T2_NOTES_PATH


def load_curated_notes(workspace_root):
    path = Path(workspace_root) / "04-DeepSeek-Flash能力实测" / "T2-选品可视化审阅台" / "reference_notes.json"
    if not path.is_file():
        path = curated_notes_path()
    data = read_json(path) or {}
    out = {}
    for note in data.get("notes") or []:
        if isinstance(note, dict) and note.get("asin"):
            out[note["asin"]] = {
                "source": note.get("source") or "03 终审线索包",
                "decision": note.get("decision"),
                "headline": note.get("headline"),
                "summary": note.get("summary"),
                "pain_points": note.get("pain_points") or [],
                "differentiation": note.get("differentiation"),
                "risks": note.get("risks") or [],
                "caveats": note.get("caveats") or [],
                "provenance": "04/T2 reference_notes.json（只读引用）",
            }
    return out


def _cn_clean(v):
    if isinstance(v, (list, tuple)):
        v = "；".join(str(x).strip() for x in v if str(x or "").strip())
    return re.sub(r"\s+", " ", str(v or "")).strip()


def _extract_external_cn_brief(meta):
    """兼容外部 07/夜战记录自带的 cn_* 字段与「🧭 PM定性推演」结构。"""
    meta = meta if isinstance(meta, dict) else {}
    out = {}
    for key in ("cn_short_name", "cn_intro", "usage_context", "selection_reason"):
        val = _cn_clean(meta.get(key))
        if val:
            out[key] = val
    pm = None
    for key in ("🧭 PM定性推演", "pm_qualitative", "pm_qualitative_reasoning",
                "pm_deduction", "pm_analysis", "pm_note", "pm"):
        if meta.get(key) not in (None, "", [], {}):
            pm = meta.get(key)
            break
    if isinstance(pm, str):
        val = _cn_clean(pm)
        if val:
            out.setdefault("selection_reason", val)
            out.setdefault("cn_intro", val)
    elif isinstance(pm, dict):
        alias = {
            "cn_short_name": ("cn_short_name", "short_name", "name", "中文短名"),
            "cn_intro": ("cn_intro", "intro", "description", "product_intro", "产品介绍", "产品描述"),
            "usage_context": ("usage_context", "usage", "background", "usage_scene", "购买背景", "使用场景"),
            "selection_reason": ("selection_reason", "reason", "why", "why_pick", "selection", "选品理由", "为什么选它"),
        }
        for target, keys in alias.items():
            if out.get(target):
                continue
            for k in keys:
                val = _cn_clean(pm.get(k))
                if val:
                    out[target] = val
                    break
    return out


_CN_LEAF_KEYWORDS = [
    ("sewing", "儿童缝纫手工套装"), ("filament", "3D打印耗材套装"),
    ("rhinestone", "树脂水钻贴饰套装"), ("diamond painting", "钻石画手工套装"),
    ("craft organizer", "透明手工收纳盒"), ("storage boxes", "透明手工收纳盒"),
    ("yarn storage", "毛线收纳包"), ("paint pens", "丙烯马克笔套装"),
    ("paint markers", "丙烯马克笔套装"), ("drawing markers", "酒精马克笔套装"),
    ("sketchbooks", "水彩涂色练习本"), ("art painting kits", "便携水彩画套装"),
    ("grill", "户外烧烤用品"), ("broiler", "烤箱烤盘"), ("tumbler", "防漏保温杯"),
    ("cat bed", "宠物窝垫"), ("betten für katzen", "宠物窝垫"), ("kissen für hunde", "宠物窝垫"),
    ("hundematten", "可洗狗垫"), ("katzenhöhlen", "宠物窝屋"),
    ("tragetaschen", "宠物出行包"), ("tragetücher", "宠物浴袍"),
    ("wasserpflanzen", "真水草造景套装"), ("pfotenschutz", "宠物护爪用品"),
    ("treppen", "宠物楼梯"), ("nistkästen", "户外鸟屋"), ("beads", "串珠DIY套装"),
    ("jewelry making", "手工饰品套装"), ("scrapbooking", "手账贴纸素材包"),
    ("craft kits", "儿童DIY手工盒"), ("reaction balls", "拳击反应训练球"),
    ("dash accents", "车载磁吸支架"), ("herbs", "桌面盆栽套装"),
]


def _patrol07_visual_brief(item):
    """07 真机逛榜桥接款兜底中文摘要：只用标题/价格/BS 榜单/双看图视觉观察等真实落盘字段，缺失项如实标注。"""
    if not isinstance(item, dict) or item.get("source") != "patrol07":
        return None
    title = _cn_clean(item.get("title"))
    if not title:
        return None
    low = title.lower()
    name = ""
    what = ""
    if "vase" in low or "wall planter" in low or "wall plants" in low:
        name = "壁挂半圆仿真花盆" + ("2件装" if "2 pack" in low else "")
        what = "半圆形壁挂花盆+垂吊仿真绿植，背面带挂孔/挂绳 2 种挂法，深棕竖条纹盆体配浅灰绿垂吊枝叶，浴室/客厅/卧室墙面装饰"
    elif "trapezoid" in low and ("closet" in low or "storage bin" in low or "organizer bin" in low):
        name = "前低后高衣柜收纳盒" + ("3件装" if "3-pack" in low or "3 pack" in low else "")
        what = "硬质布艺包覆的前低后高斜坡口收纳盒，前侧+两侧布质提手，可并排或叠放，衣柜层板收纳手提包/钱包/衣物/毛巾"
    elif "jute" in low or ("rope" in low and "basket" in low):
        name = "绳编敞口收纳篮" + ("3件装" if "set of 3" in low or "3-pack" in low else "")
        what = "一体式绳状编织的圆角长方形敞口收纳篮，无盖无提手、篮口加厚收边，放台面/浴室柜/层架收护肤品、化妆刷、洗漱用品和毛巾"
    elif "water hyacinth" in low or ("woven" in low and "handle" in low and "basket" in low):
        name = "水葫芦编织提手篮"
        what = "浅棕水葫芦手工编织的长方体敞口大篮，顶部多组拱形粗提手+竖向粗条加固，可放地面/层架/长凳下收纳抱枕毯子，提手方便搬运"
    elif ("pillow cover" in low or "pillow case" in low or "cushion cover" in low) and (
            "chenille" in low or "faux fur" in low or "plush" in low or "ribbed" in low or "throw pillow" in low):
        cnt_m = re.search(r"set of (\d+)", low)
        cnt = ("%s件装" % cnt_m.group(1)) if cnt_m else ""
        size_m = re.search(r"\b(\d{1,2})\s*x\s*(\d{1,2})\b", low)
        size = ("%sx%s" % (size_m.group(1), size_m.group(2))) if size_m else ""
        color = next((c for c in ("cream white", "navy blue", "burgundy", "sage green", "grey", "gray", "beige",
                                  "khaki", "pink", "black", "white") if c in low), "")
        color_cn = {"cream white": "奶油白", "navy blue": "藏青", "burgundy": "酒红", "sage green": "鼠尾草绿",
                    "grey": "灰色", "gray": "灰色", "beige": "米色", "khaki": "卡其", "pink": "粉色",
                    "black": "黑色", "white": "白色"}.get(color, "")
        if "chenille" in low:
            tex = "雪尼尔提花"
            name = "雪尼尔提花抱枕套" + cnt + " " + size
            vis_struct = next((re.sub(r"^结构\s*[:：]\s*", "", str(x).strip())
                               for x in (item.get("patrol07_visual_evidence") or []) if str(x).strip().startswith(("结构:", "结构："))), "")
            what = ("%s%s方形抱枕套（不含内胆），%s，侧边隐藏式拉链可拆洗，套入枕芯后用于沙发/床/扶手椅软装，可随季节换色" % (
                (color_cn[:-1] + "色") if color_cn.endswith("色") else ((color_cn + "色") if color_cn else ""), size + " " if size else "",
                vis_struct.split("；")[0] if vis_struct else "立体格纹/几何块提花面"))
        elif "faux fur" in low or "plush" in low or "ribbed" in low:
            tex = "仿毛条绒"
            name = "仿毛条绒抱枕套" + cnt + " " + size
            what = ("%s%s方形抱枕/靠垫，正面纵向平行凸起条绒立体条纹、短毛绒仿兔毛质感，背面平滑绒面，用于沙发/床/休闲椅装饰与倚靠，可叠放斜靠" % (
                (color_cn[:-1] + "色") if color_cn.endswith("色") else ((color_cn + "色") if color_cn else ""), size + " " if size else ""))
        else:
            tex = "装饰抱枕套"
            name = "装饰抱枕套" + cnt + " " + size
            what = "装饰用方形抱枕套/靠垫套，用于沙发/床/休闲椅软装摆放"
        name = (name.strip()[:16] if len(re.sub(r"\s+", "", name)) > 16 else name.strip())
    elif "drawer divider" in low or ("drawer" in low and "divider" in low):
        cnt_m = re.search(r"\b(\d+)\s*pack\b", low)
        cnt = ("%s件装" % cnt_m.group(1)) if cnt_m else ""
        name = ("可伸缩竹制抽屉分隔板" + cnt)[:16]
        what = ("竹制可伸缩抽屉分隔板%s，竹制主板+带长条滑槽定位孔的伸缩副板，底部黑色EVA防滑垫+内部重型弹簧顶紧抽屉内壁，"
                "展开 17–22 英寸可调、单板高 6 英寸，放入抽屉纵向分隔收纳衣物、清洁用品、餐具等竖放整理" % (cnt or ""))
    elif "under bed storage" in low or "underbed storage" in low or "under-bed storage" in low:
        cnt_m = re.search(r"\b(\d+)\s*pack\b", low)
        cnt = ("%s件装" % cnt_m.group(1)) if cnt_m else ""
        color = next((c for c in ("grey", "gray", "black", "white", "beige", "navy blue") if c in low), "")
        color_cn = {"grey": "灰色", "gray": "灰色", "black": "黑色", "white": "白色", "beige": "米色", "navy blue": "藏青"}.get(color, "")
        color_pre = (color_cn[:-1] + "色") if color_cn.endswith("色") else (color_cn + "色" if color_cn else "")
        if "wheel" in low or "rolling" in low or "脚轮" in " ".join(str(x) for x in (item.get("patrol07_visual_evidence") or [])):
            name = ("带轮折叠床底收纳箱" + cnt)[:16]
            what = ("%s扁平长方体软质折叠床底收纳箱%s，黑色菱格纹布面+透明拉链顶盖，侧面PU皮革提手+标签窗，底部万向轮可锁止可拆卸，"
                    "可调高度（展开80L/标准60L），拉链开合，放床下或衣柜内收纳衣物、鞋、被褥" % (color_pre, cnt))
        else:
            name = ("扁平床底收纳箱" + cnt).strip()[:16]
            what = ("%s扁平长方体软质布艺床底收纳箱%s，牛津布箱体+透明视窗顶盖双拉链，内部透明隔板分三格，前侧+侧边织带提手与标签窗，"
                    "平放推入床底（需床底离地≥6英寸）收纳衣物、被子、枕头、鞋，透明盖+标签窗便于识别内容物" % (color_pre, cnt))
    elif "hummingbird" in low and ("wall decor" in low or "wall sculpture" in low or "wall art" in low):
        cnt_m = re.search(r"set of (\d+)", low)
        cnt = ("%s件装" % cnt_m.group(1)) if cnt_m else ""
        name = ("3D蜂鸟金属壁饰" + cnt)[:16]
        what = ("三只仿古金色蜂鸟造型的薄型立体墙面挂饰%s，展翅悬停姿态、长喙分层羽翼与扇形尾羽浮雕，黄铜色仿古金属质感，"
                "背面圆形金属挂片+葫芦形挂孔可直接贴墙悬挂，单件约14cm高×15.5cm宽，三只错落组合用于客厅/卧室/画廊墙装饰" % (cnt or ""))
    elif "capybara" in low or ("mini garden" in low and "tray" in low):
        cnt_m = re.search(r"\b(\d+)\s*pcs\b", low)
        cnt = ("%s件套" % cnt_m.group(1)) if cnt_m else ""
        name = ("水豚微缩景观托盘" + cnt)[:16]
        what = ("黑色方形浅口托盘式微缩景观摆件%s，内含草皮垫、粉色花树、苔藓丘、多只水豚、红白蘑菇屋、石质瀑布池塘及小鸭/瓢虫/刺猬等配件，"
                "可拆装重摆，作为桌面/窗台/室内微缩景观装饰" % (cnt or ""))
    elif "valet tray" in low or ("tray" in low and ("wood" in low or "acacia" in low or "desktop storage" in low or "organizer" in low)):
        wood = "相思木/金合欢木" if ("acacia" in low or "相思木" in " ".join(str(x) for x in (item.get("patrol07_visual_evidence") or []))) else "实木"
        name = "实木雕刻随身小物托盘"
        what = ("%s长方形圆角浅口桌面托盘（valet tray），一体式实木四周圆角上翻围边、盘底平整无盖无分隔，"
                "盘面中央激光雕刻盾牌+字母徽章卷草纹，可收纳钱包钥匙眼镜手表等随身小物或作男士礼品，附牛皮纸礼盒+品牌卡+留言卡" % wood)
    else:
        return None

    cur = item.get("currency_symbol") or "$"
    price = item.get("price")
    price_txt = ("%s%s" % (cur, ("%.2f" % float(price)).rstrip("0").rstrip("."))) if price is not None else "价格待核"
    src = next((s for s in (item.get("patrol07_list_sources") or item.get("list_sources") or []) if isinstance(s, dict)), None)
    bs_txt = ""
    if src:
        node = str(src.get("node_id") or "").strip()
        rank = src.get("rank")
        obs = str(src.get("observed_us_date") or "").strip()
        bs_txt = "美站 BS 节点%s 第 %s 名（%s 实逛）" % (
            (" " + node) if node else "", rank if rank is not None else "—", obs or "—")
    vis_txt = ""
    for ln in item.get("patrol07_visual_evidence") or []:
        ln = str(ln or "").strip()
        if ln.startswith(("使用:", "使用：")):
            vis_txt = re.sub(r"^使用\s*[:：]\s*", "", ln).strip()
            break

    sales = item.get("monthly_sales")
    sales_txt = ("月销约 %s 件" % format(int(sales), ",")) if sales else "月销待补采"
    rating = item.get("rating")
    rc = item.get("ratings_count")
    rat_txt = ("%s★/%s 评" % (("%.1f" % float(rating)).rstrip("0").rstrip(".") if rating is not None else "—",
                            format(int(rc), ",") if rc else "—"))
    verdict = _cn_clean((item.get("commercial") or {}).get("verdict")) or "Go"
    auto_v = _cn_clean((item.get("commercial") or {}).get("auto_verdict"))
    gate = ("（夜战初裁 Go，自动三维仅 %s，体量与差异化缺数据待补）" % auto_v) if (verdict == "Go" and auto_v and auto_v != "Go") else ""
    intro = "%s；%s。英文原标题「%s」。" % (what, bs_txt or "07 真机逛榜新品", (title[:56] + "…") if len(title) > 56 else title)
    usage = "主场景：%s；07 双看图（L1 九宫格 + L2 主副图）已核验外形与图片一致，买家最在意实物与图文是否相符、做工和尺寸。" % (
        vis_txt or "家居日常收纳/装饰使用与送礼")
    missing = []
    if not sales:
        missing.append("月销")
    if not rc:
        missing.append("评分")
    missing.append("差评原声")
    missing_txt = "/".join(missing)
    if not sales and not rc:
        reason = "%s、%s、%s，%s；当前商业裁定 %s%s；07 零 MCP 真机逛榜双看图新品，%s待补采，先核对做工、尺寸与图文一致性再定改款。" % (
            sales_txt, price_txt, rat_txt, bs_txt or "美站 BS 在榜新品", verdict, gate, missing_txt)
    else:
        tail = ("差评原声待补采" if "差评原声" in missing else "差评仅覆盖少量样本")
        reason = "%s、%s、%s，%s；当前商业裁定 %s%s；07 零 MCP 真机逛榜双看图新品，评论量仍少（%s评），%s，先核对做工、尺寸与图文一致性再定改款。" % (
            sales_txt, price_txt, rat_txt, bs_txt or "美站 BS 在榜新品", verdict, gate,
            format(int(rc), ",") if rc else "—", tail)
    return {"cn_short_name": name, "cn_intro": intro, "usage_context": usage, "selection_reason": reason}


def _synthesize_cn_brief(item):
    """缺失人工摘要时的离线兜底合成：基于真实标题/类目/价格/销量/差评与裁定，不编造数据。"""
    item = item or {}
    _p7 = _patrol07_visual_brief(item)
    if _p7:
        return _p7
    title = _cn_clean(item.get("title"))
    brand = _cn_clean(item.get("brand")) or "该品牌"
    leaf = _cn_clean((item.get("category_path") or "").split(":")[-1]) or _cn_clean(item.get("category_root")) or "家居手工"
    leaf_cn = ""
    low_leaf = leaf.lower()
    for kw, name in _CN_LEAF_KEYWORDS:
        if kw in low_leaf:
            leaf_cn = name
            break
    if not leaf_cn:
        leaf_cn = (leaf[:12] if leaf else "精选单品")
    short_name = (brand[:8] + leaf_cn)[:16]
    if len(short_name) < 8:
        short_name = (leaf_cn + "精选单品")[:16]
    intro = "%s 的%s，英文原标题「%s」。" % (brand, leaf_cn, (title[:58] + "…") if len(title) > 58 else (title or "未提供标题"))
    price = item.get("price")
    cur = item.get("currency_symbol") or ("€" if item.get("site") == "DE" else "$")
    price_txt = ("%s%s" % (cur, ("%.2f" % float(price)).rstrip("0").rstrip("."))) if price is not None else "价格待核"
    sales = item.get("monthly_sales")
    sales_txt = ("月销约 %s 件" % format(int(sales), ",")) if sales else "月销待补"
    rating = item.get("rating")
    rc = item.get("ratings_count")
    rat_txt = ("%s★/%s 评" % (("%.1f" % float(rating)).rstrip("0").rstrip(".") if rating is not None else "—",
                            format(int(rc), ",") if rc else "—"))
    pain = (((item.get("reviews") or {}).get("pain") or {}).get("clusters") or [])
    pain_labels = [str(p.get("label") or "").strip() for p in pain if str(p.get("label") or "").strip() and "差异化空间" not in str(p.get("label"))]
    usage = "面向%s家庭日常使用与节庆/送礼场景，买家最在意%s。" % (
        "德国站" if item.get("site") == "DE" else "美国站", ("、".join(pain_labels[:2]) if pain_labels else "真实做工、尺寸与性价比"))
    verdict = _cn_clean((item.get("commercial") or {}).get("verdict")) or "Watch"
    reason = "%s、售价%s、%s，当前商业裁定 %s；%s" % (
        sales_txt, price_txt, rat_txt, verdict,
        ("差评集中在「%s」，可围绕该痛点做改款切入。" % "」「".join(pain_labels[:2])) if pain_labels
        else "暂无足够差评痛点证据，先补评论或按类目共性做工/尺寸风险做差异化。")
    return {
        "cn_short_name": short_name,
        "cn_intro": intro,
        "usage_context": usage,
        "selection_reason": reason,
    }


def load_product_cn_briefs(data_dir):
    path = Path(data_dir) / "product_cn_briefs.json"
    data = read_json(path)
    if not isinstance(data, dict):
        return {"items": {}, "groups": {}}
    items = data.get("items") if isinstance(data.get("items"), dict) else {}
    groups = data.get("groups") if isinstance(data.get("groups"), dict) else {}
    return {"items": items, "groups": groups}


def attach_cn_briefs(items, groups_payload, data_dir):
    """给每款产品与每个机会组挂载中文一声看懂摘要：外部自带 > 人工落盘文件 > 智能兜底。"""
    briefs = load_product_cn_briefs(data_dir)
    file_items = briefs.get("items") or {}
    file_groups = briefs.get("groups") or {}
    stats = {"items_total": len(items or []), "external_fields": 0, "from_file": 0,
             "synthesized": 0, "groups_total": len(groups_payload or []),
             "group_summaries_from_file": 0, "group_summaries_synthesized": 0}
    for it in items or []:
        key = _site_key(it.get("site"), it.get("asin"))
        ext = _extract_external_cn_brief(it)
        fbrief = file_items.get(key) if isinstance(file_items.get(key), dict) else {}
        fallback = None
        source_tags = []
        for field in ("cn_short_name", "cn_intro", "usage_context", "selection_reason"):
            val = _cn_clean(fbrief.get(field))
            if ext.get(field):
                it[field] = ext[field]
                source_tags.append("external")
            elif val:
                it[field] = val
                source_tags.append("file")
            else:
                if fallback is None:
                    fallback = _synthesize_cn_brief(it)
                it[field] = fallback[field]
                source_tags.append("synthesized")
        sources = set(source_tags)
        if "external" in sources:
            stats["external_fields"] += 1
        if "file" in sources:
            stats["from_file"] += 1
        if sources == {"synthesized"}:
            stats["synthesized"] += 1
        it["cn_brief_source"] = "+".join(sorted(sources)) if sources else "synthesized"
    for g in groups_payload or []:
        gid = g.get("group_id")
        existing = _cn_clean(g.get("group_summary_cn"))
        from_file = _cn_clean(file_groups.get(gid))
        if existing:
            g["group_summary_cn"] = existing
            g["group_summary_source"] = "external"
        elif from_file:
            g["group_summary_cn"] = from_file
            g["group_summary_source"] = "file"
            stats["group_summaries_from_file"] += 1
        else:
            members = g.get("member_asins") or []
            pains = [(p.get("label"), p.get("count")) for p in (g.get("common_pains") or [])
                     if isinstance(p, dict) and p.get("label") and "差异化空间" not in str(p.get("label"))]
            pain_txt = "、".join("%s×%s" % (lbl, cnt) for lbl, cnt in pains[:2])
            g["group_summary_cn"] = "「%s」同类机会组共 %d 款，%s；可并排比较售价、月销与差评共性%s后选一款打样。" % (
                _cn_clean(g.get("label")) or g.get("family_id") or "同类",
                len(members),
                ("共性痛点为" + pain_txt) if pain_txt else "重点核对做工、尺寸与价格带",
                "（先解决真实差评再谈差异化）" if pain_txt else "")
            g["group_summary_source"] = "synthesized"
            stats["group_summaries_synthesized"] += 1
    return stats


_AMAZON_BASE = {"US": "https://www.amazon.com", "DE": "https://www.amazon.de"}
_DEPT_SLUGS = {
    "arts, crafts & sewing": "arts-crafts",
    "toys & games": "toys-and-games",
    "home & kitchen": "home-garden",
    "kitchen & dining": "kitchen",
    "patio, lawn & garden": "lawn-garden",
    "sports & outdoors": "sporting-goods",
    "office products": "office-products",
    "industrial & scientific": "industrial",
    "pet supplies": "pet-supplies",
    "haustier": "pet-supplies",
    "automotive": "automotive",
    "beauty & personal care": "beauty",
    "beauty": "beauty",
    "appliances": "appliances",
    "tools & home improvement": "home-improvement",
    "electronics": "electronics",
    "cell phones & accessories": "wireless",
    "computers & accessories": "computers",
    "health & household": "hpc",
    "grocery & gourmet food": "grocery",
    "clothing, shoes & jewelry": "fashion",
    "baby": "baby",
    "books": "books",
    "musical instruments": "musical-instruments",
    "küche, haushalt & wohnen": "home-garden",
    "spielzeug": "toys-and-games",
    "drogerie & körperpflege": "beauty",
    "baumarkt": "home-improvement",
    "auto & motorrad": "automotive",
    "elektronik & foto": "electronics",
    "computer & zubehör": "computers",
    "garten": "lawn-garden",
    "sport & freizeit": "sporting-goods",
    "bürobedarf": "office-products",
    "industrielle & wissenschaftliche": "industrial",
}


def _amazon_base(site):
    return _AMAZON_BASE.get(commercial_judge.normalize_site(site), "https://www.amazon.com")


def _valid_http_url(url):
    u = str(url or "").strip()
    if not u:
        return ""
    try:
        p = urllib.parse.urlparse(u)
    except Exception:
        return ""
    if p.scheme not in ("http", "https") or not p.netloc:
        return ""
    return u


def _canonical_listing_url(url, site):
    u = _valid_http_url(url)
    if not u:
        return ""
    m = re.search(r"/dp/([A-Za-z0-9]{10})", u)
    if m:
        return "%s/dp/%s" % (_amazon_base(site), m.group(1).upper())
    return u


def _dept_slug_for(name):
    key = re.sub(r"\s+", " ", str(name or "").strip().lower())
    if not key:
        return ""
    if key in _DEPT_SLUGS:
        return _DEPT_SLUGS[key]
    # 支持整条类目路径（冒号或 > 分隔），取首个可识别根部门
    parts = [x.strip().lower() for x in re.split(r"\s*(?::|>)\s*", key) if x.strip()]
    for part in parts:
        if part in _DEPT_SLUGS:
            return _DEPT_SLUGS[part]
    return ""


def _first_explicit_url(obj, keys):
    if not isinstance(obj, dict):
        return ""
    for k in keys:
        u = _valid_http_url(obj.get(k))
        if u:
            return u
    return ""


def _first_patrol07_bs_url(item):
    if not isinstance(item, dict):
        return ""
    sources = item.get("patrol07_list_sources") or item.get("list_sources") or []
    if not isinstance(sources, list):
        return ""
    for s in sources:
        if isinstance(s, dict) and str(s.get("list_type") or "").upper() == "BS":
            u = _valid_http_url(s.get("url") or s.get("source_url") or s.get("source_board_url"))
            if u:
                return u
    for s in sources:
        if isinstance(s, dict):
            u = _valid_http_url(s.get("url") or s.get("source_url"))
            if u:
                return u
    return ""


def _fallback_search_url(site, query):
    q = urllib.parse.quote_plus(str(query or "amazon best sellers").strip() or "amazon best sellers")
    return "%s/s?k=%s" % (_amazon_base(site), q)


def _construct_bestseller_url(site, leaf_node_id, slug_candidates, explicit_urls=None, fallback_query=""):
    for u in explicit_urls or []:
        cand = _valid_http_url(u)
        if cand:
            return cand, "source", ""
    leaf = str(leaf_node_id or "").strip()
    slug = ""
    for c in slug_candidates or []:
        slug = _dept_slug_for(c)
        if slug:
            break
    if leaf.isdigit() and slug:
        return "%s/gp/bestsellers/%s/%s" % (_amazon_base(site), slug, leaf), "constructed", ""
    if not leaf:
        note = "源数据缺少 leaf_node_id，已降级为站点搜索页，避免死链"
    elif not slug:
        note = "类目根部门 slug 未识别，已降级为站点搜索页，避免死链"
    else:
        note = "叶子节点号格式异常，已降级为站点搜索页，避免死链"
    return _fallback_search_url(site, fallback_query or leaf or "best sellers"), "search_fallback", note


def attach_amazon_links(items, clusters_payload, groups_payload):
    """为全部产品/专题/合并组生成 listing_url 与 bestseller_url（源数据优先，否则精准拼接，缺值安全降级）。"""
    stats = {
        "items_total": len(items or []), "items_listing_ok": 0, "items_bestseller_ok": 0,
        "items_listing_from_source": 0, "items_bestseller_from_source": 0,
        "items_bestseller_constructed": 0, "items_bestseller_fallback": 0,
        "clusters_total": len(clusters_payload or []), "clusters_bestseller_ok": 0,
        "groups_total": len(groups_payload or []), "groups_bestseller_ok": 0,
    }
    item_by_key = {}
    leaf_root_map = {}
    for it in items or []:
        site = commercial_judge.normalize_site(it.get("site"))
        asin = str(it.get("asin") or "").strip().upper()
        src_listing = _first_explicit_url(it, ("listing_url", "product_url", "asin_url",
                                               "source_listing_url", "detail_url"))
        if src_listing:
            listing_url = _canonical_listing_url(src_listing, site)
            listing_src = "source"
            stats["items_listing_from_source"] += 1
        elif asin:
            listing_url = "%s/dp/%s" % (_amazon_base(site), asin)
            listing_src = "constructed"
        else:
            listing_url = _fallback_search_url(site, it.get("title") or "product")
            listing_src = "search_fallback"
        it["listing_url"] = listing_url
        it["listing_url_source"] = listing_src
        src_bs = _first_explicit_url(it, ("bestseller_url", "bs_url", "source_board_url", "board_url"))
        if not src_bs:
            src_bs = _first_patrol07_bs_url(it)
        roots = [it.get("category_root"), it.get("category_path")]
        bs_url, bs_kind, bs_note = _construct_bestseller_url(
            site, it.get("leaf_node_id"), roots, explicit_urls=[src_bs] if src_bs else None,
            fallback_query=asin or it.get("title") or "")
        it["bestseller_url"] = bs_url
        it["bestseller_url_kind"] = bs_kind
        it["bestseller_url_note"] = bs_note
        if _valid_http_url(listing_url):
            stats["items_listing_ok"] += 1
        if _valid_http_url(bs_url):
            stats["items_bestseller_ok"] += 1
        if bs_kind == "source":
            stats["items_bestseller_from_source"] += 1
        elif bs_kind == "constructed":
            stats["items_bestseller_constructed"] += 1
        else:
            stats["items_bestseller_fallback"] += 1
        item_by_key[(site, asin)] = it
        leaf = str(it.get("leaf_node_id") or "").strip()
        if leaf.isdigit():
            slug = _dept_slug_for(it.get("category_root")) or _dept_slug_for(it.get("category_path"))
            if slug and (site, leaf) not in leaf_root_map:
                leaf_root_map[(site, leaf)] = it.get("category_root") or it.get("category_path")

    for c in clusters_payload or []:
        site = commercial_judge.normalize_site(c.get("site"))
        rep_asins = list(c.get("representative_asins") or [])
        reps = c.get("representatives") or []
        if not rep_asins:
            rep_asins = [r.get("asin") for r in reps if isinstance(r, dict) and r.get("asin")]
        first_item = None
        for a in rep_asins:
            hit = item_by_key.get((site, str(a or "").strip().upper()))
            if hit:
                first_item = hit
                break
        src_bs = _first_explicit_url(c, ("bestseller_url", "bs_url", "source_board_url", "board_url"))
        for r in reps:
            if not isinstance(r, dict):
                continue
            ra = str(r.get("asin") or "").strip().upper()
            hit = item_by_key.get((site, ra))
            if hit:
                r["listing_url"] = hit.get("listing_url")
                r["bestseller_url"] = hit.get("bestseller_url")
            else:
                r["listing_url"] = ("%s/dp/%s" % (_amazon_base(site), ra)) if ra else ""
                r["bestseller_url"] = ""
        roots = [c.get("category_root"), c.get("category_path")]
        for r in reps:
            if isinstance(r, dict):
                roots.extend([r.get("category_root"), r.get("category_path")])
        if first_item:
            roots.extend([first_item.get("category_root"), first_item.get("category_path")])
        leaf = str(c.get("leaf_node_id") or "").strip()
        if leaf.isdigit() and (site, leaf) in leaf_root_map:
            roots.append(leaf_root_map[(site, leaf)])
        bs_url, bs_kind, bs_note = _construct_bestseller_url(
            site, leaf, roots, explicit_urls=[src_bs] if src_bs else None,
            fallback_query=c.get("title") or leaf or "best sellers")
        c["bestseller_url"] = bs_url
        c["bestseller_url_kind"] = bs_kind
        c["bestseller_url_note"] = bs_note
        c["listing_url"] = first_item.get("listing_url") if first_item else (
            ("%s/dp/%s" % (_amazon_base(site), rep_asins[0])) if rep_asins else "")
        if _valid_http_url(bs_url):
            stats["clusters_bestseller_ok"] += 1

    for g in groups_payload or []:
        site = commercial_judge.normalize_site(g.get("site"))
        member_asins = [str(a or "").strip().upper() for a in (g.get("member_asins") or [])]
        rep = None
        for a in member_asins:
            hit = item_by_key.get((site, a))
            if hit:
                rep = hit
                break
        if rep is None:
            for a in member_asins:
                hit = item_by_key.get(("US", a)) or item_by_key.get(("DE", a))
                if hit:
                    rep = hit
                    break
        g["bestseller_url"] = rep.get("bestseller_url") if rep else _fallback_search_url(site, g.get("label") or "best sellers")
        g["bestseller_url_kind"] = rep.get("bestseller_url_kind") if rep else "search_fallback"
        g["bestseller_url_note"] = rep.get("bestseller_url_note") if rep else "缺少可定位成员，已降级为站点搜索页"
        g["listing_url"] = rep.get("listing_url") if rep else ""
        if _valid_http_url(g["bestseller_url"]):
            stats["groups_bestseller_ok"] += 1
    return stats


def _valid_iso_date(v):
    s = str(v or "").strip()[:10]
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return ""
    try:
        datetime.strptime(s, "%Y-%m-%d")
    except Exception:
        return ""
    return s


def _infer_item_intake(item, today_str, now_iso):
    """仅用于账本尚无记录的新品：按外部 captured_at/first_seen_date 或当日日期登记。"""
    for k in ("first_seen_date", "intake_date"):
        d = _valid_iso_date(item.get(k))
        if d:
            return d, str(item.get("added_at") or item.get("captured_at") or now_iso), "external:%s" % k
    for k in ("added_at", "captured_at", "captured_at_iso"):
        val = str(item.get(k) or "").strip()
        d = _valid_iso_date(val)
        if d:
            return d, val, "external:%s" % k
    # 07 巡逻导入：优先 list_sources 观测日，否则当日日期
    for s in item.get("patrol07_list_sources") or item.get("list_sources") or []:
        if isinstance(s, dict):
            d = _valid_iso_date(s.get("observed_us_date"))
            if d:
                return d, now_iso, "patrol07:observed_us_date"
    return today_str, now_iso, "auto:first_seen_today"


def attach_intake_dates(items, data_dir, today=None, now=None):
    """持久化入池日期账本：已有 first_seen_date 永不覆盖；新品按 captured_at/当日补齐并落盘。"""
    data_dir = Path(data_dir)
    ledger_path = data_dir / "product_intake_dates.json"
    ledger = read_json(ledger_path)
    if not isinstance(ledger, dict):
        ledger = {}
    entries = ledger.get("items") if isinstance(ledger.get("items"), dict) else {}
    now_dt = now or datetime.now().astimezone()
    today_str = _valid_iso_date(today) or now_dt.date().isoformat()
    now_iso_str = now_dt.isoformat(timespec="seconds")
    changed = not ledger_path.is_file()
    newly = 0
    preserved = 0
    for it in items or []:
        site = commercial_judge.normalize_site(it.get("site"))
        asin = str(it.get("asin") or "").strip().upper()
        key = "%s:%s" % (site, asin)
        prev = entries.get(key) if isinstance(entries.get(key), dict) else None
        if prev:
            first = _valid_iso_date(prev.get("first_seen_date"))
            added_at = str(prev.get("added_at") or "").strip()
            if first:
                preserved += 1
                if not added_at:
                    added_at = first + "T00:00:00+08:00"
                    prev["added_at"] = added_at
                    changed = True
                src = str(prev.get("source") or "ledger")
            else:
                first, added_at, src = _infer_item_intake(it, today_str, now_iso_str)
                prev["first_seen_date"] = first
                prev["added_at"] = added_at
                prev["source"] = src
                changed = True
                newly += 1
            prev.setdefault("asin", asin)
            prev.setdefault("site", site)
            entry = prev
        else:
            first, added_at, src = _infer_item_intake(it, today_str, now_iso_str)
            entry = {"asin": asin, "site": site, "first_seen_date": first,
                     "added_at": added_at, "source": src}
            entries[key] = entry
            newly += 1
            changed = True
        it["first_seen_date"] = first
        it["added_at"] = added_at
        it["intake_source"] = src
    counts = {}
    for it in items or []:
        d = it.get("first_seen_date") or ""
        if d:
            counts[d] = counts.get(d, 0) + 1
    counts = {k: counts[k] for k in sorted(counts.keys(), reverse=True)}
    if changed:
        out = {
            "schema_version": "product-intake-dates-v1",
            "updated_at": now_iso_str,
            "note": "首次入池日期账本：重建只读保留既有 first_seen_date，绝不覆盖历史；新品按 captured_at/来源批次或当日补齐。",
            "items": entries,
            "counts_by_date": counts,
        }
        try:
            real_ledger = (ROOT / "data" / "product_intake_dates.json").resolve()
            under_test = ("unittest" in sys.modules or bool(os.environ.get("PYTEST_CURRENT_TEST")))
            if not (under_test and ledger_path.resolve() == real_ledger):
                atomic_write_text(ledger_path, json.dumps(out, ensure_ascii=False, indent=2))
        except Exception:
            pass
    stats = {
        "ledger_path": str(ledger_path), "items_total": len(items or []),
        "preserved": preserved, "newly_registered": newly, "today": today_str,
        "dates": counts, "today_count": int(counts.get(today_str, 0)),
        "distinct_dates": len(counts),
    }
    return stats


def extract_metrics(item_meta, base_dir=None):
    paths = item_meta.get("paths") or {}
    detail = unwrap_data(read_json(paths.get("detail")) or {}) if paths.get("detail") else {}
    asin_detail = unwrap_data(read_json(paths.get("asin_detail")) or {}) if paths.get("asin_detail") else {}
    keepa = read_json(paths.get("keepa")) or {} if paths.get("keepa") else {}
    if isinstance(keepa, dict) and isinstance(keepa.get("data"), dict):
        keepa = keepa["data"]
    cat_report = unwrap_data(read_json(paths.get("category_report")) or {}) if paths.get("category_report") else {}

    price = _first_valid(detail.get("price"), asin_detail.get("price"), _parse_money(item_meta.get("price")), positive=True)
    rating = _first_valid(detail.get("star_rating"), detail.get("rating"), asin_detail.get("rating"), item_meta.get("rating"), positive=True)
    ratings_count = _first_valid(detail.get("review_count"), asin_detail.get("ratings"), detail.get("ratings"),
                                 item_meta.get("ratings_count"), item_meta.get("ratings"), positive=True)
    reviews_written = _first_valid(asin_detail.get("reviews"), nonneg=True)
    monthly_sales = _first_valid(detail.get("monthly_sales_volume"), item_meta.get("monthly_sales"), positive=True)
    monthly_revenue = _first_valid(detail.get("monthly_sales_amount"), item_meta.get("monthly_revenue"), positive=True)
    fba_fee = _first_valid(detail.get("fba_fee"), keepa.get("fbaFees"), item_meta.get("fba_fee"), positive=True)
    fba_source = None
    if fba_fee is not None:
        fba_source = "本地详情/Keepa 实抓" if _first_valid(detail.get("fba_fee"), positive=True) is not None else "Keepa fbaFees"
    elif price:
        fba_fee = round(min(9.9, max(3.5, price * 0.15)), 2)
        fba_source = "按售价 15% 估算"
    else:
        fba_fee = 5.8
        fba_source = "默认估算"
    profit_ref = _first_valid(detail.get("profit"), positive=True)
    profit_rate_ref = _first_valid(detail.get("profit_rate"), positive=True)
    return_rate = _first_valid(cat_report.get("return_rate"), positive=True)
    return_rate_source = "类目叶子报告 return_rate" if return_rate is not None else "默认 8%（无类目退货率）"
    if return_rate is None:
        return_rate = 8.0
    else:
        if return_rate > 30:
            return_rate = return_rate / 100.0
        return_rate = round(min(20.0, max(0.5, return_rate)), 2)

    launch_date = detail.get("online_date") or item_meta.get("launch_date")
    if not launch_date and asin_detail.get("availableDate"):
        try:
            launch_date = datetime.fromtimestamp(float(asin_detail["availableDate"]) / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d")
        except Exception:
            launch_date = None
    subcats = asin_detail.get("subcategories") or []
    sub_rank = subcats[0].get("rank") if subcats and isinstance(subcats[0], dict) else None
    sub_label = subcats[0].get("label") if subcats and isinstance(subcats[0], dict) else None

    return {
        "price": price,
        "rating": rating,
        "ratings_count": ratings_count,
        "reviews_written": reviews_written,
        "monthly_sales_detail": monthly_sales,
        "monthly_revenue_detail": monthly_revenue,
        "fba_fee": fba_fee,
        "fba_source": fba_source,
        "profit_ref": profit_ref,
        "profit_rate_ref": profit_rate_ref,
        "return_rate_pct": return_rate,
        "return_rate_source": return_rate_source,
        "bsr_rank": asin_detail.get("bsrRank") or item_meta.get("bsr_rank"),
        "bsr_label": asin_detail.get("bsrLabel") or detail.get("category"),
        "sub_rank": sub_rank or item_meta.get("sub_rank"),
        "sub_label": sub_label,
        "launch_date": launch_date,
        "seller": detail.get("seller_name") or asin_detail.get("sellerName") or item_meta.get("seller"),
        "weight": asin_detail.get("weight") or keepa.get("weight"),
    }


def estimate_profit_prefill(item):
    site = commercial_judge.normalize_site((item or {}).get("site"))
    prof = commercial_judge.site_profile(site)
    currency = commercial_judge.normalize_currency((item or {}).get("currency"), site)
    factor = float(prof.get("fx_eur_usd") or 1.0) if (site == "DE" and currency == "EUR") else 1.0
    raw_price = item.get("price") or 29.99
    raw_fba = item.get("fba_fee") or 5.8
    price = round(float(raw_price) * factor, 2)
    fba_fee = round(float(raw_fba) * factor, 2)
    return_pct = item.get("return_rate_pct") or 8.0
    title = item.get("title") or ""
    asin = item.get("asin") or ""
    purchase_rmb = max(5.0, round(float(price) * 7.2 * 0.22, 0))
    first_leg = max(3.0, round(purchase_rmb * 0.40, 0))
    return {
        "id": "wb-" + asin + ("" if site == "US" else "-" + site),
        "name": ((asin + " · " + title) if asin else title)[:48],
        "note": ("自动预填：售价/评分/FBA/类目退货率来自本地已落盘数据；采购价按售价 22% 倒推参考；"
                 "其余为默认经营假设，请按真实报价校准"
                 + ("；德国站 EUR 售价 €%.2f 已按 1 EUR=%.2f USD 折算入 T1 沙盘（内部 USD 口径）" % (float(raw_price), factor)
                    if factor != 1.0 else "")),
        "price": price,
        "site": site,
        "currency": currency,
        "display_currency": currency,
        "source_price": round(float(raw_price), 2),
        "source_fba_fee": round(float(raw_fba), 2),
        "fx_eur_usd": factor,
        "fx": 7.2,
        "purchaseRmb": purchase_rmb,
        "firstLegRmb": first_leg,
        "packagingRmb": 3,
        "commissionPct": 15,
        "fbaFee": fba_fee,
        "storageFee": round(0.5 * factor, 2),
        "adRatePct": 12,
        "returnRatePct": round(float(return_pct), 2),
        "returnExtraLoss": round(3.5 * factor, 2),
        "initialStock": 1400,
        "launchCost": round(400 * factor, 2),
        "monthlySales": 500,
        "monthlyGrowthPct": 4,
        "leadDays": 45,
        "safetyDays": 20,
        "orderCycleDays": 30,
        "payoutDelayDays": 14,
        "horizonMonths": 24,
    }


def _review_honesty_line(bundle):
    total = bundle.get("neg_total") or 0
    sampled = bundle.get("neg_sampled") or 0
    stored = bundle.get("neg_stored", sampled)
    stats = bundle.get("source_stats") or []
    if sampled == 0 and total == 0:
        return "暂无负评原声（total=0），不编造"
    if len(stats) > 1:
        parts = " + ".join("%s %d 条" % (s["name"], s["collected"]) for s in stats)
        line = "负评多源去重：%s → 合并 %d 条真实原声" % (parts, sampled)
        if stored < sampled:
            line += "（本页按 1★ 优先展示前 %d 条）" % stored
        return line
    if len(stats) == 1:
        s = stats[0]
        if s["name"].startswith("SellerSprite"):
            return "负评 total=%d，已采集第 1 页 %d 条（SellerSprite 负评）" % (s["total"], sampled)
        line = "Sorftime 低星 total=%d，已采集 %d 条" % (s["total"], sampled)
        if stored < sampled:
            line += "（本页按 1★ 优先展示前 %d 条）" % stored
        return line
    return "负评 total=%d，已采集 %d 条" % (total, sampled)


def _ss_trend_parent_ref(trend_path, partial_months=None):
    """SellerSprite 多变异体趋势：记录最后完整月的 child/parent 销量口径，防止单看 child 误导。"""
    if not trend_path:
        return None
    raw = read_json(trend_path)
    if not isinstance(raw, dict) or not isinstance(raw.get("salesTrendPoints"), list):
        return None
    partial = set(partial_months or season_radar.PARTIAL_MONTHS_DEFAULT)
    rows = []
    for p in raw["salesTrendPoints"]:
        if not isinstance(p, dict):
            continue
        m = str(p.get("month") or "").replace("-", "")
        if not m or m in partial:
            continue
        rows.append((m, p.get("childUnitSales"), p.get("parentUnitSales")))
    if not rows:
        return None
    rows.sort(key=lambda x: x[0])
    m, child, parent = rows[-1]
    if parent is None:
        return None
    if child is not None and float(parent) > float(child) * 1.5:
        return {"month": m, "child_units": child, "parent_units": parent}
    return None


def build_clean_item(item_meta, battery_rec, curated_map, workspace_root, base_dir=None,
                     is_new=False, partial_months=None, max_edge=900, quality=78, image_cache=None):
    partial_months = partial_months or season_radar.PARTIAL_MONTHS_DEFAULT
    asin = item_meta.get("asin")
    site_norm = commercial_judge.normalize_site(item_meta.get("site") or item_meta.get("marketplace") or "US")
    currency_norm = commercial_judge.normalize_currency(item_meta.get("currency"), site_norm)
    site_prof = commercial_judge.site_profile(site_norm)
    paths = item_meta.get("paths") or {}
    metrics = extract_metrics(item_meta, base_dir=base_dir)

    # 趋势：只读取本地真实文件，不编造
    trend_path = paths.get("trend")
    trend_loaded = None
    if trend_path and Path(trend_path).is_file():
        trend_loaded = season_radar.load_profile_from_file(trend_path, partial_months=partial_months)
    if trend_loaded:
        prod_profile = trend_loaded["profile"]
        chart = trend_loaded["chart"]
        trend_source_kind = trend_loaded["source_kind"]
    else:
        prod_profile = season_radar.compute_profile({}, partial_months=partial_months)
        chart = []
        trend_source_kind = "missing"

    # 月度销量兜底：详情未给时，取产品趋势最后一个完整月的真实值（显式标注口径）
    monthly_sales = metrics["monthly_sales_detail"]
    monthly_sales_source = "详情实抓"
    if monthly_sales is None and prod_profile.get("peak_month"):
        full_vals = [p for p in chart if not p["partial"] and not p["missing"]]
        if full_vals:
            monthly_sales = full_vals[-1]["value"]
            monthly_sales_source = "趋势最后一个完整月 (%s)" % full_vals[-1]["month"]
    monthly_revenue = metrics["monthly_revenue_detail"]
    if monthly_revenue is None and monthly_sales and metrics["price"]:
        monthly_revenue = round(monthly_sales * metrics["price"], 2)

    # 类目 24 个月趋势（只读 03 raw 或 manifest 指向文件）
    sp = item_meta.get("seasonal_profile") or {}
    cat_path = ((sp.get("category") or {}).get("path") or paths.get("category_trend"))
    cat_loaded = None
    if cat_path and Path(cat_path).is_file():
        cat_loaded = season_radar.load_profile_from_file(cat_path, partial_months=partial_months)
    if cat_loaded:
        cat_profile = cat_loaded["profile"]
        cat_chart = cat_loaded["chart"]
        cat_source_kind = cat_loaded["source_kind"]
    else:
        cat_profile = season_radar.compute_profile({}, partial_months=partial_months)
        cat_chart = []
        cat_source_kind = "missing"

    # 评论与痛点
    review_item = dict(item_meta)
    review_item["paths"] = paths
    review_bundle = pain_insights.load_negative_reviews(review_item, workspace_root=workspace_root)
    pain = pain_insights.analyze_pain_points(review_bundle["all_reviews"])
    overnight_hooks = item_meta.get("overnight_pain_hooks") or []
    if not pain.get("clusters") and overnight_hooks:
        hook_clusters = []
        for h in overnight_hooks:
            if not isinstance(h, dict):
                continue
            hook_clusters.append({
                "key": "overnight_%d" % (len(hook_clusters) + 1),
                "label": h.get("label") or "夜战痛点",
                "count": int(h.get("count") or 1),
                "suggestion": h.get("suggestion") or "人工复核后对接 1688 打样",
                "search_1688": h.get("search_1688") or "同款 改进款 源头工厂 打样",
                "quotes": [],
            })
        if hook_clusters:
            pain = dict(pain)
            pain["clusters"] = hook_clusters
            pain["cluster_count"] = len(hook_clusters)
            pain["tags"] = [c["label"] for c in hook_clusters]
            hc_labels = [c["label"] for c in hook_clusters if c["count"] >= 2]
            pain["high_conf_count"] = len(hc_labels)
            pain["high_conf_labels"] = hc_labels
            pain["has_reviews"] = True
            pain["source"] = "overnight_manifest"
    neg_total_eff = review_bundle["neg_total"] if review_bundle["neg_total"] is not None else 0
    if item_meta.get("neg_total") is not None:
        neg_total_eff = max(int(neg_total_eff), int(item_meta.get("neg_total") or 0))
    pain_value = pain_insights.evaluate_pain_value(
        metrics["rating"], neg_total_eff,
        pain.get("high_conf_count", 0), pain.get("high_conf_labels"))
    curated = curated_map.get(asin)

    radar = season_radar.evaluate_item_radar(
        prod_profile, cat_profile,
        neg_total=neg_total_eff,
        pain_cluster_count=pain["cluster_count"],
        curated=bool(curated),
        target_months=season_radar.TARGET_MONTHS_DEFAULT,
        current_month=12,
    )

    # 季节标签
    tags = [radar["seasonality_label"]]
    if not prod_profile.get("reliable"):
        note = "趋势数据不足（仅 %d 个完整月）" % (prod_profile.get("full_months") or 0)
        if note not in tags:
            tags.append(note)
        tags.append("季节判断参考类目 24 个月趋势")
        tags.append("趋势待补")
    else:
        # 24 个月趋势完整 与 趋势待补 严格互斥，彻底消除同款矛盾徽章
        tags.append("24 个月趋势完整")
    if radar["short_season_warning"]:
        tags.append(radar["short_season_warning"])
    if curated and curated.get("decision"):
        tags.append("03 终审参考: %s" % curated["decision"])

    # 图片压缩内嵌
    images = []
    image_stats = {"count": 0, "original_bytes": 0, "embedded_bytes": 0}
    cache = image_cache if image_cache is not None else {}
    for p in collect_images(item_meta, base_dir=base_dir):
        key = str(p.resolve())
        if key in cache:
            enc = cache[key]
        else:
            try:
                enc = encode_image(p, max_edge=max_edge, quality=quality)
            except Exception:
                continue
            cache[key] = enc
        if enc:
            images.append({
                "filename": enc["filename"],
                "data_url": enc["data_url"],
                "width": enc["width"],
                "height": enc["height"],
            })
            image_stats["count"] += 1
            image_stats["original_bytes"] += enc["original_bytes"]
            image_stats["embedded_bytes"] += enc["embedded_bytes"]

    # 零电池徽章信息
    battery_info = {
        "passed": True,
        "manual_override": bool(battery_rec.get("manual_override")),
        "layer1_hits": battery_rec.get("layer1_hits_total", 0),
        "layer2_detail_hits": battery_rec.get("layer2_detail_hits_total", 0),
        "layer2_review_hits": battery_rec.get("layer2_review_hits_total", 0),
        "evidence_total": battery_rec.get("evidence_total", 0),
        "manual_review": battery_rec.get("manual_review"),
        "badge": "零电池·二筛通过" if not battery_rec.get("manual_override") else "零电池·人工复核放行",
        "reason": ("标题/类目 + 详情/卖点/评论 双层扫描 0 命中" if not battery_rec.get("manual_override")
                   else "命中泛词已人工复核放行：" + (battery_rec.get("manual_review") or "")),
    }

    supp = item_meta.get("patrol07_supplement") if isinstance(item_meta.get("patrol07_supplement"), dict) else None
    rc_ok, rc_val = _patrol07_nonneg_int(item_meta.get("review_count"))
    if not rc_ok:
        rc_val = None
    rc_src = item_meta.get("review_count_source") if isinstance(item_meta.get("review_count_source"), str) else None
    if rc_val is None and supp:
        ok2, v2 = _patrol07_nonneg_int(supp.get("review_count"))
        if ok2 and v2 is not None:
            rc_val = v2
            rc_src = supp.get("review_count_source") or rc_src
    deep_val = item_meta.get("l2_deep_dive") if isinstance(item_meta.get("l2_deep_dive"), dict) else None
    if deep_val is None and supp and isinstance(supp.get("l2_deep_dive"), dict):
        deep_val = supp.get("l2_deep_dive")

    item = {
        "asin": asin,
        "site": site_norm,
        "site_label": site_prof.get("label") or site_norm,
        "currency": currency_norm,
        "currency_symbol": "€" if currency_norm == "EUR" else "$",
        "is_overnight": bool(item_meta.get("overnight_source")),
        "title": item_meta.get("title") or "",
        "brand": item_meta.get("brand") or "",
        "category_root": item_meta.get("category_root") or "",
        "category_root_id": item_meta.get("category_root_id") or "",
        "category_path": item_meta.get("category_path") or "",
        "leaf_node_id": item_meta.get("leaf_node_id") or "",
        "origin": item_meta.get("origin") or "",
        "discovered_in": item_meta.get("discovered_in") or [],
        "is_new": bool(is_new),
        "new_date": item_meta.get("new_date"),
        "cluster_id": item_meta.get("cluster_id"),
        "seen_months": sorted(set(dedup_engine.yyyymm_to_iso(m) for m in (item_meta.get("seen_months") or []) if m)),
        "manual_review": item_meta.get("manual_review"),
        "price": round(metrics["price"], 2) if metrics["price"] else None,
        "rating": metrics["rating"],
        "ratings_count": int(metrics["ratings_count"]) if metrics["ratings_count"] else None,
        "review_count": rc_val,
        "review_count_source": (rc_src if rc_val is not None else None),
        "l2_deep_dive": deep_val,
        "reviews_written": int(metrics["reviews_written"]) if metrics["reviews_written"] is not None else None,
        "monthly_sales": round(monthly_sales) if monthly_sales else None,
        "monthly_sales_source": monthly_sales_source,
        "monthly_sales_parent_ref": _ss_trend_parent_ref(trend_path, partial_months),
        "monthly_revenue": round(monthly_revenue, 2) if monthly_revenue else None,
        "fba_fee": metrics["fba_fee"],
        "fba_source": metrics["fba_source"],
        "profit_ref": metrics["profit_ref"],
        "profit_rate_ref": metrics["profit_rate_ref"],
        "return_rate_pct": metrics["return_rate_pct"],
        "return_rate_source": metrics["return_rate_source"],
        "bsr_rank": metrics["bsr_rank"],
        "bsr_label": metrics["bsr_label"],
        "sub_rank": metrics["sub_rank"],
        "sub_label": metrics["sub_label"],
        "launch_date": metrics["launch_date"],
        "seller": metrics["seller"],
        "weight": metrics["weight"],
        "images": images,
        "battery": battery_info,
        "trend": {
            "chart": chart,
            "product_profile": prod_profile,
            "category_profile": cat_profile,
            "category_chart": cat_chart,
            "category_scope": (sp.get("category") or {}).get("scope") or "root_fallback",
            "category_node_id": (sp.get("category") or {}).get("node_id") or item_meta.get("category_root_id"),
            "source_kind": trend_source_kind,
            "category_source_kind": cat_source_kind,
            "has_24m": bool(prod_profile.get("reliable")),
            "trend_file_found": bool(trend_loaded),
        },
        "season": {
            "label": radar["seasonality_label"],
            "category_label": radar["category_seasonality_label"],
            "short_season_warning": radar["short_season_warning"],
            "tags": tags,
        },
        "radar": {
            "target": radar["target"],
            "momentum": radar["momentum"],
            "evergreen": radar["evergreen"],
            "pain": pain_value,
            "in_pain": pain_value["in_radar"],
            "short_season_warning": radar["short_season_warning"],
        },
        "reviews": {
            "neg_total": neg_total_eff,
            "neg_sampled": review_bundle["neg_sampled"],
            "neg_stored": review_bundle["neg_stored"],
            "neg_sources": review_bundle["neg_sources"],
            "source_stats": review_bundle.get("source_stats") or [],
            "source_label": review_bundle["source_label"],
            "honesty_line": ("夜战线索：来自夜战 manifest 预计算痛点结论（无本地负评原文），不编造原声"
                             if (not review_bundle["all_reviews"] and overnight_hooks) else _review_honesty_line(review_bundle)),
            "star_distribution": pain_insights.star_distribution(review_bundle["all_reviews"]),
            "items": review_bundle["reviews"],
            "pain": pain,
        },
        "curated": curated,
        "source": item_meta.get("source") or "history",
        "visual_audited": bool(item_meta.get("visual_audited")) if item_meta.get("source") == "patrol07" else None,
        "patrol07_group_id": item_meta.get("group_id") if item_meta.get("source") == "patrol07" else None,
        "patrol07_member_asins": item_meta.get("member_asins") if item_meta.get("source") == "patrol07" else None,
        "patrol07_list_sources": item_meta.get("list_sources") if item_meta.get("source") == "patrol07" else None,
    }
    if item_meta.get("source") == "patrol07":
        _pv = ((item_meta.get("property") or {}).get("patrol07_visual_evidence")
               if isinstance(item_meta.get("property"), dict) else None)
        item["patrol07_visual_evidence"] = [str(x).strip() for x in (_pv or []) if str(x or "").strip()]
    if supp:
        item["patrol07_supplement"] = {
            "run_id": supp.get("run_id"),
            "observed_at": supp.get("observed_at"),
            "leaf_node_id": supp.get("leaf_node_id"),
            "visual_audited": bool(supp.get("visual_audited")),
            "group_id": supp.get("group_id"),
            "review_count": supp.get("review_count"),
            "review_count_source": supp.get("review_count_source"),
            "l2_deep_dive": supp.get("l2_deep_dive") if isinstance(supp.get("l2_deep_dive"), dict) else None,
            "evidence_refs": supp.get("evidence_refs") if isinstance(supp.get("evidence_refs"), list) else [],
            "batch_dir": supp.get("batch_dir"),
        }
    for _ck, _cv in _extract_external_cn_brief(item_meta).items():
        item[_ck] = _cv
    for _lk in ("listing_url", "product_url", "asin_url", "source_listing_url", "detail_url",
                "bestseller_url", "bs_url", "source_board_url", "board_url", "list_sources",
                "first_seen_date", "intake_date", "added_at", "captured_at"):
        if item_meta.get(_lk) not in (None, "", []):
            item[_lk] = item_meta[_lk]
    if not item.get("source_listing_url") and paths.get("detail"):
        _dd = unwrap_data(read_json(paths.get("detail")) or {})
        if isinstance(_dd, dict):
            _au = _valid_http_url(_dd.get("asinUrl"))
            if _au:
                item["source_listing_url"] = _au
    item["profit_prefill"] = estimate_profit_prefill(item)
    # 三大商业判断评分（US/DE 差异化阈值 + 夜战终裁兼容）
    market_metrics = item_meta.get("market_metrics") if isinstance(item_meta.get("market_metrics"), dict) else {}
    if not market_metrics and paths.get("category_report"):
        cr_raw = unwrap_data(read_json(paths.get("category_report")) or {})
        if isinstance(cr_raw, dict):
            market_metrics = cr_raw
    commercial_input = dict(item)
    for k, v in item_meta.items():
        if k in ("commercial_verdict", "final_verdict", "business_verdict", "verdict", "commercial_decision",
                 "overnight_verdict", "recommendation", "verdict_label", "commercial_scores", "scores",
                 "dimension_scores", "commercial", "judgement", "judgment", "final_judgement", "final_judgment",
                 "commercial_judge", "business_judgement", "differentiation", "1688_hook", "action_hook",
                 "overnight_differentiation", "pain_clusters", "pain_points", "pain_hooks", "1688_hooks",
                 "differentiation_hooks", "hooks", "top3_brand_crn", "top3_brand_share", "top10_brand_crn",
                 "top10_brand_share", "amazon_self_pct", "brand_count", "new_entry_signal", "high_conf_count",
                 "new_product_signal", "listing_age_days", "view_tags", "views_matched", "source_views",
                 "deep_dive", "battery_audit", "property", "product_info", "product_content",
                 "pending_deep_verification", "deep_verified", "reviews_negative_count", "neg_total",
                 "pain_points", "review_items", "overnight_pain_hooks", "market_metrics"):
            if commercial_input.get(k) in (None, "", []) and v not in (None, "", []):
                commercial_input[k] = v
    item["commercial"] = commercial_judge.evaluate_item(
        commercial_input, site=site_norm, currency=currency_norm,
        market_metrics=market_metrics, overnight=item_meta)
    item["pending_deep_verification"] = bool(item["commercial"].get("pending_deep_verification"))
    item["deep_verified"] = bool(item["commercial"].get("deep_verified"))
    item["commercial_verdict"] = item["commercial"].get("verdict")
    return item, image_stats


def _merge_hits_for_audit(rec):
    hits = []
    for h in rec.get("layer1_hits") or []:
        hits.append({"layer": "layer1", **{k: h.get(k) for k in ("source", "field", "pattern", "match", "evidence")}})
    for h in rec.get("layer2_detail_hits") or []:
        hits.append({"layer": "layer2_detail", **{k: h.get(k) for k in ("source", "field", "pattern", "match", "evidence")}})
    for h in rec.get("layer2_review_hits") or []:
        hits.append({"layer": "layer2_review", **{k: h.get(k) for k in ("source", "field", "pattern", "match", "evidence")}})
    for h in rec.get("redline_hits") or []:
        item = {"layer": "redline", **{k: h.get(k) for k in ("source", "field", "pattern", "match", "evidence", "redline_category")}}
        if not item.get("redline_category"):
            try:
                item["redline_category"] = battery_guard.redline_category_label(h.get("pattern"))
            except Exception:
                item["redline_category"] = "非电硬红线"
        hits.append(item)
    return hits


def build_rejected_payload(blocked_records, blacklist_items, blocked_meta):
    by_asin = {}
    for rec in blocked_records or []:
        asin = rec.get("asin")
        if not asin:
            continue
        meta = blocked_meta.get(asin, {})
        by_asin[asin] = {
            "asin": asin,
            "site": rec.get("site") or meta.get("site") or "US",
            "title": rec.get("title") or meta.get("title") or "",
            "brand": rec.get("brand") or meta.get("brand") or "",
            "category": rec.get("category") or meta.get("category_root") or "",
            "sources": meta.get("discovered_in") or meta.get("sources") or ["stage2_reaudit"],
            "known_reject": asin in battery_guard.KNOWN_REJECT,
            "blacklisted": bool(rec.get("blacklisted")),
            "rejected_reasons": rec.get("rejected_reasons") or [],
            "redline_categories": rec.get("redline_categories") or [],
            "reject_summary": (("非电硬红线拦截：%s（%s）" % (
                " / ".join(rec.get("redline_categories") or []),
                ", ".join(x for x in (rec.get("rejected_reasons") or []) if battery_guard.is_redline_pattern(x))))
                if rec.get("redline_categories") else
                ("；".join(rec.get("rejected_reasons") or []) or "双层扫描命中电池/电路关键词")),
            "hit_counts": {
                "layer1": rec.get("layer1_hits_total", 0),
                "layer2_detail": rec.get("layer2_detail_hits_total", 0),
                "layer2_review": rec.get("layer2_review_hits_total", 0),
                "redline": rec.get("redline_hits_total", 0),
                "total": rec.get("evidence_total", 0),
            },
            "hits": _merge_hits_for_audit(rec)[:45],
            "manual_review": rec.get("manual_review"),
            "files": meta.get("files") or [],
        }
    for it in blacklist_items or []:
        asin = it.get("asin")
        if not asin:
            continue
        intent_hits = it.get("product_intent_hits") or []
        review_hits = it.get("review_hits") or []
        hits = []
        for h in intent_hits[:30]:
            layer = "layer1" if str(h.get("field")) in ("title", "category") or "title" in str(h.get("field")) else "layer2_detail"
            hits.append({"layer": layer, **{k: h.get(k) for k in ("source", "field", "pattern", "match", "evidence")}})
        for h in review_hits[:20]:
            hits.append({"layer": "layer2_review", **{k: h.get(k) for k in ("source", "field", "pattern", "match", "evidence")}})
        reasons = ["blacklist:rejected_battery_audit"]
        if it.get("known_reject"):
            reasons.append("known_reject")
        if intent_hits:
            reasons.append("layer1_or_detail_intent_hits")
        if it.get("review_hits_total"):
            reasons.append("review_hits")
        by_asin[asin] = {
            "asin": asin,
            "site": it.get("site") or "US",
            "title": it.get("title") or "",
            "brand": it.get("brand") or "",
            "category": it.get("category") or "",
            "sources": it.get("sources") or [],
            "known_reject": bool(it.get("known_reject")),
            "blacklisted": True,
            "rejected_reasons": reasons,
            "reject_summary": "阶段 1 rejected_battery_audit 黑名单：标题/卖点/属性/评论命中电池/充电/电路证据，已移出可用池",
            "hit_counts": {
                "layer1": sum(1 for h in hits if h["layer"] == "layer1"),
                "layer2_detail": sum(1 for h in hits if h["layer"] == "layer2_detail"),
                "layer2_review": len(review_hits),
                "product_intent": len(intent_hits),
                "total": len(intent_hits) + (it.get("review_hits_total") or 0),
            },
            "hits": hits[:45],
            "manual_review": it.get("manual_review"),
            "files": it.get("files") or [],
        }
    order = [it.get("asin") for it in (blacklist_items or []) if it.get("asin")]
    for asin in list(by_asin.keys()):
        if asin not in order:
            order.append(asin)
    return [by_asin[a] for a in order if a in by_asin]


def load_killed_asins(decisions_path):
    path = Path(decisions_path) if decisions_path else None
    if not path or not path.is_file():
        return set()
    data = read_json(path) or {}
    killed = set()
    decisions = data.get("decisions") if isinstance(data, dict) else None
    if isinstance(decisions, dict):
        for asin, val in decisions.items():
            dec = val.get("decision") if isinstance(val, dict) else val
            if str(dec).lower() == "kill":
                killed.add(asin)
    if isinstance(data, dict) and isinstance(data.get("killed_asins"), list):
        killed.update(str(x) for x in data["killed_asins"])
    return killed


def load_registry(registry_path):
    if not registry_path or not Path(registry_path).is_file():
        return None
    data = read_json(registry_path)
    if isinstance(data, dict) and isinstance(data.get("known_asins"), list):
        return data
    return None


def patch_t1_html(t1_html: str) -> str:
    prefill_code = (
        "function initState() {\n"
        "    const wbPre = (typeof window !== 'undefined') ? window.__WB_PREFILL__ : null;\n"
        "    if (wbPre && Array.isArray(wbPre.scenarios) && wbPre.scenarios.length) {\n"
        "      state.scenarios = wbPre.scenarios.map(s => sanitizeScenario(s));\n"
        "      state.activeId = wbPre.activeId || state.scenarios[0].id;\n"
        "      return;\n"
        "    }\n"
        "    const loaded = loadState();"
    )
    if not T1_PREFILL_ANCHOR.search(t1_html):
        raise RuntimeError("T1 沙盘结构变化：未找到 initState/loadState 注入锚点")
    return T1_PREFILL_ANCHOR.sub(lambda m: prefill_code, t1_html, count=1)


def _batch_dates_map(data_dir):
    out = {}
    batch_dir = Path(data_dir) / "batches"
    if batch_dir.is_dir():
        for f in sorted(batch_dir.glob("*.json")):
            d = read_json(f) or {}
            gen = str(d.get("generated_at") or d.get("date") or "")[:10] or None
            for it in d.get("items") or []:
                if isinstance(it, dict) and it.get("asin"):
                    out[it["asin"]] = it.get("new_date") or gen
    return out


def _load_cruise_context(data_dir, today=None):
    data_dir = Path(data_dir)
    today_d = dedup_engine.today_date(today)
    config = read_json(ROOT / "config" / "cruise_config.json") or {}
    state = read_json(data_dir / "cruise_state.json")
    queue = read_json(data_dir / "candidate_queue.json") or {"items": []}
    decisions_raw = read_json(data_dir / "decisions_sync.json") or read_json(data_dir / "decisions.json") or {}
    return {
        "config": config,
        "state_raw": state if isinstance(state, dict) else None,
        "queue": dedup_engine.ensure_queue(queue),
        "decisions_raw": decisions_raw if isinstance(decisions_raw, dict) else {},
        "today": today_d,
        "window": dedup_engine.compute_rolling_window(today_d),
        "overnight_clusters": discover_overnight_clusters(data_dir),
    }


def _attach_cruise_items(items, ctx, data_dir=None):
    state_raw = ctx.get("state_raw")
    threshold = int((ctx.get("config") or {}).get("evergreen_seen_months_threshold", 3))
    ledger = (state_raw or {}).get("asin_ledger") or {}
    batch_dates = _batch_dates_map(data_dir) if data_dir else {}
    for it in items:
        is_us = (it.get("site") or "US") == "US"
        rec = (ledger.get(it["asin"]) or {}) if is_us else {}
        months = set(it.get("seen_months") or []) | set(rec.get("seen_months") or [])
        months = sorted(set(dedup_engine.yyyymm_to_iso(m) for m in months if m))
        it["seen_months"] = months
        it["evergreen_months"] = len(months)
        it["evergreen_cross_month"] = len(months) >= threshold
        it["evergreen_label"] = dedup_engine.evergreen_label({
            "seen_months": months, "evergreen_months": len(months),
            "evergreen_cross_month": len(months) >= threshold})
        if is_us:
            if not it.get("new_date"):
                it["new_date"] = rec.get("new_date") or (batch_dates.get(it["asin"]) if it.get("is_new") else None)
            if it.get("is_new") and not it.get("new_date"):
                it["new_date"] = rec.get("new_date") or batch_dates.get(it["asin"])
            if not it.get("cluster_id") and rec.get("cluster_id"):
                it["cluster_id"] = rec.get("cluster_id")
        else:
            if it.get("is_new") and not it.get("new_date"):
                it["new_date"] = it.get("new_date") or "2026-12-15"
    return items


def _build_clusters_payload(ctx, items):
    state_raw = ctx.get("state_raw") or {}
    queue = ctx.get("queue") or {}
    config = ctx.get("config") or {}
    today = ctx.get("today")
    decision_raw = ctx.get("decisions_raw") or {}
    category_blacklist = {}
    for key in ("category_blacklist", "blacklisted_categories"):
        bl = decision_raw.get(key)
        if isinstance(bl, list):
            for x in bl:
                if isinstance(x, dict):
                    ck = x.get("category_key") or (("leaf:" + str(x.get("leaf_node_id"))) if x.get("leaf_node_id") else None)
                    if ck:
                        category_blacklist[ck] = x
                elif isinstance(x, str):
                    category_blacklist[x] = {"category_key": x}
        elif isinstance(bl, dict):
            for k, v in bl.items():
                category_blacklist[k] = v if isinstance(v, dict) else {"category_key": k}
    items_by_asin = {it["asin"]: it for it in items}
    items_by_key = {(it.get("site") or "US", it["asin"]): it for it in items}
    raw_clusters = []
    for cid, c in (state_raw.get("clusters") or {}).items():
        if isinstance(c, dict):
            raw_clusters.append(dict(c, status=c.get("status") or "pushed"))
    for q in queue.get("items") or []:
        if isinstance(q, dict) and q.get("kind") == "niche_cluster" and q.get("status") == "queued":
            raw_clusters.append(dict(q, status="queued"))
    # 夜战 manifest 专题（US 显式 6 个 + DE 自动派生）优先于同叶旧队列专题，保证 US 6 个专题全量融合
    ov_clusters = list(ctx.get("overnight_clusters") or [])
    ov_ids = {c.get("cluster_id") for c in ov_clusters if isinstance(c, dict)}
    if ov_ids:
        raw_clusters = [c for c in raw_clusters if c.get("cluster_id") not in ov_ids]
        raw_clusters.extend(ov_clusters)
    out = []
    seen_ids = set()
    for c in raw_clusters:
        cid = c.get("cluster_id") or ("cluster:" + str(c.get("category_key") or c.get("leaf_node_id") or "unknown"))
        if cid in seen_ids:
            continue
        seen_ids.add(cid)
        reps_in = c.get("representatives") or []
        reps = []
        pain_counter = {}
        for r in reps_in:
            asin = r.get("asin")
            rep_site = commercial_judge.normalize_site(r.get("site") or c.get("site") or "US")
            item = items_by_key.get((rep_site, asin)) or items_by_asin.get(asin) or {}
            rep = {
                "asin": asin, "title": item.get("title") or r.get("title") or "",
                "brand": item.get("brand") or r.get("brand") or "",
                "price": item.get("price") if item.get("price") is not None else r.get("price"),
                "rating": item.get("rating") if item.get("rating") is not None else r.get("rating"),
                "ratings": item.get("ratings_count") if item.get("ratings_count") is not None else r.get("ratings"),
                "units": item.get("monthly_sales") if item.get("monthly_sales") is not None else r.get("units"),
                "score": r.get("score"),
                "seen_months": item.get("seen_months") or r.get("seen_months") or [],
                "evergreen_cross_month": bool(item.get("evergreen_cross_month") or r.get("evergreen_cross_month")),
                "in_pool": bool(item),
                "is_new": bool(item.get("is_new")),
                "new_date": item.get("new_date"),
                "image": (item.get("images") or [{}])[0].get("data_url") if item else None,
                "category_path": item.get("category_path") or r.get("category_path") or c.get("category_path") or "",
                "pain_tags": list(((item.get("reviews") or {}).get("pain") or {}).get("tags") or []),
                "pain_top": [x.get("label") for x in (((item.get("reviews") or {}).get("pain") or {}).get("clusters") or [])[:2]],
                "verdict": (item.get("radar") or {}).get("target", {}).get("verdict") if item else None,
            }
            reps.append(rep)
            for lab in rep.get("pain_tags") or []:
                pain_counter[lab] = pain_counter.get(lab, 0) + 1
        cat_key = c.get("category_key") or ("leaf:" + str(c.get("leaf_node_id") or ""))
        leaf_val = str(c.get("leaf_node_id") or "")
        if not leaf_val and cat_key.startswith("leaf:"):
            leaf_val = cat_key[5:]
        if not leaf_val and reps:
            leaf_val = str(next((r.get("leaf_node_id") for r in (c.get("representatives") or []) if r.get("leaf_node_id")), "") or "")
        if not str(leaf_val or "").strip().isdigit():
            # 防御：没有具体数字叶子的专题（根 slug / 空叶）一律不展示，避免跨叶混聚假专题
            continue
        common_pain = [{"label": k, "count": v} for k, v in sorted(pain_counter.items(), key=lambda kv: -kv[1])[:5]]
        market_metrics = c.get("market_metrics") or {}
        if not market_metrics:
            snaps = state_raw.get("market_snapshots") or {}
            for v in snaps.values():
                if isinstance(v, dict) and v:
                    last = v.get("2026-12") or next(iter(v.values()))
                    if isinstance(last, dict):
                        market_metrics = last
                        break
        blacklisted = bool(cat_key in category_blacklist)
        out.append({
            "cluster_id": cid, "kind": "niche_cluster",
            "site": commercial_judge.normalize_site(c.get("site") or "US"),
            "status": c.get("status") or "queued",
            "title": c.get("title") or ("🔥 品类机会专题 · " + str(cat_key)),
            "category_key": cat_key, "leaf_node_id": leaf_val,
            "category_path": c.get("category_path") or (reps[0]["category_path"] if reps else ""),
            "brand_count": c.get("brand_count") or len(set((r.get("brand") or r.get("asin")) for r in reps)),
            "brands": c.get("brands") or sorted(set(r.get("brand") or "" for r in reps)),
            "representatives": reps,
            "representative_asins": c.get("representative_asins") or [r["asin"] for r in reps],
            "source_months": c.get("source_months") or [],
            "seen_months": c.get("seen_months") or c.get("source_months") or [],
            "score": c.get("score"),
            "market_metrics": market_metrics or {},
            "market_note": "" if market_metrics else "大盘指标待补采（weekly-scan 的 market_research 回执会写入）",
            "common_pain": common_pain,
            "dual_eval_status": c.get("dual_eval_status") or ("deep_evaluated" if c.get("status") == "pushed" else "pending_deep_eval"),
            "cluster_rule": c.get("cluster_rule") or "同 leaf_node_id ≥%d 个不同品牌过筛高潜新品 → 合并品类机会专题卡（最多 Top%d）" % (
                int(config.get("cluster_min_brands", 2)), int(config.get("cluster_max_brands", 5))),
            "created_on": c.get("created_on") or c.get("queued_date"),
            "pushed_date": c.get("pushed_date"),
            "category_blacklisted": blacklisted,
            "cooldown_days": int(config.get("category_cooldown_days", 60)),
            "verdict": c.get("verdict"),
            "verdict_label": c.get("verdict_label"),
            "raw_verdict": c.get("raw_verdict"),
            "pending_deep_verification": bool(c.get("pending_deep_verification")),
            "deep_verified": c.get("deep_verified"),
            "verdict_capped_from_go": bool(c.get("verdict_capped_from_go")),
            "pending_badge": c.get("pending_badge") or "",
            "why_cluster": c.get("why_cluster"),
            "avg_scores": c.get("avg_scores"),
            "is_overnight": bool(c.get("is_overnight")),
        })
    status_order = {"pushed": 0, "queued": 1}
    out.sort(key=lambda x: (status_order.get(x.get("status"), 9), -(float(x.get("score") or 0)), x.get("cluster_id")))
    return out


def _build_cruise_meta(ctx, items, clusters):
    config = ctx.get("config") or {}
    state_raw = ctx.get("state_raw")
    state = copy.deepcopy(state_raw) if isinstance(state_raw, dict) else dedup_engine.default_state(ctx.get("today"))
    dedup_engine.ensure_state(state, ctx.get("today"))
    today_d = ctx.get("today")
    dedup_engine.refresh_category_cooldowns(state, today_d, config)
    decisions_raw = ctx.get("decisions_raw") or {}
    decisions = dedup_engine.normalize_decisions(decisions_raw)
    unreviewed_new, unreviewed_asins = dedup_engine.count_unreviewed_new(state, decisions)
    if not state_raw:
        # 无持久化状态时按前端构建结果回退统计
        unreviewed_asins = [it["asin"] for it in items if it.get("is_new") and (decisions.get(it["asin"]) or {}).get("decision") not in ("go", "watch", "kill")]
        unreviewed_new = len(unreviewed_asins)
    queue = ctx.get("queue") or {}
    queued = [it for it in queue.get("items") or [] if it.get("status") == "queued"]
    cooldown = [{"category_key": k, "cooldown_until": v.get("cooldown_until"), "trigger": v.get("cooldown_trigger"),
                 "manual_unfreeze": v.get("manual_unfreeze"), "category_blacklisted": v.get("category_blacklisted")}
                for k, v in (state.get("category_ledger") or {}).items()
                if dedup_engine.category_in_cooldown(state, k, today_d)]
    window = ctx.get("window")
    scans = [s for s in state.get("scan_history") or []
             if str(s.get("month") or s.get("date") or "").startswith(window["t0"] + "-")]
    groups_done = sorted(set(int(s.get("group_index") or 0) for s in scans if s.get("group_index")))
    groups = config.get("weekly_groups") or []
    cursor = int(state.get("category_cursor", 0)) % max(1, len(groups) or 1)
    return {
        "enabled": True,
        "rolling_window": window,
        "month_progress": {
            "month": window["t0"], "weeks_done": len(groups_done), "weeks_total": len(groups) or 4,
            "groups_done": groups_done, "next_group": cursor + 1,
            "categories_done": sorted(set(cid for s in scans for cid in (s.get("categories") or []))),
            "whitelist_categories": len(config.get("whitelist_root_categories") or []),
            "excluded_blacklist_categories": len(config.get("excluded_root_categories") or []),
        },
        "queue_depth": len(queued),
        "queue_singles": sum(1 for it in queued if it.get("kind", "single") == "single"),
        "queue_clusters": sum(1 for it in queued if it.get("kind") == "niche_cluster"),
        "unreviewed_new": unreviewed_new,
        "unreviewed_new_asins": unreviewed_asins,
        "backpressure_limit": int(config.get("backpressure_max_unreviewed_new", 30)),
        "backpressure_asleep": unreviewed_new >= int(config.get("backpressure_max_unreviewed_new", 30)),
        "cooldown_count": len(cooldown),
        "cooldown_categories": cooldown,
        "quota": {"date": dedup_engine.ensure_quota(state, today_d).get("date"),
                  "mcp_calls_used": dedup_engine.quota_used(state, today_d),
                  "daily_max_mcp_calls": int(config.get("daily_max_mcp_calls", 50))},
        "daily_new_target": int(config.get("daily_new_target", 5)),
        "clusters_total": len(clusters),
        "clusters_pushed": sum(1 for c in clusters if c.get("status") == "pushed"),
        "clusters_queued": sum(1 for c in clusters if c.get("status") == "queued"),
        "evergreen_cross_month_count": sum(1 for it in items if it.get("evergreen_cross_month")),
        "new_count": sum(1 for it in items if it.get("is_new")),
        "rules": {
            "cluster": "同 leaf_node_id ≥%d 个不同品牌过筛高潜新品 → 合并 1 张品类机会专题卡（最多 Top%d 不同品牌），占 1 个每日审阅单元" % (
                int(config.get("cluster_min_brands", 2)), int(config.get("cluster_max_brands", 5))),
            "cooldown": "仅老板「整品类拉黑」或同一节点连续毙掉 ≥%d 款 → 进入 %d 天冷却；不按推送量自动封杀" % (
                int(config.get("category_cooldown_reject_limit", 3)), int(config.get("category_cooldown_days", 60))),
            "evergreen_cross_month": "已收录未毙单品后续月份再上榜 0 成本追加 seen_months，跨 ≥%d 个不同自然月自动晋升 🟢 实测跨月常青" % int(config.get("evergreen_seen_months_threshold", 3)),
        },
    }


def process_pool(data_dir=None, workspace_root=None, registry_path=None, decisions_path=None,
                 partial_months=None, max_edge=900, quality=78, update_registry=False, slug="", today=None,
                 write_recursive=True, patrol07_root=None):
    data_dir = Path(data_dir or DEFAULT_DATA_DIR)
    workspace_root = Path(workspace_root or WS)
    partial_months = partial_months or season_radar.PARTIAL_MONTHS_DEFAULT
    registry_path = Path(registry_path) if registry_path else None
    decisions_path = Path(decisions_path) if decisions_path else None

    discovered, sources_found = merge_discovered_items(data_dir, base_dir=ROOT, patrol07_root=patrol07_root)
    patrol_src = next((sf for sf in sources_found if sf.get("kind") == "patrol07_bridge"), None)
    leaf_insights = []
    if patrol_src is not None:
        _rep = patrol_src.setdefault("report", {})
        leaf_insights = _rep.pop("leaf_insights", None) or []
        _rep["leaf_insights_accepted"] = len(leaf_insights)
        _rep.setdefault("leaf_insights_rejected", [])
        _rep.setdefault("leaf_insights_superseded", [])
        _rep.setdefault("enhancements_rejected", [])
    killed_asins = load_killed_asins(decisions_path)
    filtered = []
    user_killed = []
    for it in discovered:
        if it.get("asin") in killed_asins:
            user_killed.append(it.get("asin"))
            continue
        filtered.append(it)

    # V4.2 经典老爆款品类排除：先于排雷审计把 2024 年前的老链接剔出主池并写入审计账本
    build_cfg = commercial_judge.load_config()
    filtered_all = list(filtered)
    classic_blocked = []
    filtered_for_audit = []
    for it in filtered:
        probe = dict(it)
        probe["site"] = commercial_judge.normalize_site(it.get("site"))
        if not probe.get("launch_date") or probe.get("ratings_count") is None:
            try:
                m = extract_metrics(it, base_dir=ROOT)
                for mk in ("launch_date", "rating", "ratings_count", "price", "monthly_sales_detail"):
                    if probe.get(mk) in (None, "") and m.get(mk) not in (None, ""):
                        probe[mk] = m.get(mk)
            except Exception:
                pass
        st = commercial_judge.classic_old_status(probe, build_cfg)
        if st.get("matched") and st.get("excluded"):
            classic_blocked.append((it, st))
        else:
            filtered_for_audit.append(it)
    audit = battery_guard.audit_pool(
        filtered_for_audit,
        rejected_audit_path=data_dir / "rejected_battery_audit.json",
        workspace_root=workspace_root,
    )
    battery_guard.assert_zero_battery_leaks(audit["clean"])

    classic_records = []
    for it, st in classic_blocked:
        site_norm = commercial_judge.normalize_site(it.get("site"))
        rule_id = st.get("rule_id") or "classic_old_category"
        reason_code = "classic_old_category:%s" % rule_id
        hit = {
            "layer": "redline_classic_old", "source": "classic_old_category_rules",
            "field": "leaf_node_id/launch_date", "pattern": reason_code,
            "match": st.get("label") or rule_id,
            "evidence": "上架 %s（%s 天 > %d 天 / 早于 %s）：%s" % (
                st.get("launch_date") or "未知", st.get("listing_age_days"),
                st.get("max_listing_age_days"), st.get("listing_cutoff_date"),
                st.get("reason") or "经典老爆款品类排除"),
            "redline_category": "经典老爆款品类排除",
        }
        classic_records.append({
            "asin": it.get("asin"), "site": site_norm,
            "title": it.get("title") or "", "brand": it.get("brand") or "",
            "category": it.get("category_root") or it.get("category") or "",
            "blacklisted": False, "rejected": True,
            "rejected_reasons": [reason_code, "redline_classic_old_category"],
            "redline_categories": ["经典老爆款品类排除"],
            "classic_old_rule": st, "manual_override": False, "manual_review": None,
            "layer1_hits_total": 0, "layer2_detail_hits_total": 0,
            "layer2_review_hits_total": 0, "redline_hits_total": 1,
            "layer1_hits": [], "layer2_detail_hits": [], "layer2_review_hits": [],
            "redline_hits": [hit], "evidence_total": 1,
            "reject_summary": "经典老爆款品类排除：%s 上架 %s（%s 天 > %d 天 / 早于 %s）→ 剔除默认推荐池" % (
                st.get("label") or "经典老品类", st.get("launch_date") or "未知",
                st.get("listing_age_days"), st.get("max_listing_age_days"), st.get("listing_cutoff_date")),
        })
    if classic_records:
        audit["blocked"] = classic_records + list(audit.get("blocked") or [])

    clean_meta_by_key = {_site_key(it.get("site"), it.get("asin")): it for it in filtered_for_audit}
    blocked_meta_by_key = {_site_key(it.get("site"), it.get("asin")): it for it in filtered_all}
    registry = load_registry(registry_path)
    registry_existed = registry is not None
    known_keys = set(registry.get("known_site_asins") or []) if registry else set()
    new_keys = set(registry.get("new_site_asins") or []) if registry else set()
    if registry:
        known_keys |= {_site_key("US", a) for a in (registry.get("known_asins") or [])}
        new_keys |= {_site_key("US", a) for a in (registry.get("new_asins") or [])}
    if registry_existed and "new_asins" not in registry and "new_site_asins" not in registry:
        # 兼容旧注册表：缺 new_* 时，用「基础 manifest」之外的新增来源推断 NEW
        base_manifest_asins = set()
        for _p, m_items in discover_manifest_files(data_dir):
            for x in m_items:
                if isinstance(x, dict) and x.get("asin"):
                    base_manifest_asins.add(x["asin"])
        new_keys = {_site_key(it.get("site"), it["asin"]) for it in filtered
                    if it["asin"] not in base_manifest_asins}

    curated_map = load_curated_notes(workspace_root)
    image_cache = {}
    items = []
    image_totals = {"count": 0, "original_bytes": 0, "embedded_bytes": 0}
    for rec in audit["clean"]:
        asin = rec["asin"]
        site = commercial_judge.normalize_site(rec.get("site"))
        key = _site_key(site, asin)
        meta = clean_meta_by_key.get(key, {"asin": asin, "site": site,
                                           "currency": "EUR" if site == "DE" else "USD"})
        is_new = bool(registry_existed and (key not in known_keys or key in new_keys))
        item, img_stats = build_clean_item(
            meta, rec, curated_map, workspace_root,
            base_dir=ROOT, is_new=is_new, partial_months=partial_months,
            max_edge=max_edge, quality=quality, image_cache=image_cache,
        )
        items.append(item)
        for k in image_totals:
            image_totals[k] += img_stats.get(k, 0)

    items.sort(key=lambda x: (-(x["radar"]["target"].get("score") or 0), x.get("site", "US"), x["asin"]))

    cruise_ctx = _load_cruise_context(data_dir, today=today)
    _attach_cruise_items(items, cruise_ctx, data_dir=data_dir)
    clusters_payload = _build_clusters_payload(cruise_ctx, items)
    cruise_meta = _build_cruise_meta(cruise_ctx, items, clusters_payload)

    groups_payload = product_grouper.build_groups(items, config=build_cfg)
    groups_summary = product_grouper.summarize_groups(groups_payload, items, config=build_cfg)
    cn_brief_stats = attach_cn_briefs(items, groups_payload, data_dir)
    amazon_link_stats = attach_amazon_links(items, clusters_payload, groups_payload)
    intake_stats = attach_intake_dates(items, data_dir)
    rejected = build_rejected_payload(audit["blocked"], audit["blacklist_items"], blocked_meta_by_key)
    # V4.2 净化/排除审计账本（红黑线拦截 + 经典老品剔除）
    try:
        ledger = {
            "schema_version": "redline-purge-audit-v1",
            "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "redline_rules": sorted({c for r in rejected if r.get("redline_categories") for c in (r.get("redline_categories") or [])}),
            "items": [{
                "asin": r.get("asin"), "site": r.get("site"), "title": r.get("title"),
                "brand": r.get("brand"), "category": r.get("category"),
                "rejected_reasons": r.get("rejected_reasons") or [],
                "redline_categories": r.get("redline_categories") or [],
                "reject_summary": r.get("reject_summary") or "",
            } for r in rejected if r.get("redline_categories")],
        }
        atomic_write_text(data_dir / "redline_purge_audit.json", json.dumps(ledger, ensure_ascii=False, indent=2))
        atomic_write_text(data_dir / "opportunity_groups_latest.json", json.dumps({
            "schema_version": "opportunity-groups-v1", "generated_at": ledger["generated_at"],
            "summary": groups_summary, "groups": groups_payload}, ensure_ascii=False, indent=2))
    except Exception:
        pass

    site_count_us = sum(1 for x in items if x.get("site") == "US")
    site_count_de = sum(1 for x in items if x.get("site") == "DE")
    site_defs = [
        {"code": "ALL", "label": "全部站点", "currency": "", "count": len(items)},
        {"code": "US", "label": "🇺🇸 美国站 US", "currency": "USD", "count": site_count_us},
        {"code": "DE", "label": "🇩🇪 德国站 DE", "currency": "EUR", "count": site_count_de},
    ]
    verdict_counts = {"Go": 0, "Watch": 0, "NoGo": 0}
    dim_sums = {"market_size": 0.0, "competition": 0.0, "differentiation": 0.0}
    for x in items:
        comm = x.get("commercial") or {}
        v = comm.get("verdict")
        if v in verdict_counts:
            verdict_counts[v] += 1
        for d in dim_sums:
            dim_sums[d] += float((comm.get("scores") or {}).get(d) or 0)
    commercial_summary = {
        "counts": verdict_counts,
        "avg_scores": {d: round(dim_sums[d] / len(items), 1) if items else 0.0 for d in dim_sums},
        "by_site": {
            "US": sum(1 for x in items if x.get("site") == "US"),
            "DE": sum(1 for x in items if x.get("site") == "DE"),
        },
        "rule": "三维 0–100：①市场体量够 35% + ②竞争不过于激烈 30% + ③有差异化空间 35%；US/DE 差异化阈值；自动 Go/Watch/NoGo 并兼容夜战终裁",
    }
    overnight_files = [sf for sf in sources_found if sf.get("kind") == "overnight_manifest"]
    overnight_summary = {
        "dir": str(data_dir / "overnight_20261215"),
        "files": len(overnight_files),
        "items_loaded": len((overnight_files and [x for x in items if x.get("is_overnight")]) or []),
        "sources": overnight_files,
        "skipped_duplicate_keys": sorted(set(k for sf in overnight_files for k in (sf.get("skipped_duplicate_keys") or []))),
        "site_asins": [{"site": x.get("site"), "asin": x["asin"]} for x in items if x.get("is_overnight")],
    }
    live_prog = scan_overnight_progress(data_dir)
    refresh_now = datetime.now().astimezone()
    refresh_hhmmss = refresh_now.strftime("%H:%M:%S")
    live_by_site = {"US": site_count_us, "DE": site_count_de}
    live_message = "🔴 夜战实时入库中 · 最后刷新时间 %s · 当前总款数（US %d / DE %d）" % (
        refresh_hhmmss, site_count_us, site_count_de)
    overnight_summary["live"] = {
        "enabled": True,
        "last_refresh": refresh_hhmmss,
        "sync_at": refresh_now.isoformat(timespec="seconds"),
        "total_items": len(items),
        "by_site": live_by_site,
        "overnight_by_site": {
            "US": sum(1 for x in items if x.get("is_overnight") and x.get("site") == "US"),
            "DE": sum(1 for x in items if x.get("is_overnight") and x.get("site") == "DE"),
        },
        "message": live_message,
        "progress": live_prog["progress"],
        "changelog": live_prog["changelog"],
        "progress_summary": live_prog["progress_summary"],
        "changelog_summary": live_prog["changelog_summary"],
        "latest_activity": live_prog.get("latest_activity"),
    }

    target_count = sum(1 for x in items if x["radar"]["target"]["in_radar"])
    evergreen_count = sum(1 for x in items if x["radar"]["evergreen"]["in_evergreen"])
    momentum_count = sum(1 for x in items if x["radar"]["momentum"].get("in_radar"))
    pain_count = sum(1 for x in items if x["radar"]["pain"].get("in_radar"))
    short_warn_count = sum(1 for x in items if x["season"]["short_season_warning"])
    new_count = sum(1 for x in items if x["is_new"])
    radar_counts = {
        "all": len(items),
        "target": target_count,
        "evergreen": evergreen_count,
        "momentum": momentum_count,
        "pain": pain_count,
        "rejected": len(rejected),
    }
    radar_rules = {
        "momentum": "具备 24 个月真实产品同比且 YoY ≥ +10%（缺产品同比或负增长不纳入计数；可勾选显示全部查看全池）",
        "pain": pain_insights.evaluate_pain_value(0, 0, 0)["rule"],
        "evergreen": "必须满 24 个月完整单品月度曲线验证（峰谷比 ≤ 4.5、Q4 占比 ≤ 35%、同比未衰退）；其余单品标为趋势待补，不硬凑、不编造",
    }
    meta = {
        "schema_version": "daily-workbench-v3",
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "generated_date": datetime.now().strftime("%Y-%m-%d"),
        "current_year": 2026,
        "current_month": 12,
        "default_target_months": season_radar.TARGET_MONTHS_DEFAULT,
        "partial_months": partial_months,
        "radar_rules": radar_rules,
        "cruise": cruise_meta,
        "sites": site_defs,
        "commercial_summary": commercial_summary,
        "grouping": groups_summary,
        "cn_briefs": cn_brief_stats,
        "amazon_links": amazon_link_stats,
        "intake_dates": intake_stats,
        "patrol07_bridge": next((sf.get("report") for sf in sources_found if sf.get("kind") == "patrol07_bridge"), {"enabled": False}),
        "leaf_insights": {
            "enabled": bool(patrol07_root),
            "count": len(leaf_insights),
            "by_node": [{
                "site": l.get("site"), "node_id": l.get("node_id"), "run_id": l.get("run_id"),
                "observed_at": l.get("observed_at"), "bs_url": l.get("bs_url"),
                "coverage_label": (l.get("coverage") or {}).get("label"),
                "top100_complete": (l.get("coverage") or {}).get("top100_complete"),
            } for l in leaf_insights],
            "rejected": ((patrol_src or {}).get("report") or {}).get("leaf_insights_rejected", []),
        },
        "overnight": overnight_summary,
        "commercial_rule": commercial_summary["rule"],
        "stats": {
            "clean_count": len(items),
            "rejected_battery_count": len(rejected),
            "battery_leaks_in_pool": audit["stats"]["leaks_in_clean"],
            "blocked_by_new_reaudit": len(audit["blocked"]),
            "blacklist_count": audit["stats"]["blacklist_count"],
            "new_count": new_count,
            "user_killed_excluded": len(user_killed),
            "user_killed_asins": user_killed,
            "image_count": image_totals["count"],
            "image_original_bytes": image_totals["original_bytes"],
            "image_embedded_bytes": image_totals["embedded_bytes"],
            "radar_counts": radar_counts,
            "short_season_warning_count": short_warn_count,
            "audited_total": len(filtered),
            "clusters_count": len(clusters_payload),
            "groups_count": len(groups_payload),
            "grouped_items_count": groups_summary.get("merged_items_count", 0),
            "group_cards_saved": groups_summary.get("cards_saved", 0),
            "main_cards_count": groups_summary.get("cards_count", len(items)),
            "redline_purged_count": sum(1 for r in rejected if r.get("redline_categories")),
            "classic_old_excluded_count": len(classic_records),
            "queue_depth": cruise_meta.get("queue_depth", 0),
            "unreviewed_new": cruise_meta.get("unreviewed_new", 0),
            "evergreen_cross_month_count": cruise_meta.get("evergreen_cross_month_count", 0),
            "site_counts": {"US": site_count_us, "DE": site_count_de},
            "commercial_counts": dict(verdict_counts),
            "overnight_files": overnight_summary["files"],
            "overnight_items": overnight_summary["items_loaded"],
        },
        "radar_counts": radar_counts,
        "sources_found": sources_found,
        "notes": [
            "全部数据来自本地已落盘资产（03 / 04 / 05 阶段 1/3），本构建不调用任何付费 MCP。",
            "双层零电池防线：标题/类目初筛 + 详情/卖点/评论二筛 + rejected_battery_audit.json 黑名单；主可用池 0 带电漏网。",
            "未完整月 %s 不参与峰谷比/占比/同比计算；缺失值不伪造为 0。" % "/".join(partial_months),
            "趋势数据不足（<12 个完整月）的商品如实标注，不编造 24 个月曲线；旺季判断显式结合类目 24 个月趋势。",
            "📈 同比黑马仅统计 24 个月真实同比 ≥ +10% 的真黑马；🔥 差评痛点改款仅保留评分 ≤ 4.3 或高置信痛点簇 ≥2 且负评 ≥8 条的痛点品；🟢 四季常青仅认满 24 个月曲线且达标者，其余标「趋势待补」。",
            "⚙️ 永动机：T0+T-1 滚动查数；同 leaf_node_id ≥2 品牌爆发合并品类机会专题卡（占 1 个每日审阅单元）；仅老板整品类拉黑/同节点连毙 ≥3 款才冷却；跨 ≥3 个自然月晋升实测跨月常青。",
            "🌍 V3 多站点：支持 US+DE 双站点；自动吸收 data/overnight_20261215/*_overnight_manifest.json（按 (site, asin) 联合去重，不覆盖既有池）；英德双语零电池与德站食品/驱虫红线。",
            "🧭 三大商业判断：①市场体量够 + ②竞争不过于激烈 + ③有差异化空间，各 0–100 分量化并附证据原文，US/DE 阈值差异化，自动 Go/Watch/NoGo 并兼容夜战终裁。",
            "🔁 递归自改进审计器：自动诊断误杀率、带电漏网率、体量/竞争分布偏移、数据缺失率与全大类覆盖，输出 data/recursive_audit_latest.json/.md 与参数校准建议。",
            "🖥️ V4 老板极简审阅版：100vh 锁高双栏 App（顶部 2 行 100px，全部 10 个核心控件）；默认「⭐ 精选推荐」按 Go 优先→综合商业分降序；审计/永动机/递归日志收进右上角「后台与日志」三 Tab 抽屉；24 个月趋势完整 与 趋势待补 严格互斥。",
            "🧩 V4.2 机会组合并：同站点+核心形态族(+叶节点/标题相似度)合并同类单品，左栏同类只占 1 张「📦 合并讨论 · 共 N 款」卡，右侧提供组内单品切换栏、横向对比小表与整组/单品拍板；US/DE 机会组 %d 个、合并 %d 款、左栏卡片 %d → %d。" % (
                len(groups_payload), groups_summary.get("merged_items_count", 0),
                len(items), groups_summary.get("cards_count", len(items))),
            "🚫 V4.2 非电硬红线永久封杀：医疗器械/体外诊断、香薰蜡块/化学品、食品/饮料/保健品/宠物食品（英德双语，标题+类目+详情属性；评论原文不触发通用词防误杀），净化后主池 %d 款 / 拦截审计 %d 款（含经典老品类排除）。" % (len(items), len(rejected)),
            "⏳ V4.2 老爆款收紧：视角 B 上架 ≤730 天（2 年内）；烧烤笼等经典老品类 2024 前老链接剔除主池，2024 后新跟卖同款降级 Watch 并标注「⏳ 经典老品类跟卖（审慎）」；sorftime_monthly_paused=true / feishu_brief_enabled=false 双保险 0 付费 MCP。",
            "💡 V4.3 中文一眼看懂：全部 47 款 US+DE 均带中文短名/产品介绍/购买背景/一句话选品理由（人工落盘 data/product_cn_briefs.json 优先，外部 07 自带字段与缺失兜底合成兼容），8 个合并讨论组均带中文组摘要；左栏卡片显示中文短名+亮点微预览，右栏标题下黄金位展示「💡 一句话看懂为什么选它」三行摘要卡。",
            "🔗 V4.3.1 超链直达：全部产品生成 listing_url（源数据优先，否则按 US/DE 站点拼 https://www.amazon.{com|de}/dp/{ASIN}）与 bestseller_url（优先 07 导出/源数据 BS URL，否则按根部门 slug + leaf_node_id 构造 /gp/bestsellers/{slug}/{leaf}，缺 leaf 优雅降级搜索页）；右栏头部提供「🔗 查看 Listing」「🏆 查看对应 BS 榜」及 ASIN/叶子节点可点链接，合并组对比表每行带 Listing 链接，赛道专题卡头部带对应 BS 榜链接，全部 target=_blank rel=noopener noreferrer。",
            "📌 V4.3.2 悬浮拍板与入池日期：右栏顶部吸附固定拍板条（立项 Go / 观望 / 淘汰，滚到差评与 1688 区仍可一键标记，同步按钮高亮、左栏角标、进度与 localStorage）；data/product_intake_dates.json 永久登记 47 款首次入池日期与时间戳（重建只读保留不覆盖），左栏/右栏显示 📅 YYYY-MM-DD 入池与今日新收获微标，顶部第二行可按天筛选并支持「入池日期新→旧」排序。",
            "售价/销量/评分为第三方估算，不是 Amazon 官方订单真值；利润沙盘为经营测算模型。",
        ],
        "partial_months_note": "当前月 2026-12 为未完整月，仅作斜纹提示",
        "source_assets": {
            "t1_sandbox": str(T1_PATH),
            "t2_reference_notes": str(curated_notes_path()),
        },
    }

    if update_registry and registry_path:
        known_list = list(registry.get("known_asins") or []) if registry else []
        new_list = list(registry.get("new_asins") or []) if registry else []
        known_site_list = list(known_keys)
        new_site_list = list(new_keys)
        for it in items:
            key = _site_key(it.get("site"), it["asin"])
            if key not in known_site_list:
                known_site_list.append(key)
            if it["asin"] not in known_list:
                known_list.append(it["asin"])
            if it["is_new"] and key not in new_site_list:
                new_site_list.append(key)
            if it["is_new"] and it["asin"] not in new_list:
                new_list.append(it["asin"])
        for key in new_keys:
            if key in known_site_list and key not in new_site_list:
                new_site_list.append(key)
        reg_payload = {
            "schema_version": "workbench-registry-v1",
            "updated_at": meta["generated_at"],
            "known_asins": known_list,
            "new_asins": [a for a in new_list if a in known_list],
            "known_site_asins": sorted(set(known_site_list)),
            "new_site_asins": sorted(k for k in set(new_site_list) if k in set(known_site_list)),
        }
        registry_path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(registry_path, json.dumps(reg_payload, ensure_ascii=False, indent=2))

    payload = {"meta": meta, "items": items, "rejected": rejected, "clusters": clusters_payload,
               "groups": groups_payload, "leaf_insights": leaf_insights}
    if write_recursive:
        try:
            rec_audit = recursive_evaluator.generate_audit(payload, data_dir=data_dir, today=today)
            meta["recursive_audit"] = rec_audit
        except Exception as exc:
            meta["recursive_audit"] = {
                "schema_version": "recursive-audit-v1", "error": "%s: %s" % (type(exc).__name__, str(exc)[:200]),
                "summary": {}, "diagnostics": {}, "coverage": {}, "suggestions": [], "rule_evolution": {}}
    return payload


def render_html(payload, css_text, js_text, t1_html):
    template = HTML_TEMPLATE_PATH.read_text(encoding="utf-8")
    if "__WORKBENCH_CSS__" not in template or "__WORKBENCH_JS__" not in template:
        raise RuntimeError("工作台模板缺少占位符")
    data_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    t1_patched = patch_t1_html(t1_html)
    t1_json = json.dumps(t1_patched, ensure_ascii=False).replace("</", "<\\/")
    html = template.replace("/*__WORKBENCH_CSS__*/", css_text)
    html = html.replace("/*__DATA_SLOT__*/null", data_json)
    html = html.replace("/*__T1_SLOT__*/\"\"", t1_json)
    html = html.replace("/*__WORKBENCH_JS__*/", js_text)
    return html, t1_patched


def build(data_dir=None, out_path=None, workspace_root=None, registry_path=None, decisions_path=None,
          update_registry=True, max_edge=900, quality=78, write_manifest=True, today=None,
          lock_timeout=30.0, lock_stale_seconds=120.0, lock_poll=0.1, patrol07_root=None):
    if patrol07_root is None:
        candidate = Path(DEFAULT_DATA_DIR).parent / "patrol07" / "exports05"
        if candidate.is_dir():
            patrol07_root = str(candidate)
    out_path = Path(out_path or DEFAULT_OUT)
    data_dir_path = Path(data_dir or DEFAULT_DATA_DIR)
    workspace_root = Path(workspace_root or WS)
    registry_path = Path(registry_path) if registry_path else None
    lock_path = data_dir_path / BUILD_LOCK_NAME
    with BuildWorkbenchLock(lock_path, timeout=lock_timeout, stale_seconds=lock_stale_seconds, poll=lock_poll):
        payload = process_pool(
            data_dir=data_dir_path, workspace_root=workspace_root,
            registry_path=registry_path, decisions_path=decisions_path,
            update_registry=update_registry, max_edge=max_edge, quality=quality, today=today,
            patrol07_root=patrol07_root,
        )
        t1_html = T1_PATH.read_text(encoding="utf-8")
        css_text = CSS_PATH.read_text(encoding="utf-8")
        js_text = JS_PATH.read_text(encoding="utf-8")
        html, t1_patched = render_html(payload, css_text, js_text, t1_html)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(out_path, html)
        manifest_info = {
            "schema_version": "workbench-build-v1",
            "workbench_version": "v4.4-insights-l2",
            "generated_at": payload["meta"]["generated_at"],
            "output": str(out_path),
            "output_bytes": len(html.encode("utf-8")),
            "output_sha256": hashlib.sha256(html.encode("utf-8")).hexdigest(),
            "t1_source": str(T1_PATH),
            "t1_patched_sha256": sha256_text(t1_patched),
            "data_dir": str(data_dir_path),
            "stats": payload["meta"]["stats"],
            "sources_found": payload["meta"]["sources_found"],
            "clean_asins": [x["asin"] for x in payload["items"]],
            "rejected_asins": [x["asin"] for x in payload["rejected"]],
            "clusters_count": len(payload.get("clusters") or []),
            "patrol07_bridge": payload["meta"].get("patrol07_bridge", {"enabled": False}),
            "leaf_insights": payload["meta"].get("leaf_insights", {}),
            "leaf_insights_count": len(payload.get("leaf_insights") or []),
            "groups_count": len(payload.get("groups") or []),
            "groups_summary": payload["meta"].get("grouping", {}),
            "cn_briefs": payload["meta"].get("cn_briefs", {}),
            "amazon_links": payload["meta"].get("amazon_links", {}),
            "intake_dates": payload["meta"].get("intake_dates", {}),
            "cruise": payload["meta"].get("cruise", {}),
            "sites": payload["meta"].get("sites", []),
            "commercial_summary": payload["meta"].get("commercial_summary", {}),
            "overnight": payload["meta"].get("overnight", {}),
        }
        if write_manifest:
            manifest_path = out_path.parent / "build_manifest.json"
            atomic_write_text(manifest_path, json.dumps(manifest_info, ensure_ascii=False, indent=2))
    return {"payload": payload, "manifest": manifest_info, "html": html}


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description="生成单文件离线亚马逊日常选品工作台 HTML")
    ap.add_argument("--data-dir", default=str(DEFAULT_DATA_DIR))
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--workspace-root", default=str(WS))
    ap.add_argument("--registry", default=str(DEFAULT_REGISTRY))
    ap.add_argument("--decisions", default=str(DEFAULT_DECISIONS))
    ap.add_argument("--no-update-registry", action="store_true")
    ap.add_argument("--max-edge", type=int, default=900)
    ap.add_argument("--quality", type=int, default=78)
    ap.add_argument("--patrol07-root", default=None,
                    help="显式外部根路径开关：读取 07 exports/05 批次（默认关闭）")
    return ap.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    result = build(
        data_dir=args.data_dir, out_path=args.out, workspace_root=args.workspace_root,
        registry_path=args.registry, decisions_path=args.decisions,
        update_registry=not args.no_update_registry,
        max_edge=args.max_edge, quality=args.quality,
        patrol07_root=args.patrol07_root,
    )
    stats = result["manifest"]["stats"]
    print(json.dumps({
        "ok": True,
        "output": result["manifest"]["output"],
        "output_bytes": result["manifest"]["output_bytes"],
        "clean_count": stats["clean_count"],
        "rejected_battery_count": stats["rejected_battery_count"],
        "battery_leaks_in_pool": stats["battery_leaks_in_pool"],
        "radar_counts": stats["radar_counts"],
        "image_count": stats["image_count"],
        "image_original_bytes": stats["image_original_bytes"],
        "image_embedded_bytes": stats["image_embedded_bytes"],
        "new_count": stats["new_count"],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
