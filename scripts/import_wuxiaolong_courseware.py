#!/usr/bin/env python3
"""Inspect or import Wu Xiaolong's three biology animation packages."""

from __future__ import annotations

import hashlib
import json
import os
import pwd
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = Path(os.environ.get("EDUSIMU_BACKEND_DIR", ROOT / "backend")).resolve()
sys.path.insert(0, str(BACKEND_DIR))
os.chdir(BACKEND_DIR)

from app.database import SessionLocal, settings  # noqa: E402
from app.models import Animation, Subject, TextbookNode, User  # noqa: E402
from app.routers.animations import (  # noqa: E402
    evaluate_animation_file_performance,
    process_courseware_upload,
    read_courseware_quiz_metadata,
    remove_courseware_path,
)

AUTHOR = "伍晓龙"
SUBJECT_ID = 6
NODE_PATH = ("选择性必修1 稳态与调节", "第2章 神经调节", "3. 神经冲动的产生和传导")
PACKAGE_DIR = ROOT / "tmp" / "wuxiaolong-courseware"
MANIFEST_PATH = PACKAGE_DIR / "manifest.json"
REPORT_PATH = PACKAGE_DIR / "import-report.json"
THUMBNAIL_DIR = PACKAGE_DIR / "thumbnails" / "final"
THUMBNAIL_REPORT_PATH = PACKAGE_DIR / "thumbnail-report.json"


def load_manifest() -> list[dict]:
    items = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    if len(items) != 3:
        raise RuntimeError("课件清单必须恰好包含三个课件")
    for item in items:
        archive = PACKAGE_DIR / Path(item["archive"]).name
        if not archive.is_file():
            raise RuntimeError(f"课件包不存在：{archive}")
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        if digest != item["sha256"]:
            raise RuntimeError(f"课件包校验和不一致：{archive}")
        if item.get("author") != AUTHOR or item.get("subject_id") != SUBJECT_ID:
            raise RuntimeError(f"课件元数据不一致：{item.get('title')}")
    return items


def resolve_node(db) -> TextbookNode:
    book_name, chapter_name, section_name = NODE_PATH
    book = db.query(TextbookNode).filter(
        TextbookNode.subject_id == SUBJECT_ID,
        TextbookNode.name == book_name,
        TextbookNode.parent_id.is_(None),
    ).first()
    if not book:
        raise RuntimeError(f"未找到教材：{book_name}")
    chapter = db.query(TextbookNode).filter(
        TextbookNode.subject_id == SUBJECT_ID,
        TextbookNode.parent_id == book.id,
        TextbookNode.name == chapter_name,
    ).first()
    if not chapter:
        raise RuntimeError(f"未找到章节：{chapter_name}")
    section = db.query(TextbookNode).filter(
        TextbookNode.subject_id == SUBJECT_ID,
        TextbookNode.parent_id == chapter.id,
        TextbookNode.name == section_name,
    ).first()
    if not section:
        raise RuntimeError(f"未找到小节：{section_name}")
    return section


def inspect(db, items: list[dict]) -> dict:
    section = resolve_node(db)
    subject = db.query(Subject).filter(Subject.id == SUBJECT_ID).first()
    existing = []
    for item in items:
        rows = db.query(Animation).filter(
            Animation.subject_id == SUBJECT_ID,
            Animation.title == item["title"],
        ).all()
        existing.append({
            "title": item["title"],
            "matches": [{
                "id": row.id,
                "author": row.author,
                "published": row.is_published,
                "file_path": row.file_path,
            } for row in rows],
        })
    return {
        "mode": "inspect",
        "subject": {"id": subject.id, "name": subject.name, "display_name": subject.display_name},
        "node": {"id": section.id, "path": NODE_PATH},
        "packages": [{
            "title": item["title"],
            "author": item["author"],
            "bytes": item["bytes"],
            "sha256": item["sha256"],
        } for item in items],
        "existing": existing,
    }


def own_for_web(path: Path) -> None:
    try:
        account = pwd.getpwnam("www-data")
    except KeyError:
        return
    paths = [path]
    if path.is_dir():
        paths.extend(Path(root) / name for root, dirs, files in os.walk(path) for name in dirs + files)
    for item in paths:
        os.chown(item, account.pw_uid, account.pw_gid)


def apply(db, items: list[dict]) -> dict:
    section = resolve_node(db)
    creator = db.query(User).filter(User.username == "admin").first()
    if not creator:
        creator = db.query(User).filter(User.role == "admin").first()
    if not creator:
        raise RuntimeError("未找到管理员创建者")

    report = {
        "mode": "apply",
        "started_at": datetime.now(timezone.utc).isoformat(),
        "author": AUTHOR,
        "subject_id": SUBJECT_ID,
        "textbook_node_id": section.id,
        "imported": [],
        "updated": [],
        "failed": [],
    }

    for item in items:
        archive = PACKAGE_DIR / Path(item["archive"]).name
        new_path = None
        old_path = None
        try:
            new_path, saved_size, validation_status, summary, errors, warnings = process_courseware_upload(
                archive.read_bytes(), archive.name, SUBJECT_ID
            )
            own_for_web(Path(new_path).parent)
            may_lag, lag_reason = evaluate_animation_file_performance(
                new_path, saved_size, source_type="original"
            )
            has_quiz, quiz_manifest, keywords = read_courseware_quiz_metadata(
                new_path, item["keywords"]
            )
            animation = db.query(Animation).filter(
                Animation.subject_id == SUBJECT_ID,
                Animation.title == item["title"],
            ).first()
            is_update = animation is not None
            if is_update:
                old_path = animation.file_path
            else:
                animation = Animation(
                    title=item["title"],
                    subject_id=SUBJECT_ID,
                    created_by=creator.id,
                )
                db.add(animation)

            animation.textbook_node_id = section.id
            animation.description = item["description"]
            animation.author = AUTHOR
            animation.file_path = new_path
            animation.grade_level = item["grade_level"]
            animation.keywords = keywords
            animation.source_type = "original"
            animation.is_published = True
            animation.review_status = "approved"
            animation.validation_status = validation_status
            animation.validation_summary = summary
            animation.validation_errors = json.dumps(errors, ensure_ascii=False)
            animation.validation_warnings = json.dumps(warnings, ensure_ascii=False)
            animation.file_size = saved_size
            animation.may_lag = may_lag
            animation.lag_reason = lag_reason
            animation.has_quiz = has_quiz
            animation.quiz_manifest = quiz_manifest
            db.commit()
            db.refresh(animation)
            if old_path and old_path != new_path:
                remove_courseware_path(old_path)
            result = {
                "id": animation.id,
                "title": animation.title,
                "author": animation.author,
                "published": animation.is_published,
                "review_status": animation.review_status,
                "validation_status": animation.validation_status,
                "validation_summary": animation.validation_summary,
                "warnings": warnings,
                "file_path": animation.file_path,
                "file_size": animation.file_size,
                "textbook_node_id": animation.textbook_node_id,
            }
            report["updated" if is_update else "imported"].append(result)
            print(f"{'更新' if is_update else '导入'}成功：{animation.title}（ID {animation.id}）")
        except Exception as exc:
            db.rollback()
            if new_path:
                remove_courseware_path(new_path)
            report["failed"].append({"title": item["title"], "error": str(exc)})
            print(f"导入失败：{item['title']}：{exc}", file=sys.stderr)

    report["finished_at"] = datetime.now(timezone.utc).isoformat()
    return report


def update_thumbnails(db, items: list[dict]) -> dict:
    report = {
        "mode": "thumbnails",
        "updated": [],
        "failed": [],
    }
    for item in items:
        try:
            source = THUMBNAIL_DIR / f"{item['title']}.jpg"
            data = source.read_bytes()
            if not data.startswith(b"\xff\xd8") or not data.endswith(b"\xff\xd9"):
                raise RuntimeError(f"无效 JPG 文件：{source}")
            matches = db.query(Animation).filter(
                Animation.subject_id == SUBJECT_ID,
                Animation.title == item["title"],
                Animation.author == AUTHOR,
            ).all()
            if len(matches) != 1:
                raise RuntimeError(f"课件记录无法唯一匹配：{len(matches)} 条")
            animation = matches[0]
            digest = hashlib.sha256(data).hexdigest()[:12]
            filename = f"wuxiaolong-{animation.id}-{digest}.jpg"
            target = Path(settings.upload_dir) / "thumbnails" / filename
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.exists():
                temporary = target.with_suffix(".tmp")
                temporary.write_bytes(data)
                os.chmod(temporary, 0o644)
                os.replace(temporary, target)
            own_for_web(target)
            animation.thumbnail = f"/uploads/thumbnails/{filename}"
            db.commit()
            result = {
                "id": animation.id,
                "title": animation.title,
                "author": animation.author,
                "thumbnail": animation.thumbnail,
                "bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            }
            report["updated"].append(result)
            print(f"缩略图更新成功：{animation.title}（ID {animation.id}）")
        except Exception as exc:
            db.rollback()
            report["failed"].append({"title": item["title"], "error": str(exc)})
            print(f"缩略图更新失败：{item['title']}：{exc}", file=sys.stderr)
    return report


def main() -> int:
    action = sys.argv[1] if len(sys.argv) > 1 else "inspect"
    if action not in {"inspect", "apply", "thumbnails"}:
        raise SystemExit("用法：import_wuxiaolong_courseware.py [inspect|apply|thumbnails]")
    items = load_manifest()
    db = SessionLocal()
    try:
        if action == "inspect":
            report = inspect(db, items)
        elif action == "apply":
            report = apply(db, items)
        else:
            report = update_thumbnails(db, items)
    finally:
        db.close()
    report_path = THUMBNAIL_REPORT_PATH if action == "thumbnails" else REPORT_PATH
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 1 if report.get("failed") else 0


if __name__ == "__main__":
    raise SystemExit(main())
