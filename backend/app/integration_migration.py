"""Additive migration. Never bootstrap an existing application's missing legacy tables."""

import re
from collections import Counter

from sqlalchemy import inspect, text
from sqlalchemy.orm import Session

from .integration_protocol import DATA, begin, sql
from .integration_resources import Catalogue, seed_nodes

DDL = [
    s.strip()
    for s in re.sub(r"(?m)^--.*$", "", (DATA / "integration_v1.sql").read_text()).split(";")
    if s.strip()
]


def _normalized(s):
    return re.sub(r"\s+", "", s.replace("IF NOT EXISTS ", ""))


def _pg_definition(db, name):
    # Compare canonical server-rendered constraints and defaults, independent of PG version.
    rows = []
    for query in (
        """SELECT attname,format_type(atttypid,atttypmod),attnotnull,pg_get_expr(adbin,adrelid)
           FROM pg_attribute LEFT JOIN pg_attrdef ON adrelid=attrelid AND adnum=attnum
           WHERE attrelid=to_regclass(:name) AND attnum>0 AND NOT attisdropped ORDER BY attnum""",
        """SELECT contype,pg_get_constraintdef(oid) FROM pg_constraint
           WHERE conrelid=to_regclass(:name) ORDER BY 1,2""",
    ):
        rows.append(sql(db, query, name=name).all())
    return rows


def _apply(db, statement, sqlite):
    kind, name = re.match(r"CREATE (TABLE|INDEX) IF NOT EXISTS (\w+)", statement).groups()
    db.execute(text(statement))
    if sqlite:
        actual = sql(db, "SELECT sql FROM sqlite_master WHERE name=:name", name=name).scalar()
        same = actual and _normalized(actual) == _normalized(statement)
    elif kind == "TABLE":
        # A regular short-lived relation in this transaction preserves FKs to permanent parents.
        probe = "es_expected_" + name
        db.execute(text(statement.replace("IF NOT EXISTS " + name, probe, 1)))
        same = _pg_definition(db, probe) == _pg_definition(db, name)
        db.execute(text("DROP TABLE " + probe))
    else:
        table, columns = re.search(r"ON (\w+)\(([^)]+)\)", statement).groups()
        actual = sql(db, "SELECT pg_get_indexdef(to_regclass(:name))", name=name).scalar()
        same = bool(
            actual
            and re.fullmatch(
                r"CREATE INDEX "
                + name
                + r" ON (?:\w+\.)?"
                + table
                + r" USING btree \("
                + re.escape(columns.replace(",", ", "))
                + r"\)",
                actual,
            )
        )
    if not same:
        raise RuntimeError("Incompatible integration schema: " + name)


def migrate(engine, report=True):
    sqlite = engine.dialect.name == "sqlite"
    if not sqlite and engine.dialect.name != "postgresql":
        raise ValueError("Unsupported database")
    with Session(engine) as db:
        if sqlite:
            sql(db, "PRAGMA foreign_keys=ON")
        begin(db, "migration")
        inspector = inspect(db.connection())
        for table, columns in {
            "users": {"id"},
            "animations": {
                "id",
                "subject_id",
                "textbook_node_id",
                "review_status",
                "validation_status",
                "file_path",
                "quiz_manifest",
            },
            "subjects": {"id", "name"},
            "textbook_nodes": {"id", "subject_id", "name", "parent_id", "node_type"},
        }.items():
            if not columns.issubset(c["name"] for c in inspector.get_columns(table)):
                raise RuntimeError("Incomplete legacy schema: " + table)
        for statement in DDL:
            _apply(db, statement, sqlite)
        stats = seed_nodes(db)
        if report:
            excluded = Counter()
            stats["eligible"] = sum(1 for _ in Catalogue(db).all(excluded))
            stats["excluded"] = dict(excluded)
        if sqlite:
            if sql(db, "PRAGMA foreign_keys").scalar() != 1 or sql(db, "PRAGMA foreign_key_check").first():
                raise RuntimeError("foreign_key_check failed")
            stats["foreign_key_check"] = "ok"
        db.commit()
        if sqlite:
            if sql(db, "PRAGMA integrity_check").all() != [("ok",)]:
                raise RuntimeError("integrity_check failed")
            stats["integrity_check"] = "ok"
        return stats
