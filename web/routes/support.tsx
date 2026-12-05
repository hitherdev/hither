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

export const Route = createFileRoute("/support")({
  head: () =>
    pageHead({
      path: "/support",
      title: "Support · Hither",
      description:
        "Get help with Hither, revoke agent access, or report a security issue.",
    }),
  component: Support,
});

function Support() {
  return (
    <LegalPage
      title="Support"
      intro={
        <p>
          Start with the{" "}
          <Link className={proseLink} to="/docs">
            help guides
          </Link>{" "}
          or email <SupportEmail />.
        </p>
      }
    >
      <LegalSection id="stop-access" title="Stop agent access">
        <p>
          To disconnect every agent on a machine right away, run{" "}
          <code className={legalCode}>hither revoke</code> on that machine, or
          remove an agent from the Hither app or{" "}
          <Link className={proseLink} to="/dashboard">
            dashboard
          </Link>
          . See{" "}
          <Link
            className={proseLink}
            to="/docs/$guide"
            params={{ guide: "security" }}
            hash="stop-access"
          >
            Approve and stop access
          </Link>{" "}
          for all revocation options.
        </p>
      </LegalSection>

      <LegalSection id="help" title="Get help">
        <ul className={legalList}>
          <li>
            <Link className={proseLink} to="/docs">
              Getting started
            </Link>{" "}
            and{" "}
            <Link
              className={proseLink}
              to="/docs/$guide"
              params={{ guide: "apps" }}
            >
              Setup guides
            </Link>
          </li>
          <li>
            <Link
              className={proseLink}
              to="/docs/$guide"
              params={{ guide: "troubleshooting" }}
            >
              Troubleshooting
            </Link>
          </li>
          <li>
            Email <SupportEmail /> with your operating system and any error
            message (never send passwords, tokens, or setup links).
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="security" title="Security issues">
        <p>
          Email <SupportEmail /> with &quot;Security&quot; in the subject line
          and steps to reproduce. Please test only against your own account and
          machines.
        </p>
        <p>
          See also the{" "}
          <Link className={proseLink} to="/privacy">
            privacy policy
          </Link>{" "}
          and{" "}
          <Link className={proseLink} to="/terms">
            terms of service
          </Link>
          .
        </p>
      </LegalSection>
    </LegalPage>
  );
}
