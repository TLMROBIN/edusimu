"""Pre-sync audited campus students with the configured EduSimu database.

Run from the repository root with python -m backend.scripts.sync_campus_bindings.
Dry-run rolls back the full batch. A rollback file records guarded inverse
operations for the applied batch in reverse order and must be kept private.
"""

import argparse
import json
import os
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from unicodedata import normalize

FIELDS = {
    "campus_school_id": 128, "external_id": 128, "number": 64,
    "name": 100, "grade_level": 50, "class_name": 50,
}
COUNTS = ("created", "claimed", "upgraded_prebinding", "new_binding", "skipped", "conflicts")
GRADES = {"高一", "高二", "高三"}
CLASS_GRADE = re.compile(r"^(高[一二三])(?:年级)?")


class SafeParser(argparse.ArgumentParser):
    def error(self, _message):
        self.exit(2, "参数无效，请查看 --help。\n")


def new_counts():
    return dict.fromkeys(COUNTS, 0)


def compact(value):
    return "".join(normalize("NFKC", value or "").split())


def class_key(value, grade):
    name = compact(value)
    prefix = CLASS_GRADE.match(name)
    if prefix:
        if prefix[1] != grade:
            return None
        name = name[prefix.end():]
    return name


def unique_fields(pairs):
    row = dict(pairs)
    if len(row) != len(pairs):
        raise ValueError
    return row


def read_roster(path, normalize_name, counts, expected_school_id):
    data = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_fields)
    if not isinstance(data, list):
        raise ValueError
    valid = []
    for row in data:
        grade = row.get("grade_level") if isinstance(row, dict) else None
        if not isinstance(grade, str) or grade not in GRADES:
            counts["unknown"]["conflicts"] += 1
            continue
        if not FIELDS.keys() <= row.keys() or row.keys() - FIELDS.keys() - {"unique_name_in_class"} or any(
            not isinstance(row[key], str) or not row[key].strip() or len(row[key]) > limit
            or any(ord(char) < 32 for char in row[key])
            for key, limit in FIELDS.items()
        ) or (
            "unique_name_in_class" in row and not isinstance(row["unique_name_in_class"], bool)
        ) or (
            expected_school_id is not None and row["campus_school_id"] != expected_school_id
        ) or (
            not class_key(row["class_name"], grade)
        ):
            counts[grade]["conflicts"] += 1
            continue
        name = normalize_name(row["name"])
        if not name or len(name) > FIELDS["name"]:
            counts[grade]["conflicts"] += 1
            continue
        entry = {**{key: row[key] for key in FIELDS}, "name": name}
        if "unique_name_in_class" in row:
            entry["unique_name_in_class"] = row["unique_name_in_class"]
        valid.append(entry)
    return valid


def write_rollback(path, changes):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump({"version": 1, "operations": list(reversed(changes))}, file, ensure_ascii=False)
            file.write("\n")
            file.flush()
            os.fsync(file.fileno())
    except Exception:
        path.unlink(missing_ok=True)
        raise


def sync(args, counts):
    from sqlalchemy import func, select
    from sqlalchemy.exc import IntegrityError

    from backend.app.campus_sso import CampusLoginError, normalized_grade, normalized_name, resolve_campus_user
    from backend.app.database import SessionLocal, engine
    from backend.app.integration_protocol import begin
    from backend.app.models import User

    roster = read_roster(args.input, normalized_name, counts, args.expected_school_id)
    if any(totals["conflicts"] for totals in counts.values()):
        return 1
    if engine.dialect.name == "sqlite" and not engine.url.query.get("uri"):
        if not engine.url.database or not Path(engine.url.database).is_file():
            raise ValueError
    excluded = {compact(name) for value in args.exclude_classes for name in value.split(",")}
    changes = []
    included = []
    for row in roster:
        if compact(row["class_name"]) in excluded:
            counts[row["grade_level"]]["skipped"] += 1
        else:
            included.append(row)
    numbers = Counter((r["campus_school_id"], r["number"]) for r in included)
    external_ids = Counter((r["campus_school_id"], r["external_id"]) for r in included)

    with SessionLocal() as db:
        begin(db, "campus-bindings")
        # PostgreSQL sequences advance even when a transaction rolls back.
        temporary_id = None if args.apply else min(0, db.scalar(select(func.min(User.id))) or 0) - 1
        for row in included:
            school, external, number = (row[key] for key in ("campus_school_id", "external_id", "number"))
            grade = row["grade_level"]
            totals = counts[grade]
            if numbers[school, number] > 1 or external_ids[school, external] > 1:
                totals["conflicts"] += 1
                continue
            identity = dict(school_id=school, external_id=external, number=number, name=row["name"], role="student")
            try:
                with db.begin_nested():
                    # The audited batch may cover only part of a class.
                    user, binding, created = resolve_campus_user(db, identity, row, new_user_id=temporary_id)
                    if normalized_name(user.real_name) != identity["name"]:
                        raise CampusLoginError("账号身份冲突")
                    if not created:
                        existing_grade = compact(user.grade_level)
                        if existing_grade and normalized_grade(user.grade_level) != grade:
                            raise CampusLoginError("账号年级冲突")
                        if (
                            compact(user.class_name)
                            and class_key(user.class_name, grade) != class_key(row["class_name"], grade)
                        ):
                            raise CampusLoginError("账号班级冲突")
                    db.flush()
            except (CampusLoginError, IntegrityError):
                totals["conflicts"] += 1
                continue
            if binding == "unchanged":
                totals["skipped"] += 1
                continue
            totals["created" if created else "claimed"] += 1
            totals[binding] += 1
            if temporary_id is not None and created:
                temporary_id -= 1
            if args.rollback_out:
                changes.append(dict(
                    school_id=school, external_id=external, number=number, user_id=user.id,
                    binding="restore_null" if binding == "upgraded_prebinding" else "delete",
                    delete_created_user=created,
                ))

        if any(totals["conflicts"] for totals in counts.values()):
            db.rollback()
            return 1
        if args.apply:
            if args.rollback_out:
                write_rollback(args.rollback_out, changes)
            try:
                db.commit()
            except Exception:
                if args.rollback_out:
                    args.rollback_out.unlink(missing_ok=True)
                raise
        else:
            db.rollback()
        return 0


def main(argv=None):
    parser = SafeParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="Audited roster JSON array")
    parser.add_argument("--exclude-classes", action="append", default=[], help="Comma-separated class names, repeatable")
    parser.add_argument("--expected-school-id", help="Reject the entire batch if any row belongs to another campus school")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Default mode, rolls back the entire batch")
    mode.add_argument("--apply", action="store_true", help="Commit the entire batch if there are no conflicts")
    parser.add_argument("--rollback-out", type=Path, help="New mode-0600 inverse plan file for --apply")
    args = parser.parse_args(argv)
    if args.rollback_out and not args.apply:
        parser.error("--rollback-out requires --apply")
    counts = defaultdict(new_counts)
    try:
        status = sync(args, counts)
    except Exception:
        # Input, driver and filesystem errors can embed identifying data.
        counts["unknown"]["conflicts"] += 1
        status = 2
    print(json.dumps(counts, ensure_ascii=False, sort_keys=True))
    return status


if __name__ == "__main__":
    if not __package__:
        sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    raise SystemExit(main())
