#!/usr/bin/env python3
"""Server-side CLI for creating and managing edusimu update announcements."""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime
from pathlib import Path
from typing import List, Optional

ROOT = Path(__file__).resolve().parents[1]


def resolve_backend_dir() -> Path:
    configured = os.environ.get("EDUSIMU_BACKEND_DIR")
    if configured:
        return Path(configured).resolve()
    live_dir = Path("/var/www/edusimu/backend")
    if (live_dir / "app" / "database.py").exists():
        return live_dir
    return (ROOT / "backend").resolve()


BACKEND_DIR = resolve_backend_dir()
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from sqlalchemy import func  # noqa: E402

from app.database import Base, SessionLocal, engine  # noqa: E402
from app.models import Announcement  # noqa: E402
from app.routers.announcements import (  # noqa: E402
    announcement_query,
    create_announcement_record,
    get_announcement_or_404,
    serialize_announcement_item,
    serialize_announcement_list,
    update_announcement_record,
)
from app.schemas import AnnouncementCreate, AnnouncementUpdate  # noqa: E402


def parse_animation_ids(raw: Optional[str]) -> List[int]:
    if not raw:
        return []
    ids: List[int] = []
    for part in raw.split(","):
        token = part.strip()
        if not token:
            continue
        ids.append(int(token))
    return ids


def read_content_arg(content: Optional[str], content_file: Optional[str]) -> Optional[str]:
    if content is not None and content_file is not None:
        raise ValueError("--content 与 --content-file 不能同时使用")
    if content_file is None:
        return content
    if content_file == "-":
        return sys.stdin.read()
    return Path(content_file).read_text(encoding="utf-8")


def parse_iso_datetime(raw: Optional[str]) -> Optional[datetime]:
    if not raw:
        return None
    text = raw.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    return datetime.fromisoformat(text)


def ensure_tables() -> None:
    Base.metadata.create_all(bind=engine)


def format_item_summary(item) -> str:
    flags = []
    if item.is_pinned:
        flags.append("置顶")
    flags.append("已发布" if item.is_published else "草稿")
    version_part = f" [{item.version}]" if item.version else ""
    time_value = item.published_at or item.created_at
    time_text = time_value.strftime("%Y-%m-%d %H:%M") if time_value else "-"
    linked = f" · 关联课件 {len(item.related_animations)} 个" if item.related_animations else ""
    return (
        f"#{item.id} [{item.category_label}]{version_part} {item.title} "
        f"({', '.join(flags)} · {time_text} · {item.created_by_name}{linked})"
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="直接在服务器端发布、查看、更新或删除 EduSimu 更新公告。"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    add_cmd = sub.add_parser("add", help="新增一条更新公告")
    add_cmd.add_argument("--title", help="公告标题")
    add_cmd.add_argument("--content", help="公告正文内容")
    add_cmd.add_argument("--content-file", help="从文件读取正文（传 - 表示标准输入）")
    add_cmd.add_argument("--from-json", help="从 JSON 文件读取完整公告字段（传 - 表示标准输入）")
    add_cmd.add_argument(
        "--category",
        choices=["feature", "courseware", "mixed", "maintenance"],
        default="feature",
        help="公告类型：feature(功能更新) / courseware(课件上新) / mixed(综合更新) / maintenance(系统维护)",
    )
    add_cmd.add_argument("--version", help="可选版本号，如 v2.4.0")
    add_cmd.add_argument("--summary", help="可选一句话摘要")
    add_cmd.add_argument("--animation-ids", help="关联的上新课件 ID，逗号分隔，如 12,18,25")
    add_cmd.add_argument("--pinned", action="store_true", help="置顶显示")
    add_cmd.add_argument("--draft", action="store_true", help="仅保存为草稿，暂不公开展示")
    add_cmd.add_argument("--author", default="服务器后端", help="显示发布人名称，默认：服务器后端")
    add_cmd.add_argument("--published-at", help="指定发布时间（ISO 8601）")
    add_cmd.add_argument("--json", action="store_true", help="以 JSON 格式输出结果")

    list_cmd = sub.add_parser("list", help="列出近期更新公告")
    list_cmd.add_argument("--all", action="store_true", help="包含草稿公告")
    list_cmd.add_argument("--limit", type=int, default=20, help="最多显示条数，默认 20")
    list_cmd.add_argument("--json", action="store_true", help="以 JSON 格式输出结果")

    upd_cmd = sub.add_parser("update", help="更新已有公告")
    upd_cmd.add_argument("id", type=int, help="公告 ID")
    upd_cmd.add_argument("--title", help="新标题")
    upd_cmd.add_argument("--content", help="新正文")
    upd_cmd.add_argument("--content-file", help="从文件读取新正文")
    upd_cmd.add_argument("--category", choices=["feature", "courseware", "mixed", "maintenance"])
    upd_cmd.add_argument("--version", help="版本号（传空字符串可清空）")
    upd_cmd.add_argument("--summary", help="摘要（传空字符串可清空）")
    upd_cmd.add_argument("--animation-ids", help="替换关联课件 ID，逗号分隔；传空字符串清空")
    upd_cmd.add_argument("--author", help="发布人名称")
    pin_group = upd_cmd.add_mutually_exclusive_group()
    pin_group.add_argument("--pin", action="store_true", help="置顶")
    pin_group.add_argument("--unpin", action="store_true", help="取消置顶")
    pub_group = upd_cmd.add_mutually_exclusive_group()
    pub_group.add_argument("--publish", action="store_true", help="发布")
    pub_group.add_argument("--unpublish", action="store_true", help="下架为草稿")
    upd_cmd.add_argument("--json", action="store_true", help="以 JSON 格式输出结果")

    del_cmd = sub.add_parser("delete", help="删除一条更新公告")
    del_cmd.add_argument("id", type=int, help="公告 ID")

    return parser


def main(argv: Optional[List[str]] = None, session_factory=None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if session_factory is None:
        ensure_tables()
        db = SessionLocal()
    else:
        db = session_factory()

    try:
        if args.command == "add":
            if args.from_json:
                raw_json = (
                    sys.stdin.read()
                    if args.from_json == "-"
                    else Path(args.from_json).read_text(encoding="utf-8")
                )
                payload_dict = json.loads(raw_json)
                payload_dict.setdefault("created_by_name", args.author)
                payload = AnnouncementCreate(**payload_dict)
            else:
                body = read_content_arg(args.content, args.content_file)
                if not args.title or body is None:
                    parser.error("不使用 --from-json 时必须提供 --title 以及 --content 或 --content-file")
                payload = AnnouncementCreate(
                    title=args.title,
                    category=args.category,
                    version=args.version,
                    summary=args.summary,
                    content=body,
                    is_pinned=args.pinned,
                    is_published=not args.draft,
                    published_at=parse_iso_datetime(args.published_at),
                    created_by_name=args.author,
                    animation_ids=parse_animation_ids(args.animation_ids),
                )

            row = create_announcement_record(db, payload, default_author=args.author)
            item = serialize_announcement_item(db, row, include_unpublished_animations=True)
            if args.json:
                print(item.model_dump_json(indent=2))
            else:
                print(f"发布成功: {format_item_summary(item)}")
            return 0

        if args.command == "list":
            query = announcement_query(db)
            if not args.all:
                query = query.filter(Announcement.is_published.is_(True))
            effective_time = func.coalesce(Announcement.published_at, Announcement.created_at)
            rows = (
                query.order_by(Announcement.is_pinned.desc(), effective_time.desc(), Announcement.id.desc())
                .limit(max(1, args.limit))
                .all()
            )
            items = serialize_announcement_list(db, rows, include_unpublished_animations=True)
            if args.json:
                print(json.dumps([item.model_dump(mode="json") for item in items], ensure_ascii=False, indent=2))
            elif not items:
                print("暂无更新公告。")
            else:
                for item in items:
                    print(format_item_summary(item))
            return 0

        if args.command == "update":
            row = get_announcement_or_404(db, args.id)
            updates = {}
            if args.title is not None:
                updates["title"] = args.title
            body = read_content_arg(args.content, args.content_file)
            if body is not None:
                updates["content"] = body
            if args.category is not None:
                updates["category"] = args.category
            if args.version is not None:
                updates["version"] = args.version
            if args.summary is not None:
                updates["summary"] = args.summary
            if args.author is not None:
                updates["created_by_name"] = args.author
            if args.animation_ids is not None:
                updates["animation_ids"] = parse_animation_ids(args.animation_ids)
            if args.pin:
                updates["is_pinned"] = True
            elif args.unpin:
                updates["is_pinned"] = False
            if args.publish:
                updates["is_published"] = True
            elif args.unpublish:
                updates["is_published"] = False

            payload = AnnouncementUpdate(**updates)
            updated = update_announcement_record(db, row, payload)
            item = serialize_announcement_item(db, updated, include_unpublished_animations=True)
            if args.json:
                print(item.model_dump_json(indent=2))
            else:
                print(f"更新成功: {format_item_summary(item)}")
            return 0

        if args.command == "delete":
            row = get_announcement_or_404(db, args.id)
            db.delete(row)
            db.commit()
            print(f"已删除更新公告 #{args.id}")
            return 0

        return 1
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
