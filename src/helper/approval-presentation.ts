import { hostname } from "node:os";

import { z } from "zod";

import { consentLabel } from "../shared/consent-label";
import { confirm } from "./confirm";
import { ask } from "./consent-dialog";
import { connectionPrompt } from "./prompt";

const access = z.string().min(1).max(16_384);
const enrollment = z.object({
  accountEmail: z.string().max(1000),
  requestedAccess: access,
});

export function enrollmentRequest(value: unknown): string {
  return enrollment.parse(value).requestedAccess;
}

export function pairingPresentation(
  value: unknown,
  computer = hostname()
): string {
  const pending = z.object({ agentName: z.string() }).loose().parse(value);
  return connectionPrompt(
    {
      ...pending,
      agentName: consentLabel(pending.agentName),
    },
    consentLabel(computer)
  );
}
export function enrollmentPresentation(
  value: unknown,
  computer = hostname()
): string {
  const pending = enrollment.parse(value);
  return [
    `Account: ${consentLabel(pending.accountEmail)}`,
    `Machine: ${consentLabel(computer)}`,
    pending.requestedAccess,
    "• Account management lasts until you revoke it.",
    "• Existing AI apps keep their current access and expiry.",
    "• This account can reduce access from its dashboard; raising access always requires approval here.",
  ].join("\n");
}
export async function approvePresentation(
  text: string,
  question: string,
  gui: boolean
): Promise<boolean> {
  const message = `${text}\n\n${question}`;
  if (gui) {
    return (await ask(message)) === true;
  }
  console.log(text);
  return await confirm(question);
}
