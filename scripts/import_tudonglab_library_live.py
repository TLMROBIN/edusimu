#!/usr/bin/env python3
"""在校园服务器上把图动实验室（tudonglab.com）全册高中课件导入 EduSimu 并发布。

与 scripts/import_tudonglab_library.py（本地 SQLite 演练版）同一条链路：
  process_courseware_upload（资源本地化 + 离线校验 + 落盘）→ 写 animations 行。

本脚本为显式内容操作，按后端配置连接数据库：
  - 教材节点按「册名 + 章节序号 + 小节序号」解析，不依赖本地库里的 node_id；
  - 章节序号取自平台节点名里的「第N章」，册名精确匹配；
  - 已在库的同名旧版本（作者=图动实验室）原地替换文件与分类，保持行 id 不变；
  - 其余新建；
  - source_type 按 kind 分为 tudong_bench（实验台）与 tudong_figure（教材插图），
    前端据此可只筛实验台。

节点解析的两条规则：
  1) 章节按平台节点名里的中文序号定位（如「第九章」→ 9）；
  2) 小节默认取该章第 N 个节点（N = 图动小节序号），但「选择性必修第二册」用
     教科书式节名，与图动的小节序号不是一一对应，故用 SECTION_INDEX_OVERRIDES
     显式钉住，并逐条核对平台节点名，不匹配直接报错退出，绝不静默挂错节点。

用法：
  EDUSIMU_BACKEND_DIR=/var/www/edusimu/backend \
    /var/www/edusimu/backend/venv/bin/python \
    scripts/import_tudonglab_library_live.py --library-dir <课件目录> --apply
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = Path(os.environ.get("EDUSIMU_BACKEND_DIR", ROOT / "backend")).resolve()
sys.path.insert(0, str(BACKEND_DIR))
sys.path.insert(0, str(ROOT / "scripts"))

from app.database import SessionLocal  # noqa: E402
from app.models import Animation, Subject, TextbookNode, User  # noqa: E402
from app.routers.animations import (  # noqa: E402
    evaluate_animation_file_performance,
    process_courseware_upload,
    read_courseware_quiz_metadata,
    remove_courseware_path,
)

PHYSICS_SUBJECT_NAME = "physics"
AUTHOR = "图动实验室"
SOURCE_TYPE_BENCH = "tudong_bench"
SOURCE_TYPE_FIGURE = "tudong_figure"
GRADE_LEVEL = "高中"
DESCRIPTION_BENCH = (
    "图动实验室三维实验台课件，可完全离线运行：器材箱自由拖放布线、实时物理仿真、"
    "数据记录作图，并自带 AI 讲解字幕与语音。仅限校内教学使用。"
)
DESCRIPTION_FIGURE = (
    "图动实验室教材插图三维复刻，可离线运行：拖动旋转视角、实时调参，支持平板触控。仅限校内教学使用。"
)
CN_CHAPTER = {
    "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6,
    "七": 7, "八": 8, "九": 9, "十": 10, "十一": 11, "十二": 12, "十三": 13,
}

# (册名, 图动小节号) -> (章内位置, 可接受的平台节点名)
SECTION_INDEX_OVERRIDES = {
    ('选择性必修第二册', '2.3'): 5,
}

# 每个 (册名, 小节号) 的可接受平台节点名：主名取自线上教材目录实测，
# 别名取自仓库 physics_catalog.py（线上「选择性必修第二册」第一章被人工改成教科书式节名）。
SECTION_NAME_EXPECTATIONS = {
    ('必修第一册', '1.1'): ('1. 质点 参考系',),
    ('必修第一册', '1.2'): ('2. 时间 位移',),
    ('必修第一册', '1.3'): ('3. 位置变化快慢的描述——速度',),
    ('必修第一册', '1.4'): ('4. 速度变化快慢的描述——加速度',),
    ('必修第一册', '2.1'): ('1. 实验：探究小车速度随时间变化的规律',),
    ('必修第一册', '2.2'): ('2. 匀变速直线运动的速度与时间的关系',),
    ('必修第一册', '2.4'): ('4. 自由落体运动',),
    ('必修第一册', '3.1'): ('1. 重力与弹力',),
    ('必修第一册', '3.2'): ('2. 摩擦力',),
    ('必修第一册', '3.3'): ('3. 牛顿第三定律',),
    ('必修第一册', '3.4'): ('4. 力的合成和分解',),
    ('必修第一册', '4.1'): ('1. 牛顿第一定律',),
    ('必修第一册', '4.2'): ('2. 实验：探究加速度与力、质量的关系',),
    ('必修第一册', '4.3'): ('3. 牛顿第二定律',),
    ('必修第一册', '4.4'): ('4. 力学单位制',),
    ('必修第一册', '4.5'): ('5. 牛顿运动定律的应用',),
    ('必修第一册', '4.6'): ('6. 超重和失重',),
    ('必修第三册', '10.2'): ('2. 电势差',),
    ('必修第三册', '10.4'): ('4. 电容器的电容',),
    ('必修第三册', '10.5'): ('5. 带电粒子在电场中的运动',),
    ('必修第三册', '11.1'): ('1. 电源和电流',),
    ('必修第三册', '11.2'): ('2. 导体的电阻',),
    ('必修第三册', '11.3'): ('3. 实验：导体电阻率的测量',),
    ('必修第三册', '11.4'): ('4. 串联电路和并联电路',),
    ('必修第三册', '11.5'): ('5. 实验：练习使用多用电表',),
    ('必修第三册', '12.2'): ('2. 闭合电路的欧姆定律',),
    ('必修第三册', '12.3'): ('3. 实验：电池电动势和内阻的测量',),
    ('必修第三册', '13.1'): ('1. 磁场 磁感线',),
    ('必修第三册', '13.2'): ('2. 磁感应强度 磁通量',),
    ('必修第三册', '13.3'): ('3. 电磁感应现象及应用',),
    ('必修第三册', '13.4'): ('4. 电磁波的发现及应用',),
    ('必修第三册', '9.1'): ('1. 电荷',),
    ('必修第三册', '9.2'): ('2. 库仑定律',),
    ('必修第三册', '9.3'): ('3. 电场 电场强度',),
    ('必修第三册', '9.4'): ('4. 静电的防止与利用',),
    ('必修第二册', '5.1'): ('1. 曲线运动',),
    ('必修第二册', '5.2'): ('2. 运动的合成与分解',),
    ('必修第二册', '5.3'): ('3. 实验：探究平抛运动的特点',),
    ('必修第二册', '6.2'): ('2. 向心力',),
    ('必修第二册', '6.3'): ('3. 向心加速度',),
    ('必修第二册', '6.4'): ('4. 生活中的圆周运动',),
    ('必修第二册', '7.2'): ('2. 万有引力定律',),
    ('必修第二册', '8.1'): ('1. 功与功率',),
    ('必修第二册', '8.3'): ('3. 动能和动能定理',),
    ('必修第二册', '8.4'): ('4. 机械能守恒定律',),
    ('必修第二册', '8.5'): ('5. 实验：验证机械能守恒定律',),
    ('选择性必修第一册', '1.1'): ('1. 动量',),
    ('选择性必修第一册', '1.2'): ('2. 动量定理',),
    ('选择性必修第一册', '1.3'): ('3. 动量守恒定律',),
    ('选择性必修第一册', '1.4'): ('4. 实验：验证动量守恒定律',),
    ('选择性必修第一册', '1.5'): ('5. 弹性碰撞和非弹性碰撞',),
    ('选择性必修第一册', '2.1'): ('1. 简谐运动',),
    ('选择性必修第一册', '2.2'): ('2. 简谐运动的描述',),
    ('选择性必修第一册', '2.4'): ('4. 单摆',),
    ('选择性必修第一册', '2.5'): ('5. 实验：用单摆测量重力加速度',),
    ('选择性必修第一册', '2.6'): ('6. 受迫振动 共振',),
    ('选择性必修第一册', '3.1'): ('1. 波的形成',),
    ('选择性必修第一册', '3.3'): ('3. 波的反射、折射和衍射',),
    ('选择性必修第一册', '3.4'): ('4. 波的干涉',),
    ('选择性必修第一册', '3.5'): ('5. 多普勒效应',),
    ('选择性必修第一册', '4.1'): ('1. 光的折射',),
    ('选择性必修第一册', '4.2'): ('2. 全反射',),
    ('选择性必修第一册', '4.3'): ('3. 光的干涉',),
    ('选择性必修第一册', '4.4'): ('4. 实验：用双缝干涉测量光的波长',),
    ('选择性必修第一册', '4.5'): ('5. 光的衍射',),
    ('选择性必修第一册', '4.6'): ('6. 光的偏振 激光',),
    ('选择性必修第三册', '1.1'): ('1. 分子动理论的基本内容',),
    ('选择性必修第三册', '1.2'): ('2. 实验：用油膜法估测油酸分子的大小',),
    ('选择性必修第三册', '1.3'): ('3. 分子运动速率分布规律',),
    ('选择性必修第三册', '2.1'): ('1. 温度和温标',),
    ('选择性必修第三册', '2.2'): ('2. 气体的等温变化',),
    ('选择性必修第三册', '2.3'): ('3. 气体的等压变化和等容变化',),
    ('选择性必修第三册', '2.4'): ('4. 固体',),
    ('选择性必修第三册', '2.5'): ('5. 液体',),
    ('选择性必修第三册', '3.1'): ('1. 功、热和内能的改变',),
    ('选择性必修第三册', '3.2'): ('2. 热力学第一定律',),
    ('选择性必修第三册', '3.3'): ('3. 能量守恒定律',),
    ('选择性必修第三册', '3.4'): ('4. 热力学第二定律',),
    ('选择性必修第三册', '4.2'): ('2. 光电效应',),
    ('选择性必修第三册', '4.3'): ('3. 原子的核式结构模型',),
    ('选择性必修第三册', '4.4'): ('4. 氢原子光谱和玻尔的原子模型',),
    ('选择性必修第三册', '4.5'): ('5. 粒子的波动性和量子力学的建立',),
    ('选择性必修第三册', '5.1'): ('1. 原子核的组成',),
    ('选择性必修第三册', '5.2'): ('2. 放射性元素的衰变',),
    ('选择性必修第三册', '5.4'): ('4. 核裂变与核聚变',),
    ('选择性必修第二册', '1.1'): ('第一节 磁场对通电导线的作用', '第一节 安培力'),
    ('选择性必修第二册', '1.2'): ('第二节 磁场对带电粒子的作用', '第二节 安培力的应用'),
    ('选择性必修第二册', '1.3'): ('第三节 带电粒子在磁场中的作用', '第三节 洛伦兹力'),
    ('选择性必修第二册', '2.1'): ('第一节 感应电流的方向',),
    ('选择性必修第二册', '2.2'): ('第二节 法拉第电磁感应定律',),
    ('选择性必修第二册', '2.3'): ('第五节 涡流现象及其应用', '第三节 电磁感应定律的应用'),
    ('选择性必修第二册', '2.4'): ('第四节 互感和自感',),
    ('选择性必修第二册', '3.1'): ('第一节 认识交变电流',),
    ('选择性必修第二册', '3.2'): ('第二节 描述交变电流的物理量',),
    ('选择性必修第二册', '3.3'): ('第三节 变压器',),
    ('选择性必修第二册', '4.1'): ('第一节 电磁振荡',),
    ('选择性必修第二册', '4.2'): ('第二节 麦克斯韦电磁场理论',),
    ('选择性必修第二册', '4.4'): ('第四节 电磁波谱',),
    ('选择性必修第二册', '5.1'): ('第一节 传感器及其工作原理',),
    ('选择性必修第二册', '5.2'): ('第二节 传感器的应用',),
    ('选择性必修第二册', '5.3'): ('第三节 用传感器制作自动控制装置',),
}


def chapter_ordinal(name: str) -> int | None:
    match = re.match(r"第([一二三四五六七八九十]+)章", name or "")
    if not match:
        return None
    text = match.group(1)
    if "十" in text:
        head, _, tail = text.partition("十")
        head_value = CN_CHAPTER.get(head, 1) if head else 1
        tail_value = CN_CHAPTER.get(tail, 0) if tail else 0
        return head_value * 10 + tail_value
    return CN_CHAPTER.get(text)


def strip_section_prefix(name: str) -> str:
    text = re.sub(r"^第[一二三四五六七八九十]+节\s*", "", name or "")
    text = re.sub(r"^\d+[.、]\s*", "", text)
    return text.replace(" ", "").replace("\u3000", "")


def build_node_index(db, subject_id: int):
    """按 (册名, 章序号) -> 小节列表 建索引，线上库 node_id 与本地不同，必须按序号解析。"""
    nodes = db.query(TextbookNode).filter(TextbookNode.subject_id == subject_id).all()
    children = {}
    for node in nodes:
        if node.parent_id:
            children.setdefault(node.parent_id, []).append(node)
    for bucket in children.values():
        bucket.sort(key=lambda item: (item.sort_order, item.id))
    index = {}
    for node in nodes:
        if node.node_type != "book":
            continue
        books = index.setdefault(node.name, {})
        for chapter in children.get(node.id, []):
            if chapter.node_type != "chapter":
                continue
            ordinal = chapter_ordinal(chapter.name)
            if ordinal is None:
                continue
            sections = [
                item for item in children.get(chapter.id, []) if item.node_type == "section"
            ]
            books.setdefault(ordinal, sections)
    return index


def resolve_section(index, book_name: str, sec_code: str):
    """sec_code 形如 9.3：前段是章序号，后段是该章内的小节序号。

    返回 (节点, 可接受节点名元组)。节点名必须落在可接受集合内，
    否则调用方跳过并报错——绝不静默把课件挂到错误的小节。
    """
    parts = str(sec_code).split(".")
    if len(parts) != 2:
        return None, ()
    chapter_part, section_part = parts
    if not chapter_part.isdigit() or not section_part.isdigit():
        return None, ()
    ordinal = int(chapter_part)
    section_ordinal = int(section_part)
    sections = index.get(book_name, {}).get(ordinal)
    expected = SECTION_NAME_EXPECTATIONS.get((book_name, str(sec_code)), ())
    if not sections:
        return None, expected
    override = SECTION_INDEX_OVERRIDES.get((book_name, str(sec_code)))
    position = (override - 1) if override else (section_ordinal - 1)
    if position < 0 or position >= len(sections):
        return None, expected
    return sections[position], expected


def title_of(item: dict) -> str:
    caption = item.get("caption") or item.get("title") or ""
    figure_no = item.get("figNo")
    if figure_no:
        return caption + "（" + figure_no + "）"
    return caption


def relative_key(library: Path, path) -> str:
    """把帧率清单里的路径压成「相对课件根目录」的键。

    本地与服务器的课件根目录不同（绝对路径必然对不上），
    统一按「高中/」之后的相对路径对齐。
    """
    text = str(path)
    try:
        return str(Path(text).relative_to(library))
    except ValueError:
        pass
    marker = "高中/"
    index = text.rfind(marker)
    if index >= 0:
        return text[index:]
    return text


def load_fps(path: str | None, library: Path) -> dict:
    result = {}
    if not path:
        return result
    source = Path(path)
    if not source.exists():
        return result
    for line in source.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        result[relative_key(library, row["file"])] = row
    return result


def fix_ownership(path: str) -> None:
    """root 落盘的文件要交还 www-data，线上后端服务以 www-data 运行。"""
    try:
        import grp
        import pwd

        user = pwd.getpwnam("www-data")
        group = grp.getgrnam("www-data")
    except (ImportError, KeyError):
        return
    target = Path(path)
    if not target.exists():
        return
    try:
        os.chown(target, user.pw_uid, group.gr_gid)
        if target.is_dir():
            for child in target.rglob("*"):
                os.chown(child, user.pw_uid, group.gr_gid)
    except OSError as exc:
        print("  警告：调整属主失败", path, str(exc)[:120])


def main() -> int:
    parser = argparse.ArgumentParser(description="导入并发布图动实验室全册高中课件")
    parser.add_argument("--library-dir", required=True)
    parser.add_argument("--mapping", default=None)
    parser.add_argument("--fps", default=None)
    parser.add_argument("--owner", default=None)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    library = Path(args.library_dir).resolve()
    mapping_file = Path(args.mapping) if args.mapping else library / "_edusimu映射.json"
    if not mapping_file.is_file():
        print("找不到映射清单：" + str(mapping_file))
        return 2
    items = json.loads(mapping_file.read_text(encoding="utf-8"))
    fps_map = load_fps(args.fps, library)

    db = SessionLocal()
    created = 0
    replaced = 0
    skipped = 0
    already = 0
    uncommitted_paths = set()
    report = []
    try:
        subject = db.query(Subject).filter(Subject.name == PHYSICS_SUBJECT_NAME).first()
        if subject is None:
            print("找不到物理学科")
            return 2
        if args.owner:
            owner = db.query(User).filter(User.username == args.owner).first()
        else:
            owner = (
                db.query(User)
                .filter(User.role == "admin")
                .order_by(User.id)
                .first()
            )
        if owner is None:
            print("找不到创建者账号")
            return 2
        print("学科 " + str(subject.id) + " | 创建者 " + owner.username + "（" + owner.role + "）")
        print("待处理 " + str(len(items)) + " 个")

        index = build_node_index(db, subject.id)
        print("教材目录：册 " + str(len(index)) + " 本")

        existing_rows = (
            db.query(Animation)
            .filter(Animation.author == AUTHOR)
            .all()
        )
        existing = {}
        for row in existing_rows:
            existing.setdefault(row.title, row)
        print("库中已有图动实验室行 " + str(len(existing)) + " 条")

        for item in items:
            source = library / item["stage"] / item["bookName"] / item["file"]
            node, expected_names = resolve_section(index, item["bookName"], item["sec"])
            if node is None:
                print("  跳过（平台节点无法解析）", item["bookName"], item["sec"])
                skipped += 1
                continue
            if expected_names and node.name not in expected_names:
                print(
                    "  跳过（节点名校验不通过）",
                    item["bookName"],
                    item["sec"],
                    "期望",
                    " / ".join(expected_names),
                    "实际",
                    node.name,
                )
                skipped += 1
                continue
            title = title_of(item)
            source_type = SOURCE_TYPE_BENCH if item["kind"] == "bench" else SOURCE_TYPE_FIGURE
            row = existing.get(title)
            if (
                row is not None
                and row.subject_id == subject.id
                and row.textbook_node_id == node.id
                and row.source_type == source_type
                and row.is_published
                and row.review_status == "approved"
                and row.validation_status == "passed"
                and row.file_path
                and Path(row.file_path).is_file()
            ):
                already += 1
                continue
            if not source.is_file():
                print("  跳过（源文件缺失）", source.name)
                skipped += 1
                continue
            content = source.read_bytes()
            try:
                entry_path, size, status, summary, errors, warnings = process_courseware_upload(
                    content, source.name, subject.id
                )
            except Exception as exc:
                print("  跳过（上传处理失败）", source.name, str(exc)[:160])
                skipped += 1
                continue
            uncommitted_paths.add(entry_path)
            fix_ownership(entry_path)
            if status != "passed":
                print("  跳过（校验未通过）", source.name, errors)
                remove_courseware_path(entry_path)
                uncommitted_paths.discard(entry_path)
                skipped += 1
                continue

            description = DESCRIPTION_BENCH if item["kind"] == "bench" else DESCRIPTION_FIGURE
            may_lag, heuristic = evaluate_animation_file_performance(
                entry_path, size, source_type=source_type
            )
            measured = fps_map.get(relative_key(library, source))
            if measured and measured.get("fps"):
                lag_reason = (
                    "实测 " + str(measured["fps"]) + " FPS 锁帧、加载 "
                    + str(measured.get("loadMs", 0)) + "ms（Chrome 1280x720），非硬件瓶颈；"
                    + "平台启发式原判：" + str(heuristic or "无")
                )
                may_lag = bool(measured["fps"] < 45)
            else:
                lag_reason = "未实测；平台启发式原判：" + str(heuristic or "无")
            has_quiz, quiz_manifest, keywords = read_courseware_quiz_metadata(entry_path, None)

            previous = row.file_path if row is not None else None
            if row is not None:
                row.file_path = entry_path
                row.file_size = size
                row.textbook_node_id = node.id
                row.subject_id = subject.id
                row.title = title
                row.description = description
                row.author = AUTHOR
                row.grade_level = GRADE_LEVEL
                row.is_published = True
                row.review_status = "approved"
                row.validation_status = status
                row.validation_summary = summary
                row.validation_errors = json.dumps([], ensure_ascii=False)
                row.validation_warnings = json.dumps(warnings, ensure_ascii=False)
                row.may_lag = may_lag
                row.lag_reason = lag_reason
                row.has_quiz = has_quiz
                row.quiz_manifest = quiz_manifest
                row.keywords = keywords
                row.source_type = source_type
                row.updated_at = datetime.now()
                replaced += 1
                action = "替换 id=" + str(row.id)
            else:
                row = Animation(
                    title=title,
                    subject_id=subject.id,
                    textbook_node_id=node.id,
                    description=description,
                    author=AUTHOR,
                    grade_level=GRADE_LEVEL,
                    file_path=entry_path,
                    file_size=size,
                    created_by=owner.id,
                    is_published=True,
                    review_status="approved",
                    validation_status=status,
                    validation_summary=summary,
                    validation_errors=json.dumps([], ensure_ascii=False),
                    validation_warnings=json.dumps(warnings, ensure_ascii=False),
                    may_lag=may_lag,
                    lag_reason=lag_reason,
                    source_type=source_type,
                    has_quiz=has_quiz,
                    quiz_manifest=quiz_manifest,
                    keywords=keywords,
                )
                db.add(row)
                created += 1
                action = "新建"

            report.append(
                {
                    "title": title,
                    "kind": item["kind"],
                    "source_type": source_type,
                    "node_id": node.id,
                    "node_name": node.name,
                    "book": item["bookName"],
                    "sec": item["sec"],
                    "action": action,
                    "previous_file_path": previous,
                    "file_path": entry_path,
                    "size": size,
                    "may_lag": bool(may_lag),
                    "fps": (measured or {}).get("fps"),
                }
            )
            print(
                "  " + action + " | " + title + " | node " + str(node.id)
                + " " + node.name + " | " + source_type + " | " + str(size // 1024) + "KB"
            )
            if args.apply:
                db.flush()
                # A commit error can occur after persistence. Keep the file once commit is attempted.
                uncommitted_paths.remove(entry_path)
                db.commit()
            existing[title] = row

        report_path = library / "导入报告.json"
        report_path.write_text(
            json.dumps(
                {
                    "generated_at": datetime.now().isoformat(timespec="seconds"),
                    "apply": bool(args.apply),
                    "created": created,
                    "replaced": replaced,
                    "skipped": skipped,
                    "already": already,
                    "items": report,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

        if not args.apply:
            db.rollback()
            for path in uncommitted_paths:
                remove_courseware_path(path)
            print("")
            print("DRY RUN：新建 " + str(created) + " / 替换 " + str(replaced)
                  + " / 跳过 " + str(skipped) + "（已回滚，未写库）")
            print("节点核对报告：" + str(report_path))
            return 0

        print("")
        print("导入完成：新建 " + str(created) + " / 替换 " + str(replaced)
              + " / 跳过 " + str(skipped))
        print("已核实且无需导入：" + str(already))
        print("节点核对报告：" + str(report_path))
        return 3 if skipped else 0
    except Exception:
        try:
            db.rollback()
        finally:
            for path in uncommitted_paths:
                remove_courseware_path(path)
        raise
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
