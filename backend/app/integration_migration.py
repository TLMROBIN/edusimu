"""Additive migration. Never bootstrap an existing application's missing legacy tables."""

import re
from collections import Counter

from sqlalchemy import inspect, text
from sqlalchemy.orm import Session

from .integration_protocol import DATA, begin, jcs, sha, sql
from .integration_resources import Catalogue, seed_nodes

DDL = [
    s.strip()
    for s in re.sub(r"(?m)^--.*$", "", (DATA / "integration_v1.sql").read_text()).split(";")
    if s.strip()
]
# sha(jcs(tables)) on a clean PostgreSQL 16.2 migration. Other renderings
# still get the full comparison below, never a version-only bypass.
PG_V1 = "5148f85cda06a1a2e885ca7f70952815d13b0658adb25dd9ce87585e09c0f618"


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
           WHERE conrelid=to_regclass(:name)""",
    ):
        rows.append([list(row) for row in sql(db, query, name=name)])
    rows[1].sort()
    return rows


def _pg_expected(db, statement, name):
    # Never attach a probe to a live parent. Check the real FK definitions separately.
    probe = "es_shape_" + name
    fk = r"(\w+)( INTEGER (?:NOT NULL|PRIMARY KEY)) (REFERENCES \w+\(id\)(?: ON DELETE CASCADE)?)"
    foreign = [["f", f"FOREIGN KEY ({col}) {ref}"] for col, _, ref in re.findall(fk, statement)]
    shape = re.sub(fk, r"\1\2", statement)
    if re.search(r"\bREFERENCES\b", shape, re.I):
        raise RuntimeError("Unsupported integration foreign key: " + name)
    shape = shape.replace("CREATE TABLE IF NOT EXISTS " + name, "CREATE TEMP TABLE " + probe, 1)
    db.execute(text(shape + " ON COMMIT DROP"))
    columns, constraints = _pg_definition(db, "pg_temp." + probe)
    return [columns, sorted(constraints + foreign)]


def _apply(db, statement, sqlite, tables):
    kind, name = re.match(r"CREATE (TABLE|INDEX) IF NOT EXISTS (\w+)", statement).groups()
    lookup = "SELECT sql FROM sqlite_master WHERE name=:name" if sqlite else "SELECT to_regclass(:name)"
    actual = sql(db, lookup, name=name).scalar()
    if actual is None:
        db.execute(text(statement))
        if sqlite:
            actual = sql(db, lookup, name=name).scalar()
    if sqlite:
        same = actual and _normalized(actual) == _normalized(statement)
    elif kind == "TABLE":
        tables[name] = [statement, _pg_definition(db, name)]
        return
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
        tables = {}
        for statement in DDL:
            _apply(db, statement, sqlite, tables)
        if not sqlite and sha(jcs(tables)) != PG_V1:
            for name, (statement, actual) in tables.items():
                if actual != _pg_expected(db, statement, name):
                    raise RuntimeError("Incompatible integration schema: " + name)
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
