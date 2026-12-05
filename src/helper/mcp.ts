import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join } from "node:path";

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

import type { AccessPolicy } from "../shared/protocol";
import { StderrRing } from "./plugins/bundled-mcp";
import { checkPolicyFresh } from "./revocations";
import { maxContent } from "./state";

/**
 * Forwards calls to MCP servers the person already configured for their own
 * apps. The helper reads those configurations and never changes them.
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
});
type ServerConfig = z.infer<typeof serverConfigSchema>;
export interface LocalServer {
  id: string;
  name: string;
  sources: string[];
  transport: "stdio" | "http";
  config: ServerConfig;
}
interface Source {
  label: string;
  path: string;
  read: (text: string) => Record<string, ServerConfig>;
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

/** Keeps each well-formed server entry; one malformed entry never hides the rest. */
function validServers(entries: unknown): Record<string, ServerConfig> {
  if (typeof entries !== "object" || entries === null) {
    return {};
  }
  const servers: Record<string, ServerConfig> = {};
  for (const [name, entry] of Object.entries(entries)) {
    const parsed = serverConfigSchema.safeParse(entry);
    if (parsed.success) {
      servers[name] = parsed.data;
    }
  }
  return servers;
}

const json = (text: string) =>
  validServers((JSON.parse(text) as { mcpServers?: unknown }).mcpServers);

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
      read: codexServers,
    },
  ];
}

async function discoverServers(): Promise<LocalServer[]> {
  const found = new Map<string, LocalServer>();
  for (const source of configSources()) {
    for (const [name, config] of Object.entries(await readSource(source))) {
      addServer(found, name, config, source.label);
    }
  }
  return [...found.values()];
}

async function readSource(source: Source) {
  try {
    return source.read(await readFile(source.path, "utf-8"));
  } catch {
    return {};
  }
}

function addServer(
  found: Map<string, LocalServer>,
  name: string,
  config: ServerConfig,
  source: string
) {
  const transport = config.url ? "http" : config.command ? "stdio" : null;
  if (!transport) {
    return;
  }
  // Identical configurations in several apps are one server.
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(config))
    .digest("hex")
    .slice(0, 8);
  const existing = [...found.values()].find((server) =>
    server.id.endsWith(fingerprint)
  );
  if (existing) {
    if (!existing.sources.includes(source)) {
      existing.sources.push(source);
    }
    return;
  }
  const slug = name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");
  const id = `${slug}-${fingerprint}`;
  found.set(id, { id, name, sources: [source], transport, config });
}

/** Reads the `mcp_servers` table from Codex's TOML configuration. */
export function codexServers(text: string): Record<string, ServerConfig> {
  return validServers(parseToml(text).mcp_servers);
}

function publicServer(server: LocalServer) {
  return {
    id: server.id,
    name: server.name,
    sources: server.sources,
    transport: server.transport,
  };
}

export async function listServers() {
  const servers = await discoverServers();
  return {
    servers: servers.map(publicServer),
  };
}

async function serverFor(id: string) {
  const server = (await discoverServers()).find((s) => s.id === id);
  if (!server) {
    throw new Error("mcp_server_not_found");
  }
  return server;
}

const clients = new Map<string, WarmClient>();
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

function transportFor(server: LocalServer) {
  const transport =
    server.transport === "http"
      ? new StreamableHTTPClientTransport(new URL(server.config.url!), {
          requestInit: { headers: serverHeaders(server.config) },
        })
      : new StdioClientTransport({
          command: server.config.command!,
          args: server.config.args ?? [],
          env: {
            ...getDefaultEnvironment(),
            ...server.config.env,
          },
          cwd: server.config.cwd,
          stderr: "pipe",
        });
  // Share one teardown promise across SDK connect-failure cleanup and pool close.
  const closeTransport = transport.close.bind(transport);
  let closingTransport: Promise<void> | undefined;
  transport.close = async () => await (closingTransport ??= closeTransport());
  return transport;
}

class WarmClient {
  private readonly key: string;
  private readonly id: string;
  readonly authority: string | undefined;
  private readonly client = new Client({ name: "hither-helper", version: "1" });
  private readonly stderr = new StderrRing();
  private readonly transport: ReturnType<typeof transportFor>;
  private readonly ready: Promise<void>;
  private active = 0;
  private closed = false;
  private idle?: NodeJS.Timeout;

  constructor(key: string, server: LocalServer, authority?: string) {
    this.key = key;
    this.id = server.id;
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

  async use<T>(run: (client: Client) => Promise<T>): Promise<T> {
    clearTimeout(this.idle);
    this.active++;
    try {
      await this.ready;
      if (!this.live()) {
        throw new Error("mcp_client_closed");
      }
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
  const server = await serverFor(id);
  if (policy) {
    checkPolicyFresh(policy);
  }
  if (stopped || started !== generation) {
    throw new Error("mcp_client_closed");
  }
  const authority = policy?.authority;
  const key = `${authority ?? ""}\0${id}`;
  let entry = clients.get(key);
  if (!entry) {
    entry = new WarmClient(key, server, authority);
    clients.set(key, entry);
  }
  return await entry.use(run);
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
