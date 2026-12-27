import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from backend.app.database import Base
from backend.app.models import User
from backend.scripts import sync_campus_bindings

ROOT = Path(__file__).resolve().parents[2]


def student(number, **changes):
    return dict(
        campus_school_id="sandbox-school", external_id=f"ext-{number}", number=number,
        name=f"Student-{number}", grade_level="高一", class_name="高一1班",
    ) | changes


def roster_database(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'sandbox.db'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add_all([
            User(
                id=n, username="previous-login" if n == 2 else str(n),
                real_name=f"Student-{n}", role="student", password_hash="synthetic", is_active=True,
            )
            for n in (1, 2)
        ])
        db.commit()
        db.execute(text("DROP TABLE campus_accounts"))
        db.execute(text("""
            CREATE TABLE campus_accounts (
                school_id VARCHAR(128) NOT NULL, external_id VARCHAR(128),
                number VARCHAR(64) NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
                PRIMARY KEY (school_id, external_id), UNIQUE (school_id, number), UNIQUE (school_id, user_id)
            )
        """))
        db.execute(text("INSERT INTO campus_accounts VALUES ('sandbox-school', NULL, '2', 2)"))
        db.commit()
    return engine


def run_sync(engine, tmp_path, rows, *flags):
    path = tmp_path / "audited.json"
    path.write_text(json.dumps(rows, ensure_ascii=False))
    result = subprocess.run(
        [sys.executable, "-m", "backend.scripts.sync_campus_bindings", "--input", str(path), *flags],
        cwd=ROOT, env=dict(os.environ, DATABASE_URL=str(engine.url)), capture_output=True, text=True, check=False,
    )
    assert not result.stderr
    for row in rows:
        for field in ("campus_school_id", "external_id", "name", "class_name"):
            assert row[field] not in result.stdout
    return result.returncode, json.loads(result.stdout)


def test_dry_run_apply_and_idempotency_with_prebinding_and_long_number(tmp_path):
    engine = roster_database(tmp_path)
    long_number = "3" * 60
    rows = [
        student("1"), student("2", name="　Ｓｔｕｄｅｎｔ-2 "),
        student(long_number, name="New student"),
        student("4", class_name="排除班"),
    ]
    expected = dict(created=1, claimed=2, new_binding=2, upgraded_prebinding=1, skipped=1, conflicts=0)
    try:
        assert run_sync(engine, tmp_path, rows, "--exclude-classes", "排除班") == (0, {"高一": expected})
        with engine.connect() as conn:
            assert conn.execute(text("SELECT external_id FROM campus_accounts")).all() == [(None,)]
            assert conn.execute(text("SELECT count(*) FROM users")).scalar() == 2
        out = tmp_path / "inverse.json"
        assert run_sync(
            engine, tmp_path, rows, "--apply", "--exclude-classes", "排除班", "--rollback-out", str(out)
        ) == (0, {"高一": expected})
        assert out.stat().st_mode & 0o777 == 0o600
        inverse = json.loads(out.read_text())["operations"]
        assert [(op["binding"], op["delete_created_user"]) for op in inverse] == [
            ("delete", True), ("restore_null", False), ("delete", False),
        ]
        with engine.connect() as conn:
            assert conn.execute(text("SELECT external_id FROM campus_accounts ORDER BY user_id")).scalars().all() == [
                "ext-1", "ext-2", f"ext-{long_number}",
            ]
            created = conn.execute(text("SELECT username,grade_level,class_name FROM users WHERE id=3")).one()
            assert created.username.startswith("campus-") and len(created.username) == 39
            assert (created.grade_level, created.class_name) == ("高一", "高一1班")
        status, counts = run_sync(engine, tmp_path, rows, "--apply", "--exclude-classes", "排除班")
        assert status == 0 and counts["高一"]["skipped"] == 4 and counts["高一"]["conflicts"] == 0
    finally:
        engine.dispose()


def test_conflict_rolls_back_every_row_and_never_writes_rollback_file(tmp_path):
    engine = roster_database(tmp_path)
    try:
        out = tmp_path / "inverse.json"
        rows = [student("3"), student("2"), student("1", name="Wrong name")]
        status, counts = run_sync(engine, tmp_path, rows, "--apply", "--rollback-out", str(out))
        assert status == 1 and counts["高一"]["conflicts"] == 1
        assert not out.exists()
        with engine.connect() as conn:
            assert conn.execute(text("SELECT external_id FROM campus_accounts")).all() == [(None,)]
            assert conn.execute(text("SELECT count(*) FROM users")).scalar() == 2
        out.write_text("existing")
        status, counts = run_sync(engine, tmp_path, [student("3")], "--apply", "--rollback-out", str(out))
        assert status == 2 and counts["unknown"]["conflicts"] == 1
        assert out.read_text() == "existing"
        with engine.connect() as conn:
            assert conn.execute(text("SELECT count(*) FROM users")).scalar() == 2
    finally:
        engine.dispose()


def test_unique_name_in_class_passthrough_claims_active_same_class_and_rejects_false_missing_or_invalid(tmp_path):
    engine = roster_database(tmp_path)
    try:
        with engine.begin() as conn:
            conn.execute(text("UPDATE users SET grade_level='高一', class_name='高一1班' WHERE id=1"))
        for row in (
            student("9", name="Student-1"),
            student("9", name="Student-1", unique_name_in_class=False),
            student("9", name="Student-1", unique_name_in_class="true"),
            student("9", name="Student-1", unique_name_in_class=1),
            student("9", name="Student-1", unique_name_in_class=None),
        ):
            status, counts = run_sync(engine, tmp_path, [row], "--apply")
            assert status == 1 and counts["高一"]["conflicts"] == 1
        with engine.connect() as conn:
            assert conn.execute(text("SELECT number, external_id FROM campus_accounts")).all() == [("2", None)]

        status, counts = run_sync(
            engine, tmp_path, [student("9", name="Student-1", unique_name_in_class=True)], "--apply",
        )
        assert status == 0 and counts["高一"] == dict(
            created=0, claimed=1, upgraded_prebinding=0, new_binding=1, skipped=0, conflicts=0,
        )
        with engine.connect() as conn:
            assert conn.execute(
                text("SELECT number, external_id, user_id FROM campus_accounts ORDER BY user_id")
            ).all() == [("9", "ext-9", 1), ("2", None, 2)]
            assert conn.execute(text("SELECT count(*) FROM users")).scalar() == 2
    finally:
        engine.dispose()


def test_sync_ignores_unbound_inactive_historical_student_but_blocks_bound_inactive_user(tmp_path):
    engine = roster_database(tmp_path)
    try:
        with engine.begin() as conn:
            conn.execute(text("""
                INSERT INTO users (id, username, real_name, role, password_hash, grade_level, class_name, is_active)
                VALUES (10, 'legacy-2025', '陈同学', 'student', 'synthetic', '高二', '高二1班', 0)
            """))
        status, counts = run_sync(
            engine,
            tmp_path,
            [student("2026010", name="陈同学", grade_level="高二", class_name="高二1班")],
            "--apply",
        )
        assert status == 0 and counts["高二"] == dict(
            created=1, claimed=0, upgraded_prebinding=0, new_binding=1, skipped=0, conflicts=0,
        )
        with engine.connect() as conn:
            old_row = conn.execute(
                text("SELECT id, username, real_name, grade_level, class_name, is_active FROM users WHERE id=10")
            ).one()
            assert tuple(old_row) == (10, "legacy-2025", "陈同学", "高二", "高二1班", 0)
            new_row = conn.execute(
                text("SELECT username, is_active FROM users WHERE username='2026010'")
            ).one()
            assert tuple(new_row) == ("2026010", 1)

        with engine.begin() as conn:
            conn.execute(text("UPDATE users SET is_active=0 WHERE id=2"))
        status, counts = run_sync(engine, tmp_path, [student("2")], "--apply")
        assert status == 1 and counts["高一"]["conflicts"] == 1
        with engine.begin() as conn:
            conn.execute(text("UPDATE campus_accounts SET external_id='ext-2' WHERE user_id=2"))
        status, counts = run_sync(engine, tmp_path, [student("2")], "--apply")
        assert status == 1 and counts["高一"]["conflicts"] == 1
    finally:
        engine.dispose()


def test_sync_cross_grade_same_name_creates_independent_account_and_rejects_same_grade_or_unknown_grade(tmp_path):
    engine = roster_database(tmp_path)
    try:
        with engine.begin() as conn:
            conn.execute(text("""
                INSERT INTO users (id, username, real_name, role, password_hash, grade_level, class_name, is_active)
                VALUES
                    (20, 'senior-20', '李同学', 'student', 'synthetic', '高三', '高三2班', 1),
                    (21, 'unknown-21', '周同学', 'student', 'synthetic', NULL, '高三3班', 1),
                    (22, 'samegrade-22', '吴同学', 'student', 'synthetic', '高一', '高一2班', 1)
            """))

        for bad_row in (
            student("901", name="李同学", grade_level="高一", class_name="高一1班", unique_name_in_class=False),
            student("902", name="周同学", grade_level="高一", class_name="高一1班", unique_name_in_class=True),
            student("903", name="吴同学", grade_level="高一", class_name="高一1班", unique_name_in_class=True),
        ):
            status, counts = run_sync(engine, tmp_path, [bad_row], "--apply")
            assert status == 1 and counts["高一"]["conflicts"] == 1

        rows = [
            student("910", name="李同学", grade_level="高一", class_name="高一1班", unique_name_in_class=True),
            student("911", name="李同学", grade_level="高三", class_name="高三2班", unique_name_in_class=True),
        ]
        status, counts = run_sync(engine, tmp_path, rows, "--apply")
        assert status == 0
        assert counts["高一"] == dict(
            created=1, claimed=0, upgraded_prebinding=0, new_binding=1, skipped=0, conflicts=0,
        )
        assert counts["高三"] == dict(
            created=0, claimed=1, upgraded_prebinding=0, new_binding=1, skipped=0, conflicts=0,
        )
        with engine.connect() as conn:
            senior = conn.execute(
                text("SELECT id, username, grade_level, class_name FROM users WHERE id=20")
            ).one()
            assert tuple(senior) == (20, "senior-20", "高三", "高三2班")
            junior = conn.execute(
                text("SELECT username, grade_level, class_name FROM users WHERE username='910'")
            ).one()
            assert tuple(junior) == ("910", "高一", "高一1班")
            bindings = conn.execute(
                text("SELECT number, user_id FROM campus_accounts WHERE number IN ('910', '911') ORDER BY number")
            ).all()
            assert bindings[1] == ("911", 20)
            assert bindings[0][0] == "910" and bindings[0][1] != 20
    finally:
        engine.dispose()


@pytest.mark.parametrize("grade", ["其他", "未知", "初一"])
def test_invalid_grade_aborts_entire_batch_even_for_excluded_class(tmp_path, grade):
    with roster_database(tmp_path).connect() as conn:
        rows = [student("3"), student("4", grade_level=grade, class_name="排除班")]
        status, counts = run_sync(conn.engine, tmp_path, rows, "--apply", "--exclude-classes", "排除班")
        assert status == 1 and counts["unknown"]["conflicts"] == 1
        assert conn.execute(text("SELECT count(*) FROM users")).scalar() == 2
        assert conn.execute(text("SELECT external_id FROM campus_accounts")).all() == [(None,)]


@pytest.mark.parametrize("number,bound", [("1", False), ("2", False), ("2", True)])
@pytest.mark.parametrize("field,value", [("class_name", "高一２班"), ("grade_level", "高二")])
def test_metadata_conflict_aborts_claim_upgrade_and_existing_binding(tmp_path, number, bound, field, value):
    engine = roster_database(tmp_path)
    with engine.begin() as conn:
        conn.execute(text(f"UPDATE users SET {field}=:value WHERE id=:uid"), {"value": value, "uid": int(number)})
        if bound:
            conn.execute(text("UPDATE campus_accounts SET external_id='ext-2' WHERE number='2'"))
    status, counts = run_sync(engine, tmp_path, [student("3"), student(number)], "--apply")
    assert status == 1 and counts["高一"]["conflicts"] == 1
    with engine.connect() as conn:
        assert conn.execute(text("SELECT count(*) FROM users")).scalar() == 2
        assert conn.execute(text("SELECT external_id FROM campus_accounts")).all() == [("ext-2" if bound else None,)]


def test_school_guard_and_boolean_field_contract(tmp_path):
    engine = roster_database(tmp_path)
    school = ["--expected-school-id", "sandbox-school"]
    with engine.begin() as conn:
        conn.execute(text("UPDATE users SET grade_level=' 高一年级 ', class_name='高一年级 １ 班' WHERE id=1"))
    for bad in (
        student("4", campus_school_id="wrong-school", class_name="排除班"),
        student("4", unique_name_in_class="true"),
        student("4", unknown_field=False),
    ):
        status, counts = run_sync(
            engine, tmp_path, [student("3"), bad], "--apply", *school, "--exclude-classes", "排除班",
        )
        assert status == 1 and counts["高一"]["conflicts"] == 1
    with engine.connect() as conn:
        assert conn.execute(text("SELECT count(*) FROM users")).scalar() == 2
    status, counts = run_sync(
        engine, tmp_path, [student("1", class_name="1班", unique_name_in_class=False)], "--apply", *school,
    )
    assert status == 0 and counts["高一"]["claimed"] == 1


def test_apply_commit_failure_removes_only_new_rollback_file(tmp_path, monkeypatch, capsys):
    from backend.app import database

    engine = roster_database(tmp_path)
    src, out = tmp_path / "audited.json", tmp_path / "inverse.json"
    src.write_text(json.dumps([student("3")]))

    class FailingSession(Session):
        def commit(self):
            assert out.exists()
            raise RuntimeError("synthetic commit failure")

    monkeypatch.setattr(database, "engine", engine)
    monkeypatch.setattr(database, "SessionLocal", lambda: FailingSession(engine))
    assert sync_campus_bindings.main(["--input", str(src), "--apply", "--rollback-out", str(out)]) == 2
    assert json.loads(capsys.readouterr().out)["unknown"]["conflicts"] == 1
    assert not out.exists()
    with engine.connect() as conn:
        assert conn.execute(text("SELECT count(*) FROM users")).scalar() == 2
