from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import Column, DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy.sql import func

from ..auth import get_current_active_user
from ..database import Base, get_db
from ..models import User

DEFAULT_NOTICE_VERSION = "v1"
VERSION_PATTERN = r"^[A-Za-z0-9._-]{1,32}$"


class UserWelcomeAck(Base):
    """记录每位用户已确认查看的首次登录平台引导版本。"""

    __tablename__ = "user_welcome_acks"
    __table_args__ = (
        UniqueConstraint("user_id", "notice_version", name="uq_user_welcome_ack_user_version"),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    notice_version = Column(String(32), nullable=False, default=DEFAULT_NOTICE_VERSION, index=True)
    acknowledged_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())


class WelcomeStatusResponse(BaseModel):
    version: str
    acknowledged: bool
    acknowledged_at: Optional[datetime] = None


class WelcomeAckRequest(BaseModel):
    version: str = Field(DEFAULT_NOTICE_VERSION, pattern=VERSION_PATTERN)


router = APIRouter(prefix="/api/welcome", tags=["平台引导"])


def _get_ack_record(db: Session, user_id: int, version: str) -> Optional[UserWelcomeAck]:
    return (
        db.query(UserWelcomeAck)
        .filter(
            UserWelcomeAck.user_id == user_id,
            UserWelcomeAck.notice_version == version,
        )
        .first()
    )


@router.get("/status", response_model=WelcomeStatusResponse)
async def get_welcome_status(
    version: str = Query(DEFAULT_NOTICE_VERSION, pattern=VERSION_PATTERN),
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    record = _get_ack_record(db, current_user.id, version)
    return WelcomeStatusResponse(
        version=version,
        acknowledged=record is not None,
        acknowledged_at=record.acknowledged_at if record is not None else None,
    )


@router.post("/ack", response_model=WelcomeStatusResponse)
async def acknowledge_welcome(
    payload: Optional[WelcomeAckRequest] = None,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    version = payload.version if payload is not None else DEFAULT_NOTICE_VERSION
    record = _get_ack_record(db, current_user.id, version)
    if record is None:
        record = UserWelcomeAck(user_id=current_user.id, notice_version=version)
        db.add(record)
        try:
            db.commit()
            db.refresh(record)
        except IntegrityError:
            db.rollback()
            record = _get_ack_record(db, current_user.id, version)
            if record is None:
                raise
    return WelcomeStatusResponse(
        version=record.notice_version,
        acknowledged=True,
        acknowledged_at=record.acknowledged_at,
    )
