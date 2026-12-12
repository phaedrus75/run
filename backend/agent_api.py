"""Tools exposed to Muse and other clients. Never mount owner controls here."""

import json
import os
from datetime import timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Request, Response
from fastapi.openapi.utils import get_openapi
from pydantic import BaseModel

import agent_reads
from agent_activity import ProposalInput, validate_proposal, _utc
from agent_core import (
    AgentContext, AgentProposal, agent_access, digest, expire_pending, fail, proposals_enabled,
)
from schemas import _utc_iso


def no_store(response: Response):
    response.headers["Cache-Control"] = "no-store"


def service_url():
    # Never construct the credential destination from a request Host header.
    base = os.getenv("ZENRUN_AGENT_ORIGIN", "https://run-production-83ca.up.railway.app")
    if not base.startswith("https://"):
        raise fail(503, "invalid_origin", "The connector needs an HTTPS service address.")
    return base.rstrip("/") + "/agent/v1"


class ErrorBody(BaseModel):
    code: str
    detail: str


tools = APIRouter(dependencies=[Depends(no_store)], responses={
    status: {"model": ErrorBody} for status in (401, 403, 404, 409, 422, 429)
})
tools.include_router(agent_reads.router)


class Status(BaseModel):
    proposal_id: str
    status: Literal["pending", "approved", "rejected", "expired", "cancelled"]
    expires_at: str


class Receipt(Status):
    missing_fields: list[Literal["started_at", "category"]]


def _receipt(p):
    # Do not reveal which fields the runner supplied during review.
    missing = [field for field in ("started_at", "category")
               if p.status == "pending" and getattr(p, field) is None]
    return Receipt(proposal_id=p.id, status=p.status, expires_at=_utc_iso(p.expires_at),
                   missing_fields=missing)


@tools.post("/proposals", status_code=202, response_model=Receipt, operation_id="propose_activity")
def propose_activity(
    request: Request, payload: ProposalInput,
    key: Annotated[str, Header(alias="Idempotency-Key", min_length=1, max_length=128,
                               pattern=r"^[!-~]+$", description="Unique request ID. Reuse on retries.")],
    ctx: AgentContext = Depends(agent_access),
):
    """Propose one missed run or walk only when explicitly requested.

    Confirm the date, distance and duration. Resolve dates in the runner's named
    time zone, use kilometres and seconds, and omit unknown start time or category.
    A pending response means “Waiting for your approval in ZenRun.” Never claim
    it was saved until approved. Only the runner can approve, in ZenRun.
    """
    db, c, now = ctx.db, ctx.connection, ctx.now
    if request.query_params or len(request.headers.getlist("Idempotency-Key")) != 1:
        raise fail(422, "invalid_request", "Use one request key and no query parameters.")
    if not proposals_enabled() or not c.allows(payload.kind):
        raise fail(403, "proposals_disabled", "This connection cannot propose that activity.")
    expire_pending(db, now, c.user_id)
    fingerprint = digest(json.dumps(payload.model_dump(mode="json"), sort_keys=True))
    requests = db.query(AgentProposal).filter_by(connection_id=c.id)
    prior = requests.filter_by(request_key=digest(key)).first()
    if prior:
        if fingerprint != prior.fingerprint:
            raise fail(409, "conflicting_retry", "The request key is already in use for a different proposal.")
        ctx.proposal_id = prior.id
        return _receipt(prior)

    validate_proposal(payload, now)
    recent = requests.filter(AgentProposal.created_at > now - timedelta(days=1))
    if recent.count() >= 20:
        first = recent.order_by(AgentProposal.created_at).first()
        delay = int((first.created_at + timedelta(days=1) - now).total_seconds()) + 1
        raise fail(429, "rate_limit", "The proposal limit has been reached.", delay)
    if db.query(AgentProposal).filter_by(user_id=c.user_id, status="pending").count() >= 10:
        raise fail(429, "pending_limit", "Review pending proposals in ZenRun first.", 60)

    data = payload.model_dump()
    if payload.started_at:
        data["started_at"] = _utc(payload.started_at)
    proposal = AgentProposal(
        **data, user_id=c.user_id, connection_id=c.id, created_at=now,
        request_key=digest(key), fingerprint=fingerprint,
        expires_at=min(now + timedelta(hours=48), c.expires_at),
    )
    db.add(proposal)
    db.flush()
    ctx.proposal_id = proposal.id
    return _receipt(proposal)


@tools.get("/proposals/{proposal_id}", operation_id="get_proposal", response_model=Status)
def proposal_status(proposal_id: str, request: Request, ctx: AgentContext = Depends(agent_access)):
    """Check the status of your own proposal on request. Do not resubmit it."""
    if request.query_params:
        raise fail(422, "invalid_query", "No query parameters are supported.")
    expire_pending(ctx.db, ctx.now, ctx.connection.user_id)
    proposal = ctx.db.query(AgentProposal).filter_by(
        connection_id=ctx.connection.id, user_id=ctx.connection.user_id, id=proposal_id,
    ).first()
    if not proposal:
        raise fail(404, "not_found", "No such proposal.")
    ctx.proposal_id = proposal.id
    return Status(proposal_id=proposal.id, status=proposal.status, expires_at=_utc_iso(proposal.expires_at))


router = APIRouter(prefix="/agent/v1")
router.include_router(tools)


@router.get("/openapi.json", include_in_schema=False)
def connector_description():
    """Separate from the application schema, including in production."""
    return get_openapi(
        title="ZenRun journal", version="1.1.0", routes=tools.routes,
        servers=[{"url": service_url()}],
        description="Read your own journal summaries. Include coverage_note when present. "
                    "Never present zenrun_only distances as full totals or unavailable milestones as zero. "
                    "Proposals require separate permission "
                    "and approval in ZenRun. Never request a credential in conversation.",
    )
