#!/usr/bin/env python3
"""Plan, apply, or undo a reviewed catalog classification."""

import argparse
import csv
import hashlib
import io
import json
import os
import re
import sys
from pathlib import Path

from sqlalchemy import Boolean, create_engine, inspect, text
from sqlalchemy.exc import SQLAlchemyError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.app.courseware_categories import CoursewareCategory


SNAPSHOT_FIELDS = (
    "id", "title", "description", "keywords", "source_type", "subject_id",
    "textbook_node_id", "is_published", "file_path", "file_size",
)
MANIFEST_FIELDS = ("id", "published", "category", "fingerprint")


def fingerprint(row):
    evidence = [row[field] for field in SNAPSHOT_FIELDS]
    return hashlib.sha256(json.dumps(evidence, ensure_ascii=False).encode()).hexdigest()


def read_manifest(path):
    data = path.read_bytes()
    reader = csv.DictReader(io.StringIO(data.decode("utf-8")))
    if reader.fieldnames != list(MANIFEST_FIELDS):
        raise ValueError("课件分类清单的列名不匹配")
    entries = {}
    for row in reader:
        item_id = int(row["id"])
        if item_id <= 0 or item_id in entries:
            raise ValueError(f"清单含无效或重复 ID {item_id}")
        if row["published"] not in ("0", "1") or not re.fullmatch(r"[a-f0-9]{64}", row["fingerprint"]):
            raise ValueError(f"清单条目 {item_id} 的发布状态或指纹无效")
        entries[item_id] = (
            CoursewareCategory(row["category"]).value,
            row["published"] == "1",
            row["fingerprint"],
        )
    if not entries:
        raise ValueError("课件分类清单为空")
    return entries, hashlib.sha256(data).hexdigest()


def classify(connection, entries, batch, mode):
    postgres = connection.dialect.name == "postgresql"
    if mode == "plan" and postgres:
        connection.execute(text("SET TRANSACTION READ ONLY"))
    if mode != "plan" and connection.dialect.name == "sqlite":
        connection.execute(text("BEGIN IMMEDIATE"))

    fields = {column["name"] for column in inspect(connection).get_columns("animations")}
    if not {"category", "category_backfill_batch"}.issubset(fields):
        raise ValueError("数据库尚未添加课件分类字段，请先完成数据库结构升级")

    columns = ", ".join((*SNAPSHOT_FIELDS, "category", "category_backfill_batch"))
    lock = " FOR UPDATE" if postgres and mode != "plan" else ""
    query = text(f"SELECT {columns} FROM animations ORDER BY id{lock}").columns(is_published=Boolean)
    rows = {row["id"]: row for row in connection.execute(query).mappings()}
    report = {
        "mode": mode,
        "batch": batch,
        "unchanged": [],
        "manual_or_other_batch": [],
        "missing": [],
        "drifted": [],
        "unmapped_unclassified": sorted(i for i, row in rows.items() if i not in entries and row["category"] is None),
        "eligible": [],
        "updated": [],
    }
    for item_id, (category, published, expected) in entries.items():
        row = rows.get(item_id)
        if not row:
            report["missing"].append(item_id)
            continue
        if row["category"] is not None and row["category_backfill_batch"] != batch:
            report["manual_or_other_batch"].append(item_id)
            continue
        if row["is_published"] != published or fingerprint(row) != expected:
            report["drifted"].append(item_id)
            continue
        already_applied = row["category_backfill_batch"] == batch and row["category"] == category
        permissible = already_applied if mode == "rollback" else row["category"] is None
        if not permissible:
            report["unchanged"].append(item_id)
            continue
        report["eligible"].append(item_id)
        if mode == "plan":
            continue
        if mode == "apply":
            statement = text(
                "UPDATE animations SET category = :category, category_backfill_batch = :batch "
                "WHERE id = :id AND category IS NULL"
            )
        else:
            statement = text(
                "UPDATE animations SET category = NULL, category_backfill_batch = NULL "
                "WHERE id = :id AND category_backfill_batch = :batch AND category = :category"
            )
        result = connection.execute(statement, {"id": item_id, "category": category, "batch": batch})
        if result.rowcount != 1:
            raise ValueError(f"课件 {item_id} 并发变化，已撤销本批次操作")
        report["updated"].append(item_id)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--mode", choices=("plan", "apply", "rollback"), default="plan")
    args = parser.parse_args()
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        parser.error("请通过 DATABASE_URL 显式指定目标数据库")
    try:
        entries, batch = read_manifest(args.manifest)
        with create_engine(database_url, hide_parameters=True).begin() as connection:
            report = classify(connection, entries, batch, args.mode)
    except SQLAlchemyError as error:
        parser.exit(1, f"数据库操作失败，事务已取消（{type(error).__name__}）。\n")
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    report["counts"] = {key: len(value) for key, value in report.items() if isinstance(value, list)}
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
