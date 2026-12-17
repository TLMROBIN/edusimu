import unittest

from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from backend.app.courseware_categories import CoursewareCategory
from backend.app.database import Base
from backend.app.models import Animation, Subject, TextbookNode, User
from backend.app.routers.animations import get_animation_count, get_animations, update_animation
from backend.app.schemas import AnimationUpdate


class CoursewareCategoryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.addCleanup(self.db.close)
        self.teacher = User(username="teacher", password_hash="fixture", role="teacher")
        self.student = User(username="student", password_hash="fixture", role="student")
        self.physics = Subject(name="physics", display_name="物理")
        self.math = Subject(name="math", display_name="数学")
        self.chapter = TextbookNode(name="电学", node_type="section", subject=self.physics)
        self.db.add_all([self.teacher, self.student, self.physics, self.math, self.chapter])
        self.db.flush()

    def add_courseware(self, title, category=None, published=True, subject=None, **extra):
        item = Animation(
            title=title,
            subject=subject or self.physics,
            textbook_node=self.chapter if subject is None else None,
            category=category.value if category else None,
            file_path="fixture.html",
            is_published=published,
            creator=self.teacher,
            **extra,
        )
        self.db.add(item)
        self.db.flush()
        return item

    async def test_category_filters_count_and_page_inside_scope(self):
        lab = CoursewareCategory.VIRTUAL_LAB
        first = self.add_courseware("实验一", lab)
        self.add_courseware("实验二", lab)
        self.add_courseware("其他学科", lab, subject=self.math)
        self.add_courseware("未发布实验", lab, published=False)
        self.add_courseware("旧课件")
        filters = {
            "category": lab,
            "subject_id": self.physics.id,
            "textbook_node_id": self.chapter.id,
            "search": "虚拟实验台",
            "current_user": self.student,
            "db": self.db,
        }
        self.assertEqual(await get_animation_count(**filters), {"total": 2})
        page = await get_animations(skip=1, limit=1, **filters)
        self.assertEqual([(item.id, item.category) for item in page], [(first.id, lab)])
        self.assertEqual(await get_animation_count(**{**filters, "current_user": self.teacher}), {"total": 3})

    async def test_search_matches_title_description_and_chinese_category(self):
        self.add_courseware("摩擦力", CoursewareCategory.LESSON)
        self.add_courseware("能量图像", CoursewareCategory.DEMONSTRATION, description="复习摩擦力")
        self.add_courseware("效率 50%")
        query = {"current_user": self.student, "db": self.db}
        self.assertEqual((await get_animation_count(search="摩擦力", **query))["total"], 2)
        self.assertEqual((await get_animation_count(search="授课课件", **query))["total"], 1)
        self.assertEqual((await get_animation_count(search="%", **query))["total"], 1)

    async def test_explicit_category_edit_removes_backfill_ownership(self):
        category = CoursewareCategory.LESSON
        item = self.add_courseware("课堂测量", category, published=False, category_backfill_batch="batch")
        self.db.commit()
        await update_animation(
            item.id, AnimationUpdate(description="新描述"), current_user=self.teacher, db=self.db,
        )
        self.assertEqual(item.category_backfill_batch, "batch")
        response = await update_animation(
            item.id, AnimationUpdate(category=category), current_user=self.teacher, db=self.db,
        )
        self.assertEqual(response.category, category)
        self.assertIsNone(item.category_backfill_batch)
        self.assertFalse(response.is_published)
        with self.assertRaises(ValidationError):
            AnimationUpdate(category="invalid")
