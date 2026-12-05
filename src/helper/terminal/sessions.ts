import { spawn, spawnSync } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { constants, homedir, platform } from "node:os";

import type { AccessPolicy, HelperCall } from "../../shared/protocol";
import {
  checkPolicyFresh,
  recordRevocation,
  pruneRevocations,
} from "../revocations";
import { stopHelper } from "../shutdown";
import { pathOf, stringOf } from "../state";
import { OutputBuffer } from "./output";
import { endsWithPrompt } from "./prompts";
import { describeBlocks } from "./sandbox";
import { prepareCommand } from "./shell";

const retainedMs = 5 * 60_000;
/** Finished sessions kept for a final read; each holds its output buffer. */
const retainedLimit = 32;
const perConnection = 8;
const totalLimit = 64;
/** A session runs until its shell closes. Nothing restarts an exited session. */
type SessionStatus =
  | { state: "running" }
  | {
      state: "exited";
      code: number | null;
      signal: NodeJS.Signals | null;
      endedAt: number;
    };
interface Session {
  id: string;
  command: string;
  authority: string;
  child: ChildProcessWithoutNullStreams;
  output: OutputBuffer;
  capture?: { stdout: string; stderr: string; bytes: number };
  commandId?: string;
  stopRequested?: boolean;
  changed: EventEmitter;
  status: SessionStatus;
  cursor: number;
  inputCursor: number;
  expiresAt: number | null;
}
const running = (s: Session) => s.status.state === "running";
/** Every Terminal result reports the session's state through these two. */
function sessionStatus(s: Session): "running" | "completed" | "killed" {
  if (s.status.state === "running") {
    return "running";
  }
  return s.stopRequested || s.status.signal ? "killed" : "completed";
}
function exitCode(s: Session): number | null {
  if (s.status.state === "running") {
    return null;
  }
  if (s.status.code !== null) {
    return s.status.code;
  }
  const signal = s.status.signal
    ? constants.signals[s.status.signal]
    : undefined;
  return signal === undefined ? 1 : 128 + signal;
}
const exitSignal = (s: Session) =>
  s.status.state === "exited" ? s.status.signal : null;
const sessions = new Map<string, Session>();
const sessionChanges = new EventEmitter();
export function onSessionsChanged(listener: () => void): () => void {
  sessionChanges.on("change", listener);
  return () => {
    sessionChanges.off("change", listener);
  };
}
let maintenanceTimer: ReturnType<typeof setTimeout> | undefined;
const pending = new Map<string, { authority: string; cancelled: boolean }>();

function waitingForInput(s: Session): boolean {
  if (!running(s) || s.output.cursor <= s.inputCursor) {
    return false;
  }
  return endsWithPrompt(
    s.output.read(Math.max(0, s.output.cursor - 4096), 4096).data
  );
}

export function listSessions(authority?: string) {
  maintainSessions();
  return [...sessions.values()]
    .filter((s) => authority === undefined || s.authority === authority)
    .map(summarizeSession);
}
function summarizeSession(s: Session) {
  return {
    id: s.id,
    authority: s.authority,
    running: running(s),
    waitingForInput: waitingForInput(s),
    code: exitCode(s),
  };
}
export function listLocalSessions() {
  maintainSessions();
  return [...sessions.values()].map((s) => ({
    ...summarizeSession(s),
    command: s.command,
  }));
}
export function killSession(id: string): boolean {
  const s = sessions.get(id);
  if (!s || !running(s)) {
    return false;
  }
  s.stopRequested = true;
  if (platform() === "win32") {
    killWindows(s);
  } else {
    killGroup(s);
  }
  return true;
}
/**
 * Each POSIX session leads its own process group. Killing the group also ends
 * background jobs the shell left behind. A process that calls setsid leaves the
 * group and is out of reach.
 */
function killGroup(s: Session, signal: NodeJS.Signals = "SIGKILL"): void {
  if (!s.child.pid) {
    return;
  }
  try {
    process.kill(-s.child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      throw error;
    }
  }
}
/** The sandbox creates a child process group; retain it before its parent exits. */
function sessionGroups(s: Session): number[] {
  if (!running(s) || !s.child.pid) {
    return [];
  }
  const snapshot = spawnSync("ps", ["-eo", "pid=,ppid=,pgid="], {
    encoding: "utf-8",
    timeout: 1000,
  });
  if (snapshot.error || snapshot.status !== 0) {
    throw new Error("session_process_tree_unavailable", {
      cause: snapshot.error,
    });
  }
  const rows = snapshot.stdout
    .trim()
    .split("\n")
    .flatMap((line) => {
      const [pid, parent, group] = line.trim().split(/\s+/).map(Number);
      if (pid === undefined || parent === undefined || group === undefined) {
        return [];
      }
      return [{ pid, parent, group }];
    });
  const descendants = new Set([s.child.pid]);
  let previous = 0;
  while (previous !== descendants.size) {
    previous = descendants.size;
    for (const { pid, parent } of rows) {
      if (descendants.has(parent)) {
        descendants.add(pid);
      }
    }
  }
  return [
    ...new Set(
      rows.filter(({ pid }) => descendants.has(pid)).map(({ group }) => group)
    ),
  ];
}
function signalGroups(groups: number[], signal: NodeJS.Signals): void {
  for (const group of groups) {
    if (!Number.isSafeInteger(group) || group <= 0) {
      continue;
    }
    try {
      process.kill(-group, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
        throw error;
      }
    }
  }
}
function terminateGroups(s: Session): number[] {
  const bwrap = platform() === "linux" && s.commandId !== undefined;
  // Hold bwrap's launcher group still while ps locates its namespace init.
  if (bwrap) {
    killGroup(s, "SIGSTOP");
  }
  try {
    const groups = sessionGroups(s);
    if (bwrap && groups.every((group) => group === s.child.pid)) {
      // Still setting up: namespace PID 1 ignores TERM and has not yet
      // armed --die-with-parent. Kill it before letting the launcher go.
      killGroup(s);
    } else {
      signalGroups(groups, "SIGTERM");
    }
    return groups;
  } finally {
    if (bwrap) {
      killGroup(s, "SIGCONT");
    }
  }
}
function killWindows(s: Session): void {
  if (!s.child.pid) {
    s.child.kill("SIGKILL");
    return;
  }
  const result = spawnSync(
    "taskkill",
    ["/PID", String(s.child.pid), "/T", "/F"],
    { timeout: 5000, windowsHide: true, stdio: "ignore" }
  );
  if (result.error || result.status !== 0) {
    s.child.kill("SIGKILL");
  }
}
export function revokeSessions(authority?: string, before = Date.now()): void {
  recordRevocation(authority, before);
  for (const p of pending.values()) {
    if (authority === undefined || p.authority === authority) {
      p.cancelled = true;
    }
  }
  for (const s of sessions.values()) {
    if (authority === undefined || s.authority === authority) {
      killSession(s.id);
    }
  }
}
export function reconcileSessions(
  policies: { authority: string; expiresAt: number | null }[]
): void {
  maintainSessions();
  const active = new Map(policies.map((p) => [p.authority, p]));
  for (const s of sessions.values()) {
    const policy = active.get(s.authority);
    if (policy) {
      s.expiresAt = policy.expiresAt;
    } else {
      killSession(s.id);
    }
  }
  maintainSessions();
}
export function extendSessions(authority: string): void {
  maintainSessions();
  for (const session of sessions.values()) {
    if (session.authority === authority && running(session)) {
      session.expiresAt = null;
    }
  }
  scheduleSessionMaintenance();
}
function maintainSessions(): void {
  pruneRevocations();
  const now = Date.now();
  for (const s of sessions.values()) {
    if (s.status.state === "exited") {
      if (now - s.status.endedAt >= retainedMs) {
        sessions.delete(s.id);
      }
    } else if (!s.stopRequested && s.expiresAt !== null && s.expiresAt <= now) {
      killSession(s.id);
    }
  }
  pruneFinished();
  scheduleSessionMaintenance();
}
function pruneFinished(): void {
  const finished = [...sessions.values()].flatMap((s) =>
    s.status.state === "exited" ? [{ id: s.id, endedAt: s.status.endedAt }] : []
  );
  finished.sort((a, b) => a.endedAt - b.endedAt);
  for (const s of finished.slice(0, -retainedLimit)) {
    sessions.delete(s.id);
  }
}
function scheduleSessionMaintenance(): void {
  clearTimeout(maintenanceTimer);
  let next = Infinity;
  for (const s of sessions.values()) {
    const deadline =
      s.status.state === "exited"
        ? s.status.endedAt + retainedMs
        : s.stopRequested
          ? null
          : s.expiresAt;
    next = Math.min(next, deadline ?? Infinity);
  }
  if (Number.isFinite(next)) {
    const delay = Math.min(2 ** 31 - 1, Math.max(0, next - Date.now()));
    maintenanceTimer = setTimeout(maintainSessions, delay);
    maintenanceTimer.unref();
  }
}

export function installSessionShutdown(): void {
  process.once("exit", () => {
    revokeSessions();
  });
  process.once("SIGTERM", () => {
    revokeSessions();
    stopHelper(143);
  });
  process.once("SIGINT", () => {
    revokeSessions();
    stopHelper(130);
  });
}
function checkStart(policy: AccessPolicy | undefined) {
  if (!policy) {
    throw new Error("session_policy_required");
  }
  maintainSessions();
  checkPolicyFresh(policy);
  // Finished sessions stay readable for a while but no longer use a slot.
  const active = [...sessions.values()].filter(running);
  const owned = active.filter((s) => s.authority === policy.authority);
  if (
    owned.length +
      [...pending.values()].filter((p) => p.authority === policy.authority)
        .length >=
      perConnection ||
    active.length + pending.size >= totalLimit
  ) {
    throw new Error("session_limit");
  }
  if (
    policy.expiresAt !== undefined &&
    policy.expiresAt !== null &&
    policy.expiresAt <= Date.now()
  ) {
    throw new Error("connection_expired");
  }
  return policy;
}
async function start(call: HelperCall) {
  const policy = checkStart(call.policy);
  if (sessions.has(call.id) || pending.has(call.id)) {
    throw new Error("duplicate_request_id");
  }
  const reservation = { authority: policy.authority, cancelled: false };
  pending.set(call.id, reservation);
  try {
    const command = stringOf(call.args.command, "command");
    const cwd = call.args.cwd ? pathOf(call.args.cwd) : homedir();
    const plan = await prepareCommand(command, cwd, policy);
    if (reservation.cancelled) {
      throw new Error("connection_revoked");
    }
    if (policy.expiresAt != null && policy.expiresAt <= Date.now()) {
      throw new Error("connection_expired");
    }
    const child = spawn(plan.file, plan.args, {
      cwd,
      env: plan.env,
      detached: platform() !== "win32",
      stdio: "pipe",
    });
    const session: Session = {
      // The call that starts a session names it, so its ID routes to this
      // computer and matches the call's job handle and journal entry.
      id: call.id,
      command,
      authority: policy.authority,
      child,
      output: new OutputBuffer(),
      capture:
        call.operation === "shell.exec"
          ? { stdout: "", stderr: "", bytes: 0 }
          : undefined,
      commandId: plan.commandId,
      changed: new EventEmitter(),
      status: { state: "running" },
      cursor: 0,
      inputCursor: 0,
      expiresAt: policy.expiresAt ?? null,
    };
    sessions.set(session.id, session);
    scheduleSessionMaintenance();
    watchOutput(session);
    sessionChanges.emit("change");
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    return { sessionId: session.id };
  } finally {
    pending.delete(call.id);
  }
}
/** Direct exec can yield at a prompt; queued commands wait for exit. */
export async function execSession(
  call: HelperCall,
  recordHandle: (sessionId: string) => Promise<void>
) {
  const { sessionId } = await start(call);
  const session = ownedSession({ ...call, args: { sessionId } });
  try {
    await recordHandle(sessionId);
  } catch (error) {
    try {
      killSession(sessionId);
    } catch (cleanupError) {
      console.error("session_cleanup_failed", cleanupError);
    }
    throw new Error("outcome_unknown", { cause: error });
  }
  const yieldMs =
    typeof call.args.yieldMs === "number" ? call.args.yieldMs : 5000;
  const timeout =
    typeof call.args.timeoutMs === "number"
      ? setTimeout(() => killSession(sessionId), call.args.timeoutMs)
      : undefined;
  if (timeout) {
    session.child.once("close", () => clearTimeout(timeout));
  }
  await waitForExec(session, call, yieldMs);
  const output = session.output.read(0, 524_288);
  session.cursor = session.output.cursor;
  const capture = session.capture!;
  if (call.queuedTerminal) {
    const rest = session.output.read(output.cursor, 524_288);
    capture.stdout = output.stdout + rest.stdout;
    capture.stderr = output.stderr + rest.stderr;
  }
  session.capture = undefined;
  return {
    cursor: session.output.cursor,
    bytesDropped: output.bytesDropped,
    truncated: output.bytesDropped > 0,
    signal: exitSignal(session),
    sessionId,
    status: sessionStatus(session),
    waitingForInput: waitingForInput(session),
    stdout: capture.stdout,
    stderr: capture.stderr,
    ...(session.commandId
      ? describeBlocks(session.commandId, capture.stderr, call.policy)
      : {}),
    exitCode: exitCode(session),
  };
}

async function waitForExec(
  session: Session,
  call: HelperCall,
  yieldMs: number
): Promise<void> {
  if (!call.queuedTerminal) {
    const deadline = Date.now() + yieldMs;
    while (
      running(session) &&
      !waitingForInput(session) &&
      Date.now() < deadline
    ) {
      await wait(session, deadline - Date.now());
    }
    return;
  }
  while (running(session)) {
    await waitForExit(session, 1000);
  }
}

async function waitForExit(session: Session, ms: number): Promise<void> {
  if (!running(session)) {
    return;
  }
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      session.changed.off("change", changed);
      resolve();
    };
    const changed = () => {
      if (!running(session)) {
        finish();
      }
    };
    const timer = setTimeout(finish, Math.min(20_000, Math.max(0, ms)));
    session.changed.on("change", changed);
  });
}

function captureOutput(
  s: Session,
  stream: "stdout" | "stderr",
  data: Buffer
): void {
  if (!s.capture) {
    return;
  }
  const kept = data.subarray(0, Math.max(0, 1_000_000 - s.capture.bytes));
  s.capture[stream] += kept.toString("utf-8");
  s.capture.bytes += kept.length;
}

function watchOutput(s: Session): void {
  const append = (data: Buffer, stream: "stdout" | "stderr" = "stdout") => {
    s.output.append(data, stream);
    s.changed.emit("change");
  };
  s.child.stdout.on("data", (data: Buffer) => {
    captureOutput(s, "stdout", data);
    append(data);
  });
  s.child.stderr.on("data", (data: Buffer) => {
    captureOutput(s, "stderr", data);
    append(data, "stderr");
  });
  s.child.stdin.on("error", () => {});
  s.child.once("error", (error) => {
    append(Buffer.from(error.message));
  });
  s.child.once("close", (code, signal) => {
    // A session ends with its shell: background jobs must not outlive it
    // unseen, past revocation and outside the session limits.
    if (platform() !== "win32") {
      try {
        killGroup(s);
      } catch (error) {
        console.error("session_cleanup_failed", error);
      }
    }
    s.status = { state: "exited", code, signal, endedAt: Date.now() };
    maintainSessions();
    s.changed.emit("change");
    sessionChanges.emit("change");
  });
}
function ownedSession(call: HelperCall): Session {
  maintainSessions();
  const s = sessions.get(stringOf(call.args.sessionId, "session_id"));
  if (!s || s.authority !== call.policy?.authority) {
    throw new Error("session_not_found");
  }
  return s;
}
async function stopSession(s: Session): Promise<void> {
  if (!running(s)) {
    return;
  }
  s.stopRequested = true;
  let groups: number[] = [];
  if (platform() === "win32") {
    killWindows(s);
  } else {
    groups = terminateGroups(s);
  }
  await waitForExit(s, 3000);
  if (running(s)) {
    signalGroups(groups, "SIGKILL");
    killSession(s.id);
    await waitForExit(s, 3000);
  }
  if (running(s)) {
    throw new Error("session_kill_timeout");
  }
}
export async function sessionOperation(call: HelperCall): Promise<unknown> {
  if (call.operation === "shell.start") {
    return await start(call);
  }
  // Listing does not count as use; only calls naming a session keep it alive.
  if (call.operation === "shell.list") {
    return { sessions: listSessions(call.policy?.authority) };
  }
  const s = ownedSession(call);
  if (call.operation === "shell.kill") {
    await stopSession(s);
  }
  if (call.operation === "shell.write") {
    return await writeSession(s, call);
  }
  return await readSession(s, call);
}
async function writeSession(s: Session, call: HelperCall) {
  const before = s.output.cursor;
  await writeInput(s, call.args);
  await waitForWrite(s, before, Number(call.args.yieldMs ?? 1000));
  const output = s.output.read(Number(call.args.cursor ?? s.cursor));
  s.cursor = output.cursor;
  return {
    status: sessionStatus(s),
    waitingForInput: waitingForInput(s),
    exitCode: exitCode(s),
    signal: exitSignal(s),
    stdout: output.stdout,
    stderr: output.stderr,
    sessionId: s.id,
    cursor: output.cursor,
    bytesDropped: output.bytesDropped,
  };
}
async function readSession(s: Session, call: HelperCall) {
  const maxBytes =
    typeof call.args.maxBytes === "number" ? call.args.maxBytes : 65_536;
  const cursor =
    typeof call.args.cursor === "number" ? call.args.cursor : s.cursor;
  if (
    call.operation === "shell.read" &&
    running(s) &&
    !s.output.read(cursor, maxBytes).data
  ) {
    await wait(s, typeof call.args.waitMs === "number" ? call.args.waitMs : 0);
  }
  const output = s.output.read(cursor, maxBytes);
  s.cursor = output.cursor;
  return {
    ...output,
    status: sessionStatus(s),
    waitingForInput: waitingForInput(s),
    exitCode: exitCode(s),
    signal: exitSignal(s),
  };
}
async function waitForWrite(
  s: Session,
  before: number,
  yieldMs: number
): Promise<void> {
  const deadline = Date.now() + yieldMs;
  while (running(s) && Date.now() < deadline) {
    const { cursor } = s.output;
    const hasOutput = cursor > before;
    if (hasOutput && waitingForInput(s)) {
      return;
    }
    await wait(s, Math.min(deadline - Date.now(), hasOutput ? 150 : yieldMs));
    if (hasOutput && s.output.cursor === cursor) {
      return;
    }
  }
}
async function writeInput(
  s: Session,
  args: Record<string, unknown>
): Promise<void> {
  const input = args.input === undefined ? "" : stringOf(args.input, "input");
  if (!input) {
    return;
  }
  if (!running(s)) {
    throw new Error("session_exited");
  }
  if (Buffer.byteLength(input) > 1_000_000) {
    throw new Error("input_too_large");
  }
  s.inputCursor = s.output.cursor;
  await new Promise<void>((resolve, reject) =>
    s.child.stdin.write(input, (error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    })
  );
}
async function wait(s: Session, ms: number): Promise<void> {
  return await new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      s.changed.off("change", finish);
      resolve();
    };
    const timer = setTimeout(finish, Math.min(20_000, Math.max(0, ms)));
    s.changed.once("change", finish);
  });
}
