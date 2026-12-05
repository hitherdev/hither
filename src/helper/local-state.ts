import { rm } from "node:fs/promises";
import { hostname } from "node:os";

import { api } from "./api";
import { daemonUpdateStatus } from "./daemon-update";
import type { LocalOutput } from "./local-protocol";
import { macUpdateStaged } from "./mac-update";
import { baseUrl, configPath, readConfig } from "./state";
import type { Config } from "./state";

export async function revokeMachine(config: Config): Promise<void> {
  await api("/api/device/revoke", config.token, {}, config.url);
  await rm(configPath);
}
export async function machineStatus(
  state: LocalOutput<"status">["state"],
  config = readConfig
): Promise<LocalOutput<"status">> {
  const current = await savedConfig(config);
  const update = await daemonUpdateStatus();
  return {
    ...update,
    appVersion: process.env.HITHER_APP_VERSION ?? null,
    pid: state === "stopped" ? null : process.pid,
    state: state === "stopped" ? "stopped" : current ? state : "unpaired",
    ...machineIdentity(current),
    updateStaged: macUpdateStaged() || update.updateStaged,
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
