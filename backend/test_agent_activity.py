"""Proposal domain tests. All data lives in a dedicated in-memory database."""

import os
import unittest
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session


class ActivityTests(unittest.TestCase):
    now = datetime(2026, 11, 2, 12)
    fields = dict(kind="walk", date="2026-11-01", time_zone="America/New_York",
                  distance_km=4, duration_seconds=3600)
    changes = dict(started_at="2026-11-01T01:30:00-04:00", category="outdoor")

    @classmethod
    def setUpClass(cls):
        with patch.dict(os.environ, DATABASE_URL="sqlite://", SECRET_KEY="activity-test-only"):
            import agent_activity
            from database import Base
        cls.api = agent_activity
        cls.metadata = Base.metadata

    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        self.metadata.create_all(engine)
        self.db = self.enterContext(Session(engine, autoflush=False))
        self.proposal = SimpleNamespace(
            **self.api.ProposalInput(**self.fields).model_dump(),
            id="first", user_id=1, connection_id="phone", version=1, status="pending",
            expires_at=self.now + timedelta(hours=1),
        )

    def review(self, **fields):
        return self.api.preview(self.db, self.proposal, self.api.Corrections(**fields), self.now)

    def approve(self, view, **fields):
        approval = self.api.Approval(**fields, preview_version=view["preview_version"])
        return self.api.save(self.db, self.proposal, approval, self.now)

    def rejects(self, code, fn, *args, **kwargs):
        # Check domain errors independently of the API's exception formatting.
        with patch.object(self.api, "fail", return_value=ValueError(code)) as fail:
            with self.assertRaises(ValueError):
                fn(*args, **kwargs)
            self.assertEqual(fail.call_args.args[1], code)

    def test_strict_payloads(self):
        for change in (
            dict(unknown=True), dict(kind="bike"), dict(date=0), dict(date="20261101"),
            dict(distance_km=True), dict(distance_km="4"), dict(distance_km=float("nan")),
            dict(distance_km=0), dict(distance_km=201), dict(duration_seconds=1.5),
            dict(duration_seconds="3600"), dict(duration_seconds=86401), dict(started_at=1000),
            dict(started_at="2026-11-01T01:30:00"), dict(category="trail"),
        ):
            with self.subTest(change=change), self.assertRaises(ValidationError):
                self.api.ProposalInput(**(self.fields | change))
        with self.assertRaises(ValidationError):
            self.api.Approval(preview_version="v", confirm_distinct="true")

    def test_local_date_bounds_and_impossible_times(self):
        def validate(now, **fields):
            self.api.validate_proposal(self.api.ProposalInput(**(self.fields | fields)), now)

        now = datetime(2026, 3, 9, 1)  # Still March 8 in New York.
        validate(now, date=date(2026, 3, 8) - timedelta(days=89))
        self.rejects("date_out_of_range", validate, now, date=date(2026, 3, 8) - timedelta(days=90))
        self.rejects("date_out_of_range", validate, now, date="2026-03-09")
        self.rejects("invalid_time_zone", validate, now, time_zone="Not/AZone")
        for offset in ("-04:00", "-05:00"):
            self.rejects("invalid_offset", validate, now, date="2026-03-08",
                         started_at="2026-03-08T02:30:00" + offset)
        self.rejects("future_finish", validate, now, date="2026-03-08",
                     started_at="2026-03-08T20:30:00-04:00")
        self.rejects("date_mismatch", self.review, started_at="2026-11-02T01:30:00-05:00",
                     category="outdoor")
        self.proposal.kind = "run"
        self.rejects("invalid_category", self.review, **(self.changes | dict(category="indoor")))
        self.proposal.category = "outdoor"
        self.rejects("fixed_field", self.review, **self.changes)
        self.rejects("missing_fields", self.review)

    def test_repeated_hour_and_later_import(self):
        early = self.review(**self.changes)
        self.assertEqual(early["finished_at"], "2026-11-01T01:30:00-05:00")
        self.assertIsNone(self.proposal.started_at)
        late = self.changes | dict(started_at=early["finished_at"])
        self.assertEqual(self.review(**late)["finished_at"], "2026-11-01T02:30:00-05:00")
        self.rejects("stale_preview", self.approve, early, **late)
        walk = self.approve(early, **self.changes)
        self.assertEqual(walk.started_at, datetime(2026, 11, 1, 5, 30))
        self.assertEqual(walk.ended_at, datetime(2026, 11, 1, 6, 30))
        self.assertEqual(walk.avg_pace_seconds_per_km, 900)
        self.assertEqual((walk.source, walk.external_id), ("agent", "first"))
        match = self.api.matching_agent_activity
        start = walk.started_at.replace(tzinfo=timezone.utc)
        self.assertEqual(match(self.db, 1, "walk", start, 4, 3600), "exact")
        self.assertEqual(match(self.db, 1, "walk", start + timedelta(minutes=15), 3.6, 45), "possible")
        self.assertIsNone(match(self.db, 1, "walk", start, 4.41, 3600))
        self.assertIsNone(match(self.db, 2, "walk", start, 4, 3600))
        self.assertIsNone(match(self.db, 1, "run", start, 4, 3600))
        self.db.rollback()
        self.assertEqual(self.db.query(self.api.Walk).count(), 0)

    def test_duplicate_guards(self):
        original = self.review(**self.changes)
        walk = self.api.Walk(user_id=1, source="apple_health", started_at=datetime(2026, 11, 1, 5, 15),
                             distance_km=4.4, duration_seconds=1800)
        self.db.add(walk)
        self.db.flush()
        self.rejects("stale_preview", self.approve, original, **self.changes, confirm_distinct=True)
        possible = self.review(**self.changes)
        self.rejects("possible_duplicate", self.approve, possible, **self.changes)
        walk.started_at, walk.distance_km, walk.duration_seconds = datetime(2026, 11, 1, 5, 30), 4, 3600
        self.db.flush()
        self.rejects("exact_duplicate", self.approve, self.review(**self.changes),
                     **self.changes, confirm_distinct=True)
        self.assertEqual(self.db.query(self.api.Walk).count(), 1)

    def test_backdated_run_completion_and_rollback(self):
        self.proposal.kind = "run"
        self.proposal.distance_km = 3.501
        self.proposal.started_at = datetime(2026, 11, 1, 23, 59, 59, 999999)
        self.proposal.category = "treadmill"
        before = self.review()
        journey = self.api.Journey(user_id=1, name="Test", started_at=datetime(2026, 11, 1, 8),
                                   max_days=1, status="active", tier="20k", target_distance_km=20)
        self.db.add(journey)
        self.db.flush()
        self.db.add(self.api.Walk(user_id=1, distance_km=16.4949, journey_id=journey.id,
                                  duration_seconds=9000, started_at=datetime(2026, 11, 1, 9)))
        self.db.commit()
        self.rejects("stale_preview", self.approve, before)
        view = self.review()
        self.assertEqual(view["journey"], dict(tier="20k", covered_km=16.49, projected_km=20,
                                               target_km=20, would_complete=True))
        run = self.approve(view)
        self.assertEqual((run.run_type, run.distance_km, run.journey_id), ("5k", 3.501, journey.id))
        self.assertFalse(run.circles_share)
        self.assertEqual(run.neighbourhood_visibility, "off")
        self.assertEqual((journey.status, journey.completed_at), ("completed", self.now))
        self.db.rollback()
        self.assertEqual(self.db.query(self.api.Run).count(), 0)
        self.assertEqual(journey.status, "active")
        self.proposal.started_at += timedelta(microseconds=1)
        self.assertIsNone(self.review()["journey"])
