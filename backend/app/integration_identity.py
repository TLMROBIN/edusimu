"""Resolve evidence in both directions. Never provision or repair a binding on a hop."""

import logging
import os
import re
import stat
from dataclasses import dataclass
from threading import RLock

from .auth import decode_token, revoked
from .campus_sso import CampusLoginError, load_campus_config
from .database import settings
from .integration_protocol import (
    APP,
    Denied,
    env,
    jcs,
    parse,
    positive,
    require,
    sha,
    sql,
    validate,
)
from .models import User

_snapshots = {}
_lock = RLock()
ERROR = "identity_unbound"


@dataclass
class Principal:
    user: User
    identity: dict
    key: str
    uuid: str | None

    def listed(self):
        return env("USER_KEYS") == "*" or self.uuid in env("USER_KEYS").split(",")


def campus_school():
    try:
        return load_campus_config()["school_id"]
    except CampusLoginError as exc:
        raise Denied(ERROR) from exc


def directory():
    name = env("IDENTITY_FILE")
    if not name:
        return {}
    require(os.path.isabs(name), ERROR)
    k = (name, env("SCHOOL_ID"), settings.oidc_issuer)
    with _lock:
        try:
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW)
            with os.fdopen(fd, "rb") as f:
                s = os.fstat(f.fileno())
                require(stat.S_ISREG(s.st_mode) and stat.S_IMODE(s.st_mode) == 0o600, ERROR)
                stamp = (s.st_ino, s.st_mtime_ns, s.st_size)
                if k in _snapshots and _snapshots[k][0] == stamp:
                    return _snapshots[k][1]
                data = validate("IdentityFile", parse(f.read()))
            require(
                data["school_id"] == k[1] and data["issuer"] == k[2] and type(data["version"]) is int, ERROR
            )
            index = {}
            scid = None
            for r in data["rows"]:
                require(positive(r["local_user_id"]), ERROR)
                if r["campus_school_id"]:
                    scid = scid or campus_school()
                    require(r["campus_school_id"] == scid, ERROR)
                for col in (
                    "expected_subject",
                    "local_user_id",
                    "expected_user_key",
                    "oidc_username",
                    "campus_external_id",
                ):
                    if r[col] is None:
                        continue
                    key = (col, r[col])
                    require(key not in index, ERROR)
                    index[key] = r
            _snapshots[k] = (stamp, index)
            return index
        except FileNotFoundError:
            if k in _snapshots:
                logging.error("Integration identity file missing, retaining last valid constraints")
                return _snapshots[k][1]
            return {}
        except (OSError, ValueError, Denied) as exc:
            raise Denied(ERROR) from exc


def auto_key(identity):
    channel = identity["integration_auth"]
    pair = (
        ("oidc_issuer", "expected_subject")
        if channel == "oidc"
        else ("campus_school_id", "campus_external_id")
    )
    return "auto:" + sha(jcs([identity["school_id"], channel, *[identity[k] for k in pair]]))


def evidence(channel, sub=None, issuer=None, scid=None, external=None):
    v = dict(
        school_id=env("SCHOOL_ID"),
        integration_auth=channel,
        expected_subject=sub,
        oidc_issuer=issuer,
        campus_school_id=scid,
        campus_external_id=external,
    )
    return dict(v, expected_user_key=auto_key(v))


def campus_principal_tag(scid, external_id):
    key = evidence("campus", scid=scid, external=external_id)["expected_user_key"]
    return sha(f"campus-epoch-tag-v1:{key}")[:16]


def extract_campus_epoch_tag(epoch):
    if isinstance(epoch, str) and re.fullmatch(r"[0-9a-f]{48}", epoch):
        return epoch[32:48]
    return None


def resolve(db, identity, uid=None, username=None, check_list=True):
    validate("Identity", identity)
    school = env("SCHOOL_ID")
    require(identity["school_id"] == school, ERROR)
    auto = identity["expected_user_key"].startswith("auto:")
    if auto:
        require(identity["expected_user_key"] == auto_key(identity), ERROR)
    idx = directory()
    matched = []

    def find(col, value):
        if value is not None and (col, value) in idx:
            matched.append(idx[col, value])

    for col in ("expected_subject", "campus_external_id", "expected_user_key"):
        find(col, identity[col])
    if uid is not None:
        find("local_user_id", str(uid))
    find("oidc_username", username)
    # Both partial hits and reverse hits lock the directory row before falling back.
    ids = set([uid]) if uid is not None else set()
    for col in ("expected_subject", "campus_external_id"):
        val = identity[col]
        if val is None:
            continue
        if col == "campus_external_id":
            scid = campus_school()
            require(identity["campus_school_id"] == scid, ERROR)
            rows = (
                sql(
                    db,
                    "SELECT user_id FROM campus_accounts WHERE school_id=:s AND external_id=:v",
                    s=scid,
                    v=val,
                )
                .scalars()
                .all()
            )
        else:
            require(identity["oidc_issuer"] == settings.oidc_issuer, ERROR)
            rows = (
                sql(
                    db,
                    "SELECT local_user_id FROM integration_oidc_binding WHERE school_id=:s AND issuer=:i AND subject=:v",
                    s=school,
                    i=settings.oidc_issuer,
                    v=val,
                )
                .scalars()
                .all()
            )
        require(len(rows) <= 1, ERROR)
        ids.update(rows)
        if rows:
            find("local_user_id", str(rows[0]))
    row = matched[0] if matched else None
    if row:
        ids.add(int(row["local_user_id"]))
    require(len(ids) == 1, ERROR)
    uid = ids.pop()
    user = db.get(User, uid, with_for_update=db.get_bind().dialect.name == "postgresql")
    require(user and user.role == "student" and user.is_active, ERROR)
    find("oidc_username", user.username)
    if matched:
        row = matched[0]
        require(all(r is row for r in matched) and int(row["local_user_id"]) == uid, ERROR)
        if not auto:
            require(row["expected_user_key"] == identity["expected_user_key"], ERROR)
        for col in ("expected_subject", "campus_school_id", "campus_external_id"):
            if not auto or identity[col] is not None:
                require(row[col] == identity[col], ERROR)
        if row["oidc_username"]:
            require(row["oidc_username"] == user.username and username in (None, user.username), ERROR)
    local = row or identity
    sub = local["expected_subject"]
    if sub:
        bindings = sql(
            db,
            """SELECT subject,local_user_id FROM integration_oidc_binding
            WHERE school_id=:s AND issuer=:i AND (subject=:sub OR local_user_id=:uid)""",
            s=school,
            i=settings.oidc_issuer,
            sub=sub,
            uid=uid,
        ).all()
        require(bindings == [(sub, uid)] or (row and not bindings), ERROR)
    ext = local["campus_external_id"]
    if ext:
        bindings = sql(
            db,
            """SELECT external_id,user_id FROM campus_accounts
            WHERE school_id=:s AND (external_id=:ext OR user_id=:uid)""",
            s=campus_school(),
            ext=ext,
            uid=uid,
        ).all()
        require(bindings == [(ext, uid)] or (row and not bindings), ERROR)
    uuid = row["expected_user_key"] if row else None
    if row:
        identity = dict(
            identity,
            expected_user_key=uuid,
            expected_subject=sub,
            oidc_issuer=settings.oidc_issuer if sub else None,
            campus_school_id=row["campus_school_id"],
            campus_external_id=ext,
        )
    result = Principal(user, identity, sha(jcs([school, APP, str(uid)])), uuid)
    require(not check_list or result.listed(), "disabled")
    return result


def credentials(request):
    auth = request.headers.getlist("authorization")
    require(len(auth) <= 1, "invalid_request")
    if auth and auth[0].startswith("Bearer "):
        return decode_token(auth[0][7:])
    return None


def current(db, request, check_list=True):
    jwt = credentials(request)
    require(
        jwt
        and jwt.local_user_id
        and jwt.integration_auth in ("oidc", "campus")
        and jwt.role == "student"
        and not revoked(db, jwt),
        "login_required",
    )
    proof = evidence(jwt.integration_auth, jwt.integration_sub, jwt.issuer, jwt.scid, jwt.external_id)
    principal = resolve(db, proof, jwt.local_user_id, check_list=check_list)
    require(principal.user.username == jwt.username, ERROR)
    return principal


def frozen(db, row, check_list=True):
    p = resolve(db, parse(row.identity_json), check_list=check_list)
    require(p.key == row.user_key, ERROR)
    return p
