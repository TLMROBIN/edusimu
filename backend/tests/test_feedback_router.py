import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker

from backend.app import init_db
from backend.app.auth import create_access_token, require_role
from backend.app.database import Base, settings
from backend.app.main import app
from backend.app.models import AgentApiKey, Animation, AnimationFeedback, Subject, TextbookNode, User
from backend.app.routers import animations as animations_router
from backend.app.routers import feedback as feedback_router
from backend.app.schemas import (
    AgentApiKeyCreate,
    AgentApiKeyUpdate,
    AnimationFeedbackCreate,
    AnimationFeedbackUpdate,
)


class FeedbackRouterTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory(prefix="edusimu-feedback-")
        self.original_agent_api_key = settings.agent_api_key
        settings.agent_api_key = None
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
            grade_level="高二",
            class_name="高二1班",
            is_active=True,
        )
        self.student2 = User(
            username="stu2",
            password_hash="x",
            role="student",
            real_name="李同学",
            grade_level="高二",
            class_name="高二2班",
            is_active=True,
        )
        self.teacher1 = User(
            username="tea1",
            password_hash="x",
            role="teacher",
            real_name="王老师",
            class_name="高二1班",
            is_active=True,
        )
        self.teacher2 = User(
            username="tea2",
            password_hash="x",
            role="teacher",
            real_name="赵老师",
            class_name="高二2班",
            is_active=True,
        )
        self.admin = User(
            username="admin_fb",
            password_hash="x",
            role="admin",
            real_name="管理员",
            is_active=True,
        )

        self.physics = Subject(name="physics", display_name="物理", sort_order=1)
        self.chemistry = Subject(name="chemistry", display_name="化学", sort_order=2)
        self.db.add_all([self.student1, self.student2, self.teacher1, self.teacher2, self.admin, self.physics, self.chemistry])
        self.db.flush()

        book = TextbookNode(subject_id=self.physics.id, name="必修一", node_type="book", sort_order=1)
        self.db.add(book)
        self.db.flush()
        section = TextbookNode(subject_id=self.physics.id, parent_id=book.id, name="牛顿第二定律", node_type="section", sort_order=1)
        self.db.add(section)
        self.db.flush()

        self.anim_t1 = Animation(
            title="探究加速度与力的关系",
            subject_id=self.physics.id,
            textbook_node_id=section.id,
            author="王老师",
            file_path="/tmp/t1_newton.html",
            source_type="original",
            is_published=True,
            review_status="approved",
            validation_status="passed",
            created_by=self.teacher1.id,
        )
        self.anim_t2 = Animation(
            title="原电池工作原理",
            subject_id=self.chemistry.id,
            author="赵老师",
            file_path="/tmp/t2_battery.html",
            source_type="original",
            is_published=True,
            review_status="approved",
            validation_status="passed",
            created_by=self.teacher2.id,
        )
        self.anim_unpub = Animation(
            title="未发布草稿课件",
            subject_id=self.physics.id,
            author="王老师",
            file_path="/tmp/t1_draft.html",
            source_type="original",
            is_published=False,
            review_status="pending_review",
            validation_status="passed",
            created_by=self.teacher1.id,
        )
        self.db.add_all([self.anim_t1, self.anim_t2, self.anim_unpub])
        self.db.commit()

    def tearDown(self):
        self.db.close()
        Base.metadata.drop_all(self.engine)
        self.engine.dispose()
        settings.agent_api_key = self.original_agent_api_key
        self.temp_dir.cleanup()

    async def submit(self, anim_id, user, content="滑块拖动卡顿", category="bug", device_info="触屏/平板 · 1024×768"):
        return await feedback_router.create_animation_feedback(
            anim_id,
            AnimationFeedbackCreate(category=category, content=content, device_info=device_info),
            current_user=user,
            db=self.db,
        )

    async def list_for_anim(self, anim_id, user, status_filter=None, category=None, page=1, page_size=20):
        return await feedback_router.list_animation_feedback(
            anim_id,
            status_filter=status_filter,
            category=category,
            page=page,
            page_size=page_size,
            current_user=user,
            db=self.db,
        )

    async def manage(self, user, animation_id=None, subject_id=None, status_filter=None, category=None, q=None, page=1, page_size=20):
        return await feedback_router.list_manage_feedback(
            animation_id=animation_id,
            subject_id=subject_id,
            status_filter=status_filter,
            category=category,
            q=q,
            page=page,
            page_size=page_size,
            current_user=user,
            db=self.db,
        )

    async def agent_list(
        self,
        principal,
        animation_id=None,
        subject_id=None,
        subject_name=None,
        creator_id=None,
        status_filter=None,
        category=None,
        since=None,
        created_since=None,
        q=None,
        sort="latest",
        page=1,
        page_size=50,
    ):
        return await feedback_router.agent_list_feedback(
            animation_id=animation_id,
            subject_id=subject_id,
            subject_name=subject_name,
            creator_id=creator_id,
            status_filter=status_filter,
            category=category,
            since=since,
            created_since=created_since,
            q=q,
            sort=sort,
            page=page,
            page_size=page_size,
            principal=principal,
            db=self.db,
        )

    async def agent_summary(self, principal, subject_id=None, subject_name=None, creator_id=None, only_open=False, limit=50):
        return await feedback_router.agent_feedback_summary(
            subject_id=subject_id,
            subject_name=subject_name,
            creator_id=creator_id,
            only_open=only_open,
            limit=limit,
            principal=principal,
            db=self.db,
        )

    async def test_validation_creation_cooldown_and_access_control(self):
        with self.assertRaises(ValidationError):
            AnimationFeedbackCreate(category="bug", content="   ")
        with self.assertRaises(ValidationError):
            AnimationFeedbackCreate(category="bug", content="a")
        with self.assertRaises(ValidationError):
            AnimationFeedbackCreate(category="invalid_cat", content="正常反馈内容")

        with self.assertRaises(HTTPException) as unpub_err:
            await self.submit(self.anim_unpub.id, self.student1)
        self.assertEqual(unpub_err.exception.status_code, 403)

        created = await self.submit(self.anim_t1.id, self.student1, content="  滑块在平板上拖动不跟手  ", category="bug")
        self.assertEqual(created.status, "open")
        self.assertEqual(created.status_label, "待处理")
        self.assertEqual(created.category_label, "使用问题")
        self.assertEqual(created.content, "滑块在平板上拖动不跟手")
        self.assertEqual(created.animation.textbook_path, "必修一 / 牛顿第二定律")
        self.assertEqual(created.submitter.display_name, "张同学")

        with self.assertRaises(HTTPException) as cooldown_err:
            await self.submit(self.anim_t1.id, self.student1, content="马上再发一条", category="suggestion")
        self.assertEqual(cooldown_err.exception.status_code, 429)
        self.assertIn("Retry-After", cooldown_err.exception.headers)

        other_created = await self.submit(self.anim_t1.id, self.student2, content="建议增加实验步骤提示", category="suggestion")
        self.assertEqual(other_created.submitter.class_name, "高二2班")

        stu1_view = await self.list_for_anim(self.anim_t1.id, self.student1)
        self.assertFalse(stu1_view.can_manage)
        self.assertEqual(stu1_view.total, 1)
        self.assertEqual(stu1_view.items[0].id, created.id)
        self.assertEqual(stu1_view.summary.total, 1)

    async def test_teacher_scoping_and_admin_management(self):
        fb1 = await self.submit(self.anim_t1.id, self.student1, content="纸带读数刻度偏小", category="bug")
        fb2 = await self.submit(self.anim_t2.id, self.student2, content="原电池电极正负极标注建议高亮", category="suggestion")

        # Teacher1 viewing own courseware sees all feedback and can manage
        t1_own_anim = await self.list_for_anim(self.anim_t1.id, self.teacher1)
        self.assertTrue(t1_own_anim.can_manage)
        self.assertEqual(t1_own_anim.total, 1)

        # Teacher1 viewing Teacher2's courseware cannot manage and only sees own submitted feedback
        t1_other_anim = await self.list_for_anim(self.anim_t2.id, self.teacher1)
        self.assertFalse(t1_other_anim.can_manage)
        self.assertEqual(t1_other_anim.total, 0)

        t1_submitted_on_t2 = await self.submit(self.anim_t2.id, self.teacher1, content="同行老师测试反馈", category="other")
        t1_other_anim_after = await self.list_for_anim(self.anim_t2.id, self.teacher1)
        self.assertFalse(t1_other_anim_after.can_manage)
        self.assertEqual(t1_other_anim_after.total, 1)
        self.assertEqual(t1_other_anim_after.items[0].id, t1_submitted_on_t2.id)

        # /manage scoping for teacher1
        t1_manage = await self.manage(self.teacher1)
        self.assertEqual(t1_manage.total, 1)
        self.assertEqual(t1_manage.items[0].id, fb1.id)

        with self.assertRaises(HTTPException) as forbidden_manage:
            await self.manage(self.teacher1, animation_id=self.anim_t2.id)
        self.assertEqual(forbidden_manage.exception.status_code, 403)

        # Teacher1 can patch fb1, cannot patch fb2
        patched_fb1 = await feedback_router.update_animation_feedback(
            fb1.id,
            AnimationFeedbackUpdate(status="in_progress", reply="正在放大刻度字体"),
            current_user=self.teacher1,
            db=self.db,
        )
        self.assertEqual(patched_fb1.status, "in_progress")
        self.assertEqual(patched_fb1.reply, "正在放大刻度字体")
        self.assertEqual(patched_fb1.replied_by_name, "王老师")

        with self.assertRaises(HTTPException) as forbidden_patch:
            await feedback_router.update_animation_feedback(
                fb2.id,
                AnimationFeedbackUpdate(status="resolved"),
                current_user=self.teacher1,
                db=self.db,
            )
        self.assertEqual(forbidden_patch.exception.status_code, 403)

        # Admin sees all feedback and filters properly
        admin_all = await self.manage(self.admin)
        self.assertEqual(admin_all.total, 3)
        self.assertEqual(admin_all.summary.open, 2)
        self.assertEqual(admin_all.summary.in_progress, 1)

        admin_chem = await self.manage(self.admin, subject_id=self.chemistry.id, q="电极")
        self.assertEqual(admin_chem.total, 1)
        self.assertEqual(admin_chem.items[0].id, fb2.id)

        # Delete feedback
        del_res = await feedback_router.delete_animation_feedback(
            t1_submitted_on_t2.id,
            current_user=self.admin,
            db=self.db,
        )
        self.assertEqual(del_res["message"], "反馈已删除")
        self.assertEqual((await self.manage(self.admin)).total, 2)

    async def test_delete_animation_cleans_up_feedback_under_foreign_keys(self):
        await self.submit(self.anim_t1.id, self.student1, content="删课件前的反馈", category="content")
        self.db.execute(text("PRAGMA foreign_keys = ON"))
        result = await animations_router.delete_animation(
            self.anim_t1.id,
            current_user=self.teacher1,
            db=self.db,
        )
        self.assertEqual(result["message"], "动画已删除")
        remaining = self.db.query(AnimationFeedback).filter(AnimationFeedback.animation_id == self.anim_t1.id).count()
        self.assertEqual(remaining, 0)

    async def test_agent_keys_and_agent_api_endpoints(self):
        # Create read and write keys as admin
        read_key = await feedback_router.create_agent_key(
            AgentApiKeyCreate(name="巡检只读", scope="feedback:read"),
            current_user=self.admin,
            db=self.db,
        )
        write_key = await feedback_router.create_agent_key(
            AgentApiKeyCreate(name="自动回复读写", scope="feedback:write"),
            current_user=self.admin,
            db=self.db,
        )
        self.assertTrue(read_key.api_key.startswith("edusimu_agent_"))
        self.assertNotEqual(read_key.api_key, read_key.key_prefix)

        listed_keys = await feedback_router.list_agent_keys(current_user=self.admin, db=self.db)
        self.assertEqual(len(listed_keys), 2)
        self.assertFalse(hasattr(listed_keys[0], "api_key"))

        # Missing / invalid auth -> 401
        with self.assertRaises(HTTPException) as missing_auth:
            await feedback_router.authenticate_agent(x_agent_api_key=None, authorization=None, db=self.db)
        self.assertEqual(missing_auth.exception.status_code, 401)

        with self.assertRaises(HTTPException) as bad_auth:
            await feedback_router.authenticate_agent(x_agent_api_key="wrong-key", authorization=None, db=self.db)
        self.assertEqual(bad_auth.exception.status_code, 401)

        # Student / Teacher JWT must not authenticate as Agent
        stu_jwt = create_access_token({"sub": self.student1.username, "role": "student"})
        with self.assertRaises(HTTPException) as stu_auth:
            await feedback_router.authenticate_agent(x_agent_api_key=None, authorization=f"Bearer {stu_jwt}", db=self.db)
        self.assertEqual(stu_auth.exception.status_code, 401)

        # Admin JWT succeeds
        admin_jwt = create_access_token({"sub": self.admin.username, "role": "admin"})
        admin_principal = await feedback_router.authenticate_agent(
            x_agent_api_key=None,
            authorization=f"Bearer {admin_jwt}",
            db=self.db,
        )
        self.assertEqual(admin_principal.scope, "feedback:write")

        # Env key fallback succeeds with read scope
        settings.agent_api_key = "env-secret-agent-token"
        env_principal = await feedback_router.authenticate_agent(
            x_agent_api_key="env-secret-agent-token",
            authorization=None,
            db=self.db,
        )
        self.assertEqual(env_principal.auth_type, "env_key")
        self.assertEqual(env_principal.scope, "feedback:read")

        # DB read key via Bearer header
        read_principal = await feedback_router.authenticate_agent(
            x_agent_api_key=None,
            authorization=f"Bearer {read_key.api_key}",
            db=self.db,
        )
        self.assertEqual(read_principal.scope, "feedback:read")
        db_read_key = self.db.query(AgentApiKey).filter(AgentApiKey.id == read_key.id).first()
        self.assertIsNotNone(db_read_key.last_used_at)

        # Seed feedback records across different times/statuses/subjects
        fb_old = await self.submit(self.anim_t1.id, self.student1, content="旧问题：公式字号偏小", category="content")
        fb_new = await self.submit(self.anim_t2.id, self.student2, content="新建议：希望增加重置按钮", category="suggestion")
        # Backdate fb_old for since / sort testing
        old_dt = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=3)
        self.db.query(AnimationFeedback).filter(AnimationFeedback.id == fb_old.id).update(
            {"created_at": old_dt, "updated_at": old_dt}
        )
        self.db.commit()

        # Mark fb_new as in_progress
        await feedback_router.update_animation_feedback(
            fb_new.id,
            AnimationFeedbackUpdate(status="in_progress"),
            current_user=self.admin,
            db=self.db,
        )

        # Agent list filters
        res_open_or_prog = await self.agent_list(read_principal, status_filter="open,in_progress", sort="oldest")
        self.assertEqual(res_open_or_prog.total, 2)
        self.assertEqual([item.id for item in res_open_or_prog.items], [fb_old.id, fb_new.id])
        self.assertFalse(res_open_or_prog.can_manage)

        with self.assertRaises(HTTPException) as bad_status:
            await self.agent_list(read_principal, status_filter="open,bogus")
        self.assertEqual(bad_status.exception.status_code, 400)

        res_since = await self.agent_list(read_principal, since=datetime.now(timezone.utc) - timedelta(days=1))
        self.assertEqual(res_since.total, 1)
        self.assertEqual(res_since.items[0].id, fb_new.id)

        # Recently updated older submissions are excluded by created_since.
        await feedback_router.update_animation_feedback(
            fb_old.id,
            AnimationFeedbackUpdate(reply="正在核查"),
            current_user=self.admin,
            db=self.db,
        )
        cutoff = datetime.now(timezone.utc) - timedelta(days=1)
        self.assertEqual((await self.agent_list(read_principal, since=cutoff)).total, 2)
        self.assertEqual(
            [item.id for item in (await self.agent_list(read_principal, created_since=cutoff)).items],
            [fb_new.id],
        )

        res_subject = await self.agent_list(read_principal, subject_name="物理")
        self.assertEqual(res_subject.total, 1)
        self.assertEqual(res_subject.items[0].id, fb_old.id)

        # Agent summary
        summary_all = await self.agent_summary(read_principal)
        self.assertEqual(summary_all.total_animations, 2)
        self.assertEqual(summary_all.courseware_count, 3)
        self.assertEqual(summary_all.courseware_without_feedback, 1)
        self.assertEqual(summary_all.latest_feedback_at, fb_new.created_at)
        self.assertEqual(summary_all.summary.open, 1)
        self.assertEqual(summary_all.summary.in_progress, 1)
        self.assertEqual(summary_all.items[0].animation.id, self.anim_t1.id)
        self.assertEqual(summary_all.items[0].open_count, 1)

        summary_only_open = await self.agent_summary(read_principal, only_open=True)
        self.assertEqual(summary_only_open.total_animations, 1)
        self.assertEqual(summary_only_open.courseware_count, 3)
        self.assertEqual(summary_only_open.courseware_without_feedback, 1)
        self.assertEqual(summary_only_open.items[0].animation.id, self.anim_t1.id)

        summary_empty = await feedback_router.agent_feedback_summary(
            animation_id=self.anim_unpub.id, limit=50, principal=read_principal, db=self.db
        )
        self.assertEqual(summary_empty.courseware_count, 1)
        self.assertEqual(summary_empty.courseware_without_feedback, 1)
        self.assertIsNone(summary_empty.latest_feedback_at)
        self.assertEqual(summary_empty.items, [])

        # Read single feedback
        single = await feedback_router.agent_get_feedback(fb_old.id, principal=read_principal, db=self.db)
        self.assertEqual(single.id, fb_old.id)

        # Read-only key cannot PATCH
        with self.assertRaises(HTTPException) as readonly_err:
            await feedback_router.agent_patch_feedback(
                fb_old.id,
                AnimationFeedbackUpdate(status="resolved", reply="已处理"),
                principal=read_principal,
                db=self.db,
            )
        self.assertEqual(readonly_err.exception.status_code, 403)

        # Write key can PATCH and marks replied_by_name="AI Agent"
        write_principal = await feedback_router.authenticate_agent(
            x_agent_api_key=write_key.api_key,
            authorization=None,
            db=self.db,
        )
        agent_patched = await feedback_router.agent_patch_feedback(
            fb_old.id,
            AnimationFeedbackUpdate(status="resolved", reply="AI Agent 自动提交修复PR"),
            principal=write_principal,
            db=self.db,
        )
        self.assertEqual(agent_patched.status, "resolved")
        self.assertEqual(agent_patched.replied_by_name, "AI Agent")

        # Disable and delete key revokes access
        await feedback_router.update_agent_key(
            read_key.id,
            AgentApiKeyUpdate(is_active=False),
            current_user=self.admin,
            db=self.db,
        )
        with self.assertRaises(HTTPException) as disabled_err:
            await feedback_router.authenticate_agent(x_agent_api_key=read_key.api_key, authorization=None, db=self.db)
        self.assertEqual(disabled_err.exception.status_code, 401)

        await feedback_router.delete_agent_key(write_key.id, current_user=self.admin, db=self.db)
        with self.assertRaises(HTTPException) as deleted_err:
            await feedback_router.authenticate_agent(x_agent_api_key=write_key.api_key, authorization=None, db=self.db)
        self.assertEqual(deleted_err.exception.status_code, 401)

    async def test_reply_clearing_pagination_role_guards_and_route_registration(self):
        # Clear reply resets reply, replied_by, replied_at, and replied_by_name
        fb = await self.submit(self.anim_t1.id, self.student1, content="第一条分页反馈", category="bug")
        await self.submit(self.anim_t1.id, self.student2, content="第二条分页反馈", category="suggestion")
        patched = await feedback_router.update_animation_feedback(
            fb.id,
            AnimationFeedbackUpdate(status="resolved", reply="已解决"),
            current_user=self.teacher1,
            db=self.db,
        )
        self.assertEqual(patched.replied_by_name, "王老师")
        cleared = await feedback_router.update_animation_feedback(
            fb.id,
            AnimationFeedbackUpdate(reply=""),
            current_user=self.teacher1,
            db=self.db,
        )
        self.assertIsNone(cleared.reply)
        self.assertIsNone(cleared.replied_by)
        self.assertIsNone(cleared.replied_at)
        self.assertIsNone(cleared.replied_by_name)

        # Pagination has_more
        page1 = await self.list_for_anim(self.anim_t1.id, self.teacher1, page=1, page_size=1)
        self.assertEqual(page1.total, 2)
        self.assertEqual(len(page1.items), 1)
        self.assertTrue(page1.has_more)
        page2 = await self.list_for_anim(self.anim_t1.id, self.teacher1, page=2, page_size=1)
        self.assertFalse(page2.has_more)

        # Role checker guards
        admin_only_checker = require_role(["admin"])
        with self.assertRaises(HTTPException) as teacher_denied:
            await admin_only_checker(current_user=self.teacher1)
        self.assertEqual(teacher_denied.exception.status_code, 403)
        teacher_or_admin_checker = require_role(["teacher", "admin"])
        with self.assertRaises(HTTPException) as student_denied:
            await teacher_or_admin_checker(current_user=self.student1)
        self.assertEqual(student_denied.exception.status_code, 403)

        # init_database creates both feedback tables cleanly
        fresh_engine = create_engine(
            f"sqlite:///{Path(self.temp_dir.name) / 'init_check.db'}",
            connect_args={"check_same_thread": False},
        )
        fresh_db = sessionmaker(autocommit=False, autoflush=False, bind=fresh_engine)()
        original_engine = init_db.engine
        try:
            init_db.engine = fresh_engine
            Base.metadata.create_all(bind=fresh_engine)
            init_db.init_database(fresh_db)
            tables = set(inspect(fresh_engine).get_table_names())
            self.assertIn("animation_feedback", tables)
            self.assertIn("agent_api_keys", tables)
        finally:
            init_db.engine = original_engine
            fresh_db.close()
            fresh_engine.dispose()

        # Main FastAPI app registers feedback & agent routes
        paths = {route.path for route in app.routes}
        self.assertIn("/api/feedback/animations/{animation_id}", paths)
        self.assertIn("/api/feedback/manage", paths)
        self.assertIn("/api/feedback/agent-keys", paths)
        self.assertIn("/api/agent/feedback", paths)
        self.assertIn("/api/agent/feedback/summary", paths)
        self.assertIn("/api/agent/feedback/{feedback_id}", paths)
