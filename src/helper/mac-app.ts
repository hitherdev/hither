import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { enterCode } from "./consent-dialog";
import { enroll, pair } from "./enrollment";
import { withInteraction } from "./local-interaction";
import { serviceInstall } from "./service";
import { configPath, readConfig, stateDir, baseUrl } from "./state";

const execute = promisify(execFile);
export function macBundleRoot(executable = process.execPath): string | null {
  return executable.endsWith(".app/Contents/MacOS/Hither")
    ? resolve(dirname(executable), "../..")
    : null;
}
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
  } else if (!(await macSetup())) {
    return;
  }
  const destination = join(stateDir, "app/Hither.app");
  if (
    (await realpath(root)) !==
    (await realpath(destination).catch(() => destination))
  ) {
    // A downloaded copy never overwrites an installed version during live work.
    if (!existsSync(destination)) {
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      const work = await mkdtemp(join(dirname(destination), ".install-"));
      try {
        const staged = join(work, "Hither.app");
        await execute("/usr/bin/ditto", [root, staged]);
        await rename(staged, destination);
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    }
    const executable = join(destination, "Contents/MacOS/Hither");
    await execute(executable, ["service", "install"], { env: process.env });
    return;
  }
  await serviceInstall();
}
