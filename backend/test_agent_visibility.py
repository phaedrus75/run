"""Exercise social endpoints against an isolated database in a fresh process."""

import os
import tempfile
import unittest
from datetime import datetime
from unittest.mock import patch

from fastapi import Depends
from fastapi.testclient import TestClient


class AgentVisibilityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        url = f"sqlite:///{directory.name}/visibility.sqlite"
        with patch.dict(os.environ, DATABASE_URL=url, SECRET_KEY="visibility-test-only"):
            import database
            if str(database.engine.url) != url:
                raise RuntimeError("Run test_agent_visibility in an isolated Python process")
            import main
        cls.api = main
        cls.session = staticmethod(database.SessionLocal)
        cls.addClassCleanup(database.engine.dispose)

    def setUp(self):
        a = self.api
        a.Base.metadata.drop_all(bind=a.engine)
        a.Base.metadata.create_all(bind=a.engine)
        self.now = datetime.now()
        with self.session() as db:
            # 1 owns the profile, 2 shares a Circle only, 3 shares the city only.
            for i in (1, 2, 3):
                db.add(a.User(id=i, email=f"runner{i}@example.test", hashed_password="unused",
                              handle=f"runner{i}", profile_privacy="public",
                              neighbourhood_opt_in=True, home_city="York" if i == 2 else "Leeds",
                              home_lat=54, home_lng=-1))
            db.add(a.Circle(id=1, name="Park", invite_code="PARK", created_by=1))
            db.add_all(a.CircleMembership(circle_id=1, user_id=i) for i in (1, 2))
            db.commit()

        def viewer(db=Depends(a.get_db)):
            return db.get(a.User, self.viewer) if self.viewer else None

        for dep in (a.require_auth, a.get_current_user):
            a.app.dependency_overrides[dep] = viewer
            self.addCleanup(a.app.dependency_overrides.pop, dep)
        self.client = self.enterContext(TestClient(a.app))

    def call(self, viewer, path, method="GET", status=200, **kwargs):
        self.viewer = viewer
        response = self.client.request(method, path, **kwargs)
        self.assertEqual(response.status_code, status, (method, path, response.text))
        return response.json()

    def profile(self, viewer):
        return self.call(viewer, "/profile/runner1")

    @staticmethod
    def names(profile):
        return {a["name"] for a in profile["achievements"]}

    def run_row(self, run_id, owner=1, source="manual", share=True, **fields):
        data = dict(id=run_id, user_id=owner, source=source, circles_share=share,
                    neighbourhood_visibility="off", run_type="5k", distance_km=5,
                    duration_seconds=1800, completed_at=self.now)
        return self.api.Run(**{**data, **fields})

    def add_agent_entries(self):
        a = self.api
        with self.session() as db:
            db.add(a.Journey(id=1, name="Trail", tier="20k", user_id=1,
                             target_distance_km=20, status="completed", completed_at=self.now))
            db.add(self.run_row(10, source="agent", share=False, journey_id=1, duration_seconds=1200))
            db.add(a.RunPhoto(id=11, run_id=10, user_id=1, distance_marker_km=4,
                              photo_data="private-run", thumb_data="private-thumb", created_at=self.now))
            db.add(a.Walk(id=20, user_id=1, source="agent", distance_km=15,
                          duration_seconds=10800, ended_at=self.now, journey_id=1))
            db.add(a.WalkPhoto(id=21, walk_id=20, user_id=1, photo_data="private-walk"))
            db.commit()

    def test_private_entries_change_only_owner_figures(self):
        a = self.api
        with self.session() as db:
            db.add_all([self.run_row(1), self.run_row(2, owner=2), self.run_row(3, owner=2)])
            db.commit()

        baseline = self.profile(None)
        circle = self.call(2, "/circles/1")
        feed = self.call(2, "/circles/1/feed")
        self.add_agent_entries()
        own = self.profile(1)
        self.assertEqual(own["total_km"], 10)
        self.assertEqual(own["current_streak"], 1)
        self.assertEqual(own["personal_records"]["5k"]["run_id"], 10)
        self.assertEqual(own["scenic_gallery"][0]["cover_photo"], "private-run")
        self.assertTrue({"First Stroll", "Album Opener", "Walking with a Camera",
                         "First Journey"} <= self.names(own))
        self.assertEqual(len(self.call(1, "/runs")), 2)
        self.assertEqual(len(self.call(1, "/walks")), 1)
        self.assertEqual(len(self.call(1, "/circles/1/feed")), 4)
        self.assertIn("all_streaking", [m["type"] for m in self.call(1, "/circles/1")["milestones"]])
        self.assertEqual(self.call(1, "/circles/1/photos/11/full")["photo_data"], "private-run")
        for viewer in (None, 2, 3):
            self.assertEqual(self.profile(viewer), baseline)
        self.assertEqual(self.call(2, "/circles/1"), circle)
        self.assertEqual(self.call(2, "/circles/1/feed"), feed)
        self.assertEqual(self.call(3, "/neighbourhood/feed")["items"], [])
        for path in ("/circles/1/photos", "/circles/1/photos?full=true"):
            self.assertEqual(self.call(2, path), [])
        for path in ("/circles/1/photos/11/full", "/runs/10/photos", "/runs/10/photos/11/full",
                     "/walks/20/photos", "/walks/20/photos/21/full", "/neighbourhood/runs/10"):
            self.call(2, path, status=404)
        for path in ("/runs/10/photos", "/circles/1/runs/10/save", "/circles/1/feed/run/10/react",
                     "/neighbourhood/runs/10/save", "/runs/10/share-circles", "/runs/10/share-neighbourhood"):
            self.call(2, path, "POST", status=404, json={"emoji": a.NBH_LIKE_EMOJI})

    def test_independent_shares_and_revocation(self):
        self.add_agent_entries()
        baseline = self.profile(None)
        self.call(1, "/runs/10/share-circles", "POST")
        member = self.profile(2)
        self.assertEqual(member["total_runs"], 1)
        self.assertIn("Album Opener", self.names(member))
        self.assertFalse({"First Stroll", "Walking with a Camera", "First Journey"} & self.names(member))
        self.assertEqual(self.call(2, "/circles/1/feed")[0]["id"], 10)
        self.assertEqual(self.call(2, "/circles/1/photos")[0]["thumb_data"], "private-thumb")
        self.assertEqual(self.call(2, "/circles/1/photos/11/full")["photo_data"], "private-run")
        self.call(2, "/circles/1/runs/10/save", "POST")
        self.call(2, "/circles/1/feed/run/10/react", "POST", json={"emoji": self.api.NBH_LIKE_EMOJI})
        self.assertEqual(self.call(3, "/neighbourhood/feed")["items"], [])
        self.assertEqual(self.profile(3), baseline)
        self.assertEqual(self.profile(None), baseline)

        self.call(1, "/runs/10/share-neighbourhood", "POST")
        self.call(1, "/runs/10/share-circles", "DELETE")
        self.assertEqual(self.call(2, "/circles/1/feed"), [])
        self.assertEqual(self.call(2, "/neighbourhood/saved")["items"], [])
        self.call(2, "/circles/1/photos/11/full", status=404)
        self.assertEqual(self.profile(2), baseline)
        self.assertEqual(self.profile(None), baseline)
        self.assertEqual(self.call(3, "/neighbourhood/feed")["items"][0]["run_id"], 10)
        detail = self.call(3, "/neighbourhood/runs/10")
        self.assertIsNone(detail["route_polyline"])
        self.assertEqual(detail["photos"][0]["photo_data"], "private-run")
        self.assertEqual(self.profile(3)["total_runs"], 1)
        self.call(3, "/neighbourhood/runs/10/save", "POST")
        self.assertEqual(len(self.call(3, "/neighbourhood/saved")["items"]), 1)
        self.call(1, "/runs/10/share-neighbourhood", "DELETE")
        self.assertEqual(self.call(3, "/neighbourhood/saved")["items"], [])
        self.call(3, "/neighbourhood/runs/10", status=404)
        self.assertEqual(self.profile(3), baseline)

    def test_reports_and_membership_changes_remove_access(self):
        self.add_agent_entries()
        self.call(1, "/runs/10/share-circles", "POST")
        self.call(1, "/runs/10/share-neighbourhood", "POST")
        self.assertEqual(self.profile(2)["total_runs"], 1)
        self.call(2, "/neighbourhood/runs/10/report", "POST", status=404, json={})
        self.call(2, "/circles/1/leave", "DELETE")
        self.assertEqual(self.profile(2)["total_runs"], 0)
        self.call(2, "/circles/1/photos/11/full", status=403)

        self.call(3, "/neighbourhood/runs/10/save", "POST")
        self.call(3, "/neighbourhood/runs/10/report", "POST", json={})
        self.assertEqual(self.call(3, "/neighbourhood/saved")["items"], [])
        self.assertEqual(self.call(3, "/neighbourhood/feed")["items"], [])
        self.call(3, "/neighbourhood/runs/10", status=404)
        self.assertEqual(self.profile(3)["total_runs"], 0)

    def test_legacy_activity_semantics_and_null_flags(self):
        a = self.api
        with self.session() as db:
            legacy = self.run_row(1)
            private = self.run_row(3, source="agent", share=False)
            db.add_all([legacy, self.run_row(2, share=False), private])
            db.add(a.RunPhoto(id=4, user_id=1, run_id=2, distance_marker_km=1,
                              photo_data="legacy", thumb_data="thumb", created_at=self.now))
            db.add(a.Walk(user_id=1, source="manual", distance_km=2, duration_seconds=1200))
            db.flush()
            legacy.source = legacy.circles_share = private.circles_share = None
            db.commit()
        self.assertEqual([item["id"] for item in self.call(2, "/circles/1/feed")], [1])
        self.assertEqual(self.call(2, "/circles/1")["members"][0]["total_runs"], 2)
        self.assertEqual(self.call(2, "/circles/1/photos/4/full")["photo_data"], "legacy")
        profile = self.profile(2)
        self.assertEqual(profile["personal_records"]["5k"]["run_count"], 2)
        self.assertEqual(profile["scenic_photos"], 1)
        self.assertIn("First Stroll", self.names(profile))
        self.call(1, "/runs/2/share-neighbourhood", "POST", status=400)

    def test_derived_honours_and_profile_privacy(self):
        from models import UserAchievement

        a = self.api
        with self.session() as db:
            owner = db.get(a.User, 1)
            owner.profile_privacy = "circles"
            owner.runner_level = "zen"
            owner.zen_unlocked_at = self.now
            db.add(a.Journey(id=1, name="Trail", tier="20k", user_id=1,
                             target_distance_km=20, status="completed", completed_at=self.now))
            db.add(self.run_row(1, distance_km=980))
            db.add(self.run_row(2, source="agent", share=False, distance_km=20, journey_id=1))
            db.commit()
        self.assertFalse(self.profile(3)["visible"])
        member = self.profile(2)
        self.assertFalse({"First Journey", "Zen Unlocked"} & self.names(member))
        self.assertNotEqual(member["runner_level"], "zen")
        with self.session() as db:
            self.assertEqual(db.query(UserAchievement).count(), 0)
        self.call(1, "/runs/2/share-circles", "POST")
        self.assertTrue({"First Journey", "Zen Unlocked"} <= self.names(self.profile(2)))
        self.call(1, "/runs/2/share-circles", "DELETE")
        self.assertEqual(self.profile(2), member)
