#!/usr/bin/env python3
"""把图动实验室（tudonglab.com）全册高中课件导入 EduSimu 平台。

与既有 scripts/import_tudonglab_courseware.py 是同一条链路：
  process_courseware_upload（资源本地化 + 离线校验 + 落盘）→ 写 animations 行。

本脚本按平台映射清单（全册课件/_edusimu映射.json）处理高中 6 册共 346 个：
  - 库里已存在的旧版本（必修三那 74 个）：用新版文件替换，保持原行 id 与创建者，
    并按站点自身章节归属修正此前挂错的小节节点；
  - 其余 272 个：新建行。
所有行一律 is_published=False / review_status=pending_review，即全部保留在未发布状态。

用法：
  backend/venv/bin/python scripts/import_tudonglab_library.py --dry-run
  backend/venv/bin/python scripts/import_tudonglab_library.py
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "scripts"))
os.chdir(ROOT / "backend")

from app.database import SessionLocal  # noqa: E402
from app.models import Animation, Subject, TextbookNode, User  # noqa: E402
from app.routers.animations import (  # noqa: E402
    evaluate_animation_file_performance,
    process_courseware_upload,
    read_courseware_quiz_metadata,
    remove_courseware_path,
)

PHYSICS_SUBJECT_ID = 4
AUTHOR = "图动实验室"
DESCRIPTION_FIGURE = "图动实验室教材插图三维复刻，可离线运行：拖动旋转视角、实时调参，支持平板触控。仅限校内教学使用。"
DESCRIPTION_BENCH = "图动实验室三维实验台课件，可完全离线运行：器材箱自由拖放布线、实时物理仿真、数据记录作图，并自带 AI 讲解字幕与语音。仅限校内教学使用。"
DEFAULT_LIBRARY = Path("/Users/binyu/.orca/bots/courseware-lab/downloads/deliverables/全册课件")


def load_fps(path):
    out = {}
    p = Path(path) if path else None
    if p and p.exists():
        for line in p.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            out[row["file"]] = row
    return out


def title_of(item):
    caption = item.get("caption") or item.get("title") or ""
    fig_no = item.get("figNo")
    if fig_no:
        return caption + "（" + fig_no + "）"
    return caption


def main():
    parser = argparse.ArgumentParser(description="导入图动实验室全册高中课件")
    parser.add_argument("--library-dir", default=str(DEFAULT_LIBRARY))
    parser.add_argument("--mapping", default=None)
    parser.add_argument("--fps", default="/tmp/tudong/fps346.jsonl")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--only-book", action="append", default=None)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--owner", default="teacher001")
    args = parser.parse_args()

    library = Path(args.library_dir).resolve()
    mapping_file = Path(args.mapping) if args.mapping else library / "_edusimu映射.json"
    items = json.loads(mapping_file.read_text(encoding="utf-8"))
    if args.only_book:
        items = [it for it in items if it["book"] in args.only_book]
    if args.limit:
        items = items[: args.limit]
    fps_map = load_fps(args.fps)

    db = SessionLocal()
    created = 0
    replaced = 0
    skipped = 0
    tmp_paths = []
    try:
        subject = db.query(Subject).filter(Subject.id == PHYSICS_SUBJECT_ID).first()
        if subject is None:
            raise SystemExit("学科 4（物理）不存在")
        owner = db.query(User).filter(User.username == args.owner).first()
        if owner is None:
            raise SystemExit("找不到创建者账号 " + args.owner)
        print("物理学科 id=" + str(subject.id) + " | 创建者 " + owner.username + "（" + owner.role + "）")
        print("待处理 " + str(len(items)) + " 个 | 实测帧率记录 " + str(len(fps_map)) + " 条")

        # 库里已有的图动实验室行：按标题索引，用于「旧版直接替换」
        existing = {}
        for row in db.query(Animation).filter(Animation.author == AUTHOR).all():
            existing.setdefault(row.title, row)
        print("库中已有图动实验室行 " + str(len(existing)) + " 条（将被逐个替换）")

        for it in items:
            src = library / it["stage"] / it["bookName"] / it["file"]
            if not src.exists():
                print("  跳过（源文件缺失）", src)
                skipped += 1
                continue
            node = db.query(TextbookNode).filter(TextbookNode.id == int(it["node_id"])).first()
            if node is None:
                print("  跳过（平台节点不存在）", it["node_id"])
                skipped += 1
                continue
            title = title_of(it)
            content = src.read_bytes()
            try:
                entry_path, size, status, summary, errors, warnings = process_courseware_upload(
                    content, src.name, PHYSICS_SUBJECT_ID
                )
            except Exception as exc:
                print("  跳过（上传处理失败）", src.name, str(exc)[:160])
                skipped += 1
                continue
            tmp_paths.append(entry_path)
            if status != "passed":
                print("  跳过（校验未通过）", src.name, errors)
                remove_courseware_path(entry_path)
                tmp_paths.pop()
                skipped += 1
                continue

            may_lag, heuristic = evaluate_animation_file_performance(entry_path, size, source_type="original")
            measured = fps_map.get(str(src))
            if measured and measured.get("fps"):
                lag_reason = ("实测 " + str(measured["fps"]) + " FPS 锁帧、加载 "
                    + str(measured["loadMs"]) + "ms（Chrome 1280x720），非硬件瓶颈；"
                    + "平台启发式原判：" + str(heuristic or "无"))
            else:
                lag_reason = "未实测；平台启发式原判：" + str(heuristic or "无")
            # 实测帧率 ≥45 视为流畅，不给「可能卡顿」标记；低于 45 的保留标记并写明实测值
            may_lag = bool(measured and measured.get("fps") and measured["fps"] < 45)

            description = DESCRIPTION_BENCH if it["kind"] == "bench" else DESCRIPTION_FIGURE
            has_quiz, quiz_manifest, keywords = read_courseware_quiz_metadata(entry_path, None)

            row = existing.get(title)
            if row is not None:
                old_path = row.file_path
                row.file_path = entry_path
                row.file_size = size
                row.textbook_node_id = node.id
                row.subject_id = PHYSICS_SUBJECT_ID
                row.title = title
                row.description = description
                row.author = AUTHOR
                row.is_published = False
                row.review_status = "pending_review"
                row.validation_status = status
                row.validation_summary = summary
                row.validation_errors = json.dumps([], ensure_ascii=False)
                row.validation_warnings = json.dumps(warnings, ensure_ascii=False)
                row.may_lag = may_lag
                row.lag_reason = lag_reason
                row.has_quiz = has_quiz
                row.quiz_manifest = quiz_manifest
                row.keywords = keywords
                row.source_type = "original"
                row.updated_at = datetime.now()
                replaced += 1
                action = "替换 id=" + str(row.id)
                if not args.dry_run and old_path and old_path != entry_path:
                    remove_courseware_path(old_path)
            else:
                row = Animation(
                    title=title,
                    subject_id=PHYSICS_SUBJECT_ID,
                    textbook_node_id=node.id,
                    description=description,
                    author=AUTHOR,
                    file_path=entry_path,
                    file_size=size,
                    created_by=owner.id,
                    is_published=False,
                    review_status="pending_review",
                    validation_status=status,
                    validation_summary=summary,
                    validation_errors=json.dumps([], ensure_ascii=False),
                    validation_warnings=json.dumps(warnings, ensure_ascii=False),
                    may_lag=may_lag,
                    lag_reason=lag_reason,
                    source_type="original",
                    has_quiz=has_quiz,
                    quiz_manifest=quiz_manifest,
                    keywords=keywords,
                )
                db.add(row)
                created += 1
                action = "新建"

            print("  " + action + " | " + title + " | node " + str(node.id) + " | " + str(size // 1024) + "KB")
            if not args.dry_run:
                db.commit()

        if args.dry_run:
            db.rollback()
            for p in tmp_paths:
                remove_courseware_path(p)
            print("")
            print("DRY RUN 完成：新建 " + str(created) + " / 替换 " + str(replaced) + " / 跳过 " + str(skipped) + "（已回滚，未写库）")
        else:
            print("")
            summary_line = "导入完成：新建 " + str(created) + " / 替换 " + str(replaced) + " / 跳过 " + str(skipped)
            print(summary_line)
            print("全部保留未发布状态（is_published=False, review_status=pending_review）")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())