import assert from "node:assert/strict";

import { test } from "vite-plus/test";

import {
  isSnapshotToolName,
  truncateSnapshotResult,
  truncateSnapshotText,
  utf8Bytes,
} from "../../src/shared/snapshot-truncation.ts";

test("snapshot tool detection and untouched small snapshots", () => {
  assert.equal(isSnapshotToolName("take_snapshot"), true);
  assert.equal(isSnapshotToolName("desktop_snapshot"), true);
  assert.equal(isSnapshotToolName("custom_snapshot"), true);
  assert.equal(isSnapshotToolName("click"), false);
  assert.equal(isSnapshotToolName("navigate_page"), false);

  const small = {
    content: [
      {
        type: "text",
        text: '# Page\nRootWebArea "Home" url="https://example.com"\n  uid=1_1 button "Sign in"\n  uid=1_2 link "Docs"',
      },
    ],
  };
  const same = truncateSnapshotResult(small, {
    maxBytes: 4096,
    kind: "browser",
  });
  assert.equal(same, small, "snapshots within budget return untouched");
});

test("tier 1 drops noisy sections and repetitive lines before trimming content", () => {
  const noisyConsole = Array.from(
    { length: 40 },
    (_, i) => `[console.debug] verbose log line ${i} ${"x".repeat(40)}`
  ).join("\n");
  const noisyNetwork = Array.from(
    { length: 30 },
    (_, i) => `GET https://cdn.example.com/chunk-${i}.js 200 OK`
  ).join("\n");
  const repeatedStatic = Array.from(
    { length: 12 },
    (_, i) => `  uid=1_${i + 3} StaticText "Loading placeholder item"`
  ).join("\n");
  const snapshot = [
    "# take_snapshot response",
    'RootWebArea "Dashboard" url="https://app.example.com"',
    '  uid=1_1 button "Create project"',
    '  uid=1_2 textbox "Search"',
    repeatedStatic,
    "## Console messages",
    noisyConsole,
    "## Network requests",
    noisyNetwork,
  ].join("\n");

  const result = truncateSnapshotText(snapshot, 1200, "browser");
  assert.equal(result.truncated, true);
  assert.ok(utf8Bytes(result.text) <= 1200);
  assert.deepEqual(result.stats.droppedSections, [
    "Console messages",
    "Network requests",
  ]);
  assert.equal(result.stats.droppedRepetitiveLines, 11);
  assert.equal(result.stats.droppedStaticLines, 0);
  assert.equal(result.stats.droppedInteractiveRefs, 0);
  assert.ok(result.text.includes('uid=1_1 button "Create project"'));
  assert.ok(result.text.includes('uid=1_2 textbox "Search"'));
  assert.ok(!result.text.includes("verbose log line"));
  assert.ok(result.text.includes("Console messages, Network requests"));
  assert.ok(result.text.includes("kept all 2 interactive refs"));
});

test("tier 2 drops long static text while protecting desktop and browser interactive refs", () => {
  const topics = [
    "Accessibility permissions allow automation tools to inspect UI controls across windows",
    "Screen recording enables capturing visual pixels for screenshots and display inspection",
    "Full disk access covers protected application databases such as Safari cookie stores",
    "Bluetooth and local network discovery remain controlled separately by macOS privacy",
    "Camera and microphone toggles require explicit user consent per desktop application",
    "Location services provide approximate or precise coordinates only when enabled",
  ];
  const staticBlocks = topics.map(
    (topic, i) =>
      `  StaticText "Section ${String.fromCodePoint(65 + i)}: ${topic}. ${topic}."`
  );
  const snapshot = [
    "App: Settings",
    "Window: Privacy & Security",
    '  @e1 button "Allow"',
    ...staticBlocks,
    '  @e2 textfield "Search settings"',
    '  [ref=e3] link "Learn more"',
  ].join("\n");

  const result = truncateSnapshotText(snapshot, 650, "desktop");
  assert.equal(result.truncated, true);
  assert.ok(utf8Bytes(result.text) <= 650);
  assert.ok(result.stats.droppedStaticLines > 0);
  assert.equal(result.stats.droppedInteractiveRefs, 0);
  assert.equal(result.stats.keptInteractiveRefs, 3);
  assert.ok(result.text.includes("App: Settings"));
  assert.ok(result.text.includes("Window: Privacy & Security"));
  assert.ok(result.text.includes('@e1 button "Allow"'));
  assert.ok(result.text.includes('@e2 textfield "Search settings"'));
  assert.ok(result.text.includes('[ref=e3] link "Learn more"'));
  assert.ok(result.text.includes("interactiveOnly: true"));
});

test("tier 3 trims interactive refs only as a last resort and stays UTF-8 well-formed", () => {
  const buttons = Array.from(
    { length: 50 },
    (_, i) => `  uid=2_${i} button "Action ${i} 😀😀😀"`
  );
  const snapshot = [
    'RootWebArea "Toolbar" url="https://example.com/tools"',
    ...buttons,
  ].join("\n");

  const result = truncateSnapshotText(snapshot, 900, "browser");
  assert.equal(result.truncated, true);
  assert.ok(utf8Bytes(result.text) <= 900);
  assert.equal(result.text.isWellFormed(), true);
  assert.ok(result.stats.keptInteractiveRefs > 0);
  assert.ok(result.stats.droppedInteractiveRefs > 0);
  assert.equal(
    result.stats.keptInteractiveRefs + result.stats.droppedInteractiveRefs,
    50
  );
  assert.ok(result.text.includes('uid=2_0 button "Action 0'));
  assert.ok(
    result.text.includes(
      `kept ${result.stats.keptInteractiveRefs} of 50 interactive refs`
    )
  );
});

test("headings that start like noisy words stay, and numeric rows never collapse", () => {
  const rows = Array.from(
    { length: 8 },
    (_, i) => `  StaticText "Order ${1000 + i} total ${(i + 1) * 7}.00 USD"`
  );
  const snapshot = [
    'RootWebArea "Account" url="https://shop.example.com"',
    "## Login options",
    '  uid=3_1 button "Sign in with passkey"',
    "## Stackoverflow answers",
    '  StaticText "Accepted answer"',
    "## Orders",
    ...rows,
    "## Console messages",
    ...Array.from({ length: 30 }, (_, i) => `[error] failure ${i}`),
    "## Logs",
    ...Array.from({ length: 30 }, (_, i) => `trace line ${i}`),
  ].join("\n");

  const result = truncateSnapshotText(snapshot, 900, "browser");
  assert.equal(result.truncated, true);
  assert.deepEqual(result.stats.droppedSections, ["Console messages", "Logs"]);
  assert.equal(result.stats.droppedRepetitiveLines, 0);
  assert.ok(result.text.includes("## Login options"));
  assert.ok(result.text.includes('uid=3_1 button "Sign in with passkey"'));
  assert.ok(result.text.includes("## Stackoverflow answers"));
  for (const row of rows) {
    assert.ok(result.text.includes(row.trim()), row);
  }
});

test("large snapshots truncate in linear time", () => {
  const lines = Array.from({ length: 16_000 }, (_, i) =>
    i % 4 === 0
      ? `  uid=5_${i} button "Action ${i}"`
      : `  StaticText "Paragraph ${i} ${"lorem ipsum ".repeat(8)}"`
  );
  const snapshot = [
    'RootWebArea "Feed" url="https://example.com"',
    ...lines,
  ].join("\n");

  const started = performance.now();
  const result = truncateSnapshotText(snapshot, 48_000, "browser");
  const elapsed = performance.now() - started;
  assert.ok(utf8Bytes(result.text) <= 48_000);
  assert.ok(result.stats.droppedInteractiveRefs > 0);
  assert.ok(elapsed < 500, `took ${Math.round(elapsed)} ms`);
});
