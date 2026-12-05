import { createFileRoute, Link } from "@tanstack/react-router";

import {
  LegalPage,
  LegalSection,
  SupportEmail,
  legalCode,
} from "../components/legal-page";
import { proseLink } from "../components/site-chrome";
import { pageHead } from "../lib/site";

export const Route = createFileRoute("/terms")({
  head: () =>
    pageHead({
      path: "/terms",
      title: "Terms of service · Hither",
      description: "Terms for using Hither and the Hither helper.",
    }),
  component: Terms,
});

function Terms() {
  return (
    <LegalPage
      title="Terms of service"
      intro={
        <p>
          These terms cover your use of Hither (hither.dev) and the Hither
          helper software. By using Hither, you agree to them.
        </p>
      }
    >
      <LegalSection id="service" title="1. Using Hither">
        <p>
          Hither connects AI apps you choose to machines where you locally
          approve access. You are responsible for the machines you connect, the
          permissions you grant, and reviewing what your AI agents do.
        </p>
        <p>
          Only connect machines you own or have permission to control, and do
          not abuse, disrupt, or use Hither for anything unlawful. If you find a
          security issue, please report it via{" "}
          <Link className={proseLink} to="/support" hash="security">
            Support
          </Link>
          .
        </p>
      </LegalSection>

      <LegalSection id="content" title="2. Your content and third-party apps">
        <p>
          You keep full ownership of your files, commands, and outputs. You give
          us permission only to relay and briefly hold them as needed to operate
          Hither, as described in our{" "}
          <Link className={proseLink} to="/privacy">
            privacy policy
          </Link>
          .
        </p>
        <p>
          AI apps you connect (such as Claude, ChatGPT, or Cursor) are separate
          services governed by their own terms and privacy policies.
        </p>
      </LegalSection>

      <LegalSection id="liability" title="3. Disclaimers and liability">
        <p>
          Hither is provided &quot;as is&quot; and &quot;as available&quot;
          without warranties of uptime, accuracy, or fitness for a particular
          purpose. Features and limits may change as the product evolves.
        </p>
        <p>
          To the maximum extent permitted by law, we are not liable for
          indirect, incidental, or consequential damages, lost data, or actions
          taken by an AI agent you approved. Our total liability for any claim
          is limited to the amount you paid us for Hither in the 12 months
          before the claim.
        </p>
      </LegalSection>

      <LegalSection id="termination" title="4. Ending access and changes">
        <p>
          You can stop using Hither anytime by running{" "}
          <code className={legalCode}>hither revoke</code> on your machines and
          emailing <SupportEmail /> to delete your account. We may suspend or
          end access if you violate these terms or put the service or others at
          risk.
        </p>
        <p>
          We may update these terms and change the date at the top. Continuing
          to use Hither means you accept the updated terms. Questions go to{" "}
          <SupportEmail />.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
