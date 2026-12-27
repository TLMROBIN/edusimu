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

    def test_unbound_inactive_historical_student_does_not_block_active_student_and_stays_intact(self):
        inactive = User(
            username="2025001",
            password_hash="legacy-hash",
            role="student",
            real_name="张同学",
            grade_level="高二",
            class_name="高二1班",
            is_active=False,
        )
        self.db.add(inactive)
        self.db.commit()
        inactive_id = inactive.id

        self.config_path.write_text(json.dumps({
            "token_url": "https://center.example.test/token-info",
            "school_id": "school-1",
            "project_id": "edusimu-project",
            "roster": {
                "student": {
                    "2026001": {
                        "number": "2026001",
                        "name": "张同学",
                        "grade_level": "高二",
                        "class_name": "高二1班",
                    },
                },
                "teacher": {},
            },
        }), encoding="utf-8")

        self.assertEqual(self.confirm(self.prepare()), "local-token")

        users = self.db.query(User).order_by(User.id).all()
        self.assertEqual(len(users), 2)
        preserved = self.db.get(User, inactive_id)
        self.assertIsNotNone(preserved)
        self.assertFalse(preserved.is_active)
        self.assertEqual(preserved.username, "2025001")
        self.assertEqual(preserved.grade_level, "高二")
        self.assertEqual(preserved.class_name, "高二1班")

        created = next(u for u in users if u.id != inactive_id)
        self.assertTrue(created.is_active)
        self.assertEqual(created.username, "2026001")
        account = self.db.query(CampusAccount).one()
        self.assertEqual(account.user_id, created.id)
        self.assertEqual(account.external_id, "external-1")

    def test_bound_inactive_student_login_is_still_rejected(self):
        inactive = User(
            username="legacy-bound",
            password_hash="legacy-hash",
            role="student",
            real_name="张同学",
            grade_level="高二",
            class_name="高二1班",
            is_active=False,
        )
        self.db.add(inactive)
        self.db.flush()
        self.db.add(CampusAccount(
            school_id="school-1",
            external_id="external-1",
            number="2026001",
            user_id=inactive.id,
        ))
        self.db.commit()

        ticket = self.prepare()
        with self.assertRaises(campus_sso.CampusLoginError):
            self.confirm(ticket)

        self.assertEqual(self.db.query(User).count(), 1)
        self.assertFalse(self.db.get(User, inactive.id).is_active)

    def test_exact_username_inactive_student_is_still_rejected(self):
        inactive = User(
            username="2026001",
            password_hash="legacy-hash",
            role="student",
            real_name="张同学",
            grade_level="高一",
            class_name="高一1班",
            is_active=False,
        )
        self.db.add(inactive)
        self.db.commit()

        ticket = self.prepare()
        with self.assertRaises(campus_sso.CampusLoginError):
            self.confirm(ticket)

        self.assertEqual(self.db.query(User).count(), 1)
        self.assertEqual(self.db.query(CampusAccount).count(), 0)

    def test_cross_grade_same_name_creates_independent_account_without_affecting_senior(self):
        senior = User(
            username="senior-001",
            password_hash="legacy-hash",
            role="student",
            real_name="张同学",
            grade_level=" 高三年级 ",
            class_name="高三2班",
            is_active=True,
        )
        self.db.add(senior)
        self.db.commit()
        senior_id = senior.id

        entry = {
            "number": "2026001",
            "name": "张同学",
            "grade_level": "高一",
            "class_name": "高一1班",
            "unique_name_in_class": True,
        }
        user, binding, created = campus_sso.resolve_campus_user(self.db, self.identity, entry)
        self.db.commit()

        self.assertTrue(created)
        self.assertEqual(binding, "new_binding")
        self.assertNotEqual(user.id, senior_id)
        self.assertEqual(user.username, "2026001")
        self.assertEqual(user.grade_level, "高一")
        self.assertEqual(user.class_name, "高一1班")

        untouched = self.db.get(User, senior_id)
        self.assertEqual(untouched.username, "senior-001")
        self.assertEqual(untouched.grade_level, " 高三年级 ")
        self.assertEqual(untouched.class_name, "高三2班")
        self.assertTrue(untouched.is_active)

    def test_cross_grade_fail_closed_boundaries_still_raise(self):
        cases = [
            (
                "same_grade_different_class",
                [dict(username="u1", grade_level="高一", class_name="高一2班")],
                dict(grade_level="高一", class_name="高一1班", unique_name_in_class=True),
            ),
            (
                "existing_blank_grade",
                [dict(username="u1", grade_level=None, class_name="高三2班")],
                dict(grade_level="高一", class_name="高一1班", unique_name_in_class=True),
            ),
            (
                "existing_empty_grade",
                [dict(username="u1", grade_level="   ", class_name="高三2班")],
                dict(grade_level="高一", class_name="高一1班", unique_name_in_class=True),
            ),
            (
                "existing_unknown_grade",
                [dict(username="u1", grade_level="未知", class_name="高三2班")],
                dict(grade_level="高一", class_name="高一1班", unique_name_in_class=True),
            ),
            (
                "mixed_existing_one_unknown_grade",
                [
                    dict(username="u1", grade_level="高三", class_name="高三2班"),
                    dict(username="u2", grade_level="初一", class_name="初一1班"),
                ],
                dict(grade_level="高一", class_name="高一1班", unique_name_in_class=True),
            ),
            (
                "mixed_existing_one_same_grade",
                [
                    dict(username="u1", grade_level="高三", class_name="高三2班"),
                    dict(username="u2", grade_level="高一年级", class_name="高一3班"),
                ],
                dict(grade_level="高一", class_name="高一1班", unique_name_in_class=True),
            ),
            (
                "entry_missing_grade",
                [dict(username="u1", grade_level="高三", class_name="高三2班")],
                dict(grade_level=None, class_name="高一1班", unique_name_in_class=True),
            ),
            (
                "entry_blank_grade",
                [dict(username="u1", grade_level="高三", class_name="高三2班")],
                dict(grade_level="", class_name="高一1班", unique_name_in_class=True),
            ),
            (
                "entry_unknown_grade",
                [dict(username="u1", grade_level="高三", class_name="高三2班")],
                dict(grade_level="未知", class_name="高一1班", unique_name_in_class=True),
            ),
            (
                "unique_name_false",
                [dict(username="u1", grade_level="高三", class_name="高三2班")],
                dict(grade_level="高一", class_name="高一1班", unique_name_in_class=False),
            ),
            (
                "unique_name_missing",
                [dict(username="u1", grade_level="高三", class_name="高三2班")],
                dict(grade_level="高一", class_name="高一1班"),
            ),
            (
                "unique_name_non_bool",
                [dict(username="u1", grade_level="高三", class_name="高三2班")],
                dict(grade_level="高一", class_name="高一1班", unique_name_in_class="true"),
            ),
            (
                "two_same_class_candidates",
                [
                    dict(username="u1", grade_level="高一", class_name="高一1班"),
                    dict(username="u2", grade_level="高一", class_name="高一1班"),
                ],
                dict(grade_level="高一", class_name="高一1班", unique_name_in_class=True),
            ),
        ]
        for label, existing_specs, entry_extra in cases:
            with self.subTest(case=label):
                self.db.query(CampusAccount).delete()
                self.db.query(User).delete()
                for spec in existing_specs:
                    self.db.add(User(
                        username=spec["username"],
                        password_hash="legacy-hash",
                        role="student",
                        real_name="张同学",
                        grade_level=spec["grade_level"],
                        class_name=spec["class_name"],
                        is_active=True,
                    ))
                self.db.commit()

                entry = {"number": "2026001", "name": "张同学", **entry_extra}
                with self.assertRaises(campus_sso.CampusLoginError):
                    campus_sso.resolve_campus_user(self.db, self.identity, entry)
                self.db.rollback()
                self.assertEqual(self.db.query(CampusAccount).count(), 0)
                self.assertEqual(self.db.query(User).count(), len(existing_specs))

    def test_teacher_same_name_remains_blocked_even_when_inactive(self):
        for active in (True, False):
            with self.subTest(is_active=active):
                self.db.query(CampusAccount).delete()
                self.db.query(User).delete()
                self.db.add(User(
                    username="t-old",
                    password_hash="legacy-hash",
                    role="teacher",
                    real_name="王老师",
                    grade_level="高三",
                    class_name="高三1班",
                    is_active=active,
                ))
                self.db.commit()

                teacher_identity = {
                    "school_id": "school-1",
                    "external_id": "t-ext-1",
                    "number": "13800000001",
                    "role": "teacher",
                    "name": "王老师",
                }
                teacher_entry = {
                    "number": "13800000001",
                    "name": "王老师",
                    "grade_level": "高一",
                    "class_name": "高一1班",
                    "unique_name_in_class": True,
                }
                with self.assertRaises(campus_sso.CampusLoginError):
                    campus_sso.resolve_campus_user(self.db, teacher_identity, teacher_entry)
                self.db.rollback()


if __name__ == "__main__":
    unittest.main()
