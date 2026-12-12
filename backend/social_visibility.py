"""Activity visibility for social reads. Personal queries use the ordinary session."""

from datetime import datetime

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, with_loader_criteria

from models import Journey, Run, RunPhoto, UserAchievement, Walk, WalkPhoto


def circle_run_visible(viewer_id: int):
    """Legacy totals and albums include non-agent runs even when opted out of the feed."""
    return or_(
        Run.source.is_distinct_from("agent"),
        Run.user_id == viewer_id,
        Run.circles_share.is_(True),
    )


class SocialQueries:
    """Scope nested stats, streak, record and badge queries to one audience.

    Apply the criteria to each ORM query, including counts and joins. Never
    change the request session or the owner's activity and unlock history.
    """

    def __init__(self, db: Session, *criteria):
        self.db = db
        self.criteria = criteria

    def query(self, *entities):
        return self.db.query(*entities).options(*self.criteria)

    # get_achievements normally records new unlocks. A viewer's projection
    # must not stamp milestones on behalf of the runner.
    def bulk_save_objects(self, rows):
        if not all(isinstance(row, UserAchievement) for row in rows):
            raise TypeError("Social queries are read-only")

    def commit(self):
        pass


def circle_queries(db: Session, viewer_id: int):
    return SocialQueries(db, with_loader_criteria(Run, circle_run_visible(viewer_id)))


def profile_queries(db: Session, owner_id: int, shared_circle: bool, neighbourhood_ids: list[int]):
    # Use table columns inside the subqueries so loader criteria aren't
    # recursively applied (in particular when looking for hidden activities).
    runs, walks = Run.__table__.c, Walk.__table__.c
    shared = []
    if shared_circle:
        shared.append(runs.circles_share.is_(True))
    if neighbourhood_ids:
        shared.append(and_(runs.neighbourhood_visibility == "neighbourhood",
                           runs.id.in_(neighbourhood_ids)))
    run_visible = runs.source.is_distinct_from("agent")
    if shared:
        run_visible = or_(run_visible, and_(runs.user_id == owner_id, or_(*shared)))
    walk_visible = walks.source.is_distinct_from("agent")

    def photo_visible(activity, photo, activity_id, visible):
        return select(activity.id).where(
            activity.id == activity_id, activity.user_id == photo.user_id, visible
        ).correlate(photo).exists()

    def journey_distance(activity, visible):
        linked = and_(activity.journey_id == Journey.id, activity.user_id == Journey.user_id)
        hidden = select(activity.id).where(linked, ~visible).correlate(Journey).exists()
        distance = select(func.coalesce(func.sum(activity.distance_km), 0)).where(
            linked, visible
        ).correlate(Journey).scalar_subquery()
        return hidden, distance

    # Keep manual completions as before unless a private activity contributed.
    hidden_run, run_km = journey_distance(runs, run_visible)
    hidden_walk, walk_km = journey_distance(walks, walk_visible)
    journey_visible = or_(
        ~(hidden_run | hidden_walk),
        run_km + walk_km >= Journey.target_distance_km,
    )
    return SocialQueries(
        db,
        with_loader_criteria(Run, run_visible),
        with_loader_criteria(Walk, walk_visible),
        with_loader_criteria(RunPhoto, photo_visible(runs, RunPhoto, RunPhoto.run_id, run_visible)),
        with_loader_criteria(WalkPhoto, photo_visible(walks, WalkPhoto, WalkPhoto.walk_id, walk_visible)),
        with_loader_criteria(Journey, journey_visible),
    )


def private_zen_unlock(view: SocialQueries, owner, threshold: float) -> bool:
    """Zen is stored on User, unlike badges calculated from visible activities."""
    if not owner.zen_unlocked_at:
        return False
    start = datetime(owner.zen_unlocked_at.year, 1, 1)
    window = (Run.user_id == owner.id, Run.completed_at >= start,
              Run.completed_at < datetime(start.year + 1, 1, 1))
    if not view.db.query(Run.id).filter(*window, Run.source == "agent").first():
        return False
    visible_km = view.query(func.sum(Run.distance_km)).filter(*window).scalar() or 0
    total_km = view.db.query(func.sum(Run.distance_km)).filter(*window).scalar() or 0
    return visible_km < threshold <= total_km
