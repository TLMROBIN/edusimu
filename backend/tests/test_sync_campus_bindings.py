import json
import os
import subprocess
import sys
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from backend.app.database import Base
from backend.app.models import User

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


def test_partial_roster_cannot_claim_a_student_by_class_and_name_alone(tmp_path):
    engine = roster_database(tmp_path)
    try:
        with engine.begin() as conn:
            conn.execute(text("UPDATE users SET class_name='高一1班' WHERE id=1"))
        status, counts = run_sync(engine, tmp_path, [student("9", name="Student-1")], "--apply")
        assert status == 1 and counts["高一"]["conflicts"] == 1
        with engine.connect() as conn:
            assert conn.execute(text("SELECT number, external_id FROM campus_accounts")).all() == [("2", None)]
    finally:
        engine.dispose()
