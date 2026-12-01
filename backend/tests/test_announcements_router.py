import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import HTTPException
from sqlalchemy import create_engine, inspect
from sqlalchemy.orm import sessionmaker

from backend.app import init_db
from backend.app.auth import create_access_token, require_role
from backend.app.database import Base, settings
from backend.app.main import app
from backend.app.models import (
    AgentApiKey,
    Animation,
    Announcement,
    Subject,
    User,
)
from backend.app.routers import admin as admin_router
from backend.app.routers import animations as animations_router
from backend.app.routers import announcements as announcements_router
from backend.app.routers import feedback as feedback_router
from backend.app.schemas import (
    AgentApiKeyCreate,
    AnimationUpdate,
    AnnouncementCreate,
    AnnouncementUpdate,
)
from scripts import manage_announcements


class AnnouncementsRouterTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory(prefix="edusimu-announcements-")
        self.original_agent_api_key = settings.agent_api_key
        settings.agent_api_key = None
        self.engine = create_engine(
            f"sqlite:///{Path(self.temp_dir.name) / 'test.db'}",
            connect_args={"check_same_thread": False},
        )
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)
        self.db = self.Session()

        self.student = User(
            username="stu_ann",
            password_hash="x",
            role="student",
            real_name="张同学",
            is_active=True,
        )
        self.teacher = User(
            username="tea_ann",
            password_hash="x",
            role="teacher",
            real_name="王老师",
            is_active=True,
        )
        self.admin = User(
            username="admin_ann",
            password_hash="x",
            role="admin",
            real_name="系统管理员",
            is_active=True,
        )
        self.physics = Subject(name="physics", display_name="物理", sort_order=1)
        self.db.add_all([self.student, self.teacher, self.admin, self.physics])
        self.db.flush()

        self.anim_pub1 = Animation(
            title="探究小车速度随时间变化的规律",
            subject_id=self.physics.id,
            author="王老师",
            file_path="/tmp/m01.html",
            source_type="original",
            is_published=True,
            has_quiz=True,
            review_status="approved",
            validation_status="passed",
            created_by=self.teacher.id,
        )
        self.anim_pub2 = Animation(
            title="探究平抛运动的特点",
            subject_id=self.physics.id,
            author="王老师",
            file_path="/tmp/m04.html",
            source_type="original",
            is_published=True,
            has_quiz=False,
            review_status="approved",
            validation_status="passed",
            created_by=self.teacher.id,
        )
        self.anim_draft = Animation(
            title="未发布内部测试课件",
            subject_id=self.physics.id,
            author="王老师",
            file_path="/tmp/draft.html",
            source_type="original",
            is_published=False,
            review_status="pending_review",
            validation_status="passed",
            created_by=self.teacher.id,
        )
        self.db.add_all([self.anim_pub1, self.anim_pub2, self.anim_draft])
        self.db.commit()

    def tearDown(self):
        settings.agent_api_key = self.original_agent_api_key
        self.db.close()
        self.engine.dispose()
        self.temp_dir.cleanup()

    def test_init_database_creates_announcement_tables(self):
        fresh_engine = create_engine(
            f"sqlite:///{Path(self.temp_dir.name) / 'init.db'}",
            connect_args={"check_same_thread": False},
        )
        fresh_db = sessionmaker(autocommit=False, autoflush=False, bind=fresh_engine)()
        original_engine = init_db.engine
        try:
            init_db.engine = fresh_engine
            init_db.init_database(fresh_db)
            tables = set(inspect(fresh_engine).get_table_names())
            self.assertIn("announcements", tables)
            self.assertIn("announcement_animations", tables)
        finally:
            init_db.engine = original_engine
            fresh_db.close()
            fresh_engine.dispose()

    def test_route_registration_orders_summary_and_manage_before_id(self):
        paths = [route.path for route in app.routes if hasattr(route, "path")]
        summary_idx = paths.index("/api/announcements/summary")
        manage_idx = paths.index("/api/announcements/manage")
        detail_idx = paths.index("/api/announcements/{announcement_id}")
        self.assertLess(summary_idx, detail_idx)
        self.assertLess(manage_idx, detail_idx)
        self.assertIn("/api/agent/announcements", paths)

    async def test_admin_crud_pinning_and_unpublished_animation_filtering(self):
        created = await announcements_router.create_announcement(
            AnnouncementCreate(
                title="上线力学实验合集与随堂练习",
                category="courseware",
                version="v2.5.0",
                summary="新增两节物理实验课件。",
                content="1. 支持打点计时器纸带测量。\n2. 新增平抛运动轨迹分析。",
                is_pinned=True,
                is_published=True,
                animation_ids=[self.anim_pub1.id, self.anim_draft.id, self.anim_pub1.id],
            ),
            current_user=self.admin,
            db=self.db,
        )
        self.assertEqual(created.category_label, "课件上新")
        self.assertEqual(created.created_by_name, "系统管理员")
        self.assertTrue(created.is_pinned)
        self.assertTrue(created.is_published)
        self.assertIsNotNone(created.published_at)
        self.assertEqual(
            [item.id for item in created.related_animations],
            [self.anim_pub1.id, self.anim_draft.id],
        )

        # Student listing hides unpublished animations
        student_list = await announcements_router.list_announcements(
            page=1,
            page_size=20,
            current_user=self.student,
            db=self.db,
        )
        self.assertEqual(student_list.total, 1)
        self.assertEqual(
            [item.id for item in student_list.items[0].related_animations],
            [self.anim_pub1.id],
        )

        # Draft announcement creation and publishing transition
        draft = await announcements_router.create_announcement(
            AnnouncementCreate(
                title="草稿：下周系统维护预告",
                category="maintenance",
                content="预计周日凌晨维护 15 分钟。",
                is_published=False,
            ),
            current_user=self.admin,
            db=self.db,
        )
        self.assertFalse(draft.is_published)
        self.assertIsNone(draft.published_at)

        with self.assertRaises(HTTPException) as ctx:
            await announcements_router.get_announcement(draft.id, current_user=self.student, db=self.db)
        self.assertEqual(ctx.exception.status_code, 404)

        published = await announcements_router.update_announcement(
            draft.id,
            AnnouncementUpdate(
                is_published=True,
                animation_ids=[self.anim_pub2.id],
            ),
            current_user=self.admin,
            db=self.db,
        )
        self.assertTrue(published.is_published)
        self.assertIsNotNone(published.published_at)
        self.assertEqual([item.id for item in published.related_animations], [self.anim_pub2.id])

        # Manage endpoint returns summary counts
        managed = await announcements_router.list_manage_announcements(
            page=1,
            page_size=20,
            current_user=self.admin,
            db=self.db,
        )
        self.assertEqual(managed.summary.total, 2)
        self.assertEqual(managed.summary.published, 2)
        self.assertEqual(managed.summary.pinned, 1)

        deleted = await announcements_router.delete_announcement(
            draft.id,
            current_user=self.admin,
            db=self.db,
        )
        self.assertEqual(deleted["message"], "更新公告已删除")

    async def test_role_guards_block_non_admins(self):
        checker = require_role(["admin"])
        for user in (self.student, self.teacher):
            with self.assertRaises(HTTPException) as ctx:
                await checker(current_user=user)
            self.assertEqual(ctx.exception.status_code, 403)

    async def test_unread_summary_counts_since_timestamp(self):
        now = datetime.now(timezone.utc)
        old_time = now - timedelta(days=3)
        new_time = now - timedelta(hours=2)

        await announcements_router.create_announcement(
            AnnouncementCreate(
                title="旧公告",
                category="feature",
                content="三天前的功能更新",
                is_published=True,
                published_at=old_time,
            ),
            current_user=self.admin,
            db=self.db,
        )
        latest = await announcements_router.create_announcement(
            AnnouncementCreate(
                title="新公告",
                category="courseware",
                content="两小时前的课件上新",
                is_published=True,
                published_at=new_time,
            ),
            current_user=self.admin,
            db=self.db,
        )

        all_summary = await announcements_router.get_announcements_summary(
            since=None,
            current_user=self.student,
            db=self.db,
        )
        self.assertEqual(all_summary.total, 2)
        self.assertEqual(all_summary.unread_count, 2)
        self.assertEqual(all_summary.latest_id, latest.id)

        since_summary = await announcements_router.get_announcements_summary(
            since=now - timedelta(days=1),
            current_user=self.student,
            db=self.db,
        )
        self.assertEqual(since_summary.total, 2)
        self.assertEqual(since_summary.unread_count, 1)

    async def test_agent_api_permissions_and_direct_publish(self):
        read_key = await feedback_router.create_agent_key(
            AgentApiKeyCreate(name="只读巡检", scope="feedback:read"),
            current_user=self.admin,
            db=self.db,
        )
        write_key = await feedback_router.create_agent_key(
            AgentApiKeyCreate(name="发布机器人", scope="feedback:write"),
            current_user=self.admin,
            db=self.db,
        )

        read_principal = await feedback_router.authenticate_agent(
            x_agent_api_key=read_key.api_key,
            authorization=None,
            db=self.db,
        )
        write_principal = await feedback_router.authenticate_agent(
            x_agent_api_key=write_key.api_key,
            authorization=None,
            db=self.db,
        )

        # Read-only key cannot create
        with self.assertRaises(HTTPException) as ctx:
            await announcements_router.agent_create_announcement(
                AnnouncementCreate(title="无权创建", content="测试"),
                principal=read_principal,
                db=self.db,
            )
        self.assertEqual(ctx.exception.status_code, 403)

        # Write key can create, patch, list, and delete
        created = await announcements_router.agent_create_announcement(
            AnnouncementCreate(
                title="后端自动同步新课件",
                category="courseware",
                content="已自动导入并发布新课件。",
                animation_ids=[self.anim_pub1.id],
            ),
            principal=write_principal,
            db=self.db,
        )
        self.assertEqual(created.created_by_name, "发布机器人")

        listed = await announcements_router.agent_list_announcements(
            page=1,
            page_size=50,
            principal=read_principal,
            db=self.db,
        )
        self.assertEqual(listed.total, 1)

        patched = await announcements_router.agent_update_announcement(
            created.id,
            AnnouncementUpdate(is_pinned=True),
            principal=write_principal,
            db=self.db,
        )
        self.assertTrue(patched.is_pinned)

        # Admin JWT also works on agent endpoint
        admin_jwt = create_access_token({"sub": self.admin.username, "role": self.admin.role})
        jwt_principal = await feedback_router.authenticate_agent(
            x_agent_api_key=None,
            authorization=f"Bearer {admin_jwt}",
            db=self.db,
        )
        deleted = await announcements_router.agent_delete_announcement(
            created.id,
            principal=jwt_principal,
            db=self.db,
        )
        self.assertEqual(deleted["message"], "更新公告已删除")

    def test_server_cli_add_list_update_delete(self):
        rc = manage_announcements.main(
            [
                "add",
                "--title",
                "CLI 直接发布的公告",
                "--category",
                "mixed",
                "--version",
                "v2.6.0",
                "--summary",
                "服务器直连测试",
                "--content",
                "第一行\n第二行",
                "--animation-ids",
                f"{self.anim_pub1.id},{self.anim_pub2.id}",
                "--pinned",
            ],
            session_factory=self.Session,
        )
        self.assertEqual(rc, 0)

        rows = self.db.query(Announcement).all()
        self.assertEqual(len(rows), 1)
        row_id = rows[0].id
        self.assertEqual(rows[0].created_by_name, "服务器后端")
        self.assertTrue(rows[0].is_pinned)

        rc_upd = manage_announcements.main(
            ["update", str(row_id), "--unpin", "--title", "CLI 更新后的标题"],
            session_factory=self.Session,
        )
        self.assertEqual(rc_upd, 0)

        self.db.expire_all()
        updated = self.db.query(Announcement).filter(Announcement.id == row_id).one()
        self.assertEqual(updated.title, "CLI 更新后的标题")
        self.assertFalse(updated.is_pinned)

        json_path = Path(self.temp_dir.name) / "ann.json"
        json_path.write_text(
            json.dumps(
                {
                    "title": "JSON 批量导入公告",
                    "category": "feature",
                    "content": "通过 JSON 文件直接写入。",
                    "is_published": False,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        rc_json = manage_announcements.main(
            ["add", "--from-json", str(json_path)],
            session_factory=self.Session,
        )
        self.assertEqual(rc_json, 0)
        self.assertEqual(self.db.query(Announcement).count(), 2)

        rc_list = manage_announcements.main(
            ["list", "--all"],
            session_factory=self.Session,
        )
        self.assertEqual(rc_list, 0)

        rc_del = manage_announcements.main(
            ["delete", str(row_id)],
            session_factory=self.Session,
        )
        self.assertEqual(rc_del, 0)
        self.assertEqual(self.db.query(Announcement).count(), 1)

    async def test_courseware_upload_and_publish_auto_records_announcement_once(self):
        # 1. Unpublished teacher courseware does not auto-record yet
        self.assertEqual(self.db.query(Announcement).count(), 0)
        first = announcements_router.record_courseware_upload_announcement(
            self.db,
            self.anim_draft,
            uploader=self.teacher,
        )
        self.assertIsNone(first)
        self.assertEqual(self.db.query(Announcement).count(), 0)

        # 2. Approving via admin router publishes and auto-records once
        await admin_router.approve_animation(
            self.anim_draft.id,
            current_user=self.admin,
            db=self.db,
        )
        rows = self.db.query(Announcement).all()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0].category, "courseware")
        self.assertEqual(rows[0].created_by_name, "王老师")
        self.assertIn("未发布内部测试课件", rows[0].title)
        self.assertIn("王老师", rows[0].content)
        self.assertIn("物理", rows[0].content)

        # 3. Unpublishing and re-publishing via animations router does not duplicate
        await animations_router.update_animation(
            self.anim_draft.id,
            AnimationUpdate(is_published=False),
            current_user=self.admin,
            db=self.db,
        )
        await animations_router.update_animation(
            self.anim_draft.id,
            AnimationUpdate(is_published=True),
            current_user=self.admin,
            db=self.db,
        )
        self.assertEqual(self.db.query(Announcement).count(), 1)

        # 4. Publishing an existing unpublished animation via update_animation auto-records
        pending_anim = Animation(
            title="电磁感应现象演示",
            subject_id=self.physics.id,
            author="王老师",
            file_path="/tmp/emi.html",
            source_type="original",
            is_published=False,
            review_status="pending_review",
            validation_status="passed",
            created_by=self.teacher.id,
        )
        self.db.add(pending_anim)
        self.db.commit()
        self.db.refresh(pending_anim)

        await animations_router.update_animation(
            pending_anim.id,
            AnimationUpdate(is_published=True),
            current_user=self.admin,
            db=self.db,
        )
        self.assertEqual(self.db.query(Announcement).count(), 2)
        latest = self.db.query(Announcement).order_by(Announcement.id.desc()).first()
        self.assertIn("电磁感应现象演示", latest.title)
        self.assertEqual(latest.created_by_name, "王老师")
