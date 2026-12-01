from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import case, func, or_
from sqlalchemy.orm import Session, joinedload, selectinload

from ..auth import get_current_active_user, require_role
from ..database import get_db
from ..models import Animation, Announcement, AnnouncementAnimation, Subject, TextbookNode, User
from ..schemas import (
    AnnouncementAnimationMeta,
    AnnouncementCategory,
    AnnouncementCreate,
    AnnouncementItem,
    AnnouncementListResponse,
    AnnouncementSummaryStats,
    AnnouncementUnreadSummary,
    AnnouncementUpdate,
)
from .animations import build_textbook_path
from .feedback import (
    AgentPrincipal,
    as_utc,
    authenticate_agent,
    normalize_db_datetime,
    utc_now,
)

router = APIRouter(prefix="/api/announcements", tags=["更新公告"])
agent_router = APIRouter(prefix="/api/agent", tags=["AI Agent 公告接口"])

CATEGORY_LABELS: Dict[str, str] = {
    "feature": "功能更新",
    "courseware": "课件上新",
    "mixed": "综合更新",
    "maintenance": "系统维护",
}


def announcement_query(db: Session):
    return db.query(Announcement).options(
        selectinload(Announcement.related_items)
        .selectinload(AnnouncementAnimation.animation)
        .joinedload(Animation.subject),
        selectinload(Announcement.related_items)
        .selectinload(AnnouncementAnimation.animation)
        .joinedload(Animation.textbook_node),
    )


def get_announcement_or_404(db: Session, announcement_id: int) -> Announcement:
    row = announcement_query(db).filter(Announcement.id == announcement_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="更新公告不存在")
    return row


def load_animations_by_ids(db: Session, animation_ids: List[int]) -> List[Animation]:
    unique_ids = list(dict.fromkeys(animation_ids))
    if not unique_ids:
        return []
    animations = (
        db.query(Animation)
        .options(joinedload(Animation.subject), joinedload(Animation.textbook_node))
        .filter(Animation.id.in_(unique_ids))
        .all()
    )
    by_id = {anim.id: anim for anim in animations}
    missing = [anim_id for anim_id in unique_ids if anim_id not in by_id]
    if missing:
        raise HTTPException(
            status_code=400,
            detail=f"关联的课件不存在: {', '.join(str(item) for item in missing)}",
        )
    return [by_id[anim_id] for anim_id in unique_ids]


def serialize_announcement_list(
    db: Session,
    rows: List[Announcement],
    *,
    include_unpublished_animations: bool = False,
) -> List[AnnouncementItem]:
    if not rows:
        return []
    user_ids = {row.created_by for row in rows if row.created_by}
    users_by_id: Dict[int, User] = (
        {
            user.id: user
            for user in db.query(User).filter(User.id.in_(user_ids)).all()
        }
        if user_ids
        else {}
    )

    items: List[AnnouncementItem] = []
    for row in rows:
        author = users_by_id.get(row.created_by) if row.created_by else None
        author_name = (
            row.created_by_name
            or (author.real_name or author.username if author else None)
            or "系统通知"
        )
        related: List[AnnouncementAnimationMeta] = []
        for link in row.related_items:
            anim = link.animation
            if anim is None:
                continue
            if not include_unpublished_animations and not anim.is_published:
                continue
            related.append(
                AnnouncementAnimationMeta(
                    id=anim.id,
                    title=anim.title,
                    subject_id=anim.subject_id,
                    subject_name=anim.subject.display_name if anim.subject else None,
                    textbook_path=build_textbook_path(anim.textbook_node),
                    thumbnail=anim.thumbnail,
                    has_quiz=bool(anim.has_quiz),
                    is_published=bool(anim.is_published),
                )
            )

        items.append(
            AnnouncementItem(
                id=row.id,
                title=row.title,
                category=row.category,
                category_label=CATEGORY_LABELS.get(row.category, row.category),
                version=row.version,
                summary=row.summary,
                content=row.content,
                is_pinned=bool(row.is_pinned),
                is_published=bool(row.is_published),
                published_at=as_utc(row.published_at),
                created_by=row.created_by,
                created_by_name=author_name,
                created_at=as_utc(row.created_at),
                updated_at=as_utc(row.updated_at or row.created_at),
                related_animations=related,
            )
        )
    return items


def serialize_announcement_item(
    db: Session,
    row: Announcement,
    *,
    include_unpublished_animations: bool = False,
) -> AnnouncementItem:
    return serialize_announcement_list(
        db,
        [row],
        include_unpublished_animations=include_unpublished_animations,
    )[0]


def compute_manage_summary(db: Session) -> AnnouncementSummaryStats:
    row = (
        db.query(
            func.count(Announcement.id).label("total"),
            func.sum(case((Announcement.is_published.is_(True), 1), else_=0)).label("published"),
            func.sum(case((Announcement.is_published.is_(False), 1), else_=0)).label("draft"),
            func.sum(case((Announcement.is_pinned.is_(True), 1), else_=0)).label("pinned"),
            func.sum(case((Announcement.category == "feature", 1), else_=0)).label("feature"),
            func.sum(case((Announcement.category == "courseware", 1), else_=0)).label("courseware"),
            func.sum(case((Announcement.category == "mixed", 1), else_=0)).label("mixed"),
            func.sum(case((Announcement.category == "maintenance", 1), else_=0)).label("maintenance"),
        )
        .one()
    )
    return AnnouncementSummaryStats(
        total=int(row.total or 0),
        published=int(row.published or 0),
        draft=int(row.draft or 0),
        pinned=int(row.pinned or 0),
        feature=int(row.feature or 0),
        courseware=int(row.courseware or 0),
        mixed=int(row.mixed or 0),
        maintenance=int(row.maintenance or 0),
    )


def apply_search_filter(query, q: Optional[str]):
    if not q or not q.strip():
        return query
    pattern = f"%{q.strip()}%"
    return query.filter(
        or_(
            Announcement.title.ilike(pattern),
            Announcement.summary.ilike(pattern),
            Announcement.content.ilike(pattern),
            Announcement.version.ilike(pattern),
        )
    )


def create_announcement_record(
    db: Session,
    payload: AnnouncementCreate,
    *,
    actor_user: Optional[User] = None,
    default_author: Optional[str] = None,
) -> Announcement:
    animations = load_animations_by_ids(db, payload.animation_ids)
    now = utc_now()
    published_at = payload.published_at
    if payload.is_published and published_at is None:
        published_at = now

    author_name = payload.created_by_name
    if not author_name:
        if actor_user is not None:
            author_name = actor_user.real_name or actor_user.username
        elif default_author:
            author_name = default_author
        else:
            author_name = "系统通知"

    row = Announcement(
        title=payload.title,
        category=payload.category,
        version=payload.version,
        summary=payload.summary,
        content=payload.content,
        is_pinned=payload.is_pinned,
        is_published=payload.is_published,
        published_at=normalize_db_datetime(db, published_at) if published_at is not None else None,
        created_by=actor_user.id if actor_user is not None else None,
        created_by_name=author_name,
        created_at=normalize_db_datetime(db, now),
        updated_at=normalize_db_datetime(db, now),
    )
    row.related_items = [
        AnnouncementAnimation(animation=anim, sort_order=idx)
        for idx, anim in enumerate(animations)
    ]
    db.add(row)
    db.commit()
    return get_announcement_or_404(db, row.id)


def update_announcement_record(
    db: Session,
    row: Announcement,
    payload: AnnouncementUpdate,
) -> Announcement:
    update_data = payload.model_dump(exclude_unset=True)
    if "animation_ids" in update_data:
        animation_ids = update_data.pop("animation_ids") or []
        animations = load_animations_by_ids(db, animation_ids)
        row.related_items.clear()
        db.flush()
        row.related_items = [
            AnnouncementAnimation(animation=anim, sort_order=idx)
            for idx, anim in enumerate(animations)
        ]

    for field, value in update_data.items():
        if field == "published_at" and value is not None:
            setattr(row, field, normalize_db_datetime(db, value))
        else:
            setattr(row, field, value)

    if row.is_published and row.published_at is None:
        row.published_at = normalize_db_datetime(db, utc_now())
    row.updated_at = normalize_db_datetime(db, utc_now())

    db.commit()
    return get_announcement_or_404(db, row.id)


BEIJING_TZ = timezone(timedelta(hours=8))


def record_courseware_upload_announcement(
    db: Session,
    animation: Animation,
    *,
    uploader: Optional[User] = None,
) -> Optional[Announcement]:
    """当新课件上传并发布时，自动生成一条课件上新更新记录（同一课件不重复生成）。"""
    if not animation or not animation.is_published:
        return None

    existing = (
        db.query(AnnouncementAnimation.id)
        .filter(AnnouncementAnimation.animation_id == animation.id)
        .first()
    )
    if existing:
        return None

    uploader_name = None
    if uploader is not None:
        uploader_name = uploader.real_name or uploader.username
    elif animation.created_by:
        creator = db.query(User).filter(User.id == animation.created_by).first()
        if creator:
            uploader_name = creator.real_name or creator.username
    uploader_name = uploader_name or animation.author or "系统管理员"

    subject_name = None
    if animation.subject_id:
        subject = db.query(Subject).filter(Subject.id == animation.subject_id).first()
        if subject:
            subject_name = subject.display_name

    textbook_path = None
    if animation.textbook_node_id:
        node = db.query(TextbookNode).filter(TextbookNode.id == animation.textbook_node_id).first()
        if node:
            textbook_path = build_textbook_path(node)

    now = utc_now()
    event_time = as_utc(animation.created_at) or now
    time_str = event_time.astimezone(BEIJING_TZ).strftime("%Y-%m-%d %H:%M")

    if subject_name and textbook_path:
        content = f"{uploader_name} 于 {time_str} 上传了{subject_name}新课件《{animation.title}》（{textbook_path}）。"
    elif subject_name:
        content = f"{uploader_name} 于 {time_str} 上传了{subject_name}新课件《{animation.title}》。"
    else:
        content = f"{uploader_name} 于 {time_str} 上传了新课件《{animation.title}》。"

    title = f"新课件上线：{animation.title}"[:200]
    row = Announcement(
        title=title,
        category="courseware",
        version=None,
        summary=None,
        content=content,
        is_pinned=False,
        is_published=True,
        published_at=normalize_db_datetime(db, now),
        created_by=animation.created_by,
        created_by_name=uploader_name,
        created_at=normalize_db_datetime(db, now),
        updated_at=normalize_db_datetime(db, now),
    )
    row.related_items = [AnnouncementAnimation(animation_id=animation.id, sort_order=0)]
    db.add(row)
    db.commit()
    return get_announcement_or_404(db, row.id)


@router.get("/", response_model=AnnouncementListResponse)
async def list_announcements(
    category: Optional[AnnouncementCategory] = None,
    q: Optional[str] = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    query = announcement_query(db).filter(Announcement.is_published.is_(True))
    if category:
        query = query.filter(Announcement.category == category)
    query = apply_search_filter(query, q)

    total = query.count()
    effective_time = func.coalesce(Announcement.published_at, Announcement.created_at)
    rows = (
        query.order_by(Announcement.is_pinned.desc(), effective_time.desc(), Announcement.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    return AnnouncementListResponse(
        items=serialize_announcement_list(db, rows, include_unpublished_animations=False),
        total=total,
        page=page,
        page_size=page_size,
        has_more=(page * page_size) < total,
    )


@router.get("/summary", response_model=AnnouncementUnreadSummary)
async def get_announcements_summary(
    since: Optional[datetime] = None,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    published_query = db.query(Announcement).filter(Announcement.is_published.is_(True))
    total = published_query.count()
    effective_time = func.coalesce(Announcement.published_at, Announcement.created_at)
    latest = (
        published_query.order_by(effective_time.desc(), Announcement.id.desc()).first()
    )

    if since is not None:
        threshold = normalize_db_datetime(db, since)
        unread_count = published_query.filter(effective_time > threshold).count()
    else:
        threshold = normalize_db_datetime(db, utc_now() - timedelta(days=30))
        unread_count = published_query.filter(effective_time >= threshold).count()

    return AnnouncementUnreadSummary(
        total=total,
        unread_count=unread_count,
        latest_id=latest.id if latest else None,
        latest_title=latest.title if latest else None,
        latest_category=latest.category if latest else None,
        latest_published_at=as_utc(latest.published_at or latest.created_at) if latest else None,
    )


@router.get("/manage", response_model=AnnouncementListResponse)
async def list_manage_announcements(
    category: Optional[AnnouncementCategory] = None,
    is_published: Optional[bool] = None,
    is_pinned: Optional[bool] = None,
    q: Optional[str] = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_role(["admin"])),
    db: Session = Depends(get_db),
):
    summary = compute_manage_summary(db)
    query = announcement_query(db)
    if category:
        query = query.filter(Announcement.category == category)
    if is_published is not None:
        query = query.filter(Announcement.is_published.is_(is_published))
    if is_pinned is not None:
        query = query.filter(Announcement.is_pinned.is_(is_pinned))
    query = apply_search_filter(query, q)

    total = query.count()
    effective_time = func.coalesce(Announcement.published_at, Announcement.created_at)
    rows = (
        query.order_by(
            Announcement.is_pinned.desc(),
            Announcement.is_published.desc(),
            effective_time.desc(),
            Announcement.id.desc(),
        )
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    return AnnouncementListResponse(
        items=serialize_announcement_list(db, rows, include_unpublished_animations=True),
        total=total,
        page=page,
        page_size=page_size,
        has_more=(page * page_size) < total,
        summary=summary,
    )


@router.get("/{announcement_id}", response_model=AnnouncementItem)
async def get_announcement(
    announcement_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    row = get_announcement_or_404(db, announcement_id)
    is_admin = current_user.role == "admin"
    if not row.is_published and not is_admin:
        raise HTTPException(status_code=404, detail="更新公告不存在")
    return serialize_announcement_item(db, row, include_unpublished_animations=is_admin)


@router.post("/", response_model=AnnouncementItem, status_code=status.HTTP_201_CREATED)
async def create_announcement(
    payload: AnnouncementCreate,
    current_user: User = Depends(require_role(["admin"])),
    db: Session = Depends(get_db),
):
    row = create_announcement_record(db, payload, actor_user=current_user)
    return serialize_announcement_item(db, row, include_unpublished_animations=True)


@router.put("/{announcement_id}", response_model=AnnouncementItem)
@router.patch("/{announcement_id}", response_model=AnnouncementItem)
async def update_announcement(
    announcement_id: int,
    payload: AnnouncementUpdate,
    current_user: User = Depends(require_role(["admin"])),
    db: Session = Depends(get_db),
):
    row = get_announcement_or_404(db, announcement_id)
    updated = update_announcement_record(db, row, payload)
    return serialize_announcement_item(db, updated, include_unpublished_animations=True)


@router.delete("/{announcement_id}")
async def delete_announcement(
    announcement_id: int,
    current_user: User = Depends(require_role(["admin"])),
    db: Session = Depends(get_db),
):
    row = get_announcement_or_404(db, announcement_id)
    db.delete(row)
    db.commit()
    return {"message": "更新公告已删除"}


# ---- 服务器后端 / AI Agent 直连公告接口 ----

@agent_router.get("/announcements", response_model=AnnouncementListResponse)
async def agent_list_announcements(
    include_drafts: bool = True,
    category: Optional[AnnouncementCategory] = None,
    q: Optional[str] = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    principal: AgentPrincipal = Depends(authenticate_agent),
    db: Session = Depends(get_db),
):
    query = announcement_query(db)
    if not include_drafts:
        query = query.filter(Announcement.is_published.is_(True))
    if category:
        query = query.filter(Announcement.category == category)
    query = apply_search_filter(query, q)

    total = query.count()
    effective_time = func.coalesce(Announcement.published_at, Announcement.created_at)
    rows = (
        query.order_by(Announcement.is_pinned.desc(), effective_time.desc(), Announcement.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    return AnnouncementListResponse(
        items=serialize_announcement_list(db, rows, include_unpublished_animations=True),
        total=total,
        page=page,
        page_size=page_size,
        has_more=(page * page_size) < total,
        summary=compute_manage_summary(db),
    )


@agent_router.post("/announcements", response_model=AnnouncementItem, status_code=status.HTTP_201_CREATED)
async def agent_create_announcement(
    payload: AnnouncementCreate,
    principal: AgentPrincipal = Depends(authenticate_agent),
    db: Session = Depends(get_db),
):
    if principal.scope != "feedback:write":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="当前 Agent API Key 仅具备只读权限 (feedback:read)",
        )
    default_author = principal.key_record.name if principal.key_record else "服务器后端"
    row = create_announcement_record(
        db,
        payload,
        actor_user=principal.user,
        default_author=default_author,
    )
    return serialize_announcement_item(db, row, include_unpublished_animations=True)


@agent_router.patch("/announcements/{announcement_id}", response_model=AnnouncementItem)
async def agent_update_announcement(
    announcement_id: int,
    payload: AnnouncementUpdate,
    principal: AgentPrincipal = Depends(authenticate_agent),
    db: Session = Depends(get_db),
):
    if principal.scope != "feedback:write":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="当前 Agent API Key 仅具备只读权限 (feedback:read)",
        )
    row = get_announcement_or_404(db, announcement_id)
    updated = update_announcement_record(db, row, payload)
    return serialize_announcement_item(db, updated, include_unpublished_animations=True)


@agent_router.delete("/announcements/{announcement_id}")
async def agent_delete_announcement(
    announcement_id: int,
    principal: AgentPrincipal = Depends(authenticate_agent),
    db: Session = Depends(get_db),
):
    if principal.scope != "feedback:write":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="当前 Agent API Key 仅具备只读权限 (feedback:read)",
        )
    row = get_announcement_or_404(db, announcement_id)
    db.delete(row)
    db.commit()
    return {"message": "更新公告已删除"}
