# Test the Oura connector on iPhone

ZenRun shows today’s Oura Readiness, Sleep and Activity scores on Home. Health Center and private activity details show the scores for the date you review. The connector is optional and starts off. Apple Health supplies sleep duration, steps, resting heart rate, heart rate variability, strength sessions, weight trends and workout imports. Connecting or disconnecting Oura does not change those settings.

## Oura Center

Open **Health Center → Oura Center → Oura trends**. Only Oura contributes to this view. Select a date, a 7-, 30- or 90-day period and a metric. Tap the chart to inspect a day within the period. The chart leaves gaps for missing dates. Averages use days with readings. Change compares adjacent periods of the same length and requires at least half the days in each.

For 30 or 90 days, **Compare your nights** groups nights around your median sleep duration, previous day’s steps or previous day’s high stress time. Compare average heart rate variability, pulse or Readiness. Only nights with both values count, with five or more nights in each group. These differences cannot establish a cause.

Daily access covers score contributors, sleep periods and stages, overnight averages, temperature deviations, activity, stress, resilience, rest mode and ring details where available. Nightly trends use the longest `long_sleep` period. Nap details remain separate. For extra data choose **Data access**, select the categories and approve in Oura. The optional permissions are `heartrate`, `spo2`, `heart_health`, `workout`, `session` and `tag`. Oura may grant only a subset. **Data coverage** distinguishes disabled access, unavailable collections and empty results.

Day summaries include score changes for naps, walking distance targets, workout labels and tag times. Open **View movement, intensity, sessions and pulse** to request 30-second sleep stages and movement, five-minute activity classes, metabolic equivalent (MET) samples and ring battery for that day. Tap a strip or chart for individual readings. Session access adds meditation movement. Heart rate access adds pulse and heart rate variability (HRV) samples overnight and during authorized sessions. ZenRun omits personal profile, email and tag comments. The [Oura API](https://cloud.ouraring.com/v2/docs) does not expose every feature of the Oura app.

## Personal insights

Choose **Personal insights** and a 30-, 90- or 180-day baseline. Today’s report ends yesterday to avoid partial days. ZenRun compares the last seven completed days with the preceding baseline. Cardiovascular measures use 30 recent days because measurements can be infrequent. Changes need readings on at least half the days in each window, or two dates per window for cardiovascular measures. Bedtime consistency measures the average shift in clock time between adjacent nights, accounting for midnight. High activity and high stress are separate daily durations.

Tap **Compare with runs and walks** to match saved ZenRun activities, including imported workouts, to Oura nights. This does not import Oura workouts. Each group needs five observations. The comparisons describe associations and cannot establish a cause.

- Compare main sleep after a run starting at or after 6 pm with other nights. Compare overnight HRV after a walk lasting at least 60 minutes with other nights. The activity must finish before sleep starts.
- Compare running pace after a day with logged strength training against other runs. ZenRun counts a date once across gym logs, connected Apple Health strength workouts and authorized Oura strength workouts.
- Compare the share of runs rated Tough after an above-usual overnight low heart rate with other rated runs. This uses the lowest sleeping heart rate as a proxy for resting heart rate. The reference is the previous 30 nights, with at least 15 readings.
- Compare sleep duration, HRV and overnight low heart rate before the fastest third of runs with the rest. ZenRun uses the most frequent distance rounded to 0.5 km and includes ties at the cutoff.

Pace and effort comparisons use the longest run of at least 1 km on each date. Pre-run readings must come from a night that finished before the run. Runs without a reliable start time cannot be matched. Dates use the phone’s local calendar and Oura’s assigned sleep day. Missing logs, travel and terrain can affect results.

## Configure the service

1. Register ZenRun in [Oura API Applications](https://cloud.ouraring.com/oauth/applications). Oura limits new applications to [ten users before approval](https://cloud.ouraring.com/v2/docs). Review the [API agreement](https://cloud.ouraring.com/legal/api-agreement) and the app’s privacy disclosures before wider distribution.
2. Register the exact HTTPS redirect URI for the API used by the iPhone. With the current `frontend/services/config.ts`, this is `https://run-production-83ca.up.railway.app/oura/callback`. A staging build must use its own API origin and matching redirect URI.
3. Set these variables in the backend environment. Keep the client secret out of the repository, Expo configuration, chat and logs.
   - `OURA_CLIENT_ID`: the application ID from Oura.
   - `OURA_CLIENT_SECRET`: the application secret from Oura.
   - `OURA_ORIGIN`: the API origin without a path, currently `https://run-production-83ca.up.railway.app`.
   - `ZENRUN_OURA_ENABLED=1`: allow connections and score reads. Leave unset until the service is ready. This switch applies to all accounts on that server.
4. Deploy the updated API before distributing Oura Center. The older broker accepts only daily access. Exclude callback query parameters and OAuth request and response bodies from proxy and monitoring logs. Check that a signed-in request to `/me/oura/config` returns `enabled: true`, the public client ID and the registered redirect URI.
5. Install a new native iOS build. TestFlight build 52 lacks the native browser and Keychain dependencies. An over-the-air update cannot add them.

## Check the connection

1. Sync the ring in Oura. In ZenRun, open **Drawer → Health Center → Health connections → Connect Oura**. Cancel once and check that Home shows no scores. Try again and allow daily summaries.
2. Compare today’s scores on Home with Oura. Pull to refresh after syncing. Select a past date in Health Center. A dash means no score for that date. If all three are missing, Health Center shows a message. ZenRun never substitutes another day’s scores.
3. Open a run and a walk. Compare the Oura scores with the day each activity started. Check that the Apple Health section excludes heart readings and strength workouts that ended after the activity started. Importing a workout still requires a separate action.
4. Revoke access in Oura. Refresh Home and check that the scores disappear. Reconnect in Health connections, then test **Disconnect Oura**. Without a network connection, ZenRun removes local access and asks you to confirm revocation in Oura.
5. Sign out and try another ZenRun account. It should have no access to the first account’s scores. Signing out removes the local grant. To revoke the provider’s permission, disconnect before signing out or use Oura’s connected apps.

## Data handling

The app uses [Oura’s authorization code flow](https://cloud.ouraring.com/docs/authentication) with a random state and PKCE. Oura returns a code to the HTTPS callback. ZenRun forwards it to the fixed iOS callback `com.phaedrus75.runzen://oura/callback`. Only the initiating phone holds the verifier. The signed-in app uses the server for token exchange, renewal and revocation. The server stores no Oura grants or scores. The phone keeps the current grant in a device-only Keychain entry for the signed-in account.

Outside Oura Center the phone requests `day,score` from Oura’s `daily_readiness`, `daily_sleep` and `daily_activity` endpoints. It uses the iPhone’s local calendar date for today, the date selected in Health Center or the start of the activity being viewed. Personal insights reads up to 210 days of selected fields (180 days plus 30 days of context), follows pagination and clears the report on leaving the screen or backgrounding the app. ZenRun keeps Oura readings and comparisons in memory and does not send them to the Guide, Muse, social views or its own API.

## Local checks

From `frontend/`, run `npm run test:oura`, `npm run test:journal-health` and `npx tsc --noEmit`. From `backend/`, run `uv run --isolated --no-project --python 3.11 --with-requirements requirements.txt --with httpx python -m unittest test_oura`. These tests simulate Oura and do not require a real ring or credentials.
