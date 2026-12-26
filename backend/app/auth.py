import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from jose import JWTError, jwt
from passlib.context import CryptContext
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session

from .database import get_db, settings
from .models import User
from .schemas import TokenData

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")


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


def verified_token(user, channel, subject=None, scid=None, external_id=None):
    return create_access_token(verified_claims(user, channel, subject, scid, external_id))


def revoked(db, data):
    if not data.jti or not inspect(db.connection()).has_table("integration_nonce"):
        return False
    return (
        db.execute(
            text("SELECT 1 FROM integration_nonce WHERE caller='edusimu' AND nonce=:jti"), {"jti": data.jti}
        ).first()
        is not None
    )


def revoke(db, data):
    # edusimu is never an inbound caller. Reserve this namespace for local JWT IDs.
    if data and data.jti and data.exp and inspect(db.connection()).has_table("integration_nonce"):
        db.execute(
            text(
                "INSERT INTO integration_nonce(caller,nonce,expires_ms) "
                "VALUES('edusimu',:jti,:expires) ON CONFLICT DO NOTHING"
            ),
            {"jti": data.jti, "expires": data.exp * 1000},
        )


def decode_token(token: str) -> Optional[TokenData]:
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=[settings.algorithm])
        username: str = payload.get("sub")
        if username is None:
            return None
        return TokenData(username=username, **payload)
    except (JWTError, ValueError, TypeError):
        return None


async def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)) -> User:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="无法验证凭据",
        headers={"WWW-Authenticate": "Bearer"},
    )
    token_data = decode_token(token)
    if token_data is None:
        raise credentials_exception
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
