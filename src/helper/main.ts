import { delimiter } from "node:path";

import { main } from "./cli";
import { notify } from "./consent-dialog";
import { runtimeDirectory } from "./plugins/command";
import { humanError } from "./prompt";

process.title = "Hither";

// Background services must also find the installer's private Node/npm runtime.
process.env.PATH = `${runtimeDirectory()}${delimiter}${process.env.PATH ?? ""}`;
main().catch(async (error: unknown) => {
  if (
    process.platform === "darwin" &&
    !process.argv[2] &&
    process.env.HITHER_APP_VERSION
  ) {
    await notify(humanError(error));
  }
  console.error(humanError(error));
  process.exitCode = 1;
});
