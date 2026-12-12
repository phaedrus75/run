"""Connector API tests. Run in a fresh process, optionally with ZENRUN_TEST_POSTGRES=1."""

import os
import subprocess
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.engine import make_url


class ConnectorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory(prefix="zenrun-test-", dir="/tmp")
        cls.addClassCleanup(tmp.cleanup)
        url = f"sqlite:///{tmp.name}/journal.sqlite"
        if os.getenv("ZENRUN_TEST_POSTGRES") == "1":
            data = tmp.name + "/data"
            subprocess.run(["initdb", "-D", data, "--locale=en_US.UTF-8", "--encoding=UTF8",
                            "--auth-local=peer", "--auth-host=reject"], check=True, stdout=subprocess.DEVNULL)
            ctl = ["pg_ctl", "-D", data, "-w"]
            options = f"-c listen_addresses= -k {tmp.name} -p 55491 -c shared_buffers=12MB -c max_connections=20"
            subprocess.run([*ctl, "-l", tmp.name + "/server.log", "-o", options, "start"], check=True)
            cls.addClassCleanup(subprocess.run, [*ctl, "stop", "-m", "fast"], check=True)
            url = f"postgresql:///postgres?host={tmp.name}&port=55491"

        cls.enterClassContext(patch.dict(os.environ, DATABASE_URL=url, SECRET_KEY="connector-tests-only",
                                         MIGRATION_USER_EMAIL="", ZENRUN_AGENT_ORIGIN="https://test.invalid"))
        import database
        if database.engine.url != make_url(url):
            raise RuntimeError("Run test_agents in a fresh Python process with its own temporary database.")
        import main
        import agent_core
        from models import UserAchievement
        cls.api, cls.core, cls.award = main, agent_core, UserAchievement
        cls.session = staticmethod(database.SessionLocal)
        cls.addClassCleanup(database.engine.dispose)

    def setUp(self):
        self.enterContext(patch.dict(os.environ, ZENRUN_AGENT_READS="1", ZENRUN_AGENT_PROPOSALS="1",
                                     ZENRUN_AGENT_IMPORTS_REVIEWED="0"))
        api = self.api
        api.Base.metadata.drop_all(api.engine)
        api.Base.metadata.create_all(api.engine)
        with self.session() as db:
            db.add_all(api.User(id=i, email=f"runner{i}@example.test", hashed_password="unused")
                       for i in (1, 2))
            db.commit()
        self.client = self.enterContext(TestClient(api.app, raise_server_exceptions=False))
        self.app = self.auth(api.create_access_token({"sub": "1"}))
        self.other = self.auth(api.create_access_token({"sub": "2"}))
        self.day = (datetime.utcnow().date() - timedelta(days=1)).isoformat()
        self.walk = dict(kind="walk", date=self.day, time_zone="UTC", distance_km=4, duration_seconds=3600)
        self.fields = dict(started_at=self.day + "T08:00:00Z", category="outdoor")

    @staticmethod
    def auth(value):
        return {"Authorization": "Bearer " + value}

    def send(self, method, path, headers=None, status=200, **kwargs):
        result = self.client.request(method, path, headers=headers or self.app, **kwargs)
        self.assertEqual(result.status_code, status, (method, path, result.status_code))
        return result.json() if result.content and status != 500 else None

    def connect(self, **kwargs):
        setup = self.send("POST", "/me/agents", status=201, json=dict(name="Muse", time_zone="UTC", **kwargs))
        return setup["connection"]["id"], self.auth(setup["credential"])

    def propose(self, agent, key="first", status=202, **kwargs):
        return self.send("POST", "/agent/v1/proposals", {**agent, "Idempotency-Key": key}, status,
                         json=self.walk | kwargs)

    def test_credential_and_openapi_boundary(self):
        spec = self.send("GET", "/agent/v1/openapi.json")
        self.assertEqual(set(spec["paths"]), {"/summary", "/activities", "/journeys/active",
                         "/milestones", "/proposals", "/proposals/{proposal_id}"})
        self.assertEqual(spec["servers"], [{"url": "https://test.invalid/agent/v1"}])
        for path in spec["paths"].values():
            self.assertEqual(len(path), 1)
            self.assertEqual(next(iter(path.values()))["security"], [{"ZenRunAgent": []}])
        os.environ["ZENRUN_AGENT_READS"] = "0"
        self.assertFalse(self.send("GET", "/me/agents")["reads_enabled"])
        self.send("POST", "/me/agents", status=403, json=dict(name="Muse", time_zone="UTC"))
        os.environ["ZENRUN_AGENT_READS"] = "1"
        cid, agent = self.connect()
        self.send("GET", "/me/agents", agent, 401)
        self.send("GET", "/agent/v1/summary", self.app, 401)
        self.send("DELETE", f"/me/agents/{cid}", self.other, 404)
        self.propose(agent, status=403)
        result = self.client.get("/agent/v1/summary", headers=agent)
        self.assertEqual(result.headers["cache-control"], "no-store")
        self.assertEqual(result.json()["runs"]["count"], 0)
        error = self.propose(agent, status=422, prompt="do not echo")
        self.assertNotIn("do not echo", str(error))
        items = self.send("GET", "/me/agents")["items"]
        self.assertIsNotNone(items[0]["last_used_at"])
        self.assertFalse(items[0]["propose_walks"] or items[0]["propose_runs"])
        self.assertNotIn("credential", str(items))
        with self.session() as db:
            self.assertEqual(db.get(self.core.AgentConnection, cid).token_hash,
                             self.core.digest(agent["Authorization"].split()[1]))

    def test_existing_import_allows_setup_but_still_counts_for_duplicate_checks(self):
        self.send("POST", "/walks", json=dict(self.fields, duration_seconds=3600, distance_km=4,
                                              source="apple_health", external_id="prior-import"))
        listing = self.send("GET", "/me/agents")
        self.assertTrue(listing["reads_enabled"] and listing["proposals_enabled"])
        self.assertFalse(listing["imports_included"])
        _, agent = self.connect(propose_walks=True)
        self.assertEqual(self.send("GET", "/agent/v1/activities", agent)["items"], [])
        receipt = self.propose(agent, **self.fields)
        path = "/me/agents/proposals/" + receipt["proposal_id"]
        review = self.send("POST", path + "/preview", json={})
        self.assertTrue(review["duplicates"])
        result = self.send("POST", path + "/approve", status=409,
                           json={"preview_version": review["preview_version"], "confirm_distinct": True})
        self.assertEqual(result["code"], "exact_duplicate")
        self.assertEqual(len(self.send("GET", "/walks")), 1)
        os.environ["ZENRUN_AGENT_IMPORTS_REVIEWED"] = "1"
        self.assertTrue(self.send("GET", "/me/agents")["imports_included"])
        self.assertEqual(len(self.send("GET", "/agent/v1/activities", agent)["items"]), 1)

    def test_missed_walk_concurrent_approval_and_later_import(self):
        cid, agent = self.connect(propose_walks=True)
        self.propose(agent, status=403, kind="run")
        receipt = self.propose(agent)
        self.assertEqual(receipt["missing_fields"], ["started_at", "category"])
        self.assertEqual(self.propose(agent, distance_km=4.0), receipt)
        self.propose(agent, status=409, distance_km=5)
        pid = receipt["proposal_id"]
        status = "/agent/v1/proposals/" + pid
        path = "/me/agents/proposals/" + pid
        _, second = self.connect()
        self.send("GET", status, second, 404)
        self.send("GET", path, self.other, 404)
        self.send("POST", path + "/reject", agent, 401)
        self.assertEqual(self.send("GET", "/walks"), [])
        self.assertEqual(self.send("GET", "/me/agents")["pending_count"], 1)
        review = self.send("POST", path + "/preview", json=self.fields)
        approval = dict(self.fields, preview_version=review["preview_version"])
        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(lambda _: self.send("POST", path + "/approve", json=approval), range(3)))
        self.assertEqual([results[0]] * 3, results)
        self.assertEqual(results[0]["status"], "approved")
        self.assertEqual(self.send("POST", path + "/reject"), results[0])
        saved = self.send("GET", "/walks")
        self.assertEqual(len(saved), 1)
        self.assertEqual(saved[0]["agent_name"], "Muse")
        self.assertEqual(self.send("GET", "/agent/v1/activities", agent)["items"][0]["distance_km"], 4)
        self.assertEqual(set(self.send("GET", status, agent)), {"proposal_id", "status", "expires_at"})
        self.assertEqual(self.propose(agent)["status"], "approved")
        events = self.send("GET", "/me/agents/events")["items"]
        self.assertEqual(sum(e["operation"] == "approved" for e in events), 1)
        self.assertEqual(self.send("GET", "/me/imported-workout-ids")["agent_activities"][0]["kind"], "walk")
        payload = dict(self.fields, duration_seconds=3600, distance_km=4, source="apple_health",
                       external_id="test-import", confirm_distinct=True)
        self.send("POST", "/walks", status=409, json=payload)
        self.send("POST", "/walks", status=409, json=dict(payload, distance_km=4.1, confirm_distinct="true"))
        self.send("POST", "/walks", json=dict(payload, distance_km=4.1))
        summary = self.send("GET", "/agent/v1/summary", agent, params={"week_of": self.day})
        self.assertEqual(summary["coverage"], "zenrun_only")
        self.assertEqual(summary["walks"], {"count": 1, "distance_km": 4, "duration_seconds": 3600})
        self.assertTrue(self.send("GET", "/me/agents")["reads_enabled"])
        self.send("DELETE", "/me/agents/" + cid, status=204)
        self.assertEqual(self.send("GET", "/walks/" + str(saved[0]["id"]))["agent_name"], "Muse")
        self.send("DELETE", "/walks/" + str(saved[0]["id"]))
        self.assertEqual(self.send("POST", path + "/approve", json=approval), results[0])
        self.assertEqual(len(self.send("GET", "/walks")), 1)

    def test_competing_connections_cannot_save_the_same_activity(self):
        agents = [self.connect(propose_walks=True)[1] for _ in range(2)]
        paths = ["/me/agents/proposals/" + self.propose(agent, **self.fields)["proposal_id"]
                 for agent in agents]
        reviews = [self.send("POST", path + "/preview", json={}) for path in paths]
        for review in reviews:
            self.assertTrue(review["duplicates"][0]["pending"])

        def decide(index):
            return self.client.post(paths[index] + "/approve", headers=self.app,
                                    json={"preview_version": reviews[index]["preview_version"]})

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(decide, range(2)))
        self.assertCountEqual([result.status_code for result in results], [200, 409])
        pending = next(i for i, r in enumerate(results) if r.status_code == 409)
        self.assertEqual(results[pending].json()["code"], "stale_preview")
        fresh = self.send("POST", paths[pending] + "/preview", json={})
        result = self.send("POST", paths[pending] + "/approve", status=409,
                           json={"preview_version": fresh["preview_version"], "confirm_distinct": True})
        self.assertEqual(result["code"], "exact_duplicate")
        self.assertEqual(len(self.send("GET", "/walks")), 1)

    def test_connection_expiry_cancels_pending_but_preserves_earlier_expirations(self):
        cid, agent = self.connect(propose_walks=True)
        a, b = (self.propose(agent, key)["proposal_id"] for key in ("a", "b"))
        with self.session() as db:
            now = datetime.utcnow()
            db.get(self.core.AgentProposal, a).expires_at = now - timedelta(hours=1)
            db.get(self.core.AgentConnection, cid).expires_at = now
            db.commit()
        self.send("GET", "/agent/v1/summary", agent, 401)
        self.assertEqual(self.send("GET", "/me/agents/proposals/" + a)["status"], "expired")
        self.assertEqual(self.send("GET", "/me/agents/proposals/" + b)["status"], "cancelled")

    def test_rollback_changed_journey_and_run(self):
        _, agent = self.connect(propose_runs=True)
        receipt = self.propose(agent, kind="run", distance_km=5, duration_seconds=1620, **self.fields)
        path = "/me/agents/proposals/" + receipt["proposal_id"]
        def review():
            return dict(preview_version=self.send("POST", path + "/preview", json={})["preview_version"])

        stale = review()
        api = self.api
        with self.session() as db:
            db.add(api.Journey(user_id=1, name="Test", tier="5k", target_distance_km=5, status="active",
                               started_at=datetime.fromisoformat(self.day), max_days=3))
            db.commit()
        self.send("POST", path + "/approve", status=409, json=stale)
        approval = review()
        def abort(mapper, connection, row):
            if row.operation == "approved":
                raise RuntimeError("test rollback")

        event.listen(self.core.AgentEvent, "before_insert", abort)
        try:
            self.send("POST", path + "/approve", status=500, json=approval)
        finally:
            event.remove(self.core.AgentEvent, "before_insert", abort)
        self.assertEqual(self.send("GET", path)["status"], "pending")
        self.assertEqual(self.send("GET", "/runs"), [])
        self.assertEqual(self.send("GET", "/agent/v1/journeys/active", agent)["journey"]["covered_km"], 0)
        self.send("POST", path + "/approve", json=approval)
        self.send("POST", path + "/approve", json=approval)
        run, = self.send("GET", "/runs")
        self.assertEqual((run["distance_km"], run["duration_seconds"], run["agent_name"]), (5, 1620, "Muse"))
        with self.session() as db:
            self.assertEqual(db.query(api.Journey).one().status, "completed")
            self.assertFalse(db.query(api.Run).one().circles_share)
            awards = [a.achievement_id for a in db.query(self.award)]
            self.assertTrue(awards)
            self.assertEqual(len(awards), len(set(awards)))
        payload = dict(self.fields, duration_seconds=1620, distance_km=5, run_type="5k", source="agent")
        self.send("POST", "/runs", status=422, json=payload)
        self.send("POST", "/runs", status=409, json=dict(payload, source="apple_health"))

    def test_revocation_expiry_and_kill_switches(self):
        cid, agent = self.connect(propose_walks=True, propose_runs=True)
        url = "/me/agents/" + cid
        def pending(key):
            return "/me/agents/proposals/" + self.propose(agent, key)["proposal_id"]
        first = pending("1")
        self.send("PATCH", url, json={"propose_walks": False})
        self.assertEqual(self.send("GET", first)["status"], "cancelled")
        self.send("PATCH", url, json={"propose_walks": True})
        expired = pending("2")
        with self.session() as db:
            db.get(self.core.AgentProposal, expired.split("/")[-1]).expires_at = datetime.utcnow()
            db.commit()
        self.assertEqual(self.send("GET", expired)["status"], "expired")
        third, fourth = pending("3"), pending("4")
        version = self.send("POST", third + "/preview", json=self.fields)["preview_version"]
        os.environ["ZENRUN_AGENT_PROPOSALS"] = "0"
        self.propose(agent, "5", 403)
        self.send("POST", third + "/approve", status=403, json=dict(self.fields, preview_version=version))
        self.assertEqual(self.send("POST", third + "/reject")["status"], "rejected")
        os.environ["ZENRUN_AGENT_READS"] = "0"
        self.send("DELETE", url, status=204)
        self.assertEqual(self.send("GET", fourth)["status"], "cancelled")
        self.send("GET", "/agent/v1/summary", agent, 401)
        self.assertEqual(self.send("GET", "/walks"), [])
        self.send("DELETE", "/auth/delete-account")
        with self.session() as db:
            for model in (self.core.AgentConnection, self.core.AgentProposal, self.core.AgentEvent):
                self.assertEqual(db.query(model).count(), 0)

    def test_limits_history_and_retention(self):
        cid, agent = self.connect(propose_walks=True)
        for i in range(10):
            self.propose(agent, str(i))
        self.propose(agent, "overflow", 429)
        for row in self.send("GET", "/me/agents/proposals")["items"]:
            self.send("POST", "/me/agents/proposals/" + row["proposal_id"] + "/reject")
        for i in range(10, 20):
            self.propose(agent, str(i))
        self.assertEqual(self.propose(agent, "0")["status"], "rejected")
        self.assertEqual(self.propose(agent, "21", 429)["code"], "rate_limit")
        cursor = self.send("GET", "/me/agents/events")["next_cursor"]
        self.assertTrue(self.send("GET", "/me/agents/events?cursor=" + cursor)["items"])
        now = datetime.utcnow()
        with self.session() as db:
            db.add_all(self.core.AgentEvent(user_id=1, connection_id=cid, operation="list_activities",
                                            outcome="ok", created_at=now) for _ in range(60))
            db.commit()
        response = self.client.get("/agent/v1/summary", headers=agent)
        self.assertEqual(response.status_code, 429)
        self.assertIn("Retry-After", response.headers)
        with self.session() as db:
            self.core.prune(db, now + timedelta(days=31))
            self.assertEqual(db.query(self.core.AgentEvent).count(), 0)
            self.assertIsNone(db.query(self.core.AgentProposal).filter_by(status="rejected").first().date)
            self.core.prune(db, now + timedelta(days=91))
            self.assertEqual(db.query(self.core.AgentProposal).count(), 0)
        self.send("GET", "/agent/v1/summary", agent, 401)
