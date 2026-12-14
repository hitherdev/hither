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
  // Opening the Mac app has no terminal to print to.
  if (process.platform === "darwin" && !process.argv[2] && macBundleRoot()) {
    await notify(humanError(error));
  }
  console.error(humanError(error));
  process.exitCode = 1;
});
