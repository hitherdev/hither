import "./build-sdk.mjs";
import { mkdir, copyFile, cp } from "node:fs/promises";

await mkdir("dist/public", { recursive: true });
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
