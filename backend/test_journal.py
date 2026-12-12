"""Build 1 API checks. Run in a fresh Python process; never use a developer DB."""

import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from unittest.mock import patch

from fastapi import Depends
from fastapi.testclient import TestClient


class JournalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        url = f"sqlite:///{directory.name}/journal.sqlite"
        # main runs schema upgrades on import, so isolate the engine first.
        with patch.dict(os.environ, DATABASE_URL=url, SECRET_KEY="journal-test-only"):
            import database
            if str(database.engine.url) != url:
                raise RuntimeError("Run test_journal in an isolated Python process")
            import main
        cls.api = main
        cls.session = staticmethod(database.SessionLocal)
        cls.addClassCleanup(database.engine.dispose)

    def setUp(self):
        api = self.api
        api.Base.metadata.drop_all(bind=api.engine)
        api.Base.metadata.create_all(bind=api.engine)
        with self.session() as db:
            db.add_all(api.User(id=i, email=f"runner{i}@example.test", hashed_password="unused")
                       for i in (1, 2, 3))
            db.commit()
        self.runner = 1

        def test_runner(db=Depends(api.get_db)):
            return db.get(api.User, self.runner)

        api.app.dependency_overrides[api.require_auth] = test_runner
        self.addCleanup(api.app.dependency_overrides.pop, api.require_auth)
        self.client = self.enterContext(TestClient(api.app))

    def request(self, path, payload=None):
        response = self.client.get(path) if payload is None else self.client.post(path, json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_import_retries_are_scoped_to_runner_and_provider(self):
        workout = dict(duration_seconds=1800, distance_km=5, source="apple_health", avg_hr_bpm=132)
        run = dict(workout, run_type="5k", external_id="run-a")
        walk = dict(workout, external_id="walk-b")
        for path, payload in (("/runs", run), ("/walks", walk)):
            with ThreadPoolExecutor(max_workers=3) as pool:
                saved = list(pool.map(lambda _: self.request(path, payload), range(3)))
            self.assertEqual(len({row["id"] for row in saved}), 1)
            self.assertEqual(len(self.request(path)), 1)
            self.assertEqual(saved[0]["avg_hr_bpm"], 132)
        ids = "/me/imported-workout-ids"
        self.assertEqual(self.request(ids)["external_ids"], ["run-a", "walk-b"])
        self.assertEqual(self.client.post("/walks", json=run).status_code, 409)
        self.request("/runs", dict(run, source="health_connect"))
        self.assertEqual(len(self.request("/runs")), 2)
        self.runner = 2
        self.assertEqual(self.request(ids)["count"], 0)
        self.request("/runs", run)
        self.assertEqual(self.request(ids)["external_ids"], ["run-a"])

    def test_populated_upgrade_preserves_history_and_legacy_weight_sync(self):
        gym = {"exercises": [{"name": "Squat", "weight_kg": 30, "sets": [{"reps": 6}]}]}
        self.request("/gym/workouts", gym)
        self.request("/steps", {"step_count": 15001, "recorded_date": "2025-06-04", "notes": "park"})
        self.request("/weights", {"weight_lbs": 162, "notes": "first"})
        weight = dict(weight_lbs=161, source="apple_health", external_id="scale-1")
        self.request("/weights", weight)
        self.request("/runs", dict(run_type="3k", duration_seconds=1000, source="manual"))
        # Simulate a populated installation before workout enrichment.
        with self.api.engine.begin() as conn:
            conn.exec_driver_sql("ALTER TABLE runs DROP COLUMN avg_hr_bpm")
            conn.exec_driver_sql("ALTER TABLE walks DROP COLUMN splits_json")
            conn.exec_driver_sql("ALTER TABLE users DROP COLUMN max_hr_age")
        self.api.run_migrations()
        self.api.run_migrations()
        self.request("/weights", weight)
        self.assertEqual(self.request("/gym/workouts")[0]["exercises"], gym["exercises"])
        self.assertEqual(self.request("/steps")[0]["notes"], "park")
        self.assertCountEqual([w["source"] for w in self.request("/weights")], ["manual", "apple_health"])
        self.assertEqual(self.request("/me/imported-workout-ids?kind=weight")["external_ids"], ["scale-1"])
        self.assertEqual(self.request("/runs")[0]["source"], "manual")
        self.assertEqual(self.request("/walks"), [])
        self.runner = 2
        for path in ("/gym/workouts", "/steps", "/weights", "/runs"):
            self.assertEqual(self.request(path), [])

    def test_backfill_counts_once_inside_the_original_journey_window(self):
        journey = self.request("/journeys", dict(name="Trail", tier="50k", as_planned=True))
        self.assertEqual(journey["status"], "planned")
        path = f"/journeys/{journey['id']}"
        self.request(path + "/start", {})
        with self.session() as db:
            db.get(self.api.Journey, journey["id"]).started_at = datetime(2025, 6, 2, 8)
            db.commit()
        sample = dict(source="apple_health", duration_seconds=1800, distance_km=4)
        walk = dict(sample, external_id="walk", started_at="2025-06-03T07:00:00Z",
                    ended_at="2025-06-03T07:30:00Z", route_polyline="_p~iF~ps|U_ulLnnqC_mqNvxq`@")
        self.request("/walks", walk)
        self.request("/walks", walk)
        for day in ("01", "02", "05"):
            self.request("/runs", dict(sample, run_type="5k", external_id=day,
                                      started_at=f"2025-06-{day}T09:00:00Z",
                                      completed_at=f"2025-06-{day}T09:30:00Z"))
        progress = self.request(path)
        self.assertEqual(progress["accumulated_km"], 8)
        self.assertEqual(progress["activity_count"], 2)
        self.assertEqual(len(self.request("/me/journey-map-context")["recent_routes"]), 1)

    def test_guide_counts_only_distinct_active_opted_in_senders(self):
        from guide_usage import weekly_counts
        monday = date(2025, 6, 2)
        stamp = datetime(2025, 6, 3)
        with self.session() as db:
            for runner in (1, 2, 3):
                user = db.get(self.api.User, runner)
                user.coach_enabled = runner != 3
                user.coach_consent_at = stamp
                db.add(self.api.Walk(user_id=runner, distance_km=2, duration_seconds=1500, ended_at=stamp))
            for runner, role in ((1, "user"), (1, "user"), (2, "assistant"), (3, "user")):
                db.add(self.api.CoachMessage(user_id=runner, role=role, content="test", created_at=stamp))
            db.commit()
            self.assertEqual(weekly_counts(db, monday), {
                "week": "2025-06-02", "active_opted_in": 2, "unique_senders": 1,
            })
        self.assertEqual(len(self.request("/coach/chat/history")), 2)
        self.assertEqual(self.client.delete("/coach/opt-in").status_code, 200)
        self.assertEqual(self.client.get("/coach/chat/history").status_code, 403)
        self.request("/coach/opt-in", {"accepted": True})
        self.assertEqual(len(self.request("/coach/chat/history")), 2)
