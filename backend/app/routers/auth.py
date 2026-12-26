import json
import secrets
from html import escape
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, Form, HTTPException, Request, status
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.orm import Session

from .. import integration_flow as flow
from ..auth import get_current_active_user, revoke
from ..campus_sso import (
    CONFIRM_SECONDS,
    CampusLoginError,
    confirm_campus_login,
    pending_campus_login,
    prepare_campus_login,
)
from ..database import get_db, settings
from ..integration import clear_login
from ..integration_identity import credentials
from ..integration_protocol import Denied, env, matches, now, parse, require, sql
from ..models import User
from ..oidc import (
    OidcAuthError,
    create_login_state,
    exchange_code_for_claims,
    issue_local_token_for_claims,
    login_nonce,
)
from ..schemas import ChangePasswordRequest, UserResponse

router = APIRouter(prefix="/api/auth", tags=["认证"])
OIDC_CALLBACK_PATH = "/api/auth/oidc/callback"
_CAMPUS_COOKIE = "edusimu_campus_confirmation"


def _configured_frontend_prefix() -> str:
    redirect_path = urlparse(settings.oidc_redirect_uri).path
    if redirect_path.endswith(OIDC_CALLBACK_PATH):
        return _normalize_path_prefix(redirect_path[: -len(OIDC_CALLBACK_PATH)])
    return ""


def _normalize_path_prefix(value: str | None) -> str:
    if not value:
        return ""
    prefix = value.strip()
    if not prefix or prefix == "/":
        return ""
    if not prefix.startswith("/"):
        prefix = f"/{prefix}"
    return prefix.rstrip("/")


def _frontend_home_path(request: Request) -> str:
    forwarded_prefix = _normalize_path_prefix(
        request.headers.get("x-forwarded-prefix") or request.headers.get("x-script-name")
    )
    if forwarded_prefix == "/edusimu":
        return f"{forwarded_prefix}/home"

    redirect_prefix = _configured_frontend_prefix()
    return f"{redirect_prefix}/home" if redirect_prefix else "/home"


@router.post("/login")
async def login(
    form_data: OAuth2PasswordRequestForm = Depends(),
):
    # 本系统已切换为统一认证（SSO）登录，本地账号密码登录停用
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="本系统已切换为统一认证登录，请通过统一平台入口登录",
    )


@router.get("/oidc/change-password")
async def oidc_change_password():
    raise HTTPException(status_code=410, detail="子系统改密已停用，请返回统一目录页修改统一密码")


def _continue(handle):
    return _campus_page(
        "<p>需要确认本人身份才能继续。</p>"
        f'<a href="/edusimu/api/auth/oidc/login?resume={handle}&amp;interactive=1">确认本人身份继续</a>'
        '<p><a href="/edusimu/home">返回首页</a></p>'
    )


def _auth_failure(exc):
    return JSONResponse(exc.body(), status_code=exc.status, headers={"Cache-Control": "no-store"})


@router.get("/oidc/login")
async def oidc_login(
    request: Request,
    resume: str | None = None,
    interactive: str | None = None,
    db: Session = Depends(get_db),
):
    if resume is None and interactive is None:
        return _oidc_redirect()
    try:
        require(
            interactive in (None, "1")
            and len(request.query_params.multi_items()) == (2 if interactive else 1),
            "state_invalid",
        )
        state = flow.start(db, request, resume, interactive == "1")
        return _oidc_redirect(login_state=state) if state else _continue(resume)
    except Denied as exc:
        db.rollback()
        return _auth_failure(exc)


def _oidc_redirect(*, change_password: bool = False, login_state=None):
    login_state = login_state or create_login_state(change_password=change_password)
    response = RedirectResponse(login_state["authorization_url"], status_code=status.HTTP_303_SEE_OTHER)
    for name, key in (("edusimu_oidc_state", "state"), ("edusimu_oidc_verifier", "code_verifier")):
        response.set_cookie(
            name,
            login_state[key],
            httponly=True,
            samesite="lax",
            max_age=600,
            path="/",
            secure=settings.oidc_redirect_uri.startswith("https://"),
        )
    return response


@router.get("/oidc/callback", response_class=HTMLResponse)
async def oidc_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    db: Session = Depends(get_db),
):
    expected_state = request.cookies.get("edusimu_oidc_state")
    code_verifier = request.cookies.get("edusimu_oidc_verifier")
    if (
        not expected_state
        or not code_verifier
        or not state
        or not secrets.compare_digest(expected_state.encode(), state.encode())
    ):
        return _auth_failure(Denied("state_invalid"))
    params = getattr(request, "query_params", {})
    if params and (
        params.get("iss", settings.oidc_issuer) != settings.oidc_issuer
        or len(params.multi_items()) != len(params)
        or set(params)
        - {
            "code",
            "state",
            "error",
            "error_description",
            "error_uri",
            "session_state",
            "iss",
            "kc_action_status",
        }
    ):
        return _auth_failure(Denied("state_invalid"))
    for name in ("edusimu_oidc_state", "edusimu_oidc_verifier"):
        if (
            sum(
                part.strip().split("=")[0] == name
                for raw in request.headers.getlist("cookie")
                for part in raw.split(";")
            )
            > 1
        ):
            return _auth_failure(Denied("state_invalid"))
    recovery = matches("Opaque", state)
    row = None
    try:
        if recovery:
            row, handle = flow.claim(db, request, state, code, error)
            if handle:
                return _continue(handle)
            require(code and error is None, "state_invalid")
            nonce = parse(row.flow_json)["nonce"]
            claims, id_token_hint = exchange_code_for_claims(
                code, code_verifier, include_id_token_hint=True, nonce=nonce
            )
            access_token, home_path = flow.complete(db, row, claims)
        else:
            require(code and error is None, "state_invalid")
            claims, id_token_hint = exchange_code_for_claims(
                code, code_verifier, include_id_token_hint=True, nonce=login_nonce(state, code_verifier)
            )
            access_token = issue_local_token_for_claims(db, claims)
            home_path = _frontend_home_path(request)
    except (OidcAuthError, OSError, ValueError, Denied) as exc:
        db.rollback()
        if row:
            sql(
                db,
                "UPDATE integration_flow SET used_ms=:t WHERE state_hash IS NULL AND resume_hash=:r",
                r=row.resume_hash,
                t=now(),
            )
            db.commit()
        return _auth_failure(exc if isinstance(exc, Denied) else Denied("sso_expired"))
    nonce = secrets.token_urlsafe(24)
    html = f"""<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>统一认证登录中</title></head>
<body>
<p>统一认证成功，正在进入 edusimu...</p>
<script nonce="{nonce}">
try {{ sessionStorage.removeItem("campus_learning_nav_stack") }} catch (_) {{}}
localStorage.removeItem("token");
localStorage.removeItem("edusimu_campus_sso");
localStorage.removeItem("edusimu_logout_pending");
localStorage.setItem("edusimu_id_token_hint", {json.dumps(id_token_hint)});
localStorage.setItem("edusimu_sso", "1");
localStorage.setItem("token", {json.dumps(access_token)});
location.replace({json.dumps(home_path)});
</script>
</body>
</html>"""
    response = HTMLResponse(
        html,
        headers={
            "Content-Security-Policy": f"default-src 'none'; script-src 'nonce-{nonce}'; frame-ancestors 'none'"
        },
    )
    if env("PUBLIC_ORIGIN") and hasattr(request, "scope"):
        clear_login(db, request, response, login=True)
        db.commit()
    else:
        response.delete_cookie("edusimu_oidc_state", path="/")
        response.delete_cookie("edusimu_oidc_verifier", path="/")
    return response


def _campus_page(content: str, *, code: int = 200, nonce: str | None = None) -> HTMLResponse:
    policy = "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    if nonce:
        policy += f"; script-src 'nonce-{nonce}'"
    return HTMLResponse(
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>校园中台登录</title><main><h1>校园中台登录</h1>{content}</main></html>",
        status_code=code,
        headers={
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": policy,
            "X-Frame-Options": "DENY",
        },
    )


def _campus_confirm_path() -> str:
    return f"{_configured_frontend_prefix()}/api/auth/campus/confirm"


@router.get("/campus/prepare", include_in_schema=False, response_model=None)
def campus_prepare(request: Request, db: Session = Depends(get_db)) -> HTMLResponse | RedirectResponse:
    try:
        ticket = prepare_campus_login(db, request.headers.get("X-EduSimu-Campus-Token", ""))
    except CampusLoginError as exc:
        # Even invalid tokens are removed from the address bar before displaying an error.
        error = "unavailable" if exc.status == 503 else "invalid"
        response = RedirectResponse(f"{_campus_confirm_path()}?error={error}", status_code=303)
        response.delete_cookie(
            _CAMPUS_COOKIE,
            path=_campus_confirm_path(),
            secure=request.url.scheme == "https",
            httponly=True,
            samesite="lax",
        )
    else:
        response = RedirectResponse(_campus_confirm_path(), status_code=303)
        response.set_cookie(
            _CAMPUS_COOKIE,
            ticket,
            max_age=CONFIRM_SECONDS,
            path=_campus_confirm_path(),
            secure=request.url.scheme == "https",
            httponly=True,
            samesite="lax",
        )
    response.headers.update({"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    return response


@router.get("/campus/confirm", include_in_schema=False)
def campus_confirmation(request: Request, db: Session = Depends(get_db)) -> HTMLResponse:
    error = request.query_params.get("error")
    if error == "unavailable":
        return _campus_page("<p>校园中台暂不可用，请稍后重试。</p>", code=503)
    ticket = request.cookies.get(_CAMPUS_COOKIE, "")
    pending = pending_campus_login(db, ticket) if ticket and not error else None
    if not pending:
        return _campus_page("<p>身份未匹配或登录已失效，请从校园中台重新打开 EduSimu。</p>", code=401)
    return _campus_page(
        f"<p>以 <strong>{escape(pending['name'])}</strong> 的身份进入 EduSimu。</p>"
        '<form method="post">'
        f'<input type="hidden" name="confirmation" value="{escape(ticket, quote=True)}">'
        '<button type="submit">进入 EduSimu</button></form>'
    )


@router.post("/campus/confirm", include_in_schema=False)
def campus_confirm(
    request: Request, confirmation: str = Form(""), db: Session = Depends(get_db)
) -> HTMLResponse:
    ticket = request.cookies.get(_CAMPUS_COOKIE, "")
    count = sum(
        part.strip().partition("=")[0] == _CAMPUS_COOKIE
        for line in request.headers.getlist("cookie")
        for part in line.split(";")
    )
    if count != 1 or not ticket or not secrets.compare_digest(ticket.encode(), confirmation.encode()):
        return _campus_page("<p>请从校园中台重新打开 EduSimu。</p>", code=403)
    try:
        token = confirm_campus_login(db, ticket)
    except CampusLoginError as exc:
        response = _campus_page(f"<p>{escape(str(exc))}</p>", code=exc.status)
    else:
        nonce = secrets.token_urlsafe(24)
        home = f"{_configured_frontend_prefix()}/home"
        response = _campus_page(
            "<p>正在进入 EduSimu…</p>"
            f'<script nonce="{nonce}">'
            'try { sessionStorage.removeItem("campus_learning_nav_stack") } catch (_) {}'
            'localStorage.removeItem("token");'
            'localStorage.removeItem("edusimu_logout_pending");'
            'localStorage.removeItem("edusimu_sso");'
            'localStorage.removeItem("edusimu_id_token_hint");'
            'localStorage.setItem("edusimu_campus_sso", "1");'
            f'localStorage.setItem("token", {json.dumps(token)});'
            f"location.replace({json.dumps(home)});</script>",
            nonce=nonce,
        )
        clear_login(db, request, response, login=True)
        db.commit()
    response.delete_cookie(
        _CAMPUS_COOKIE,
        path=_campus_confirm_path(),
        secure=request.url.scheme == "https",
        httponly=True,
        samesite="lax",
    )
    return response


@router.post("/logout")
async def logout(request: Request, db: Session = Depends(get_db)):
    if env("PUBLIC_ORIGIN") and request.headers.get("origin") != env("PUBLIC_ORIGIN"):
        return _auth_failure(Denied("origin_denied"))
    response = JSONResponse({"message": "登出成功"})
    revoke(db, credentials(request))
    clear_login(db, request, response)
    response.delete_cookie(_CAMPUS_COOKIE, path=_campus_confirm_path(), httponly=True, samesite="lax")
    db.commit()
    return response


@router.get("/me", response_model=UserResponse)
async def get_me(current_user: User = Depends(get_current_active_user)):
    return current_user


@router.post("/change-password")
async def change_password(
    payload: ChangePasswordRequest,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    raise HTTPException(status_code=409, detail="请通过统一身份平台修改密码")
