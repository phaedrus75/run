# Test the Oura connector on iPhone

ZenRun shows today’s Oura Readiness, Sleep and Activity scores on Home. Health Center and private activity details show the scores for the date you review. The connector is optional and starts off. Apple Health supplies sleep duration, steps, resting heart rate, heart rate variability, strength sessions, weight trends and workout imports. Connecting or disconnecting Oura does not change those settings.

## Configure the service

1. Register ZenRun in [Oura API Applications](https://cloud.ouraring.com/oauth/applications). Oura limits new applications to [ten users before approval](https://cloud.ouraring.com/v2/docs). Review the [API agreement](https://cloud.ouraring.com/legal/api-agreement) and the app’s privacy disclosures before wider distribution.
2. Register the exact HTTPS redirect URI for the API used by the iPhone. With the current `frontend/services/config.ts`, this is `https://run-production-83ca.up.railway.app/oura/callback`. A staging build must use its own API origin and matching redirect URI.
3. Set these variables in the backend environment. Keep the client secret out of the repository, Expo configuration, chat and logs.
   - `OURA_CLIENT_ID`: the application ID from Oura.
   - `OURA_CLIENT_SECRET`: the application secret from Oura.
   - `OURA_ORIGIN`: the API origin without a path, currently `https://run-production-83ca.up.railway.app`.
   - `ZENRUN_OURA_ENABLED=1`: allow connections and score reads. Leave unset until the service is ready. This switch applies to all accounts on that server.
4. Deploy the API with the Oura routes. Exclude callback query parameters and OAuth request and response bodies from proxy and monitoring logs. Check that a signed-in request to `/me/oura/config` returns `enabled: true`, the public client ID and the registered redirect URI.
5. Install a new native iOS build. TestFlight build 52 lacks the native browser and Keychain dependencies. An over-the-air update cannot add them.

## Check the connection

1. Sync the ring in Oura. In ZenRun, open **Drawer → Health Center → Health connections → Connect Oura**. Cancel once and check that Home shows no scores. Try again and allow daily summaries.
2. Compare today’s scores on Home with Oura. Pull to refresh after syncing. Select a past date in Health Center. A dash means no score for that date. If all three are missing, Health Center shows a message. ZenRun never substitutes another day’s scores.
3. Open a run and a walk. Compare the Oura scores with the day each activity started. Check that the Apple Health section excludes heart readings and strength workouts that ended after the activity started. Importing a workout still requires a separate action.
4. Revoke access in Oura. Refresh Home and check that the scores disappear. Reconnect in Health connections, then test **Disconnect Oura**. Without a network connection, ZenRun removes local access and asks you to confirm revocation in Oura.
5. Sign out and try another ZenRun account. It should have no access to the first account’s scores. Signing out removes the local grant. To revoke the provider’s permission, disconnect before signing out or use Oura’s connected apps.

## Data handling

The app uses [Oura’s authorization code flow](https://cloud.ouraring.com/docs/authentication) with a random state and PKCE. Oura returns a code to the HTTPS callback. ZenRun forwards it to the fixed iOS callback `com.phaedrus75.runzen://oura/callback`. Only the initiating phone holds the verifier. The signed-in app uses the server for token exchange, renewal and revocation. The server stores no Oura grants or scores. The phone keeps the current grant in a device-only Keychain entry for the signed-in account.

The phone requests `day,score` from Oura’s `daily_readiness`, `daily_sleep` and `daily_activity` endpoints. It uses the iPhone’s local calendar date for today, the date selected in Health Center or the start of the activity being viewed. Oura’s `daily` permission covers more than the fields ZenRun displays. ZenRun keeps the readings in memory and does not send them to the Guide, Muse, social views or its own API.

## Local checks

From `frontend/`, run `npm run test:oura`, `npm run test:journal-health` and `npx tsc --noEmit`. From `backend/`, run `uv run --isolated --no-project --python 3.11 --with-requirements requirements.txt --with httpx python -m unittest test_oura`. These tests simulate Oura and do not require a real ring or credentials.
