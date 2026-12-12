"""Oura OAuth only. The phone reads Oura directly; no journal data or grants are stored here."""

import json
import logging
import os
import threading
from http.client import HTTPException as TransportError, HTTPSConnection
from typing import Annotated, Literal
from urllib.parse import urlencode, urlsplit

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError

from auth import require_auth


CALLBACK = "/oura/callback"
APP_RETURN = "com.phaedrus75.runzen://oura/callback"
PRIVATE = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
OURA_SCOPES = {"daily", "heartrate", "heart_health", "spo2", "workout", "session", "tag"}
router = APIRouter(include_in_schema=False)
log = logging.getLogger("zenrun.oura")


OAUTH_ERRORS = {"invalid_request", "invalid_client", "invalid_grant", "unauthorized_client",
                "unsupported_grant_type", "invalid_scope", "access_denied"}


def settings():
    client_id = os.getenv("OURA_CLIENT_ID", "").strip()
    secret = os.getenv("OURA_CLIENT_SECRET", "").strip()
    origin = os.getenv("OURA_ORIGIN", "").rstrip("/")
    try:
        parts = urlsplit(origin)
    except ValueError:
        return None
    if (os.getenv("ZENRUN_OURA_ENABLED") != "1" or not client_id or not secret
            or parts.scheme != "https" or not parts.hostname or parts.username is not None
            or parts.query or parts.fragment or parts.path):
        return None
    return client_id, secret, origin + CALLBACK


def granted(raw):
    """Oura may name scopes as `extapi:daily` and include every scope configured
    for the application. ZenRun never calls endpoints outside OURA_SCOPES."""
    names = {s.removeprefix("extapi:") for s in raw.split()}
    return names & OURA_SCOPES


def failure(status, message):
    return HTTPException(status_code=status, detail=message, headers=PRIVATE)


@router.get("/me/oura/config", dependencies=[Depends(require_auth)])
def config(response: Response):
    response.headers.update(PRIVATE)
    conf = settings()
    if not conf:
        return {"enabled": False}
    return {"enabled": True, "client_id": conf[0], "redirect_uri": conf[2]}


@router.get(CALLBACK)
def callback(request: Request):
    """Only forward OAuth responses to the fixed native app, never a supplied URL.

    The phone verifies state and holds the PKCE verifier. This endpoint does
    not finish sign-in or treat the callback as a ZenRun login.
    """
    args = request.query_params
    # Uvicorn formats its access log from the ASGI scope on response start.
    request.scope["query_string"] = b""
    if not settings():
        raise failure(404, "Oura connections are unavailable.")
    state = args.get("state")
    code = args.get("code")
    if (not state or len(state) > 256 or len(args.getlist("state")) != 1
            or len(args.getlist("code")) > 1):
        raise failure(400, "Return to ZenRun and try connecting again.")
    result = {"state": state}
    scopes = granted(args["scope"]) if "scope" in args else None
    if code and len(code) <= 2048 and "error" not in args and (scopes is None or "daily" in scopes):
        result["code"] = code
        # Oura can report a subset of the requested scopes only on the redirect.
        if scopes:
            result["scope"] = " ".join(sorted(scopes))
    else:
        result["error"] = "access_denied"
    return RedirectResponse(APP_RETURN + "?" + urlencode(result), status_code=302, headers=PRIVATE)


Token = Annotated[SecretStr, Field(min_length=1, max_length=4096)]


class Exchange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    grant_type: Literal["authorization_code"]
    code: Token
    code_verifier: str = Field(pattern=r"^[A-Za-z0-9._~-]{43,128}$", repr=False)


class Refresh(BaseModel):
    model_config = ConfigDict(extra="forbid")
    grant_type: Literal["refresh_token"]
    refresh_token: Token


class Revoke(BaseModel):
    model_config = ConfigDict(extra="forbid")
    access_token: Token


class Grant(BaseModel):
    access_token: Token
    refresh_token: Token
    expires_in: int = Field(gt=0)
    token_type: str
    scope: str | None = None


def _provider(method, path, form=None, access=None):
    # Use a fixed HTTPS host, no redirects and no request URL logging.
    connection = HTTPSConnection("api.ouraring.com", timeout=8)
    headers = {"User-Agent": "ZenRun/1.7", "Accept": "application/json"}
    if access:
        headers["Authorization"] = "Bearer " + access
    if form:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    try:
        connection.request(method, path, body=urlencode(form) if form else None, headers=headers)
        response = connection.getresponse()
        raw = response.read(32768)
        return response.status, raw
    except (OSError, TransportError):
        raise failure(503, "Oura is temporarily unavailable.") from None
    finally:
        connection.close()


@router.post("/me/oura/token", dependencies=[Depends(require_auth)])
def token(body: Annotated[Exchange | Refresh, Body(discriminator="grant_type")], response: Response):
    response.headers.update(PRIVATE)
    conf = settings()
    if not conf:
        raise failure(503, "Oura connections are paused.")
    client_id, secret, redirect = conf
    form = dict(client_id=client_id, client_secret=secret, grant_type=body.grant_type)
    if isinstance(body, Exchange):
        form.update(code=body.code.get_secret_value(), code_verifier=body.code_verifier, redirect_uri=redirect)
    else:
        form.update(refresh_token=body.refresh_token.get_secret_value())
    status, data = _provider("POST", "/oauth/token", form)
    if status == 429:
        raise failure(429, "Try again later.")
    if status != 200:
        # Log only the standard OAuth error code; Oura's description can echo request values.
        try:
            code = json.loads(data).get("error")
        except (ValueError, AttributeError):
            code = None
        log.warning("Oura %s failed: HTTP %s %s", body.grant_type, status,
                    code if code in OAUTH_ERRORS else "unrecognized")
    if status in (400, 401, 403):
        raise failure(403, "Reconnect Oura in Health connections.")
    if status != 200:
        raise failure(502, "Oura could not complete sign-in.")
    try:
        grant = Grant.model_validate_json(data)
    except ValidationError:
        raise failure(502, "Oura could not complete sign-in.") from None
    scopes = granted(grant.scope) if grant.scope is not None else None
    if grant.token_type.lower() != "bearer" or (scopes is not None and "daily" not in scopes):
        raise failure(403, "Allow daily summaries to connect Oura.")
    result = dict(access_token=grant.access_token.get_secret_value(),
                  refresh_token=grant.refresh_token.get_secret_value(), expires_in=grant.expires_in)
    if scopes is not None:
        result["scopes"] = sorted(scopes)
    threading.Thread(target=probe, args=(result["access_token"],), daemon=True).start()
    return result


PROBED = ("daily_readiness", "daily_sleep", "daily_activity", "sleep", "daily_stress", "daily_resilience",
          "sleep_time", "rest_mode_period", "daily_spo2", "daily_cardiovascular_age", "vO2_max", "workout",
          "session", "enhanced_tag", "tag")


def probe(access):
    """Temporary diagnostic: the reversed date range returns no health data."""
    results = []
    for name in PROBED:
        try:
            status, data = _provider(
                "GET", f"/v2/usercollection/{name}?start_date=2000-01-02&end_date=2000-01-01", access=access)
        except HTTPException:
            results.append(f"{name}=unreachable")
            continue
        try:
            payload = json.loads(data)
            detail = (payload.get("error") or payload.get("title")) if isinstance(payload, dict) else None
        except ValueError:
            detail = None
        detail = detail if isinstance(detail, str) and len(detail) <= 60 else ""
        results.append(f"{name}={status}" + (f"({detail})" if status != 400 and detail else ""))
    log.warning("Oura token probe: %s", " ".join(results))


@router.post("/me/oura/revoke", dependencies=[Depends(require_auth)])
def revoke(body: Revoke):
    # Disconnect remains available even when new connections are paused.
    query = urlencode({"access_token": body.access_token.get_secret_value()})
    status, _ = _provider("GET", "/oauth/revoke?" + query)
    if not 200 <= status < 300:
        raise failure(502, "Check your connected apps in Oura.")
    return Response(status_code=204, headers=PRIVATE)
