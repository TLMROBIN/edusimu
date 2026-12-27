import json
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.app import campus_sso
from backend.app.database import Base
from backend.app.models import CampusAccount, CampusLoginAttempt, User


class CampusSsoTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory(prefix="edusimu-campus-sso-")
        self.root = Path(self.temp_dir.name)
        self.engine = create_engine(f"sqlite:///{self.root / 'test.db'}")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        self.config_path = self.root / "config.json"
        self.config_path.write_text(json.dumps({
            "token_url": "https://center.example.test/token-info",
            "school_id": "school-1",
            "project_id": "edusimu-project",
            "roster": {
                "student": {
                    "2026001": {
                        "number": "2026001",
                        "name": "张同学",
                        "grade_level": "高一",
                        "class_name": "高一1班",
                    },
                },
                "teacher": {},
            },
        }), encoding="utf-8")
        self.identity = {
            "school_id": "school-1",
            "external_id": "external-1",
            "number": "2026001",
            "role": "student",
            "name": "张同学",
        }
        self.config_patch = patch.object(campus_sso.settings, "campus_sso_config_file", str(self.config_path))
        self.config_patch.start()
        self.addCleanup(self.config_patch.stop)

    def tearDown(self):
        self.db.close()
        Base.metadata.drop_all(self.engine)
        self.engine.dispose()
        self.temp_dir.cleanup()

    def prepare(self):
        with patch("backend.app.campus_sso.verify_campus_token", return_value=self.identity):
            return campus_sso.prepare_campus_login(self.db, "campus-token")

    def confirm(self, ticket):
        with patch("backend.app.campus_sso.verified_token", return_value="local-token"):
            token, _ = campus_sso.confirm_campus_login(self.db, ticket)
            self.db.commit()
            return token

    def test_roster_and_token_names_normalize_before_comparison(self):
        config = campus_sso.load_campus_config()
        roster_name = config["roster"]["student"]["2026001"]
        roster_name["name"] = "　Ａ同学 "
        upstream = {"result": 0, "data": {
            "scid": config["school_id"], "projectID": config["project_id"],
            "userType": 3, "_id": "external-1", "number": "2026001", "name": " A同学　",
        }}
        with patch("backend.app.campus_sso.build_opener") as opener:
            opener.return_value.open.return_value = BytesIO(json.dumps(upstream).encode())
            identity = campus_sso.verify_campus_token("synthetic", config)
        self.assertEqual(identity["name"], "A同学")
        self.assertEqual(campus_sso.campus_roster_entry(identity, config), roster_name)
        with self.assertRaises(campus_sso.CampusLoginError):
            campus_sso.campus_roster_entry(dict(identity, name="B同学"), config)

    def test_first_login_binds_existing_roster_account(self):
        roster_user = User(
            username="2026001",
            password_hash="oidc-only",
            role="student",
            real_name="张同学",
            grade_level="高一",
            class_name="高一1班",
            is_active=True,
        )
        self.db.add(roster_user)
        self.db.commit()

        ticket = self.prepare()
        self.assertEqual(campus_sso.pending_campus_login(self.db, ticket), self.identity)
        self.assertEqual(self.confirm(ticket), "local-token")

        self.assertEqual(self.db.query(User).count(), 1)
        account = self.db.query(CampusAccount).one()
        self.assertEqual(account.user_id, roster_user.id)
        self.assertEqual(account.number, "2026001")
        self.assertEqual(self.db.query(CampusLoginAttempt).count(), 0)

    def test_first_login_creates_missing_roster_user_and_reuses_binding(self):
        first_ticket = self.prepare()
        self.confirm(first_ticket)

        user = self.db.query(User).one()
        self.assertEqual(user.username, "2026001")
        self.assertEqual(user.role, "student")
        self.assertEqual(user.real_name, "张同学")
        self.assertEqual(user.grade_level, "高一")
        self.assertEqual(user.class_name, "高一1班")
        self.assertEqual(self.db.query(CampusAccount).count(), 1)

        self.confirm(self.prepare())
        self.assertEqual(self.db.query(User).count(), 1)
        self.assertEqual(self.db.query(CampusAccount).count(), 1)

    def test_unlisted_or_name_mismatched_identity_is_rejected(self):
        unlisted_identity = {**self.identity, "number": "2026999"}
        with patch("backend.app.campus_sso.verify_campus_token", return_value=unlisted_identity):
            with self.assertRaises(campus_sso.CampusLoginError):
                campus_sso.prepare_campus_login(self.db, "campus-token")

        self.assertEqual(self.db.query(CampusLoginAttempt).count(), 0)
        self.assertEqual(self.db.query(User).count(), 0)

    def test_confirmation_ticket_is_one_time(self):
        ticket = self.prepare()
        self.confirm(ticket)

        with self.assertRaises(campus_sso.CampusLoginError) as error:
            self.confirm(ticket)

        self.assertEqual(error.exception.status, 401)


if __name__ == "__main__":
    unittest.main()
