import hashlib
import hmac
import math
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Annotated, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from sqlalchemy import case, func, or_
from sqlalchemy.orm import Session, joinedload

from ..auth import revoked, decode_token, enforce_campus_epoch, get_current_active_user, require_role
from ..database import get_db, settings
from ..models import AgentApiKey, Animation, AnimationFeedback, Subject, User
from ..schemas import (
    AgentApiKeyCreate,
    AgentApiKeyCreatedResponse,
    AgentApiKeyResponse,
    AgentApiKeyUpdate,
    AgentFeedbackCoursewareSummaryItem,
    AgentFeedbackSummaryResponse,
    AnimationFeedbackCreate,
    AnimationFeedbackItem,
    AnimationFeedbackListResponse,
    AnimationFeedbackUpdate,
    FeedbackAnimationMeta,
    FeedbackCategory,
    FeedbackStatus,
    FeedbackStatusSummary,
    FeedbackSubmitterMeta,
)
from .animations import build_file_url, build_textbook_path, ensure_animation_access

router = APIRouter(prefix="/api/feedback", tags=["课件意见反馈"])
agent_router = APIRouter(prefix="/api/agent", tags=["AI Agent 反馈接口"])

FEEDBACK_COOLDOWN = timedelta(seconds=15)

CATEGORY_LABELS: Dict[str, str] = {
    "bug": "使用问题",
    "content": "内容纠错",
    "suggestion": "改进建议",
    "other": "其他",
}

STATUS_LABELS: Dict[str, str] = {
    "open": "待处理",
    "in_progress": "处理中",
    "resolved": "已解决",
    "closed": "已关闭",
}

ALLOWED_STATUSES = tuple(STATUS_LABELS.keys())


@dataclass
class AgentPrincipal:
    auth_type: str
    scope: str
    key_record: Optional[AgentApiKey] = None
    user: Optional[User] = None


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def as_utc(value: Optional[datetime]) -> Optional[datetime]:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def normalize_db_datetime(db: Session, value: datetime) -> datetime:
    utc_value = as_utc(value)
    if db.bind is not None and db.bind.dialect.name == "sqlite":
        return utc_value.replace(tzinfo=None)
    return utc_value


def display_name(user: Optional[User], fallback: str = "未知用户") -> str:
    if not user:
        return fallback
    return user.real_name or user.username


def hash_agent_key(raw_key: str) -> str:
    return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()


def serialize_animation_meta(animation: Animation) -> FeedbackAnimationMeta:
    subject = animation.subject
    return FeedbackAnimationMeta(
        id=animation.id,
        title=animation.title,
        subject_id=animation.subject_id,
        subject_name=subject.display_name if subject else None,
        subject_slug=subject.name if subject else None,
        textbook_path=build_textbook_path(animation.textbook_node),
        author=animation.author,
        created_by=animation.created_by,
        file_path=animation.file_path,
        file_url=build_file_url(animation.file_path),
        source_type=animation.source_type or "original",
        is_published=bool(animation.is_published),
    )


def serialize_feedback_list(db: Session, rows: List[AnimationFeedback]) -> List[AnimationFeedbackItem]:
    if not rows:
        return []
    user_ids = {row.user_id for row in rows}
    user_ids.update(row.replied_by for row in rows if row.replied_by)
    users_by_id: Dict[int, User] = {
        user.id: user
        for user in db.query(User).filter(User.id.in_(user_ids)).all()
    } if user_ids else {}

    animation_ids = {row.animation_id for row in rows}
    animations_by_id: Dict[int, Animation] = {
        anim.id: anim
        for anim in db.query(Animation)
        .options(joinedload(Animation.subject), joinedload(Animation.textbook_node))
        .filter(Animation.id.in_(animation_ids))
        .all()
    } if animation_ids else {}

    items: List[AnimationFeedbackItem] = []
    for row in rows:
        anim = animations_by_id.get(row.animation_id)
        if not anim:
            continue
        submitter = users_by_id.get(row.user_id)
        replier = users_by_id.get(row.replied_by) if row.replied_by else None
        if row.replied_by:
            replied_by_name = display_name(replier, "已删除用户")
        elif row.reply or row.replied_at:
            replied_by_name = "AI Agent"
        else:
            replied_by_name = None

        items.append(
            AnimationFeedbackItem(
                id=row.id,
                animation_id=row.animation_id,
                category=row.category,
                category_label=CATEGORY_LABELS.get(row.category, row.category),
                status=row.status,
                status_label=STATUS_LABELS.get(row.status, row.status),
                content=row.content,
                device_info=row.device_info,
                reply=row.reply,
                replied_by=row.replied_by,
                replied_by_name=replied_by_name,
                replied_at=as_utc(row.replied_at),
                created_at=as_utc(row.created_at),
                updated_at=as_utc(row.updated_at or row.created_at),
                animation=serialize_animation_meta(anim),
                submitter=FeedbackSubmitterMeta(
                    id=submitter.id if submitter else row.user_id,
                    role=submitter.role if submitter else "unknown",
                    display_name=display_name(submitter, "已删除用户"),
                    username=submitter.username if submitter else "",
                    grade_level=submitter.grade_level if submitter else None,
                    class_name=submitter.class_name if submitter else None,
                ),
            )
        )
    return items


def serialize_feedback_item(db: Session, row: AnimationFeedback) -> AnimationFeedbackItem:
    return serialize_feedback_list(db, [row])[0]


def compute_status_summary(query) -> FeedbackStatusSummary:
    grouped = (
        query.order_by(None)
        .with_entities(AnimationFeedback.status, func.count(AnimationFeedback.id))
        .group_by(AnimationFeedback.status)
        .all()
    )
    counts = {status_name: int(count or 0) for status_name, count in grouped}
    total = sum(counts.values())
    return FeedbackStatusSummary(
        total=total,
        open=counts.get("open", 0),
        in_progress=counts.get("in_progress", 0),
        resolved=counts.get("resolved", 0),
        closed=counts.get("closed", 0),
    )


def apply_feedback_patch(
    db: Session,
    row: AnimationFeedback,
    payload: AnimationFeedbackUpdate,
    actor_user: Optional[User],
) -> AnimationFeedbackItem:
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=400, detail="没有需要更新的内容")

    now = utc_now()
    if "status" in changes:
        if payload.status is None:
            raise HTTPException(status_code=400, detail="状态不能为空")
        row.status = payload.status
    if "reply" in changes:
        reply_text = (payload.reply or "").strip()
        if reply_text:
            row.reply = reply_text
            row.replied_by = actor_user.id if actor_user else None
            row.replied_at = now
        else:
            row.reply = None
            row.replied_by = None
            row.replied_at = None
    row.updated_at = now
    db.commit()
    db.refresh(row)
    return serialize_feedback_item(db, row)


def serialize_agent_key(record: AgentApiKey, users_by_id: Dict[int, User]) -> AgentApiKeyResponse:
    creator = users_by_id.get(record.created_by) if record.created_by else None
    return AgentApiKeyResponse(
        id=record.id,
        name=record.name,
        key_prefix=record.key_prefix,
        scope=record.scope,
        is_active=bool(record.is_active),
        created_by=record.created_by,
        created_by_name=display_name(creator, None) if creator else None,
        last_used_at=as_utc(record.last_used_at),
        created_at=as_utc(record.created_at),
    )


def extract_bearer_or_key(x_agent_api_key: Optional[str], authorization: Optional[str]) -> Optional[str]:
    if x_agent_api_key and x_agent_api_key.strip():
        return x_agent_api_key.strip()
    if authorization:
        raw = authorization.strip()
        if raw[:7].lower() == "bearer " and raw[7:].strip():
            return raw[7:].strip()
    return None


async def authenticate_agent(
    request: Request = None,
    x_agent_api_key: Optional[str] = Header(default=None, alias="X-Agent-Api-Key"),
    authorization: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
) -> AgentPrincipal:
    token = extract_bearer_or_key(x_agent_api_key, authorization)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="缺少 Agent API Key（请通过 X-Agent-Api-Key 或 Authorization: Bearer 请求头传递）",
        )

    key_record = db.query(AgentApiKey).filter(AgentApiKey.key_hash == hash_agent_key(token)).first()
    if key_record:
        if not key_record.is_active:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="无效或已停用的 Agent API Key",
            )
        key_record.last_used_at = utc_now()
        db.commit()
        db.refresh(key_record)
        return AgentPrincipal(auth_type="db_key", scope=key_record.scope, key_record=key_record)

    configured_key = (settings.agent_api_key or "").strip()
    if configured_key and hmac.compare_digest(token, configured_key):
        return AgentPrincipal(auth_type="env_key", scope="feedback:read")

    token_data = decode_token(token)
    if token_data and token_data.username:
        if request is not None:
            enforce_campus_epoch(db, request, token_data)
        admin_user = (
            db.query(User)
            .filter(
                User.username == token_data.username,
                User.is_active.is_(True),
                User.role == "admin",
            )
            .first()
        )
        if admin_user and token_data.local_user_id in (None, admin_user.id) and not revoked(db, token_data):
            return AgentPrincipal(auth_type="admin_jwt", scope="feedback:write", user=admin_user)

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="无效或已停用的 Agent API Key",
    )


@router.post("/animations/{animation_id}", response_model=AnimationFeedbackItem, status_code=status.HTTP_201_CREATED)
async def create_animation_feedback(
    animation_id: int,
    payload: AnimationFeedbackCreate,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    animation = (
        db.query(Animation)
        .options(joinedload(Animation.subject), joinedload(Animation.textbook_node))
        .filter(Animation.id == animation_id)
        .first()
    )
    if not animation:
        raise HTTPException(status_code=404, detail="动画不存在")
    ensure_animation_access(animation, current_user)

    now = utc_now()
    if current_user.role == "student":
        latest = (
            db.query(AnimationFeedback)
            .filter(
                AnimationFeedback.animation_id == animation_id,
                AnimationFeedback.user_id == current_user.id,
            )
            .order_by(AnimationFeedback.created_at.desc(), AnimationFeedback.id.desc())
            .first()
        )
        if latest:
            elapsed = (now - as_utc(latest.created_at)).total_seconds()
            if elapsed < FEEDBACK_COOLDOWN.total_seconds():
                retry_after = max(1, math.ceil(FEEDBACK_COOLDOWN.total_seconds() - elapsed))
                raise HTTPException(
                    status_code=429,
                    detail=f"反馈提交间隔为 15 秒，请 {retry_after} 秒后再试",
                    headers={"Retry-After": str(retry_after)},
                )

    row = AnimationFeedback(
        animation_id=animation_id,
        user_id=current_user.id,
        category=payload.category,
        content=payload.content,
        device_info=payload.device_info,
        status="open",
        created_at=now,
        updated_at=now,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return serialize_feedback_item(db, row)


@router.get("/animations/{animation_id}", response_model=AnimationFeedbackListResponse)
async def list_animation_feedback(
    animation_id: int,
    status_filter: Optional[FeedbackStatus] = Query(None, alias="status"),
    category: Optional[FeedbackCategory] = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=50),
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    animation = db.query(Animation).filter(Animation.id == animation_id).first()
    if not animation:
        raise HTTPException(status_code=404, detail="动画不存在")
    ensure_animation_access(animation, current_user)

    can_manage = current_user.role == "admin" or (
        current_user.role == "teacher" and animation.created_by == current_user.id
    )

    base_query = db.query(AnimationFeedback).filter(AnimationFeedback.animation_id == animation_id)
    if not can_manage:
        base_query = base_query.filter(AnimationFeedback.user_id == current_user.id)

    summary = compute_status_summary(base_query)

    filtered_query = base_query
    if status_filter:
        filtered_query = filtered_query.filter(AnimationFeedback.status == status_filter)
    if category:
        filtered_query = filtered_query.filter(AnimationFeedback.category == category)

    total = filtered_query.count()
    rows = (
        filtered_query
        .order_by(AnimationFeedback.created_at.desc(), AnimationFeedback.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    return AnimationFeedbackListResponse(
        items=serialize_feedback_list(db, rows),
        total=total,
        page=page,
        page_size=page_size,
        has_more=(page * page_size) < total,
        can_manage=can_manage,
        summary=summary,
    )


@router.get("/manage", response_model=AnimationFeedbackListResponse)
async def list_manage_feedback(
    animation_id: Optional[int] = Query(None, ge=1),
    subject_id: Optional[int] = Query(None, ge=1),
    status_filter: Optional[FeedbackStatus] = Query(None, alias="status"),
    category: Optional[FeedbackCategory] = None,
    q: Optional[str] = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_role(["teacher", "admin"])),
    db: Session = Depends(get_db),
):
    if current_user.role == "teacher" and animation_id is not None:
        animation = db.query(Animation).filter(Animation.id == animation_id).first()
        if not animation:
            raise HTTPException(status_code=404, detail="动画不存在")
        if animation.created_by != current_user.id:
            raise HTTPException(status_code=403, detail="只能查看自己提交的课件的反馈意见")

    base_query = (
        db.query(AnimationFeedback)
        .join(Animation, AnimationFeedback.animation_id == Animation.id)
        .join(User, AnimationFeedback.user_id == User.id)
    )
    if current_user.role == "teacher":
        base_query = base_query.filter(Animation.created_by == current_user.id)
    if animation_id is not None:
        base_query = base_query.filter(AnimationFeedback.animation_id == animation_id)
    if subject_id is not None:
        base_query = base_query.filter(Animation.subject_id == subject_id)

    summary = compute_status_summary(base_query)

    filtered_query = base_query
    if status_filter:
        filtered_query = filtered_query.filter(AnimationFeedback.status == status_filter)
    if category:
        filtered_query = filtered_query.filter(AnimationFeedback.category == category)
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        filtered_query = filtered_query.filter(
            or_(
                AnimationFeedback.content.ilike(pattern),
                AnimationFeedback.reply.ilike(pattern),
                Animation.title.ilike(pattern),
                User.real_name.ilike(pattern),
                User.username.ilike(pattern),
                User.class_name.ilike(pattern),
            )
        )

    total = filtered_query.count()
    rows = (
        filtered_query
        .order_by(AnimationFeedback.created_at.desc(), AnimationFeedback.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    return AnimationFeedbackListResponse(
        items=serialize_feedback_list(db, rows),
        total=total,
        page=page,
        page_size=page_size,
        has_more=(page * page_size) < total,
        can_manage=True,
        summary=summary,
    )


@router.get("/agent-keys", response_model=List[AgentApiKeyResponse])
async def list_agent_keys(
    current_user: User = Depends(require_role(["admin"])),
    db: Session = Depends(get_db),
):
    records = db.query(AgentApiKey).order_by(AgentApiKey.created_at.desc(), AgentApiKey.id.desc()).all()
    user_ids = {record.created_by for record in records if record.created_by}
    users_by_id = {
        user.id: user
        for user in db.query(User).filter(User.id.in_(user_ids)).all()
    } if user_ids else {}
    return [serialize_agent_key(record, users_by_id) for record in records]


@router.post("/agent-keys", response_model=AgentApiKeyCreatedResponse, status_code=status.HTTP_201_CREATED)
async def create_agent_key(
    payload: AgentApiKeyCreate,
    current_user: User = Depends(require_role(["admin"])),
    db: Session = Depends(get_db),
):
    raw_key = f"edusimu_agent_{secrets.token_urlsafe(24)}"
    record = AgentApiKey(
        name=payload.name,
        key_prefix=raw_key[:20],
        key_hash=hash_agent_key(raw_key),
        scope=payload.scope,
        is_active=True,
        created_by=current_user.id,
        created_at=utc_now(),
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    base = serialize_agent_key(record, {current_user.id: current_user})
    return AgentApiKeyCreatedResponse(**base.model_dump(), api_key=raw_key)


@router.patch("/agent-keys/{key_id}", response_model=AgentApiKeyResponse)
async def update_agent_key(
    key_id: int,
    payload: AgentApiKeyUpdate,
    current_user: User = Depends(require_role(["admin"])),
    db: Session = Depends(get_db),
):
    record = db.query(AgentApiKey).filter(AgentApiKey.id == key_id).first()
    if not record:
        raise HTTPException(status_code=404, detail="密钥不存在")

    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=400, detail="没有需要更新的内容")

    if "name" in changes:
        if payload.name is None:
            raise HTTPException(status_code=400, detail="密钥名称不能为空")
        record.name = payload.name
    if "scope" in changes:
        if payload.scope is None:
            raise HTTPException(status_code=400, detail="权限范围不能为空")
        record.scope = payload.scope
    if "is_active" in changes:
        if payload.is_active is None:
            raise HTTPException(status_code=400, detail="启用状态不能为空")
        record.is_active = payload.is_active

    db.commit()
    db.refresh(record)
    users_by_id = {}
    if record.created_by:
        creator = db.query(User).filter(User.id == record.created_by).first()
        if creator:
            users_by_id[creator.id] = creator
    return serialize_agent_key(record, users_by_id)


@router.delete("/agent-keys/{key_id}")
async def delete_agent_key(
    key_id: int,
    current_user: User = Depends(require_role(["admin"])),
    db: Session = Depends(get_db),
):
    record = db.query(AgentApiKey).filter(AgentApiKey.id == key_id).first()
    if not record:
        raise HTTPException(status_code=404, detail="密钥不存在")
    db.delete(record)
    db.commit()
    return {"message": "密钥已删除"}


@router.patch("/{feedback_id}", response_model=AnimationFeedbackItem)
async def update_animation_feedback(
    feedback_id: int,
    payload: AnimationFeedbackUpdate,
    current_user: User = Depends(require_role(["teacher", "admin"])),
    db: Session = Depends(get_db),
):
    row = db.query(AnimationFeedback).filter(AnimationFeedback.id == feedback_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="反馈记录不存在")
    animation = db.query(Animation).filter(Animation.id == row.animation_id).first()
    if current_user.role == "teacher" and (not animation or animation.created_by != current_user.id):
        raise HTTPException(status_code=403, detail="只能处理自己提交的课件的反馈意见")
    return apply_feedback_patch(db, row, payload, actor_user=current_user)


@router.delete("/{feedback_id}")
async def delete_animation_feedback(
    feedback_id: int,
    current_user: User = Depends(require_role(["admin"])),
    db: Session = Depends(get_db),
):
    row = db.query(AnimationFeedback).filter(AnimationFeedback.id == feedback_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="反馈记录不存在")
    db.delete(row)
    db.commit()
    return {"message": "反馈已删除"}


def filter_agent_courseware(
    query,
    animation_id: Optional[int] = None,
    subject_id: Optional[int] = None,
    subject_name: Optional[str] = None,
    creator_id: Optional[int] = None,
):
    if animation_id is not None:
        query = query.filter(Animation.id == animation_id)
    if subject_id is not None:
        query = query.filter(Animation.subject_id == subject_id)
    if subject_name and subject_name.strip():
        needle = subject_name.strip()
        query = query.filter(or_(Subject.name == needle, Subject.display_name == needle))
    if creator_id is not None:
        query = query.filter(Animation.created_by == creator_id)
    return query


@agent_router.get("/feedback", response_model=AnimationFeedbackListResponse)
async def agent_list_feedback(
    animation_id: Optional[int] = Query(None, ge=1),
    subject_id: Optional[int] = Query(None, ge=1),
    subject_name: Optional[str] = None,
    creator_id: Optional[int] = Query(None, ge=1),
    status_filter: Optional[str] = Query(None, alias="status"),
    category: Optional[FeedbackCategory] = None,
    since: Optional[datetime] = None,
    created_since: Optional[datetime] = None,
    q: Optional[str] = None,
    sort: Literal["latest", "oldest"] = "latest",
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    principal: AgentPrincipal = Depends(authenticate_agent),
    db: Session = Depends(get_db),
):
    base_query = filter_agent_courseware(
        db.query(AnimationFeedback)
        .join(Animation, AnimationFeedback.animation_id == Animation.id)
        .outerjoin(Subject, Animation.subject_id == Subject.id)
        .join(User, AnimationFeedback.user_id == User.id),
        animation_id=animation_id,
        subject_id=subject_id,
        subject_name=subject_name,
        creator_id=creator_id,
    )
    if category:
        base_query = base_query.filter(AnimationFeedback.category == category)
    if created_since is not None:
        base_query = base_query.filter(
            AnimationFeedback.created_at >= normalize_db_datetime(db, created_since)
        )
    if since is not None:
        since_val = normalize_db_datetime(db, since)
        base_query = base_query.filter(
            or_(
                AnimationFeedback.created_at >= since_val,
                AnimationFeedback.updated_at >= since_val,
            )
        )
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        base_query = base_query.filter(
            or_(
                AnimationFeedback.content.ilike(pattern),
                AnimationFeedback.reply.ilike(pattern),
                Animation.title.ilike(pattern),
                User.real_name.ilike(pattern),
                User.username.ilike(pattern),
                User.class_name.ilike(pattern),
            )
        )

    summary = compute_status_summary(base_query)

    filtered_query = base_query
    if status_filter and status_filter.strip():
        statuses = [item.strip() for item in status_filter.split(",") if item.strip()]
        invalid = [item for item in statuses if item not in ALLOWED_STATUSES]
        if invalid:
            raise HTTPException(
                status_code=400,
                detail=f"不支持的状态筛选值: {', '.join(invalid)}",
            )
        if statuses:
            filtered_query = filtered_query.filter(AnimationFeedback.status.in_(statuses))

    total = filtered_query.count()
    order_clause = (
        (AnimationFeedback.created_at.asc(), AnimationFeedback.id.asc())
        if sort == "oldest"
        else (AnimationFeedback.created_at.desc(), AnimationFeedback.id.desc())
    )
    rows = (
        filtered_query
        .order_by(*order_clause)
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    return AnimationFeedbackListResponse(
        items=serialize_feedback_list(db, rows),
        total=total,
        page=page,
        page_size=page_size,
        has_more=(page * page_size) < total,
        can_manage=(principal.scope == "feedback:write"),
        summary=summary,
    )


@agent_router.get("/feedback/summary", response_model=AgentFeedbackSummaryResponse)
async def agent_feedback_summary(
    animation_id: Annotated[Optional[int], Query(ge=1)] = None,
    subject_id: Annotated[Optional[int], Query(ge=1)] = None,
    subject_name: Optional[str] = None,
    creator_id: Annotated[Optional[int], Query(ge=1)] = None,
    only_open: bool = False,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    principal: AgentPrincipal = Depends(authenticate_agent),
    db: Session = Depends(get_db),
):
    courseware_query = filter_agent_courseware(
        db.query(Animation.id).outerjoin(Subject, Animation.subject_id == Subject.id),
        animation_id=animation_id,
        subject_id=subject_id,
        subject_name=subject_name,
        creator_id=creator_id,
    )
    open_expr = func.sum(case((AnimationFeedback.status == "open", 1), else_=0))
    in_progress_expr = func.sum(case((AnimationFeedback.status == "in_progress", 1), else_=0))
    resolved_expr = func.sum(case((AnimationFeedback.status == "resolved", 1), else_=0))
    closed_expr = func.sum(case((AnimationFeedback.status == "closed", 1), else_=0))
    bug_expr = func.sum(case((AnimationFeedback.category == "bug", 1), else_=0))
    content_expr = func.sum(case((AnimationFeedback.category == "content", 1), else_=0))
    suggestion_expr = func.sum(case((AnimationFeedback.category == "suggestion", 1), else_=0))
    other_expr = func.sum(case((AnimationFeedback.category == "other", 1), else_=0))
    latest_expr = func.max(AnimationFeedback.created_at)

    grouped_query = (
        courseware_query.outerjoin(AnimationFeedback, AnimationFeedback.animation_id == Animation.id)
        .with_entities(
            Animation.id.label("animation_id"),
            func.count(AnimationFeedback.id).label("total_count"),
            open_expr.label("open_count"),
            in_progress_expr.label("in_progress_count"),
            resolved_expr.label("resolved_count"),
            closed_expr.label("closed_count"),
            bug_expr.label("bug_count"),
            content_expr.label("content_count"),
            suggestion_expr.label("suggestion_count"),
            other_expr.label("other_count"),
            latest_expr.label("latest_feedback_at"),
        )
        .group_by(Animation.id)
    )
    courseware_rows = grouped_query.order_by(
        open_expr.desc(), latest_expr.desc(), Animation.id.desc()
    ).all()
    rows_with_feedback = [row for row in courseware_rows if row.total_count]
    all_rows = [row for row in rows_with_feedback if row.open_count] if only_open else rows_with_feedback
    overall = FeedbackStatusSummary(
        total=sum(int(r.total_count or 0) for r in all_rows),
        open=sum(int(r.open_count or 0) for r in all_rows),
        in_progress=sum(int(r.in_progress_count or 0) for r in all_rows),
        resolved=sum(int(r.resolved_count or 0) for r in all_rows),
        closed=sum(int(r.closed_count or 0) for r in all_rows),
    )

    top_rows = all_rows[:limit]
    animation_ids = [r.animation_id for r in top_rows]
    animations_by_id: Dict[int, Animation] = {}
    if animation_ids:
        animations = (
            db.query(Animation)
            .options(joinedload(Animation.subject), joinedload(Animation.textbook_node))
            .filter(Animation.id.in_(animation_ids))
            .all()
        )
        animations_by_id = {anim.id: anim for anim in animations}

    items: List[AgentFeedbackCoursewareSummaryItem] = []
    for r in top_rows:
        anim = animations_by_id.get(r.animation_id)
        if not anim:
            continue
        items.append(
            AgentFeedbackCoursewareSummaryItem(
                animation=serialize_animation_meta(anim),
                total_count=int(r.total_count or 0),
                open_count=int(r.open_count or 0),
                in_progress_count=int(r.in_progress_count or 0),
                resolved_count=int(r.resolved_count or 0),
                closed_count=int(r.closed_count or 0),
                bug_count=int(r.bug_count or 0),
                content_count=int(r.content_count or 0),
                suggestion_count=int(r.suggestion_count or 0),
                other_count=int(r.other_count or 0),
                latest_feedback_at=as_utc(r.latest_feedback_at),
            )
        )

    return AgentFeedbackSummaryResponse(
        total_animations=len(all_rows),
        courseware_count=len(courseware_rows),
        courseware_without_feedback=len(courseware_rows) - len(rows_with_feedback),
        latest_feedback_at=as_utc(max((row.latest_feedback_at for row in all_rows), default=None)),
        summary=overall,
        items=items,
    )


@agent_router.get("/feedback/{feedback_id}", response_model=AnimationFeedbackItem)
async def agent_get_feedback(
    feedback_id: int,
    principal: AgentPrincipal = Depends(authenticate_agent),
    db: Session = Depends(get_db),
):
    row = db.query(AnimationFeedback).filter(AnimationFeedback.id == feedback_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="反馈记录不存在")
    return serialize_feedback_item(db, row)


@agent_router.patch("/feedback/{feedback_id}", response_model=AnimationFeedbackItem)
async def agent_patch_feedback(
    feedback_id: int,
    payload: AnimationFeedbackUpdate,
    principal: AgentPrincipal = Depends(authenticate_agent),
    db: Session = Depends(get_db),
):
    if principal.scope != "feedback:write":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="当前 Agent API Key 仅具备只读权限 (feedback:read)",
        )
    row = db.query(AnimationFeedback).filter(AnimationFeedback.id == feedback_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="反馈记录不存在")
    return apply_feedback_patch(db, row, payload, actor_user=principal.user)
