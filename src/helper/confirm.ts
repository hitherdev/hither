import { open } from "node:fs/promises";
import { platform } from "node:os";
import { createInterface } from "node:readline";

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
  // Read the answer one byte at a time up to the newline, so no read stays
  // pending to swallow the next prompt's answer once this one returns.
  const tty = await open("/dev/tty", "r+");
  try {
    await tty.write(confirmationPrompt(prompt));
    const bytes: number[] = [];
    const byte = Buffer.alloc(1);
    for (;;) {
      const { bytesRead } = await tty.read(byte, 0, 1, null);
      if (bytesRead === 0 || byte[0] === 0x0a) {
        break;
      }
      bytes.push(byte[0]!);
    }
    return /^y(es)?$/i.test(Buffer.from(bytes).toString("utf-8").trim());
  } finally {
    await tty.close();
  }
}
