from datetime import timedelta
from fastapi import APIRouter, Depends, Form, HTTPException, status
from fastapi import Request
from fastapi.security import OAuth2PasswordRequestForm
from fastapi.responses import HTMLResponse, RedirectResponse
import json
import secrets
from html import escape
from urllib.parse import urlparse
from sqlalchemy.orm import Session
from ..auth import (
    get_current_active_user
)
from ..database import get_db, settings
from ..campus_sso import (
    CONFIRM_SECONDS, CampusLoginError, confirm_campus_login, pending_campus_login, prepare_campus_login,
)
from ..models import User
from ..oidc import OidcAuthError, create_login_state, exchange_code_for_claims, issue_local_token_for_claims
from ..schemas import ChangePasswordRequest, Token, UserResponse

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
    if forwarded_prefix:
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


@router.get("/oidc/login")
async def oidc_login():
    return _oidc_redirect()


def _oidc_redirect(*, change_password: bool = False):
    login_state = create_login_state(change_password=change_password)
    response = RedirectResponse(login_state["authorization_url"], status_code=status.HTTP_303_SEE_OTHER)
    response.set_cookie("edusimu_oidc_state", login_state["state"], httponly=True, samesite="lax", max_age=600, path="/")
    response.set_cookie(
        "edusimu_oidc_verifier",
        login_state["code_verifier"],
        httponly=True,
        samesite="lax",
        max_age=600,
        path="/",
    )
    return response


@router.get("/oidc/callback", response_class=HTMLResponse)
async def oidc_callback(code: str, state: str, request: Request, db: Session = Depends(get_db)):
    expected_state = request.cookies.get("edusimu_oidc_state")
    code_verifier = request.cookies.get("edusimu_oidc_verifier")
    if not expected_state or not code_verifier or not secrets.compare_digest(expected_state, state):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid OIDC state")
    try:
        claims, id_token_hint = exchange_code_for_claims(code, code_verifier, include_id_token_hint=True)
        access_token = issue_local_token_for_claims(db, claims)
    except OidcAuthError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc
    home_path = _frontend_home_path(request)
    html = f"""<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>统一认证登录中</title></head>
<body>
<p>统一认证成功，正在进入 edusimu...</p>
<script>
localStorage.setItem("token", {json.dumps(access_token)});
localStorage.setItem("edusimu_id_token_hint", {json.dumps(id_token_hint)});
localStorage.setItem("edusimu_sso", "1");
localStorage.removeItem("edusimu_campus_sso");
location.replace({json.dumps(home_path)});
</script>
</body>
</html>"""
    response = HTMLResponse(html)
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
        f'<title>校园中台登录</title><main><h1>校园中台登录</h1>{content}</main></html>',
        status_code=code,
        headers={
            "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": policy, "X-Frame-Options": "DENY",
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
        response.delete_cookie(_CAMPUS_COOKIE, path=_campus_confirm_path(),
                               secure=request.url.scheme == "https", httponly=True, samesite="lax")
    else:
        response = RedirectResponse(_campus_confirm_path(), status_code=303)
        response.set_cookie(
            _CAMPUS_COOKIE, ticket, max_age=CONFIRM_SECONDS, path=_campus_confirm_path(),
            secure=request.url.scheme == "https", httponly=True, samesite="lax",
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
        f'<p>以 <strong>{escape(pending["name"])}</strong> 的身份进入 EduSimu。</p>'
        '<form method="post">'
        f'<input type="hidden" name="confirmation" value="{escape(ticket, quote=True)}">'
        '<button type="submit">进入 EduSimu</button></form>'
    )


@router.post("/campus/confirm", include_in_schema=False)
def campus_confirm(request: Request, confirmation: str = Form(""), db: Session = Depends(get_db)) -> HTMLResponse:
    ticket = request.cookies.get(_CAMPUS_COOKIE, "")
    if not ticket or not secrets.compare_digest(ticket.encode(), confirmation.encode()):
        return _campus_page("<p>请从校园中台重新打开 EduSimu。</p>", code=403)
    try:
        token = confirm_campus_login(db, ticket)
    except CampusLoginError as exc:
        response = _campus_page(f"<p>{escape(str(exc))}</p>", code=exc.status)
    else:
        nonce = secrets.token_urlsafe(24)
        home = f"{_configured_frontend_prefix()}/home"
        response = _campus_page(
            '<p>正在进入 EduSimu…</p>'
            f'<script nonce="{nonce}">'
            f'localStorage.setItem("token", {json.dumps(token)});'
            'localStorage.removeItem("edusimu_sso");'
            'localStorage.removeItem("edusimu_id_token_hint");'
            'localStorage.setItem("edusimu_campus_sso", "1");'
            f'location.replace({json.dumps(home)});</script>',
            nonce=nonce,
        )
    response.delete_cookie(
        _CAMPUS_COOKIE, path=_campus_confirm_path(), secure=request.url.scheme == "https", httponly=True, samesite="lax",
    )
    return response


@router.post("/logout")
async def logout(current_user: User = Depends(get_current_active_user)):
    return {"message": "登出成功"}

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
