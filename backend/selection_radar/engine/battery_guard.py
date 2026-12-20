#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""双层零电池零电路排雷模块。

第一层：标题 / 类目路径初筛（product_intent，命中即拦截，除非有人工复核放行说明）
第二层：详情 / 卖点 / 属性表 / 正负评论二筛（同规则；评论命中默认也拦截，宁严勿漏）
黑名单：rejected_battery_audit.json 中已拦截 ASIN 永远不得进入主可用池

规则与阶段 1 scripts/04_audit_battery.py 保持一致，可被阶段 2 构建脚本重复独立校验。
"""
from __future__ import annotations

import json
import re
from pathlib import Path

PATTERNS = [
    ("battery", r"\bbatter(?:y|ies)\b"),
    ("lithium", r"\blithium\b|\bli-?ion\b|\balkaline\b"),
    ("rechargeable", r"\brechargeable\b"),
    ("charger_charging", r"\bcharg(?:er|ing|ed)\b"),
    ("usb", r"\busb\b|\btype[\s-]*c\b"),
    ("power_bank", r"\bpower[\s-]*bank\b"),
    ("plug_in_cord", r"\bplug[\s-]*in\b|\bcorded\b|\bcordless\b"),
    ("powered", r"\bpowered\b|\bpower\s+(?:adapter|supply|cord|strip)\b"),
    ("electric", r"\belectric(?:al)?\b"),
    ("motor", r"\bmotor(?:ized)?\b"),
    ("bluetooth_wifi", r"\bbluetooth\b|\bwi-?fi\b"),
    ("wireless", r"\bwireless\b"),
    ("sensor", r"\bsensors?\b"),
    ("thermometer", r"\bthermometers?\b"),
    ("digital_lcd_oled", r"\bdigital\b|\blcd\b|\boled\b"),
    ("led_lamp", r"\bled\b|\blamps?\b|\bheadlamps?\b|\bflashlights?\b|\blighting\b|\bstring\s+lights?\b|\bnight\s+light\b|\bgrow\s+light\b"),
    ("heated_warming", r"\bheated\b|\bheating\b|\bheater\b|\bwarming\s+(?:mat|pad|tray|plate|blanket)\b|\bhand\s+warmers?\b"),
    ("electronic", r"\belectronic(?:s)?\b"),
    ("circuit", r"\bcircuit(?:ry)?\b|\bpcb\b|\bmicrochips?\b"),
    ("ultrasonic_vibrate", r"\bultrasonic\b|\bvibrat(?:or|ing|ion)\b"),
    ("engraving_pen", r"\bengraving\s+pens?\b"),
    ("appliance", r"\bappliances?\b"),
]
COMPILED = [(name, re.compile(rx, re.I)) for name, rx in PATTERNS]

# 德语站（Amazon.de）零电池零电路 + 食品/驱虫红线词表。英文 PATTERNS 原样保留，DE 站点双语并行扫描。
GERMAN_PATTERNS = [
    ("de_akku", r"\bakkus?\b|\bakkubetrieben\b|\bwiederaufladbar\b"),
    ("de_batterie", r"\bbatterien?\b|\bbatteriebetrieben\b|\bbatterien?\s+(?:erforderlich|nötig|notwendig|enthalten)\b"),
    ("de_aufladbar", r"\baufladbar\w*\b|\bladen\b|\bladegerät\b|\bladekabel\b"),
    ("de_usb", r"\busb\b|\btype[\s-]*c\b"),
    ("de_led", r"\bled\b|\bleuchte\w*\b|\blampe\w*\b|\bglühbirne\w*\b|\bbleuchtung\b"),
    ("de_elektrisch", r"\belektrisch\w*\b|\belektro\w*\b|\belektronik\w*\b|\belektronisch\w*\b"),
    ("de_netzteil", r"\bnetzteil\w*\b|\bnetzgerät\w*\b|\bstromquelle\w*\b|\bstromversorgung\w*\b|\bspannung\w*\b|\bvolt\b|\bwatt\b"),
    ("de_ladekabel", r"\bladekabel\w*\b|\bkabel\w*\b|\bstecker\w*\b|\bsteckdose\w*\b"),
    ("de_motor", r"\bmotor\w*\b|\bantrieb\w*\b"),
    ("de_wärme", r"\bwärme(?!decke)\w*\b|\bwaerme(?!decke)\w*\b|\bwärm\w*\b|\bheiz\w*\b|\bheizung\w*\b|\bheizkissen\w*\b|\bheizdecke\w*\b|\baufheiz\w*\b"),
    ("de_stecker", r"\bstecker\w*\b|\bsteckdose\w*\b|\bkabelgebunden\w*\b"),
    ("de_gps", r"\bgps\b|\bbluetooth\b|\bwlan\b|\bwi-?fi\b|\bkabellos\w*\b"),
    ("de_automatisch", r"\bautomatisch\w*\b|\bsensor\w*\b|\bdigital\w*\b|\bprogrammierbar\w*\b"),
    # R2：DE 夜战实战抓到的电动宠物用品复合词（Trinkbrunnen/Katzenbrunnen/Wasserbrunnen/Futterautomat）
    ("de_pet_electric", r"\btrinkbrunnen\w*\b|\bkatzenbrunnen\w*\b|\bwasserbrunnen\w*\b|\bwasserfontäne\w*\b"
                        r"|\bwasserfontaene\w*\b|\bfutterautomat\w*\b|\bwasserspender\w*\b"),
    ("de_pumpe_filter", r"\bschwebepumpe\w*\b|\bwasserpumpe\w*\b|\bfilterpumpe\w*\b|\bumwälzpumpe\w*\b"),
]
COMPILED_DE = [(name, re.compile(rx, re.I)) for name, rx in GERMAN_PATTERNS]

# 英语排雷词库递归增量（保留原 PATTERNS 23 组不动，R2 增补 US rejected_battery.json 高频漏网/新词）
EXPANDED_EN_PATTERNS = [
    ("light_up", r"\blight[\s-]?up\b|\blighted\b|\bglow[\s-]?(?:board|pad|stick|in\s+the\s+dark)\b"),
    ("machine_tool", r"\b(?:sewing|embroidery|quilting|engraving|laser\s+cutting|die[\s-]?cutting|vinyl\s+cutting|book\s+binding|paper\s+shredding)\s+machines?\b"
                     r"|\bglue\s+guns?\b|\bhot\s+glue\b|\bwood[\s-]?burn(?:ing|er)?\b|\bpyrograph\w*\b"
                     r"|\bpottery\s+wheels?\b|\bheat\s+press(?:es)?\b|\bsoldering\b|\bhumidifiers?\b|\bair\s+purifiers?\b"),
]
COMPILED_EN_EXPANDED = [(name, re.compile(rx, re.I)) for name, rx in EXPANDED_EN_PATTERNS]

GERMAN_REDLINE_PATTERNS = [
    ("de_redline_food", r"\blebensmittel\w*\b|\bnahrungs(?:mittel|ergänzung|ergaenzung)\w*\b|\bessbar\w*\b|\btrinkbar\w*\b"
                       r"|\b(?:hunde|katzen|tier)futter\w*\b|\bfuttermittel\w*\b|\bleckerli\w*\b"),
    ("de_redline_pest", r"\binsektenschutz\w*\b|\binsektenabwehr\w*\b|\bschädlingsbekämpfung\w*\b|\bschaedlingsbekaempfung\w*\b"
                        r"|\bungeziefer\w*\b|\bmückenschutz\w*\b|\bmueckenschutz\w*\b|\binsektizid\w*\b|\brepellent\w*\b|\bvertreib\w*\b"
                        r"|\bfloh\w*\b|\bzecke\w*\b|\bungezieferschutz\w*\b|\bschädlings\w*\b"),
]
COMPILED_DE_REDLINE = [(name, re.compile(rx, re.I)) for name, rx in GERMAN_REDLINE_PATTERNS]

# V4.2 非电硬红线永久词库：医疗器械/体外诊断、香薰蜡块/化学品、食品/饮料/保健品/宠物食品（英德双语）
# 仅在标题/类目/详情属性/卖点上扫描（评论原文不触发通用食品/化学品词，避免误杀烧烤笼等真实评论）
NON_ELECTRIC_REDLINE_PATTERNS = [
    ("redline_medical_ivd",
     r"clinical\s+diagnostic|diagnostic\s+test\s+kits?|\bcovid(?:-?19)?\b|\brsv\b|\bflu\b|rapid\s+home\s+test"
     r"|\bantigen\b|medical\s+supplies|diagnostics\s*&\s*screening|laboratory\s+diagnostics|\bbluttest\w*\b|\bschnelltest\w*\b"),
    ("redline_wax_fragrance",
     r"\bwax\s+melts?\b|scented\s+(?:soy\s+)?wax|scented[^.|,]{0,40}candles?|\bsoy\s+wax\b|\bpearled\s+candle\b"
     r"|candle\s+making\s+(?:supplies|scents?|kits?)|\bessential\s+oils?\b|\bfragrance\s+oils?\b|\breed\s+diffusers?\b"
     r"|\bdiffuser\s+oils?\b|\broom\s+spray\b|\bair\s+freshener\b|\bduftwachs\b|\bätherisches?\s+öl\b|\bduftöl\b|\braumduft\b"),
    ("redline_chemical",
     r"\b(?:all[- ]purpose\s+|drain\s+|oven\s+|floor\s+)?cleaners?\b|\bdetergents?\b|\bchemicals?\b"
     r"|\bdisinfectants?\b|\bsolvents?\b|\bepoxy\s+resin\b|\bpipe\s+cleaners?\b"),
    ("redline_food_beverage_supplement",
     r"\bgrocer(?:y|ies)\b|gourmet\s+food|\bsnack\s+foods?\b|\bcand(?:y|ies)\b|\bchocolates?\b|\bcoffee\b|\btea\b"
     r"|\bbeverages?\b|\bsupplements?\b|\bvitamins?\b|protein\s+powders?|\bjerky\b|\bkibble\b"
     r"|(?:pet|dog|cat)\s+treats?\b|\bedible\b|(?:dog|cat|pet|baby)\s+food\b|\bseasonings?\b|\bhot\s+sauce\b"),
]
COMPILED_NON_ELECTRIC_REDLINE = [(name, re.compile(rx, re.I)) for name, rx in NON_ELECTRIC_REDLINE_PATTERNS]

NON_ELECTRIC_REDLINE_DE_PATTERNS = [
    ("de_redline_medical",
     r"\bbluttest\w*\b|\bschnelltest\w*\b|\bantigen\w*\b|\btestkit\w*\b|\bdiagnostik\w*\b|\bcovid\w*\b|\bcorona\w*\b"),
    ("de_redline_wax",
     r"\bduftwachs\w*\b|\bwachsmelt\w*\b|\bätherische[s]?\s+öl(?:e|s)?\b|\bduftöl\w*\b|\braumduft\w*\b"
     r"|\breed-?diffusor\w*\b|\bduftkerze\w*\b|\bkerzenwachs\w*\b"),
    ("de_redline_chemical",
     r"\breiniger\w*\b|\bwaschmittel\w*\b|\bchemikalien\w*\b|\bdesinfektionsmittel\w*\b|\blösungsmittel\w*\b"),
]
COMPILED_NON_ELECTRIC_REDLINE_DE = [(name, re.compile(rx, re.I)) for name, rx in NON_ELECTRIC_REDLINE_DE_PATTERNS]

REDLINE_CATEGORY_LABELS = {
    "redline_medical_ivd": "医疗器械/体外诊断",
    "redline_wax_fragrance": "香薰/蜡块/化学品",
    "redline_chemical": "化学品/清洁剂",
    "redline_food_beverage_supplement": "食品/饮料/保健品/宠物食品",
    "de_redline_medical": "医疗器械/体外诊断（德站）",
    "de_redline_wax": "香薰/蜡块/化学品（德站）",
    "de_redline_chemical": "化学品/清洁剂（德站）",
    "de_redline_food": "食品/饮料/保健品/宠物食品（德站）",
    "de_redline_pest": "驱虫/杀虫红线（德站）",
}


def is_redline_pattern(pattern):
    p = str(pattern or "")
    return p.startswith("redline_") or p.startswith("de_redline_")


def redline_category_label(pattern):
    p = str(pattern or "")
    if p in REDLINE_CATEGORY_LABELS:
        return REDLINE_CATEGORY_LABELS[p]
    if p.startswith("redline_"):
        return "非电硬红线"
    return "德站红线"

_GERMAN_BENIGN_RE = {
    "battery_negated": re.compile(
        r"(?:batterien?|akkus?)\s*(?:erforderlich|notwendig|nötig|enthalten)?\s*[:?,\s]*nein\b"
        r"|\bohne\s+batterie\w*\b|\bkeine\s+batterie\w*\b|\bnicht\s+(?:erforderlich|notwendig|enthalten|nötig)\b", re.I),
    "benign_heat_textile": re.compile(r"\bwärmedecke\w*\b|\bwarmdecke\w*\b|\bwärmflasche\w*\b", re.I),
}


def _is_benign_german_match(text, match, name):
    """德语否定语境/非电纺织品白名单：避免把「Batterien: Nein / Wärmedecke」误杀为带电。"""
    ctx = str(text)[max(0, match.start() - 90):min(len(text), match.end() + 90)]
    if name in ("de_batterie", "de_akku", "de_aufladbar", "de_netzteil"):
        if _GERMAN_BENIGN_RE["battery_negated"].search(ctx):
            return True
    if name == "de_wärme":
        if _GERMAN_BENIGN_RE["benign_heat_textile"].search(match.group(0) or "") or \
                _GERMAN_BENIGN_RE["benign_heat_textile"].search(ctx):
            return True
    return False

# 德语 product_info 属性键（出现即按对应语言规则扫描；值 + 键名一并纳入证据）
GERMAN_PRODUCT_INFO_KEYS = {
    "batterien erforderlich", "batterien notwendig", "batterie erforderlich",
    "stromquelle", "spannung", "stromversorgung", "betriebsart", "netzteil",
    "ladekabel", "akku", "batterie", "aufladbar", "elektrisch", "stecker",
    "motor", "wärme", "heizung", "automatisch", "gps", "led", "usb",
}


def normalize_site(site=None) -> str:
    s = str(site or "US").strip().upper()
    if s.startswith("DE") or s in ("AMAZON.DE", "GERMANY"):
        return "DE"
    return "US"


def _compiled_for_site(site):
    s = normalize_site(site)
    if s == "DE":
        return (COMPILED + COMPILED_EN_EXPANDED + COMPILED_NON_ELECTRIC_REDLINE
                + COMPILED_DE + COMPILED_DE_REDLINE + COMPILED_NON_ELECTRIC_REDLINE_DE)
    return COMPILED + COMPILED_EN_EXPANDED + COMPILED_NON_ELECTRIC_REDLINE

# 已知明确带电遗留与人工复核放行说明只保存在本机数据目录的
# config/battery_guard_overrides.json，不随仓库分发。
def _overrides_path():
    import os
    env = os.environ.get("GEWU_SELECTION_RADAR_HOME")
    if env:
        root = Path(env)
    else:
        try:
            from backend.db import STORAGE
            root = Path(STORAGE) / "selection-radar"
        except Exception:
            root = Path(__file__).resolve().parents[3] / "local-dev-data" / "selection-radar"
    return root / "config" / "battery_guard_overrides.json"


def _load_overrides():
    try:
        data = json.loads(_overrides_path().read_text(encoding="utf-8"))
        known = {str(x) for x in (data.get("known_reject") or []) if isinstance(x, str) and x}
        benign = {str(k): str(v) for k, v in (data.get("benign_overrides") or {}).items()
                  if isinstance(k, str) and isinstance(v, str)}
        return known, benign
    except Exception:
        return set(), {}


KNOWN_REJECT, BENIGN_OVERRIDES = _load_overrides()


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return None


def sentence_around(text: str, match: re.Match, pad: int = 110) -> str:
    start = max(0, match.start() - pad)
    end = min(len(text), match.end() + pad)
    return re.sub(r"\s+", " ", text[start:end]).strip()


def scan_text(text, source, field, layer, out, max_hits_per_pattern: int = 6, site="US"):
    if text is None:
        return
    text = str(text)
    if not text.strip():
        return
    for name, rx in _compiled_for_site(site):
        count = 0
        for m in rx.finditer(text):
            if name.startswith("de_") and _is_benign_german_match(text, m, name):
                continue
            if name == "redline_chemical":
                _ctx = str(text)[max(0, m.start() - 10):min(len(text), m.end() + 18)]
                if re.search(r"pipe\s+cleaner", _ctx, re.I):
                    continue
            out.append({
                "layer": layer,
                "source": source,
                "field": field,
                "pattern": name,
                "match": m.group(0),
                "evidence": sentence_around(text, m),
            })
            count += 1
            if count >= max_hits_per_pattern:
                break


def parse_product_info(raw):
    if raw in (None, "", [], {}):
        return {}
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, list):
        if len(raw) % 2 == 0 and all(isinstance(x, str) for x in raw):
            return {raw[i]: raw[i + 1] for i in range(0, len(raw), 2)}
        return {"items": raw}
    if isinstance(raw, str):
        try:
            v = json.loads(raw)
            if isinstance(v, list) and len(v) % 2 == 0 and all(isinstance(x, str) for x in v):
                return {v[i]: v[i + 1] for i in range(0, len(v), 2)}
            if isinstance(v, dict):
                return v
        except Exception:
            return {"raw": raw}
    return {}


def _unwrap_json(obj):
    """兼容 Sorftime {doc,data}、SellerSprite {code,message,data} 与裸 dict。"""
    if not isinstance(obj, dict):
        return obj
    if "doc" in obj and "data" in obj:
        return obj["data"]
    if "data" in obj and isinstance(obj["data"], dict) and "code" in obj:
        return obj["data"]
    if "data" in obj and isinstance(obj["data"], dict) and "asin" not in obj:
        return obj["data"]
    return obj


def extract_review_items(obj):
    """尽量从 SellerSprite / Sorftime 评论回执里提取评论数组。"""
    if isinstance(obj, list):
        return [x for x in obj if isinstance(x, dict)]
    if not isinstance(obj, dict):
        return []
    for key in ("items", "low_star_reviews", "all_reviews", "reviews"):
        val = obj.get(key)
        if isinstance(val, list):
            return [x for x in val if isinstance(x, dict)]
    for key in ("data", "raw_result", "result"):
        if key in obj:
            got = extract_review_items(obj[key])
            if got:
                return got
    content = obj.get("content")
    if isinstance(content, list):
        for blk in content:
            if isinstance(blk, dict) and blk.get("type") == "text":
                try:
                    payload = json.loads(blk.get("text") or "{}")
                except Exception:
                    continue
                got = extract_review_items(payload)
                if got:
                    return got
    return []


def _iter_review_texts(obj, source):
    for idx, it in enumerate(extract_review_items(obj)):
        yield "%s[%d].title" % (source, idx), it.get("title")
        yield "%s[%d].content" % (source, idx), it.get("content")


def collect_texts(item, paths=None, workspace_root=None, site=None):
    """返回 [(source, field, text, layer)]，覆盖标题/类目 + 详情/卖点/属性/评论。"""
    texts = []
    meta = item or {}
    p = paths or meta.get("paths") or {}
    site_norm = normalize_site(site or meta.get("site") or meta.get("marketplace") or "US")

    # ---- 第一层：标题 + 类目路径 ----
    for field in ("title", "category_path", "category_root"):
        val = meta.get(field)
        if val:
            texts.append(("meta.%s" % field, field, str(val), "layer1"))

    # ---- 第二层：详情 / 卖点 / 属性 / 描述 ----
    detail_raw = read_json(p.get("detail")) if p.get("detail") else None
    if detail_raw:
        d = _unwrap_json(detail_raw) or {}
        if isinstance(d, dict):
            for field in ("title", "sub_title", "description", "feature"):
                val = d.get(field)
                if isinstance(val, list):
                    for i, x in enumerate(val):
                        texts.append(("sorftime.product_detail", "%s[%d]" % (field, i), x, "layer2_detail"))
                elif val:
                    texts.append(("sorftime.product_detail", field, val, "layer2_detail"))

    asin_raw = read_json(p.get("asin_detail")) if p.get("asin_detail") else None
    if asin_raw:
        d = _unwrap_json(asin_raw) or {}
        if isinstance(d, dict):
            for field in ("title", "description"):
                val = d.get(field)
                if val:
                    texts.append(("sellersprite.asin_detail", field, val, "layer2_detail"))
            for i, feat in enumerate(d.get("features") or []):
                texts.append(("sellersprite.asin_detail", "features[%d]" % i, feat, "layer2_detail"))
            ov = d.get("overviews")
            if ov:
                if isinstance(ov, list):
                    for i, x in enumerate(ov):
                        texts.append(("sellersprite.asin_detail", "overviews[%d]" % i, x, "layer2_detail"))
                else:
                    texts.append(("sellersprite.asin_detail", "overviews", ov, "layer2_detail"))

    # 05 enrich 目录里的原始文件（未来增量新批次）
    if workspace_root:
        asin = meta.get("asin")
        env_dir = Path(workspace_root) / "data" / "enrich" / str(asin or "")
        if asin and env_dir.is_dir():
            d = read_json(env_dir / "ss_asin_detail.json")
            if isinstance(d, dict):
                for i, feat in enumerate(d.get("features") or []):
                    texts.append(("sellersprite.asin_detail", "features[%d]" % i, feat, "layer2_detail"))
                if d.get("title"):
                    texts.append(("sellersprite.asin_detail", "title", d["title"], "layer2_detail"))
                if d.get("overviews"):
                    texts.append(("sellersprite.asin_detail", "overviews", d["overviews"], "layer2_detail"))

        # Sorftime product_content 属性表（阶段 1 仅 ZipString 成功落盘）
        probe = Path(workspace_root) / "data" / "probe" / ("sf_product_content_flagged_zipstring_%s.json" % asin) if asin else None
        if probe and probe.is_file():
            raw = read_json(probe) or {}
            d = raw.get("data") if isinstance(raw.get("data"), dict) else raw
            if isinstance(d, dict):
                if d.get("description"):
                    texts.append(("sorftime.product_content", "description", d["description"], "layer2_detail"))
                for k, v in parse_product_info(d.get("product_info")).items():
                    texts.append(("sorftime.product_content", "product_info[%s]" % k, "%s: %s" % (k, v), "layer2_detail"))

    # 德语站 product_content / product_info（含 item 内嵌与 paths.product_content 原始回执）
    if site_norm == "DE":
        pc_candidates = []
        if p.get("product_content"):
            raw_pc = read_json(p.get("product_content"))
            if isinstance(raw_pc, dict):
                pc_candidates.append(raw_pc)
        if meta.get("product_content") and isinstance(meta.get("product_content"), dict):
            pc_candidates.append(meta["product_content"])
        for raw_pc in pc_candidates:
            d = _unwrap_json(raw_pc) or {}
            if isinstance(d, dict):
                if d.get("description"):
                    texts.append(("sorftime.product_content", "description", d["description"], "layer2_detail"))
                for k, v in parse_product_info(d.get("product_info")).items():
                    texts.append(("sorftime.product_content", "product_info[%s]" % k, "%s: %s" % (k, v), "layer2_detail"))
        for k, v in parse_product_info(meta.get("product_info")).items():
            texts.append(("meta.product_info", "product_info[%s]" % k, "%s: %s" % (k, v), "layer2_detail"))
        for k, v in parse_product_info(meta.get("property")).items():
            texts.append(("meta.property", "property[%s]" % k, "%s: %s" % (k, v), "layer2_detail"))

    # ---- 第二层：评论 ----
    for key, source in (("reviews_negative", "reviews.negative"), ("reviews_positive", "reviews.positive")):
        if p.get(key):
            raw = read_json(p[key])
            if raw is not None:
                for field, val in _iter_review_texts(raw, source):
                    texts.append((source, field, val, "layer2_review"))

    # 04/T3 Sorftime 全套评论摘要（比 SellerSprite 负评更全，用于补漏）
    if workspace_root and meta.get("asin"):
        summary_path = (Path(workspace_root) / "data" / "legacy" / "04" / "T3-新品收集分析与早报脚本"
                        / "raw" / "reviews_summary.json")
        if summary_path.is_file():
            summary = read_json(summary_path) or {}
            rec = summary.get(meta["asin"]) if isinstance(summary, dict) else None
            if isinstance(rec, dict):
                for field, val in _iter_review_texts(rec.get("low_star_reviews") or [], "sorftime.low_star_reviews"):
                    texts.append(("sorftime.low_star_reviews", field, val, "layer2_review"))

    return texts


def audit_product(item, paths=None, blacklist=None, override=None, workspace_root=None, site=None):
    """对单个商品执行双层排雷，返回可审计记录。site=US|DE 自动匹配双语词表。"""
    meta = item or {}
    asin = meta.get("asin") or ""
    site_norm = normalize_site(site or meta.get("site") or meta.get("marketplace") or "US")
    blacklist = blacklist or set()
    override_note = override or meta.get("manual_review") or BENIGN_OVERRIDES.get(asin)

    layer1_hits = []
    detail_hits = []
    review_hits = []
    redline_hits = []
    seen = set()
    for source, field, text, layer in collect_texts(meta, paths=paths, workspace_root=workspace_root, site=site_norm):
        bucket = []
        scan_text(text, source, field, layer, bucket, site=site_norm)
        for hit in bucket:
            key = (hit["source"], hit["field"], hit["pattern"], hit["match"].lower())
            if key in seen:
                continue
            seen.add(key)
            if is_redline_pattern(hit.get("pattern")):
                # V4.2：非电硬红线仅拦截标题/类目路径（避免详情/评论里的 coffee/cleaner 等泛词误杀杯子、缝纫包）
                if layer != "layer1":
                    continue
                hit = dict(hit)
                hit["redline_category"] = redline_category_label(hit.get("pattern"))
                redline_hits.append(hit)
            elif layer == "layer1":
                layer1_hits.append(hit)
            elif layer == "layer2_review":
                review_hits.append(hit)
            else:
                detail_hits.append(hit)

    blacklisted = asin in blacklist or asin in KNOWN_REJECT
    raw_flagged = bool(layer1_hits or detail_hits or review_hits or redline_hits)
    override_cleared = bool(override_note) and not blacklisted and not redline_hits and raw_flagged
    rejected = blacklisted or (raw_flagged and not override_cleared)

    reasons = []
    if asin in blacklist:
        reasons.append("blacklist:rejected_battery_audit")
    if asin in KNOWN_REJECT and asin not in blacklist:
        reasons.append("blacklist:known_reject")
    if layer1_hits:
        reasons.append("layer1:title_or_category")
    if detail_hits:
        reasons.append("layer2:detail_or_features")
    if review_hits:
        reasons.append("layer2:reviews")
    redline_categories = []
    if redline_hits:
        cats = sorted(set(str(h.get("pattern")) for h in redline_hits))
        for c in cats:
            reasons.append(c)
        for c in sorted(set(redline_category_label(x) for x in cats)):
            if c not in redline_categories:
                redline_categories.append(c)

    record = {
        "asin": asin,
        "site": site_norm,
        "title": meta.get("title") or "",
        "brand": meta.get("brand") or "",
        "category": meta.get("category_root") or meta.get("category") or "",
        "blacklisted": blacklisted,
        "rejected": rejected,
        "rejected_reasons": reasons,
        "redline_categories": redline_categories,
        "manual_override": override_cleared,
        "manual_review": override_note if override_note else None,
        "layer1_hits_total": len(layer1_hits),
        "layer2_detail_hits_total": len(detail_hits),
        "layer2_review_hits_total": len(review_hits),
        "redline_hits_total": len(redline_hits),
        "layer1_hits": layer1_hits[:30],
        "layer2_detail_hits": detail_hits[:30],
        "layer2_review_hits": review_hits[:30],
        "redline_hits": redline_hits[:30],
        "evidence_total": len(layer1_hits) + len(detail_hits) + len(review_hits) + len(redline_hits),
    }
    return record


def load_rejected_audit(path):
    raw = read_json(path) if path else None
    if not isinstance(raw, dict):
        return {"items": [], "asins": set()}
    items = [it for it in (raw.get("items") or []) if isinstance(it, dict)]
    return {"items": items, "asins": {it.get("asin") for it in items if it.get("asin")}}


def audit_pool(items, rejected_audit_path=None, workspace_root=None):
    """对候选池全量双层排雷，并加载黑名单；返回 clean / blocked / stats。"""
    bl = load_rejected_audit(rejected_audit_path)
    blacklist = bl["asins"]
    clean, blocked = [], []
    for item in items or []:
        rec = audit_product(item, paths=item.get("paths"), blacklist=blacklist, workspace_root=workspace_root,
                            site=item.get("site"))
        rec["override"] = rec.get("manual_review")
        if rec["rejected"]:
            blocked.append(rec)
        else:
            clean.append(rec)
    leaks = [r["asin"] for r in clean if r["rejected"] or r["blacklisted"]]
    stats = {
        "audited": len(clean) + len(blocked),
        "clean_count": len(clean),
        "blocked_count": len(blocked),
        "blacklist_count": len(blacklist),
        "leaks_in_clean": len(leaks),
    }
    return {
        "clean": clean,
        "blocked": blocked,
        "blacklist_asins": sorted(a for a in blacklist if a),
        "blacklist_items": bl["items"],
        "stats": stats,
    }


def assert_zero_battery_leaks(clean_records):
    """断言主可用池 0 带电漏网：任何未人工放行的命中都算漏网。"""
    leaks = []
    for rec in clean_records or []:
        if rec.get("rejected") or rec.get("blacklisted"):
            leaks.append(rec.get("asin"))
        elif rec.get("evidence_total", 0) > 0 and not rec.get("manual_override"):
            leaks.append(rec.get("asin"))
    if leaks:
        raise AssertionError("Battery leaks detected in clean pool: %s" % sorted(set(leaks)))
    return True
