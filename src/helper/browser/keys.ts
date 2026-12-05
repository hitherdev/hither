import { execFile, spawn } from "node:child_process";
import { pbkdf2Sync, createDecipheriv, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import type { BrowserSource } from "./sources";

const execute = promisify(execFile);
export interface CookieKeys {
  v10?: Buffer;
  v11?: Buffer;
  empty?: Buffer;
  gcm?: Buffer;
}
const derive = (secret: string, iterations: number) =>
  pbkdf2Sync(secret, "saltysalt", iterations, 16, "sha1");

export async function windowsKey(root: string): Promise<Buffer> {
  const state = JSON.parse(
    await readFile(join(root, "Local State"), "utf-8")
  ) as {
    os_crypt?: { encrypted_key?: string; app_bound_encrypted_key?: string };
  };
  if (state.os_crypt?.app_bound_encrypted_key) {
    throw new Error(
      "browser_app_bound_encryption: this browser blocks cookie import on Windows; sign in to the agent profile instead"
    );
  }
  const wrapped = Buffer.from(state.os_crypt?.encrypted_key ?? "", "base64");
  if (wrapped.subarray(0, 5).toString() !== "DPAPI") {
    throw new Error("browser_key_missing");
  }
  const script =
    "Add-Type -AssemblyName System.Security; $value=[Console]::In.ReadToEnd(); $plain=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($value),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($plain))";
  const shell = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32/WindowsPowerShell/v1.0/powershell.exe"
  );
  const value = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      shell,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
      { stdio: ["pipe", "pipe", "ignore"], windowsHide: true }
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.once("error", () => {
      reject(new Error("browser_keychain_unavailable"));
    });
    child.once("close", (code) => {
      if (code === 0) {
        resolve(output.trim());
      } else {
        reject(new Error("browser_keychain_denied"));
      }
    });
    child.stdin.on("error", () => {
      reject(new Error("browser_keychain_unavailable"));
    });
    child.stdin.end(wrapped.subarray(5).toString("base64"));
  });
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) {
    throw new Error("browser_key_invalid");
  }
  return key;
}

export async function resolveCookieKeys(
  source: BrowserSource,
  root: string,
  os: NodeJS.Platform
): Promise<CookieKeys> {
  if (os === "win32") {
    return { gcm: await windowsKey(root) };
  }
  if (os === "darwin") {
    if (!source.service || !source.account) {
      throw new Error("browser_key_missing");
    }
    try {
      const { stdout } = await execute(
        "/usr/bin/security",
        [
          "find-generic-password",
          "-w",
          "-s",
          source.service,
          "-a",
          source.account,
        ],
        { maxBuffer: 65_536 }
      );
      return { v10: derive(stdout.replace(/\r?\n$/, ""), 1003) };
    } catch {
      throw new Error(
        "browser_keychain_denied: allow this import once in the macOS Keychain prompt"
      );
    }
  }
  if (os !== "linux") {
    throw new Error("unsupported_browser_platform");
  }
  const keys: CookieKeys = { v10: derive("peanuts", 1), empty: derive("", 1) };
  if (source.secretApplication) {
    try {
      const { stdout } = await execute(
        "secret-tool",
        ["lookup", "application", source.secretApplication],
        { timeout: 120_000, maxBuffer: 65_536 }
      );
      if (stdout) {
        keys.v11 = derive(stdout.replace(/\r?\n$/, ""), 1);
      }
    } catch {
      /* v10 imports still work; v11 cookies are counted as skipped. */
    }
  }
  return keys;
}

function unbind(value: Buffer, host: string, version: number): Buffer | null {
  if (version < 24) {
    return value;
  }
  const digest = createHash("sha256").update(host).digest();
  return value.subarray(0, 32).equals(digest) ? value.subarray(32) : null;
}

function decrypt(
  payload: Buffer,
  key: Buffer,
  gcm: boolean,
  host: string,
  version: number
): string | null {
  try {
    let plaintext: Buffer;
    if (gcm) {
      const decoder = createDecipheriv(
        "aes-256-gcm",
        key,
        payload.subarray(0, 12)
      );
      decoder.setAuthTag(payload.subarray(-16));
      plaintext = Buffer.concat([
        decoder.update(payload.subarray(12, -16)),
        decoder.final(),
      ]);
    } else {
      const decoder = createDecipheriv(
        "aes-128-cbc",
        key,
        Buffer.alloc(16, 32)
      );
      plaintext = Buffer.concat([decoder.update(payload), decoder.final()]);
    }
    return unbind(plaintext, host, version)?.toString("utf-8") ?? null;
  } catch {
    return null;
  }
}

export function decryptCookie(
  encrypted: Uint8Array,
  keys: CookieKeys,
  host: string,
  version: number,
  os: NodeJS.Platform
): string | null {
  const value = Buffer.from(encrypted);
  const prefix = value.subarray(0, 3).toString();
  const payload = value.subarray(3);
  if (os === "win32") {
    return prefix === "v10" && keys.gcm
      ? decrypt(payload, keys.gcm, true, host, version)
      : null;
  }
  if (prefix === "v10" || prefix === "v11") {
    return decryptPosixCookie(prefix, payload, keys, host, version);
  }
  if (/^v\d\d$/.test(prefix)) {
    return null;
  }
  return unbind(value, host, version)?.toString("utf-8") ?? null;
}

function decryptPosixCookie(
  prefix: string,
  payload: Buffer,
  keys: CookieKeys,
  host: string,
  version: number
) {
  const key = prefix === "v10" ? keys.v10 : keys.v11;
  if (!key) {
    return null;
  }
  return (
    decrypt(payload, key, false, host, version) ??
    (keys.empty ? decrypt(payload, keys.empty, false, host, version) : null)
  );
}
