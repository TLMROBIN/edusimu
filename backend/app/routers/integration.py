"""Exact browser and point-to-point endpoints. Never let framework validation echo inputs."""

import asyncio
import logging
import re
from contextlib import suppress

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from .. import integration as service
from ..auth import enforce_campus_epoch
from ..database import SessionLocal, get_db
from ..integration_identity import credentials, current, resolve
from ..integration_protocol import (
    INTERNAL,
    Denied,
    enabled,
    env,
    flag,
    headers,
    jcs,
    matches,
    now,
    parse,
    require,
    single,
    sql,
    validate,
    verify,
)
from ..integration_resources import Catalogue, context, feed, scan, search

router = APIRouter(prefix="/api/integration/v1", include_in_schema=False)
internal = APIRouter(prefix=INTERNAL.rstrip("/"), include_in_schema=False)
SECURITY = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
}


def reply(data, status=200, extra=None):
    return Response(
        jcs(data), status_code=status, media_type="application/json", headers={**SECURITY, **(extra or {})}
    )


async def read(request, limit):
    require(
        single(request.headers, "content-type", "unsupported_media").lower() == "application/json",
        "unsupported_media",
    )
    require(request.headers.getlist("content-encoding") in ([], ["identity"]), "unsupported_media")
    data = bytearray()
    async for chunk in request.stream():
        require(len(data) + len(chunk) <= limit, "too_large")
        data.extend(chunk)
    return bytes(data)


def exact(request):
    return (
        not request.scope["query_string"]
        and request.scope.get("raw_path") == request.scope["path"].encode()
    )


def browser(db, request, action, raw):
    response = Response()
    data = None
    try:
        enforce_campus_epoch(db, request, credentials(request))
        if action == "config":
            result = validate("Config", service.config(db, request))
        elif action == "navigation":
            nav = request.path_params["nav_id"]
            require(matches("Uuid", nav))
            result = validate("Navigation", service.navigation(db, request, nav))
        else:
            require(enabled() or action in ("resume", "consume"), "disabled")
            data = parse(raw)
            if action == "preference":
                p = current(db, request)
                result = validate("Preference", data)
                sql(
                    db,
                    """INSERT INTO integration_preference(user_key,auto_expand) VALUES(:u,:a)
                   ON CONFLICT(user_key) DO UPDATE SET auto_expand=excluded.auto_expand""",
                    u=p.key,
                    a=int(data["auto_expand"]),
                )
                db.commit()
            elif action == "resume":
                result = validate(
                    "Resumed", service.resume(db, request, response, validate("Resume", data))
                )
            elif action == "recommendations":
                result = validate("Cards", service.recommend(db, request, validate("Recommend", data)))
            elif action == "open":
                result = validate(
                    "Opened", service.open_link(db, request, response, validate("Open", data))
                )
            else:
                result = validate(
                    "Consumed",
                    service.consume(
                        db, request, response, request.path_params["handoff_id"], validate("Consume", data)
                    ),
                )
        out = reply(result)
    except Denied as exc:
        db.rollback()
        if action == "consume" and exc.code in (
            "handoff_expired",
            "handoff_used",
            "version_changed",
            "resource_withdrawn",
            "subject_denied",
            "identity_unbound",
        ):
            if isinstance(data, dict) and matches("Uuid", data.get("nav_id")):
                service.cookie(response, service.PROOF + data["nav_id"])
        out = reply(exc.body(), exc.status)
    except Exception as exc:
        logging.error("Integration request failed (%s)", type(exc).__name__)
        db.rollback()
        return reply(Denied("internal_error").body(), 500)
    out.raw_headers.extend((k, v) for k, v in response.raw_headers if k == b"set-cookie")
    return out


@router.get("/config", name="config")
@router.put("/preference", name="preference")
@router.post("/resume", name="resume")
@router.post("/recommendations", name="recommendations")
@router.post("/open", name="open")
@router.post("/handoffs/{handoff_id}/consume", name="consume")
@router.get("/navigation/{nav_id}", name="navigation")
async def web(request: Request, db=Depends(get_db)):
    try:
        require(exact(request), "invalid_request")
        require(single(request.headers, "x-campus-request", "origin_denied") == "1", "origin_denied")
        if request.method != "GET" or "origin" in request.headers:
            require(
                single(request.headers, "origin", "origin_denied") == env("PUBLIC_ORIGIN")
                and env("PUBLIC_ORIGIN"),
                "origin_denied",
            )
        if request.method == "GET":
            async for chunk in request.stream():
                require(not chunk, "invalid_request")
            raw = None
        else:
            raw = await read(request, 65536)
        return await run_in_threadpool(browser, db, request, request.scope["route"].name, raw)
    except Denied as exc:
        return reply(exc.body(), exc.status)


def dispatch(db, action, src, raw):
    require(enabled(), "disabled")
    data = parse(raw)
    if action == "handoffs":
        return service.create_ticket(db, src, validate("Create", data), raw)
    if action == "contexts/check":
        require(src == "studyagent", "service_denied")
        validate("Check", data)
        ref = validate("ESRef", data["source"])
        p = resolve(db, data["identity"])
        item = Catalogue(db).get(ref["animation_id"], data["version"])
        context(db, p.user.id, item, ref, {})
        return {"allowed": True}
    require(flag("RECOMMENDATIONS"), "disabled")
    validate("Search" if action == "animations/search" else "FeedRequest", data)
    require(data["school_id"] == env("SCHOOL_ID"), "service_denied")
    if action == "animations/search":
        return search(db, data, src)
    require(src == "studyagent", "service_denied")
    return feed(db, data)


def signed(db, route, raw, src, nonce, key):
    try:
        t = now()
        sql(db, "DELETE FROM integration_nonce WHERE expires_ms<=:t", t=t)
        inserted = sql(
            db,
            """INSERT INTO integration_nonce(caller,nonce,expires_ms)
            VALUES(:src,:nonce,:exp) ON CONFLICT DO NOTHING""",
            src=src,
            nonce=nonce,
            exp=t + 121000,
        )
        db.commit()
        require(inserted.rowcount == 1, "nonce_replayed")
        out = reply(dispatch(db, route[len(INTERNAL) :], src, raw))
    except Denied as exc:
        db.rollback()
        out = reply(exc.body(), exc.status)
    except Exception as exc:
        logging.error("Integration request failed (%s)", type(exc).__name__)
        db.rollback()
        out = reply(Denied("internal_error").body(), 500)
    out.headers.update(headers(key, "edusimu", src, nonce, route, raw, out.status_code, out.body))
    return out


@internal.post("/handoffs")
@internal.post("/animations/search")
@internal.post("/animations/feed")
@internal.post("/contexts/check")
async def receive(request: Request, db=Depends(get_db)):
    try:
        require(
            request.client
            and request.client.host in ("127.0.0.1", "::1")
            and exact(request)
            and not any(
                k in request.headers
                for k in (
                    "cookie",
                    "authorization",
                    "forwarded",
                    "x-forwarded-for",
                    "x-forwarded-prefix",
                    "x-real-ip",
                    "origin",
                    "x-agent-api-key",
                    "x-edusimu-campus-token",
                )
            ),
            "not_found",
        )
        path = request.scope["path"]
        raw = await read(request, 8388608 if path == INTERNAL + "handoffs" else 65536)
        fields = verify(request.headers, path, raw)
        return await run_in_threadpool(signed, db, path, raw, *fields)
    except Denied as exc:
        return reply(exc.body(), exc.status)


def maintain():
    with SessionLocal() as db:
        service.cleanup(db)
        db.commit()
        if enabled() and flag("RECOMMENDATIONS"):
            scan(db)


async def maintenance_loop():
    while True:
        try:
            await run_in_threadpool(maintain)
        except Exception:
            logging.error("Integration maintenance failed")
        await asyncio.sleep(60)


async def stop(task):
    if task:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


class Boundary:
    """Reject internal aliases before Starlette can normalize or redirect the route."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope["path"]
        is_internal = re.match(r"^/(?:studyagent/|physics/|edusimu/)?api/internal(?:/|$)", path, re.I)
        if re.match(r"^/(?:edusimu/)?api/integration/v1/", path) and path.endswith("/"):
            return await reply(Denied("not_found").body(), 404)(scope, receive, send)
        if is_internal and (
            scope["method"] != "POST"
            or path
            not in {
                INTERNAL + "handoffs",
                INTERNAL + "animations/feed",
                INTERNAL + "animations/search",
                INTERNAL + "contexts/check",
            }
        ):
            return await reply(Denied("not_found").body(), 404)(scope, receive, send)

        async def secure(message):
            if message["type"] == "http.response.start":
                from starlette.datastructures import MutableHeaders

                h = MutableHeaders(scope=message)
                if "/api/integration/" in path or "/api/auth/" in path or is_internal:
                    h.update(SECURITY)
                    for key in ("access-control-allow-origin", "access-control-allow-credentials"):
                        if key in h and "/api/auth/" not in path:
                            del h[key]
                if path.startswith("/uploads/") or re.fullmatch(r"/api/animations/\d+/file", path):
                    from pathlib import Path

                    from ..database import settings
                    from ..integration_resources import trusted_path

                    file = Path(settings.upload_dir) / path.removeprefix("/uploads/")
                    if not path.startswith("/uploads/") or not trusted_path(file):
                        h["Content-Security-Policy"] = (
                            "sandbox allow-scripts allow-pointer-lock allow-downloads; base-uri 'none'; form-action 'none'"
                        )
                    h["X-Content-Type-Options"] = "nosniff"
                    h["Referrer-Policy"] = "no-referrer"
            await send(message)

        await self.app(scope, receive, secure)
