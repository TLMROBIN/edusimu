"""Run with DATABASE_URL set explicitly. Empty databases use EduSimu's normal bootstrap."""

import json
import os
import sys
from pathlib import Path

from sqlalchemy import inspect

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app.database import SessionLocal, engine
from app.init_db import init_database
from app.integration_migration import migrate

if __name__ == "__main__":
    if not os.environ.get("DATABASE_URL"):
        raise SystemExit("Set DATABASE_URL explicitly.")
    if not inspect(engine).get_table_names():
        with SessionLocal() as db:
            init_database(db)
    print(json.dumps(migrate(engine), ensure_ascii=False))
