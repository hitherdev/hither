import { execFileSync } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";

import { rolldown } from "rolldown";

await copyFile(
  "src/shared/operation-types.ts",
  "packages/sdk/src/operations.ts"
);
await mkdir("dist/sdk", { recursive: true });
{
  const bundle = await rolldown({
    input: ["packages/sdk/src/index.ts"],
    platform: "neutral",
    transform: {
      target: "es2022",
    },
  });
  try {
    await bundle.write({
      format: "es",
      file: "dist/sdk/index.js",
      codeSplitting: false,
    });
  } finally {
    await bundle.close();
  }
}
execFileSync(
  "node",
  ["node_modules/typescript/bin/tsc", "-p", "packages/sdk/tsconfig.json"],
  { stdio: "inherit" }
);
await copyFile("packages/sdk/package.json", "dist/sdk/package.json");
