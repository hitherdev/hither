import type { z } from "zod";

import type { operations } from "../../../src/shared/operations";
import type {
  Hither,
  OperationResult,
  ConnectionStatus,
  Operation,
  OperationArgs,
} from "../src/index";

export async function operationContracts(client: Hither) {
  const read: OperationResult<"files.read"> = await client.invoke(
    "device",
    "files.read",
    { path: "~/notes" }
  );
  if ("jobId" in read) {
    const handle: string = read.jobId;
    void handle;
  } else {
    const text: string | undefined = read.content;
    void text;
  }
  const chunk = await client.invoke("device", "files.read", {
    path: "~/notes",
    offset: 0,
  });
  if (!("jobId" in chunk)) {
    const done: boolean = chunk.status === "complete";
    void done;
  }
  // @ts-expect-error A file path is required for this operation.
  await client.invoke("device", "files.read", {});
  await client.invoke("device", "files.read", {
    path: "~/notes",
    // @ts-expect-error Write arguments do not belong to a read operation.
    content: "text",
  });
  // @ts-expect-error Operations choose their result type; callers cannot invent one.
  await client.invoke<{ anything: string }>("device", "files.read", {
    path: "~/notes",
  });
  const browser = await client.invoke("device", "browser.call", {
    name: "tools/list",
  });
  /* oxlint-disable typescript/no-unsafe-assignment -- the type error is the test */
  // @ts-expect-error Dynamic browser tool results must be narrowed by their consumer.
  const _tools = browser.tools;
  /* oxlint-enable typescript/no-unsafe-assignment */
}

export function connectionContracts(status: ConnectionStatus): string {
  // @ts-expect-error Connection states are a known union.
  status.status = "invented";
  return status.status;
}

// Public argument definitions and hosted validators must describe the same inputs.

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type SchemaMatches<O extends Operation> =
  Same<
    keyof z.input<(typeof operations)[O]["schema"]>,
    keyof OperationArgs<O>
  > extends true
    ? Same<z.input<(typeof operations)[O]["schema"]>, OperationArgs<O>>
    : false;
type Assert<T extends true> = T;
export type HostedOperationContracts = Assert<
  Same<{ [O in Operation]: SchemaMatches<O> }[Operation], true>
>;
