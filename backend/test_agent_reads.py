"""Exercise the four agent GETs with an isolated database and fixed UTC clock."""

from datetime import datetime, timedelta
import os
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, null
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool


class AgentReadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Import main's real journey helpers against a disposable engine:
        # main runs schema creation and migrations at import time.
        cls.engine = create_engine(
            "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False},
        )
        cls.addClassCleanup(cls.engine.dispose)
        with patch.dict(os.environ, DATABASE_URL="sqlite://", SECRET_KEY="agent-read-tests"):
            import database
            with patch.multiple(database, engine=cls.engine, SessionLocal=sessionmaker(cls.engine)):
                import main
                import agent_reads
                import models

        cls.models = models
        cls.reads = agent_reads
        cls.tables = [model.__table__ for model in (
            models.Run, models.Walk, models.Journey, models.UserAchievement,
        )]

    def setUp(self):
        for table in self.tables:
            table.drop(self.engine, checkfirst=True)
            table.create(self.engine)
        self.db = self.enterContext(Session(self.engine))
        self.ctx = SimpleNamespace(
            db=self.db, include_imports=False,
            connection=SimpleNamespace(id="connection-one", user_id=1, time_zone="America/New_York"),
            now=datetime(2026, 3, 9, 4, 30),  # Monday 00:30 after the spring clock change
        )
        self.app = FastAPI()
        self.app.include_router(self.reads.router, prefix="/agent/v1")
        self.app.dependency_overrides[self.reads.agent_access] = lambda: self.ctx
        self.client = self.enterContext(TestClient(self.app))

    def save(self, *objects):
        self.db.add_all(objects)
        self.db.commit()

    def run_row(self, finish, km, seconds=300, user=1, **kwargs):
        return self.models.Run(
            user_id=user, run_type="5k", completed_at=finish, distance_km=km,
            duration_seconds=seconds, **kwargs,
        )

    def walk_row(self, finish, km, seconds=600, user=1, **kwargs):
        return self.models.Walk(
            user_id=user, ended_at=finish, distance_km=km, duration_seconds=seconds, **kwargs,
        )

    def unlock(self, key, instant, user=1):
        return self.models.UserAchievement(user_id=user, achievement_id=key, unlocked_at=instant)

    def get(self, path, status=200, *, unavailable=False, **params):
        response = self.client.get("/agent/v1/" + path, params=params)
        self.assertEqual(response.status_code, status, response.text)
        if status != 200:
            return response.text
        body = response.json()
        self.assertEqual(body.pop("as_of"), self.ctx.now.isoformat() + "+00:00")
        self.assertEqual(body.pop("time_zone"), self.ctx.connection.time_zone)
        coverage, note = body.pop("coverage"), body.pop("coverage_note")
        if unavailable:
            self.assertEqual(coverage, "unavailable")
            self.assertIn("milestone", note)
        elif self.ctx.include_imports:
            self.assertEqual(coverage, "full_journal")
            self.assertIsNone(note)
        else:
            self.assertEqual(coverage, "zenrun_only")
            self.assertIn("Imported workouts are excluded", note)
        return body

    def test_connector_contract_and_empty_journal(self):
        spec = self.app.openapi()
        paths = spec["paths"]
        self.assertEqual(set(paths), {
            "/agent/v1/summary", "/agent/v1/activities",
            "/agent/v1/journeys/active", "/agent/v1/milestones",
        })
        ids = set()
        for path, operations in paths.items():
            self.assertEqual(set(operations), {"get"})
            operation = operations["get"]
            self.assertTrue(operation["description"])
            ids.add(operation["operationId"])
            params = {p["name"]: p["schema"] for p in operation.get("parameters", [])}
            self.assertNotIn("user_id", params)
            if path.endswith(("/activities", "/milestones")):
                self.assertEqual(params["limit"]["minimum"], 1)
                self.assertEqual(params["limit"]["maximum"], 50)
                self.assertEqual(params["limit"]["default"], 20)
            response = operation["responses"]["200"]["content"]["application/json"]["schema"]
            schema = spec["components"]["schemas"][response["$ref"].split("/")[-1]]
            self.assertEqual(schema["properties"]["as_of"]["format"], "date-time")
            self.get(path.removeprefix("/agent/v1/"), 422, user_id=2)
        self.assertEqual(len(ids), 4)
        zero = {"count": 0, "distance_km": 0, "duration_seconds": 0}
        self.assertEqual(self.get("summary"), {
            "week_start": "2026-03-09", "week_end_exclusive": "2026-03-16",
            "runs": zero, "walks": zero,
        })
        for path in ("activities", "milestones"):
            self.assertEqual(self.get(path), {"items": [], "next_cursor": None})
        self.assertEqual(self.get("journeys/active"), {"journey": None})

    def test_summary_uses_finish_time_and_sums_before_rounding(self):
        self.ctx.include_imports = True
        midnight = datetime(2026, 3, 9, 4)
        self.save(
            self.run_row(midnight, 1.004, source="apple_health", circles_share=False),
            self.run_row(null(), 2.004, started_at=midnight - timedelta(seconds=299)),
            self.walk_row(None, 4.123, started_at=midnight - timedelta(minutes=10)),
            self.walk_row(midnight - timedelta(microseconds=1), 10, started_at=midnight),
            self.run_row(datetime(2026, 3, 2, 5), 7),
            self.run_row(datetime(2026, 3, 2, 4, 59), 12),
            self.run_row(self.ctx.now + timedelta(seconds=1), 11),
            self.walk_row(self.ctx.now, 9, user=2),
            self.run_row(self.ctx.now, 8, user=2),
        )
        current = self.get("summary")
        self.assertEqual(current["runs"], {"count": 2, "distance_km": 3.01, "duration_seconds": 600})
        self.assertEqual(current["walks"], {"count": 1, "distance_km": 4.12, "duration_seconds": 600})
        previous = self.get("summary", week_of="2026-03-08")
        self.assertEqual(previous["week_start"], "2026-03-02")
        self.assertEqual(previous["week_end_exclusive"], "2026-03-09")
        self.assertEqual(previous["walks"]["distance_km"], 10)
        self.assertEqual(previous["runs"]["distance_km"], 7)

    def test_activities_local_seven_dates_and_disclosure(self):
        self.ctx.include_imports = True
        start = datetime(2026, 3, 3, 5)
        self.save(
            self.run_row(start - timedelta(seconds=1), 10),
            self.walk_row(None, 2.418, started_at=start - timedelta(minutes=10),
                          notes="home", mood="good", avg_hr_bpm=120, route_polyline="private"),
            self.run_row(datetime(2026, 3, 9, 3, 59), 1.129, source="apple_health",
                         external_id="private", calories_kcal=50, start_lat=1, start_lng=2),
            self.run_row(null(), 4, started_at=self.ctx.now - timedelta(seconds=300)),
            self.walk_row(self.ctx.now + timedelta(microseconds=1), 5),
            self.run_row(self.ctx.now, 6, user=2),
        )
        self.assertEqual(self.get("activities"), {
            "items": [
                {"kind": "run", "date": "2026-03-09", "distance_km": 4, "duration_seconds": 300},
                {"kind": "run", "date": "2026-03-08", "distance_km": 1.13, "duration_seconds": 300},
                {"kind": "walk", "date": "2026-03-03", "distance_km": 2.42, "duration_seconds": 600},
            ], "next_cursor": None,
        })
        self.assertEqual(len(self.get("activities", since="2026-03-02")["items"]), 4)

    def test_coverage_filters_before_totals_pagination_and_journey_progress(self):
        now = self.ctx.now
        self.save(
            self.models.Journey(id=1, user_id=1, name="Test", tier="75k", target_distance_km=75,
                                max_days=3, started_at=now - timedelta(days=1), status="active"),
            self.run_row(now, 10, source="apple_health", journey_id=1),
            self.walk_row(now, 8, source="health_connect", journey_id=1),
            self.walk_row(now, 9, source="future_import"),
            self.run_row(now, 7, source=null()),
            self.run_row(now, 5, source="live", journey_id=1),
            self.run_row(now - timedelta(minutes=1), 3, source="manual", journey_id=1),
            self.walk_row(now - timedelta(minutes=2), 4, source="agent", journey_id=1),
            self.unlock("first_run", now),
        )
        totals = self.get("summary")
        self.assertEqual(totals["runs"], {"count": 2, "distance_km": 8, "duration_seconds": 600})
        self.assertEqual(totals["walks"], {"count": 1, "distance_km": 4, "duration_seconds": 600})
        first = self.get("activities", limit=2)
        self.assertIsNotNone(first["next_cursor"])
        last = self.get("activities", cursor=first["next_cursor"])
        self.assertIsNone(last["next_cursor"])
        self.assertEqual([r["distance_km"] for r in first["items"] + last["items"]], [5, 3, 4])
        progress = self.get("journeys/active")["journey"]
        self.assertEqual((progress["covered_km"], progress["remaining_km"]), (12, 63))
        self.assertEqual(self.get("milestones", unavailable=True), {"items": [], "next_cursor": None})

        self.ctx.include_imports = True
        self.get("activities", 422, cursor=first["next_cursor"])
        self.assertEqual(self.get("journeys/active")["journey"]["covered_km"], 30)
        self.assertEqual(self.get("milestones")["items"][0]["id"], "first_run")

    def test_historical_import_withholds_only_its_owners_milestones(self):
        self.save(self.unlock("first_walk", self.ctx.now), self.unlock("first_walk", self.ctx.now, user=2),
                  self.walk_row(self.ctx.now - timedelta(days=200), 2, user=2, source="apple_health"))
        self.assertEqual(len(self.get("milestones")["items"]), 1)
        self.ctx.connection.user_id = 2
        self.assertEqual(self.get("milestones", unavailable=True)["items"], [])

    def test_pagination_is_stable_for_ties_and_newer_inserts(self):
        finish = self.ctx.now - timedelta(hours=1)
        self.save(*(self.run_row(finish, i) for i in range(1, 23)), self.walk_row(finish, 23))
        all_items = self.get("activities", limit=50)["items"]
        first = self.get("activities")
        self.assertEqual(first["items"], all_items[:20])
        cursor = first["next_cursor"]
        self.assertRegex(cursor, r"^[0-9a-f]{64}$")
        self.save(self.run_row(self.ctx.now, 24))
        second = self.get("activities", cursor=cursor, limit=3)
        self.assertEqual(second, {"items": all_items[20:], "next_cursor": None})
        self.get("activities", 422, cursor=cursor, since="2026-03-01")
        self.get("milestones", 422, cursor=cursor, since="2026-03-03")
        self.ctx.connection.id = "another-connection"
        self.get("activities", 422, cursor=cursor)
        self.ctx.connection.user_id = 2
        self.assertEqual(self.get("activities")["items"], [])

    def test_only_existing_public_honours_in_the_last_30_local_dates(self):
        first = datetime(2026, 2, 8, 5)
        latest = datetime(2026, 3, 9, 3, 59)
        self.save(
            self.unlock("first_run", first), self.unlock("first_5k", first - timedelta(seconds=1)),
            self.unlock("first_walk", latest), self.unlock("journeyer_75k", latest),
            self.unlock("km_25", latest, user=2), self.unlock("runs_5", self.ctx.now + timedelta(seconds=1)),
            *(self.unlock(key, self.ctx.now) for key in (
                "steps_first", "scenic_first", "walk_photo_first", "circle_first_share",
                "neighbourhood_first_share", "mood_first", "reflection_first", "level_flow", "unknown",
            )),
        )
        first_page = self.get("milestones", limit=2)
        self.assertCountEqual(first_page["items"], [
            {"id": "first_walk", "title": "First Stroll", "date": "2026-03-08"},
            {"id": "journeyer_75k", "title": "Journeyer 75k", "date": "2026-03-08"},
        ])
        self.assertIsNotNone(first_page["next_cursor"])
        self.assertEqual(self.get("milestones", cursor=first_page["next_cursor"]), {
            "items": [{"id": "first_run", "title": "First Steps", "date": "2026-02-08"}],
            "next_cursor": None,
        })

    def test_active_journey_uses_elapsed_utc_dates_and_does_not_write(self):
        start = datetime(2026, 3, 8, 22)
        self.ctx.now = datetime(2026, 3, 9, 1)  # still March 8 locally
        journey = self.models.Journey(
            id=1, user_id=1, name="Private destination", notes="private", tier="75k",
            target_distance_km=75, max_days=3, started_at=start, status="active",
        )
        self.save(
            journey,
            self.run_row(start, 25, journey_id=1),
            self.walk_row(start, 21, journey_id=1),
            self.walk_row(start, 19, user=2, journey_id=1),
            self.run_row(start, 5, started_at=start),
            self.models.Journey(user_id=2, name="Other", tier="20k", target_distance_km=20,
                                started_at=self.ctx.now, status="active"),
        )

        def only_select(conn, cursor, statement, parameters, context, executemany):
            self.assertTrue(statement.lstrip().upper().startswith("SELECT"), statement)

        event.listen(self.engine, "before_cursor_execute", only_select)
        try:
            self.assertEqual(self.get("journeys/active"), {"journey": {
                "tier": "75k", "target_km": 75, "covered_km": 46, "remaining_km": 29,
                "day": 2, "max_days": 3, "is_expired": False,
            }})
            self.get("milestones")
        finally:
            event.remove(self.engine, "before_cursor_execute", only_select)

        self.save(self.run_row(start, 30, journey_id=1))
        self.ctx.now = datetime(2026, 3, 10, 23, 59, 59, 999999)
        progress = self.get("journeys/active")["journey"]
        self.assertEqual(progress["day"], 3)
        self.assertFalse(progress["is_expired"])
        self.assertEqual(progress["remaining_km"], 0)
        self.ctx.now += timedelta(microseconds=1)
        expired = self.get("journeys/active")["journey"]
        self.assertIsNone(expired["day"])
        self.assertTrue(expired["is_expired"])
        self.assertEqual(journey.status, "active")
        for status in ("completed", "planned", "abandoned"):
            journey.status = status
            self.db.commit()
            self.assertEqual(self.get("journeys/active"), {"journey": None})

    def test_local_date_limits_and_sanitised_query_errors(self):
        self.ctx.connection.time_zone = "Asia/Kathmandu"
        self.ctx.now = datetime(2026, 3, 8, 18, 15)  # midnight on the 9th
        for path, key in (("activities", "since"), ("milestones", "since"), ("summary", "week_of")):
            self.get(path, **{key: "2025-12-10"})  # 89 dates ago
            self.get(path, **{key: "2026-03-09"})
            for value in ("2025-12-09", "2026-03-10", "2026-02-29", "20260309",
                          "2026-03-09T00:00:00Z", "private-text", ""):
                with self.subTest(path=path, value=value):
                    body = self.get(path, 422, **{key: value})
                    self.assertNotIn("private-text", body)
        for path in ("activities", "milestones"):
            for limit in (0, -1, 51, "2.0", "private-text"):
                self.assertNotIn("private-text", self.get(path, 422, limit=limit))
            for cursor in ("", "private-text", "☃"):
                self.assertNotIn("private-text", self.get(path, 422, cursor=cursor))
            self.get(path, 422, limit=[1, 2])
        for zone in ("Invalid/Zone", "../UTC", ""):
            self.ctx.connection.time_zone = zone
            self.get("summary", 422)
