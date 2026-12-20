"""Rank monitor: storage, grid, collection, reports and workbench mount contract."""
import json
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

from backend.rank_monitor import collector, paged, report, runner, store
from backend.rank_monitor import boards as boards_mod


def fixture_boards():
    return [{"site": "US", "title": f"测试榜单 {n}", "url": f"https://www.amazon.com/zgbs/fashion/9000{n}",
             "path": f"100:200:9000{n}"} for n in range(1, 5)]


def response(node, key, level=12, changed=False, drop=False):
    item = {"asin": "B0TEST0003" if changed else "B0TEST0001", "parent": "B0TESTP001",
            "title": "测试泳衣三件套", "brand": "样例品牌", "price": 19.99, "currency": "USD",
            "primePrice": 17.99, "coupon": "[直降:2]", "bsr": 36000, "bsrId": "fashion",
            "subcategories": [{"code": node, "rank": level}], "availableDate": "2026-02-01",
            "sellerNation": "US", "fulfillment": "FBA", "rating": 4.5, "reviewCount": 20}
    other = dict(item, asin="B0TEST0002", parent="B0TESTP002", title="测试泳衣两件套", price=24.99,
                 primePrice=None, coupon=None, fulfillment="FBM", sellerNation="CN")
    return {"dataMode": "NEAR_30_DAYS", "dataMonth": None, "page": {"hasMore": False},
            "items": [item] if drop else [item, other],
            "billing": {"requestId": key, "chargedUnits": 0, "remainingUnits": None}}


def paged_response(board, cursor, size=100, has_more=None):
    has_more = cursor == 0 if has_more is None else has_more
    code, site = board["node"], board["site"]
    page = {"cursor": cursor, "size": 100, "hasMore": has_more, "truncated": False}
    if has_more:
        page["nextCursor"] = cursor + size
    items = [dict(asin=f"T{site}{n:07}", parent=f"P{site}{n:07}", title=f"测试商品 {n}",
                  price=9.99 + n % 31, currency="USD", brand="测试品牌", bsr=10000 + 3 * n,
                  bsrId="drugstore", subcategories=[{"code": code, "rank": n}], fulfillment="FBA",
                  sellerNation="US", availableDate="2026-11-01", nodeIdPath=board["path"])
             for n in range(cursor + 1, cursor + size + 1)]
    return dict(dataMode="NEAR_30_DAYS", dataMonth=None, page=page, items=items,
                billing={"requestId": f"fixture-{site}-{cursor}", "chargedUnits": 0})


class Base(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.folder = store.runtime(self.root)
        self.first = (date.fromisoformat(store.today()) - timedelta(days=1)).isoformat()

    def tearDown(self):
        self.temp.cleanup()

    def add(self, url="https://www.amazon.com/zgbs/fashion/90001", title="测试泳衣三件套",
            start=None, interval=1, end=None):
        with store.session(self.folder) as db:
            resolved = {"site": boards_mod.parse_board_url(url)[0],
                        "node": boards_mod.parse_board_url(url)[1],
                        "path": "100:200:90001", "title": title, "url": url,
                        "node_label": "Fashion", "max_pages": 1}
            return boards_mod.add_board(db, resolved, start_day=start or self.first,
                                        interval_days=interval, end_day=end)


class RegistrationTest(Base):
    def test_url_detection_rejects_wrong_host_and_missing_node(self):
        self.assertEqual(boards_mod.parse_board_url("https://www.amazon.de/zgbs/drugstore/2860618031")[:2],
                         ("DE", "2860618031"))
        with self.assertRaises(ValueError):
            boards_mod.parse_board_url("https://www.amazon.co.jp/gp/bestsellers/toys")
        with self.assertRaises(ValueError):
            boards_mod.parse_board_url("http://www.amazon.com/zgbs/fashion/90001")
        with self.assertRaises(ValueError):
            boards_mod.parse_board_url("https://evil.example.com/zgbs/fashion/90001")

    def test_same_board_resumes_without_new_row(self):
        first = self.add(start=self.first, interval=7, end=self.first)
        with store.session(self.folder) as db:
            boards_mod.end_period(db, first["board"])
        second = self.add(start=store.today(), interval=1)
        self.assertEqual(first["board"], second["board"])
        self.assertTrue(second["resumed"])
        with store.session(self.folder) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM boards").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT count(*) FROM tracking_periods").fetchone()[0], 2)

    def test_active_period_blocks_second_registration(self):
        self.add(interval=1)
        with self.assertRaises(ValueError):
            self.add(interval=1)


class GridTest(Base):
    def test_grid_days_and_deadline(self):
        period = {"start_day": "2026-12-01", "interval_days": 3, "end_day": "2026-12-10"}
        self.assertTrue(store.on_grid(period, "2026-12-01"))
        self.assertTrue(store.on_grid(period, "2026-12-04"))
        self.assertFalse(store.on_grid(period, "2026-12-05"))
        self.assertFalse(store.on_grid(period, "2026-12-11"))
        self.assertEqual(store.next_due_day(period, "2026-12-04"), "2026-12-07")
        self.assertEqual(store.next_due_day(period, "2026-12-09"), "2026-12-10")
        self.assertIsNone(store.next_due_day(period, "2026-12-10"))

    def test_weekly_grid_only_collects_on_anchor(self):
        self.add(start=self.first, interval=7)
        with store.session(self.folder) as db:
            due = collector.pending(db, self.first)
            self.assertEqual([b["id"] for b in due], ["US-90001"])
            self.assertEqual(collector.pending(db, store.today()), [])


class CollectionTest(Base):
    def take(self, day, value, board="US-90001"):
        with store.session(self.folder) as db:
            ticket = collector.reserve(db, self.folder, board, day=day)["ticket"]
        with store.session(self.folder) as db:
            return collector.ingest(db, self.folder, ticket, value)

    def test_ticket_idempotence_and_cost(self):
        self.add(interval=1)
        value = response("90001", "known-receipt")
        first = self.take(self.first, value)
        self.assertEqual(first["state"], "ok")
        with store.session(self.folder) as db:
            self.assertEqual(collector.ingest(db, self.folder, first["ticket"], value)["request_id"], "known-receipt")
            self.assertEqual(db.execute("SELECT count(*) FROM observations").fetchone()[0], 2)
            with self.assertRaises(ValueError):
                collector.reserve(db, self.folder, "US-90001", day=self.first)

    def test_parent_changes_and_missing(self):
        self.add(interval=1)
        self.take(self.first, response("90001", "first"))
        self.take(store.today(), response("90001", "second", level=8, changed=True, drop=True))
        with store.session(self.folder) as db:
            rows, missing = report.rows(db, dict(board="US-90001", day=store.today()))
            self.assertEqual(rows[0]["change"], "代表子体变化")
            self.assertIsNone(rows[0]["small_delta"])
            self.assertEqual(missing[0]["change"], "本次未见")
            self.assertEqual(rows[0]["open_url"], "https://www.amazon.com/dp/B0TEST0003")
            pivot = report.pivot(db, dict(board="US-90001"), ["seller_country", "fulfillment"], "date", "parents")
            self.assertEqual(sum(sum(r["values"]) for r in pivot["rows"]), 3)

    def test_partial_and_unknown(self):
        self.add(interval=1)
        value = response("90001", "one")
        value["items"][1]["subcategories"] = [{"code": "90002", "rank": 1}]
        self.assertEqual(self.take(self.first, value)["state"], "partial")
        other = response("90001", "two")
        del other["billing"]
        self.assertEqual(self.take(store.today(), other)["state"], "unknown")
        with store.session(self.folder) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM observations").fetchone()[0], 1)

    def test_archive_is_immutable(self):
        self.add(interval=1)
        with store.session(self.folder) as db:
            ticket = collector.reserve(db, self.folder, "US-90001", day=self.first)["ticket"]
        with store.session(self.folder) as db:
            collector.ingest(db, self.folder, ticket, response("90001", "stable"))
        with store.session(self.folder) as db:
            with self.assertRaises(ValueError):
                collector.ingest(db, self.folder, ticket, response("90001", "different"))


class PagedTest(Base):
    def test_two_pages_share_daily_snapshot(self):
        with store.session(self.folder) as db:
            resolved = {"site": "DE", "node": "2860618031", "path": "1:2:2860618031",
                        "title": "德国站 · 热水袋", "url": "https://www.amazon.de/zgbs/drugstore/2860618031",
                        "node_label": "Hot Water Bottles", "max_pages": 2}
            boards_mod.add_board(db, resolved, start_day=self.first, interval_days=1)
        with store.session(self.folder) as db:
            board = dict(db.execute("SELECT * FROM boards").fetchone())
        with store.session(self.folder) as db:
            first = paged.reserve(db, self.folder, board["id"], 0, day=self.first)
        with store.session(self.folder) as db:
            result = paged.ingest(db, self.folder, first["ticket"], paged_response(board, 0))
            self.assertEqual(result["next_cursor"], 100)
        with store.session(self.folder) as db:
            second = paged.reserve(db, self.folder, board["id"], 100, day=self.first)
        with store.session(self.folder) as db:
            paged.ingest(db, self.folder, second["ticket"], paged_response(board, 100))
        with store.session(self.folder) as db:
            run = db.execute("SELECT * FROM runs WHERE board=? AND day=?", (board["id"], self.first)).fetchone()
            self.assertEqual(run["state"], "ok")
            self.assertEqual(run["comparable"], 1)
            self.assertEqual(db.execute("SELECT count(*) FROM observations").fetchone()[0], 200)


class CredentialTest(unittest.TestCase):
    def test_missing_key_reports_not_configured(self):
        from backend.rank_monitor import credentials
        status = credentials.status()
        self.assertIn("configured", status)
        self.assertIn(status["source"], ("gewu_vault", "env", "unavailable"))


class McpClientTest(unittest.TestCase):
    def test_call_handshakes_before_first_tool_call(self):
        from backend.rank_monitor import mcp
        client = mcp.McpClient("http://127.0.0.1:1/mcp")
        seen = []

        def fake_rpc(method, params=None, notify=False):
            seen.append(method)
            if method == "tools/list":
                return {"tools": [{"name": "asin_list"}]}, {}
            if method == "tools/call":
                return {"isError": False, "content": []}, {}
            return {"protocolVersion": client.protocol}, {}

        client._rpc = fake_rpc
        client.call("asin_list", {"marketplace": "US"})
        self.assertEqual(seen[:2], ["initialize", "notifications/initialized"])
        self.assertIn("tools/call", seen)

    def test_unknown_tool_rejected_after_handshake(self):
        from backend.rank_monitor import mcp
        client = mcp.McpClient("http://127.0.0.1:1/mcp")

        def fake_rpc(method, params=None, notify=False):
            if method == "tools/list":
                return {"tools": [{"name": "category_search"}]}, {}
            return {}, {}

        client._rpc = fake_rpc
        with self.assertRaises(mcp.ProtocolError):
            client.call("asin_list", {})


class BoardResolveTest(unittest.TestCase):
    def test_keyword_candidates_put_leaf_suffix_first(self):
        from backend.rank_monitor import boards as boards_mod
        cands = boards_mod.keyword_candidates(None, "Clothing Shoes Jewelry Girls Tankini Sets")
        self.assertEqual(cands[0], "Tankini Sets")
        self.assertIn("Clothing Shoes Jewelry Girls Tankini Sets", cands)

    def test_resolve_board_uses_leaf_keyword_and_full_path(self):
        from backend.rank_monitor import boards as boards_mod

        class FakeClient:
            def __init__(self):
                self.calls = []

            def call(self, name, args):
                self.calls.append((name, args))
                return {"structuredContent": {"items": [
                    {"categoryId": "1:2:115815321011", "name": "Root:Leaf:Tankini Sets",
                     "nodePath": ["Root:Leaf:Tankini Sets"]},
                    {"categoryId": "9:9:999", "name": "Other", "nodePath": ["Other"]},
                ]}}

        client = FakeClient()
        url = "https://www.amazon.com/Best-Sellers-Clothing-Shoes-Jewelry-Girls-Tankini-Sets/zgbs/fashion/115815321011"
        resolved = boards_mod.resolve_board(client, url)
        self.assertEqual(resolved["path"], "1:2:115815321011")
        self.assertEqual(resolved["keyword"], "Tankini Sets")
        self.assertEqual(client.calls[0][0], "category_search")

    def test_resolve_board_refuses_when_no_path_matches(self):
        from backend.rank_monitor import boards as boards_mod

        class EmptyClient:
            def call(self, name, args):
                return {"structuredContent": {"items": []}}

        url = "https://www.amazon.com/zgbs/fashion/90001"
        with self.assertRaises(ValueError):
            boards_mod.resolve_board(EmptyClient(), url)


class PendingIsolationTest(Base):
    def test_default_boards_are_single_page_and_excluded_from_paged_queue(self):
        self.add(interval=1)
        with store.session(self.folder) as db:
            self.assertEqual(db.execute("SELECT source FROM boards").fetchone()[0], "sellersprite")
            self.assertEqual([b["id"] for b in collector.pending(db, self.first)], ["US-90001"])
            self.assertEqual(paged.pending(db, self.first), [])


if __name__ == "__main__":
    unittest.main()


def test_routes_render_views_and_export_under_prefix():
    from fastapi.testclient import TestClient
    from backend.app import app

    with TestClient(app) as client:
        status = client.get("/api/rank-monitor/status").json()
        assert "boards" in status and "scheduler" in status
        assert status["credential"]["source"] in ("gewu_vault", "env", "unavailable")

        page = client.get("/api/rank-monitor/page")
        assert page.status_code == 200
        assert "/api/rank-monitor/assets/theme.css" in page.text
        assert "/api/rank-monitor/assets/details.js" in page.text
        assert 'action="/api/rank-monitor/boards/add"' in client.get("/api/rank-monitor/page?view=boards").text

        css = client.get("/api/rank-monitor/assets/theme.css")
        assert css.status_code == 200 and "text/css" in css.headers["content-type"]
        assert client.get("/api/rank-monitor/page?view=nope").status_code == 400


def test_credentials_follow_workbench_vault_not_local_copy(tmp_path, monkeypatch):
    from backend import credential_vault
    from backend.rank_monitor import credentials

    path = tmp_path / "vault.dpapi"
    monkeypatch.setattr(credential_vault, "_vault_path", lambda: path)
    monkeypatch.setattr(credential_vault, "_protect", lambda data: b"TEST-VAULT:" + data[::-1])
    monkeypatch.setattr(credential_vault, "_unprotect",
                        lambda blob: blob[len(b"TEST-VAULT:"):][::-1] if blob.startswith(b"TEST-VAULT:") else (_ for _ in ()).throw(ValueError("bad")))
    monkeypatch.delenv("SELLERSPRITE_MCP_SECRET_KEY", raising=False)
    assert credentials.status()["configured"] is False
    credential_vault.set_secret("sellersprite", "mcp_secret_key", "vault-secret")
    assert credentials.status()["configured"] is True
    assert credentials.status()["source"] == "gewu_vault"
    assert credentials.mcp_headers() == {"secret-key": "vault-secret"}
    assert credentials.mcp_endpoint() == "https://mcp.sellersprite.com/v2/mcp"


def test_add_and_collect_actions_are_paid_external_effects():
    from backend.app import _external_service_for_request
    assert _external_service_for_request("POST", "/api/rank-monitor/boards/add") == "mcp"
    assert _external_service_for_request("POST", "/api/rank-monitor/boards/collect") == "mcp"
    assert _external_service_for_request("POST", "/api/rank-monitor/favorite") is None
    assert _external_service_for_request("GET", "/api/rank-monitor/page") is None


def test_invalid_form_actions_redirect_with_notice_instead_of_500():
    from fastapi.testclient import TestClient
    from backend.app import app

    with TestClient(app) as client:
        bad_favorite = client.post("/api/rank-monitor/favorite", data={"site": "US", "identity": "bad"},
                                   follow_redirects=False)
        assert bad_favorite.status_code == 303
        assert "/api/rank-monitor/page?" in bad_favorite.headers["location"]

        bad_favorite2 = client.post("/api/rank-monitor/favorite",
                                    data={"site": "US", "identity": "B000000001", "return": "https://evil.example/"},
                                    follow_redirects=False)
        assert bad_favorite2.status_code == 303
        assert bad_favorite2.headers["location"].startswith("/api/rank-monitor/page")

        missing_board = client.post("/api/rank-monitor/boards/end", data={"board": "US-1"},
                                    follow_redirects=False)
        assert missing_board.status_code == 303
        assert missing_board.headers["location"].startswith("/api/rank-monitor/page")


class ArchiveImportTest(unittest.TestCase):
    def test_archive_rows_unescape_and_never_queue_or_collect(self):
        from backend.rank_monitor import archive_import

        temp = tempfile.TemporaryDirectory()
        root = Path(temp.name)
        folder = store.runtime(root)
        archive = root / "archive"
        archive.mkdir()
        csv_path = archive / "production-observations.csv"
        csv_path.write_text(
            "board,day,position,asin,parent,title,brand,price,currency,coupon,prime_price,list_price,"
            "deal_price,big_rank,big_node,small_rank,rating,rating_count,listed,seller_country,"
            "fulfillment,monthly_sales,product_url,image_url\n"
            "US-90001,2026-12-10,1,B0TEST0001,B0TESTP001,Swim &amp; Set,Brand,19.99,USD,,,,,36000,fashion,12,4.5,20,"
            "2026-02-01,US,FBA,100,, \n"
            "US-90001,2026-12-10,2,B0TEST0002,B0TESTP002,Other,Brand,24.99,USD,,,,,36001,fashion,13,4.4,21,"
            "2026-02-02,US,FBM,90,, \n", encoding="utf-8")
        try:
            archive_import.import_all(archive, folder, cache_images=False)
            with store.session(folder) as db:
                board = db.execute("SELECT * FROM boards").fetchone()
                self.assertEqual(board["source"], store.ARCHIVE_SOURCE)
                titles = [r[0] for r in db.execute("SELECT title FROM observations ORDER BY position")]
                self.assertEqual(titles, ["Swim & Set", "Other"])
                self.assertEqual(db.execute("SELECT count(*) FROM tracking_periods").fetchone()[0], 1)
                self.assertEqual(collector.pending(db, "2026-12-10"), [])
                self.assertEqual(paged.pending(db, "2026-12-10"), [])
                with self.assertRaises(ValueError):
                    runner.collect_board(db, folder, "US-90001", day="2026-12-10")
                with self.assertRaises(ValueError):
                    runner.collect_manual(db, folder, "US-90001")
            from backend.rank_monitor import report
            with store.session(folder) as db:
                data = report.summary(db, "2026-12-10")
                self.assertEqual(data["boards"][0]["max_pages"], 1)
                self.assertEqual(data["boards"][0]["run"]["valid_rows"], 2)
                fallback = report.summary(db, "2026-01-01")
                self.assertTrue(fallback["day_adjusted"])
                self.assertEqual(fallback["day"], "2026-12-10")
        finally:
            temp.cleanup()

    def test_archive_board_overview_links_to_its_last_snapshot_day(self):
        from backend.rank_monitor import server as view

        temp = tempfile.TemporaryDirectory()
        root = Path(temp.name)
        folder = store.runtime(root)
        with store.session(folder) as db:
            db.execute("""INSERT INTO boards(id,site,node,path,title,url,source,sort_order,node_label,max_pages,created_at)
                          VALUES ('US-90002','US','90002','1:90002','Only Day','https://www.amazon.com/zgbs/90002',
                                  ?,1,NULL,1,'')""", (store.ARCHIVE_SOURCE,))
            db.execute("""INSERT INTO tracking_periods(board,start_day,interval_days,end_day,status,created_at,closed_at)
                          VALUES ('US-90002','2026-12-18',1,'2026-12-18','ended','','')""")
            db.execute("""INSERT INTO runs(board,day,ticket,state,submitted_at,args,raw_path,input_rows,notes,comparable,trigger)
                          VALUES ('US-90002','2026-12-18','t1','ok','','{}','raw/x.json',1,'',1,'archive')""")
            db.execute("""INSERT INTO observations(board,day,position,asin,parent,title,image_status)
                          VALUES ('US-90002','2026-12-18',1,'B0TEST0001','B0TESTP001','Item','未返回有效主图')""")
        try:
            with store.session(folder) as db:
                html = view.handle_get(folder, {"view": "today", "day": "2026-12-19"})[1]
            self.assertIn("day=2026-12-18", html)
            self.assertIn("已显示最近快照日 2026-12-18", html.replace("&#x27;", "'"))
        finally:
            temp.cleanup()
