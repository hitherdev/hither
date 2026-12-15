import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { enterCode } from "./consent-dialog";
import { enroll, pair } from "./enrollment";
import { HelperStoppedError, contactHelper } from "./local-control";
import { withInteraction } from "./local-interaction";
import { serviceBundle } from "./mac-install";
import { macBundleRoot } from "./release";
import { serviceInstall } from "./service";
import { configPath, readConfig, stateDir, baseUrl } from "./state";

function parseSetupCode(value: string) {
  const normalized = value.trim().toUpperCase();
  const match =
    /^(C|E)-([A-F0-9]{12})$/.exec(normalized) ??
    /(?:^|[^A-Z0-9])(C|E)-([A-F0-9]{12})(?:$|[^A-Z0-9])/.exec(normalized);
  const code = match?.[2];
  if (!match || !code) {
    throw new Error(
      "Paste a setup code starting with C- or E- (or the full setup link)."
    );
  }
  return {
    kind: match[1] === "E" ? "enrollment" : "connection",
    code,
  };
}
export async function macSetup(prefilled?: string): Promise<boolean> {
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
export async function openMacApp(): Promise<void> {
  const root = macBundleRoot();
  if (!root) {
    throw new Error("mac_app_bundle_required");
  }
  if (existsSync(configPath)) {
    const config = await readConfig();
    if (config.url !== baseUrl) {
      throw new Error(
        "device_paired_to_different_service_use_separate_state_directory"
      );
    }
    // A running helper owns its window. Never replace it during live work.
    try {
      if (!(await contactHelper("ui.open", {})).accepted) {
        await openAfterStartup();
      }
      return;
    } catch (error) {
      if (!(error instanceof HelperStoppedError)) {
        throw error;
      }
    }
  } else if (!(await macSetup())) {
    return;
  }

  const bundle = await serviceBundle(root, homedir(), stateDir);
  await serviceInstall(join(bundle, "Contents/MacOS/Hither"));
  await openAfterStartup();
}

// launchctl returns before the helper is listening. Only retry a known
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
