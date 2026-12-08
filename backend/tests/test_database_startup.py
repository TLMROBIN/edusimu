import unittest
from unittest.mock import patch

from sqlalchemy import create_engine, inspect, select
from sqlalchemy.orm import Session
from sqlalchemy.schema import CreateTable

from backend.app import init_db, main
from backend.app.database import Base
from backend.app.models import DanmakuMessage, Subject


class DatabaseStartupTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")
        self.addCleanup(self.engine.dispose)

    def start_twice(self):
        with (
            patch.object(init_db, "engine", self.engine),
            patch.object(main, "SessionLocal", lambda: Session(self.engine)),
        ):
            main.startup()
            main.startup()

    def assert_initialized(self):
        with Session(self.engine) as db:
            self.assertEqual(set(inspect(self.engine).get_table_names()), set(Base.metadata.tables))
            subjects = db.scalars(select(Subject.name)).all()
            self.assertEqual(len(subjects), len(set(subjects)))
            self.assertIn("physics", subjects)

    def test_new_database_initializes_twice(self):
        self.start_twice()
        self.assert_initialized()

    def test_legacy_database_preserves_rows_while_relaxing_session_constraint(self):
        message = DanmakuMessage.__table__
        Base.metadata.create_all(self.engine, tables=[Base.metadata.tables["subjects"]])
        original_ddl = str(CreateTable(message).compile(dialect=self.engine.dialect))
        legacy_ddl = original_ddl.replace("session_id INTEGER", "session_id INTEGER NOT NULL", 1)
        self.assertNotEqual(legacy_ddl, original_ddl)
        with self.engine.begin() as conn:
            conn.exec_driver_sql(legacy_ddl)
            conn.execute(message.insert().values(
                id=123, session_id=5, animation_id=7, class_name="示例班",
                user_id=11, content="测试提问",
            ))

        self.start_twice()
        self.assert_initialized()
        inspector = inspect(self.engine)
        columns = {column["name"]: column for column in inspector.get_columns(message.name)}
        self.assertTrue(columns["session_id"]["nullable"])
        self.assertEqual(
            {index["name"] for index in inspector.get_indexes(message.name)},
            {index.name for index in message.indexes},
        )
        with Session(self.engine) as db:
            row = db.get(DanmakuMessage, 123)
            self.assertEqual((row.content, row.session_id), ("测试提问", 5))
