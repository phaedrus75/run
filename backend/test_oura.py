"""Run in a fresh process. No real accounts, Oura requests or developer databases."""

import json
import os
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient


class OuraTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        url = f"sqlite:///{tmp.name}/test.db"
        cls.enterClassContext(patch.dict(os.environ, DATABASE_URL=url, SECRET_KEY="test-only",
                                         MIGRATION_USER_EMAIL=""))
        import database
        if str(database.engine.url) != url:
            raise RuntimeError("Run test_oura in its own Python process.")
        import main
        cls.api = main
        cls.addClassCleanup(database.engine.dispose)
        with database.SessionLocal() as db:
            db.add(main.User(id=1, email="test@example.invalid", hashed_password="unused"))
            db.commit()

    def setUp(self):
        self.enterContext(patch.dict(os.environ, ZENRUN_OURA_ENABLED="1", OURA_CLIENT_ID="test-id",
                                     OURA_CLIENT_SECRET="server-only", OURA_ORIGIN="https://test.invalid"))
        self.enterContext(patch("oura.probe"))
        self.client = self.enterContext(TestClient(self.api.app))
        self.login = {"Authorization": "Bearer " + self.api.create_access_token({"sub": "1"})}
        self.transport = self.enterContext(patch.object(self.api.oura, "HTTPSConnection"))
        self.connection = self.transport.return_value
        self.answer = self.connection.getresponse.return_value
        self.answer.status = 200
        self.grant = dict(access_token="sample-access", refresh_token="sample-refresh", expires_in=3600)
        self.answer.read.return_value = json.dumps(dict(self.grant, token_type="Bearer")).encode()
        self.exchange = dict(grant_type="authorization_code", code="sample-code", code_verifier="x" * 64)

    def test_opt_in_and_app_login(self):
        for path, body in (("config", None), ("token", self.exchange), ("revoke", {"access_token": "sample"})):
            route = "/me/oura/" + path
            response = self.client.request("POST" if body else "GET", route, json=body)
            self.assertEqual(response.status_code, 401)
        config = self.client.get("/me/oura/config", headers=self.login)
        self.assertEqual(config.json(), dict(enabled=True, client_id="test-id",
                                             redirect_uri="https://test.invalid/oura/callback"))
        self.assertEqual(config.headers["cache-control"], "no-store")
        for change in (dict(ZENRUN_OURA_ENABLED="0"), dict(OURA_CLIENT_SECRET=""),
                       dict(OURA_ORIGIN="http://test.invalid")):
            with patch.dict(os.environ, change):
                self.assertEqual(self.client.get("/me/oura/config", headers=self.login).json(), {"enabled": False})
                self.assertEqual(self.client.post("/me/oura/token", headers=self.login,
                                                  json=self.exchange).status_code, 503)
        self.transport.assert_not_called()

    def test_return_uses_fixed_app_uri_and_no_ambient_parameters(self):
        def request(**params):
            return self.client.get("/oura/callback", params=params, follow_redirects=False)

        self.assertEqual(request(code="unused").status_code, 400)
        response = request(state="from-phone", code="code+&", next="https://test.invalid", scope="daily")
        self.assertEqual(response.status_code, 302)
        location = urlsplit(response.headers["location"])
        self.assertEqual((location.scheme, location.netloc, location.path),
                         ("com.phaedrus75.runzen", "oura", "/callback"))
        self.assertEqual(parse_qs(location.query), {"state": ["from-phone"], "code": ["code+&"], "scope": ["daily"]})
        partial = request(state="from-phone", code="accepted", scope="spo2 daily")
        self.assertEqual(parse_qs(urlsplit(partial.headers["location"]).query)["scope"], ["daily spo2"])
        extra = request(state="from-phone", code="accepted", scope="extapi:daily extapi:email personal")
        self.assertEqual(parse_qs(urlsplit(extra.headers["location"]).query)["scope"], ["daily"])
        blocked = request(state="from-phone", code="unused", scope="email personal")
        self.assertNotIn("unused", blocked.headers["location"])
        self.assertEqual(response.headers["referrer-policy"], "no-referrer")
        denied = request(state="from-phone", error="access_denied", code="unused")
        self.assertIn("error=access_denied", denied.headers["location"])
        self.assertNotIn("unused", denied.headers["location"])
        self.transport.assert_not_called()

    def test_code_exchange_and_rotation(self):
        for body in (self.exchange, dict(grant_type="refresh_token", refresh_token="old-refresh")):
            response = self.client.post("/me/oura/token", headers=self.login, json=body)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json(), self.grant)
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.transport.assert_called_with("api.ouraring.com", timeout=8)
            args, kwargs = self.connection.request.call_args
            self.assertEqual(args, ("POST", "/oauth/token"))
            self.assertTrue(kwargs["headers"]["User-Agent"])
            form = {k: v[0] for k, v in parse_qs(kwargs["body"]).items()}
            expected = dict(body, client_id="test-id", client_secret="server-only")
            if "code" in body:
                expected["redirect_uri"] = "https://test.invalid/oura/callback"
            self.assertEqual(form, expected)

    def test_optional_oura_scopes_are_reported_without_initializing_new_data_access(self):
        for scope in ("daily heartrate spo2 heart_health workout session tag", "daily workout"):
            self.answer.read.return_value = json.dumps(dict(self.grant, token_type="bearer", scope=scope)).encode()
            for body in (self.exchange, dict(grant_type="refresh_token", refresh_token="old-refresh")):
                result = self.client.post("/me/oura/token", json=body, headers=self.login)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.json()["scopes"], sorted(scope.split()))
        # Applications configured with every scope can return more than ZenRun requested.
        everything = "extapi:email extapi:personal extapi:daily extapi:heartrate extapi:workout unknown"
        self.answer.read.return_value = json.dumps(dict(self.grant, token_type="bearer", scope=everything)).encode()
        result = self.client.post("/me/oura/token", json=self.exchange, headers=self.login)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["scopes"], ["daily", "heartrate", "workout"])
        for scope in ("heartrate", "email personal", "extapi:email"):
            self.answer.read.return_value = json.dumps(dict(self.grant, token_type="bearer", scope=scope)).encode()
            self.assertEqual(self.client.post("/me/oura/token", json=self.exchange, headers=self.login).status_code, 403)

    def test_provider_and_validation_errors_do_not_echo_values(self):
        def rejected(body, status):
            response = self.client.post("/me/oura/token", json=body, headers=self.login)
            self.assertEqual(response.status_code, status)
            self.assertNotIn("sample", response.text)
            self.assertNotIn("server-only", response.text)
            self.assertEqual(response.headers["cache-control"], "no-store")

        rejected(dict(self.exchange, code_verifier="sample"), 422)
        rejected(dict(self.exchange, client_secret="sample"), 422)
        self.transport.assert_not_called()
        self.answer.read.return_value = b"sample-error"
        for status, expected in ((400, 403), (429, 429), (503, 502), (200, 502)):
            self.answer.status = status
            rejected(self.exchange, expected)
        self.answer.read.return_value = json.dumps(dict(self.grant, token_type="bearer", scope="email")).encode()
        rejected(self.exchange, 403)
        self.connection.request.side_effect = TimeoutError("sample")
        rejected(self.exchange, 503)

    def test_disconnect_works_while_paused(self):
        os.environ["ZENRUN_OURA_ENABLED"] = "0"
        response = self.client.post("/me/oura/revoke", headers=self.login, json={"access_token": "sample+test"})
        self.assertEqual(response.status_code, 204)
        self.assertEqual(self.connection.request.call_args.args, ("GET", "/oauth/revoke?access_token=sample%2Btest"))
        self.assertEqual(response.content, b"")
