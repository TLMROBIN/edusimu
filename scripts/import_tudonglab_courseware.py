#!/usr/bin/env python3
"""把图动实验室（tudonglab.com）必修第三册三维复刻课件导入 EduSimu 平台。

课件来源：用站点自身的 js/export/offline.js 打包器离线生成的单文件 HTML
（index.html + three-scene.js + app.js 内联），不依赖任何外网资源。

流程与平台既有导入链一致：
  process_courseware_upload（资源本地化 + 离线校验 + 落盘）
  → 写 animations 行（textbook_node_id 指向必修第三册的最末级章节节点）

用法：
  backend/venv/bin/python scripts/import_tudonglab_courseware.py \
      --source-dir /path/to/batch-single --dry-run
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "scripts"))
os.chdir(ROOT / "backend")

from app.auth import create_access_token  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.models import Animation, Subject, TextbookNode, User  # noqa: E402
from app.routers.animations import (  # noqa: E402
    build_file_url,
    evaluate_animation_file_performance,
    process_courseware_upload,
    remove_courseware_path,
)

PHYSICS_SUBJECT_ID = 4
BOOK_NODE_ID = 147  # 必修第三册
CN_NUM = {"九": 9, "十": 10, "十一": 11, "十二": 12, "十三": 13}
DESCRIPTION = "图动实验室教材插图三维复刻，可离线运行：拖动旋转视角、实时调参（操作方式与带电量），支持平板触控。仅限校内教学使用。"
DESCRIPTION_BENCH = "图动实验室三维实验台课件，可完全离线运行：器材箱自由拖放布线、实时电路/电磁仿真、数据记录作图，并自带 AI 讲解字幕与语音。仅限校内教学使用。"
AUTHOR = "图动实验室"


def load_manifest(source_dir: Path) -> list[dict]:
    manifest = source_dir / "_清单.json"
    if manifest.exists():
        return json.loads(manifest.read_text(encoding="utf-8"))
    mapping = source_dir / "_mapping.json"
    if mapping.exists():
        return json.loads(mapping.read_text(encoding="utf-8"))
    raise SystemExit("找不到 _清单.json / _mapping.json")


def build_leaf_index(db) -> dict[tuple[int, str], TextbookNode]:
    """(章号, 节号) -> 最末级章节节点。平台要求必须选最末级节点。"""
    index: dict[tuple[int, str], TextbookNode] = {}
    book = db.query(TextbookNode).filter(TextbookNode.id == BOOK_NODE_ID).first()
    if book is None:
        return index
    chapters = db.query(TextbookNode).filter(
        TextbookNode.parent_id == book.id, TextbookNode.subject_id == PHYSICS_SUBJECT_ID
    ).all()
    for chapter_node in chapters:
        leaves = db.query(TextbookNode).filter(
            TextbookNode.parent_id == chapter_node.id, TextbookNode.subject_id == PHYSICS_SUBJECT_ID
        ).all()
        for leaf in leaves:
            parent = chapter_node
            m = re.match(r"第([一二三四五六七八九十]+)章", parent.name)
            if not m:
                continue
            chapter = CN_NUM.get(m.group(1))
            if chapter is None:
                continue
            sec = leaf.name.split(".")[0].strip()
            index[(chapter, sec)] = leaf
    return index


def main() -> int:
    parser = argparse.ArgumentParser(description="导入图动实验室必修第三册课件")
    parser.add_argument("--source-dir", required=True, help="单文件课件目录")
    parser.add_argument("--dry-run", action="store_true", help="只校验不写库")
    parser.add_argument("--owner", default=None, help="指定创建者用户名（默认取第一个 teacher）")
    parser.add_argument("--description", default=None, help="覆盖课件简介（默认按清单类型自动选择）")
    parser.add_argument("--kind", default="auto", choices=["auto", "figure", "bench"], help="课件类型：figure=教材插图复刻 / bench=实验台")
    args = parser.parse_args()

    source_dir = Path(args.source_dir).resolve()
    items = load_manifest(source_dir)

    db = SessionLocal()
    try:
        subject = db.query(Subject).filter(Subject.id == PHYSICS_SUBJECT_ID).first()
        if not subject:
            raise SystemExit("学科 4（物理）不存在")
        leaf_index = build_leaf_index(db)
        print(f"物理学科 id={subject.id}，必修第三册最末级节点 {len(leaf_index)} 个")

        owner = None
        if args.owner:
            owner = db.query(User).filter(User.username == args.owner).first()
        if owner is None:
            owner = db.query(User).filter(User.role == "teacher").first()
        if owner is None:
            owner = db.query(User).filter(User.role == "admin").first()
        if owner is None:
            raise SystemExit("找不到可用创建者账号")
        print(f"创建者：{owner.username}（{owner.role}）")

        is_bench = args.kind == "bench" or any(
            isinstance(i, dict) and i.get("template") for i in items
        )
        description = args.description or (DESCRIPTION_BENCH if is_bench else DESCRIPTION)
        print("课件类型：", "实验台" if is_bench else "教材插图复刻")

        created = 0
        for item in items:
            if isinstance(item, dict):
                filename = item["file"]
                caption = item.get("caption", "")
                fig_no = item.get("figNo", "")
            else:  # [file, size, caption, figNo]
                filename = item[0]
                caption = item[2] if len(item) > 2 else ""
                fig_no = item[3] if len(item) > 3 else ""
            node = None
            if isinstance(item, dict) and item.get("node_id"):
                # 清单已给出平台最末级节点 id，直接用
                node = db.query(TextbookNode).filter(TextbookNode.id == int(item["node_id"])).first()
                if node is None:
                    print(f"  跳过 {filename}：清单里的节点 {item['node_id']} 在库里不存在")
                    continue
            else:
                sec_key = filename.split("_")[0].replace("bx3-", "")
                chapter, sec = sec_key.split(".")
                node = leaf_index.get((int(chapter), str(sec)))
                if node is None:
                    print(f"  跳过 {filename}：找不到章节节点 {chapter}.{sec}")
                    continue

            content = (source_dir / filename).read_bytes()
            entry_path, size, status, summary, errors, warnings = process_courseware_upload(
                content, filename, PHYSICS_SUBJECT_ID
            )
            if status != "passed":
                print(f"  跳过 {filename}：校验未通过 {errors}")
                remove_courseware_path(entry_path)
                continue

            title = f"{caption}（{fig_no}）" if fig_no else caption
            may_lag, lag_reason = evaluate_animation_file_performance(entry_path, size, source_type="original")
            print(f"  校验通过 {filename} -> node {node.id} 「{title}」 {size // 1024}KB")

            if args.dry_run:
                shutil.rmtree(os.path.dirname(entry_path), ignore_errors=True)
                created += 1
                continue

            animation = Animation(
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
                validation_warnings=json.dumps(warnings, ensure_ascii=False),
                may_lag=may_lag,
                lag_reason=lag_reason,
                source_type="original",
            )
            db.add(animation)
            db.flush()
            created += 1

        if args.dry_run:
            db.rollback()
            print(f"\nDRY RUN 完成：{created} 个可导入（已回滚，未写库）")
        else:
            db.commit()
            print(f"\n导入完成：{created} 个课件（is_published=False，待管理员审核发布）")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
