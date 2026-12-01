import tempfile
import unittest
from pathlib import Path

from sqlalchemy import create_engine, inspect
from sqlalchemy.orm import sessionmaker

from backend.app import init_db
from backend.app.database import Base
from backend.app.main import app
from backend.app.models import User
from backend.app.routers import welcome as welcome_router
from backend.app.routers.welcome import UserWelcomeAck, WelcomeAckRequest


class WelcomeRouterTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory(prefix="edusimu-welcome-")
        self.engine = create_engine(
            f"sqlite:///{Path(self.temp_dir.name) / 'test.db'}",
            connect_args={"check_same_thread": False},
        )
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)()

        self.student1 = User(
            username="stu1",
            password_hash="x",
            role="student",
            real_name="张同学",
            is_active=True,
        )
        self.student2 = User(
            username="stu2",
            password_hash="x",
            role="student",
            real_name="李同学",
            is_active=True,
        )
        self.db.add_all([self.student1, self.student2])
        self.db.commit()
        self.db.refresh(self.student1)
        self.db.refresh(self.student2)

    def tearDown(self):
        self.db.close()
        self.engine.dispose()
        self.temp_dir.cleanup()

    async def test_status_ack_and_idempotency(self):
        initial = await welcome_router.get_welcome_status(
            version="v1",
            current_user=self.student1,
            db=self.db,
        )
        self.assertEqual(initial.version, "v1")
        self.assertFalse(initial.acknowledged)
        self.assertIsNone(initial.acknowledged_at)

        first_ack = await welcome_router.acknowledge_welcome(
            payload=WelcomeAckRequest(version="v1"),
            current_user=self.student1,
            db=self.db,
        )
        self.assertEqual(first_ack.version, "v1")
        self.assertTrue(first_ack.acknowledged)
        self.assertIsNotNone(first_ack.acknowledged_at)

        after_ack = await welcome_router.get_welcome_status(
            version="v1",
            current_user=self.student1,
            db=self.db,
        )
        self.assertTrue(after_ack.acknowledged)
        self.assertEqual(after_ack.acknowledged_at, first_ack.acknowledged_at)

        second_ack = await welcome_router.acknowledge_welcome(
            payload=None,
            current_user=self.student1,
            db=self.db,
        )
        self.assertTrue(second_ack.acknowledged)
        self.assertEqual(second_ack.acknowledged_at, first_ack.acknowledged_at)
        self.assertEqual(
            self.db.query(UserWelcomeAck).filter(UserWelcomeAck.user_id == self.student1.id).count(),
            1,
        )

    async def test_version_and_user_isolation(self):
        await welcome_router.acknowledge_welcome(
            payload=WelcomeAckRequest(version="v1"),
            current_user=self.student1,
            db=self.db,
        )

        stu1_v2 = await welcome_router.get_welcome_status(
            version="v2",
            current_user=self.student1,
            db=self.db,
        )
        self.assertFalse(stu1_v2.acknowledged)

        stu2_v1 = await welcome_router.get_welcome_status(
            version="v1",
            current_user=self.student2,
            db=self.db,
        )
        self.assertFalse(stu2_v1.acknowledged)

    def test_init_database_creates_user_welcome_acks_table_and_routes_registered(self):
        fresh_engine = create_engine(
            f"sqlite:///{Path(self.temp_dir.name) / 'fresh.db'}",
            connect_args={"check_same_thread": False},
        )
        fresh_session_local = sessionmaker(autocommit=False, autoflush=False, bind=fresh_engine)
        original_engine = init_db.engine
        init_db.engine = fresh_engine
        try:
            init_db.Base.metadata.create_all(bind=fresh_engine)
            fresh_db = fresh_session_local()
            try:
                init_db.init_database(fresh_db)
            finally:
                fresh_db.close()
            table_names = set(inspect(fresh_engine).get_table_names())
            self.assertIn("user_welcome_acks", table_names)
        finally:
            init_db.engine = original_engine
            fresh_engine.dispose()

        paths = {route.path for route in app.routes}
        self.assertIn("/api/welcome/status", paths)
        self.assertIn("/api/welcome/ack", paths)
