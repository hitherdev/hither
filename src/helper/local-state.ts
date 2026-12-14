import { rm } from "node:fs/promises";
import { hostname } from "node:os";

import { helperProtocolVersion } from "../shared/protocol";
import { api } from "./api";
import { forgetAll } from "./approvals";
import type { LocalOutput } from "./local-protocol";
import { desktopController, desktopPaused } from "./plugins/desktop-control";
import { baseUrl, configPath, readConfig } from "./state";
import type { Config } from "./state";
import { updateStatus } from "./update";

export async function revokeMachine(config: Config): Promise<void> {
  await api("/api/device/revoke", config.token, {}, config.url);
  await forgetAll();
  await rm(configPath);
}
export async function machineStatus(
  state: LocalOutput<"status">["state"],
  config = readConfig
): Promise<LocalOutput<"status">> {
  const current = await savedConfig(config);
  const update = await updateStatus();
  return {
    protocolVersion: helperProtocolVersion,
    appVersion: update.version,
    lastUpdateCheck: update.lastUpdateCheck,
    updateStaged: update.updateStaged,
    pid: state === "stopped" ? null : process.pid,
    desktop: {
      controller: desktopController()?.name ?? null,
      paused: desktopPaused(),
    },
    state: state === "stopped" ? "stopped" : current ? state : "unpaired",
    ...machineIdentity(current),
  };
}

async function savedConfig(
  config: () => Promise<Config>
): Promise<Config | undefined> {
  try {
    return await config();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    return undefined;
  }
}
function machineIdentity(config?: Config) {
  if (config) {
    return { url: config.url, deviceId: config.deviceId, name: config.name };
  }
  return { url: baseUrl, deviceId: null, name: hostname() };
}
