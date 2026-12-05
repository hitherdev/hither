import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { hostname } from "node:os";

import { consentLabel } from "../shared/consent-label";
import { api } from "./api";
import {
  approvePresentation,
  enrollmentPresentation,
  pairingPresentation,
} from "./approval-presentation";
import { privacyStatus } from "./privacy";
import {
  separatePermissionQuestion,
  asksSeparately,
  connectedPrompt,
  requesterName,
  terminalApproval,
  terminalQuestion,
} from "./prompt";
import { baseUrl, configPath, readConfig, saveConfig, stringOf } from "./state";
import type { Config } from "./state";

export async function enroll(code: string, gui = false): Promise<void> {
  const { existing, url } = await enrollmentContext();
  const pending = await api("/api/enrollment/inspect", null, { code }, url);
  if (
    !(await approvePresentation(
      enrollmentPresentation(pending),
      "Allow this account to manage agent access?",
      gui
    ))
  ) {
    throw new Error("enrollment_denied");
  }
  if (existing && existing.url !== url) {
    throw new Error(
      "device_paired_to_different_service_use_separate_state_directory"
    );
  }
  await confirmEnrollment(code, existing, url);
  console.log(`Added ${hostname()} to your account.`);
}

export async function pair(code: string, gui = false): Promise<void> {
  if (!code) {
    throw new Error("pairing_code_required");
  }
  const existing = existsSync(configPath) ? await readConfig() : null;
  const name = existing?.name ?? hostname();
  const pending = await api("/api/pairings/inspect", null, {
    code,
    platform: process.platform,
  });
  if (
    !(await approvePresentation(
      pairingPresentation(pending),
      "Allow this connection?",
      gui
    ))
  ) {
    await api("/api/pairings/deny", null, { code });
    throw new Error("pairing_denied");
  }
  const fullTerminal = await approveFullTerminal(pending, name, gui);
  const desktop = await approveSeparately(
    pending,
    "desktop",
    name,
    separatePermissionQuestion("desktop"),
    gui
  );
  const mcp = await approveSeparately(
    pending,
    "mcp",
    name,
    separatePermissionQuestion("mcp"),
    gui
  );
  if (existing) {
    const config = existing;
    if (config.url !== baseUrl) {
      throw new Error(
        "device_paired_to_different_service_use_separate_state_directory"
      );
    }
    await api(
      "/api/devices/grant",
      config.token,
      { code, platform: process.platform, fullTerminal, desktop, mcp },
      config.url
    );
    console.log(connectedPrompt(requesterName(pending), config.name));
    await printMacDesktopPrivacyHint(desktop);
    return;
  }
  const token = Buffer.from(randomBytes(32)).toString("hex");
  const registered = await api("/api/devices/register", null, {
    code,
    name,
    deviceToken: token,
    platform: process.platform,
    fullTerminal,
    desktop,
    mcp,
  });
  await saveConfig({
    url: baseUrl,
    deviceId: stringOf(registered.deviceId, "device_id"),
    token,
    name,
  });
  console.log(connectedPrompt(requesterName(pending), name));
  await printMacDesktopPrivacyHint(desktop);
}

async function printMacDesktopPrivacyHint(desktop: boolean): Promise<void> {
  if (!desktop || process.platform !== "darwin") {
    return;
  }
  try {
    const missing = (await privacyStatus()).filter(
      (row) => row.state === "denied"
    );
    if (missing.length === 0) {
      return;
    }
    const titles = missing.map((row) => row.title).join(" and ");
    console.log(
      `Desktop control still needs macOS ${titles} permission. Open System Settings > Privacy & Security, or use Privacy permissions in the Hither menu bar icon; Hither detects the change automatically without restarting. Run hither doctor to verify.`
    );
  } catch {
    /* Non-blocking hint only. */
  }
}

async function approveFullTerminal(
  pending: unknown,
  computer: string,
  gui: boolean
): Promise<boolean> {
  const choice = terminalApproval(pending);
  if (choice !== "ask") {
    return false;
  }
  return await approvePresentation(
    `${consentLabel(requesterName(pending))} (unverified) on ${consentLabel(computer)}; until you revoke it.`,
    terminalQuestion(),
    gui
  );
}

async function approveSeparately(
  pending: unknown,
  capability: "desktop" | "mcp",
  computer: string,
  question: string,
  gui: boolean
): Promise<boolean> {
  if (!asksSeparately(pending, capability)) {
    return false;
  }
  return await approvePresentation(
    `${consentLabel(requesterName(pending))} (unverified) on ${consentLabel(computer)}; until you revoke it.`,
    question,
    gui
  );
}

async function enrollmentContext() {
  const existing = existsSync(configPath) ? await readConfig() : null;
  return {
    existing,
    url: process.env.HITHER_URL ?? existing?.url ?? baseUrl,
  };
}

async function confirmEnrollment(
  code: string,
  existing: Config | null,
  url: string
): Promise<void> {
  const token = existing?.token ?? randomBytes(32).toString("hex");
  const confirmed = await api(
    "/api/enrollment/confirm",
    existing?.token ?? null,
    { code, name: hostname(), ...(existing ? {} : { deviceToken: token }) },
    url
  );
  if (!existing) {
    await saveConfig({
      url,
      deviceId: stringOf(confirmed.deviceId, "device_id"),
      token,
      name: hostname(),
    });
  }
}
