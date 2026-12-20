"""SQLite storage for boards, tracking periods, snapshots and observations.

A board is identified by site + node and never duplicated. Each stretch of
monitoring is a tracking period (start day, interval, optional deadline), so a
board that was finished and later resumed keeps its history and only adds a new
period row.
"""
import contextlib
import json
import os
import re
import sqlite3
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

BEIJING = timezone(timedelta(hours=8))
ASIN = re.compile(r"[A-Z0-9]{10}")
SCHEMA_VERSION = 1
# Imported production archives are read-only: they never enter the collection queue.
ARCHIVE_SOURCE = "archive"

DOMAINS = {
    "US": "www.amazon.com", "UK": "www.amazon.co.uk", "DE": "www.amazon.de",
    "FR": "www.amazon.fr", "IT": "www.amazon.it", "ES": "www.amazon.es",
    "CA": "www.amazon.ca", "JP": "www.amazon.co.jp", "AU": "www.amazon.com.au",
    "MX": "www.amazon.com.mx", "BR": "www.amazon.com.br", "IN": "www.amazon.in",
    "AE": "www.amazon.ae",
}

BASE_SCHEMA = """
CREATE TABLE IF NOT EXISTS boards (
  id TEXT PRIMARY KEY, site TEXT NOT NULL, node TEXT NOT NULL, path TEXT NOT NULL,
  title TEXT NOT NULL, url TEXT NOT NULL, source TEXT NOT NULL, sort_order INTEGER NOT NULL,
  node_label TEXT, max_pages INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
  UNIQUE(site, node)
);
CREATE TABLE IF NOT EXISTS tracking_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board TEXT NOT NULL REFERENCES boards(id),
  start_day TEXT NOT NULL,
  interval_days INTEGER NOT NULL CHECK(interval_days >= 1),
  end_day TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  closed_at TEXT,
  note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_period
  ON tracking_periods(board) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
  board TEXT NOT NULL REFERENCES boards(id), day TEXT NOT NULL, ticket TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL, submitted_at TEXT NOT NULL, received_at TEXT, args TEXT NOT NULL,
  raw_path TEXT, raw_sha TEXT, request_id TEXT, charged INTEGER, remaining INTEGER,
  input_rows INTEGER, notes TEXT, comparable INTEGER NOT NULL DEFAULT 0,
  period_id INTEGER, trigger TEXT NOT NULL DEFAULT 'schedule',
  PRIMARY KEY (board, day)
);
CREATE TABLE IF NOT EXISTS observations (
  board TEXT NOT NULL, day TEXT NOT NULL, position INTEGER NOT NULL,
  asin TEXT NOT NULL, parent TEXT, title TEXT NOT NULL, brand TEXT, price REAL,
  currency TEXT, coupon TEXT, prime_price REAL, list_price REAL, deal_price REAL,
  big_rank INTEGER, big_node TEXT, small_rank INTEGER, rating REAL, rating_count INTEGER,
  listed TEXT, seller_country TEXT, fulfillment TEXT, seller_name TEXT,
  monthly_sales INTEGER, image_url TEXT, image_asset TEXT, image_status TEXT NOT NULL,
  PRIMARY KEY (board, day, position),
  FOREIGN KEY (board, day) REFERENCES runs(board, day)
);
CREATE INDEX IF NOT EXISTS observation_parent ON observations(board, parent, day);
CREATE INDEX IF NOT EXISTS observation_asin ON observations(asin, day);
CREATE TABLE IF NOT EXISTS page_runs (
  board TEXT NOT NULL, day TEXT NOT NULL, cursor INTEGER NOT NULL,
  ticket TEXT NOT NULL UNIQUE, state TEXT NOT NULL, submitted_at TEXT NOT NULL,
  received_at TEXT, args TEXT NOT NULL, raw_path TEXT NOT NULL, raw_sha TEXT,
  request_id TEXT, charged INTEGER, remaining INTEGER, input_rows INTEGER,
  valid_rows INTEGER, next_cursor INTEGER, notes TEXT,
  PRIMARY KEY (board, day, cursor), FOREIGN KEY (board, day) REFERENCES runs(board, day)
);
CREATE TABLE IF NOT EXISTS profiles (name TEXT PRIMARY KEY, filters TEXT NOT NULL, saved_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS labels (
  site TEXT NOT NULL, identity TEXT NOT NULL, label TEXT NOT NULL,
  PRIMARY KEY(site, identity, label)
);
CREATE TABLE IF NOT EXISTS setup_receipts (
  request_id TEXT PRIMARY KEY, node TEXT NOT NULL, charged INTEGER,
  remaining INTEGER, received_at TEXT, evidence TEXT NOT NULL
);
"""

MIGRATIONS = {
    # version -> list of statements applied when upgrading to that version
    1: [],
}


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def today():
    return datetime.now(BEIJING).date().isoformat()


def valid_day(value):
    if not isinstance(value, str):
        return False
    try:
        return date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def runtime(root):
    return Path(root).resolve() / "runtime"


def connect(folder):
    folder.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(folder / "rankmon.sqlite", timeout=15)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA journal_mode=WAL")
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if version == 0:
        db.executescript(BASE_SCHEMA)
        db.execute("PRAGMA user_version=%d" % SCHEMA_VERSION)
        db.commit()
    elif version < SCHEMA_VERSION:
        for target in range(version + 1, SCHEMA_VERSION + 1):
            for statement in MIGRATIONS.get(target, []):
                db.execute(statement)
        db.execute("PRAGMA user_version=%d" % SCHEMA_VERSION)
        db.commit()
    return db


@contextlib.contextmanager
def session(folder):
    db = connect(folder)
    try:
        with db:
            yield db
    finally:
        db.close()


def meta(db, key):
    row = db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row[0] if row else None


def save_meta(db, key, value):
    db.execute("INSERT INTO meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))


def atomic_write(path, content):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    name = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
            name = out.name
            out.write(content)
            out.flush()
            os.fsync(out.fileno())
        os.replace(name, path)
    finally:
        if name and Path(name).exists():
            Path(name).unlink()


def json_bytes(data):
    return (json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def clean_text(value):
    return " ".join(value.split()) if isinstance(value, str) and value.strip() else None


def identity(row):
    return row["parent"] or row["asin"]


def product_url(site, asin):
    return f"https://{DOMAINS[site]}/dp/{asin}" if ASIN.fullmatch(asin or "") else None


# ---------------------------------------------------------------------------
# Tracking periods and schedule grid
# ---------------------------------------------------------------------------

def active_period(db, board):
    row = db.execute(
        "SELECT * FROM tracking_periods WHERE board=? AND status='active' ORDER BY id DESC LIMIT 1",
        (board,)).fetchone()
    return dict(row) if row else None


def latest_period(db, board):
    row = db.execute(
        "SELECT * FROM tracking_periods WHERE board=? ORDER BY id DESC LIMIT 1", (board,)).fetchone()
    return dict(row) if row else None


def periods(db, board):
    return [dict(r) for r in db.execute(
        "SELECT * FROM tracking_periods WHERE board=? ORDER BY id", (board,))]


def period_life(db, board):
    """First monitoring day and optional deadline of the most recent period."""
    period = latest_period(db, board)
    if not period:
        return None, None
    return period["start_day"], period["end_day"]


def on_grid(period, day):
    if not period or day < period["start_day"]:
        return False
    if period["end_day"] and day > period["end_day"]:
        return False
    delta = (date.fromisoformat(day) - date.fromisoformat(period["start_day"])).days
    return delta % int(period["interval_days"]) == 0


def next_due_day(period, after=None):
    """First grid day strictly after `after` (default today) that is within the period."""
    if not period:
        return None
    base = date.fromisoformat(after or today())
    start = date.fromisoformat(period["start_day"])
    step = int(period["interval_days"])
    if base < start:
        candidate = start
    else:
        delta = (base - start).days
        candidate = start + timedelta(days=(delta // step) * step)
        if candidate <= base:
            candidate += timedelta(days=step)
    end = date.fromisoformat(period["end_day"]) if period["end_day"] else None
    if end and candidate > end:
        return None
    return candidate.isoformat()


def due_today(period, day=None):
    day = day or today()
    if not on_grid(period, day):
        return False
    if period["end_day"] and day > period["end_day"]:
        return False
    return True


def expire_periods(db, day=None):
    """Mark active periods whose deadline has passed as ended."""
    day = day or today()
    rows = db.execute(
        "SELECT id, end_day FROM tracking_periods WHERE status='active' AND end_day IS NOT NULL AND end_day < ?",
        (day,)).fetchall()
    for row in rows:
        db.execute("UPDATE tracking_periods SET status='ended', closed_at=? WHERE id=?", (now(), row["id"]))
    return len(rows)
