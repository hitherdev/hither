import { execFile } from "node:child_process";

import { z } from "zod";

import { approvePresentation } from "./approval-presentation";
import { uiExecutable } from "./release";

export interface Option {
  icon?: string;
  /** The short title the window shows; `label` stays the terminal question. */
  caption?: string;
  /** One secondary line under the caption in the window. */
  detail?: string;
  id: string;
  label: string;
  requires?: string[];
  group?: string;
}

/** What is granted regardless of the choices below, shown as one row. */
export interface Fact {
  icon: string;
  label: string;
  value: string;
}

export interface ApprovalForm {
  title: string;
  /** Artwork key for the header, such as the agent's icon. */
  icon?: string;
  subtitle: string;
  facts?: Fact[];
  /** One line beside the buttons, such as how long access lasts. */
  footnote?: string;
  options: Option[];
  submit: string;
}

/** A one-shot Rune window. Only display text and opaque option IDs cross the pipe. */
export async function reviewAccess(
  form: ApprovalForm
): Promise<Set<string> | null> {
  if (noLinuxDisplay()) {
    return null;
  }
  const executable = uiExecutable();
  if (!executable) {
    throw new Error(
      "Hither needs its window to review access. Use the helper CLI on this machine."
    );
  }
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      executable,
      ["--approve"],
      {
        timeout: 310_000,
        windowsHide: true,
        maxBuffer: 65_536,
      },
      (error, stdout) =>
        error
          ? reject(new Error(error.message, { cause: error }))
          : resolve(stdout.trim())
    );
    child.stdin?.on("error", reject);
    const options = form.options.map(({ caption, label, ...other }) => ({
      ...other,
      label: caption ?? label,
    }));
    child.stdin?.end(`${JSON.stringify({ ...form, options })}\n`);
  });
  if (!output) {
    return null;
  }
  return validateChoices(form, output);
}

function validateChoices(form: ApprovalForm, output: string) {
  const selected = new Set(z.array(z.string()).parse(JSON.parse(output)));
  const groups = new Set<string>();
  for (const id of selected) {
    const option = form.options.find((item) => item.id === id);
    if (
      !option ||
      option.requires?.some((required) => !selected.has(required)) ||
      (option.group && groups.has(option.group))
    ) {
      throw new Error("invalid_approval");
    }
    if (option.group) {
      groups.add(option.group);
    }
  }
  return selected;
}

export async function selectInTerminal(context: string, options: Option[]) {
  const selected = new Set<string>();
  for (const option of options) {
    if (option.requires?.some((required) => !selected.has(required))) {
      continue;
    }
    if (await approvePresentation(context, option.label, false)) {
      selected.add(option.id);
    }
  }
  return selected;
}

function noLinuxDisplay() {
  return (
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  );
}
