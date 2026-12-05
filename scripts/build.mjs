import "./build-sdk.mjs";
import { createHash } from "node:crypto";
import { mkdir, copyFile, cp, writeFile, readFile } from "node:fs/promises";

import { rolldown } from "rolldown";

import { fetchTray } from "./fetch-tray.mjs";

await mkdir("dist/public", { recursive: true });
{
  const bundle = await rolldown({
    input: ["src/helper/main.ts"],
    platform: "node",
    transform: {
      target: "node22",
    },
  });
  try {
    await bundle.write({
      format: "es",
      file: "dist/public/hither-daemon.mjs",
      banner:
        "import { createRequire as createBundleRequire } from 'node:module'; const require = createBundleRequire(import.meta.url);",
      codeSplitting: false,
    });
  } finally {
    await bundle.close();
  }
}
await copyFile("public/_redirects", "dist/public/_redirects");
await copyFile("public/install.sh", "dist/public/install.sh");
await copyFile("public/install.ps1", "dist/public/install.ps1");
// Dithered art masks and brand artwork.
await cp("public/art", "dist/public/art", { recursive: true });
await cp("public/brand", "dist/public/brand", { recursive: true });
await mkdir("dist/public/skills/hither", { recursive: true });
await copyFile("skills/hither/SKILL.md", "dist/public/skills/hither/SKILL.md");
await cp("skills/hither/references", "dist/public/skills/hither/references", {
  recursive: true,
});
const daemon = await readFile("dist/public/hither-daemon.mjs");
const traySha256 = await fetchTray();
const appIcon = await readFile("public/brand/AppIcon.icns");
await writeFile(
  "dist/public/checksums.json",
  JSON.stringify({
    daemonSize: daemon.length,
    daemonSha256: createHash("sha256").update(daemon).digest("hex"),
    traySha256,
    appIconSha256: createHash("sha256").update(appIcon).digest("hex"),
  })
);
