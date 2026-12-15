import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The compiled helper that `npm run build:helper` writes for this machine.
 * Suites run the executable people install, not a source bundle.
 */
export const helperExecutable = resolve(
  "dist/helper",
  `${process.platform}-${process.arch}`,
  process.platform === "win32" ? "hither.exe" : "hither"
);
if (!existsSync(helperExecutable)) {
  throw new Error("Run npm run build:helper before the integration suites");
}
