# Test the ZenRun connector with Muse

ZenRun exposes six operations through an OpenAPI description at `/agent/v1/openapi.json`. Muse must call ZenRun over HTTPS. ZenRun does not send data to Meta when you open the app or create a connection. Compatibility with Muse still needs a test on an iPhone.

## Prepare a test account

Use an isolated test API and an iOS development build pointing to it (`frontend/services/config.ts`). Give the test account both a ZenRun activity and an imported workout. Set `ZENRUN_AGENT_ORIGIN` to the API’s HTTPS origin, without `/agent/v1`. The description and setup screen use that origin. The default is the ZenRun production API.

The three server switches default to off. Restart the test API after changing them.

- Set `ZENRUN_AGENT_READS=1` to allow connections and journal reads. If you turn it off, runners can still reject pending proposals and disconnect.
- Set `ZENRUN_AGENT_PROPOSALS=1` after testing reads. Each runner must also grant permission for runs or walks. Turning it off stops new proposals and approvals.
- Leave `ZENRUN_AGENT_IMPORTS_REVIEWED` unset. Runners can connect before or after importing workouts. By default, Muse sees only activities tracked in ZenRun, entered manually or approved in ZenRun. ZenRun still checks the full journal for duplicates. Setting this switch to `1` includes imported workouts for all connections on the server and requires prior platform, privacy and consent review.

## Connect and test

1. Open **Drawer → Connected agents → Connect an agent**. Name the connection Muse, verify the reporting time zone and leave both proposal switches off.
2. Choose **Copy setup request for Muse**. This copies instructions and the public description URL. Send those instructions to Muse. Verify the service address and put the one-time credential only in the client’s secure bearer token field. If the client lacks a secure field or cannot use the description, disconnect and record the unsupported step. Never put the credential in a conversation.
3. Ask for this week’s running and walking totals. Check that Muse labels the totals ZenRun-only and excludes imports. Refresh Connected agents to see the last successful request. Ask “How far into my current journey am I?” For a 75 km journey with 46 km recorded in ZenRun and 5 km imported, expect Muse to report 29 km remaining on ZenRun entries alone. The app should show 24 km remaining. Muse should report milestones as unavailable for this mixed journal.
4. Turn on **Propose walks**. Ask “Log yesterday’s 4 km walk. It took an hour.” Expect “Waiting for your approval in ZenRun.” Check that the journal has not changed. Supply the start time and category in ZenRun, review duplicates and journey progress, then approve. Check that one private walk appears with “Added via Muse”.
5. Turn on **Propose runs**. Repeat with a 5 km run in 27 minutes. Reject one proposal and disconnect with another still pending. Verify that neither becomes an activity and that the earlier walk remains.
6. Repeat with an independent client. Record the app and client versions and the outcome of each step, without credentials or journal data. Check the [remaining TestFlight requirements](V1.7_AGENT_SPEC.md#6-testflight-release-gates) before rollout.

## Limits and retention

Connections expire after 90 days. A connection can read 60 times per minute and propose 20 activities per rolling day. Each runner can have ten pending proposals. Proposals expire after 48 hours or end earlier when access ends. Only the signed-in runner can approve.

ZenRun stores a hash of the credential. It retains access events and unapproved activity details for 30 days after use or decision, with hourly cleanup. It keeps retry markers until the connection expires and keeps the attribution for approved entries. Disconnecting cannot erase answers already held by the client.

## Local checks

From `backend/`, run each module in a fresh Python process because application startup creates tables. The PostgreSQL variant uses `initdb` and `pg_ctl` to start and stop a temporary local server.

```sh
for module in test_agents test_agent_activity test_agent_reads test_agent_visibility test_journal; do
  uv run --isolated --no-project --python 3.11 --with-requirements requirements.txt --with httpx python -m unittest "$module" || break
done
ZENRUN_TEST_POSTGRES=1 uv run --isolated --no-project --python 3.11 --with-requirements requirements.txt --with httpx python -m unittest test_agents
```

From `frontend/`, run `npm run test:agents`, `npm run test:journal-health`, `npm run test:watch-bridge` and `npx tsc --noEmit`.
