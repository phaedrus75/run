"""Read-only journal summaries for a single connected agent."""

from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
import hmac
import json
from math import fsum
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, BeforeValidator, WithJsonSchema
from sqlalchemy import or_

from achievements import ACHIEVEMENTS
from agent_core import AgentContext, agent_access, fail
from models import Run, UserAchievement, Walk
from schemas import UTCDateTime


router = APIRouter()

# Explicitly opt sources in, so a new importer doesn't silently become visible.
ZENRUN_SOURCES = ("live", "manual", "agent")


class AgentReport(BaseModel):
    as_of: Annotated[UTCDateTime, WithJsonSchema({"type": "string", "format": "date-time"})]
    time_zone: str
    coverage: Literal["full_journal", "zenrun_only", "unavailable"]
    coverage_note: str | None


def _report(ctx: AgentContext, zone: ZoneInfo):
    # Describe the scope, without disclosing whether a particular day had imports.
    return dict(
        as_of=ctx.now, time_zone=zone.key,
        coverage="full_journal" if ctx.include_imports else "zenrun_only",
        coverage_note=None if ctx.include_imports else (
            "ZenRun entries only. Imported workouts are excluded. "
            "Totals and journey progress may differ from the full journal."
        ),
    )


class ActivityTotals(BaseModel):
    count: int
    distance_km: float
    duration_seconds: int


class WeeklySummary(AgentReport):
    week_start: date
    week_end_exclusive: date
    runs: ActivityTotals
    walks: ActivityTotals


class ActivityItem(BaseModel):
    kind: Literal["run", "walk"]
    date: date
    distance_km: float
    duration_seconds: int


class ActivityPage(AgentReport):
    items: list[ActivityItem]
    next_cursor: str | None


class JourneyProgress(BaseModel):
    tier: str
    target_km: float
    covered_km: float
    remaining_km: float
    day: int | None
    max_days: int
    is_expired: bool


class ActiveJourney(AgentReport):
    journey: JourneyProgress | None


class MilestoneItem(BaseModel):
    id: str
    title: str
    date: date


class MilestonePage(AgentReport):
    items: list[MilestoneItem]
    next_cursor: str | None


def _parse_date(value):
    # Pydantic also accepts Unix timestamps and midnight date-times by default.
    if value is None:
        return None
    try:
        parsed = date.fromisoformat(value)
        if parsed.isoformat() == value:
            return parsed
    except ValueError:
        pass
    raise fail(422, "invalid_date", "Use a calendar date in YYYY-MM-DD format.")


def _parse_limit(value):
    text = str(value)
    if len(text) <= 2 and text.isascii() and text.isdecimal() and 1 <= int(text) <= 50:
        return int(text)
    raise fail(422, "invalid_limit", "Use a whole number from 1 to 50.")


Anchor = Annotated[date | None, BeforeValidator(_parse_date), Query(
    description="Any date in the requested week, within the last 90 local dates including today."
)]
Since = Annotated[date | None, BeforeValidator(_parse_date), Query(
    description="First local date to include, within the last 90 dates including today."
)]
Limit = Annotated[int, Query(ge=1, le=50), BeforeValidator(_parse_limit)]
Cursor = Annotated[str | None, Query(description="Pass the previous next_cursor with the same since date.")]


def _local_date(instant: datetime, zone: ZoneInfo) -> date:
    return instant.replace(tzinfo=timezone.utc).astimezone(zone).date()


def _calendar(ctx: AgentContext, request: Request, allowed: tuple[str, ...], anchor=None):
    params = request.query_params
    if any(key not in allowed or len(params.getlist(key)) != 1 for key in params):
        raise fail(422, "invalid_query", "Use only the documented parameters, once each.")
    try:
        zone = ZoneInfo(ctx.connection.time_zone)
    except (ZoneInfoNotFoundError, ValueError, TypeError, OSError):
        raise fail(422, "invalid_time_zone", "Set a valid time zone for this connection in ZenRun.")
    today = _local_date(ctx.now, zone)
    if anchor is not None and not 0 <= (today - anchor).days < 90:
        raise fail(422, "date_out_of_range", "Choose today or one of the previous 89 local dates.")
    return zone, today


@dataclass(frozen=True)
class _Activity:
    finished: datetime
    kind: Literal["run", "walk"]
    row_id: int
    local_date: date
    km: float
    seconds: int


def _activities(ctx: AgentContext, zone: ZoneInfo, first: date, end: date):
    # Narrow in UTC, then compare actual local dates. A zone's midnight
    # can be skipped or repeated. Derive missing finishes in elapsed seconds.
    earliest = datetime.combine(first, datetime.min.time()) - timedelta(days=1)
    latest = min(ctx.now, datetime.combine(end, datetime.min.time()) + timedelta(days=1))
    for kind, model, finish in (("run", Run, Run.completed_at), ("walk", Walk, Walk.ended_at)):
        query = ctx.db.query(
            model.id, model.started_at, finish, model.distance_km, model.duration_seconds
        ).filter(
            model.user_id == ctx.connection.user_id,
            or_(finish.between(earliest, latest), finish.is_(None) & (model.started_at <= latest)),
        )
        if not ctx.include_imports:
            query = query.filter(model.source.in_(ZENRUN_SOURCES))
        for row_id, started, finished, km, seconds in query:
            if finished is None:
                finished = started + timedelta(seconds=seconds)
            if finished > ctx.now:
                continue
            local_date = _local_date(finished, zone)
            if first <= local_date < end:
                yield _Activity(finished, kind, row_id, local_date, km, seconds)


def _page(ctx, rows, first, limit, cursor, identity):
    # Match the previous page's last row in the bounded, owner-filtered
    # result. Inserting a newer workout won't shift the next page. The
    # digest contains no timestamp, and is never used to authorise a read.
    connection = ctx.connection

    def token(row):
        scope = [connection.user_id, connection.time_zone, ctx.include_imports, first.isoformat(), identity(row)]
        return hmac.new(connection.id.encode(), json.dumps(scope).encode(), "sha256").hexdigest()

    start = 0
    if cursor is not None:
        for index, row in enumerate(rows):
            if token(row) == cursor:
                start = index + 1
                break
        else:
            raise fail(422, "invalid_cursor", "Restart this list without a cursor.")
    page = rows[start:start + limit]
    return page, token(page[-1]) if start + limit < len(rows) else None


@router.get("/summary", operation_id="get_weekly_summary", response_model=WeeklySummary)
def weekly_summary(request: Request, week_of: Anchor = None, ctx: AgentContext = Depends(agent_access)):
    """Get separate run and walk totals for a Monday–Sunday week, defaulting to this week.

    Count workouts by finish date in the connection's time zone. Include the coverage
    note in your answer. A zero in a ZenRun-only report is not a zero for all workouts.
    Distances are in kilometres and durations in seconds.
    """
    zone, today = _calendar(ctx, request, ("week_of",), week_of)
    anchor = week_of or today
    first = anchor - timedelta(days=anchor.weekday())
    end = first + timedelta(days=7)
    rows = list(_activities(ctx, zone, first, end))

    def totals(kind):
        matching = [r for r in rows if r.kind == kind]
        return ActivityTotals(
            count=len(matching),
            distance_km=round(fsum(r.km for r in matching), 2),
            duration_seconds=sum(r.seconds for r in matching),
        )

    return WeeklySummary(
        **_report(ctx, zone), week_start=first, week_end_exclusive=end,
        runs=totals("run"), walks=totals("walk"),
    )


@router.get("/activities", operation_id="list_activities", response_model=ActivityPage)
def activities(
    request: Request, since: Since = None, limit: Limit = 20, cursor: Cursor = None,
    ctx: AgentContext = Depends(agent_access),
):
    """List completed runs and walks, newest first. Include the coverage note in your answer.

    Defaults to seven local dates including today. Each item gives the local finish
    date, kilometres and seconds. Stop when next_cursor is null.
    """
    zone, today = _calendar(ctx, request, ("since", "limit", "cursor"), since)
    first = since or today - timedelta(days=6)
    rows = sorted(
        _activities(ctx, zone, first, today + timedelta(days=1)),
        key=lambda r: (r.finished, r.kind, r.row_id), reverse=True,
    )
    page, next_cursor = _page(ctx, rows, first, limit, cursor, lambda r: (r.kind, r.row_id))
    return ActivityPage(
        **_report(ctx, zone), next_cursor=next_cursor,
        items=[ActivityItem(kind=r.kind, date=r.local_date, distance_km=round(r.km, 2),
                            duration_seconds=r.seconds) for r in page],
    )


@router.get("/journeys/active", operation_id="get_active_journey", response_model=ActiveJourney)
def active_journey(request: Request, ctx: AgentContext = Depends(agent_access)):
    """Get the active journey's day, target, kilometres covered and kilometres remaining.

    No active journey means journey is null. Day counts UTC calendar days from the
    start, including rest days. An expired journey has is_expired true and day null.
    For zenrun_only, both distances exclude imports. Refer to ZenRun for the full progress.
    """
    # The app's full response builder reconciles attributions and can write.
    from main import _get_active_journey, _journey_expires_at, _journey_progress

    zone, _ = _calendar(ctx, request, ())
    journey = _get_active_journey(ctx.db, ctx.connection.user_id)
    result = None
    if journey is not None:
        sources = None if ctx.include_imports else ZENRUN_SOURCES
        covered = _journey_progress(ctx.db, journey, sources=sources)["accumulated_km"]
        deadline = _journey_expires_at(journey)
        expired = deadline is not None and ctx.now > deadline
        # Match the app's day brief and deadline, not its distinct activity count.
        day = max(1, (ctx.now.date() - journey.started_at.date()).days + 1)
        result = JourneyProgress(
            tier=journey.tier, target_km=round(journey.target_distance_km, 2),
            covered_km=covered, remaining_km=max(0, round(journey.target_distance_km - covered, 2)),
            day=None if expired else day, max_days=journey.max_days, is_expired=expired,
        )
    return ActiveJourney(**_report(ctx, zone), journey=result)


# Only public catalogue names from run, walk and journey categories. Never
# call get_achievements: it calculates and persists newly unlocked honours.
_PUBLIC_TITLES = {
    key: badge["name"] for key, badge in ACHIEVEMENTS.items()
    if not badge.get("legacy") and badge["category"] in {
        "milestone", "distance", "distance_type", "specialist", "streak", "goals",
        "category", "dedication", "pr", "zen", "walking", "journey",
    }
}


@router.get("/milestones", operation_id="list_milestones", response_model=MilestonePage)
def milestones(
    request: Request, since: Since = None, limit: Limit = 20, cursor: Cursor = None,
    ctx: AgentContext = Depends(agent_access),
):
    """List already unlocked run, walk and journey honours, newest first.

    Defaults to 30 local dates including today. Items contain a catalogue ID,
    public title and local unlock date. Stop when next_cursor is null.
    If coverage is unavailable, do not infer that the runner has no milestones.
    """
    zone, today = _calendar(ctx, request, ("since", "limit", "cursor"), since)
    # Awards store the unlock date but not the contributing activities. Even an
    # old import outside the requested dates can contribute to a lifetime award.
    if not ctx.include_imports and any(
        ctx.db.query(model.id).filter(
            model.user_id == ctx.connection.user_id,
            or_(model.source.is_(None), model.source.not_in(ZENRUN_SOURCES)),
        ).first() is not None for model in (Run, Walk)
    ):
        return MilestonePage(
            as_of=ctx.now, time_zone=zone.key, items=[], next_cursor=None, coverage="unavailable",
            coverage_note="ZenRun cannot verify which activities earned each milestone. Check milestones in ZenRun.",
        )
    first = since or today - timedelta(days=29)
    earliest = datetime.combine(first, datetime.min.time()) - timedelta(days=1)
    award = UserAchievement
    query = ctx.db.query(award.id, award.achievement_id, award.unlocked_at).filter(
        award.user_id == ctx.connection.user_id,
        award.achievement_id.in_(_PUBLIC_TITLES.keys()),
        award.unlocked_at.between(earliest, ctx.now),
    ).order_by(award.unlocked_at.desc(), award.id.desc())
    rows = [r for r in query if _local_date(r.unlocked_at, zone) >= first]
    page, next_cursor = _page(ctx, rows, first, limit, cursor, lambda r: ("milestone", r.id))
    return MilestonePage(
        **_report(ctx, zone), next_cursor=next_cursor,
        items=[MilestoneItem(id=r.achievement_id, title=_PUBLIC_TITLES[r.achievement_id],
                             date=_local_date(r.unlocked_at, zone)) for r in page],
    )
