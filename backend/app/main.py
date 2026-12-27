import asyncio
import logging
import os

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .database import SessionLocal, settings
from .init_db import init_database
from .integration_protocol import Denied
from .routers import (
    admin,
    animations,
    announcements,
    auth,
    classroom,
    collections,
    favorites_ratings,
    feedback,
    game,
    integration,
    stats,
    users,
    welcome,
)

app = FastAPI(
    title="教育动画展示系统", description="支持HTML动画上传、播放、互动和学习记录追踪", version="1.0.0"
)


@app.exception_handler(Denied)
async def denied_request(_request: Request, exc: Denied):
    return integration.reply(exc.body(), exc.status)

if settings.cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=settings.cors_allow_credentials,
        allow_methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type", "X-Agent-Api-Key", "X-EduSimu-Campus-Token"],
    )

os.makedirs(settings.upload_dir, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=settings.upload_dir), name="uploads")

app.add_middleware(integration.Boundary)
app.include_router(integration.router)
app.include_router(integration.router, prefix="/edusimu")
app.include_router(integration.internal)
app.include_router(auth.router)
app.include_router(users.router)
app.include_router(animations.router)
app.include_router(collections.router)
app.include_router(favorites_ratings.router)
app.include_router(stats.router)
app.include_router(admin.router)
app.include_router(game.router)
app.include_router(classroom.router)
app.include_router(feedback.router)
app.include_router(feedback.agent_router)
app.include_router(announcements.router)
app.include_router(announcements.agent_router)
app.include_router(welcome.router)


@app.on_event("startup")
def startup():
    from sqlalchemy import inspect

    from .integration_migration import migrate
    from .integration_protocol import enabled

    with SessionLocal() as db:
        engine = db.get_bind()
        init_database(db)

    app.state.integration = enabled() or inspect(engine).has_table("integration_nav")
    if app.state.integration:
        migrate(engine, report=False)


@app.get("/")
async def root():
    return {"message": "教育动画展示系统 API", "version": "1.0.0"}


@app.get("/health")
async def health_check():
    return {"status": "healthy"}


@app.on_event("startup")
async def start_integration():
    logging.getLogger("uvicorn.access").disabled = True
    if app.state.integration:
        app.state.feed_task = asyncio.create_task(integration.maintenance_loop())


@app.on_event("shutdown")
async def stop_integration():
    await integration.stop(getattr(app.state, "feed_task", None))
