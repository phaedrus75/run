"""Consent, access and lifecycle shared by ZenRun's agent and app routes."""

import hashlib
import os
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta

from fastapi import Depends, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import (
    Boolean, Column, Date, DateTime, Float, ForeignKey, Index, Integer, String,
    UniqueConstraint, or_, select,
)
from sqlalchemy.orm import Session

from database import Base, get_db
from models import Run, User, Walk


def opaque_id():
    return secrets.token_hex(16)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


class AgentConnection(Base):
    __tablename__ = "agent_connections"
    id = Column(String(32), primary_key=True, default=opaque_id)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(60), nullable=False)
    time_zone = Column(String(128), nullable=False)
    token_hash = Column(String(64), nullable=True, unique=True)
    propose_runs = Column(Boolean, nullable=False, default=False)
    propose_walks = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, nullable=False)
    expires_at = Column(DateTime, nullable=False)
    revoked_at = Column(DateTime)
    last_used_at = Column(DateTime)

    def allows(self, kind):
        return self.propose_runs if kind == "run" else self.propose_walks


class AgentProposal(Base):
    __tablename__ = "agent_proposals"
    __table_args__ = (
        UniqueConstraint("connection_id", "request_key"),
        Index("ix_agent_pending", "user_id", "status", "expires_at"),
        Index("ix_agent_quota", "connection_id", "created_at"),
    )
    id = Column(String(32), primary_key=True, default=opaque_id)
    connection_id = Column(String(32), ForeignKey("agent_connections.id", ondelete="CASCADE"), nullable=False)
    user_id = Column(Integer, nullable=False)
    # Only the hashes are needed to recognise a retry.
    request_key = Column(String(64), nullable=False)
    fingerprint = Column(String(64), nullable=False)
    status = Column(String(12), nullable=False, default="pending")
    version = Column(Integer, nullable=False, default=1)
    created_at = Column(DateTime, nullable=False)
    expires_at = Column(DateTime, nullable=False)
    decided_at = Column(DateTime)
    # Not a cascading FK: deleting an activity must not let a retry recreate it.
    activity_id = Column(Integer)
    kind = Column(String(4))
    date = Column(Date)
    time_zone = Column(String(128))
    distance_km = Column(Float)
    duration_seconds = Column(Integer)
    started_at = Column(DateTime)
    category = Column(String(12))


class AgentEvent(Base):
    __tablename__ = "agent_events"
    __table_args__ = (Index("ix_agent_usage", "connection_id", "created_at"),)
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, nullable=False, index=True)
    connection_id = Column(String(32), ForeignKey("agent_connections.id", ondelete="CASCADE"), nullable=False)
    operation = Column(String(50), nullable=False)
    outcome = Column(String(40), nullable=False)
    created_at = Column(DateTime, nullable=False, index=True)
    proposal_id = Column(String(32))


class AgentError(HTTPException):
    def __init__(self, status, code, detail, retry_after=None):
        self.code = code
        headers = {"Retry-After": str(retry_after)} if retry_after else None
        super().__init__(status_code=status, detail=detail, headers=headers)


fail = AgentError


def lock_owner(db: Session, user_id: int):
    """Use the same lock for imports, proposals, decisions and revocation."""
    if db.get_bind().dialect.name == "sqlite":
        connection = db.connection()
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
    owner = db.query(User).filter_by(id=user_id, is_active=True).populate_existing().with_for_update().first()
    if not owner:
        raise fail(401, "inactive", "This account is unavailable.")
    return owner


def reads_enabled(db, user_id):
    if os.getenv("ZENRUN_AGENT_READS") != "1":
        return False
    if os.getenv("ZENRUN_AGENT_IMPORTS_REVIEWED") == "1":
        return True
    # Don't quietly change totals or disclose derived milestones when an
    # imported workout arrives after the runner has connected an agent.
    for model in (Run, Walk):
        if db.query(model.id).filter(
            model.user_id == user_id, model.source.in_(("apple_health", "health_connect")),
        ).first():
            return False
    return True


def proposals_enabled():
    return os.getenv("ZENRUN_AGENT_PROPOSALS") == "1"


def record(db, connection, now, operation, outcome="ok", proposal_id=None):
    db.add(AgentEvent(
        user_id=connection.user_id, connection_id=connection.id, created_at=now,
        operation=operation, outcome=outcome, proposal_id=proposal_id,
    ))


def close_pending(query, status, now):
    query.filter(AgentProposal.status == "pending").update({
        "status": status, "decided_at": now, "version": AgentProposal.version + 1,
    }, synchronize_session=False)


def expire_pending(db, now, user_id=None):
    pending = db.query(AgentProposal)
    if user_id is not None:
        pending = pending.filter_by(user_id=user_id)
    # Honour the first deadline even when both have passed during downtime.
    inactive = select(AgentConnection.id).where(
        AgentConnection.id == AgentProposal.connection_id,
        or_(
            (AgentConnection.expires_at <= now) & (AgentConnection.expires_at <= AgentProposal.expires_at),
            AgentConnection.revoked_at <= AgentProposal.expires_at,
        ),
    ).exists()
    close_pending(pending.filter(inactive), "cancelled", now)
    close_pending(pending.filter(AgentProposal.expires_at <= now), "expired", AgentProposal.expires_at)


def prune(db, now):
    """Periodic cleanup. Request-time checks enforce expiry even between runs."""
    expire_pending(db, now)
    cutoff = now - timedelta(days=30)
    db.query(AgentEvent).filter(AgentEvent.created_at <= cutoff).delete(synchronize_session=False)
    old = db.query(AgentProposal).filter(
        AgentProposal.status.in_(("rejected", "expired", "cancelled")),
        AgentProposal.decided_at <= cutoff,
    )
    old.filter(AgentProposal.connection_id.in_(
        select(AgentConnection.id).where(AgentConnection.expires_at <= now)
    )).delete(synchronize_session=False)
    old.filter(AgentProposal.kind.isnot(None)).update({
        field: None for field in ("kind", "date", "time_zone", "distance_km",
                                  "duration_seconds", "started_at", "category")
    }, synchronize_session=False)
    db.query(AgentConnection).filter(
        AgentConnection.expires_at <= now, AgentConnection.token_hash.isnot(None),
    ).update({"token_hash": None}, synchronize_session=False)
    db.commit()


def remove_owner(db, user_id):
    lock_owner(db, user_id)
    for model in (AgentEvent, AgentProposal, AgentConnection):
        db.query(model).filter_by(user_id=user_id).delete(synchronize_session=False)


def activity_names(db, rows):
    """Batch attribution for owner-only activity responses."""
    ids = [row.external_id for row in rows if row.source == "agent" and row.external_id]
    if not ids:
        return {}
    return dict(db.query(AgentProposal.id, AgentConnection.name).join(
        AgentConnection, AgentProposal.connection_id == AgentConnection.id
    ).filter(AgentProposal.id.in_(ids), AgentProposal.status == "approved",
             AgentProposal.user_id == rows[0].user_id).all())


@dataclass
class AgentContext:
    db: Session
    connection: AgentConnection
    now: datetime
    proposal_id: str | None = None


bearer = HTTPBearer(auto_error=False, scheme_name="ZenRunAgent")


def agent_access(
    request: Request,
    auth: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: Session = Depends(get_db),
):
    invalid = fail(401, "invalid_connection", "Reconnect this agent in ZenRun.")
    if not auth or not auth.credentials.startswith("zr_agent_"):
        raise invalid
    token_hash = digest(auth.credentials)
    query = db.query(AgentConnection).filter_by(token_hash=token_hash)
    owner_id = query.with_entities(AgentConnection.user_id).scalar()
    if owner_id is None:
        raise invalid
    lock_owner(db, owner_id)
    connection = query.filter_by(user_id=owner_id).first()
    now = datetime.utcnow()
    if not connection or connection.revoked_at or connection.expires_at <= now:
        raise invalid
    ctx = AgentContext(db, connection, now)
    operation = request.scope["route"].operation_id
    try:
        if not reads_enabled(db, owner_id):
            raise fail(403, "disabled", "Agent access is paused.")
        if request.method == "GET":
            reads = db.query(AgentEvent).filter(
                AgentEvent.connection_id == connection.id,
                AgentEvent.created_at > now - timedelta(minutes=1),
                AgentEvent.operation.in_(("get_weekly_summary", "get_active_journey",
                                          "list_activities", "list_milestones", "get_proposal")),
                AgentEvent.outcome != "rate_limit",
            )
            if reads.count() >= 60:
                raise fail(429, "rate_limit", "Wait before reading again.", 60)
        yield ctx
        connection.last_used_at = now
        record(db, connection, now, operation, proposal_id=ctx.proposal_id)
        db.commit()
    except (HTTPException, RequestValidationError) as error:
        db.rollback()
        # Avoid an unbounded log of throttled calls. Never record supplied values.
        if getattr(error, "status_code", 422) != 429:
            record(db, connection, now, operation, getattr(error, "code", "invalid_fields"))
            db.commit()
        raise
