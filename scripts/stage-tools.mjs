// Stages one target's pinned tools as <output>/chrome-devtools-mcp/ and
// <output>/agent-desktop/bin/, from packages/helper-tools/bun.lock installed
// frozen without lifecycle scripts. Nothing installs on the person's machine.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const tools = resolve("packages/helper-tools");
const desktop = {
  "darwin-arm64": ["agent-desktop-darwin-arm64", "agent-desktop-macos-helper"],
  "darwin-x64": ["agent-desktop-darwin-x64", "agent-desktop-macos-helper"],
  "linux-arm64": [
    "agent-desktop-linux-arm64",
    "agent-desktop-linux-clipboard-owner",
  ],
  "linux-x64": [
    "agent-desktop-linux-x64",
    "agent-desktop-linux-clipboard-owner",
  ],
  "win32-arm64": ["agent-desktop-win32-arm64.exe"],
  "win32-x64": ["agent-desktop-win32-x64.exe"],
};

async function sha256(file) {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

/** Copies a binary after checking it against the checksum its package ships. */
async function verifiedCopy(source, target) {
  const expected = (await readFile(`${source}.sha256`, "utf-8"))
    .trim()
    .split(/\s/)[0];
  if (!expected || (await sha256(source)) !== expected.toLowerCase()) {
    throw new Error(`checksum mismatch: ${source}`);
  }
  await copyFile(source, target);
  await chmod(target, 0o755);
}

export async function stageTools(target, output) {
  if (!Object.hasOwn(desktop, target)) {
    throw new Error(`Unsupported helper target ${target}`);
  }
  const lock = await readFile(join(tools, "bun.lock"));
  const stamp = `${createHash("sha256").update(lock).digest("hex")} ${target}\n`;
  const marker = join(output, ".staged");
  if (existsSync(marker) && (await readFile(marker, "utf-8")) === stamp) {
    return output;
  }
  const modules = join(tools, "node_modules");
  const installed = join(tools, "node_modules/.bun-lock-sha256");
  if (
    !existsSync(installed) ||
    (await readFile(installed, "utf-8")) !== stamp.split(" ")[0]
  ) {
    execFileSync(
      "bun",
      ["install", "--frozen-lockfile", "--ignore-scripts", "--no-save"],
      { cwd: tools, stdio: "inherit" }
    );
    await writeFile(installed, stamp.split(" ")[0]);
  }
  await rm(output, { recursive: true, force: true });
  await mkdir(join(output, "agent-desktop/bin"), { recursive: true });
  await cp(
    join(modules, "chrome-devtools-mcp"),
    join(output, "chrome-devtools-mcp"),
    {
      recursive: true,
      dereference: true,
    }
  );
  const [binary, companion] = desktop[target];
  const bin = join(modules, "agent-desktop/bin");
  await verifiedCopy(
    join(bin, binary),
    join(output, "agent-desktop/bin", binary)
  );
  if (companion) {
    // agent-desktop finds its companion by this fixed name beside itself.
    await verifiedCopy(
      join(bin, `${companion}-${target}`),
      join(output, "agent-desktop/bin", companion)
    );
  }
  for (const file of ["package.json", "README.md"]) {
    await copyFile(
      join(modules, "agent-desktop", file),
      join(output, "agent-desktop", file)
    );
  }
  await writeFile(marker, stamp);
  return output;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const target = process.argv[2] ?? `${process.platform}-${process.arch}`;
  console.log(await stageTools(target, resolve("dist/tools", target)));
}
