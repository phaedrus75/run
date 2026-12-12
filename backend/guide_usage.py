"""Count Guide usage for one completed UTC week, without reading chat text.

Run from backend: python guide_usage.py YYYY-MM-DD (Monday).
Save the aggregate before changing the UI. Opt-outs, deleted history and
late workout imports can affect any later reconstruction of that week.
"""

from argparse import ArgumentParser
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import func, select, union
from sqlalchemy.orm import Session

from database import SessionLocal
from models import CoachMessage, Run, User, Walk


def weekly_counts(db: Session, monday: date) -> dict:
    if monday.weekday() != 0:
        raise ValueError("Choose a Monday")
    start = datetime.combine(monday, datetime.min.time())
    end = start + timedelta(days=7)
    if end.date() > datetime.now(timezone.utc).date():
        raise ValueError("Choose a completed week")

    active = union(
        select(Run.user_id).where(Run.completed_at >= start, Run.completed_at < end),
        select(Walk.user_id).where(Walk.ended_at >= start, Walk.ended_at < end),
    ).subquery()
    senders = select(CoachMessage.user_id).where(
        CoachMessage.role == "user", CoachMessage.created_at >= start,
        CoachMessage.created_at < end,
    ).distinct().subquery()
    counts = select(func.count(User.id), func.count(senders.c.user_id)).select_from(User).join(
        active, active.c.user_id == User.id,
    ).outerjoin(senders, senders.c.user_id == User.id).where(
        User.coach_enabled.is_(True), User.coach_consent_at < end, User.is_active.is_(True),
    )
    runners, chatters = db.execute(counts).one()
    return {"week": monday.isoformat(), "active_opted_in": runners, "unique_senders": chatters}


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("monday", type=date.fromisoformat)
    args = parser.parse_args()
    with SessionLocal() as session:
        try:
            print(weekly_counts(session, args.monday))
        except ValueError as error:
            parser.error(str(error))
