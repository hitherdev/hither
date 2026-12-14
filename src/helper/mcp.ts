import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  access,
  constants,
  mkdir,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir, platform } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

import {
  Client,
  ProtocolError,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/client/stdio";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";

import { consentLabel } from "../shared/consent-label";
import type { AccessPolicy } from "../shared/protocol";
import { StderrRing } from "./plugins/bundled-mcp";
import { checkPolicyFresh } from "./revocations";
import { maxContent, stateDir } from "./state";

/**
 * Forwards calls to MCP servers the person already configured for their own
 * apps. The helper reads those configurations and never changes them. Its own
 * choices (an off switch, a selected company endpoint) live in its state.
 */
const stringMap = z.record(z.string(), z.string());
const serverConfigSchema = z.object({
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: stringMap.optional(),
  cwd: z.string().optional(),
  url: z.string().optional(),
  headers: stringMap.optional(),
  http_headers: stringMap.optional(),
  bearer_token_env_var: z.string().optional(),
  /** Claude, Cursor and Windsurf name the transport; `sse` is unsupported. */
  type: z.string().optional(),
  /** Claude Desktop, Cursor and Windsurf switch a server off with this. */
  disabled: z.boolean().optional(),
  /** Codex switches a server off with `enabled = false`. */
  enabled: z.boolean().optional(),
});
type ServerConfig = z.infer<typeof serverConfigSchema>;

/** Why a server is or is not available to agents. */
export type ServerState =
  | "ready"
  | "off"
  | "disabled_in_source"
  | "needs_selection"
  | "reconfirm"
  | "missing_command"
  | "unsupported"
  | "malformed"
  | "project_scoped";

interface Server {
  /** Public and stable: never derived from credentials or readable values. */
  id: string;
  /** The smallest of `keys`, so source order never moves it; sorts rows. */
  key: string;
  /**
   * One per definition this row merges (its app, entry name and target), so a
   * choice made for one entry never passes to another entry or account.
   */
  keys: string[];
  name: string;
  sources: string[];
  disabledIn: string[];
  scope: "user" | "project";
  transport: "stdio" | "http" | null;
  state: ServerState;
  /** A company endpoint's host: outside loopback, selected only at the machine. */
  endpoint?: string;
  config?: ServerConfig;
  /** Changes with any part of the definition, credentials included; never leaves memory. */
  revision: string;
  /** What a company endpoint selection binds to: its full URL and credential names. */
  binding: string;
  /**
   * A keyed digest of the whole definition, credentials and URL query
   * included. Sharing with an account binds to it, so a server that now
   * signs in as someone else needs sharing again at the machine.
   */
  fingerprint: string;
}

interface Parsed {
  user: Record<string, unknown>;
  projects: Record<string, Record<string, unknown>>;
}
interface Source {
  label: string;
  path: string;
  read: (text: string) => Parsed;
}

const callTimeout = 50_000;

function appData() {
  const home = homedir();
  if (platform() === "darwin") {
    return join(home, "Library/Application Support");
  }
  if (platform() === "win32") {
    return process.env.APPDATA ?? join(home, "AppData/Roaming");
  }
  return process.env.XDG_CONFIG_HOME ?? join(home, ".config");
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Keeps each well-formed server entry; one malformed entry never hides the rest. */
function validServers(entries: unknown): Record<string, ServerConfig> {
  const valid: Record<string, ServerConfig> = {};
  for (const [name, entry] of Object.entries(record(entries))) {
    const parsed = serverConfigSchema.safeParse(entry);
    if (parsed.success) {
      valid[name] = parsed.data;
    }
  }
  return valid;
}

const json = (text: string): Parsed => {
  const parsed = record(JSON.parse(text));
  const projects: Parsed["projects"] = {};
  for (const [path, project] of Object.entries(record(parsed.projects))) {
    const entries = record(record(project).mcpServers);
    if (Object.keys(entries).length > 0) {
      projects[path] = entries;
    }
  }
  return { user: record(parsed.mcpServers), projects };
};

export function configSources(): Source[] {
  const home = homedir();
  return [
    { label: "Claude Code", path: join(home, ".claude.json"), read: json },
    {
      label: "Claude",
      path: join(appData(), "Claude/claude_desktop_config.json"),
      read: json,
    },
    { label: "Cursor", path: join(home, ".cursor/mcp.json"), read: json },
    {
      label: "Windsurf",
      path: join(home, ".codeium/windsurf/mcp_config.json"),
      read: json,
    },
    {
      label: "Codex",
      path: join(process.env.CODEX_HOME ?? join(home, ".codex"), "config.toml"),
      read: (text) => ({
        user: record(parseToml(text).mcp_servers),
        projects: {},
      }),
    },
  ];
}

/** Reads the `mcp_servers` table from Codex's TOML configuration. */
export function codexServers(text: string): Record<string, ServerConfig> {
  return validServers(parseToml(text).mcp_servers);
}

// Local choices: which servers are off, and which company endpoints the person selected.
interface Settings {
  /** Keys the IDs; random per machine, so IDs reveal nothing about a definition. */
  secret: string;
  off: string[];
  /** Selected company endpoints, each with the credential source it was selected with. */
  endpoints: Map<string, string>;
}
const settingsSchema = z.object({
  secret: z.string().min(32),
  off: z.array(z.string()),
  endpoints: z.record(z.string(), z.string()),
});
const settingsPath = () => join(stateDir, "mcp.json");
let settings: Settings | undefined;
let settingsLoad: Promise<Settings> | undefined;
let settingsVersion = 0;

async function currentSettings(): Promise<Settings> {
  if (settings) {
    return settings;
  }
  settingsLoad ??= loadSettings().finally(() => {
    settingsLoad = undefined;
  });
  return await settingsLoad;
}

async function loadSettings(): Promise<Settings> {
  try {
    const saved = settingsSchema.parse(
      JSON.parse(await readFile(settingsPath(), "utf-8"))
    );
    settings = {
      ...saved,
      endpoints: new Map(Object.entries(saved.endpoints)),
    };
    return settings;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  const created: Settings = {
    secret: randomBytes(32).toString("hex"),
    off: [],
    endpoints: new Map(),
  };
  await saveSettings(created);
  return created;
}

async function saveSettings(next: Settings): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const temporary = `${settingsPath()}.${process.pid}.tmp`;
  await writeFile(
    temporary,
    JSON.stringify({ ...next, endpoints: Object.fromEntries(next.endpoints) }),
    { mode: 0o600 }
  );
  await rename(temporary, settingsPath());
  settings = next;
  settingsVersion++;
}

// Changes apply one at a time, each to the result of the last.
let settingsWrite: Promise<void> = Promise.resolve();
async function updateSettings(change: (next: Settings) => void) {
  const apply = async () => {
    const current = await currentSettings();
    const next = {
      ...current,
      off: [...current.off],
      endpoints: new Map(current.endpoints),
    };
    change(next);
    await saveSettings(next);
  };
  const run = settingsWrite.catch(() => null).then(apply);
  settingsWrite = run;
  await run;
}

// Discovery: stat every source each time, read only the ones that changed.
let reads = 0;
/** How many configuration files discovery has read, for redundant-work tests. */
export function sourceReads(): number {
  return reads;
}
const parsedSources = new Map<
  string,
  { signature: string; parsed: Parsed | null }
>();
let snapshot: { signature: string; found: Server[] } | undefined;
const scans = new Map<string, Promise<Server[]>>();

async function signatureOf(source: Source): Promise<string> {
  try {
    const info = await stat(source.path);
    return `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? "unreadable";
  }
}

async function servers(): Promise<Server[]> {
  const sources = configSources();
  const signatures = await Promise.all(sources.map(signatureOf));
  const local = await currentSettings();
  const version = settingsVersion;
  const signature = JSON.stringify([
    sources.map((source) => source.path),
    signatures,
    version,
  ]);
  if (snapshot?.signature === signature) {
    return snapshot.found;
  }
  let scan = scans.get(signature);
  if (!scan) {
    scan = scanSources(sources, signatures, local)
      .then((found) => {
        if (settingsVersion === version) {
          snapshot = { signature, found };
        }
        return found;
      })
      .finally(() => scans.delete(signature));
    scans.set(signature, scan);
  }
  return await scan;
}

async function scanSources(
  sources: Source[],
  signatures: string[],
  local: Settings
): Promise<Server[]> {
  const parsed = await Promise.all(
    sources.map(
      async (source, index) =>
        [source, await parseSource(source, signatures[index]!)] as const
    )
  );
  return build(parsed, local);
}

/** A source's servers, `null` when its file is malformed, or empty when absent. */
async function parseSource(
  source: Source,
  signature: string
): Promise<Parsed | null> {
  const cached = parsedSources.get(source.path);
  if (cached?.signature === signature) {
    return cached.parsed;
  }
  let parsed: Parsed | null;
  if (signature.includes(":")) {
    reads++;
    try {
      parsed = source.read(await readFile(source.path, "utf-8"));
    } catch {
      parsed = null;
    }
  } else {
    parsed = { user: {}, projects: {} };
  }
  parsedSources.set(source.path, { signature, parsed });
  return parsed;
}

interface Definition {
  name: string;
  source: string;
  scope: "user" | "project";
  project?: string;
  config?: ServerConfig;
}

function isLoopback(url: URL): boolean {
  const host = url.hostname.replaceAll(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || host.startsWith("127.");
}

function transportOf(config: ServerConfig): "stdio" | "http" | null {
  const type = config.type?.toLowerCase().replaceAll(/[^a-z]/g, "");
  if (type && !["stdio", "http", "streamablehttp"].includes(type)) {
    return null;
  }
  if (config.url) {
    try {
      const url = new URL(config.url);
      return url.protocol === "https:" || url.protocol === "http:"
        ? "http"
        : null;
    } catch {
      return null;
    }
  }
  return config.command ? "stdio" : null;
}

/** What identifies a definition, without secrets: no env values, headers or URL query. */
function identity(definition: Definition): unknown[] {
  const { config } = definition;
  if (!config || !transportOf(config)) {
    return ["entry", definition.source, definition.name, definition.project];
  }
  if (definition.scope === "project") {
    return ["project", definition.project, definition.name, config.command];
  }
  if (config.url) {
    const url = new URL(config.url);
    return ["http", `${url.protocol}//${url.host}${url.pathname}`];
  }
  return ["stdio", config.command, config.args ?? [], config.cwd ?? null];
}

/** Names of the credentials a definition uses; selecting an endpoint binds to them. */
function credentialSource(config?: ServerConfig): string {
  return JSON.stringify([
    Object.keys({ ...config?.headers, ...config?.http_headers }).toSorted(),
    config?.bearer_token_env_var ?? null,
    Object.keys(config?.env ?? {}).toSorted(),
  ]);
}

type Mac = (value: unknown) => string;

function slugOf(name: string): string {
  return name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-") || "server";
}

function rowFor(
  definition: Definition,
  key: string,
  state: ServerState,
  extra: Partial<Server> = {}
): Server {
  return {
    id: `${slugOf(definition.name)}-${key}`,
    key,
    keys: [key],
    name: definition.name,
    sources: [definition.source],
    disabledIn: [],
    scope: definition.scope,
    transport: definition.config ? transportOf(definition.config) : null,
    state,
    config: definition.config,
    revision: createHash("sha256")
      .update(JSON.stringify(definition.config ?? null))
      .digest("hex"),
    binding: "",
    fingerprint: "",
    ...extra,
  };
}

function definitionsIn(source: Source, parsed: Parsed): Definition[] {
  const found: Definition[] = [];
  const add = (
    entries: Record<string, unknown>,
    scope: Definition["scope"],
    project?: string
  ) => {
    for (const [name, entry] of Object.entries(entries)) {
      const config = serverConfigSchema.safeParse(entry);
      found.push({
        name,
        source: source.label,
        scope,
        project,
        config: config.success ? config.data : undefined,
      });
    }
  };
  add(parsed.user, "user");
  for (const [path, entries] of Object.entries(parsed.projects)) {
    add(entries, "project", path);
  }
  return found;
}

/** A row for a definition Hither cannot run, or null when it is a runnable user server. */
function unrunnable(definition: Definition, key: string): Server | null {
  if (!definition.config) {
    return rowFor(definition, key, "malformed");
  }
  if (!transportOf(definition.config)) {
    return rowFor(definition, key, "unsupported");
  }
  if (definition.scope === "project") {
    return rowFor(definition, key, "project_scoped");
  }
  return null;
}

const enabledIn = (definition: Definition) =>
  definition.config?.disabled !== true && definition.config?.enabled !== false;

/**
 * Identical definitions in several apps are one server, its ID from target and
 * name only, so removing one copy keeps grants to the survivor. The same entry
 * with different credentials in different apps gets IDs naming its apps, so
 * no grant passes between accounts. A source that switches it off adds nothing.
 */
function mergeGroup(group: Definition[], mac: Mac): Server[] {
  const keyOf = (definition: Definition) =>
    mac([...identity(definition), definition.source, definition.name]);
  const shared = (definition: Definition) =>
    mac(["shared", ...identity(definition), slugOf(definition.name)]);
  const enabled = group.filter(enabledIn);
  const disabledIn = [
    ...new Set(group.filter((d) => !enabledIn(d)).map((d) => d.source)),
  ];
  const merged = (
    members: Definition[],
    state: ServerState,
    conflicted: Set<string>
  ) => {
    const keys = [...new Set(members.map(keyOf))].toSorted();
    const ids = [...new Set(members.map(shared))].toSorted();
    const id = ids.some((value) => conflicted.has(value)) ? keys[0]! : ids[0]!;
    // The ID follows its definitions; the label follows source order.
    const owner =
      members.find((d) => shared(d) === id || keyOf(d) === id) ?? members[0]!;
    const [first] = members;
    return rowFor(first!, keys[0]!, state, {
      id: `${slugOf(owner.name)}-${id}`,
      keys,
      sources: [...new Set(members.map((d) => d.source))],
      binding: mac([owner.config?.url ?? null, credentialSource(owner.config)]),
    });
  };
  if (enabled.length === 0) {
    return [{ ...merged(group, "disabled_in_source", new Set()), disabledIn }];
  }
  const revisions = new Map<string, Definition[]>();
  for (const definition of enabled) {
    const { revision } = rowFor(definition, "", "ready");
    revisions.set(revision, [...(revisions.get(revision) ?? []), definition]);
  }
  // A shared ID claimed by more than one credential set belongs to none.
  const claims = new Map<string, number>();
  for (const members of revisions.values()) {
    for (const value of new Set(members.map(shared))) {
      claims.set(value, (claims.get(value) ?? 0) + 1);
    }
  }
  const conflicted = new Set(
    [...claims].filter(([, count]) => count > 1).map(([value]) => value)
  );
  return [...revisions.values()]
    .map((members) => ({
      ...merged(members, "ready", conflicted),
      disabledIn,
    }))
    .toSorted((a, b) => a.key.localeCompare(b.key));
}

/** Applies the person's off switch and company endpoint selections. */
function applyLocalChoices(server: Server, local: Settings): void {
  if (server.state !== "ready") {
    return;
  }
  if (server.keys.some((key) => local.off.includes(key))) {
    server.state = "off";
  }
  const url = server.config?.url ? new URL(server.config.url) : undefined;
  if (!url || isLoopback(url)) {
    return;
  }
  server.endpoint = url.host;
  if (server.state !== "ready") {
    return;
  }
  // A query, path or credential change is a new destination to confirm.
  const selected = server.keys.flatMap((key) => {
    const binding = local.endpoints.get(key);
    return binding === undefined ? [] : [binding];
  });
  if (selected.length === 0) {
    server.state = "needs_selection";
  } else if (!selected.includes(server.binding)) {
    server.state = "reconfirm";
  }
}

function build(
  sources: (readonly [Source, Parsed | null])[],
  local: Settings
): Server[] {
  const mac: Mac = (value) =>
    createHmac("sha256", local.secret)
      .update(JSON.stringify(value))
      .digest("hex")
      .slice(0, 12);
  const rows: Server[] = [];
  const groups = new Map<string, Definition[]>();
  for (const [source, parsed] of sources) {
    if (parsed === null) {
      const definition: Definition = {
        name: `${source.label} configuration`,
        source: source.label,
        scope: "user",
      };
      rows.push(rowFor(definition, mac(identity(definition)), "malformed"));
      continue;
    }
    for (const definition of definitionsIn(source, parsed)) {
      const key = mac(identity(definition));
      const row = unrunnable(definition, key);
      if (row) {
        rows.push(row);
      } else {
        groups.set(key, [...(groups.get(key) ?? []), definition]);
      }
    }
  }
  for (const group of groups.values()) {
    rows.push(...mergeGroup(group, mac));
  }
  for (const server of rows) {
    server.fingerprint = mac(["fingerprint", server.config ?? null]);
    applyLocalChoices(server, local);
  }
  return rows;
}

/** Where a command could be: itself when it names a path, else each PATH entry. */
function commandCandidates(config: ServerConfig): string[] {
  const command = config.command!;
  if (isAbsolute(command)) {
    return [command];
  }
  if (/[\\/]/.test(command)) {
    return [join(config.cwd ?? homedir(), command)];
  }
  const extensions =
    platform() === "win32"
      ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")]
      : [""];
  const path =
    config.env?.PATH ?? getDefaultEnvironment().PATH ?? process.env.PATH ?? "";
  return path
    .split(delimiter)
    .filter(Boolean)
    .flatMap((directory) =>
      extensions.map((extension) => join(directory, command + extension))
    );
}

/** Whether a stdio server's command resolves, as its child would see PATH. */
async function commandAvailable(config: ServerConfig): Promise<boolean> {
  const mode = platform() === "win32" ? constants.F_OK : constants.X_OK;
  for (const candidate of commandCandidates(config)) {
    try {
      await access(candidate, mode);
      return true;
    } catch {
      // Try the next directory.
    }
  }
  return false;
}

function publicServer(server: Server) {
  return {
    id: server.id,
    name: server.name,
    sources: server.sources,
    transport: server.transport,
  };
}

/** Whether a connection's grant reaches this server; a list names each one. */
function reaches(policy: AccessPolicy | undefined, id: string): boolean {
  return !policy?.mcpServers || policy.mcpServers.includes(id);
}

/**
 * The definition's fingerprint with the credential it resolves to now. A
 * token read from the environment is part of who the server signs in as, so
 * a new value changes it; an unset one is part of it too. Keyed with the
 * local secret, the value never leaves this process.
 */
function liveFingerprint(server: Server, secret: string): string {
  const variable = server.config?.bearer_token_env_var;
  if (!variable) {
    return server.fingerprint;
  }
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "credential",
        server.fingerprint,
        process.env[variable] ?? null,
      ])
    )
    .digest("hex")
    .slice(0, 12);
}

/**
 * Which servers a call may use now, reading the shared record once. Remote
 * grants also need the server unchanged since it was shared here: it might
 * now sign in as someone else, so it fails closed until shared again.
 */
async function usableFor(
  policy: AccessPolicy | undefined
): Promise<(server: Server) => boolean> {
  if (!policy?.trust) {
    return (server) => reaches(policy, server.id);
  }
  // Loaded here: approvals reach file policy, whose default blocks list these sources.
  const { approvals } = await import("./approvals");
  const shared = (await approvals()).sharedFingerprints ?? {};
  const { secret } = await currentSettings();
  return (server) =>
    reaches(policy, server.id) &&
    shared[server.id] === liveFingerprint(server, secret);
}

/** The current fingerprint of each ready server, for recording a share. */
export async function serverFingerprints(): Promise<Record<string, string>> {
  const { secret } = await currentSettings();
  return Object.fromEntries(
    (await servers())
      .filter((server) => server.state === "ready")
      .map((server) => [server.id, liveFingerprint(server, secret)])
  );
}

/** The servers an agent can use now, without starting or contacting any. */
export async function listServers(policy?: AccessPolicy) {
  const ready = (await servers()).filter((server) => server.state === "ready");
  const usable = await usableFor(policy);
  return { servers: ready.filter(usable).map(publicServer) };
}

/** Every server Hither found, with why it is or is not available; for the person only. */
export async function inventory() {
  return await Promise.all(
    (await servers()).map(async (server) => ({
      ...publicServer(server),
      disabledIn: server.disabledIn,
      scope: server.scope,
      state:
        server.state === "ready" &&
        server.transport === "stdio" &&
        !(await commandAvailable(server.config!))
          ? ("missing_command" as const)
          : server.state,
      ...(server.endpoint ? { endpoint: server.endpoint } : {}),
    }))
  );
}

/**
 * The person's switch: off stops the server's clients now and keeps it off
 * across rescans and credential rotation. On selects a company endpoint with
 * its current credential source. Source apps are never edited.
 */
export async function setServerEnabled(
  id: string,
  enabled: boolean
): Promise<void> {
  const server = (await servers()).find((s) => s.id === id);
  if (!server) {
    throw new Error("mcp_server_not_found");
  }
  await updateSettings((next) => {
    next.off = next.off.filter((key) => !server.keys.includes(key));
    for (const key of server.keys) {
      if (!enabled) {
        next.off.push(key);
      } else if (server.endpoint) {
        next.endpoints.set(key, server.binding);
      }
    }
  });
  if (!enabled) {
    await closeServer(server.id);
  }
}

/** Clears Hither's own choices for a server; its source apps are untouched. */
export async function forgetServer(id: string): Promise<void> {
  const server = (await servers()).find((s) => s.id === id);
  if (!server) {
    throw new Error("mcp_server_not_found");
  }
  await updateSettings((next) => {
    next.off = next.off.filter((key) => !server.keys.includes(key));
    for (const key of server.keys) {
      next.endpoints.delete(key);
    }
  });
  await closeServer(server.id);
}

/** What a person agrees to when agents may use a company MCP endpoint. */
export function companyEndpointText(row: {
  name: string;
  endpoint?: string;
}): string {
  return `Let agents with MCP access use ${consentLabel(row.name)} at ${consentLabel(row.endpoint ?? "")}? Hither calls it from this machine with the sign-in your app configured. Tool arguments and results, which may include company data, pass through Hither to the agent.`;
}

const unavailable: Record<Exclude<ServerState, "ready">, string> = {
  off: "mcp_server_off",
  disabled_in_source: "mcp_server_disabled_in_source",
  needs_selection: "mcp_server_needs_local_selection",
  reconfirm: "mcp_server_needs_local_selection",
  missing_command: "mcp_server_command_missing",
  unsupported: "mcp_server_unsupported",
  malformed: "mcp_server_malformed",
  project_scoped: "mcp_server_project_scoped",
};

async function serverFor(id: string): Promise<Server> {
  const server = (await servers()).find((s) => s.id === id);
  if (!server) {
    throw new Error("mcp_server_not_found");
  }
  if (server.state !== "ready") {
    throw new Error(unavailable[server.state]);
  }
  return server;
}

const clients = new Map<string, WarmClient>();
// Only use inline artwork from a server already started for a real call.
// No remote icon requests, tokens, filesystem paths or SVG in the native UI.
export function serverArtwork(id: string) {
  for (const client of clients.values()) {
    if (client.id === id && client.artwork) {
      return client.artwork;
    }
  }
}

function inlineIcon(src?: string) {
  const prefix = "data:image/png;base64,";
  if (!src?.startsWith(prefix) || src.length > 16_384) {
    return;
  }
  const png = Buffer.from(src.slice(prefix.length), "base64");
  if (
    png.length < 33 ||
    png.readUInt32BE(16) > 256 ||
    png.readUInt32BE(20) > 256 ||
    png.subarray(0, 16).toString("hex") !== "89504e470d0a1a0a0000000d49484452"
  ) {
    return;
  }
  return [...png];
}
const closing = new Set<Promise<void>>();
let generation = 0;
let stopped = false;

export function mcpUsers(): string[] {
  return [
    ...new Set(
      [...clients.values()]
        .map((entry) => entry.authority)
        .filter((authority): authority is string => authority !== undefined)
    ),
  ];
}

export async function reconcileMcp(allowed: readonly string[]): Promise<void> {
  const keep = new Set(allowed);
  for (const entry of clients.values()) {
    if (entry.authority && !keep.has(entry.authority)) {
      entry.close();
    }
  }
  await Promise.all(closing);
}

export async function stopMcpClients(): Promise<void> {
  stopped = true;
  await closeMcpClients();
}

async function closeServer(id: string): Promise<void> {
  for (const entry of clients.values()) {
    if (entry.id === id) {
      entry.close();
    }
  }
  await Promise.all(closing);
}

export async function closeMcpClients(authority?: string): Promise<void> {
  if (!authority) {
    generation++;
  }
  for (const entry of clients.values()) {
    if (!authority || entry.authority === authority) {
      entry.close();
    }
  }
  await Promise.all(closing);
}

function transportFor(server: Server) {
  const transport =
    server.transport === "http"
      ? new StreamableHTTPClientTransport(new URL(server.config!.url!), {
          // Credentials never follow a redirect to another destination.
          requestInit: {
            headers: serverHeaders(server.config!),
            redirect: "error",
          },
        })
      : new StdioClientTransport({
          command: server.config!.command!,
          args: server.config!.args ?? [],
          env: {
            ...getDefaultEnvironment(),
            ...server.config!.env,
          },
          cwd: server.config!.cwd,
          stderr: "pipe",
        });
  // Share one teardown promise across SDK connect-failure cleanup and pool close.
  const closeTransport = transport.close.bind(transport);
  let closingTransport: Promise<void> | undefined;
  transport.close = async () => await (closingTransport ??= closeTransport());
  return transport;
}

class WarmClient {
  artwork?: number[];
  private readonly key: string;
  readonly id: string;
  readonly revision: string;
  readonly authority: string | undefined;
  private readonly client = new Client({ name: "hither-helper", version: "1" });
  private readonly stderr = new StderrRing();
  private readonly transport: ReturnType<typeof transportFor>;
  private readonly ready: Promise<void>;
  private active = 0;
  private closed = false;
  private idle?: NodeJS.Timeout;

  constructor(key: string, server: Server, authority?: string) {
    this.key = key;
    this.id = server.id;
    this.revision = server.revision;
    this.authority = authority;
    this.transport = transportFor(server);
    if (this.transport instanceof StdioClientTransport) {
      this.transport.stderr?.on("data", (chunk: Buffer) =>
        this.stderr.append(chunk)
      );
    }
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- SDK callback property
    this.client.onclose = () => this.close();
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- SDK callback property
    this.client.onerror = () => this.close();
    this.ready = this.client
      .connect(this.transport, { timeout: callTimeout })
      .then((result) => {
        this.artwork = inlineIcon(
          this.client
            .getServerVersion()
            ?.icons?.find((i) => i.src.startsWith("data:image/png;base64,"))
            ?.src
        );
        return result;
      })
      .catch((error: unknown) => {
        this.close();
        throw error;
      });
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (clients.get(this.key) === this) {
      clients.delete(this.key);
    }
    clearTimeout(this.idle);
    const closed = this.disconnect().catch((error: unknown) => {
      console.error("mcp_client_close_failed", error);
    });
    closing.add(closed);
    void closed.then(() => closing.delete(closed));
  }

  private async disconnect(): Promise<void> {
    if (
      this.transport instanceof StreamableHTTPClientTransport &&
      this.transport.sessionId
    ) {
      const abort = setTimeout(() => {
        void this.transport
          .close()
          .catch((error: unknown) =>
            console.error("mcp_client_close_failed", error)
          );
      }, 2000).unref();
      try {
        await this.transport.terminateSession();
      } finally {
        clearTimeout(abort);
        await this.client.close();
      }
      return;
    }
    await this.client.close();
  }

  private live(): boolean {
    return !this.closed && clients.get(this.key) === this;
  }

  /** `admit` rechecks access just before the request is sent. */
  async use<T>(
    run: (client: Client) => Promise<T>,
    admit: () => void
  ): Promise<T> {
    clearTimeout(this.idle);
    this.active++;
    try {
      await this.ready;
      if (!this.live()) {
        throw new Error("mcp_client_closed");
      }
      admit();
      return await run(this.client);
    } catch (error) {
      if (ProtocolError.isInstance(error) && this.live()) {
        throw error;
      }
      this.close();
      const detail = this.stderr.tail();
      if (detail && error instanceof Error) {
        console.error("mcp_server_failed", this.id, detail);
      }
      throw error;
    } finally {
      this.active--;
      if (!this.active && this.live()) {
        this.idle = setTimeout(() => this.close(), 90_000).unref();
        if (clients.size > 8) {
          this.close();
        }
      }
    }
  }
}

async function withClient<T>(
  id: string,
  policy: AccessPolicy | undefined,
  run: (client: Client) => Promise<T>
) {
  const started = generation;
  // A server outside the grant is reported as absent, like one never found.
  if (!reaches(policy, id)) {
    throw new Error("mcp_server_not_found");
  }
  const found = await serverFor(id);
  if (!(await usableFor(policy))(found)) {
    throw new Error("mcp_server_not_found");
  }
  // A warm client signed in with an earlier environment token never continues.
  const server = {
    ...found,
    revision: `${found.revision}:${liveFingerprint(found, (await currentSettings()).secret)}`,
  };
  const admit = () => {
    if (stopped || started !== generation) {
      throw new Error("mcp_client_closed");
    }
    if (server.keys.some((key) => settings?.off.includes(key))) {
      throw new Error("mcp_server_off");
    }
    if (policy) {
      checkPolicyFresh(policy);
    }
  };
  admit();
  const authority = policy?.authority;
  const key = `${authority ?? ""}\0${id}`;
  const current = () => {
    const entry = clients.get(key);
    // A warm client never outlives a change to its server's definition.
    if (entry && entry.revision !== server.revision) {
      entry.close();
      return null;
    }
    return entry ?? null;
  };
  let entry = current();
  if (!entry) {
    if (
      server.transport === "stdio" &&
      !(await commandAvailable(server.config!))
    ) {
      throw new Error("mcp_server_command_missing");
    }
    admit();
    entry = current();
    if (!entry) {
      entry = new WarmClient(key, server, authority);
      clients.set(key, entry);
    }
  }
  return await entry.use(run, admit);
}

function serverHeaders(config: ServerConfig): Record<string, string> {
  const headers = { ...config.headers, ...config.http_headers };
  if (config.bearer_token_env_var) {
    const token = process.env[config.bearer_token_env_var];
    if (!token) {
      throw new Error("mcp_server_credential_unavailable");
    }
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function listTools(id: string, policy?: AccessPolicy) {
  return await withClient(id, policy, async (client) => ({
    tools: (await client.listTools(undefined, { timeout: callTimeout })).tools,
  }));
}

export async function callTool(
  id: string,
  tool: string,
  args: Record<string, unknown> | undefined,
  policy?: AccessPolicy
) {
  const result = await withClient(
    id,
    policy,
    async (client) =>
      await client.callTool(
        { name: tool, arguments: args ?? {} },
        {
          timeout: callTimeout,
        }
      )
  );
  if (JSON.stringify(result).length > maxContent) {
    throw new Error("mcp_result_too_large");
  }
  return result;
}
