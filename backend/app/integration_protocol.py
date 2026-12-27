"""Frozen v1 wire protocol. All byte operations happen before JSON decoding."""

import base64
import hashlib
import hmac
import ipaddress
import json
import math
import os
import re
import secrets
import time
import unicodedata
from pathlib import Path
from urllib.parse import parse_qsl, quote, urlencode, urlsplit

import httpx
import rfc8785
from jsonschema import Draft202012Validator, FormatChecker, validators
from sqlalchemy import text

from .database import INTEGRATION_ENV, settings

DATA = Path(__file__).with_name("data")
SCHEMA = json.loads((DATA / "integration_v1.schema.json").read_bytes())
DEFS = SCHEMA["$defs"]
APP = "edusimu"
INTERNAL = "/api/internal/v1/"
CAMPUS_REOPEN = "请从学校中控重新打开"
MAX = 2**53 - 1
STATUS = {
    code: status
    for status, codes in {
        400: "invalid_request state_invalid",
        413: "too_large",
        415: "unsupported_media",
        422: "invalid_field",
        401: "login_required sso_expired campus_session_invalidated bad_signature clock_skew nonce_replayed",
        403: "forbidden origin_denied identity_unbound subject_denied service_denied",
        404: "not_found disabled",
        409: "identity_mismatch idempotency_conflict invalid_transition version_changed handoff_used",
        410: "handoff_expired flow_expired resource_withdrawn",
        429: "rate_limited",
        500: "internal_error",
        502: "upstream_error",
        503: "unavailable",
        504: "upstream_timeout",
    }.items()
    for code in codes.split()
}


class Denied(Exception):
    def __init__(self, code="invalid_field", resume=None, *, message=None):
        self.code, self.status, self.resume = code, STATUS[code], resume
        self.message = message
        super().__init__(code)

    def body(self):
        message = self.message or {
            "identity_unbound": "请先从学校中控打开一次目标应用完成首次确认，之后即可免登互通",
            "campus_session_invalidated": CAMPUS_REOPEN,
            "identity_mismatch": "请确认本人身份。",
            "login_required": "请登录本人账号。",
            "handoff_expired": "链接已过期，请返回原页重新打开。",
            "version_changed": "内容已更新，请返回原页重新选择。",
            "resource_withdrawn": "课件已暂停使用。",
        }.get(self.code, "暂时无法打开，请返回原页。")
        return dict(error=self.code, message=message, resume=self.resume)


def require(ok, code="invalid_field"):
    if not ok:
        raise Denied(code)


def now():
    return time.time_ns() // 1_000_000


def jcs(value):
    return rfc8785.dumps(value).decode()


def sha(data):
    return hashlib.sha256(data.encode() if isinstance(data, str) else data).hexdigest()


def b64(data):
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def opaque():
    return secrets.token_urlsafe(32)


def matches(name, value):
    return isinstance(value, str) and re.fullmatch(DEFS[name]["pattern"], value) is not None


def key_bytes(s):
    require(matches("Opaque", s), "disabled")
    key = base64.urlsafe_b64decode(s + "=")
    require(len(key) == 32 and b64(key) == s, "disabled")
    return key


def prf(key, label, *fields):
    return b64(hmac.digest(key, jcs([label, *fields]).encode(), "sha256"))


def _unique(items):
    result = {}
    for k, v in items:
        require(k not in result, "invalid_request")
        result[k] = v
    return result


def _check_json(v):
    if isinstance(v, str):
        require(
            unicodedata.is_normalized("NFC", v)
            and not re.search(r"[\x00-\x09\x0b-\x1f\x7f-\x9f\ud800-\udfff]", v)
        )
    elif isinstance(v, dict):
        for k, x in v.items():
            _check_json(k)
            _check_json(x)
    elif isinstance(v, list):
        for x in v:
            _check_json(x)
    elif type(v) is int:
        require(abs(v) <= MAX)
    elif isinstance(v, float):
        require(math.isfinite(v))


def parse(data):
    try:
        v = json.loads(data.decode("utf8") if isinstance(data, bytes) else data, object_pairs_hook=_unique)
        _check_json(v)
        return v
    except (ValueError, TypeError, RecursionError) as e:
        raise Denied("invalid_request") from e


def _pattern(validator, pattern, instance, schema):
    if isinstance(instance, str) and not re.fullmatch(pattern, instance):
        from jsonschema import ValidationError

        yield ValidationError("invalid format")


def _string(validator, minimum, instance, schema):
    yield from Draft202012Validator.VALIDATORS["minLength"](validator, minimum, instance, schema)
    if minimum and isinstance(instance, str) and "\n" in instance:
        from jsonschema import ValidationError

        yield ValidationError("unexpected control character")


Strict = validators.extend(
    Draft202012Validator,
    {"pattern": _pattern, "minLength": _string},
    type_checker=Draft202012Validator.TYPE_CHECKER.redefine("integer", lambda _, n: type(n) is int),
)
VALIDATORS = {
    k: Strict({"$defs": DEFS, "$ref": "#/$defs/" + k}, format_checker=FormatChecker()) for k in DEFS
}


def validate(name, v):
    _check_json(v)
    require(VALIDATORS[name].is_valid(v))
    if name in ("IdentityFile", "NodeSeed", "NavStack"):
        require(type(v.get("version", v.get("v"))) is int)
    if name == "Opaque":
        require(b64(base64.urlsafe_b64decode(v + "=")) == v)
    if name == "NavStack":
        for frame in v["frames"]:
            path(frame["path"], True)
            require(
                frame["path"].startswith(
                    {"hsp": "/physics/", "studyagent": "/studyagent/", "edusimu": "/edusimu/"}[
                        frame["source_app"]
                    ]
                )
            )
    if name in ("TrialResult", "NextResult") and v["trial"]:
        trial = v["trial"]
        if v["state"] != "submitted":
            require(trial["outcome"] is None and trial["wrong_id"] is None and not trial["answer"])
        else:
            require(trial["outcome"] is not None)
    if name in ("Create", "Consume", "Open", "Resume", "Navigation", "Flow", "Consumed"):
        for key in ("return_to", "target_path", "path"):
            if v.get(key):
                path(v[key], key == "return_to")
    if name in ("Create", "Open"):
        check_source(v["source"], v["return_to"])
    if name == "Create":
        require(type(v["v"]) is int and v["request_id"] == v["nav_id"])
        require(v["proof_hash"] is None or v["proof_expires_ms"] == v["issued_ms"] + 120000)
        if v["context"]:
            field = "animation_id" if v["source_app"] == APP else "question_id"
            require(v["context"][field] == v["source"][field])
    if name == "Consume":
        require(v["nav_id"] == v["consume_id"])
    if name == "ParameterSchema":
        for param in v.values():
            if param["type"] == "number":
                require(param["min"] <= param["max"])
    return v


def positive(s):
    return bool(re.fullmatch(r"[1-9]\d{0,15}", s, re.ASCII)) and int(s) <= MAX


def path(value, returning=False):
    require(len(value.encode()) <= 1536 and not re.search(r"(?:\\|//|\.\.|[\s\x00-\x1f])", value))
    u = urlsplit(value)
    require(not u.scheme and not u.netloc)
    anchor = u.fragment
    require(
        not anchor
        or (anchor.startswith("msg-") and positive(anchor[4:]))
        or (anchor.startswith("q-") and matches("Id", anchor[2:]))
    )
    pairs = parse_qsl(u.query, keep_blank_values=True)
    args = dict(pairs)
    require(len(args) == len(pairs))
    canonical = (
        u.path
        + ("?" + urlencode(pairs, quote_via=quote) if args else "")
        + ("#" + anchor if anchor else "")
    )
    require(canonical == value)
    if u.path == "/studyagent/student":
        require((not returning and not args) or (set(args) == {"c"} and positive(args["c"])))
    elif u.path.startswith("/edusimu/animations/"):
        require(not args and positive(u.path[20:]))
    elif u.path == "/physics/app":
        if not args:
            return args
        key = next(iter(args))
        val = args[key]
        extra = {k: v for k, v in pairs[1:]}
        if key == "module":
            require(val in ("home", "today", "wrong", "history", "bank", "drill"))
            require(not extra or val in ("bank", "wrong", "drill"))
            require("search" not in extra)
            for k in ("page", "page_size"):
                if k in extra:
                    require(positive(extra[k]))
                    extra[k] = int(extra[k])
            validate("NavFilters", extra)
        else:
            require(key in ("trial", "practice", "start_question") and matches("Id", val))
            require(key != "start_question" or (not returning and not extra))
            require(extra.pop("back", "today") == "today")
            if "queue" in extra:
                queue = extra.pop("queue").split(",")
                require(
                    key == "practice"
                    and len(set(queue)) == len(queue) <= 30
                    and all(matches("Id", i) for i in queue)
                )
            require(not extra)
    else:
        raise Denied()
    return args


def check_source(ref, location):
    args = path(location, True)
    base, _, anchor = location.partition("#")
    if ref["kind"] == "animation":
        require(base == f"/edusimu/animations/{ref['animation_id']}")
    elif ref["kind"] == "chat":
        require(
            args.get("c") == str(ref["conversation_id"])
            and (not anchor or anchor == f"msg-{ref['message_id']}")
        )
    else:
        require(base.split("?")[0] == "/physics/app")
        if ref["kind"] == "trial":
            require(args.get("trial") == ref["trial_id"] or "practice" in args)
        if ref["kind"] == "bank":
            require(args.get("module") in ("bank", "drill") or "practice" in args)
        if ref["kind"] == "wrong":
            require(args.get("module") in ("wrong", "today") or "practice" in args or "trial" in args)


def env(k, default=""):
    name = "INTEGRATION_" + k
    return os.environ.get(name, INTEGRATION_ENV.get(name, default))


def flag(k):
    return env(k + "_ENABLED", "0") == "1"


def origin(s, internal=False):
    try:
        u = urlsplit(s)
        require(
            u.scheme in ("https", "http")
            and u.hostname
            and not u.username
            and not u.password
            and re.fullmatch(r"[a-z0-9.-]+", u.hostname)
            and s == f"{u.scheme}://{u.hostname}" + (f":{u.port}" if u.port else ""),
            "disabled",
        )
        if internal and u.scheme == "http":
            ip = ipaddress.IPv4Address(u.hostname)
            require(
                str(ip) == u.hostname
                and u.port
                and env("ALLOW_INTRANET_HTTP") == "1"
                and s in env("HTTP_ORIGINS").split(",")
                and (
                    ip.is_loopback
                    or any(
                        ip in ipaddress.ip_network(n)
                        for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
                    )
                ),
                "disabled",
            )
        return s
    except ValueError as exc:
        raise Denied("disabled") from exc


def enabled():
    if settings.secret_key == "your-secret-key-change-this-in-production-please":
        return False
    keys = env("USER_KEYS").split(",")
    if not (
        env("ENABLED") == "1"
        and env("ENABLED_SUBJECTS", "physics") == "physics"
        and matches("Id", env("SCHOOL_ID"))
        and (keys == ["*"] or (len(keys) == len(set(keys)) and all(matches("Uuid", k) for k in keys)))
    ):
        return False
    try:
        origin(env("PUBLIC_ORIGIN"))
    except Denied:
        return False
    return all(
        env(k, "0") in ("0", "1")
        for k in (
            "RECOMMENDATIONS_ENABLED",
            "HANDOFF_ENABLED",
            "RECEIPTS_ENABLED",
            "CAMPUS_BRIDGE_ENABLED",
            "ALLOW_INTRANET_HTTP",
        )
    )


def local_key():
    key = env("LOCAL_KEY")
    require(
        key
        not in (
            env("HSP_EDUSIMU_KEY"),
            env("EDUSIMU_STUDYAGENT_KEY"),
            settings.secret_key,
            settings.oidc_client_secret,
        ),
        "disabled",
    )
    return key_bytes(key)


def pair(peer):
    require(peer in ("hsp", "studyagent"), "service_denied")
    k = env("HSP_EDUSIMU_KEY" if peer == "hsp" else "EDUSIMU_STUDYAGENT_KEY")
    require(env("HSP_EDUSIMU_KEY") != env("EDUSIMU_STUDYAGENT_KEY") and k != env("LOCAL_KEY"), "disabled")
    return key_bytes(k)


def signature(key, source, target, ts, nonce, route, body, status=None, response=None):
    direction = hmac.digest(key, f"v1/{source}/{target}".encode(), "sha256")
    fields = [
        source,
        target,
        str(ts),
        nonce,
        "POST" if status is None else "RESPONSE",
        route,
        "" if status is None else str(status),
        sha(body),
    ]
    if status is not None:
        fields.append(sha(response))
    return hmac.digest(direction, "\n".join(fields).encode(), "sha256").hex()


def headers(key, source, target, nonce, route, body, status=None, response=None):
    ts = str(now() // 1000)
    sig = signature(key, source, target, ts, nonce, route, body, status, response)
    return {
        "X-Integration-" + name: v
        for name, v in zip(("From", "To", "Time", "Nonce", "Signature"), (source, target, ts, nonce, sig))
    }


def single(h, k, code="bad_signature"):
    values = h.get_list(k) if hasattr(h, "get_list") else h.getlist(k)
    require(len(values) == 1, code)
    return values[0]


def verify(h, route, body, status=None, response=None, expected=None):
    src, dest, ts, nonce, sig = [
        single(h, "X-Integration-" + k) for k in ("From", "To", "Time", "Nonce", "Signature")
    ]
    require(
        dest == APP
        and src in ("hsp", "studyagent")
        and matches("Opaque", nonce)
        and matches("Hash", sig)
        and re.fullmatch(r"0|[1-9][0-9]{0,15}", ts),
        "bad_signature",
    )
    if expected:
        require(expected == (src, nonce), "bad_signature")
    require(abs(int(ts) - now() // 1000) <= 60, "clock_skew")
    key = pair(src)
    require(
        hmac.compare_digest(sig, signature(key, src, dest, ts, nonce, route, body, status, response)),
        "bad_signature",
    )
    return src, nonce, key


def begin(db, lock="exchange"):
    if db.get_bind().dialect.name == "sqlite":
        db.execute(text("BEGIN IMMEDIATE"))
    else:
        db.execute(
            text("SELECT pg_advisory_xact_lock(:lock)"), {"lock": int(sha("es-v1/" + lock)[:15], 16)}
        )


def sql(db, q, **params):
    return db.execute(text(q), params)


def one(db, q, **params):
    return sql(db, q, **params).mappings().one_or_none()


def remote(peer, action, body, definition):
    route = INTERNAL + action
    base = origin(env(peer.upper() + "_BASE_URL"), True)
    nonce = opaque()
    h = headers(pair(peer), APP, peer, nonce, route, body)
    h.update({"Content-Type": "application/json", "Accept-Encoding": "identity"})
    ca = env("CA_FILE")
    require(not ca or os.path.isabs(ca), "disabled")
    try:
        with httpx.Client(
            timeout=httpx.Timeout(1.5, connect=0.8),
            verify=ca or True,
            trust_env=False,
            follow_redirects=False,
        ) as client:
            with client.stream("POST", base + route, headers=h, content=body) as r:
                require(
                    r.headers.get("content-encoding", "identity") == "identity"
                    and r.headers.get("content-type", "").split(";")[0] == "application/json",
                    "upstream_error",
                )
                data = bytearray()
                for part in r.iter_raw():
                    data.extend(part)
                    require(len(data) <= 65536, "upstream_error")
                verify(r.headers, route, body, r.status_code, bytes(data), (peer, nonce))
                obj = parse(bytes(data))
                if r.status_code == 200:
                    return validate(definition, obj)
                validate("Error", obj)
                require(STATUS[obj["error"]] == r.status_code, "upstream_error")
                error = obj["error"]
    except httpx.TimeoutException as exc:
        raise Denied("upstream_timeout") from exc
    except (httpx.HTTPError, OSError, ValueError, Denied) as exc:
        raise Denied("upstream_error") from exc
    raise Denied(error)
