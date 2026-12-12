"""Runner controls. These routes require the app login, never an agent credential."""

import logging
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

import agent_activity
from agent_api import no_store, service_url
from agent_core import (
    AgentConnection, AgentEvent, AgentProposal, close_pending, digest, expire_pending,
    fail, imports_reviewed, lock_owner, proposals_enabled, reads_enabled, record,
)
from auth import require_auth
from database import SessionLocal, get_db
from models import Journey, User
from schemas import _utc_iso

router = APIRouter(prefix="/me/agents", dependencies=[Depends(no_store)])


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=60)
    time_zone: str = Field(min_length=1, max_length=128)
    propose_runs: bool = False
    propose_walks: bool = False


class Permissions(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    propose_runs: bool = False
    propose_walks: bool = False


@dataclass
class Owner:
    db: Session
    id: int
    now: datetime

    def connections(self):
        return self.db.query(AgentConnection).filter_by(user_id=self.id)

    def pending(self):
        return self.db.query(AgentProposal).filter_by(user_id=self.id, status="pending")

    def proposals(self):
        return self.db.query(AgentProposal, AgentConnection).join(
            AgentConnection, AgentConnection.id == AgentProposal.connection_id
        ).filter(AgentProposal.user_id == self.id, AgentConnection.user_id == self.id,
                 AgentProposal.kind.isnot(None))

    def proposal(self, proposal_id):
        row = self.proposals().filter(AgentProposal.id == proposal_id).first()
        if not row:
            raise fail(404, "not_found", "No such proposal.")
        return row

    def require_access(self, proposals=False):
        if not reads_enabled() or (proposals and not proposals_enabled()):
            raise fail(403, "disabled", "This operation is paused.")


def owner(user: User = Depends(require_auth), db: Session = Depends(get_db)):
    lock_owner(db, user.id)
    ctx = Owner(db, user.id, datetime.utcnow())
    expire_pending(db, ctx.now, ctx.id)
    yield ctx
    db.commit()


def _page(query, model, order, cursor, render, *, ascending=False):
    """Seek from the last record in this owner's filtered list."""
    if cursor:
        if model is AgentEvent:
            if not cursor.isascii() or not cursor.isdigit() or len(cursor) > 10:
                raise fail(422, "invalid_cursor", "Refresh this list.")
            cursor = int(cursor)
        anchor = query.filter(model.id == cursor).with_entities(order, model.id).first()
        if not anchor:
            raise fail(422, "invalid_cursor", "Refresh this list.")
        stamp, key = anchor
        if ascending:
            query = query.filter((order > stamp) | ((order == stamp) & (model.id > key)))
        else:
            query = query.filter((order < stamp) | ((order == stamp) & (model.id < key)))
    query = query.order_by(order, model.id) if ascending else query.order_by(order.desc(), model.id.desc())
    rows = query.limit(21).all()
    items = [render(row) for row in rows[:20]]
    last = rows[19] if len(rows) > 20 else None
    return {"items": items, "next_cursor": (
        str(last.id if isinstance(last, model) else last[0].id) if last is not None else None
    )}


def _connection(c, count=0):
    return dict(
        id=c.id, name=c.name, time_zone=c.time_zone, propose_runs=c.propose_runs,
        propose_walks=c.propose_walks, created_at=_utc_iso(c.created_at),
        expires_at=_utc_iso(c.expires_at), revoked_at=_utc_iso(c.revoked_at),
        last_used_at=_utc_iso(c.last_used_at), pending_count=count,
    )


def _proposal(p, c):
    return dict(
        proposal_id=p.id, connection_name=c.name, kind=p.kind, date=p.date,
        time_zone=p.time_zone, distance_km=p.distance_km, duration_seconds=p.duration_seconds,
        started_at=_utc_iso(p.started_at), category=p.category, status=p.status,
        created_at=_utc_iso(p.created_at), expires_at=_utc_iso(p.expires_at), activity_id=p.activity_id,
    )


@router.get("")
def connections(cursor: str | None = None, ctx: Owner = Depends(owner)):
    counts = dict(ctx.pending().with_entities(
        AgentProposal.connection_id, func.count()
    ).group_by(AgentProposal.connection_id).all())
    page = _page(ctx.connections(), AgentConnection, AgentConnection.created_at, cursor,
                 lambda c: _connection(c, counts.get(c.id, 0)))
    enabled = reads_enabled()
    return dict(**page, reads_enabled=enabled, proposals_enabled=enabled and proposals_enabled(),
                imports_included=imports_reviewed(), pending_count=sum(counts.values()))


@router.post("", status_code=201)
def connect(settings: Settings, ctx: Owner = Depends(owner)):
    ctx.require_access(settings.propose_runs or settings.propose_walks)
    agent_activity._zone(settings.time_zone)
    if not settings.name.isprintable():
        raise fail(422, "invalid_name", "Choose a single-line connection name.")
    credential = "zr_agent_" + secrets.token_urlsafe(32)
    c = AgentConnection(
        **settings.model_dump(), user_id=ctx.id, token_hash=digest(credential),
        created_at=ctx.now, expires_at=ctx.now + timedelta(days=90),
    )
    ctx.db.add(c)
    ctx.db.flush()
    record(ctx.db, c, ctx.now, "connected")
    return dict(connection=_connection(c), credential=credential,
                service_url=service_url(), openapi_url=service_url() + "/openapi.json")


@router.patch("/{connection_id}")
def permissions(connection_id: str, settings: Permissions, ctx: Owner = Depends(owner)):
    c = ctx.connections().filter_by(id=connection_id).first()
    if not c:
        raise fail(404, "not_found", "No such connection.")
    if c.revoked_at or c.expires_at <= ctx.now:
        raise fail(409, "inactive", "Create a new connection.")
    changes = settings.model_dump(exclude_unset=True)
    if any(changes.values()):
        ctx.require_access(proposals=True)
    pending = ctx.pending().filter_by(connection_id=c.id)
    for field, allowed in changes.items():
        setattr(c, field, allowed)
        if not allowed:
            close_pending(pending.filter_by(kind="run" if field == "propose_runs" else "walk"),
                          "cancelled", ctx.now)
    record(ctx.db, c, ctx.now, "permissions_changed")
    return _connection(c, pending.count())


@router.delete("/{connection_id}", status_code=204)
def disconnect(connection_id: str, ctx: Owner = Depends(owner)):
    c = ctx.connections().filter_by(id=connection_id).first()
    if not c:
        raise fail(404, "not_found", "No such connection.")
    if not c.revoked_at:
        c.revoked_at, c.token_hash = ctx.now, None
        close_pending(ctx.pending().filter_by(connection_id=c.id), "cancelled", ctx.now)
        record(ctx.db, c, ctx.now, "disconnected")
    return Response(status_code=204)


@router.get("/events")
def events(cursor: str | None = None, ctx: Owner = Depends(owner)):
    query = ctx.db.query(AgentEvent, AgentConnection.name).join(
        AgentConnection, AgentConnection.id == AgentEvent.connection_id
    ).filter(AgentEvent.user_id == ctx.id, AgentConnection.user_id == ctx.id,
             AgentEvent.created_at > ctx.now - timedelta(days=30))

    def render(row):
        event, name = row
        return dict(connection_name=name, operation=event.operation, outcome=event.outcome,
                    created_at=_utc_iso(event.created_at), proposal_id=event.proposal_id)

    return _page(query, AgentEvent, AgentEvent.created_at, cursor, render)


@router.get("/proposals")
def proposals(state: Literal["pending", "recent"] = "pending", cursor: str | None = None,
              ctx: Owner = Depends(owner)):
    query = ctx.proposals()
    if state == "pending":
        query = query.filter(AgentProposal.status == "pending")
        order = AgentProposal.created_at
    else:
        query = query.filter(AgentProposal.decided_at > ctx.now - timedelta(days=30))
        order = AgentProposal.decided_at
    return _page(query, AgentProposal, order, cursor, lambda row: _proposal(*row),
                 ascending=state == "pending")


@router.get("/proposals/{proposal_id}")
def detail(proposal_id: str, ctx: Owner = Depends(owner)):
    return _proposal(*ctx.proposal(proposal_id))


@router.post("/proposals/{proposal_id}/preview")
def preview(proposal_id: str, changes: agent_activity.Corrections, ctx: Owner = Depends(owner)):
    p, c = ctx.proposal(proposal_id)
    ctx.require_access(proposals=True)
    if not c.allows(p.kind):
        raise fail(403, "proposals_disabled", "This permission is off.")
    return agent_activity.preview(ctx.db, p, changes, ctx.now)


def _after_save(user_id, journey_id):
    """Run best-effort work in a fresh session after the decision commits."""
    from main import (_milestone_unlocks_after_activity, _try_generate_journey_day_brief,
                      _try_generate_journey_completion_note)

    with SessionLocal() as db:
        try:
            user = db.get(User, user_id)
            if not user:
                return
            _milestone_unlocks_after_activity(db, user)
            journey = db.get(Journey, journey_id) if journey_id else None
            if journey and journey.status == "completed":
                _try_generate_journey_completion_note(db, journey)
            elif journey and journey.status == "active":
                _try_generate_journey_day_brief(db, journey)
        except Exception:
            logging.getLogger(__name__).warning("Post-approval update failed")


@router.post("/proposals/{proposal_id}/approve")
def approve(proposal_id: str, changes: agent_activity.Approval, tasks: BackgroundTasks,
            ctx: Owner = Depends(owner)):
    p, c = ctx.proposal(proposal_id)
    if p.status != "pending":
        return _proposal(p, c)
    ctx.require_access(proposals=True)
    if not c.allows(p.kind):
        raise fail(403, "proposals_disabled", "This permission is off.")
    activity = agent_activity.save(ctx.db, p, changes, ctx.now)
    p.activity_id, p.status, p.decided_at = activity.id, "approved", ctx.now
    p.version += 1
    record(ctx.db, c, ctx.now, "approved", proposal_id=p.id)
    tasks.add_task(_after_save, ctx.id, activity.journey_id)
    return _proposal(p, c)


@router.post("/proposals/{proposal_id}/reject")
def reject(proposal_id: str, ctx: Owner = Depends(owner)):
    p, c = ctx.proposal(proposal_id)
    if p.status == "pending":
        p.status, p.decided_at = "rejected", ctx.now
        p.version += 1
        record(ctx.db, c, ctx.now, "rejected", proposal_id=p.id)
    return _proposal(p, c)
