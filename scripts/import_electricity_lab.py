#!/usr/bin/env python3
"""Publish E00–E11 and feature their collection on the EduSimu home page (supports dry-run / inspect / apply)."""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import timedelta
from pathlib import Path
from tempfile import mkdtemp
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = Path(os.environ.get("EDUSIMU_BACKEND_DIR", ROOT / "backend")).resolve()
sys.path.insert(0, str(BACKEND_DIR))
sys.path.insert(0, str(ROOT / "scripts"))

try:
    from app.routers.animations import inspect_courseware_quiz, load_quiz_questions, validate_courseware
except ImportError:
    validate_courseware = None
    inspect_courseware_quiz = None
    load_quiz_questions = None

PUBLIC_DIR = ROOT / "frontend" / "public" / "elec-lab-2027"
TITLE = "电学与电磁学实验合集"
COVER = "/elec-lab-2027/collection-banner.jpg"
DESCRIPTION = "覆盖电表读数、伏安法、测电阻率与电动势、多用电表、电容器、电磁感应、变压器与传感器。每讲包含原理讲解、虚拟实验台与真题练习。"
MARKER = "[EduSimu electricity lab import]"
CATALOG = [
    ("必修第三册", "第十一章 电路及其应用", "3."),
    ("必修第三册", "第十一章 电路及其应用", "2."),
    ("必修第三册", "第十一章 电路及其应用", "3."),
    ("必修第三册", "第十一章 电路及其应用", "3."),
    ("必修第三册", "第十一章 电路及其应用", "4."),
    ("必修第三册", "第十二章 电能 能量守恒定律", "3."),
    ("必修第三册", "第十二章 电能 能量守恒定律", "3."),
    ("必修第三册", "第十一章 电路及其应用", "5."),
    ("必修第三册", "第十章 静电场中的能量", "4."),
    ("选择性必修第二册", "第二章 电磁感应", ("1.", "第一节")),
    ("选择性必修第二册", "第三章 交变电流", ("3.", "变压器")),
    ("选择性必修第二册", "第五章 传感器", ("3.", "第三节")),
]
LIVE_BASE = "http://127.0.0.1:3003/edusimu"


def thumbnail_url(code: str) -> str:
    return f"/elec-lab-2027/thumbnails/{code}.jpg"


def dry_run_check():
    from PIL import Image

    banner_path = PUBLIC_DIR / Path(COVER).name
    if not banner_path.is_file():
        raise RuntimeError(f"缺少合集 Banner：{banner_path}")
    b = Image.open(banner_path)
    if b.size != (1600, 500):
        raise RuntimeError(f"Banner 尺寸应为 1600x500，实际 {b.size}")

    total_quiz = 0
    for index, catalog in enumerate(CATALOG):
        code = f"E{index:02d}"
        matches = list(PUBLIC_DIR.glob(f"{code}-*.html"))
        if len(matches) != 1:
            raise RuntimeError(f"未找到唯一发布文件：{code}")
        source = matches[0]
        body = source.read_bytes()
        if validate_courseware and inspect_courseware_quiz:
            status, _, errors, _ = validate_courseware(body)
            has_quiz, manifest, _ = inspect_courseware_quiz(body)
            if status != "passed" or errors or not has_quiz:
                raise RuntimeError(f"{code} 未通过后端校验：{errors}")
            q_count = len(load_quiz_questions(manifest))
        else:
            import re as _re
            txt = body.decode("utf-8")
            m = _re.search(r'<script type="application/json" id="edusimu-quiz-manifest">(.*?)</script>', txt, _re.S)
            if not m:
                raise RuntimeError(f"{code} 缺少 edusimu-quiz-manifest")
            q_count = len(json.loads(m.group(1))["questions"])
            if len(body) > 600 * 1024:
                raise RuntimeError(f"{code} 超过 600 KB 上限")
        total_quiz += q_count

        thumb_path = PUBLIC_DIR / "thumbnails" / f"{code}.jpg"
        if not thumb_path.is_file():
            raise RuntimeError(f"缺少缩略图：{thumb_path}")
        ti = Image.open(thumb_path)
        if ti.size != (768, 432):
            raise RuntimeError(f"{code} 缩略图尺寸应为 768x432，实际 {ti.size}")

        book, chapter, sec = catalog
        print(f"[{code}] ✓ {source.name}  {len(body)//1024} KB  题项 {q_count}  挂载 {book}/{chapter}/{sec}")

    print(f"DRY-RUN PASS: 12 个课件、Banner(1600x500)、12 张缩略图(768x432) 全部通过离线校验，累计平台题项 {total_quiz} 道")


def run(action: str):
    if action == "dry-run":
        dry_run_check()
        return

    from import_unit_review_courseware import backup_database, find_chapter, own_for_web
    from app.auth import create_access_token
    from app.database import SessionLocal, settings
    from app.models import Animation, AnimationCollection, CollectionItem, Subject, TextbookNode, User
    from app.routers.animations import build_file_url, evaluate_animation_file_performance, process_courseware_upload, remove_courseware_path

    def verify_thumbnail_assets():
        for index in range(len(CATALOG)):
            url = thumbnail_url(f"E{index:02d}")
            source = PUBLIC_DIR / "thumbnails" / Path(url).name
            with urlopen(f"{LIVE_BASE}{url}", timeout=10) as response:
                if response.headers.get_content_type() != "image/jpeg" or response.read() != source.read_bytes():
                    raise RuntimeError(f"生产缩略图与发布文件不一致：{url}")

    def verify_release(collection_id: int, thumbnails_by_id: dict[int, str], creator, question_count: int):
        token = create_access_token({"sub": creator.username, "role": creator.role}, timedelta(minutes=2))
        headers = {"Authorization": f"Bearer {token}"}
        with urlopen(Request(f"{LIVE_BASE}/api/collections/?banner_only=true", headers=headers), timeout=10) as response:
            banners = json.load(response)
        banner = next((item for item in banners if item["id"] == collection_id), None)
        if not banner or banner["cover_image"] != COVER:
            raise RuntimeError("线上首页推荐接口未返回电学与电磁学实验合集封面")
        with urlopen(Request(f"{LIVE_BASE}/api/collections/{collection_id}", headers=headers), timeout=10) as response:
            detail = json.load(response)
        released = [item for item in detail["animations"] if item["id"] in thumbnails_by_id]
        if {item["id"]: item["thumbnail"] for item in released} != thumbnails_by_id:
            raise RuntimeError("线上合集缩略图与课件对应关系不一致")
        if sum(item["quiz_count"] for item in released) != question_count:
            raise RuntimeError("线上合集题项数量不一致")
        with urlopen(f"{LIVE_BASE}{COVER}", timeout=10) as response:
            if response.read() != (PUBLIC_DIR / Path(COVER).name).read_bytes():
                raise RuntimeError("线上 Banner 与发布素材不一致")
        print(f"线上首页、合集封面和专属缩略图已核对：{len(released)} 个课件，{question_count} 个题项")

    with SessionLocal() as db:
        subject = db.query(Subject).filter_by(name="physics").one()
        creator = db.query(User).filter_by(username=settings.admin_username, role="admin").one()
        collection = db.query(AnimationCollection).filter_by(title=TITLE).one_or_none()
        items = []
        for index, catalog in enumerate(CATALOG):
            code = f"E{index:02d}"
            source, = PUBLIC_DIR.glob(f"{code}-*.html")
            title = source.stem.split("-", 1)[1]
            body = source.read_bytes()
            status, _, errors, _ = validate_courseware(body)
            has_quiz, manifest, _ = inspect_courseware_quiz(body)
            if status != "passed" or errors or not has_quiz:
                raise RuntimeError(f"{code} 未通过校验：{errors}")
            book_name, chapter_name, section_spec = catalog
            prefix, kw = section_spec if isinstance(section_spec, tuple) else (section_spec, None)
            try:
                chapter = find_chapter(db, subject.id, {"book": book_name, "chapter": chapter_name})
                q_sec = db.query(TextbookNode).filter_by(parent_id=chapter.id, node_type="section")
                section = q_sec.filter(TextbookNode.name.startswith(prefix)).one_or_none()
                if section is None and kw:
                    section = q_sec.filter(TextbookNode.name.contains(kw)).one_or_none()
                if section is None:
                    avail = [s.name for s in q_sec.all()]
                    raise RuntimeError(f"章节 {chapter_name} 下可用小节={avail}")
            except Exception as exc:
                raise RuntimeError(f"{code} 章节匹配失败 ({book_name} / {chapter_name} / {section_spec}): {exc}") from exc

            marker = f"{MARKER} {code}"
            row = db.query(Animation).filter(Animation.review_notes.contains(marker)).one_or_none()
            if row:
                title = row.title
            else:
                titles = db.query(Animation.id).filter_by(subject_id=subject.id)
                if titles.filter_by(title=title).first():
                    title = f"{title} · 电学实验"
                    if titles.filter_by(title=title).first():
                        raise RuntimeError(f"发现独立的同名课件，需先核对来源：{title}")

            items.append((code, source.name, title, body, manifest, section, row, marker))

        print("预检", [(code, row.id if row else None, section.name, len(load_quiz_questions(manifest)))
                     for code, _, _, _, manifest, section, row, _ in items])
        if action == "inspect":
            return

        verify_thumbnail_assets()
        backup_root = Path("/var/www/edusimu/backups")
        backup_root.mkdir(parents=True, exist_ok=True)
        backup = Path(mkdtemp(prefix="electricity-lab-", dir=backup_root)) / "edusimu-postgresql.dump"
        backup_database(backup)
        print(f"数据库备份 {backup}")

        new_files, old_files = [], []
        try:
            animations = []
            for code, filename, title, body, manifest, section, row, marker in items:
                if row is None:
                    row = Animation(
                        title=title, subject_id=subject.id, created_by=creator.id,
                        author=creator.real_name or creator.username, source_type="original",
                        description=f"{title}。包含原理讲解、交互实验与练习。",
                        keywords=f"电学实验,电磁学实验,虚拟实验,{code}", review_notes=marker,
                    )
                    db.add(row)
                current = Path(row.file_path) if row.file_path else None
                if not current or not current.is_file() or current.read_bytes() != body:
                    path, size, status, summary, errors, warnings = process_courseware_upload(body, filename, subject.id)
                    new_files.append(path)
                    if current:
                        old_files.append(str(current))
                    own_for_web(Path(path).parent)
                    row.file_path = path
                    row.file_size = size
                    row.validation_status = status
                    row.validation_summary = summary
                    row.validation_errors = json.dumps(errors, ensure_ascii=False)
                    row.validation_warnings = json.dumps(warnings, ensure_ascii=False)
                    row.may_lag, row.lag_reason = evaluate_animation_file_performance(path, size, source_type="original")
                row.textbook_node_id = section.id
                row.thumbnail = thumbnail_url(code)
                row.is_published = True
                row.review_status = "approved"
                row.has_quiz = True
                row.quiz_manifest = manifest
                animations.append(row)

            if collection is None:
                collection = AnimationCollection(title=TITLE, description=DESCRIPTION, banner_order=1)
                db.add(collection)
            collection.cover_image = COVER
            collection.is_banner = True
            db.flush()
            released_ids = {row.id for row in animations}
            existing_items = {item.animation_id: item for item in collection.items}
            ordered_ids = [row.id for row in animations] + [
                item.animation_id for item in collection.items if item.animation_id not in released_ids
            ]
            if len(ordered_ids) > 100:
                raise RuntimeError("合集收录课件超过 100 个")
            for sort_order, animation_id in enumerate(ordered_ids):
                if animation_id in existing_items:
                    existing_items[animation_id].sort_order = sort_order
                else:
                    collection.items.append(CollectionItem(animation_id=animation_id, sort_order=sort_order))
            db.commit()
        except Exception:
            db.rollback()
            for path in new_files:
                remove_courseware_path(path)
            raise

        print(json.dumps({
            "collection_id": collection.id,
            "cover": COVER,
            "animations": [{"id": row.id, "title": row.title, "url": build_file_url(row.file_path)}
                           for row in animations],
        }, ensure_ascii=False))
        for path in old_files:
            remove_courseware_path(path)
        verify_release(
            collection.id,
            {row.id: row.thumbnail for row in animations},
            creator,
            sum(len(load_quiz_questions(row.quiz_manifest)) for row in animations),
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("dry-run", "inspect", "apply"))
    run(parser.parse_args().action)
