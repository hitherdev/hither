import { enterSetup, openApp, startThisRelease } from "./app";
import { notify } from "./consent-dialog";
import { HelperStoppedError, contactHelper } from "./local-control";
import { interactionBusy } from "./local-interaction";
import { runningHelperOutdated } from "./takeover";

function parseDeepLink(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length !== 36 ||
    !/^hither:\/\/connect\?code=[CE]-[A-F0-9]{12}$/.test(value)
  ) {
    throw new Error("invalid_hither_link");
  }
  return value.slice("hither://connect?code=".length);
}
export async function acceptDeepLink(value: unknown): Promise<boolean> {
  const code = parseDeepLink(value);
  if (await interactionBusy()) {
    return await refuseBusyLink();
  }
  try {
    return await enterSetup(code);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return await refuseBusyLink();
    }
    throw error;
  }
}
async function refuseBusyLink(): Promise<false> {
  await notify(
    "An approval dialog is already open. Finish it before opening another setup link."
  );
  return false;
}
export async function openDeepLink(link: string): Promise<void> {
  parseDeepLink(link);
  if (await runningHelperOutdated()) {
    await startThisRelease();
  }
  try {
    await contactHelper("setup.connect", { link });
  } catch (error) {
    if (!(error instanceof HelperStoppedError)) {
      throw error;
    }
    if (await acceptDeepLink(link)) {
      await openApp();
    }
  }
}
