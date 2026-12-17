from enum import Enum


class CoursewareCategory(str, Enum):
    DEMONSTRATION = "demonstration"
    LESSON = "lesson"
    VIRTUAL_LAB = "virtual_lab"


CATEGORY_LABELS = {
    CoursewareCategory.DEMONSTRATION: "演示动画",
    CoursewareCategory.LESSON: "授课课件",
    CoursewareCategory.VIRTUAL_LAB: "虚拟实验台",
}
