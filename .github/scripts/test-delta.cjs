// Counts test cases added and removed from a zero-context diff so PR Size can
// flag test-suite bloat and new isolated test files deterministically.
const MARKER = "<!-- test-delta -->";
const NET_CASES_TO_REPORT = 20;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const TEST_CASE = /^\s*(?:it|test)(?:\.\w+)*\s*[(<]/u;
const ISOLATED_TEST_FILE = /^tests\/(?:helper|server)\/.*\.test\.mjs$/u;

function kindOf(path) {
  if (path.startsWith("tests/e2e/")) {
    return "e2e";
  }
  if (path.startsWith("tests/platform/")) {
    return "platform";
  }
  if (path.startsWith("tests/server/")) {
    return "server";
  }
  return "helper";
}

function parseDiffHeader(line, state) {
  if (line.startsWith("diff --git ")) {
    state.flush();
    state.path = null;
    state.file = {
      target: line.replace(/^diff --git a\/\S+ b\//u, ""),
      isNew: false,
    };
    return true;
  }
  if (line.startsWith("new file mode") && state.file) {
    state.file.isNew = true;
    return true;
  }
  if (line.startsWith("rename from ") && state.file) {
    state.file.isNew = !ISOLATED_TEST_FILE.test(line.slice(12));
    return true;
  }
  if (line.startsWith("--- ")) {
    const source = line.slice(4).replace(/^a\//u, "");
    state.path = TEST_FILE.test(source) ? source : null;
    return true;
  }
  if (line.startsWith("+++ ")) {
    const target = line.slice(4).replace(/^b\//u, "");
    if (target !== "/dev/null") {
      state.path = TEST_FILE.test(target) ? target : null;
    }
    return true;
  }
  return false;
}

function countTestDelta(diff) {
  const kinds = { e2e: 0, helper: 0, platform: 0, server: 0 };
  const newIsolatedFiles = [];
  const state = {
    path: null,
    file: null,
    flush() {
      if (state.file?.isNew && ISOLATED_TEST_FILE.test(state.file.target)) {
        newIsolatedFiles.push(state.file.target);
      }
    },
  };
  for (const line of diff.split("\n")) {
    if (parseDiffHeader(line, state) || !state.path) {
      continue;
    }
    const sign = line[0];
    if ((sign !== "+" && sign !== "-") || line.startsWith(`${sign}${sign}`)) {
      continue;
    }
    if (TEST_CASE.test(line.slice(1))) {
      kinds[kindOf(state.path)] += sign === "+" ? 1 : -1;
    }
  }
  state.flush();
  const net = Object.values(kinds).reduce((sum, count) => sum + count, 0);
  return { kinds, net, newIsolatedFiles };
}

function render(delta) {
  const parts = [];
  if (delta.net >= NET_CASES_TO_REPORT) {
    const breakdown = Object.entries(delta.kinds)
      .filter(([, count]) => count !== 0)
      .map(([kind, count]) => `${kind}: ${count > 0 ? `+${count}` : count}`)
      .join(", ");
    parts.push(
      `This PR adds **${delta.net} net test cases** (${breakdown}). Check whether new cases can fold into existing tables or E2E suites per \`AGENTS.md\`.`
    );
  }
  if (delta.newIsolatedFiles.length > 0) {
    const list = delta.newIsolatedFiles.map((file) => `\`${file}\``).join(", ");
    parts.push(
      `New isolated test file(s): ${list}. Default to extending the E2E suites or an existing domain test file unless E2E cannot reach this failure mode.`
    );
  }
  return parts.length > 0 ? `${MARKER}\n${parts.join("\n\n")}` : "";
}

module.exports = { MARKER, countTestDelta, render };
