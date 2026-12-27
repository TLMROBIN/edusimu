"""Synthetic-only integration checks. No external service or developer database."""

import copy
import json
import os
import re
import shlex
import tempfile
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from jose import jwk, jwt
from jsonschema import Draft202012Validator
from sqlalchemy import MetaData, create_engine, event, inspect, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session
from sqlalchemy.schema import CreateIndex, CreateTable
from uvicorn.main import main as uvicorn_cli

from backend.app import auth, init_db, integration_migration, main, oidc
from backend.app import integration as svc
from backend.app import integration_protocol as wire
from backend.app import integration_resources as resources
from backend.app.database import Base, get_db, settings
from backend.app.init_db import seed_textbook_nodes
from backend.app.integration_identity import campus_principal_tag, evidence, extract_campus_epoch_tag, resolve
from backend.app.integration_migration import migrate
from backend.app.integration_resources import POLICY, SEED, Catalogue, scan
from backend.app.models import (
    Animation,
    CampusAccount,
    CoursewareQuizAttempt,
    Subject,
    TextbookNode,
    User,
)

FIX = Path(__file__).parent / "fixtures"
CASES = wire.parse((FIX / "integration_v1.json").read_bytes())
API = "/api/integration/v1/"
ORIGIN = "http://127.0.0.1:18080"
ISSUER = "https://id.example.test/r"
PATH = "/edusimu/animations/9"


def sample(name, n=0):
    return copy.deepcopy([v for k, v in CASES if k == name][n])


def key(n):
    return bytes([n]) * 32


class Contract(unittest.TestCase):
    def test_3003_blocks_internal_routes_before_fallback(self):
        config = (Path(__file__).resolve().parents[2] / "nginx/edusimu.conf").read_text()
        deny = re.search(r"location ~ (\S+) \{\s*access_log off;\s*return 404;", config)
        self.assertIsNotNone(deny)
        for prefix in ("", "/physics", "/edusimu", "/studyagent"):
            for path in ("/api/internal", "/api/internal/", "/api/internal/v1/handoffs"):
                self.assertRegex(prefix + path, deny[1])
            self.assertNotRegex(prefix + "/api/integration/v1/config", deny[1])

    def test_pg_shape_checks_foreign_keys_without_attaching_them(self):
        db = Mock()
        foreign = []
        with patch.object(integration_migration, "_pg_definition", return_value=[[], []]):
            for statement in integration_migration.DDL:
                if statement.startswith("CREATE TABLE"):
                    name = statement.split("EXISTS ")[1].split("(")[0]
                    _, constraints = integration_migration._pg_expected(db, statement, name)
                    foreign.extend(constraints)
        self.assertEqual(
            foreign,
            [
                ["f", "FOREIGN KEY (local_user_id) REFERENCES users(id)"],
                ["f", "FOREIGN KEY (node_id) REFERENCES textbook_nodes(id)"],
                ["f", "FOREIGN KEY (animation_id) REFERENCES animations(id) ON DELETE CASCADE"],
            ],
        )
        self.assertEqual(db.execute.call_count, 9)
        for call in db.execute.call_args_list:
            ddl = str(call.args[0].compile(dialect=postgresql.dialect()))
            self.assertTrue(ddl.startswith("CREATE TEMP TABLE ") and ddl.endswith(" ON COMMIT DROP"))
            self.assertNotRegex(ddl, r"(?i)REFERENCES|es_expected_|DROP TABLE")

    def test_default_courseware_exclusions(self):
        excluded = POLICY["excluded_ids"]
        self.assertEqual(excluded, [104, 114, 145, 237, 342])
        for animation_id in (27, 135, 142, 155, 219, 374):
            self.assertNotIn(animation_id, excluded)

    def test_uvicorn_preserves_peer_and_disables_access_log(self):
        root = Path(__file__).resolve().parents[2]
        for path in ("nginx/edusimu-backend.service", "scripts/run_integration_local.sh"):
            with self.subTest(path=path):
                line = next(s for s in (root / path).read_text().splitlines() if "uvicorn app.main:app" in s)
                args = shlex.split(line.split("uvicorn ", 1)[1])
                with uvicorn_cli.make_context("uvicorn", args) as ctx:
                    self.assertFalse(ctx.params["proxy_headers"])
                    self.assertFalse(ctx.params["access_log"])

    def test_artifacts(self):
        for name, digest in [
            (
                "integration_v1.schema.json",
                "6689145cd340f6debec130066a50f114677cf6b96bbabee1674dac88fd00a4f4",
            ),
            ("integration_v1.json", "6ff5f7cc975004c944318e6d68b75172c09de729593aa0fae891100fc52c6b20"),
        ]:
            raw = (FIX / name).read_bytes()
            self.assertTrue(raw.endswith(b"\n"))
            self.assertEqual(wire.sha(raw), digest)
        self.assertEqual(
            (FIX / "integration_v1.schema.json").read_bytes(),
            (wire.DATA / "integration_v1.schema.json").read_bytes(),
        )
        self.assertEqual(
            wire.sha(wire.jcs(SEED)), "d4dbcd6246410e02b3413b8cf6897019bdeb618f241988921fd9a4a3b0ab74f7"
        )
        self.assertEqual(len(wire.DEFS["Code"]["enum"]), 158)
        Draft202012Validator.check_schema(wire.SCHEMA)

    def test_58_and_structural_negatives(self):
        self.assertEqual(len(CASES), 58)
        rejected = 0
        for name, data in CASES:
            with self.subTest(name=name):
                self.assertEqual(wire.validate(name, wire.parse(wire.jcs(data))), data)
                for k in data:
                    with self.assertRaises(wire.Denied):
                        wire.validate(name, {**data, k: {"bogus": []}})
                    rejected += 1
                with self.assertRaises(wire.Denied):
                    wire.validate(name, {**data, "!unknown": None})
        self.assertGreater(rejected, 130)
        for name, obj in [
            ("Identity", {**sample("Identity"), "campus_external_id": ""}),
            ("Receipt", {**sample("Receipt"), "day": "2026-02-31"}),
            ("ACard", {**sample("Animations")["animations"][0], "version": "q:1"}),
            ("Create", {**sample("Create"), "epoch_hash": None}),
            ("Create", {**sample("Create"), "identity": sample("Create", 1)["identity"]}),
            ("Create", {**sample("Create"), "nav_id": str(uuid.uuid4())}),
            ("Create", {k: v for k, v in sample("Create").items() if k != "context"}),
            ("Context", {"context": sample("Create", 3)["context"]}),
            (
                "TrialResult",
                {**sample("TrialResult"), "state": "open", "trial": sample("Submitted")["trial"]},
            ),
            ("SARef", dict(kind="chat", conversation_id=1.0, message_id=1)),
            ("Code", "K.PEP2019.R1.C01.S99"),
            ("Consume", {**sample("Consume"), "target_path": "/physics/app?module=wrong&trial=1"}),
            ("ParameterSchema", {"speed": {"type": "number", "min": 8, "max": 7}}),
        ]:
            with self.subTest(name=name), self.assertRaises(wire.Denied):
                wire.validate(name, obj)
        for value in (
            b'{"x":1,"x":2}',
            b"1e400",
            b"NaN",
            b"Infinity",
            b"9007199254740992",
            b'"\\ud800"',
            b'"\xff"',
        ):
            with self.assertRaises(wire.Denied):
                wire.parse(value)
        for value in (
            "//bad",
            "/physics/app?module=wrong&module=bank",
            "/studyagent/student?c=1%252f",
            "/physics/app?next=x",
            "/physics/app?trial=../1",
            "/physics/app?start_question=x",
            "/edusimu/animations/9?back_id=1",
            "/studyagent/student",
            "/edusimu/animations/9#msg-0",
        ):
            with self.assertRaises(wire.Denied):
                wire.path(value, True)

    def test_vectors(self):
        c = sample("Create")
        raw = wire.jcs(c).encode()
        digest = wire.sha(raw)
        self.assertEqual(digest, "684817f01bb4450585b7c8b1fa67fc0c1b91c6389a5eae02ec76857ce78ecb4d")
        epoch = wire.b64(key(1))
        self.assertEqual(wire.sha(epoch), c["epoch_hash"])
        proof = wire.prf(key(2), "proof-v1", "edusimu", "hsp", c["nav_id"], c["issued_ms"], c["epoch_hash"])
        self.assertEqual(wire.sha(proof), c["proof_hash"])
        ticket = wire.prf(
            key(3), "ticket-v1", "edusimu", "hsp", c["request_id"], c["nav_id"], c["issued_ms"], digest
        )
        self.assertEqual(ticket, sample("Created")["handoff_id"])
        self.assertEqual(
            wire.sha(ticket), "b32c7c98deb30cddc7765e0ba96855121fa6157e99d4d1be676c17ae959e04c0"
        )
        args = (1800000000, wire.b64(key(0)), wire.INTERNAL + "handoffs", raw)
        self.assertEqual(
            wire.signature(key(4), "edusimu", "hsp", *args),
            "27bd6c679d97927819bba71046d2df1a9f8082b759ae82f62b4ec2b20b05b433",
        )
        response = wire.jcs(sample("Created")).encode()
        sig = wire.signature(key(4), "hsp", "edusimu", *args, 200, response)
        self.assertEqual(sig, "5863051753bf94754f1671d183db8a1666e08e42a5ca29fff5903b7f0501210e")
        self.assertNotEqual(sig, wire.signature(key(4), "hsp", "edusimu", *args, 201, response))

    def test_network_allowlist(self):
        good = "http://127.0.0.1:18765"
        bad = [
            "http://localhost:80",
            "http://127.1:80",
            "http://8.8.8.8:80",
            "http://169.254.1.1:8080",
            "http://user@10.0.0.1:80",
            "http://10.0.0.1:80/",
            "http://10.0.0.1",
            "http://10.0.0.1:80?a=1",
        ]
        with patch.dict(
            os.environ, INTEGRATION_HTTP_ORIGINS=",".join([good, *bad]), INTEGRATION_ALLOW_INTRANET_HTTP="1"
        ):
            self.assertEqual(wire.origin(good, True), good)
            for url in bad:
                with self.assertRaises(wire.Denied):
                    wire.origin(url, True)
            os.environ["INTEGRATION_ALLOW_INTRANET_HTTP"] = "0"
            with self.assertRaises(wire.Denied):
                wire.origin(good, True)


class Integration(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.root = root
        campus = root / "campus.json"
        campus.write_text(
            json.dumps(
                dict(
                    token_url="https://test.invalid/token", school_id="school1", project_id="es", roster={}
                )
            )
        )
        cfg = dict(
            ENABLED="1",
            PUBLIC_ORIGIN=ORIGIN,
            SCHOOL_ID="demo",
            USER_KEYS="*",
            HANDOFF_ENABLED="1",
            RECOMMENDATIONS_ENABLED="1",
            CAMPUS_BRIDGE_ENABLED="1",
            IDENTITY_FILE="",
            LOCAL_KEY=wire.b64(key(2)),
            HSP_EDUSIMU_KEY=wire.b64(key(4)),
            EDUSIMU_STUDYAGENT_KEY=wire.b64(key(5)),
            HSP_BASE_URL="http://127.0.0.1:18765",
            STUDYAGENT_BASE_URL="http://127.0.0.1:18002",
            ALLOW_INTRANET_HTTP="1",
            HTTP_ORIGINS="http://127.0.0.1:18765,http://127.0.0.1:18002",
        )
        self.enterContext(patch.dict(os.environ, {"INTEGRATION_" + k: v for k, v in cfg.items()}))
        self.enterContext(
            patch.multiple(
                settings,
                oidc_enabled=True,
                oidc_issuer=ISSUER,
                secret_key=wire.b64(key(7)),
                oidc_redirect_uri=ORIGIN + "/edusimu/api/auth/oidc/callback",
                upload_dir=str(root),
                campus_sso_config_file=str(campus),
            )
        )
        engine = create_engine(
            "sqlite:///" + str(root / "test.db"), connect_args={"check_same_thread": False}
        )
        self.engine = engine
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.file = root / "test.html"
        self.file.write_text("<title>质点与参考系</title>")
        with Session(engine) as db:
            db.add_all(
                [
                    Subject(id=i, name=k, display_name=k)
                    for i, k in enumerate(("physics", "math", "biology", "english", "chemistry"), 1)
                ]
            )
            db.commit()
            seed_textbook_nodes(db)
            node = db.scalar(select(TextbookNode.id).where(TextbookNode.name == "1. 质点 参考系"))
            self.node = node
            db.add(
                Animation(
                    id=9,
                    title="质点与参考系",
                    file_path=str(self.file),
                    subject_id=1,
                    textbook_node_id=node,
                    review_status="approved",
                    validation_status="passed",
                    is_published=True,
                )
            )
            self.tokens = []
            for n in (1, 2):
                u = User(id=n, username=f"student{n}", password_hash="none", role="student", is_active=True)
                db.add(u)
                db.flush()
                db.add(CampusAccount(school_id="school1", number=f"n{n}", external_id=f"ext{n}", user_id=n))
                self.tokens.append(auth.verified_token(u, "campus", scid="school1", external_id=f"ext{n}"))
            db.commit()
        self.stats = migrate(engine)
        with Session(engine) as db:
            for n in (1, 2):
                db.execute(
                    text("INSERT INTO integration_oidc_binding VALUES('demo',:i,:s,:u)"),
                    dict(i=ISSUER, s=f"s{n}", u=n),
                )
            db.commit()
            self.item = Catalogue(db).get(9)

        def local():
            with Session(engine) as db:
                yield db

        self.enterContext(patch.dict(main.app.dependency_overrides, {get_db: local}))

        self.peer = "127.0.0.1"

        async def loopback(scope, receive, send):
            if scope["path"].startswith("/edusimu/api/auth/"):
                scope["path"] = scope["path"][8:]
                scope["raw_path"] = scope["raw_path"][8:]
            scope["client"] = (self.peer, 10001)
            await main.app(scope, receive, send)

        self.client = TestClient(loopback, base_url=ORIGIN, follow_redirects=False)
        self.internal = TestClient(loopback, base_url=ORIGIN)
        self.addCleanup(self.internal.close)
        self.addCleanup(self.client.close)
        self.epoch = wire.opaque()
        self.proof = wire.opaque()

    def web(self, url, body=None, user=None, extra=None, method=None):
        h = {"Origin": ORIGIN, "X-Campus-Request": "1", "X-Forwarded-Prefix": "/edusimu"}
        if user:
            h["Authorization"] = "Bearer " + self.tokens[user - 1]
        h.update(extra or {})
        return self.client.request(method or ("GET" if body is None else "POST"), url, headers=h, json=body)

    def send(self, route, data, src="hsp", nonce=None, check=True):
        raw = wire.jcs(data).encode()
        path = wire.INTERNAL + route
        nonce = nonce or wire.opaque()
        h = wire.headers(wire.pair(src), src, "edusimu", nonce, path, raw)
        r = self.internal.post(path, content=raw, headers={**h, "Content-Type": "application/json"})
        if check:
            self.assertEqual(r.headers.get("X-Integration-From"), "edusimu", r.text)
            self.assertEqual(r.headers.get("X-Integration-To"), src)
            self.assertEqual(r.headers.get("X-Integration-Nonce"), nonce)
            sig = wire.signature(
                wire.pair(src),
                "edusimu",
                src,
                r.headers["X-Integration-Time"],
                nonce,
                path,
                raw,
                r.status_code,
                r.content,
            )
            self.assertEqual(r.headers["X-Integration-Signature"], sig)
        return r

    def request(self, campus=True, t=None):
        c = sample("Create", 4)
        c["target"]["version"] = self.item["card"]["version"]
        c["issued_ms"] = t or wire.now()
        if campus:
            c["identity"]["integration_auth"] = "campus"
            c.update(
                proof_hash=wire.sha(self.proof),
                epoch_hash=wire.sha(self.epoch),
                proof_expires_ms=c["issued_ms"] + 120000,
            )
        return c

    def ticket(self, c=None):
        c = c or self.request()
        r = self.send("handoffs", c)
        self.assertEqual(r.status_code, 200, r.text)
        nav = c["nav_id"]
        url = API + "handoffs/" + r.json()["handoff_id"] + "/consume"
        body = dict(consume_id=nav, nav_id=nav, target_path=PATH, return_to=c["return_to"])
        return url, body, {"Cookie": f"{svc.EPOCH}={self.epoch}; {svc.PROOF}{nav}={self.proof}"}

    def change(self, **changes):
        with Session(self.engine) as db:
            a = db.get(Animation, 9)
            for k, v in changes.items():
                setattr(a, k, v)
            db.commit()

    def test_init_releases_existing_node_read_even_on_error(self):
        with patch.object(init_db, "engine", self.engine), Session(self.engine) as db:
            init_db.init_database(db)
            self.assertFalse(db.in_transaction())
            self.assertEqual(self.engine.pool.checkedout(), 0)

            def failing_seed(session):
                session.query(TextbookNode).count()
                raise RuntimeError("seed failed")

            with patch.object(init_db, "seed_textbook_nodes", failing_seed):
                with self.assertRaisesRegex(RuntimeError, "seed failed"):
                    init_db.init_database(db)
            self.assertFalse(db.in_transaction())
            self.assertEqual(self.engine.pool.checkedout(), 0)

    def test_startup_closes_session_before_existing_schema_migration(self):
        db = Session(self.engine)
        self.addCleanup(db.close)
        calls = []

        def initialize(session):
            session.query(TextbookNode).count()
            calls.append("init")

        def check_migration(engine, report):
            self.assertIs(engine, self.engine)
            self.assertFalse(report)
            self.assertFalse(db.in_transaction())
            self.assertEqual(engine.pool.checkedout(), 0)
            calls.append("migrate")

        with (
            patch.object(main, "SessionLocal", return_value=db),
            patch.object(main, "init_database", initialize),
            patch.object(main.app, "state"),
            patch.object(wire, "enabled", return_value=False),
            patch.object(integration_migration, "migrate", check_migration),
        ):
            main.startup()
        self.assertEqual(calls, ["init", "migrate"])

    def test_ready_migration_issues_no_ddl_with_concurrent_reader(self):
        statements = []

        def capture(conn, cursor, statement, parameters, context, executemany):
            statements.append(statement)

        with self.engine.connect() as reader:
            # A rollback journal blocks every BEGIN IMMEDIATE commit behind a reader.
            self.assertEqual(reader.exec_driver_sql("PRAGMA journal_mode=WAL").scalar(), "wal")
            reader.exec_driver_sql("BEGIN")
            for table in ("textbook_nodes", "users", "animations"):
                reader.exec_driver_sql(f"SELECT count(*) FROM {table}").scalar()
            event.listen(self.engine, "before_cursor_execute", capture)
            try:
                self.assertEqual(migrate(self.engine), self.stats)
            finally:
                event.remove(self.engine, "before_cursor_execute", capture)
        self.assertNotRegex("\n".join(statements), r"(?im)^\s*(CREATE|DROP|ALTER)\b|es_expected_")

    def test_migration_repeat_legacy_pg_compile(self):
        def snapshot():
            with self.engine.connect() as db:
                return db.execute(text("SELECT * FROM sqlite_master ORDER BY name")).all()

        before = snapshot()
        self.assertEqual(migrate(self.engine), self.stats)
        self.assertEqual(snapshot(), before)
        self.assertEqual(
            [
                self.stats[k]
                for k in ("matched", "confirmed", "pending", "eligible", "missing", "ambiguous")
            ],
            [127, 125, 2, 1, 0, 0],
        )
        with Session(self.engine) as db:
            self.assertEqual(db.get(Animation, 9).title, "质点与参考系")
            self.assertEqual(db.execute(text("PRAGMA foreign_key_check")).all(), [])
            self.assertEqual(db.execute(text("PRAGMA integrity_check")).scalar(), "ok")
            db.execute(
                text("UPDATE integration_node_map SET status='rejected',map_version=2 WHERE node_id=:n"),
                {"n": self.node},
            )
            db.commit()
        self.assertEqual(migrate(self.engine)["rejected"], 1)
        md = MetaData()
        md.reflect(
            self.engine,
            only=[n for n in inspect(self.engine).get_table_names() if n.startswith("integration_")],
        )
        tables = [t for t in md.tables.values() if t.name.startswith("integration_")]
        indexes = [i for t in tables for i in t.indexes]
        self.assertEqual((len(tables), len(indexes)), (9, 3))
        for obj in [*(CreateTable(t) for t in tables), *(CreateIndex(i) for i in indexes)]:
            self.assertIn("CREATE", str(obj.compile(dialect=postgresql.dialect())))

    def test_schema_collision_rolls_back(self):
        with self.engine.begin() as conn:
            conn.execute(text("DROP TABLE integration_nonce"))
            conn.execute(text("ALTER TABLE integration_nav ADD COLUMN unexpected TEXT"))
        with self.assertRaises(RuntimeError):
            migrate(self.engine)
        self.assertFalse(inspect(self.engine).has_table("integration_nonce"))

    def test_physics_only_all_surfaces(self):
        for subject in (2, 3, 4, 5):
            self.change(subject_id=subject)
            response = self.web("/api/animations/9", user=1)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertIsNone(response.json()["integration"])
            self.assertEqual(self.send("animations/search", sample("Search")).json(), {"animations": []})
        self.change(subject_id=1)
        for title in (
            "系统天文课程",
            "天 文 课",
            "日地月",
            "Ａｓｔｒｏｎｏｍｙ",
            "高中数学",
            "化学",
            "生物学",
            "英语",
        ):
            self.change(title=title + " 参考系")
            self.assertIsNone(self.web("/api/animations/9", user=1).json()["integration"])
            self.assertEqual(self.send("handoffs", self.request()).status_code, 403)
            with Session(self.engine) as db:
                scan(db)
        self.assertEqual(
            self.send("animations/feed", sample("FeedRequest"), "studyagent").json()["items"], []
        )
        self.change(title="参考系")
        for field, value, original in (
            ("review_status", "pending_review", "approved"),
            ("validation_status", "failed", "passed"),
            ("is_published", False, True),
            ("textbook_node_id", None, self.node),
        ):
            self.change(**{field: value})
            self.assertEqual(self.send("animations/search", sample("Search")).json()["animations"], [])
            self.change(**{field: original})

    def test_feed_update_withdrawal_and_check(self):
        url, body, proof = self.ticket()
        self.assertEqual(len(self.send("animations/search", sample("Search")).json()["animations"]), 1)
        candidate = sample("Search", 1)
        self.assertEqual(self.send("animations/search", candidate, "studyagent").json()["animations"], [])
        check = sample("Check", 1)
        check.update(version=self.item["card"]["version"])
        self.assertEqual(self.send("contexts/check", check, "studyagent").json(), {"allowed": True})
        with Session(self.engine) as db:
            scan(db)
        self.file.write_text("<title>参考系</title>修改")
        self.assertEqual(self.web(url, body, extra=proof).status_code, 409)
        self.assertEqual(self.send("contexts/check", check, "studyagent").status_code, 409)
        with Session(self.engine) as db:
            scan(db)
        self.change(is_published=False)
        self.assertEqual(self.web(url, body, extra=proof).status_code, 410)
        with Session(self.engine) as db:
            scan(db)
            scan(db)
        page = self.send("animations/feed", sample("FeedRequest"), "studyagent").json()
        self.assertEqual([c["op"] for c in page["items"]], ["upsert", "delete", "upsert", "delete"])
        self.assertEqual([c["seq"] for c in page["items"]], [1, 2, 3, 4])
        self.assertEqual(page["next_after"], 4)
        self.assertFalse(page["has_more"])

    def test_nonce_replay_and_headers(self):
        data = sample("Search")
        nonce = wire.opaque()
        self.assertEqual(self.send("animations/search", {}, nonce=nonce).status_code, 422)
        self.assertEqual(
            self.send("animations/search", data, nonce=nonce).json()["error"], "nonce_replayed"
        )
        route = wire.INTERNAL + "animations/search"
        raw = wire.jcs(data).encode()
        h = wire.headers(key(4), "hsp", "edusimu", wire.opaque(), route, raw)
        h["Content-Type"] = "application/json"
        for path in (
            route + "/",
            route + "?x=1",
            "/edusimu" + route,
            "/physics" + route,
            "/studyagent" + route,
        ):
            self.assertEqual(self.client.post(path, content=raw, headers=h).status_code, 404)
        for body, headers in (
            (raw + b" ", h),
            (raw, {**h, "X-Integration-To": "hsp"}),
            (raw, list(h.items()) + [("X-Integration-Time", "1")]),
        ):
            self.assertEqual(self.client.post(route, content=body, headers=headers).status_code, 401)
        with patch.object(wire, "now", return_value=wire.now() + 61000):
            self.assertEqual(self.client.post(route, content=raw, headers=h).json()["error"], "clock_skew")

    def test_consume_once_and_lost_delivery(self):
        c = self.request()
        url, body, h = self.ticket(c)
        self.assertEqual(self.ticket(c)[0], url)
        self.assertEqual(
            self.send(
                "handoffs",
                {**c, "issued_ms": c["issued_ms"] + 1, "proof_expires_ms": c["proof_expires_ms"] + 1},
            ).status_code,
            409,
        )
        self.assertEqual(
            self.web(url, body, extra={"Cookie": h["Cookie"] + "; " + h["Cookie"]}).status_code, 400
        )
        self.assertEqual(self.web(url, body, user=2).status_code, 409)
        r = self.web(url, body, 2, h)
        self.assertEqual(r.status_code, 200, r.text)
        delivered = r.json()["session"]["token"]
        self.assertEqual(auth.decode_token(delivered).local_user_id, 1)
        self.assertEqual(self.web(url, body, extra=h).status_code, 401)
        self.assertIsNone(self.web(url, body, user=1).json()["session"])
        self.assertEqual(self.send("handoffs", c).json()["error"], "handoff_used")
        with Session(self.engine) as db:
            row = db.execute(text("SELECT * FROM integration_handoff")).mappings().one()
            for k in ("epoch_hash", "proof_hash", "proof_expires_ms", "payload_json"):
                self.assertIsNone(row[k])
            self.assertIsNone(json.loads(row["result_json"])["session"])
            self.assertNotIn(delivered, str(row))
        self.assertEqual(self.web("/api/auth/me", user=2).status_code, 401)

    def test_two_tabs(self):
        url, body, h = self.ticket()
        with ThreadPoolExecutor(2) as pool:
            statuses = list(pool.map(lambda _: self.web(url, body, extra=h).status_code, range(2)))
        self.assertEqual(sorted(statuses), [200, 401])

    def test_proof_expired_bad_epoch_and_ticket_expiry(self):
        c = self.request(t=wire.now() - 120000)
        url, body, h = self.ticket(c)
        self.assertEqual(self.web(url, body, extra=h).status_code, 401)
        self.assertEqual(self.web(url, body, extra={"Origin": "http://bad"}).status_code, 403)
        with patch.object(svc, "now", return_value=c["issued_ms"] + 300000):
            self.assertEqual(self.web(url, body, extra=h).status_code, 410)
        self.assertEqual(self.web(url, body, 1).status_code, 200)

    def test_gateway_epoch_and_proof_use_direct_peer_not_forwarded_client(self):
        browser = {"X-Forwarded-For": "10.10.20.30"}
        spoof = {"X-Forwarded-For": "127.0.0.1"}
        self.peer = "10.10.20.30"
        self.assertNotIn(svc.EPOCH, self.web(API + "config", user=1, extra=spoof).cookies)
        self.peer = "127.0.0.1"
        config = self.web(API + "config", user=1, extra=browser)
        self.assertEqual(config.status_code, 200, config.text)
        self.assertNotIn(svc.EPOCH, config.cookies)
        self.epoch = "a" * 32 + campus_principal_tag("school1", "ext1")
        url, body, proof = self.ticket()
        self.peer = "10.10.20.30"
        self.assertEqual(self.web(url, body, extra={**proof, **spoof}).status_code, 401)
        self.peer = "127.0.0.1"
        result = self.web(url, body, extra={**proof, **browser})
        self.assertEqual(result.status_code, 200, result.text)
        session = auth.decode_token(result.json()["session"]["token"])
        self.assertEqual(session.local_user_id, 1)
        self.assertEqual(session.auth_source, "campus_sso")
        self.assertEqual(session.ceh, wire.sha(self.epoch))
        self.assertNotIn(svc.EPOCH, result.cookies)

    def test_gateway_invalidates_old_campus_tokens_across_all_browser_api_paths(self):
        same = "a" * 32 + campus_principal_tag("school1", "ext1")
        switched = "b" * 32 + campus_principal_tag("school1", "ext2")
        for endpoint in ("/api/auth/me", API + "config", "/api/animations/9"):
            for bound, epoch, status in (
                (True, same, 200), (True, switched, 401), (True, None, 401),
                (False, same, 200), (False, None, 200), (False, switched, 401),
                (False, wire.opaque(), 200), (False, switched.upper(), 200),
            ):
                with Session(self.engine) as db:
                    candidate = auth.verified_token(
                        db.get(User, 1), "campus", scid="school1", external_id="ext1",
                        campus_epoch=same if bound else None,
                    )
                headers = {"Authorization": "Bearer " + candidate}
                if epoch:
                    headers["Cookie"] = f"{svc.EPOCH}={epoch}"
                with self.subTest(endpoint=endpoint, status=status):
                    response = self.web(endpoint, extra=headers)
                    self.assertEqual(response.status_code, status, response.text)
                    if status == 401:
                        self.assertEqual(response.json()["error"], "campus_session_invalidated")
        self.peer = "10.10.20.30"
        with Session(self.engine) as db:
            fresh = auth.verified_token(db.get(User, 1), "campus", scid="school1", external_id="ext1", campus_epoch=same)
        self.assertEqual(self.web("/api/auth/me", extra={"Authorization": "Bearer " + fresh}).status_code, 200)

    def test_gateway_epoch_mismatch_persists_jti_after_denial_on_each_api_path(self):
        same = "a" * 32 + campus_principal_tag("school1", "ext1")
        switched = "b" * 32 + campus_principal_tag("school1", "ext2")
        for endpoint, epoch in (
            ("/api/auth/me", None), (API + "config", None),
            ("/api/auth/me", same), (API + "config", same),
        ):
            with self.subTest(endpoint=endpoint), Session(self.engine) as db:
                token = auth.verified_token(
                    db.get(User, 1), "campus", scid="school1", external_id="ext1", campus_epoch=epoch,
                )
                claims = auth.decode_token(token)
            headers = {"Authorization": "Bearer " + token}
            response = self.web(endpoint, extra={**headers, "Cookie": f"{svc.EPOCH}={switched}"})
            self.assertEqual((response.status_code, response.json()["error"]), (401, "campus_session_invalidated"))
            with Session(self.engine) as db:
                expires = db.scalar(text(
                    "SELECT expires_ms FROM integration_nonce WHERE caller='edusimu' AND nonce=:jti"
                ), {"jti": claims.jti})
            self.assertEqual(expires, claims.exp * 1000)
            replay = headers if epoch is None else {**headers, "Cookie": f"{svc.EPOCH}={same}"}
            for route in ("/api/auth/me", API + "config"):
                self.assertEqual(self.web(route, extra=replay).status_code, 401)

    def test_new_handoff_rejects_stale_jwt_before_consuming_proof(self):
        self.epoch = "a" * 32 + campus_principal_tag("school1", "ext1")
        url, body, proof = self.ticket()
        error = self.web(url, body, user=2, extra=proof)
        self.assertEqual(error.status_code, 401)
        self.assertEqual(error.json()["error"], "campus_session_invalidated")
        self.assertEqual(self.web(url, body, extra=proof).status_code, 200)

    def test_pure_campus_recovery_uses_school_entry_and_first_binding_prompt(self):
        create = self.request()
        create["identity"] = evidence("campus", scid="school1", external="ext1")
        url, body, proof = self.ticket(create)
        missing = self.web(url, body)
        self.assertEqual(missing.status_code, 401)
        self.assertEqual(missing.json(), dict(
            error="login_required", message="请从学校中控重新打开", resume=None,
        ))
        with patch.object(svc, "now", return_value=create["issued_ms"] + 300000):
            expired = self.web(url, body, extra=proof)
            self.assertEqual(expired.status_code, 410)
            self.assertEqual(expired.json()["message"], "请从学校中控重新打开")
        with Session(self.engine) as db:
            db.delete(db.get(CampusAccount, ("school1", "ext1")))
            db.commit()
        unbound = self.web(url, body, extra=proof)
        self.assertEqual(unbound.status_code, 403)
        self.assertEqual(unbound.json(), dict(
            error="identity_unbound", message="请先从学校中控打开一次目标应用完成首次确认，之后即可免登互通",
            resume=None,
        ))

    def test_config_preference_open_and_idempotency(self):
        result = self.web("/edusimu" + API + "config", user=1)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertTrue(result.json()["ask"], result.text)
        self.assertNotIn(svc.EPOCH, result.cookies)
        self.client.cookies.set(svc.EPOCH, "a" * 32 + campus_principal_tag("school1", "ext1"))
        self.assertEqual(
            self.web(API + "preference", {"auto_expand": True}, 1, method="PUT").status_code, 200
        )
        self.assertTrue(self.web(API + "config", user=1).json()["auto_expand"])
        create = []

        def upstream(dest, route, raw, definition):
            if route == "questions/search":
                return sample("Questions")
            create.append(wire.parse(raw))
            return dict(handoff_id=wire.opaque(), expires_at=create[-1]["issued_ms"] + 300000)

        with patch.object(svc, "remote", side_effect=upstream):
            self.assertTrue(self.web(API + "recommendations", sample("Recommend"), 1).json()["questions"])
            v = sample("Open")
            a = self.web(API + "open", v, 1)
            self.assertEqual(a.status_code, 200, a.text)
            self.assertIn(svc.PROOF + a.json()["nav_id"], a.cookies)
            b = self.web(API + "open", {**v, "parent_id": None}, 1)
            self.assertEqual(a.json()["nav_id"], b.json()["nav_id"])
            self.assertEqual(create[0], create[1])
            self.assertEqual(create[0]["request_id"], a.json()["nav_id"])
            v["target"] = {"app": "studyagent"}
            self.assertEqual(self.web(API + "open", v, 1).status_code, 409)
            v["request_id"] = str(uuid.uuid4())
            self.assertEqual(self.web(API + "open", {**v, "parameters": {"speed": 1}}, 1).status_code, 422)
            self.assertEqual(self.web(API + "open", v, 1).status_code, 200)
            self.assertTrue(create[-1]["context"]["principle"])
            self.assertEqual(create[-1]["context"]["parameters"], {})
            self.assertEqual(
                self.web(API + "navigation/" + a.json()["nav_id"], user=1).json()["return_to"], PATH
            )

    def ordinary_oidc_login(self, username, sub, status=200):
        login = self.client.get("/edusimu/api/auth/oidc/login")
        params = parse_qs(urlsplit(login.headers["location"]).query)
        claims = {
            "iss": settings.oidc_issuer,
            "sub": sub,
            "preferred_username": username,
            "aud": settings.oidc_client_id,
            "exp": wire.now() // 1000 + 60,
            "nonce": params["nonce"][0],
        }
        pem = rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
        signing_key = jwk.construct(pem, "RS256")
        token = jwt.encode(claims, signing_key, algorithm="RS256")
        with (
            patch("backend.app.oidc._post_form", return_value={"id_token": token}),
            patch("backend.app.oidc._get_json", return_value={"keys": [signing_key.public_key().to_dict()]}),
        ):
            result = self.client.get(
                "/edusimu/api/auth/oidc/callback", params={"state": params["state"][0], "code": "ok"}
            )
        self.assertEqual(result.status_code, status)
        if status == 200:
            return json.loads(result.text.split('localStorage.setItem("token", ')[1].split(");")[0])

    def oidc_bindings(self):
        with self.engine.connect() as db:
            return db.execute(text("SELECT * FROM integration_oidc_binding ORDER BY local_user_id")).all()

    def test_ordinary_oidc_first_login_and_repeat(self):
        with self.engine.begin() as db:
            db.execute(text("DELETE FROM integration_oidc_binding"))
        self.tokens[0] = self.ordinary_oidc_login("student1", "s1")
        self.assertEqual(self.oidc_bindings(), [("demo", ISSUER, "s1", 1)])
        self.assertTrue(self.web(API + "config", user=1).json()["enabled"])
        request = self.request(False)
        request["identity"] = evidence("oidc", "s1", ISSUER)
        url, body, _ = self.ticket(request)
        result = self.web(url, body, user=1)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertIsNone(result.json()["session"])
        self.ordinary_oidc_login("student1", "s1")
        self.assertEqual(self.oidc_bindings(), [("demo", ISSUER, "s1", 1)])

    def test_ordinary_oidc_conflicts_leave_bindings_unchanged(self):
        with self.engine.begin() as db:
            db.execute(text("DELETE FROM integration_oidc_binding WHERE local_user_id=2"))
        original = self.oidc_bindings()
        for username, sub, issuer in (
            ("student1", "new", ISSUER),
            ("student2", "s1", ISSUER),
            ("student1", "s1", ISSUER + "/other"),
        ):
            with self.subTest(username=username, sub=sub), patch.object(settings, "oidc_issuer", issuer):
                self.tokens[0] = self.ordinary_oidc_login(username, sub)
                self.assertEqual(self.oidc_bindings(), original)
                self.assertFalse(self.web(API + "config", user=1).json()["enabled"])
                denied = self.web(API + "navigation/" + str(uuid.uuid4()), user=1)
                self.assertEqual(denied.json()["error"], "identity_unbound")

    def test_ordinary_oidc_binding_guards(self):
        with self.engine.begin() as db:
            db.execute(text("DELETE FROM integration_oidc_binding"))
            db.execute(text("UPDATE users SET role='teacher' WHERE id=2"))
        self.ordinary_oidc_login("student2", "s2")
        self.ordinary_oidc_login("student1", "", status=401)
        with patch.dict(os.environ, INTEGRATION_IDENTITY_FILE=str(self.root / "identities.json")):
            self.ordinary_oidc_login("student1", "s1")
        with patch.dict(os.environ, INTEGRATION_USER_KEYS=str(uuid.uuid4())):
            self.ordinary_oidc_login("student1", "s1")
        with self.engine.begin() as db:
            db.execute(text("UPDATE users SET is_active=false WHERE id=1"))
        self.ordinary_oidc_login("student1", "s1", status=401)
        self.assertEqual(self.oidc_bindings(), [])

    def test_concurrent_oidc_binding_never_reassigns_subject(self):
        with self.engine.begin() as db:
            db.execute(text("DELETE FROM integration_oidc_binding"))

        def login(n):
            with Session(self.engine) as db:
                claims = {"iss": ISSUER, "sub": "shared", "preferred_username": f"student{n}"}
                return oidc.issue_local_token_for_claims(db, claims)

        with ThreadPoolExecutor(2) as pool:
            self.tokens = list(pool.map(login, (1, 2)))
        bindings = self.oidc_bindings()
        self.assertEqual(len(bindings), 1)
        for n in (1, 2):
            self.assertEqual(
                self.web(API + "config", user=n).json()["enabled"], n == bindings[0].local_user_id
            )

    def test_ordinary_oidc_pre_migration(self):
        with self.engine.begin() as db:
            db.execute(text("DROP TABLE integration_oidc_binding"))
        token = self.ordinary_oidc_login("student1", "s1")
        self.assertEqual(auth.decode_token(token).local_user_id, 1)
        self.assertFalse(inspect(self.engine).has_table("integration_oidc_binding"))

    def test_oidc_recovery_interactive_and_replay(self):
        url, body, _ = self.ticket(self.request(False))
        r = self.web(url, body, user=2)
        self.assertEqual(r.status_code, 409, r.text)
        login = "/edusimu/api/auth/oidc/login?resume=" + r.json()["resume"]
        first = self.client.get(login)
        self.assertEqual(first.status_code, 303, first.text)
        params = parse_qs(urlsplit(first.headers["location"]).query)
        self.assertEqual(params["prompt"], ["none"])
        callback = "/edusimu/api/auth/oidc/callback?state=" + params["state"][0]
        self.assertEqual(self.client.get(callback + "bad&error=login_required").status_code, 400)
        fail = self.client.get(callback + "&error=login_required")
        self.assertIn("确认本人身份继续", fail.text)
        self.assertEqual(self.client.get(callback + "&error=login_required").status_code, 400)
        handle = fail.text.split("resume=")[1].split("&")[0]
        second = self.client.get("/edusimu/api/auth/oidc/login?resume=" + handle + "&interactive=1")
        params = parse_qs(urlsplit(second.headers["location"]).query)
        self.assertEqual(params["prompt"], ["login"])
        callback = "/edusimu/api/auth/oidc/callback?state=" + params["state"][0] + "&code=ok"
        claims = dict(sub="s1", iss=ISSUER, nonce=params["nonce"][0])
        self.client.cookies.set(svc.EPOCH, "a" * 32 + campus_principal_tag("school1", "ext1"))
        with patch(
            "backend.app.routers.auth.exchange_code_for_claims", return_value=(claims, "synthetic")
        ) as exchange:
            success = self.client.get(callback)
            self.assertEqual(success.status_code, 200, success.text)
            self.assertIn(PATH + "?handoff_id=", success.text)
            self.assertNotIn("campus_learning_nav_stack", success.text)
            self.assertTrue(any(
                item.startswith(svc.EPOCH + "=") and "Max-Age=0" in item
                for item in success.headers.get_list("set-cookie")
            ))
            self.assertEqual(self.client.get(callback).status_code, 400)
            self.assertEqual(exchange.call_count, 1)

    def test_campus_confirmation_leaves_stack_for_verified_user_check(self):
        ticket = wire.opaque()
        epoch = "a" * 32 + campus_principal_tag("school1", "ext1")
        with patch("backend.app.routers.auth.confirm_campus_login", return_value=(self.tokens[0], epoch)):
            response = self.client.post(
                "/api/auth/campus/confirm",
                headers={"Cookie": "edusimu_campus_confirmation=" + ticket},
                data={"confirmation": ticket},
            )
        self.assertEqual(response.status_code, 200)
        self.assertIn('localStorage.setItem("token"', response.text)
        self.assertNotIn("campus_learning_nav_stack", response.text)
        self.assertEqual(response.cookies[svc.EPOCH], epoch)

    def test_campus_confirmation_reuses_same_principal_and_rotates_switch(self):
        from hashlib import sha256

        from backend.app.campus_sso import prepare_campus_login

        def verify(number):
            return dict(
                school_id="school1", external_id=f"ext{number}", number=f"n{number}", role="student",
                name=f"Student{number}",
            )

        def confirm(identity, previous):
            with (
                Session(self.engine) as db,
                patch("backend.app.campus_sso.verify_campus_token", return_value=identity),
                patch("backend.app.campus_sso.campus_roster_entry", return_value={"number": identity["number"]}),
            ):
                ticket = prepare_campus_login(db, "synthetic")
                self.client.cookies.clear()
                proof = svc.PROOF + str(uuid.uuid4())
                response = TestClient(self.client.app, base_url="https://testserver").post(
                    "/api/auth/campus/confirm",
                    headers={"Cookie": (
                        f"edusimu_campus_confirmation={ticket}; {svc.EPOCH}={previous}; "
                        f"{proof}=obsolete; {svc.FLOW}={wire.opaque()}"
                    )},
                    data={"confirmation": ticket},
                )
                self.assertEqual(response.status_code, 200)
                epoch = response.cookies[svc.EPOCH]
                cookie = next(c for c in response.headers.get_list("set-cookie") if c.startswith(svc.EPOCH))
                for attribute in ("HttpOnly", "SameSite=lax", "Path=/", "Secure"):
                    self.assertIn(attribute, cookie)
                for name in (proof, svc.FLOW):
                    cleared = next(c for c in response.headers.get_list("set-cookie") if c.startswith(name))
                    self.assertIn("Max-Age=0", cleared)
                raw = re.search(r'localStorage.setItem\("token", ("[^"]+")\)', response.text)[1]
                session = auth.decode_token(json.loads(raw))
                self.assertEqual((session.auth_source, session.ceh), ("campus_sso", wire.sha(epoch)))
                return epoch, json.loads(raw)

        first, _ = confirm(verify(1), "malformed")
        self.assertRegex(first, r"^[0-9a-f]{48}$")
        key = "auto:" + sha256(b'["demo","campus","school1","ext1"]').hexdigest()
        self.assertEqual(extract_campus_epoch_tag(first), sha256(f"campus-epoch-tag-v1:{key}".encode()).hexdigest()[:16])
        reused, old_token = confirm(verify(1), first)
        self.assertEqual(reused, first)
        switched, _ = confirm(verify(2), first)
        self.assertNotEqual(first, switched)
        self.assertNotEqual(extract_campus_epoch_tag(first), extract_campus_epoch_tag(switched))
        response = self.web("/api/auth/me", extra={"Authorization": "Bearer " + old_token, "Cookie": f"{svc.EPOCH}={first}"})
        self.assertEqual(response.json()["error"], "campus_session_invalidated")
        for invalid in ("0" * 47, first + "0", "A" * 48, "0" * 48 + "\n", None):
            self.assertIsNone(extract_campus_epoch_tag(invalid))

    def test_identity_conflicts_and_directory_snapshot(self):
        path = self.root / "identities.json"
        os.environ["INTEGRATION_IDENTITY_FILE"] = str(path)
        doc = sample("IdentityFile")
        path.write_text(wire.jcs(doc))
        path.chmod(0o600)
        v = evidence("oidc", "s1", ISSUER)
        with Session(self.engine) as db:
            p = resolve(db, v)
            self.assertEqual(p.uuid, doc["rows"][0]["expected_user_key"])
            path.unlink()
            with self.assertLogs(level="ERROR"):
                self.assertEqual(resolve(db, v).key, p.key)
            for bad in (
                {**v, "school_id": "other"},
                {**p.identity, "campus_external_id": "ext2"},
                dict(p.identity, expected_user_key=str(uuid.uuid4())),
            ):
                with (
                    patch("backend.app.integration_identity.logging.error"),
                    self.assertRaises(wire.Denied),
                ):
                    resolve(db, bad)
            path.write_text(wire.jcs(doc))
            path.chmod(0o644)
            with self.assertRaises(wire.Denied):
                resolve(db, v)

    def test_parameter_override_and_own_quiz(self):
        self.change(
            has_quiz=True,
            quiz_manifest=json.dumps(
                {"version": 1, "questions": [dict(id="q1", title="选择参考系", type="single", answer="B")]}
            ),
        )
        with Session(self.engine) as db:
            item = Catalogue(db).get(9)
            db.execute(
                text("""INSERT INTO integration_animation_review(animation_id,content_hash,category,status,parameter_schema)
                 VALUES(9,:hash,'physics','confirmed',:schema)"""),
                dict(hash=item["content_hash"], schema=wire.jcs(sample("ParameterSchema", 1))),
            )
            db.add(
                CoursewareQuizAttempt(
                    user_id=1,
                    animation_id=9,
                    question_key="q1",
                    question_title="选择参考系",
                    question_type="single",
                    is_correct=False,
                    first_is_correct=False,
                    student_answer="A",
                    expected_answer="B",
                )
            )
            db.commit()
            item = Catalogue(db).get(9)
            ref = dict(kind="animation", animation_id=9, quiz_key="q1")
            with self.assertRaises(wire.Denied):
                svc.context(db, 1, item, ref, {"speed": 11})
            with self.assertRaises(wire.Denied):
                svc.context(db, 2, item, ref, {"speed": 1})
            data = svc.context(db, 1, item, ref, {"speed": 3})
            self.assertEqual(data["quiz"]["student_answer"], "A")
            self.assertNotIn("expected_answer", str(data))
            self.file.write_text("<title>参考系修改</title>")
            with self.assertRaises(wire.Denied):
                Catalogue(db).get(9)

    def test_exact_time_boundaries_and_no_untrusted_gateway(self):
        c = self.request()
        url, body, h = self.ticket(c)
        now = c["issued_ms"]
        for wrong in (
            {**h, "X-Forwarded-Prefix": "/wrong"},
            {"Cookie": h["Cookie"].replace(self.epoch, wire.opaque())},
            {"Cookie": h["Cookie"].replace(self.proof, wire.opaque())},
        ):
            self.assertEqual(self.web(url, body, extra=wrong).status_code, 401)
        with patch.object(svc, "now", return_value=now + 120000):
            self.assertEqual(self.web(url, body, extra=h).status_code, 401)
        with patch.object(svc, "now", return_value=now + 119999):
            self.assertEqual(self.web(url, body, extra=h).status_code, 200)
        c = self.request(False)
        c["nav_id"] = c["request_id"] = str(uuid.uuid4())
        url, body, h = self.ticket(c)
        with patch.object(svc, "now", return_value=c["issued_ms"] + 300000):
            self.assertEqual(self.web(url, body, 1).status_code, 410)
        with patch.object(svc, "now", return_value=c["issued_ms"] + 299999):
            self.assertEqual(self.web(url, body, 1).status_code, 200)
        with patch.object(svc, "now", return_value=c["issued_ms"] + 599999):
            self.assertEqual(self.web(url, body, 1).json()["error"], "handoff_used")

    def test_no_provisioning_wrong_oidc_user_or_duplicate_callback(self):
        url, body, _ = self.ticket(self.request(False))
        handle = self.web(url, body).json()["resume"]
        login = "/edusimu/api/auth/oidc/login?resume=" + handle
        self.assertEqual(self.internal.get(login, follow_redirects=False).status_code, 400)
        r = self.client.get(login)
        self.assertEqual(r.status_code, 303)
        params = parse_qs(urlsplit(r.headers["location"]).query)
        self.assertEqual(self.client.get(login).status_code, 400)
        cb = "/edusimu/api/auth/oidc/callback?state=" + params["state"][0] + "&code=ok"
        claims = dict(
            sub="s2", iss=ISSUER, nonce=params["nonce"][0], preferred_username="student2", role="student"
        )
        with patch(
            "backend.app.routers.auth.exchange_code_for_claims", return_value=(claims, "synthetic")
        ) as exchange:
            failed = self.client.get(cb)
            self.assertEqual(failed.status_code, 409)
            self.assertNotIn("token", failed.text)
            self.assertEqual(self.client.get(cb).status_code, 400)
            self.assertEqual(exchange.call_count, 1)
        with Session(self.engine) as db:
            self.assertEqual(db.query(User).count(), 2)
            self.assertIsNone(db.execute(text("SELECT consumed_ms FROM integration_handoff")).scalar())

    def test_logout_clears_cookies_cancels_flow_and_revokes_jwt(self):
        url, body, h = self.ticket(self.request(False))
        r = self.web(url, body, user=2)
        handle = r.json()["resume"]
        self.assertIn(svc.FLOW, r.cookies)
        self.assertIn("Path=/edusimu", r.headers["set-cookie"])
        h["Cookie"] += "; " + svc.FLOW + "=" + r.cookies[svc.FLOW]
        logout = self.web("/api/auth/logout", {}, 2, h)
        self.assertEqual(logout.status_code, 200)
        for k in (svc.FLOW, svc.EPOCH, svc.PROOF + body["nav_id"]):
            self.assertTrue(
                any(
                    f.startswith(k + "=") and "Max-Age=0" in f
                    for f in logout.headers.get_list("set-cookie")
                )
            )
        self.assertEqual(self.web("/api/auth/me", user=2).status_code, 401)
        r = self.client.get("/edusimu/api/auth/oidc/login?resume=" + handle, headers=h)
        self.assertIn(r.status_code, [400, 410])

    def test_invalid_source_and_cleanup_retention(self):
        c = self.request()
        denied = {**c, "return_to": "/studyagent/student?c=1"}
        self.assertEqual(self.send("handoffs", denied).status_code, 422)
        self.assertEqual(self.send("handoffs", c, "studyagent").status_code, 403)
        url, body, h = self.ticket(c)
        with Session(self.engine) as db:
            with patch.object(svc, "now", return_value=c["issued_ms"] + 300000):
                svc.cleanup(db)
                row = db.execute(text("SELECT * FROM integration_handoff")).mappings().one()
                self.assertIsNone(row["payload_json"])
                self.assertIsNone(row["proof_hash"])
                self.assertTrue(row["return_path"])
            with patch.object(svc, "now", return_value=c["issued_ms"] + 7200000):
                svc.cleanup(db)
                self.assertIsNone(db.execute(text("SELECT return_path FROM integration_handoff")).scalar())
            with patch.object(svc, "now", return_value=c["issued_ms"] + 86400000):
                svc.cleanup(db)
                self.assertEqual(db.execute(text("SELECT count(*) FROM integration_handoff")).scalar(), 0)

    def test_review_exclusions_file_ownership_and_stale_paths(self):
        for category, status in (
            ("astronomy", "confirmed"),
            ("physics", "rejected"),
            ("other", "pending"),
            ("unknown", "pending"),
        ):
            with Session(self.engine) as db:
                db.execute(text("DELETE FROM integration_animation_review"))
                db.execute(
                    text("""INSERT INTO integration_animation_review(animation_id,category,status)
                       VALUES(9,:cat,:status)"""),
                    {"cat": category, "status": status},
                )
                db.commit()
                with self.assertRaises(wire.Denied):
                    Catalogue(db).get(9)
        with Session(self.engine) as db:
            db.execute(text("DELETE FROM integration_animation_review"))
            db.commit()
            self.file.write_text(
                '<title>参考系</title><script src="https://invalid.example/test.js"></script>'
            )
            with self.assertRaises(wire.Denied):
                Catalogue(db).get(9)
            self.file.write_text('<title>参考系</title><script src="link.js"></script>')
            (self.root / "link.js").symlink_to(self.file)
            with self.assertRaises(wire.Denied):
                Catalogue(db).get(9)
            self.file.write_text("<title>参考系</title>")
            db.get(TextbookNode, self.node).name = "changed"
            db.commit()
            with self.assertRaises(wire.Denied):
                Catalogue(db).get(9)
        self.assertEqual(migrate(self.engine)["missing"], 1)

    def test_static_references_ignore_expressions_and_keep_real_loads(self):
        self.file.write_text("""<title>参考系</title>
            <a href="/">导航</a><a href="/edusimu/animations/9">站内</a>
            <a href="javascript:void(0)">按钮</a><a href="#here">锚点</a>
            <svg xmlns="http://www.w3.org/2000/svg"><use href="#arrow"/></svg>
            <style>/* url(fake.png) */ x { background:url(data:image/png;base64,abc) }</style>
            <script>// https://comments.example.org
            /* import("fake.js"); https://example.test/ */
            obj.fetch(x); fetch(urlVar); getURL(x); el.href = cond ? 'a:1' : 'b:2'; el.src = expr;
            document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            const s = '<svg xmlns="http://www.w3.org/2000/svg"/>';
            </script>""")
        with Session(self.engine) as db:
            self.assertEqual(Catalogue(db).get(9)["card"]["animation_id"], 9)
            for tag in (
                '<img src="absent.png">',
                '<script src="./missing.js"></script>',
                '<img src="../../etc/passwd">',
                '<a href="/edusimu/%2e%2e/foo">link</a>',
                '<script src="https://cdn.example.com/app.js"></script>',
                '<img src="//cdn.example.org/x">',
                '<a href="https://example.test/">x</a>',
                '<script>fetch("https://cdn.example.test/x")</script>',
                '<script>fetch("http://www.w3.org/2000/svg/not-a-namespace.js")</script>',
                '<script type="module">import x from "./absent.js"</script>',
                '<script type="module">export * from "./absent.js"</script>',
                '<script type="module">import(/* chunk */ "./absent.js")</script>',
                '<link rel="stylesheet" href="absent.css">',
                '<video poster="absent.jpg"></video>',
                '<source srcset="data:image/png;base64,abc 1x, absent.png 2x">',
                '<audio src="absent.mp3">',
                '<iframe src="absent.html"></iframe>',
                '<embed src="absent.bin">',
                '<object data="absent.pdf"></object>',
                '<svg><image xlink:href="absent.svg"/></svg>',
                '<style>@import url("absent.css");</style>',
                '<style>@import "absent.css";</style>',
                '<style>@import /*comment*/ "absent.css";</style>',
                '<div style="background:url(absent.png)"></div>',
            ):
                with self.subTest(tag=tag), self.assertRaises(wire.Denied) as error:
                    self.file.write_text("<title>参考系</title>" + tag)
                    Catalogue(db).get(9)
                self.assertEqual(error.exception.code, "resource_withdrawn")

    def test_large_html_checks_references_across_decode_boundary(self):
        prefix = "<title>参考系</title><!--"
        prefix += "x" * (262143 - len(prefix.encode()))
        with Session(self.engine) as db:
            self.file.write_text(prefix + "物理-->")
            self.assertEqual(Catalogue(db).get(9)["card"]["animation_id"], 9)
            self.file.write_text(prefix + '物理--><script src="//cdn.example.org/x.js"></script>')
            with self.assertRaises(wire.Denied) as error:
                Catalogue(db).get(9)
            self.assertEqual(error.exception.code, "resource_withdrawn")

    def test_projection_cache_revalidates_package_and_loose_dependencies(self):
        package = self.root / "1" / "pkg"
        nested = package / "nested"
        nested.mkdir(parents=True)
        entry = package / "index.html"
        entry.write_text('<title>参考系</title><script src="nested/main.mjs"></script>')
        (nested / "main.mjs").write_text('import "../shared.js"')
        shared = package / "shared.js"
        self.change(file_path=str(entry))
        with Session(self.engine) as db:
            with self.assertRaises(wire.Denied):
                Catalogue(db).get(9)
            shared.write_text("let x=1")
            first = Catalogue(db).get(9)["card"]["version"]
            original = shared.stat()
            shared.write_text("let x=2")
            os.utime(shared, ns=(original.st_atime_ns, original.st_mtime_ns))
            second = Catalogue(db).get(9)["card"]["version"]
            self.assertNotEqual(first, second)
            (nested / "new.css").write_text("div{background:url(../../../bad.png)}")
            with self.assertRaises(wire.Denied):
                Catalogue(db).get(9)
            self.file.write_text('<title>参考系</title><script src="loose.js"></script>')
            self.change(file_path=str(self.file))
            loose = self.root / "loose.js"
            loose.write_text("let x=3")
            Catalogue(db).get(9)
            loose.unlink()
            with self.assertRaises(wire.Denied):
                Catalogue(db).get(9)

    def test_search_filters_before_files_and_reuses_only_current_projections(self):
        with Session(self.engine) as db:
            other, other_code = db.execute(
                text(
                    "SELECT node_id,code FROM integration_node_map WHERE node_id<>:id AND status='confirmed' LIMIT 1"
                ),
                {"id": self.node},
            ).one()
            for aid, node, published in [(10, other, True), (11, self.node, False)]:
                db.add(
                    Animation(
                        id=aid,
                        subject_id=1,
                        textbook_node_id=node,
                        title="参考系",
                        file_path=str(self.file),
                        is_published=published,
                        review_status="approved",
                        validation_status="passed",
                    )
                )
            db.commit()
            self.file.write_text("<title>参考系</title>changed")
            query = sample("Search")
            with patch.object(resources, "file_bundle", wraps=resources.file_bundle) as load:
                one = resources.search(db, query, "hsp")
                self.assertEqual([x["animation_id"] for x in one["animations"]], [9])
                self.assertEqual(resources.search(db, query, "hsp"), one)
                self.assertEqual([c.args[0].id for c in load.call_args_list], [9])
                with self.assertRaises(wire.Denied):
                    Catalogue(db).get(11)
                self.assertEqual(load.call_count, 1)
                with patch.dict(POLICY, excluded_hashes=[wire.sha(self.file.read_bytes())]):
                    self.assertEqual(resources.search(db, query, "hsp")["animations"], [])
                db.execute(
                    text("UPDATE integration_node_map SET status='rejected' WHERE node_id=:n"),
                    {"n": self.node},
                )
                db.commit()
                self.assertEqual(resources.search(db, {**query, "terms": []}, "hsp")["animations"], [])
                self.assertNotIn(other_code, query["codes"])

    def test_search_chapter_fallback_and_review_change(self):
        query = sample("Search")
        query.update(codes=["K.PEP2019.R1.C01.S02"], terms=["参考系"])
        with Session(self.engine) as db:
            cat = Catalogue(db)
            self.assertEqual(resources.search(db, query, "hsp")["animations"], [self.item["card"]])
            self.assertEqual(resources.search(db, {**query, "terms": []}, "hsp")["animations"], [])
            other = {**query, "codes": ["K.PEP2019.R1.C02.S01"]}
            self.assertEqual(resources.search(db, other, "hsp")["animations"], [])
            first = cat.get(9)["card"]["version"]
            db.execute(
                text("UPDATE integration_node_map SET map_version=2 WHERE node_id=:n"), {"n": self.node}
            )
            db.commit()
            self.assertNotEqual(cat.get(9)["card"]["version"], first)
            db.execute(
                text(
                    "INSERT INTO integration_animation_review(animation_id,category,status) "
                    "VALUES(9,'physics','pending')"
                )
            )
            db.commit()
            with self.assertRaises(wire.Denied):
                cat.get(9)
            self.assertEqual(resources.search(db, query, "hsp")["animations"], [])

    def test_unbound_inactive_and_limited_rollout(self):
        c = self.request()
        c["identity"].update(expected_subject="missing", oidc_issuer=ISSUER)
        self.assertEqual(self.send("handoffs", c).json()["error"], "identity_unbound")
        with patch.dict(
            os.environ, INTEGRATION_USER_KEYS=sample("IdentityFile")["rows"][0]["expected_user_key"]
        ):
            self.assertFalse(self.web(API + "config", user=1).json()["enabled"])
            self.assertEqual(self.send("handoffs", self.request()).status_code, 404)
        with patch.dict(os.environ, INTEGRATION_ENABLED="0"):
            self.assertFalse(self.web(API + "config", user=1).json()["enabled"])
            self.assertEqual(self.send("animations/search", sample("Search")).status_code, 404)
        with Session(self.engine) as db:
            user = db.get(User, 1)
            user.is_active = False
            db.commit()
        self.assertEqual(self.send("handoffs", self.request()).status_code, 403)
        self.assertEqual(self.web(API + "config", user=1).status_code, 401)

    def test_response_authentication_and_request_shape(self):
        from starlette.datastructures import Headers

        nonce = wire.opaque()
        raw = wire.jcs(sample("Search")).encode()
        response = wire.jcs(sample("Questions")).encode()
        path = wire.INTERNAL + "questions/search"
        h = Headers(wire.headers(key(4), "hsp", "edusimu", nonce, path, raw, 200, response))
        wire.verify(h, path, raw, 200, response, ("hsp", nonce))
        for status, data, expected in [
            (202, response, nonce),
            (200, response + b" ", nonce),
            (200, response, wire.opaque()),
        ]:
            with self.assertRaises(wire.Denied):
                wire.verify(h, path, raw, status, data, ("hsp", expected))
        self.assertEqual(
            self.web(API + "preference", {"auto_expand": "yes"}, 1, method="PUT").status_code, 422
        )
        self.assertEqual(
            self.web(
                API + "recommendations", sample("Recommend"), 1, {"X-Campus-Request": "0"}
            ).status_code,
            403,
        )
        self.assertEqual(self.web(API + "config?x=1", user=1).status_code, 400)
        self.assertEqual(
            self.web(API + "resume", {**sample("Resume"), "target_path": PATH}, 1).status_code, 409
        )
        self.assertEqual(
            self.web(API + "resume", {**sample("Resume"), "target_path": PATH}).status_code, 200
        )

    def test_outbound_http_exact_retry_bytes_and_signed_error_handling(self):
        from http.server import BaseHTTPRequestHandler, HTTPServer
        from threading import Thread

        sent = []

        class Peer(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers["Content-Length"]))
                src = self.headers["X-Integration-From"]
                dest = self.headers["X-Integration-To"]
                nonce = self.headers["X-Integration-Nonce"]
                sig = wire.signature(
                    key(5), src, dest, self.headers["X-Integration-Time"], nonce, self.path, raw
                )
                sent.append(
                    (
                        raw,
                        nonce,
                        self.headers.get("Authorization"),
                        self.headers.get("Cookie"),
                        self.headers["X-Integration-Signature"] == sig,
                    )
                )
                create = wire.parse(raw)
                reply = wire.jcs(
                    {"handoff_id": wire.b64(key(10)), "expires_at": create["issued_ms"] + 300000}
                ).encode()
                headers = wire.headers(key(5), dest, src, nonce, self.path, raw, 200, reply)
                if len(sent) == 1:
                    reply += b" "
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                for k, v in headers.items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(reply)

        with HTTPServer(("127.0.0.1", 0), Peer) as server:
            base = "http://127.0.0.1:" + str(server.server_port)
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with patch.dict(
                    os.environ, INTEGRATION_STUDYAGENT_BASE_URL=base, INTEGRATION_HTTP_ORIGINS=base
                ):
                    v = {**sample("Open"), "target": {"app": "studyagent"}}
                    self.assertEqual(self.web(API + "open", v, 1).status_code, 502)
                    success = self.web(API + "open", v, 1)
                    self.assertEqual(success.status_code, 200, success.text)
                    self.assertTrue(
                        success.json()["url"].startswith(ORIGIN + "/studyagent/student?handoff_id=")
                    )
            finally:
                server.shutdown()
                thread.join()
        self.assertEqual(len(sent), 2)
        self.assertEqual(sent[0][0], sent[1][0])
        self.assertNotEqual(sent[0][1], sent[1][1])
        for record in sent:
            self.assertEqual(record[2:], (None, None, True))

    def test_ambiguous_path_and_sensitive_metadata(self):
        with Session(self.engine) as db:
            n = db.get(TextbookNode, self.node)
            clone = TextbookNode(
                subject_id=n.subject_id, parent_id=n.parent_id, node_type="section", name=n.name
            )
            db.add(clone)
            db.commit()
            with self.assertRaises(wire.Denied):
                Catalogue(db).get(9)
        self.assertEqual(migrate(self.engine)["ambiguous"], 1)

    def test_blind_public_projection(self):
        self.change(description="标准答案 B，姓名：合成样本", keywords="学号 123456")
        with Session(self.engine) as db:
            item = Catalogue(db).get(9)
            self.assertNotIn("合成样本", str(item))
            self.assertNotIn("123456", str(item))
            self.assertEqual(item["schema"], {})
            self.assertEqual(
                item["context"]["prompts"],
                ["观察《质点与参考系》时，哪个现象与【质点 参考系】有关？请指出你的依据。"],
            )
            self.assertEqual(item["context"]["principle"], "本课件围绕《质点与参考系》探究【质点 参考系】")
