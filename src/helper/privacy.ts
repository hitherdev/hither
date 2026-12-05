import { z } from "zod";

import { privacyStateSchema } from "./local-protocol";
import type { LocalOutput } from "./local-protocol";
import { desktopPermissionStatus } from "./plugins/desktop";

type PrivacyStatus = LocalOutput<"privacy.status">;
const desktopReport = z.object({
  accessibility: z.object({ state: privacyStateSchema }),
  screen_recording: z.object({ state: privacyStateSchema }),
});
const macSettings =
  "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_";
// macOS has no supported FDA status query. Retain an observed failure only
// until the next person-initiated copy attempt, without probing Safari stores.
let needsFullDiskAccess = false;
export function recordPrivacyFailure(error: unknown): void {
  if (
    error instanceof Error &&
    error.message.startsWith("safari_needs_full_disk_access")
  ) {
    needsFullDiskAccess = true;
  }
}
export async function observePrivacy<T>(action: () => Promise<T>): Promise<T> {
  needsFullDiskAccess = false;
  try {
    return await action();
  } catch (error) {
    recordPrivacyFailure(error);
    throw error;
  }
}
export async function privacyStatus(): Promise<PrivacyStatus> {
  if (process.platform !== "darwin" && process.platform !== "win32") {
    return [];
  }
  const accessibility: PrivacyStatus[number] = {
    permission: "accessibility",
    title: "Accessibility",
    state: "unknown",
  };
  const screenRecording: PrivacyStatus[number] = {
    permission: "screen_recording",
    title:
      process.platform === "darwin" ? "Screen Recording" : "Screen capture",
    state: "unknown",
  };
  const status = [accessibility, screenRecording];
  try {
    const report = await desktopPermissionStatus();
    if (report !== undefined) {
      const parsed = desktopReport.parse(report);
      for (const row of status) {
        if (row.permission !== "full_disk_access") {
          row.state = parsed[row.permission].state;
        }
      }
    }
  } catch (error) {
    console.error("privacy_status_failed", error);
  }
  if (process.platform === "darwin") {
    accessibility.settingsUrl = `${macSettings}Accessibility`;
    screenRecording.settingsUrl = `${macSettings}ScreenCapture`;
    if (needsFullDiskAccess) {
      status.push({
        permission: "full_disk_access",
        title: "Full Disk Access",
        state: "denied",
        settingsUrl: `${macSettings}AllFiles`,
      });
    }
  } else {
    screenRecording.settingsUrl =
      "ms-settings:privacy-graphicscaptureprogrammatic";
  }
  return status;
}
