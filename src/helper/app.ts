import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

import { enterCode } from "./consent-dialog";
import { enroll, pair } from "./enrollment";
import { HelperStoppedError, contactHelper } from "./local-control";
import { withInteraction } from "./local-interaction";
import { serviceBundle } from "./mac-install";
import { macBundleRoot } from "./release";
import { configPath, readConfig, stateDir, baseUrl } from "./state";
import { runningHelperOutdated, takeOver } from "./takeover";

function parseSetupCode(value: string) {
  const match = /^(C|E)-([A-F0-9]{12})$/.exec(value.trim().toUpperCase());
  const code = match?.[2];
  if (!match || !code) {
    throw new Error(
      "Copy the full setup code, starting with C- or E-, from the setup page."
    );
  }
  return {
    kind: match[1] === "E" ? "enrollment" : "connection",
    code,
  };
}
export async function enterSetup(prefilled?: string): Promise<boolean> {
  return await withInteraction(async () => {
    const entered =
      prefilled ??
      (await enterCode(
        `Enter the setup code shown on ${baseUrl}.\nIt starts with C- for an agent or E- for an account.`
      ));
    if (!entered) {
      return false;
    }
    const setup = parseSetupCode(entered);
    if (setup.kind === "enrollment") {
      await enroll(setup.code, true);
    } else {
      await pair(setup.code, true);
    }
    return true;
  });
}
/** Opening Hither from its icon: set it up, start it, or show its window. */
export async function openApp(): Promise<void> {
  if (existsSync(configPath)) {
    const config = await readConfig();
    if (config.url !== baseUrl) {
      throw new Error(
        "device_paired_to_different_service_use_separate_state_directory"
      );
    }
    // A running helper owns its window. Opening a newer release replaces it.
    try {
      if (await runningHelperOutdated()) {
        await startThisRelease();
      }
      if (!(await contactHelper("ui.open", {})).accepted) {
        await openAfterStartup();
      }
      return;
    } catch (error) {
      if (!(error instanceof HelperStoppedError)) {
        throw error;
      }
    }
  } else if (!(await enterSetup())) {
    return;
  }
  await startThisRelease();
  await openAfterStartup();
}

/** Installs this copy where it belongs and makes it the running helper. */
export async function startThisRelease(): Promise<void> {
  const root = macBundleRoot();
  await takeOver(
    root ? await serviceBundle(root, homedir(), stateDir) : undefined
  );
}

// The service manager returns before the helper is listening. Only retry a known
// not-started result, never a request whose outcome is unknown.
async function openAfterStartup() {
  for (let ms = 40; ms <= 5120; ms *= 2) {
    await delay(ms);
    try {
      if ((await contactHelper("ui.open", {})).accepted) {
        return;
      }
    } catch (error) {
      if (!(error instanceof HelperStoppedError)) {
        throw error;
      }
    }
  }
  throw new Error(
    "Hither could not open its window. Reopen the app to try again."
  );
}
