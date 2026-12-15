/* oxlint-disable unicorn/text-encoding-identifier-case -- The public encoding identifier is utf8. */
export interface BulkTransfer {
  transferId: string;
  status: string;
  expiresAt: number;
  size?: number | null;
  uploadedBytes?: number;
  error?: string | null;
  /** 1-based place among this computer's queued transfers, while queued. */
  queuePosition?: number;
  waitingFor?: "computer_offline" | "transfer_slot";
  downloadUrl?: string;
  downloadExpiresAt?: number;
  partSize?: number;
  uploadUrl?: string;
  completeUrl?: string;
  instructions?: string;
}

export type BulkUpload = BulkTransfer & {
  partSize: number;
  uploadUrl: string;
  completeUrl: string;
  /** False when the computer was offline, so the destination is checked at delivery. */
  pathChecked: boolean;
};

/** A killed session was stopped or ended by a signal. */
export type TerminalStatus = "running" | "completed" | "killed";
/** A session's state and one page of its output from a byte cursor. */
export interface SessionOutput {
  sessionId: string;
  status: TerminalStatus;
  waitingForInput: boolean;
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  /** Pass to `shell.read` to continue after this page. */
  cursor: number;
  /** Output after `cursor` is already buffered. */
  more: boolean;
  /** Output between the requested cursor and this page that was discarded. */
  bytesDropped: number;
}
export interface SessionInfo {
  id: string;
  authority: string;
  running: boolean;
  waitingForInput: boolean;
  code: number | null;
}
export interface Completeness {
  status: "complete" | "partial" | "truncated" | "timed_out";
  cursor?: string;
  skipped: { path?: string; reason: string }[];
  scannedBytes: number;
}
export interface FilePage {
  cursor?: string;
  limit?: number;
}
export type FileScope = FilePage & {
  path: string;
  depth?: number;
};
export type FileTraversal = FileScope & { timeoutMs?: number };
export interface OperationInputs {
  "shell.start": { command: string; cwd?: string };
  "shell.read": {
    sessionId: string;
    cursor?: number;
    waitMs?: number;
    maxBytes?: number;
  };
  "shell.write": {
    sessionId: string;
    input: string;
    cursor?: number;
    yieldMs?: number;
  };
  "shell.status": { sessionId: string };
  "shell.kill": { sessionId: string };
  "shell.list": Record<string, never>;
  "files.read": FilePage & {
    path: string;
    offset?: number;
    tail?: boolean;
    encoding?: "base64";
    sheet?: string;
  };
  "files.list": FileTraversal & { glob?: string };
  "files.stat": { path: string };
  "files.search": FileScope & {
    query: string;
    mode?: "names" | "content";
    maxBytes?: number;
  };
  "files.write": {
    path: string;
    content: string;
    encoding?: "utf8" | "base64";
  };
  "files.edit": {
    path: string;
    edits: { oldText: string; newText: string; replaceAll?: boolean }[];
    expectedMtime?: number;
  };
  "shell.exec": {
    command: string;
    cwd?: string;
    timeoutMs?: number;
    yieldMs?: number;
  };
  "desktop.call": { name: string; arguments?: Record<string, unknown> };
  "browser.call": {
    profile?: string;
    name: string;
    arguments?: Record<string, unknown>;
  };
  "bulk.export": { path: string; destination?: string };
  "bulk.upload": { size: number; path: string };
  "bulk.status": { transferId: string };
  "bulk.cancel": { transferId: string };
  "mcp.servers": Record<string, never>;
  "mcp.tools": { server: string };
  "mcp.call": {
    server: string;
    tool: string;
    arguments?: Record<string, unknown>;
  };
}

export interface LocalMcpServer {
  id: string;
  name: string;
  sources: string[];
  transport: "stdio" | "http";
}

export interface OperationResults {
  "shell.start": { sessionId: string };
  "shell.read": SessionOutput;
  "shell.write": SessionOutput;
  "shell.status": SessionOutput;
  "shell.kill": SessionOutput;
  "shell.list": { sessions: SessionInfo[] };
  "files.read": Completeness & {
    /** Set when `path` is a folder: one page of its listing, as `files.list`. */
    entries?: { path: string; directory: boolean }[];
    content?: string;
    base64?: string;
    binary?: boolean;
    format?: "xlsx" | "docx" | "pptx";
    mimeType?: string;
    size?: number;
    next?: string;
  };
  "files.list": Completeness & {
    entries: { path: string; directory: boolean }[];
  };
  "files.stat": Completeness & {
    size: number;
    directory: boolean;
    modifiedAt: number;
  };
  "files.search": Completeness & {
    matches: { path: string; line?: number; text: string }[];
    engine: "ripgrep" | "node";
  };
  "files.write": {
    path: string;
    bytes: number;
    created: boolean;
    replaced: boolean;
  };
  "files.edit": {
    path: string;
    replacements: number[];
    size: number;
    modifiedAt: number;
    diff: string;
  };
  "shell.exec": SessionOutput & { sandbox?: unknown };
  "browser.call": unknown;
  "desktop.call": unknown;
  "bulk.export": BulkTransfer;
  "bulk.upload": BulkUpload;
  "bulk.status": BulkTransfer;
  "bulk.cancel": BulkTransfer;
  "mcp.servers": { servers: LocalMcpServer[] };
  "mcp.tools": { tools: unknown[] };
  "mcp.call": unknown;
}

export type Operation = keyof OperationInputs;
export type OperationArgs<O extends Operation> = OperationInputs[O];
export interface PendingOperation {
  status: "running" | "waiting_on_person";
  jobId: string;
  reason?: string;
  path?: string;
}
export type OperationResult<O extends Operation> =
  | OperationResults[O]
  | (O extends `shell.${string}` | `bulk.${string}` ? never : PendingOperation);
export type OperationCall = {
  [O in Operation]: { operation: O; args: OperationArgs<O> };
}[Operation];

export type Resolution =
  | {
      state: "unknown";
      reason:
        | "offline"
        | "not_found"
        | "helper_restarted"
        | "permission_removed";
      lastKnownState?: string;
    }
  | {
      state: "received" | "running" | "refused_expired" | "finished";
      reply?: { id: string; ok: boolean; result?: unknown; error?: string };
      resultTruncated?: boolean;
    };
