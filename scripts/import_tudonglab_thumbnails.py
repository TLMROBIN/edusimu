#!/usr/bin/env python3
"""把图动实验室 346 个课件的真实截图缩略图落到线上 uploads/thumbnails，并回填 thumbnail 字段。

缩略图来源：本地无头浏览器逐个打开课件截图（1280x720），再用 Pillow 裁成 640x360 WEBP，
与平台既有 scripts/batch_courseware_thumbnails.py 的规格一致。

文件按「相对课件路径的 sha1 前 12 位」命名，保证服务器端脚本能用同一套规则把缩略图
对回数据库行：

    <library-dir>/缩略图/tudong_<sha1(相对路径)[:12]>.webp

用法（由 scripts/deploy_live_backend.sh 以 root 调用）：

    EDUSIMU_BACKEND_DIR=/var/www/edusimu/backend \
      /var/www/edusimu/backend/venv/bin/python \
      scripts/import_tudonglab_thumbnails.py --library-dir <载荷目录> --apply
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = Path(os.environ.get("EDUSIMU_BACKEND_DIR", ROOT / "backend")).resolve()
sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal, settings  # noqa: E402
from app.models import Animation  # noqa: E402
from courseware_files import atomic_replace_bytes  # noqa: E402
from courseware_patch import sha256_of  # noqa: E402

AUTHOR = "图动实验室"
THUMBNAIL_SUBDIR = "缩略图"
THUMBNAIL_PREFIX = "/uploads/thumbnails/"


def thumbnail_name(relative_path: str) -> str:
    digest = hashlib.sha1(relative_path.encode("utf-8")).hexdigest()[:12]
    return "tudong_" + digest + ".webp"


def title_of(item: dict) -> str:
    caption = item.get("caption") or item.get("title") or ""
    figure_no = item.get("figNo")
    if figure_no:
        return caption + "（" + figure_no + "）"
    return caption


def fix_ownership(path: Path) -> None:
    """线上后端与 nginx 以 www-data 运行，root 落盘的文件要交还 www-data。"""
    try:
        import grp
        import pwd

        user = pwd.getpwnam("www-data")
        group = grp.getgrnam("www-data")
    except (ImportError, KeyError):
        return
    try:
        os.chown(path, user.pw_uid, group.gr_gid)
    except OSError as exc:
        print("  警告：调整属主失败", path, str(exc)[:120])


def main() -> int:
    parser = argparse.ArgumentParser(description="回填图动实验室课件缩略图")
    parser.add_argument("--library-dir", required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    library = Path(args.library_dir).resolve()
    source_dir = library / THUMBNAIL_SUBDIR
    mapping_file = library / "_edusimu映射.json"
    if not mapping_file.is_file():
        print("找不到映射清单：" + str(mapping_file))
        return 2
    if not source_dir.is_dir():
        print("找不到缩略图目录：" + str(source_dir))
        return 2
    items = json.loads(mapping_file.read_text(encoding="utf-8"))

    target_dir = Path(settings.upload_dir) / "thumbnails"
    target_dir.mkdir(parents=True, exist_ok=True)

    db = SessionLocal()
    applied = 0
    already = 0
    missing_source = 0
    missing_row = 0
    records = []
    try:
        rows = db.query(Animation).filter(Animation.author == AUTHOR).all()
        by_title = {}
        for row in rows:
            by_title.setdefault(row.title, row)
        print("图动实验室课件行 " + str(len(rows)) + " 条 | 缩略图源目录 " + str(source_dir))

        for item in items:
            relative = "/".join([item["stage"], item["bookName"], item["file"]])
            name = thumbnail_name(relative)
            source_file = source_dir / name
            title = title_of(item)
            row = by_title.get(title)
            if row is None:
                missing_row += 1
                records.append({"title": title, "status": "库中无对应行"})
                continue
            if not source_file.is_file():
                missing_source += 1
                records.append({"title": title, "status": "缺少缩略图源文件", "expect": name})
                continue
            target_file = target_dir / name
            thumbnail_path = THUMBNAIL_PREFIX + name
            content = source_file.read_bytes()
            target_exists = target_file.is_file()
            same_content = target_exists and sha256_of(target_file) == hashlib.sha256(content).hexdigest()
            if row.thumbnail == thumbnail_path and same_content:
                already += 1
                records.append({"title": title, "status": "已存在", "thumbnail": thumbnail_path})
                continue
            if args.apply:
                if not same_content:
                    def prepare_new(path):
                        path.chmod(source_file.stat().st_mode & 0o777)
                        fix_ownership(path)

                    atomic_replace_bytes(
                        target_file,
                        content,
                        target_file.stat() if target_exists else None,
                        prepare_new=prepare_new,
                    )
                row.thumbnail = thumbnail_path
                row.updated_at = datetime.now()
            applied += 1
            records.append(
                {
                    "title": title,
                    "status": "已回填" if args.apply else "待回填",
                    "thumbnail": thumbnail_path,
                    "bytes": len(content),
                }
            )

        if args.apply:
            db.commit()
        else:
            db.rollback()

        report_path = library / "缩略图报告.json"
        report_path.write_text(
            json.dumps(
                {
                    "generated_at": datetime.now().isoformat(timespec="seconds"),
                    "apply": bool(args.apply),
                    "applied": applied,
                    "already": already,
                    "missing_source": missing_source,
                    "missing_row": missing_row,
                    "target_dir": str(target_dir),
                    "items": records,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

        print(
            ("回填完成" if args.apply else "DRY RUN")
            + "：回填 "
            + str(applied)
            + " / 已存在 "
            + str(already)
            + " / 缺源文件 "
            + str(missing_source)
            + " / 缺数据库行 "
            + str(missing_row)
        )
        print("缩略图目录：" + str(target_dir))
        print("报告：" + str(report_path))
        return 0
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
