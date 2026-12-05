import { openSync, createWriteStream } from "node:fs";
import { platform } from "node:os";
import { createInterface } from "node:readline";
import { ReadStream } from "node:tty";

import { confirmationPrompt } from "./prompt";

export async function confirm(prompt: string): Promise<boolean> {
  if (platform() === "win32") {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const answer = await new Promise<string>((done) => {
      rl.question(confirmationPrompt(prompt), done);
    });
    rl.close();
    return /^y(es)?$/i.test(answer.trim());
  }
  // A filesystem stream leaves a blocking thread-pool read pending after
  // readline closes. A TTY stream cancels its read when destroyed.
  const input = new ReadStream(openSync("/dev/tty", "r"));
  const output = createWriteStream("/dev/tty");
  const rl = createInterface({ input, output });
  const answer = await new Promise<string>((done) => {
    rl.question(confirmationPrompt(prompt), done);
  });
  rl.close();
  input.destroy();
  output.end();
  return /^y(es)?$/i.test(answer.trim());
}
