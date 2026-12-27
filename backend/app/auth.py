import hmac
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from jose import JWTError, jwt
from passlib.context import CryptContext
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session

from .database import get_db, settings
from .integration_protocol import Denied, sha
from .models import User
from .schemas import TokenData

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")
CAMPUS_EPOCH = "campus_handoff_epoch"


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return pwd_context.verify(plain_password, hashed_password)


def get_password_hash(password: str) -> str:
    return pwd_context.hash(password)


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None):
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(minutes=settings.access_token_expire_minutes)
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, settings.secret_key, algorithm=settings.algorithm)
    return encoded_jwt


def verified_claims(user, channel, subject=None, scid=None, external_id=None):
    return dict(
        sub=user.username,
        role=user.role,
        local_user_id=user.id,
        integration_auth=channel,
        integration_sub=subject,
        issuer=settings.oidc_issuer if channel == "oidc" else None,
        scid=scid,
        external_id=external_id,
        jti=secrets.token_urlsafe(32),
    )


def verified_token(user, channel, subject=None, scid=None, external_id=None, *, campus_epoch=None):
    claims = verified_claims(user, channel, subject, scid, external_id)
    if campus_epoch is not None:
        claims.update(auth_source="campus_sso", ceh=sha(campus_epoch))
    return create_access_token(claims)


def campus_epoch_cookie(request):
    count = sum(
        part.strip().partition("=")[0] == CAMPUS_EPOCH
        for line in request.headers.getlist("cookie")
        for part in line.split(";")
    )
    return request.cookies.get(CAMPUS_EPOCH) if count == 1 else None


def enforce_campus_epoch(db, request, data):
    from .integration import gateway_peer
    from .integration_identity import campus_principal_tag, extract_campus_epoch_tag

    if not data or not (
        data.ceh is not None or data.auth_source == "campus_sso" or data.integration_auth == "campus"
    ):
        return
    if revoked(db, data):
        raise Denied("campus_session_invalidated")
    if not gateway_peer(request):
        return
    epoch = campus_epoch_cookie(request)
    if data.ceh:
        if not epoch:
            raise Denied("campus_session_invalidated")
        mismatch = (
            not data.ceh.isascii()
            or not hmac.compare_digest(sha(epoch), data.ceh)
            or campus_epoch_revoked(db, data.ceh)
        )
    else:
        tag = extract_campus_epoch_tag(epoch)
        mismatch = tag and (
            not data.scid or not data.external_id or tag != campus_principal_tag(data.scid, data.external_id)
        )
    if mismatch:
        # This check runs before endpoint writes. Persist the revocation before the request is rolled back.
        revoke(db, data)
        db.commit()
        raise Denied("campus_session_invalidated")


def _revoked(db, nonce):
    if not nonce or not inspect(db.connection()).has_table("integration_nonce"):
        return False
    return (
        db.execute(
            text("SELECT 1 FROM integration_nonce WHERE caller='edusimu' AND nonce=:nonce"), {"nonce": nonce}
        ).first()
        is not None
    )


def revoked(db, data):
    return _revoked(db, data.jti)


def campus_epoch_revoked(db, digest):
    return _revoked(db, "epoch:" + digest)


def _revoke(db, nonce, expires):
    # edusimu is never an inbound caller. Reserve this namespace for local JWT IDs.
    if nonce and expires and inspect(db.connection()).has_table("integration_nonce"):
        db.execute(
            text(
                "INSERT INTO integration_nonce(caller,nonce,expires_ms) "
                "VALUES('edusimu',:nonce,:expires) ON CONFLICT DO NOTHING"
            ),
            {"nonce": nonce, "expires": expires * 1000},
        )


def revoke(db, data):
    if data:
        _revoke(db, data.jti, data.exp)


def revoke_campus_epoch(db, epoch):
    if epoch:
        expires = datetime.now(timezone.utc) + timedelta(minutes=settings.access_token_expire_minutes)
        _revoke(db, "epoch:" + sha(epoch), int(expires.timestamp()))


def decode_token(token: str) -> Optional[TokenData]:
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=[settings.algorithm])
        username: str = payload.get("sub")
        if username is None:
            return None
        return TokenData(username=username, **payload)
    except (JWTError, ValueError, TypeError):
        return None


async def get_current_user(
    request: Request, token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)
) -> User:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="无法验证凭据",
        headers={"WWW-Authenticate": "Bearer"},
    )
    token_data = decode_token(token)
    if token_data is None:
        raise credentials_exception
    enforce_campus_epoch(db, request, token_data)
    user = db.query(User).filter(User.username == token_data.username).first()
    if (
        user is None
        or (token_data.local_user_id is not None and token_data.local_user_id != user.id)
        or revoked(db, token_data)
    ):
        raise credentials_exception
    if not user.is_active:
        raise HTTPException(status_code=400, detail="用户已被禁用")
    return user


async def get_current_active_user(current_user: User = Depends(get_current_user)) -> User:
    if not current_user.is_active:
        raise HTTPException(status_code=400, detail="用户已被禁用")
    return current_user


def require_role(required_roles: list):
    async def role_checker(current_user: User = Depends(get_current_active_user)):
        if current_user.role not in required_roles:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")
        return current_user

    return role_checker
