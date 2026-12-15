import { main } from "./cli";
import { notify, SetupDialogError } from "./consent-dialog";
import { humanError } from "./prompt";
import { macBundleRoot } from "./release";

process.title = "Hither";

main().catch(async (error: unknown) => {
  if (error instanceof SetupDialogError) {
    // HitherLauncher shows the error independently of the failed dialog.
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  // An icon or a setup link has no terminal to print to.
  const opened =
    process.argv[2] === "open" ||
    (!process.argv[2] && macBundleRoot() !== null);
  if (opened && !process.stderr.isTTY && !process.env.HITHER_NO_TRAY) {
    await notify(humanError(error));
  }
  console.error(humanError(error));
  process.exitCode = 1;
});
