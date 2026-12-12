"""Validate, preview and stage missed activities. The caller owns the transaction."""

import hashlib
import json
from datetime import date as CalendarDate, datetime, timedelta, timezone
from decimal import Decimal
from math import isfinite
from typing import Annotated, Literal, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session

import crud
from agent_core import AgentProposal, fail
from models import Journey, Run, Walk
from schemas import RUN_DISTANCES, RunCreate


class Corrections(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    started_at: Optional[Annotated[AwareDatetime, Field(strict=False)]] = None
    category: Optional[Literal["outdoor", "treadmill", "indoor"]] = None

    @field_validator("started_at", mode="before")
    @classmethod
    def require_timestamp(cls, value):
        # Allow ISO strings from FastAPI, but never infer UTC from a Unix number.
        if value is None or isinstance(value, datetime):
            return value
        if not isinstance(value, str) or "T" not in value:
            raise ValueError("Use an ISO timestamp with an offset.")
        return value


class Approval(Corrections):
    preview_version: str = Field(min_length=1, max_length=128)
    confirm_distinct: bool = False


class ProposalInput(Corrections):
    kind: Literal["run", "walk"]
    date: CalendarDate
    time_zone: str = Field(min_length=1, max_length=128)
    distance_km: float = Field(gt=0, le=200, allow_inf_nan=False)
    duration_seconds: int = Field(ge=1, le=86400)

    @field_validator("date", mode="before")
    @classmethod
    def calendar_date(cls, value):
        if isinstance(value, str):
            parsed = CalendarDate.fromisoformat(value)
            if parsed.isoformat() != value:
                raise ValueError("Use YYYY-MM-DD.")
            return parsed
        return value


def _zone(name: str) -> ZoneInfo:
    try:
        # Some hosts expose machine-specific files alongside named zones.
        if name in {"localtime", "posixrules"} or name.startswith(("posix/", "right/")):
            raise ValueError
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        raise fail(422, "invalid_time_zone", "Use a named time zone.") from None


def _utc(stamp: datetime) -> datetime:
    """Database timestamps are naive UTC."""
    if stamp.tzinfo is None:
        return stamp
    return stamp.astimezone(timezone.utc).replace(tzinfo=None)


def _local(stamp: datetime, zone: ZoneInfo) -> datetime:
    return stamp.replace(tzinfo=timezone.utc).astimezone(zone)


def validate_proposal(payload: ProposalInput, now: datetime) -> None:
    zone = _zone(payload.time_zone)
    if not 0 <= (_local(now, zone).date() - payload.date).days < 90:
        raise fail(422, "date_out_of_range", "Choose today or one of the preceding 89 local dates.")
    if payload.kind == "run" and payload.category == "indoor":
        raise fail(422, "invalid_category", "Choose outdoor or treadmill for a run.")
    start = payload.started_at
    if start is None:
        return
    if start.date() != payload.date:
        raise fail(422, "date_mismatch", "Use a start time on the proposed date.")
    # Round-trip through UTC: both offsets in a repeated hour are valid, but
    # neither offset in a skipped hour maps back to the supplied wall time.
    instant = _utc(start)
    if _local(instant, zone).utcoffset() != start.utcoffset():
        raise fail(422, "invalid_offset", "Check the local time and offset for this time zone.")
    if instant + timedelta(seconds=payload.duration_seconds) > now:
        raise fail(422, "future_finish", "Choose an activity that has already finished.")


def _resolve(proposal: AgentProposal, changes: Corrections, now: datetime) -> ProposalInput:
    if proposal.status != "pending" or proposal.expires_at <= now:
        raise fail(409, "not_pending", "Refresh this proposal before reviewing it.")
    for field in ("started_at", "category"):
        if getattr(proposal, field) is not None and field in changes.model_fields_set:
            raise fail(422, "fixed_field", "Only supply missing details.")
    start = changes.started_at
    if proposal.started_at is not None:
        start = _local(proposal.started_at, _zone(proposal.time_zone))
    category = proposal.category or changes.category
    if start is None or category is None:
        raise fail(422, "missing_fields", "Provide the missing start time and category.")
    payload = ProposalInput(
        kind=proposal.kind, date=proposal.date, time_zone=proposal.time_zone,
        distance_km=proposal.distance_km, duration_seconds=proposal.duration_seconds,
        started_at=start, category=category,
    )
    validate_proposal(payload, now)
    return payload


def _candidates(db, model, user_id, start):
    window = timedelta(minutes=15)
    return (
        db.query(model.id, model.started_at, model.distance_km, model.duration_seconds)
        .filter(model.user_id == user_id, model.started_at.between(start - window, start + window))
        .order_by(model.started_at, model.id)
    )


def _match(row, start, distance, seconds, *, importing=False):
    if row.distance_km is None or not isfinite(row.distance_km):
        return None
    # Both arrival orders use the proposed distance as the denominator.
    incoming, existing = Decimal(str(distance)), Decimal(str(row.distance_km))
    proposed = existing if importing else incoming
    if abs(incoming - existing) > proposed / 10:
        return None
    if row.started_at == start and incoming == existing and row.duration_seconds == seconds:
        return "exact"
    return "possible"


def matching_agent_activity(db, user_id, kind, started_at, distance_km, duration_seconds) -> str | None:
    """Classify a later import against this owner's approved agent entries."""
    model = {"run": Run, "walk": Walk}.get(kind)
    if model is None or started_at is None or distance_km is None or not isfinite(distance_km):
        return None
    start = _utc(started_at)
    result = None
    for row in _candidates(db, model, user_id, start).filter(model.source == "agent"):
        match = _match(row, start, distance_km, duration_seconds, importing=True)
        if match == "exact":
            return match
        if match:
            result = match
    return result


def _duplicates(db, proposal, start, zone, now):
    model = Run if proposal.kind == "run" else Walk
    saved = _candidates(db, model, proposal.user_id, start)
    pending = _candidates(db, AgentProposal, proposal.user_id, start).filter(
        AgentProposal.id != proposal.id,
        AgentProposal.kind == proposal.kind,
        AgentProposal.status == "pending",
        AgentProposal.expires_at > now,
    )
    matches, ids = [], []
    for is_pending, rows in ((False, saved), (True, pending)):
        for row in rows:
            match = _match(row, start, proposal.distance_km, proposal.duration_seconds)
            if match is None:
                continue
            ids.append(row.id)
            matches.append({
                "kind": proposal.kind, "started_at": _local(row.started_at, zone).isoformat(),
                "distance_km": row.distance_km, "duration_seconds": row.duration_seconds,
                "exact": match == "exact", "pending": is_pending,
            })
    return matches, ids


def _journey(db, proposal, start, *, lock):
    query = db.query(Journey).filter_by(user_id=proposal.user_id, status="active")
    if lock:
        query = query.populate_existing().with_for_update()
    journey = query.order_by(Journey.started_at.desc()).first()
    if journey is None or start < journey.started_at:
        return None, None, None
    # Same inclusive UTC calendar deadline as main._journey_expires_at.
    if (start.date() - journey.started_at.date()).days >= journey.max_days:
        return None, None, None

    # main._journey_progress rounds its result. Add the new distance before
    # rounding so the preview agrees with progress after insertion.
    distances = [
        km for model in (Run, Walk)
        for (km,) in db.query(model.distance_km).filter_by(
            user_id=proposal.user_id, journey_id=journey.id
        )
    ]
    covered = sum(distances)
    projected = round(sum([*distances, proposal.distance_km]), 2)
    view = {
        "tier": journey.tier, "covered_km": round(covered, 2), "projected_km": projected,
        "target_km": journey.target_distance_km,
        "would_complete": projected >= journey.target_distance_km,
    }
    state = (journey.id, journey.started_at.isoformat(), journey.max_days, covered, len(distances))
    return journey, view, state


def _review(db, proposal, changes, now, *, lock=False):
    payload = _resolve(proposal, changes, now)
    zone = _zone(payload.time_zone)
    start = _utc(payload.started_at)
    finish = start + timedelta(seconds=payload.duration_seconds)
    duplicates, duplicate_ids = _duplicates(db, proposal, start, zone, now)
    journey, projection, journey_state = _journey(db, proposal, start, lock=lock)
    view = {
        "started_at": _local(start, zone).isoformat(),
        "finished_at": _local(finish, zone).isoformat(),
        "category": payload.category, "duplicates": duplicates, "journey": projection,
    }
    # Include identities and unrounded progress without disclosing them in the preview.
    state = (
        proposal.id, proposal.version, proposal.connection_id, proposal.user_id,
        payload.model_dump(mode="json"), duplicate_ids, journey_state, view,
    )
    view["preview_version"] = hashlib.sha256(json.dumps(state, sort_keys=True).encode()).hexdigest()
    return view, start, finish, journey


def preview(db: Session, proposal: AgentProposal, changes: Corrections, now: datetime) -> dict:
    return _review(db, proposal, changes, now)[0]


def save(db: Session, proposal: AgentProposal, changes: Approval, now: datetime) -> Run | Walk:
    """Recheck under the caller's owner lock. Never commit or trigger Guide work."""
    view, start, finish, journey = _review(db, proposal, changes, now, lock=True)
    if changes.preview_version != view["preview_version"]:
        raise fail(409, "stale_preview", "Review the updated preview before approving.")
    saved = [row for row in view["duplicates"] if not row["pending"]]
    if any(row["exact"] for row in saved):
        raise fail(409, "exact_duplicate", "This activity is already saved.")
    if saved and not changes.confirm_distinct:
        raise fail(409, "possible_duplicate", "Confirm these are different activities.")

    fields = dict(
        duration_seconds=proposal.duration_seconds, distance_km=proposal.distance_km,
        started_at=start, category=view["category"], source="agent", external_id=proposal.id,
    )
    if proposal.kind == "run":
        # Match distanceToRunType in the Apple Health importer.
        bucket = next((key for key, km in RUN_DISTANCES.items() if proposal.distance_km <= km + 0.5), "21k")
        run = RunCreate(run_type=bucket, completed_at=finish, **fields)
        activity = crud.create_run(db, run, proposal.user_id, commit=False)
        activity.circles_share = False
        activity.neighbourhood_visibility = "off"
    else:
        activity = crud.create_walk(db, proposal.user_id, ended_at=finish, commit=False, **fields)
    proposal.started_at = start
    proposal.category = view["category"]
    if journey is not None:
        activity.journey_id = journey.id
        if view["journey"]["would_complete"]:
            journey.status = "completed"
            journey.completed_at = now
    db.flush()
    return activity
