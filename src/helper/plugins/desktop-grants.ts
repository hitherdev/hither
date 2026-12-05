import { z } from "zod";

const grants = z.object({
  accessibility: z.object({ state: z.string() }),
  screen_recording: z.object({ state: z.string() }),
});

export class DesktopGrants {
  private accessibility = false;
  private screenRecording = false;
  private checking: Promise<void> | undefined;
  private readonly read: () => Promise<unknown>;
  private readonly binaryPath?: () => string | undefined;

  constructor(
    read: () => Promise<unknown>,
    binaryPath?: () => string | undefined
  ) {
    this.read = read;
    this.binaryPath = binaryPath;
  }

  private guideHint(): string {
    const binary = this.binaryPath?.();
    return binary
      ? ` Run "${binary}" permissions --guide locally to identify the app.`
      : "";
  }

  async check(name: string): Promise<void> {
    if (
      !this.accessibility ||
      (name === "desktop_screenshot" && !this.screenRecording)
    ) {
      this.checking ??= this.refresh().finally(() => {
        this.checking = undefined;
      });
      await this.checking;
    }
    if (!this.accessibility) {
      throw new Error(
        `desktop_accessibility_required: Open System Settings > Privacy & Security > Accessibility and approve the launching app, then retry.${this.guideHint()}`
      );
    }
    if (name === "desktop_screenshot" && !this.screenRecording) {
      throw new Error(
        `desktop_screen_recording_required: Open System Settings > Privacy & Security > Screen Recording and approve the launching app, then retry.${this.guideHint()}`
      );
    }
  }

  private async refresh(): Promise<void> {
    const status = grants.parse(await this.read());
    this.accessibility = status.accessibility.state === "granted";
    this.screenRecording = status.screen_recording.state === "granted";
  }

  invalidateFor(value: unknown): void {
    const failed = z
      .object({ isError: z.literal(true) })
      .loose()
      .safeParse(value);
    if (!(value instanceof Error) && !failed.success) {
      return;
    }
    const message =
      value instanceof Error ? value.message : JSON.stringify(value);
    if (
      /accessibility|screen[_ ]recording|permission[_ ](?:denied|required|not[_ ]granted)|grant[_ ]required|not[_ ]authorized/i.test(
        message
      )
    ) {
      this.accessibility = false;
      this.screenRecording = false;
    }
  }
}
