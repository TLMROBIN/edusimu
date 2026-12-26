#!/bin/bash
# Wave 4: ephemeral local test data only. Do not source production .env files.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p tmp
work=$(mktemp -d "$PWD/tmp/edusimu-wave4.XXXXXX")
python_bin=${PYTHON_BIN:-"$PWD/backend/venv/bin/python"}
export PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$PWD/backend:$PWD/tmp/deps"
export DATABASE_URL="sqlite:///$work/edusimu.db" UPLOAD_DIR="$work/uploads"
export CAMPUS_SSO_CONFIG_FILE="$work/campus.json"
export OIDC_ENABLED=true OIDC_ISSUER=http://127.0.0.1:18088/auth/realms/school-platform OIDC_CLIENT_ID=edusimu
export OIDC_REDIRECT_URI=http://127.0.0.1:18080/edusimu/api/auth/oidc/callback OIDC_CLIENT_SECRET=""
export INTEGRATION_ENABLED=1 INTEGRATION_ENABLED_SUBJECTS=physics INTEGRATION_RECEIPTS_ENABLED=0
export INTEGRATION_RECOMMENDATIONS_ENABLED=1 INTEGRATION_HANDOFF_ENABLED=1 INTEGRATION_CAMPUS_BRIDGE_ENABLED=1
export INTEGRATION_USER_KEYS='*' INTEGRATION_IDENTITY_FILE="" INTEGRATION_SCHOOL_ID=demo INTEGRATION_PUBLIC_ORIGIN=http://127.0.0.1:18080
export INTEGRATION_HSP_BASE_URL=http://127.0.0.1:18765 INTEGRATION_STUDYAGENT_BASE_URL=http://127.0.0.1:18002
export INTEGRATION_ALLOW_INTRANET_HTTP=1 INTEGRATION_HTTP_ORIGINS="$INTEGRATION_HSP_BASE_URL,$INTEGRATION_STUDYAGENT_BASE_URL"
export SECRET_KEY=$("$python_bin" -c 'import secrets;print(secrets.token_urlsafe(32))')
export INTEGRATION_LOCAL_KEY=$("$python_bin" -c 'import secrets;print(secrets.token_urlsafe(32))')
# Synthetic pair keys are shared with test peers only.
export INTEGRATION_HSP_EDUSIMU_KEY="${INTEGRATION_HSP_EDUSIMU_KEY:-$("$python_bin" -c 'import base64;print(base64.urlsafe_b64encode(bytes([4])*32).decode()[:-1])')}"
export INTEGRATION_EDUSIMU_STUDYAGENT_KEY="${INTEGRATION_EDUSIMU_STUDYAGENT_KEY:-$("$python_bin" -c 'import base64;print(base64.urlsafe_b64encode(bytes([5])*32).decode()[:-1])')}"
mkdir "$UPLOAD_DIR"
"$python_bin" scripts/migrate_integration_v1.py
"$python_bin" - <<'PY'
import json
from pathlib import Path
from sqlalchemy import select, text
from app.database import settings, SessionLocal
from app.models import Animation, User, CampusAccount, TextbookNode
from app.integration_resources import Catalogue
from app.routers.welcome import UserWelcomeAck

Path(settings.campus_sso_config_file).write_text(json.dumps({
    "school_id":"school1", "project_id":"es", "token_url":"https://127.0.0.1:18088/getTokenInfo", "roster":{}
}))
lesson = Path(settings.upload_dir) / "reference.html"
lesson.write_text('<!doctype html><meta charset="utf-8"><title>质点与参考系</title><h1>质点与参考系</h1>')
with SessionLocal() as db:
    for i in (1,2):
        user=User(username=f"student{i}",role="student",password_hash="oidc-only")
        db.add(user)
        db.flush()
        db.add(CampusAccount(user_id=user.id,number=f"n{i}",external_id=f"ext{i}",school_id="school1"))
        db.execute(text("INSERT INTO integration_oidc_binding(school_id,issuer,subject,local_user_id) VALUES('demo',:i,:s,:u)"),
                   {"i":settings.oidc_issuer,"s":f"s{i}","u":user.id})
    node=db.scalars(select(TextbookNode).where(TextbookNode.name=="1. 质点 参考系")).one()
    db.add(Animation(id=9,title="质点与参考系",textbook_node_id=node.id,subject_id=node.subject_id,
                     file_path=str(lesson),is_published=True,review_status="approved",validation_status="passed"))
    db.commit()
    print("Wave 4 local sample", Catalogue(db).get(9)["card"])
PY
echo "Temporary test directory $work. Readiness: curl -fsS http://127.0.0.1:18000/health"
exec "$python_bin" -m uvicorn app.main:app --host 127.0.0.1 --port 18000 --no-proxy-headers --no-access-log
