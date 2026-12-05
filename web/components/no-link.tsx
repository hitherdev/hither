import { SetupMessage } from "./connection-setup";
import { SetupPrompt } from "./setup-prompt";
import { finePrint, proseLink } from "./site-chrome";

/** Shown when someone opens a setup page without the link from an agent. */
export function NoLink() {
  return (
    <SetupMessage
      title="There’s nothing to connect yet."
      detail="Setup starts in your assistant. Copy the setup prompt into it, and it will send you a link that opens here."
    >
      <SetupPrompt />
      <p className={finePrint}>
        Already set up?{" "}
        <a className={proseLink} href="/dashboard">
          Open your dashboard
        </a>
        .
      </p>
    </SetupMessage>
  );
}
