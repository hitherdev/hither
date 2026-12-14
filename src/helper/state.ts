import {
  appendFile,
  chmod,
  mkdir,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import type {
  HelperCall as Call,
  OperationReply as Result,
} from "../shared/protocol";
import { releaseInfo } from "./release";

export interface Config {
  url: string;
  deviceId: string;
  token: string;
  name: string;
}
export const stateDir =
  process.env.HITHER_STATE_DIR ?? join(homedir(), ".hither");
export const configPath = join(stateDir, "device.json");
const auditPath = join(stateDir, "activity.jsonl");
export const maxContent = 1_000_000;
export const baseUrl =
  process.env.HITHER_URL ?? releaseInfo()?.origin ?? "https://hither.dev";

export function pathOf(value: unknown): string {
  if (typeof value !== "string" || !value) {
    throw new Error("path_required");
  }
  if (value === "~") {
    return homedir();
  }
  if (value.startsWith("~/")) {
    return join(homedir(), value.slice(2));
  }
  return isAbsolute(value) ? value : resolve(homedir(), value);
}

export function stringOf(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new TypeError(`${label}_required`);
  }
  return value;
}

export async function readConfig(): Promise<Config> {
  return JSON.parse(await readFile(configPath, "utf-8")) as Config;
}

export async function saveConfig(config: Config): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
  await chmod(configPath, 0o600);
}

export async function audit(call: Call, result: Result): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  try {
    if ((await stat(auditPath)).size > 5_000_000) {
      await rename(auditPath, `${auditPath}.previous`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  await appendFile(
    auditPath,
    `${JSON.stringify({
      at: new Date().toISOString(),
      id: call.id,
      operation: call.operation,
      status: result.ok ? "completed" : result.error,
    })}\n`,
    { mode: 0o600 }
  );
}
