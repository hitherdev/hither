import { createFileRoute, Link } from "@tanstack/react-router";

import {
  LegalPage,
  LegalSection,
  SupportEmail,
  legalCode,
  legalList,
} from "../components/legal-page";
import { proseLink } from "../components/site-chrome";
import { pageHead } from "../lib/site";

export const Route = createFileRoute("/privacy")({
  head: () =>
    pageHead({
      path: "/privacy",
      title: "Privacy policy · Hither",
      description:
        "How Hither collects, uses, and protects your information across the website, hosted service, and helper app.",
    }),
  component: Privacy,
});

function Privacy() {
  return (
    <LegalPage
      title="Privacy policy"
      intro={
        <p>
          Hither (hither.dev) lets AI agents use a machine you approve. We only
          collect and process information needed to run the service for you. We
          do not sell your data, run ads, or use your data to train AI models.
        </p>
      }
    >
      <LegalSection id="collect" title="1. Information we collect">
        <ul className={legalList}>
          <li>
            <strong>Account information:</strong> If you create an account, we
            store your name, email address, and basic sign-in and session
            information. If you sign in with Google, we request only your basic
            identity (<code className={legalCode}>openid</code>,{" "}
            <code className={legalCode}>email</code>,{" "}
            <code className={legalCode}>profile</code>) to sign you in and
            display your account. We never access Gmail, Drive, Calendar, or
            other Google services.
          </li>
          <li>
            <strong>Devices and connections:</strong> Configuration needed to
            enforce your rules and route requests, such as device names,
            connection permissions, folder rules, and basic activity metadata.
          </li>
          <li>
            <strong>Relayed content:</strong> Requests, files, and outputs pass
            through Hither over encrypted connections (TLS) so your AI app can
            reach your approved machine. We do not inspect your relayed content
            or log payloads, and temporary copies (such as queued tasks or file
            transfers) exist only while needed to complete delivery.
          </li>
          <li>
            <strong>Local helper data:</strong> Configuration, local logs, and
            any browser sign-ins you choose to import stay on your machine.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="use" title="2. How we use and share information">
        <p>
          We use your information solely to operate, secure, and improve Hither,
          send transactional emails you request (such as sign-in codes or setup
          links), and prevent abuse.
        </p>
        <p>
          We rely on standard cloud infrastructure, email, authentication (such
          as Google if you use Google sign-in), and privacy-respecting analytics
          providers to run Hither. They process data only to provide those
          services and not for advertising. Any AI app you connect (such as
          Claude, ChatGPT, or Cursor) receives what you allow it to access under
          its own privacy policy. We may also disclose information if required
          by law.
        </p>
      </LegalSection>

      <LegalSection id="retention" title="3. Data retention">
        <p>
          We keep information only for as long as reasonably necessary to
          provide Hither, maintain your account and connections, prevent abuse,
          and meet legal obligations. Temporary relayed data, queued results,
          and activity metadata expire automatically.
        </p>
        <p>
          Contact us at <SupportEmail /> anytime if you want your account or
          data removed.
        </p>
      </LegalSection>

      <LegalSection id="cookies" title="4. Cookies and storage">
        <p>
          We use essential cookies and browser storage to keep you signed in,
          remember display preferences, and protect against automated abuse. We
          do not use advertising cookies or cross-site trackers.
        </p>
      </LegalSection>

      <LegalSection id="choices" title="5. Your choices and contact">
        <p>
          You can revoke an agent&apos;s access anytime from the Hither app, the{" "}
          <Link className={proseLink} to="/dashboard">
            dashboard
          </Link>
          , or by running <code className={legalCode}>hither revoke</code> on
          your machine. If you signed in with Google, you can revoke Hither
          anytime in your Google Account settings.
        </p>
        <p>
          To access, export, or delete your account and data, email{" "}
          <SupportEmail />. We may update this policy as Hither evolves and
          revise the date at the top when we do.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
