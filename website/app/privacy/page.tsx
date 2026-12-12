import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Privacy Policy — ZenRun',
  description: 'How ZenRun handles your data.',
};

export default function PrivacyPage() {
  return (
    <div className="max-w-3xl mx-auto px-6 py-20 md:py-28">
      <h1 className="text-4xl font-extrabold text-gray-900 mb-2">Privacy Policy</h1>
      <p className="text-sm text-gray-400 mb-12">Last updated: December 12, 2026</p>

      <div className="prose prose-gray max-w-none space-y-8 text-[15px] leading-relaxed text-gray-600">
        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-3">1. Information We Collect</h2>
          <p>
            When you create a ZenRun account, we collect your email address,
            display name, and an optional handle. When you use the app, we
            store the running and walking data you log: distance, time,
            date, category, and (for GPS-tracked activities) the route. We
            also store step counts, weight entries, scenic photos, and goal
            settings if you use those features.
          </p>
          <p>
            When you record an outdoor activity with GPS, ZenRun can continue
            recording your route while your screen is locked or you use another app.
            We do not follow you around the web.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-bold text-gray-900">Health connections</h2>
          <p>
            <strong>Apple Health.</strong> You choose which summaries to show on
            your iPhone: steps, sleep duration, resting heart rate, heart rate
            variability, strength sessions and weight changes. ZenRun shows these
            in Health Center and uses selected readings to give context to runs
            and walks. These summaries stay on the device. You can turn
            each display off in Health Center → Health connections and change read permissions
            in Apple Health. If you separately choose to import a run or walk,
            ZenRun saves that workout to your account, including available route
            and fitness data such as heart rate.
          </p>
          <p>
            <strong>Oura.</strong> If you connect your Oura account, ZenRun requests
            permission to read daily summaries. Your iPhone requests Readiness,
            Sleep and Activity scores directly from Oura for Home, Health Center
            and the date of a run or walk you open. When you open Oura Center,
            your iPhone also reads sleep periods and stages, overnight averages,
            temperature deviations, activity, stress, resilience, rest mode
            and ring information. Day details include overnight movement,
            activity intensity and the effect of naps on scores.
          </p>
          <p>
            In Oura Center you can separately authorize heart rate and overnight
            samples, blood oxygen, cardiovascular health, workouts and their labels,
            sessions including movement, and tags including times and custom names.
            ZenRun does not request your Oura email, profile or tag comments.
          </p>
          <p>
            Personal insights reads up to 210 days of Oura summaries to compare
            recent readings with your previous 30, 90 or 180 days. If you choose
            to compare runs and walks, your iPhone matches those readings with
            your ZenRun journal, including run ratings and gym sessions. It also
            uses strength training dates from Apple Health and Oura workouts
            if you turned on those connections. Oura readings and the resulting
            comparisons stay in memory on your phone. ZenRun does not send them
            to our servers, the Guide, connected AI
            services or other runners.
          </p>
          <p>
            You sign in with Oura. Our server exchanges the authorization code,
            renews access and handles requests to revoke it. ZenRun stores the
            access and refresh tokens in the Keychain on that iPhone, not in
            our database. Oura handles your information under its{' '}
            <a href="https://ouraring.com/privacy-policy" className="text-coral hover:underline">
              privacy policy
            </a>.
          </p>
          <p>
            To stop updates, choose Health Center → Health connections → Disconnect Oura. ZenRun
            removes the tokens from the iPhone and asks Oura to revoke access.
            If the request fails, remove ZenRun from your connected apps in Oura.
            Signing out of ZenRun or deleting your account clears local access on
            that iPhone. You can also revoke permission directly in Oura at any time.
            Disconnecting does not delete your records in Oura or change your
            Apple Health settings.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-3">2. How We Use Your Information</h2>
          <p>Your data is used to:</p>
          <ul className="list-disc pl-6 space-y-1">
            <li>Display your running statistics, personal records, and achievements</li>
            <li>Calculate rhythm, goals progress, and month-in-review summaries</li>
            <li>Show your name and handle in circles you join</li>
            <li>Send password reset emails when you request them</li>
          </ul>
          <p>We do not sell, rent, or share your personal data with third parties for marketing purposes.</p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-3">3. Data Storage & Security</h2>
          <p>
            Your data is stored on secure servers hosted by Railway (railway.app). Passwords
            are hashed using bcrypt and are never stored in plain text. API communication is
            encrypted via HTTPS. Authentication uses JSON Web Tokens (JWT) that expire after 7 days.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-3">4. Circles & Social Features</h2>
          <p>
            When you join a circle, other members can see your display name,
            handle, recent activity, and shared scenic photos. You choose
            what to share. You can leave a circle at any time and your
            activity stops appearing immediately.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-3">5. Data Retention & Deletion</h2>
          <p>
            Your data is retained as long as your account is active. You may request
            account deletion by contacting us at{' '}
            <a href="mailto:support@zenrun.co" className="text-coral hover:underline">
              support@zenrun.co
            </a>
            . Upon deletion, all your personal data, runs, and circle memberships will be
            permanently removed.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-3">6. Third-Party Services</h2>
          <p>
            ZenRun uses the following third-party services:
          </p>
          <ul className="list-disc pl-6 space-y-1">
            <li><strong>Railway</strong> — backend hosting and database</li>
            <li><strong>Expo / EAS</strong> — app building and distribution</li>
            <li><strong>Oura</strong> — optional scores, health readings and activity history</li>
          </ul>
          <p>Each service has its own privacy policy governing their handling of data.</p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-3">7. Children&apos;s Privacy</h2>
          <p>
            ZenRun is not intended for children under 13. We do not knowingly collect
            personal information from children under 13.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-3">8. Changes to This Policy</h2>
          <p>
            We may update this policy from time to time. Changes will be posted on this
            page with an updated revision date. Continued use of the app after changes
            constitutes acceptance of the updated policy.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-gray-900 mb-3">9. Contact</h2>
          <p>
            Questions about this privacy policy? Contact us at{' '}
            <a href="mailto:support@zenrun.co" className="text-coral hover:underline">
              support@zenrun.co
            </a>.
          </p>
        </section>
      </div>
    </div>
  );
}
