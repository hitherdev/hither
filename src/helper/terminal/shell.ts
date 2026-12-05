import { spawn } from "node:child_process";
import { homedir, platform } from "node:os";

import type { AccessPolicy } from "../../shared/protocol";
import { pathOf, maxContent } from "../state";
import { sandboxPlan, wrapCommand } from "./sandbox";

interface ShellResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export async function prepareCommand(
  command: string,
  cwd: string,
  policy?: AccessPolicy
) {
  const plan = await sandboxPlan(policy, cwd);
  if (plan.mode === "full") {
    const [file, args] = platformShell(command);
    return { file, args, env: { ...process.env }, commandId: undefined };
  }
  const wrapped = await wrapCommand(
    command,
    platform() === "darwin" ? "zsh" : "sh",
    plan
  );
  return {
    file: "/bin/sh",
    args: ["-c", wrapped.command],
    env: { ...sandboxEnvironment(), PATH: await loginPath() },
    commandId: wrapped.commandId,
  };
}

/** Only non-secret process settings cross into a sandboxed command. */
function sandboxEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "TZ",
    "TERM",
    "TMPDIR",
  ]) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  return env;
}

let pathFromLogin: Promise<string> | null = null;

/** Background services start with a short PATH; use the login shell's once. */
async function loginPath(): Promise<string> {
  pathFromLogin ??= run(
    platformShell('printf %s "$PATH"'),
    undefined,
    10_000,
    process.env
  )
    .then((result) => result.stdout.trim() || (process.env.PATH ?? ""))
    .catch(() => process.env.PATH ?? "");
  return await pathFromLogin;
}

function platformShell(command: string): [string, string[]] {
  if (platform() === "win32") {
    return [process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", command]];
  }
  return [platform() === "darwin" ? "/bin/zsh" : "/bin/sh", ["-lc", command]];
}

async function run(
  [file, args]: [string, string[]],
  cwd: string | undefined,
  timeoutMs: number,
  env: NodeJS.ProcessEnv
): Promise<ShellResult> {
  return await new Promise((done, fail) => {
    const child = spawn(file, args, {
      cwd: cwd ? pathOf(cwd) : homedir(),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(
      () => child.kill("SIGKILL"),
      Math.min(Math.max(timeoutMs, 1000), 120_000)
    );
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(0, maxContent);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(0, maxContent);
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      done({ stdout, stderr, code });
    });
  });
}
