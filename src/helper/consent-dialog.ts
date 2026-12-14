import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

/**
 * Local consent dialogs: osascript on macOS, PowerShell on Windows, zenity or
 * kdialog on Linux. Variable text is always data (argv or stdin), never script
 * source or markup. A closed, failed or timed-out dialog grants nothing.
 */
const execute = promisify(execFile);
const limits = { timeout: 310_000, maxBuffer: 65_536, windowsHide: true };

/** `allow` asks Allow/No; `retry` asks Retry/Cancel. Both default to the refusal. */
export type Question = "allow" | "retry";
const labels = {
  allow: { yes: "Allow", no: "No" },
  retry: { yes: "Retry", no: "Cancel" },
} as const;

/** true or false is the person's answer; null means nobody answered. */
export type Answer = boolean | null;

export const macScript = `on run argv
  set dialogKind to item 1 of argv
  set message to item 2 of argv
  activate
  try
    if dialogKind is "notice" then
      display dialog message with title "Hither" buttons {"OK"} default button "OK" giving up after 300
      return ""
    end if
    if dialogKind is "code" then
      set answer to display dialog message with title "Hither" default answer "" buttons {"Cancel", "Continue"} default button "Continue" cancel button "Cancel" giving up after 300
      if gave up of answer then return ""
      return "code:" & text returned of answer
    end if
    set answer to display dialog message with title "Hither" buttons {item 4 of argv, item 3 of argv} default button (item 4 of argv) cancel button (item 4 of argv) giving up after 300
    if gave up of answer then return ""
    if button returned of answer is (item 3 of argv) then return "yes"
    return "no"
  on error number -128
    return "no"
  end try
end run`;

const windowsScript = `Add-Type -AssemblyName Microsoft.VisualBasic
Add-Type -AssemblyName System.Windows.Forms
$data = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($data.kind -eq 'code') {
  'code:' + [Microsoft.VisualBasic.Interaction]::InputBox($data.text, 'Hither')
} elseif ($data.kind -eq 'notice') {
  [void][System.Windows.Forms.MessageBox]::Show($data.text, 'Hither', 'OK')
} else {
  $buttons = if ($data.kind -eq 'retry') { 'RetryCancel' } else { 'YesNo' }
  $answer = [System.Windows.Forms.MessageBox]::Show($data.text, 'Hither', $buttons, 'Question', 'Button2')
  if ($answer -eq 'Yes' -or $answer -eq 'Retry') { 'yes' } else { 'no' }
}`;

type Kind = Question | "notice" | "code";

/** Ask a yes/no consent question. Only an explicit yes returns true. */
export async function ask(
  text: string,
  question: Question = "allow"
): Promise<Answer> {
  if (platform() === "linux") {
    return await linuxAsk(text, question);
  }
  const reply = await scriptDialog(question, text);
  if (reply === "yes") {
    return true;
  }
  return reply === "no" ? false : null;
}

export async function notify(text: string): Promise<void> {
  if (platform() === "linux") {
    await linuxRun(linuxArguments("notice", text));
    return;
  }
  await scriptDialog("notice", text);
}

/** Returns the entered text, or "" when the person cancels. */
export async function enterCode(text: string): Promise<string> {
  if (platform() === "linux") {
    const run = await linuxRun(linuxArguments("code", text));
    return run?.status === 0 ? run.stdout.trim() : "";
  }
  const reply = await scriptDialog("code", text);
  return reply.startsWith("code:") ? reply.slice("code:".length).trim() : "";
}

export function dialogAvailable(): boolean {
  if (platform() !== "linux") {
    return true;
  }
  return (
    Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY) &&
    linuxTool() !== undefined
  );
}

// Let the AppKit launcher report a broken setup dialog even if osascript
// itself is unavailable. A real Cancel is handled in the script above.
export class SetupDialogError extends Error {
  override name = "SetupDialogError";
}

async function scriptDialog(kind: Kind, text: string): Promise<string> {
  try {
    if (platform() === "darwin") {
      const { yes, no } = labels[kind === "retry" ? "retry" : "allow"];
      const run = await execute(
        "/usr/bin/osascript",
        ["-e", macScript, kind, text, yes, no],
        limits
      );
      return run.stdout.trim();
    }
    const child = execute(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", windowsScript],
      limits
    );
    child.child.stdin?.end(JSON.stringify({ kind, text }));
    return (await child).stdout.trim();
  } catch {
    if (platform() === "darwin" && kind === "code") {
      throw new SetupDialogError("Could not open the Hither setup dialog.");
    }
    return "";
  }
}

function linuxTool(): { tool: "zenity" | "kdialog"; path: string } | undefined {
  for (const tool of ["zenity", "kdialog"] as const) {
    for (const directory of (process.env.PATH ?? "").split(delimiter)) {
      const path = join(directory, tool);
      if (directory && existsSync(path)) {
        return { tool, path };
      }
    }
  }
  return undefined;
}

async function linuxAsk(text: string, question: Question): Promise<Answer> {
  const command = linuxArguments(question, text);
  const run = await linuxRun(command);
  if (!command || !run) {
    return null;
  }
  if (command.tool === "kdialog") {
    if (run.status === 0) {
      const selected = run.stdout.trim();
      return selected === "yes" ? true : selected === "no" ? false : null;
    }
    return run.status === 1 ? false : null;
  }
  // zenity exits 0 for yes and 1 for no; anything else is no answer.
  if (run.status === 0) {
    return true;
  }
  return run.status === 1 ? false : null;
}

interface LinuxCommand {
  tool: "zenity" | "kdialog";
  path: string;
  args: string[];
}

async function linuxRun(
  command: LinuxCommand | undefined
): Promise<{ status: number; stdout: string } | undefined> {
  if (!command) {
    return undefined;
  }
  try {
    const { stdout } = await execute(command.path, command.args, limits);
    return { status: 0, stdout };
  } catch (error) {
    const { code } = error as { code?: unknown };
    return typeof code === "number" ? { status: code, stdout: "" } : undefined;
  }
}

/** The exact Linux dialog command, or undefined without zenity or kdialog. */
function linuxArguments(kind: Kind, text: string): LinuxCommand | undefined {
  const found = linuxTool();
  if (!found) {
    return undefined;
  }
  const args =
    found.tool === "zenity"
      ? zenityArguments(kind, text)
      : kdialogArguments(kind, text);
  return { tool: found.tool, path: found.path, args };
}

function zenityArguments(kind: Kind, text: string): string[] {
  // zenity's entry dialog sets its label as plain text and rejects --no-markup.
  if (kind === "code") {
    return ["--entry", "--title=Hither", `--text=${text}`];
  }
  if (kind === "notice") {
    return ["--info", "--title=Hither", "--no-markup", `--text=${text}`];
  }
  const { yes, no } = labels[kind];
  return [
    "--question",
    "--title=Hither",
    "--no-markup",
    "--default-cancel",
    `--text=${text}`,
    `--ok-label=${yes}`,
    `--cancel-label=${no}`,
  ];
}

function kdialogArguments(kind: Kind, text: string): string[] {
  const message = plainQt(text);
  if (kind === "code") {
    return ["--title", "Hither", "--inputbox", message];
  }
  if (kind === "notice") {
    return ["--title", "Hither", "--msgbox", message];
  }
  const { yes, no } = labels[kind];
  // kdialog's yes/no boxes focus Yes; a radiolist with No preselected makes
  // Enter submit No regardless of button focus.
  return [
    "--title",
    "Hither",
    "--radiolist",
    message,
    "no",
    no,
    "on",
    "yes",
    yes,
    "off",
  ];
}

/** Qt guesses rich text from tags; explicit escaped rich text shows names literally. */
function plainQt(text: string): string {
  const escaped = text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\n", "<br>");
  return `<qt>${escaped}</qt>`;
}
