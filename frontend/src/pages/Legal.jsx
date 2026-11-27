import { Link } from 'react-router-dom'
import {
  APP_NAME,
  BACKUP_RETENTION,
  DELETION_REQUEST_WINDOW,
  GOVERNING_REGION,
  MINIMUM_AGE,
  OPERATOR_NAME,
  POLICIES_UPDATED,
  SUPPORT_EMAIL,
} from '../lib/legal'

// Public pages (no sign-in): the stores and anyone considering an account
// must be able to read these. Plain prose, one component per document, with
// the shared facts pulled from lib/legal so they can't drift apart.

function LegalPage({ title, updated, children }) {
  return (
    <div className="min-h-screen bg-stone-50 dark:bg-stone-950 text-stone-800 dark:text-stone-200">
      <div className="max-w-2xl mx-auto px-4 py-8 sm:py-12">
        <Link to="/" className="text-sm text-violet-600 dark:text-violet-400 hover:underline">← Back to {APP_NAME}</Link>
        <h1 className="mt-4 text-3xl font-bold tracking-tight text-stone-900 dark:text-stone-100">{title}</h1>
        {updated && <p className="mt-1 text-sm text-stone-500 dark:text-stone-400">Last updated {updated}</p>}
        <div className="mt-8 space-y-8 text-[15px] leading-relaxed">{children}</div>
        <nav className="mt-12 pt-6 border-t border-stone-200 dark:border-stone-800 flex flex-wrap gap-4 text-sm text-stone-500 dark:text-stone-400">
          <Link to="/terms" className="hover:underline">Terms of Service</Link>
          <Link to="/privacy" className="hover:underline">Privacy Policy</Link>
          <Link to="/account/delete" className="hover:underline">Delete your account</Link>
          <a href={`mailto:${SUPPORT_EMAIL}`} className="hover:underline">Contact</a>
        </nav>
      </div>
    </div>
  )
}

function Section({ title, children }) {
  return (
    <section>
      <h2 className="text-lg font-semibold text-stone-900 dark:text-stone-100">{title}</h2>
      <div className="mt-2 space-y-3">{children}</div>
    </section>
  )
}

function Bullets({ items }) {
  return (
    <ul className="list-disc pl-5 space-y-1.5">
      {items.map((item, index) => <li key={index}>{item}</li>)}
    </ul>
  )
}

const Mail = () => <a href={`mailto:${SUPPORT_EMAIL}`} className="text-violet-600 dark:text-violet-400 hover:underline">{SUPPORT_EMAIL}</a>

export function Terms() {
  return (
    <LegalPage title="Terms of Service" updated={POLICIES_UPDATED}>
      <Section title="Who we are">
        <p>
          {APP_NAME} is a climbing log and social app run by {OPERATOR_NAME} (“we”, “us”). These terms are an agreement
          between you and us about using the {APP_NAME} website and mobile apps (together, the “Service”). By creating an
          account or using the Service you agree to them. If you don’t agree, please don’t use {APP_NAME}.
        </p>
      </Section>

      <Section title="Who can use K2">
        <p>
          You must be at least {MINIMUM_AGE} years old. If you are under the age of majority where you live, you confirm a
          parent or guardian has agreed to these terms on your behalf. You may hold one account, and it must be yours: give
          us accurate information and keep your sign-in details to yourself. You are responsible for what happens under your
          account.
        </p>
      </Section>

      <Section title="Your content">
        <p>
          Photos, climbs, notes, comments, reactions, plans and profile details you add to {APP_NAME} are yours. You give us
          a non-exclusive, worldwide, royalty-free licence to store, resize, display and transmit that content so that the
          Service can work — showing your climbs to other members, generating thumbnails, sending notifications, and so on.
          The licence ends when you delete the content or your account, except for copies held in backups for up to{' '}
          {BACKUP_RETENTION}.
        </p>
        <p>
          Everything you post is visible to other {APP_NAME} members. Photos are stored at unguessable addresses that are not
          listed anywhere, but anyone who has such an address can open the photo without signing in — so treat a shared
          photo as public. Don’t post anything you don’t have the right to share, including photos of people who haven’t
          agreed to appear.
        </p>
      </Section>

      <Section title="What’s not allowed">
        <p>Keep it friendly. You may not use {APP_NAME} to:</p>
        <Bullets items={[
          'harass, threaten, bully or demean anyone, or post hateful content;',
          'post nudity, sexual content, graphic violence, or content that promotes self-harm;',
          'post anything illegal, or that infringes someone else’s rights (including photos you don’t have permission to share);',
          'impersonate another person or misrepresent who you are;',
          'send spam, advertising or unsolicited promotion;',
          'scrape, probe, overload or interfere with the Service, or access it other than through the app and website;',
          'photograph inside a gym where the gym does not allow it, or in a way that bothers other climbers.',
        ]} />
      </Section>

      <Section title="Reporting and moderation">
        <p>
          Every post, comment and profile has a Report option, and you can block any member from their profile so that
          neither of you sees the other. We review reports and may remove content, warn, suspend or permanently ban accounts
          that break these terms, at our discretion and without notice. We aim to act on reports within 24 hours. If you
          think we got it wrong, email <Mail /> and we’ll take another look.
        </p>
      </Section>

      <Section title="Deleting your account">
        <p>
          You can delete your account at any time from your profile (Profile → Delete account), or by following the steps on
          our <Link to="/account/delete" className="text-violet-600 dark:text-violet-400 hover:underline">account deletion page</Link>.
          Deletion removes your profile, climbs, photos, comments, reactions, plans, follows and notifications. It cannot be
          undone.
        </p>
      </Section>

      <Section title="Third-party services">
        <p>
          Signing in with Google or Apple is subject to those companies’ terms. Gym details come from Google Maps and are
          subject to Google’s terms. Push notifications are delivered through Apple, Google and Mozilla’s notification
          services. We don’t control these services and aren’t responsible for them.
        </p>
      </Section>

      <Section title="Climbing is dangerous">
        <p>
          {APP_NAME} is a log for recording what you climbed. It is not training, safety or medical advice, and nothing in
          the Service — grades, other members’ sends, plans to meet up — should be relied on when deciding what is safe for
          you. You climb at your own risk.
        </p>
      </Section>

      <Section title="No warranty, limited liability">
        <p>
          {APP_NAME} is provided “as is” and “as available”, free of charge, by one person. We don’t promise it will be
          uninterrupted, error-free or kept forever, and we may change or shut down features at any time. To the fullest
          extent permitted by law, we are not liable for any indirect, incidental or consequential loss, or for any loss of
          data or content, arising from your use of the Service. Where liability cannot be excluded, it is limited to the
          greater of CAD $50 or the amount you paid us in the last twelve months (which is nothing — {APP_NAME} is free).
        </p>
      </Section>

      <Section title="If you use the iOS app">
        <p>
          These terms are between you and us, not Apple. Apple has no obligation to provide support or maintenance for the
          app and is not responsible for any claims relating to it. Apple and its subsidiaries are third-party beneficiaries
          of these terms and may enforce them against you. You confirm you are not in a country subject to a U.S. government
          embargo or on any U.S. restricted-parties list.
        </p>
      </Section>

      <Section title="Changes and governing law">
        <p>
          We may update these terms. If a change matters, we’ll tell you in the app or by email before it takes effect;
          continuing to use {APP_NAME} after that means you accept the new terms. These terms are governed by the laws of{' '}
          {GOVERNING_REGION}, without regard to conflict-of-law rules.
        </p>
      </Section>

      <Section title="Contact">
        <p>Questions, complaints, appeals: <Mail />.</p>
      </Section>
    </LegalPage>
  )
}

export function Privacy() {
  return (
    <LegalPage title="Privacy Policy" updated={POLICIES_UPDATED}>
      <Section title="The short version">
        <p>
          {APP_NAME} collects what it needs to be a climbing log you share with other members, and nothing more. We don’t
          run ads, we don’t use analytics or tracking SDKs, and we never sell or rent your information. You can delete
          everything yourself, in the app, at any time.
        </p>
        <p>The Service is operated by {OPERATOR_NAME}. Contact: <Mail />.</p>
      </Section>

      <Section title="What we collect">
        <p><strong>Account.</strong> Your email address, display name, username, optional bio and Instagram handle, and a
          profile photo. If you sign in with a password we store a salted hash of it, never the password itself. If you sign
          in with Google or Apple we store the identifier they give us for you, your email, and (from Google) your name and
          profile picture.</p>
        <p><strong>Content you add.</strong> Climb photos, grades, outcomes, attempt counts, hold colours, notes, the gym
          and date of each climb, comments, reactions, plans to climb and who’s joining them, gyms you add or favourite, who
          you follow, and reports or blocks you make.</p>
        <p><strong>Device and technical.</strong> Your device’s time zone (so climbs land on the right day), push
          notification tokens for devices where you turn notifications on, and, when you send feedback, your browser or app
          version. Our servers keep standard request logs (IP address, path, time, user agent) for about 30 days for security
          and debugging.</p>
        <p><strong>What we don’t collect.</strong> Precise location, contacts, advertising identifiers, payment details, or
          anything from your device beyond what you choose to upload.</p>
      </Section>

      <Section title="How we use it">
        <Bullets items={[
          'to run the Service: show your climbs and sessions to other members, group climbs into sessions, send the notifications you ask for;',
          'to keep K2 safe: review reports, enforce blocks, detect abuse and rate-limit misuse;',
          'to talk to you: verification, password reset and welcome emails, and replies to your feedback;',
          'to improve K2 using the feedback you send.',
        ]} />
        <p>We rely on your consent and on our legitimate interest in running a small community service. We don’t make
          automated decisions about you.</p>
      </Section>

      <Section title="Who can see what">
        <p>
          Other signed-in members can see your profile (name, username, photo, bio, Instagram handle), your climbs and
          sessions, your comments and reactions, your plans, and who you follow. Your email address is never shown to
          other members. Photos are served from unguessable addresses that are not listed anywhere, but anyone holding
          such an address can open the photo without signing in. Members you block, and members who block you, can’t see
          each other’s content.
        </p>
        <p>Admins (currently, the operator) can see reports and the content they point at in order to act on them.</p>
      </Section>

      <Section title="Who we share it with">
        <p>Only the providers needed to make the Service work, and only the minimum they need:</p>
        <Bullets items={[
          'Google (Sign in with Google; Google Maps Places for gym search; a private Google Sheet where feedback you send is copied so we can track it);',
          'Apple (Sign in with Apple, and push notifications to iPhones and iPads);',
          'Apple, Google and Mozilla push services, which receive only a device token and the notification text;',
          'Google (Gmail), which delivers our emails to you.',
        ]} />
        <p>We may disclose information if the law requires it or to protect the safety of members. We never sell personal
          information or share it for advertising.</p>
      </Section>

      <Section title="How long we keep it">
        <p>
          For as long as your account exists. When you delete your account, everything listed above is removed from our
          live systems immediately; encrypted backups are overwritten within {BACKUP_RETENTION}, and request logs expire on
          their own schedule above. Feedback you sent us may remain in our private spreadsheet, without your account
          attached, for up to twelve months.
        </p>
      </Section>

      <Section title="Your choices and rights">
        <Bullets items={[
          <>
            <strong>Delete:</strong> Profile → Delete account in the app, or see our{' '}
            <Link to="/account/delete" className="text-violet-600 dark:text-violet-400 hover:underline">account deletion page</Link>.
          </>,
          <><strong>Edit:</strong> change your name, username, bio, photo and handle from your profile; edit or delete any climb or comment.</>,
          <><strong>Notifications:</strong> turn push on or off per device from your profile, or in your device settings.</>,
          <><strong>Access and export:</strong> email <Mail /> and we’ll send you a copy of your data within {DELETION_REQUEST_WINDOW}.</>,
        ]} />
        <p>
          Depending on where you live (for example under Canada’s PIPEDA, British Columbia’s PIPA, or the EU/UK GDPR) you may
          have additional rights to access, correct, port or restrict processing of your information, and to complain to a
          regulator. Email us and we’ll help.
        </p>
      </Section>

      <Section title="Children">
        <p>
          {APP_NAME} is not for anyone under {MINIMUM_AGE}, and we don’t knowingly collect information from them. If you
          believe a child has an account, email <Mail /> and we’ll remove it.
        </p>
      </Section>

      <Section title="Cookies and local storage">
        <p>
          The website uses a session cookie and a “remember me” cookie so you stay signed in; the mobile apps store a sign-in
          token on your device instead. We also remember small preferences (like the theme) on your device. There are no
          advertising or third-party tracking cookies.
        </p>
      </Section>

      <Section title="Security and where data lives">
        <p>
          Data is stored on servers in Canada, encrypted in transit. Passwords are hashed; access to the servers is
          limited to the operator. No system is perfectly secure — if we learn of a breach affecting you, we’ll tell you.
        </p>
      </Section>

      <Section title="Changes">
        <p>
          If we change this policy in a way that matters, we’ll let you know in the app or by email before it takes effect.
          The date at the top shows the current version.
        </p>
      </Section>

      <Section title="Contact">
        <p>{OPERATOR_NAME}, <Mail />.</p>
      </Section>
    </LegalPage>
  )
}

export function DeleteAccountInfo() {
  return (
    <LegalPage title="Delete your K2 account">
      <Section title="From the app or website">
        <ol className="list-decimal pl-5 space-y-1.5">
          <li>Sign in and open your profile (the rightmost tab).</li>
          <li>Scroll down and tap <strong>Delete account</strong>.</li>
          <li>Type your username to confirm, then tap <strong>Delete account</strong>.</li>
        </ol>
        <p>Your account is removed immediately and you’re signed out everywhere.</p>
      </Section>

      <Section title="If you can’t sign in">
        <p>
          Email <Mail /> from the address on your account with the subject “Delete my account”. We’ll confirm it’s you and
          delete the account within {DELETION_REQUEST_WINDOW}.
        </p>
      </Section>

      <Section title="What gets deleted">
        <p>
          Everything: your profile and photo, every climb and its photo, comments, reactions, plans and RSVPs, gyms you
          favourited, followers and people you follow, notifications, blocks and reports, push-notification registrations,
          sign-in tokens, and any feedback you sent through the app.
        </p>
        <p>
          Copies in encrypted backups are overwritten within {BACKUP_RETENTION}. Feedback you sent may remain in our private
          spreadsheet, without your account attached, for up to twelve months. Other members’ comments that replied to you
          keep their text but lose the link to your account. Deletion cannot be undone.
        </p>
      </Section>
    </LegalPage>
  )
}
