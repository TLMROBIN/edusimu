"""Validate campus identities against EduSimu's independently supplied roster."""

import hashlib
import json
import secrets
from pathlib import Path
from time import time
from unicodedata import normalize
from urllib.error import URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from sqlalchemy import delete, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .auth import verified_token
from .database import settings
from .integration_protocol import CAMPUS_REOPEN, begin
from .models import CampusAccount, CampusLoginAttempt, User

CONFIRM_SECONDS = 120
GRADES = frozenset({"高一", "高二", "高三"})


class CampusLoginError(Exception):
    def __init__(self, message: str, status: int = 403):
        super().__init__(message)
        self.status = status


class _RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def load_campus_config() -> dict:
    try:
        config = json.loads(Path(settings.campus_sso_config_file).read_text())
        url = urlsplit(config["token_url"])
        if (
            url.scheme != "https" or not url.hostname or url.username is not None
            or url.password is not None or url.query or url.fragment
            or not config["school_id"] or not config["project_id"]
            or not isinstance(config["roster"], dict)
        ):
            raise ValueError
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise CampusLoginError("校园中台登录暂不可用", 503) from exc
    return config


def normalized_name(value: str) -> str:
    return normalize("NFKC", value or "").strip()


def normalized_grade(value: str | None) -> str | None:
    if not isinstance(value, str):
        return None
    grade = "".join(normalize("NFKC", value).split()).removesuffix("年级")
    return grade if grade in GRADES else None


def verify_campus_token(token: str, config: dict) -> dict:
    invalid = CAMPUS_REOPEN
    if not token or len(token) > 4096 or any(character.isspace() for character in token):
        raise CampusLoginError(invalid, 401)
    query = urlencode({"cmd": "API", "mode": "getTokenInfo", "cfg": token})
    request = Request(f'{config["token_url"]}?{query}', headers={"Accept": "application/json"})
    try:
        with build_opener(_RejectRedirects()).open(request, timeout=5) as response:
            body = response.read(512 * 1024 + 1)
        if len(body) > 512 * 1024:
            raise ValueError
        result = json.loads(body)
    except (URLError, OSError, ValueError):
        raise CampusLoginError("校园中台暂不可用，请稍后重试", 503) from None
    if not isinstance(result, dict) or str(result.get("result")) != "0":
        raise CampusLoginError(invalid, 401)
    data = result.get("data")
    if (
        not isinstance(data, dict) or data.get("scid") != config["school_id"]
        or data.get("projectID") != config["project_id"]
    ):
        raise CampusLoginError("该身份未获准通过此入口登录")
    code = data.get("userType")
    role = {3: "student", 2: "teacher"}.get(code) if type(code) is int else None
    external_id, number, name = (data.get(key) for key in ("_id", "number", "name"))
    if not role or not all(
        isinstance(value, str) and value.strip() and len(value) <= limit
        for value, limit in ((external_id, 128), (number, 64), (name, 100))
    ):
        raise CampusLoginError("该身份未获准通过此入口登录")
    name = normalized_name(name)
    if not name or len(name) > 100:
        raise CampusLoginError("该身份未获准通过此入口登录")
    return {"school_id": config["school_id"], "external_id": external_id,
            "number": number, "role": role, "name": name}


def campus_roster_entry(identity: dict, config: dict) -> dict:
    roster = config["roster"].get(identity["role"], {})
    entry = roster.get(identity["number"])
    if entry is None and identity["role"] == "teacher":
        entry = roster.get(identity["external_id"])
        if entry and not entry.get("uses_staff_id"):
            entry = None
    if (
        not isinstance(entry, dict)
        or not isinstance(entry.get("name"), str)
        or normalized_name(entry["name"]) != normalized_name(identity["name"])
    ):
        raise CampusLoginError("当前身份未匹配开通名册，请联系管理员")
    return entry


def _ticket_hash(ticket: str) -> str:
    return hashlib.sha256(ticket.encode()).hexdigest()


def prepare_campus_login(db: Session, token: str) -> str:
    config = load_campus_config()
    identity = verify_campus_token(token, config)
    campus_roster_entry(identity, config)
    now = int(time())
    db.execute(delete(CampusLoginAttempt).where(CampusLoginAttempt.expires_at <= now))
    ticket = secrets.token_urlsafe(32)
    db.add(CampusLoginAttempt(ticket_hash=_ticket_hash(ticket), identity=identity, expires_at=now + CONFIRM_SECONDS))
    db.commit()
    return ticket


def pending_campus_login(db: Session, ticket: str) -> dict | None:
    attempt = db.get(CampusLoginAttempt, _ticket_hash(ticket))
    return attempt.identity if attempt and attempt.expires_at > int(time()) else None


def _campus_username(identity: dict, number: str) -> str:
    if len(number) <= 50:
        return number
    digest = hashlib.sha256(f"{identity['school_id']}:{identity['external_id']}".encode()).hexdigest()[:32]
    return f"campus-{digest}"


def _existing_account(db: Session, identity: dict, entry: dict, prebound_user_id: int | None) -> User | None:
    identifiers = {identity["number"], entry["number"], _campus_username(identity, entry["number"])}
    if identity["role"] == "teacher" and entry.get("uses_staff_id"):
        identifiers.add(identity["external_id"])
    exact = db.scalars(select(User).where(User.username.in_(identifiers)).limit(2)).all()
    if exact:
        if len(exact) == 1 and normalized_name(exact[0].real_name) == identity["name"]:
            return exact[0]
        raise CampusLoginError("EduSimu 原账号需要核对，请联系管理员")

    if prebound_user_id is not None:
        return _validated_user(db.get(User, prebound_user_id), identity)

    same_name_query = select(User).where(User.role == identity["role"], User.real_name == identity["name"])
    if identity["role"] == "student":
        same_name_query = same_name_query.where(User.is_active.is_(True))
    same_name = db.scalars(same_name_query).all()
    if same_name:
        raw_class_name = entry.get("class_name")
        class_name = "".join(raw_class_name.split()) if isinstance(raw_class_name, str) else ""
        same_class = [
            user for user in same_name
            if class_name and "".join((user.class_name or "").split()) == class_name
        ]
        if identity["role"] == "student" and entry.get("unique_name_in_class") is True:
            if len(same_class) == 1:
                return same_class[0]
            entry_grade = normalized_grade(entry.get("grade_level"))
            if (
                not same_class
                and entry_grade is not None
                and all(
                    (existing_grade := normalized_grade(user.grade_level)) is not None
                    and existing_grade != entry_grade
                    for user in same_name
                )
            ):
                return None
        raise CampusLoginError("发现同名的 EduSimu 账号，请联系管理员核对")
    return None


def _validated_user(user: User | None, identity: dict) -> User:
    if not user or not user.is_active or user.role != identity["role"]:
        raise CampusLoginError("EduSimu 账号状态或角色需要核对，请联系管理员")
    return user


def resolve_campus_user(
    db: Session, identity: dict, entry: dict, *, new_user_id: int | None = None
) -> tuple[User, str, bool]:
    school, external_id = identity["school_id"], identity["external_id"]
    number = entry["number"]
    binding = db.get(CampusAccount, (school, external_id))
    if binding:
        if binding.number != number:
            raise CampusLoginError("原绑定身份需要核对，请联系管理员")
        return _validated_user(db.get(User, binding.user_id), identity), "unchanged", False

    prebound_user_id = db.scalar(
        select(CampusAccount.user_id).where(
            CampusAccount.school_id == school, CampusAccount.number == number, CampusAccount.external_id.is_(None)
        )
    )
    user = _existing_account(db, identity, entry, prebound_user_id)
    conflict = CampusAccount.number == number
    if user:
        user = _validated_user(user, identity)
        conflict = or_(conflict, CampusAccount.user_id == user.id)
    bindings = db.execute(
        select(CampusAccount.external_id, CampusAccount.number, CampusAccount.user_id)
        .where(CampusAccount.school_id == school, conflict).limit(2)
    ).all()
    if bindings:
        bound_external, bound_number, bound_id = bindings[0]
        if (
            len(bindings) != 1
            or bound_external is not None
            or bound_number != number
            or (user and user.id != bound_id)
        ):
            raise CampusLoginError("该校园身份或 EduSimu 账号已绑定，请联系管理员")
        user = _validated_user(db.get(User, bound_id), identity)
        if normalized_name(user.real_name) != identity["name"]:
            raise CampusLoginError("EduSimu 原账号需要核对，请联系管理员")
        changed = db.execute(
            update(CampusAccount)
            .where(
                CampusAccount.school_id == school, CampusAccount.external_id.is_(None),
                CampusAccount.number == number, CampusAccount.user_id == user.id,
            )
            .values(external_id=external_id)
        )
        if changed.rowcount != 1:
            raise CampusLoginError("账号绑定冲突，请联系管理员")
        return user, "upgraded_prebinding", False
    created = user is None
    if user is None:
        user = User(
            id=new_user_id, username=_campus_username(identity, number),
            role=identity["role"], real_name=identity["name"],
            password_hash="campus-sso-only", grade_level=entry.get("grade_level"),
            class_name=entry.get("class_name"), is_active=True,
        )
        db.add(user)
        db.flush()
    db.add(CampusAccount(school_id=school, external_id=external_id, number=number, user_id=user.id))
    return user, "new_binding", created


def confirm_campus_login(db: Session, ticket: str, cookie_epoch: str | None = None) -> tuple[str, str]:
    from .integration_identity import campus_principal_tag, extract_campus_epoch_tag

    begin(db, "campus-bindings")
    identity = db.execute(delete(CampusLoginAttempt).where(
        CampusLoginAttempt.ticket_hash == _ticket_hash(ticket),
        CampusLoginAttempt.expires_at > int(time()),
    ).returning(CampusLoginAttempt.identity)).scalar_one_or_none()
    if not identity:
        raise CampusLoginError(CAMPUS_REOPEN, 401)
    entry = campus_roster_entry(identity, load_campus_config())
    try:
        user, _, _ = resolve_campus_user(db, {**identity, "name": normalized_name(identity["name"])}, entry)
        db.flush()
    except IntegrityError:
        db.rollback()
        raise CampusLoginError("账号绑定冲突，请联系管理员") from None
    school, external_id = identity["school_id"], identity["external_id"]
    tag = campus_principal_tag(school, external_id)
    epoch = cookie_epoch if extract_campus_epoch_tag(cookie_epoch) == tag else secrets.token_hex(16) + tag
    return verified_token(user, "campus", scid=school, external_id=external_id, campus_epoch=epoch), epoch
