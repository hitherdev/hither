import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { test } from "vitest";

import { maxAnonymousLiveConnections } from "../../src/server/agents/lifecycle.ts";
import { transferTimings } from "../../src/server/bulk/store.ts";
import { downloadLinkLifetimeMs } from "../../src/server/bulk/transfers.ts";
import { cardHtml } from "../../src/server/card-html.ts";
import {
  claimExpiryMs,
  extensionGraceMs,
  maxTemporarySeconds,
  setupExpiryMs,
} from "../../src/server/connections/timings.ts";
import { eventTimings } from "../../src/server/events/agent-events.ts";
import {
  defaultQueueWaitMs,
  directAnswerFor,
  maxQueueWaitMs,
  resultRetentionMs,
  terminalResultRetentionMs,
} from "../../src/server/jobs/timings.ts";
import { registerToolGroups } from "../../src/server/mcp-groups.ts";
import { mcpInstructions, mcpServerInfo } from "../../src/server/mcp.ts";

const MAX_TOOLS_LIST_BYTES = 16_500;
const MAX_MCP_INSTRUCTIONS_BYTES = 1024;
const MAX_SKILL_BYTES = 5120;
const MAX_CARD_BYTES = 61_440;

async function listLiveTools() {
  const server = new McpServer(mcpServerInfo);
  registerToolGroups(
    server,
    /** @type {any} */ ({}),
    { agentId: "budget-check", ownerUserId: "budget-user", anonymous: false },
    "https://hither.dev"
  );
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "budget-check", version: "0.1.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    return await client.listTools();
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

async function measureBudget() {
  const tools = await listLiveTools();
  const skill = readFileSync("skills/hither/SKILL.md", "utf-8");
  return {
    mcpToolsListBytes: Buffer.byteLength(JSON.stringify(tools)),
    mcpInstructionsBytes: Buffer.byteLength(mcpInstructions),
    skillBytes: Buffer.byteLength(skill),
    cardDownloadBytes: Buffer.byteLength(cardHtml.download),
    cardConnectBytes: Buffer.byteLength(cardHtml.connect),
    cardPendingBytes: Buffer.byteLength(cardHtml.pending),
  };
}

function walkFiles(dir, match) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, match));
    } else if (match(full)) {
      results.push(full);
    }
  }
  return results;
}

function parseMarkdownTable(markdown, heading) {
  const start = markdown.indexOf(heading);
  assert.notEqual(start, -1, `Missing heading ${heading}`);
  const rows = new Map();
  for (const line of markdown.slice(start).split("\n").slice(1)) {
    if (line.startsWith("## ") && line !== heading) {
      break;
    }
    const match = /^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|$/.exec(line);
    if (
      !match ||
      match[1] === "What" ||
      match[1] === "Tool" ||
      /^[- ]+$/.test(match[1])
    ) {
      continue;
    }
    rows.set(match[1], match[2]);
  }
  return rows;
}

test("tests/server/agent-context-budget.json matches measured model-facing byte sizes and caps", async () => {
  const actual = await measureBudget();
  assert.ok(
    actual.mcpToolsListBytes <= MAX_TOOLS_LIST_BYTES,
    `tools/list must stay <= ${MAX_TOOLS_LIST_BYTES} bytes (got ${actual.mcpToolsListBytes})`
  );
  assert.ok(
    actual.mcpInstructionsBytes <= MAX_MCP_INSTRUCTIONS_BYTES,
    `mcpInstructions must stay <= ${MAX_MCP_INSTRUCTIONS_BYTES} bytes (got ${actual.mcpInstructionsBytes})`
  );
  assert.ok(
    actual.skillBytes <= MAX_SKILL_BYTES,
    `skills/hither/SKILL.md must stay <= ${MAX_SKILL_BYTES} bytes (got ${actual.skillBytes})`
  );
  for (const key of [
    "cardDownloadBytes",
    "cardConnectBytes",
    "cardPendingBytes",
  ]) {
    assert.ok(
      actual[key] <= MAX_CARD_BYTES,
      `${key} must stay <= ${MAX_CARD_BYTES} bytes (got ${actual[key]})`
    );
  }
  const committed = JSON.parse(
    readFileSync("tests/server/agent-context-budget.json", "utf-8")
  );
  assert.deepEqual(
    committed,
    actual,
    `Update tests/server/agent-context-budget.json to match live sizes:\n${JSON.stringify(actual, null, 2)}`
  );
});

test("skills/hither/references/how-it-works.md time limits match live server constants", () => {
  const doc = readFileSync("skills/hither/references/how-it-works.md", "utf-8");
  const rows = parseMarkdownTable(doc, "## Time limits");
  const min = (ms) => ms / 60_000;
  const hr = (ms) => ms / 3_600_000;
  const sec = (ms) => ms / 1000;

  assert.equal(rows.get("Setup link"), `${min(setupExpiryMs)} minutes`);
  assert.equal(
    rows.get("Temporary access"),
    `Up to ${maxTemporarySeconds / 3600} hours`
  );
  assert.equal(
    rows.get("Agent without an account"),
    `${maxAnonymousLiveConnections} machines at a time`
  );
  assert.equal(rows.get("Claim link"), `${min(claimExpiryMs)} minutes`);
  assert.match(
    rows.get("Making a connection last") ?? "",
    new RegExp(`up to ${hr(extensionGraceMs)} hours after it expired`)
  );
  assert.equal(
    rows.get("A call before it becomes a job"),
    `${sec(directAnswerFor("files.list"))} seconds, ${sec(directAnswerFor("files.read"))} for file reads, searches, browser and desktop calls`
  );
  const queued = rows.get("Queued work") ?? "";
  assert.match(
    queued,
    new RegExp(
      `Up to ${hr(maxQueueWaitMs)} hours \\(${min(defaultQueueWaitMs)} minutes by default\\)`
    )
  );
  assert.equal(hr(resultRetentionMs), 1);
  assert.match(
    queued,
    new RegExp(`stay ${hr(terminalResultRetentionMs)} hours`)
  );
  assert.equal(
    rows.get("Pushing an upload, or a ready download"),
    `${hr(transferTimings.stagedLifetimeMs)} hour`
  );
  assert.equal(
    rows.get("Download link"),
    `${min(downloadLinkLifetimeMs)} minutes`
  );
  assert.equal(
    rows.get("Queued transfer"),
    `Up to ${hr(transferTimings.queuedLifetimeMs)} hours from its start`
  );
  assert.match(
    rows.get("Transfer with no progress from the machine") ?? "",
    new RegExp(`^${min(transferTimings.stallMs)} minutes\\b`)
  );
  assert.equal(
    rows.get("Finished transfer"),
    `Readable for ${hr(transferTimings.finishedRetentionMs)} hour`
  );
  assert.equal(
    rows.get("Wakeup events retained for polling or delivery"),
    `${hr(eventTimings.retentionMs)} hours or ${eventTimings.maxRetainedEvents.toLocaleString("en-US")} events per agent, whichever comes first`
  );
  assert.equal(
    rows.get("Wakeup webhook subscription"),
    `${min(eventTimings.defaultTtlMs)} minutes by default, up to ${min(eventTimings.maxTtlMs)} minutes (refresh before expiry; max ${eventTimings.maxSubscriptions} active per account agent)`
  );
});

test("skills/hither/SKILL.md tool table matches live MCP tools and server hints avoid removed flat tool names", async () => {
  const { tools } = await listLiveTools();
  const skill = readFileSync("skills/hither/SKILL.md", "utf-8");
  const table = parseMarkdownTable(skill, "## Work on the machine");

  const sortStrings = (items) =>
    [...items].toSorted((a, b) => a.localeCompare(b));
  const skillTools = [...table.keys()].map((name) => name.replaceAll("`", ""));
  const liveTools = tools.map((tool) => tool.name);
  assert.deepEqual(
    sortStrings(skillTools),
    sortStrings(liveTools),
    "SKILL.md tool table must list the exact set of MCP tools"
  );
  for (const tool of tools) {
    const documented = [
      ...(table.get(`\`${tool.name}\``)?.matchAll(/`([a-z_]+)`/g) ?? []),
    ].map((match) => match[1]);
    const liveActions = tool.inputSchema?.properties?.action?.enum ?? [];
    assert.deepEqual(
      sortStrings(documented),
      sortStrings(liveActions),
      `SKILL.md actions for ${tool.name} must match MCP schema`
    );
  }

  const removedFlatTools =
    /\b(?:files_list|files_stat|files_search|shell_exec|shell_write|shell_kill|shell_list|bulk_export|bulk_upload|bulk_status|bulk_cancel)\b/;
  assert.doesNotMatch(mcpInstructions, removedFlatTools);
  for (const file of walkFiles("src/server", (path) => path.endsWith(".ts"))) {
    const text = readFileSync(file, "utf-8");
    assert.doesNotMatch(
      text,
      removedFlatTools,
      `${file} must not reference removed flat tool names`
    );
  }
});

test("internal SDK stays private and dependency-free, and package dependency invariants hold", () => {
  const sdkPkg = JSON.parse(readFileSync("packages/sdk/package.json", "utf-8"));
  assert.equal(sdkPkg.private, true);
  assert.equal(Object.keys(sdkPkg.dependencies ?? {}).length, 0);

  for (const file of walkFiles("web", (path) =>
    /\.(?:ts|tsx|md)$/.test(path)
  )) {
    const text = readFileSync(file, "utf-8");
    assert.doesNotMatch(
      text,
      /@hither\/sdk|packages\/sdk/,
      `${file} must not expose internal @hither/sdk`
    );
  }

  const rootPkg = JSON.parse(readFileSync("package.json", "utf-8"));
  const nodeMajor = /^(\d+)\./.exec(rootPkg.engines?.node ?? "")?.[1];
  const typesNodeMajor = /^(\d+)\./.exec(
    rootPkg.devDependencies?.["@types/node"] ?? ""
  )?.[1];
  assert.ok(nodeMajor, "package.json engines.node must declare a Node major");
  assert.equal(
    typesNodeMajor,
    nodeMajor,
    `@types/node major (${typesNodeMajor}) must match engines.node (${nodeMajor}.x)`
  );
  assert.match(
    rootPkg.devDependencies?.miniflare ?? "",
    /^5\./,
    "miniflare must stay on v5 for directory-readiness.test.mjs"
  );

  const bunfig = readFileSync("bunfig.toml", "utf-8");
  assert.match(bunfig, /^\s*exact\s*=\s*true\b/m);
  const age = Number(/^\s*minimumReleaseAge\s*=\s*(\d+)\b/m.exec(bunfig)?.[1]);
  assert.ok(age > 0, "bunfig.toml must set a positive minimumReleaseAge");

  const deletedDocs =
    /\b(?:docs\/(?:architecture|operations|product-spec)\.md|packages\/sdk\/README\.md)\b/;
  const docCheckedFiles = [
    "README.md",
    "AGENTS.md",
    ...walkFiles(".github", (path) => /\.(?:md|yml|cjs)$/.test(path)),
    ...walkFiles("src", (path) => path.endsWith(".ts")),
    ...walkFiles("web", (path) => /\.(?:ts|tsx)$/.test(path)),
  ];
  for (const file of docCheckedFiles) {
    assert.doesNotMatch(
      readFileSync(file, "utf-8"),
      deletedDocs,
      `${file} must not link to deleted contributor docs`
    );
  }
});
