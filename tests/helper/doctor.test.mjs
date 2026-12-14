import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "vite-plus/test";

import { formatDoctorReport, runDoctor } from "../../src/helper/doctor.ts";
import {
  applyLinuxFixes,
  formatLinuxFixPlan,
  formatLinuxFixResults,
  planLinuxFixes,
} from "../../src/helper/linux-fix.ts";

function healthyStatus(url = "https://hither.dev") {
  return {
    pid: 4242,
    state: "connected",
    url,
    deviceId: "dev-1",
    name: "Workstation",
    protocolVersion: 6,
    desktop: { controller: null, paused: false },
    lastUpdateCheck: null,
    updateStaged: false,
    appVersion: null,
  };
}

test("runDoctor reports healthy Linux, macOS, and Windows states", async () => {
  const baseProbes = {
    stateDir: "/tmp/hither-fixture",
    readConfig: async () => ({
      url: "https://hither.dev",
      deviceId: "dev-1",
      token: "secret",
      name: "Workstation",
    }),
    readHelperStatus: async () => healthyStatus(),
    checkService: async () => ({
      id: "service",
      label: "Background service",
      status: "pass",
      detail: "Service active.",
    }),
    checkWorker: async (origin) => ({
      id: "worker",
      label: "Worker reachability",
      status: "pass",
      detail: `${origin} responded HTTP 200 (TLS ok).`,
    }),
    findBrowser: async () => "/usr/bin/chromium",
  };

  const linuxReport = await runDoctor({
    ...baseProbes,
    platform: "linux",
    env: {},
    linux: {
      hasCommand: () => true,
      probeBwrap: () => ({ ok: true, stderr: "" }),
      hasFonts: () => true,
    },
  });
  assert.equal(linuxReport.ok, true);
  assert.equal(linuxReport.summary.fail, 0);
  const formatted = formatDoctorReport(linuxReport);
  assert.ok(formatted.includes("[PASS] Linux Terminal sandbox"));
  assert.ok(formatted.includes("(headless mode)"));

  const macReport = await runDoctor({
    ...baseProbes,
    platform: "darwin",
    readPrivacy: async () => [
      {
        permission: "accessibility",
        title: "Accessibility",
        state: "granted",
        settingsUrl: "x-apple.systempreferences:Privacy_Accessibility",
      },
      {
        permission: "screen_recording",
        title: "Screen Recording",
        state: "denied",
        settingsUrl: "x-apple.systempreferences:Privacy_ScreenCapture",
      },
    ],
  });
  assert.equal(macReport.ok, true);
  assert.equal(macReport.summary.warn, 1);
  const screenCheck = macReport.checks.find(
    (c) => c.id === "privacy_screen_recording"
  );
  assert.equal(screenCheck?.status, "warn");
  assert.ok(screenCheck?.next?.includes("System Settings"));

  const winReport = await runDoctor({
    ...baseProbes,
    platform: "win32",
  });
  assert.equal(winReport.ok, true);
  assert.ok(winReport.checks.some((c) => c.id === "windows_terminal"));
});

test("runDoctor reports failures and concrete next steps on degraded Linux host", async () => {
  const report = await runDoctor({
    platform: "linux",
    stateDir: "/tmp/hither-degraded",
    env: {},
    readConfig: async () => null,
    readHelperStatus: async () => ({
      ...healthyStatus(),
      pid: null,
      state: "stopped",
      deviceId: null,
    }),
    checkService: async () => ({
      id: "service",
      label: "Background service",
      status: "warn",
      detail: "systemd user unit is not installed.",
      next: "Run hither service install.",
    }),
    checkWorker: async () => ({
      id: "worker",
      label: "Worker reachability",
      status: "fail",
      detail: "Could not reach https://hither.dev/health: fetch failed.",
      next: "Check internet access.",
    }),
    findBrowser: async () => null,
    linux: {
      chromeForTesting: null,
      hasCommand: (name) =>
        name === "bwrap" || name === "socat" || name === "rg",
      probeBwrap: () => ({
        ok: false,
        stderr: "bwrap: setting up uid map: Permission denied",
      }),
      hasFonts: () => false,
    },
  });

  assert.equal(report.ok, false);
  assert.equal(report.summary.fail, 3);
  const sandbox = report.checks.find((c) => c.id === "linux_sandbox");
  assert.equal(sandbox?.status, "fail");
  assert.ok(sandbox?.next?.includes("hither doctor --fix"));
  const fonts = report.checks.find((c) => c.id === "linux_fonts");
  assert.equal(fonts?.status, "warn");
  assert.ok(fonts?.next?.includes("hither doctor --fix"));
});

test("planLinuxFixes and applyLinuxFixes handle Ubuntu AppArmor, missing packages, dry-run, and confirmation", async () => {
  const plan = await planLinuxFixes({
    platform: "linux",
    hasCommand: (name) => name === "apt-get" || name === "bwrap",
    readText: (path) =>
      path.endsWith("apparmor_restrict_unprivileged_userns") ? "1" : null,
    fileExists: () => false,
    probeBwrap: () => ({ ok: false, stderr: "Permission denied" }),
    findBrowser: async () => null,
    chromeForTesting: null,
    hasFonts: () => false,
  });

  assert.equal(plan.supported, true);
  assert.equal(plan.packageManager, "apt");
  assert.equal(plan.appArmorRestrictsUserns, true);
  assert.deepEqual(
    plan.steps.map((step) => step.id),
    ["sandbox_packages", "bwrap_apparmor", "chromium_browser", "chromium_fonts"]
  );
  const appArmorStep = plan.steps.find((s) => s.id === "bwrap_apparmor");
  assert.ok(appArmorStep?.commands[0]?.includes("userns,"));
  assert.ok(appArmorStep?.commands[0]?.includes("/etc/apparmor.d/bwrap"));

  const printed = formatLinuxFixPlan(plan);
  assert.ok(printed.includes("sudo apparmor_parser -r"));
  assert.ok(printed.includes("fonts-liberation"));

  // Dry run executes zero commands and skips confirmation.
  const executed = [];
  const dryOutcome = await applyLinuxFixes(plan, {
    dryRun: true,
    approve: async () => {
      throw new Error("dry-run must not prompt");
    },
    runCommand: async (cmd) => {
      executed.push(cmd);
      return { ok: true, output: "" };
    },
  });
  assert.equal(dryOutcome.dryRun, true);
  assert.equal(dryOutcome.applied, false);
  assert.deepEqual(executed, []);

  // Declining confirmation executes zero commands.
  const cancelled = await applyLinuxFixes(plan, {
    approve: async () => false,
    runCommand: async (cmd) => {
      executed.push(cmd);
      return { ok: true, output: "" };
    },
  });
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.applied, false);
  assert.deepEqual(executed, []);

  // Confirming executes commands in order and re-probes bubblewrap after.
  plan.steps.find((s) => s.id === "bwrap_apparmor").verify = () => ({
    ok: true,
    stderr: "",
  });
  const applied = await applyLinuxFixes(plan, {
    approve: async () => true,
    runCommand: async (cmd) => {
      executed.push(cmd);
      return { ok: true, output: "ok" };
    },
  });
  assert.equal(applied.applied, true);
  assert.equal(applied.results.length, 4);
  assert.ok(executed.some((cmd) => cmd.includes("apparmor_parser")));

  // Non-snap Chromium under AppArmor adds chromium_apparmor step.
  const chromePlan = await planLinuxFixes({
    platform: "linux",
    hasCommand: (name) => ["apt-get", "bwrap", "socat", "rg"].includes(name),
    readText: (path) =>
      path.endsWith("apparmor_restrict_unprivileged_userns") ? "1" : null,
    fileExists: () => false,
    probeBwrap: () => ({ ok: true, stderr: "" }),
    findBrowser: async () => "/opt/google/chrome/chrome",
    chromeForTesting: null,
    hasFonts: () => true,
  });
  assert.deepEqual(
    chromePlan.steps.map((s) => s.id),
    ["chromium_apparmor"]
  );

  // Non-Linux returns unsupported cleanly.
  const macPlan = await planLinuxFixes({ platform: "darwin" });
  assert.equal(macPlan.supported, false);
  assert.deepEqual(macPlan.steps, []);
});

test("planLinuxFixes keeps a custom bwrap AppArmor profile and reports failed steps", async () => {
  const restricted = (path) =>
    path.endsWith("apparmor_restrict_unprivileged_userns")
      ? "1"
      : path === "/etc/apparmor.d/bwrap"
        ? "profile bwrap /usr/bin/bwrap {\n  # site policy\n}"
        : null;
  const plan = await planLinuxFixes({
    platform: "linux",
    hasCommand: (name) => ["apt-get", "bwrap", "socat", "rg"].includes(name),
    readText: restricted,
    fileExists: () => false,
    probeBwrap: () => ({ ok: false, stderr: "Permission denied" }),
    findBrowser: async () => "/usr/bin/chromium",
    chromeForTesting: null,
    hasFonts: () => false,
  });
  const bwrap = plan.steps.find((s) => s.id === "bwrap_apparmor");
  assert.deepEqual(bwrap.commands, [], "never overwrites a custom profile");
  assert.ok(bwrap.manual.includes("userns,"));

  const executed = [];
  const outcome = await applyLinuxFixes(plan, {
    approve: async () => true,
    runCommand: async (cmd) => {
      executed.push(cmd);
      return cmd.includes("install")
        ? { ok: false, output: "E: Unable to locate package" }
        : { ok: true, output: "" };
    },
  });
  assert.equal(outcome.applied, false);
  assert.ok(!executed.some((cmd) => cmd.includes("tee")));
  assert.deepEqual(
    outcome.results.map((r) => [r.id, r.status]),
    [
      ["bwrap_apparmor", "manual"],
      ["chromium_fonts", "failed"],
    ]
  );
  const printed = formatLinuxFixResults(outcome);
  assert.ok(printed.includes("[TODO] Allow bubblewrap"));
  assert.ok(printed.includes("[FAIL] Install baseline fonts"));
  assert.ok(printed.includes("E: Unable to locate package"));
});

test("planLinuxFixes picks Debian's chromium package and covers Hither's own Chrome for Testing", async () => {
  const base = {
    platform: "linux",
    hasCommand: (name) => ["apt-get", "bwrap", "socat", "rg"].includes(name),
    fileExists: (path) => path === "/etc/apparmor.d/chrome",
    probeBwrap: () => ({ ok: true, stderr: "" }),
    hasFonts: () => true,
  };
  const debian = await planLinuxFixes({
    ...base,
    readText: (path) => (path === "/etc/os-release" ? "ID=debian\n" : null),
    findBrowser: async () => null,
    chromeForTesting: null,
  });
  const install = debian.steps.find((s) => s.id === "chromium_browser");
  assert.ok(install.commands.at(-1).endsWith("install -y chromium"));

  const cft =
    "/home/me/.hither/browser-download/installed/chrome-linux64/chrome";
  const ubuntu = await planLinuxFixes({
    ...base,
    readText: (path) =>
      path.endsWith("apparmor_restrict_unprivileged_userns")
        ? "1"
        : path === "/etc/os-release"
          ? "ID=ubuntu\n"
          : null,
    findBrowser: async () => null,
    chromeForTesting: cft,
  });
  assert.deepEqual(
    ubuntu.steps.map((s) => s.id),
    ["chromium_apparmor"],
    "no apt install when Hither can use Chrome for Testing"
  );
  assert.ok(ubuntu.steps[0].commands[0].includes(cft));
});

test("runDoctor reads helper state from the requested directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hither-doctor-dir-"));
  try {
    await writeFile(
      join(dir, "device.json"),
      JSON.stringify({
        url: "https://example.test",
        deviceId: "dir-device",
        token: "tok",
        name: "DirTest",
      })
    );
    let origin;
    const report = await runDoctor({
      platform: "freebsd",
      stateDir: dir,
      env: {},
      readHelperStatus: async () => healthyStatus(),
      checkService: async () => ({
        id: "service",
        label: "Background service",
        status: "skip",
        detail: "n/a",
      }),
      checkWorker: async (url) => {
        origin = url;
        return { id: "worker", label: "Worker", status: "pass", detail: "ok" };
      },
    });
    assert.equal(origin, "https://example.test");
    assert.ok(report.checks[0].detail.includes("dir-device"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI main validates doctor flags without mutating host state", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hither-doctor-cli-"));
  const originalExitCode = process.exitCode;
  const logs = [];
  const errors = [];
  const origLog = console.log;
  const origErr = console.error;
  try {
    process.env.HITHER_STATE_DIR = dir;
    await writeFile(
      join(dir, "device.json"),
      JSON.stringify({
        url: "http://127.0.0.1:1",
        deviceId: "cli-test",
        token: "tok",
        name: "CliTest",
      })
    );
    console.log = (...items) => logs.push(items.join(" "));
    console.error = (...items) => errors.push(items.join(" "));

    const { main } = await import("../../src/helper/cli.ts");

    // --dry-run without --fix is rejected with usage and exitCode 1.
    process.exitCode = 0;
    await main(["doctor", "--dry-run"]);
    assert.equal(process.exitCode, 1);
    assert.ok(
      errors.join("\n").includes("doctor [--json] [--fix [--dry-run]]")
    );

    // --fix --dry-run --json outputs valid JSON plan without mutating host.
    logs.length = 0;
    process.exitCode = 0;
    await main(["doctor", "--fix", "--dry-run", "--json"]);
    assert.equal(process.exitCode, 0);
    const parsed = JSON.parse(logs.join("\n"));
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.applied, false);
    assert.ok(Array.isArray(parsed.plan.steps));
  } finally {
    console.log = origLog;
    console.error = origErr;
    process.exitCode = originalExitCode;
    await rm(dir, { recursive: true, force: true });
  }
});
