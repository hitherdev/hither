import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { rolldown } from "rolldown";

const [major] = process.versions.node.split(".");
if (major !== "26") {
  throw new Error(
    "Building an executable requires Node 26. End users do not need Node."
  );
}
const directory = resolve("dist/helper");
await mkdir(directory, { recursive: true });
const main = resolve(directory, "daemon.mjs");
const output = resolve(
  directory,
  process.platform === "win32" ? "hither.exe" : "hither"
);
{
  const bundle = await rolldown({
    input: ["src/helper/main.ts"],
    platform: "node",
    transform: {
      target: "node26",
    },
  });
  try {
    await bundle.write({
      format: "es",
      file: main,
      banner:
        "import { createRequire as createBundleRequire } from 'node:module'; const require = createBundleRequire(import.meta.url);",
      codeSplitting: false,
    });
  } finally {
    await bundle.close();
  }
}
const config = resolve(directory, "sea.json");
await writeFile(
  config,
  JSON.stringify({
    main,
    mainFormat: "module",
    output,
    disableExperimentalSEAWarning: true,
    execArgvExtension: "none",
  })
);
execFileSync(process.execPath, ["--build-sea", config], { stdio: "inherit" });
if (process.platform === "darwin") {
  execFileSync(output, ["service", "prepare"], { stdio: "inherit" });
}
console.log(
  `Built ${output} for ${process.platform}/${process.arch}. Sign before distribution. Browser tooling still requires npm/npx.`
);
