import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  symlink,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";

import { Hither } from "../../dist/sdk/index.js";
import { helperExecutable } from "../support/helper.mjs";
import { oauthAgent, waitForOutput } from "../support/live-agent.mjs";
import { recordLocalApprovals } from "../support/local-approvals.mjs";

const url = process.env.HITHER_TEST_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) {
  throw new Error("Console integration is local-only");
}
const directory = await mkdtemp(join(tmpdir(), "hither-console-live-"));
const children = [];
const password = randomBytes(24).toString("hex");
const email = `console-${randomUUID()}@example.test`;
let cookie = "";
async function api(path, data, expected = 200, headers = {}) {
  const response = await fetch(new URL(path, url), {
    method: data === undefined ? "GET" : "POST",
    headers: {
      Origin: url,
      "CF-Connecting-IP": "192.0.2.12",
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  assert.equal(response.status, expected, await response.clone().text());
  return response;
}
async function action(name, data = {}) {
  return await (await api(`/api/console/${name}`, data)).json();
}
async function snapshot() {
  return await (await api("/api/console")).json();
}
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
async function localApproval(
  commandName,
  code,
  state,
  prompt,
  useSavedOrigin = false,
  fullTerminal = "no",
  // Answers each sharing question by its text; none means share nothing.
  share = () => false
) {
  const command = [helperExecutable, commandName, code]
    .map(shellQuote)
    .join(" ");
  const environment = {
    ...process.env,
    HITHER_STATE_DIR: state,
    HITHER_URL: url,
  };
  if (useSavedOrigin) {
    delete environment.HITHER_URL;
  }
  const pairing = spawn("script", ["-q", "-e", "-c", command, "/dev/null"], {
    env: environment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(pairing);
  let answered = false;
  let answeredTerminal = false;
  let output = "";
  let handled = 0;
  const shared = [];
  pairing.stdout.on("data", (chunk) => {
    output += chunk;
    const asked = output.split("[y/N]");
    // Every question gets exactly one answer, in the order asked.
    while (handled < asked.length - 1) {
      const question = asked[handled].slice(-400);
      handled++;
      let reply = "no";
      if (!answered && question.includes(prompt)) {
        answered = true;
        reply = "yes";
      } else if (/without another visit here\?|Share /.test(question)) {
        const line = question.trim().split("\n").at(-1).trim();
        if (share(line)) {
          shared.push(line);
          reply = "yes";
        }
      } else if (question.includes("reach local network addresses.")) {
        answeredTerminal = true;
        reply = fullTerminal;
      }
      pairing.stdin.write(`${reply}\n`);
    }
  });
  const timer = setTimeout(() => pairing.kill(), 10_000);
  const [exit] = await once(pairing, "exit");
  clearTimeout(timer);
  assert.equal(exit, 0, output);
  assert.ok(answered, `Approval prompt was not answered: ${output}`);
  return { answeredTerminal, output, shared };
}
async function enroll(index, share) {
  const pending = await action("enrollment");
  const state = join(directory, `device-${index}`);
  await mkdir(state);
  await localApproval(
    "enroll",
    pending.code,
    state,
    "Allow this account to manage agent access?",
    false,
    "no",
    share
  );
  return await startDaemon(state);
}
async function existingGuest(index) {
  const state = join(directory, `device-${index}`);
  await mkdir(state);
  const { token } = await oauthAgent(url, "", "Existing Muse");
  const pending = await (
    await api("/api/connect/request", {}, 201, {
      Authorization: `Bearer ${token}`,
    })
  ).json();
  const human = new URL(pending.setupUrl).hash.slice(5);
  const view = await (
    await api("/api/connect/view", {}, 200, {
      Authorization: `Bearer ${human}`,
    })
  ).json();
  await localApproval("pair", view.code, state, "Allow this connection?");
  const before = JSON.parse(
    await readFile(join(state, "device.json"), "utf-8")
  );
  const enrollment = await action("enrollment");
  await localApproval(
    "enroll",
    enrollment.code,
    state,
    "Allow this account to manage agent access?",
    true
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(state, "device.json"), "utf-8")),
    before,
    "Existing helper enrollment preserves device ID/token and uses its saved service URL"
  );
  const device = await startDaemon(state);
  assert.equal(device.id, before.deviceId);
  const client = new Client({ name: "Muse", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    })
  );
  await client.close();
  assert.ok(
    !(await snapshot()).agents.some((a) => a.name === "Existing Muse"),
    "Enrollment must not claim the guest agent"
  );
  const previous = new Hither({ url, token });
  const marker = `${state}-preserved.txt`;
  await writeFile(marker, "existing-grant-preserved");
  assert.equal(
    (await (await previous.device(device.id)).read(marker)).content,
    "existing-grant-preserved"
  );
  return device;
}
async function startDaemon(state) {
  const config = JSON.parse(
    await readFile(join(state, "device.json"), "utf-8")
  );
  const daemon = spawn(helperExecutable, ["run"], {
    env: { ...process.env, HITHER_STATE_DIR: state },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(daemon);
  await waitForOutput(daemon, /Connected /);
  return { id: config.deviceId, state };
}
try {
  const unauth = await fetch(`${url}/api/console`);
  assert.equal(unauth.status, 401);
  const signup = await api("/api/auth/sign-up/email", {
    name: "Console integration",
    email,
    password,
  });
  assert.ok(
    !signup.headers.getSetCookie().some((v) => v.includes("session_token")),
    "Password sign-up must wait for email verification before signing in"
  );
  const captured = await (
    await fetch(`${url}/__test/setup-emails`, {
      headers: {
        Authorization: `Bearer ${process.env.HITHER_TEST_EMAIL_CAPTURE_TOKEN}`,
      },
    })
  ).json();
  const code = captured
    .findLast(
      (item) => item.to === email && item.text.startsWith("Verify your email")
    )
    ?.text.match(/\b\d{6}\b/)?.[0];
  assert.ok(code, "Password sign-up emails a verification code");
  const verified = await api("/api/auth/email-otp/verify-email", {
    email,
    otp: code,
  });
  cookie = verified.headers
    .getSetCookie()
    .map((v) => v.split(";")[0])
    .join("; ");
  assert.ok(cookie, "The verification code signs the new account in");
  await api(
    "/api/auth/sign-in/email",
    { email, password: "wrong-password-123" },
    401
  );
  const signin = await api("/api/auth/sign-in/email", { email, password });
  cookie = signin.headers
    .getSetCookie()
    .map((v) => v.split(";")[0])
    .join("; ");
  await api("/api/console/agent", { name: "CSRF" }, 403, {
    Origin: "https://attacker.test",
  });
  const dashboard = await api("/dashboard");
  assert.match(await dashboard.text(), /Sign out/);
  const first = await existingGuest(1);
  // The person at the second machine lets this account give other agents
  // Files read, and nothing else.
  const second = await enroll(2, (question) =>
    /without another visit here|read anywhere/.test(question)
  );
  const sharedFile = join(directory, "remote-shared.txt");
  await writeFile(sharedFile, "shared without a visit");
  const remoteAgent = await oauthAgent(
    url,
    cookie,
    "Remote Muse",
    null,
    (html) => ({
      [`machine:${second.id}`]: "on",
      [`revision:${second.id}`]: new RegExp(
        `name="revision:${second.id}" value="(\\d+)"`
      ).exec(html)[1],
      [`read:${second.id}`]: "all",
    })
  );
  const remoteMachine = await new Hither({
    url,
    token: remoteAgent.token,
  }).device(second.id);
  assert.equal(
    (await remoteMachine.read(sharedFile)).content,
    "shared without a visit",
    "The Connect screen connects a new agent with no visit to the machine"
  );
  await assert.rejects(
    async () => remoteMachine.write(join(directory, "remote.txt"), "no"),
    /device_operation_not_allowed/
  );
  assert.match(
    execFileSync(helperExecutable, ["sharing", "stop"], {
      env: { ...process.env, HITHER_STATE_DIR: second.state },
      encoding: "utf-8",
    }),
    /Remote approvals stopped/
  );
  await assert.rejects(
    async () => remoteMachine.read(sharedFile),
    /permission_required/,
    "Stopping at the machine ends what the account connected remotely"
  );
  const initialDashboard = await api("/dashboard?pane=devices");
  assert.ok(
    (await initialDashboard.text()).includes(first.id),
    "The initial dashboard response already contains the authorized snapshot"
  );
  const shared = join(directory, "shared");
  const blockedPath = join(shared, "private");
  const outside = join(directory, "outside");
  for (const path of [shared, blockedPath, outside]) {
    await mkdir(path, { recursive: true });
  }
  await writeFile(join(shared, "receipt.txt"), "one real task");
  await writeFile(join(blockedPath, "secret.txt"), "private");
  await symlink(outside, join(shared, "escape"));
  const token = await oauthAgent(url, cookie, "Muse");
  await checkSetupEmail(token.token);
  const other = await oauthAgent(url, cookie, "Poke");
  const terminalAgent = await oauthAgent(url, cookie, "Local Terminal consent");
  async function terminalApproval(answer, temporary = false) {
    const pending = await (
      await api(
        "/api/connect/request",
        { permissions: ["terminal"], temporary },
        201,
        {
          Authorization: `Bearer ${terminalAgent.token}`,
        }
      )
    ).json();
    const key = new URLSearchParams(
      new URL(pending.setupUrl).hash.slice(1)
    ).get("key");
    const view = await (
      await api("/api/connect/view", {}, 200, {
        Authorization: `Bearer ${key}`,
      })
    ).json();
    const prompt = await localApproval(
      "pair",
      view.code,
      first.state,
      "Allow this connection?",
      false,
      answer
    );
    assert.equal(
      prompt.answeredTerminal,
      !temporary,
      "Only lasting Terminal requests ask about full access"
    );
    const rows = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "node_modules/wrangler/bin/wrangler.js",
          "--config",
          "tests/support/wrangler.jsonc",
          "d1",
          "execute",
          "DB",
          "--local",
          "--persist-to",
          process.env.HITHER_TEST_STATE,
          "--command",
          `SELECT json_extract(permissions, '$.terminal') AS terminal FROM connections WHERE id='${pending.connectionId}'`,
          "--json",
        ],
        { encoding: "utf-8" }
      )
    );
    assert.equal(
      rows[0].results[0].terminal,
      answer === "yes" && !temporary ? "full" : "sandboxed"
    );
    assert.equal(
      (prompt.output.match(/wants to use this computer/g) ?? []).length,
      1,
      "Approval block appears only once"
    );
    return pending.connectionId;
  }
  const fullGrant = await terminalApproval("yes");
  const secretPath = join(first.state, "terminal-consent-proof.txt");
  await writeFile(secretPath, "local approval");
  const terminalClient = new Hither({ url, token: terminalAgent.token });
  assert.equal(
    (
      await (
        await terminalClient.device(first.id)
      ).exec(`cat ${shellQuote(secretPath)}`)
    ).stdout,
    "local approval"
  );
  await action("disconnect", { grantId: fullGrant });
  const sandboxedGrant = await terminalApproval("no");
  await action("disconnect", { grantId: sandboxedGrant });
  await terminalApproval("yes", true);
  console.log(
    "PASS: local Terminal yes grants full mode and executes outside the sandbox; no and temporary remain sandboxed"
  );
  const folder = await action("folder", {
    deviceId: first.id,
    name: "Shared",
    path: shared,
  });
  const blocked = await action("folder", {
    deviceId: first.id,
    name: "Private",
    path: blockedPath,
  });
  const permissions = {
    permissions: {
      read: "selected",
      write: "selected",
      terminal: "full",
      browser: true,
      mcp: true,
      desktop: false,
    },
    allow: [folder.id],
    block: [blocked.id],
    // The sandbox has its own test; this run must not depend on bubblewrap.
  };
  async function approve(credential, device, settings) {
    const pending = await (
      await api("/api/connect/request", {}, 201, {
        Authorization: `Bearer ${credential.token}`,
      })
    ).json();
    const key = new URLSearchParams(
      new URL(pending.setupUrl).hash.slice(1)
    ).get("key");
    const view = await (
      await api("/api/connect/view", {}, 200, {
        Authorization: `Bearer ${key}`,
      })
    ).json();
    await localApproval(
      "pair",
      view.code,
      device.state,
      "Allow this connection?"
    );
    // Access past the request is approved at the machine, as its window does,
    // for whole scopes; the dashboard then narrows them to chosen folders.
    // It could not add folders to a machine-approved "selected folders" grant.
    const scope = (value) => (value === "selected" ? "all" : value);
    const machineToken = JSON.parse(
      await readFile(join(device.state, "device.json"), "utf-8")
    ).token;
    const machine = { Authorization: `Bearer ${machineToken}` };
    const approved = (
      await (await api("/api/device/connections", {}, 200, machine)).json()
    ).connections.find((c) => c.grantId === pending.connectionId).permissions;
    await api(
      "/api/device/connections/permissions",
      {
        grantId: pending.connectionId,
        permissions: {
          ...settings.permissions,
          read: scope(settings.permissions.read),
          write: scope(settings.permissions.write),
        },
        expectedPermissions: approved,
      },
      200,
      machine
    );
    // The helper's own record follows, as its approval window writes it.
    await recordLocalApprovals(url, machineToken, device.state);
    await action("permissions", { grantId: pending.connectionId, ...settings });
    return { grantId: pending.connectionId };
  }
  const grant = await approve(token, first, permissions);
  const firstConfig = JSON.parse(
    await readFile(join(first.state, "device.json"), "utf-8")
  );
  const secondConfig = JSON.parse(
    await readFile(join(second.state, "device.json"), "utf-8")
  );
  const localPermissionInput = {
    expectedPermissions: permissions.permissions,
    grantId: grant.grantId,
    permissions: { ...permissions.permissions, desktop: true },
  };
  await api("/api/device/connections/permissions", localPermissionInput, 404, {
    Authorization: `Bearer ${secondConfig.token}`,
  });
  await api("/api/device/connections/permissions", localPermissionInput, 401, {
    Authorization: `Bearer ${token.token}`,
  });
  await api("/api/device/connections/permissions", localPermissionInput, 200, {
    Authorization: `Bearer ${firstConfig.token}`,
  });
  const localConnections = await (
    await api("/api/device/connections", {}, 200, {
      Authorization: `Bearer ${firstConfig.token}`,
    })
  ).json();
  assert.equal(
    localConnections.connections.find((c) => c.grantId === grant.grantId)
      .permissions.desktop,
    true
  );
  await api(
    "/api/device/connections/permissions",
    { ...localPermissionInput, permissions: permissions.permissions },
    409,
    { Authorization: `Bearer ${firstConfig.token}` }
  );
  const afterConflict = await (
    await api("/api/device/connections", {}, 200, {
      Authorization: `Bearer ${firstConfig.token}`,
    })
  ).json();
  assert.equal(
    afterConflict.connections.find((c) => c.grantId === grant.grantId)
      .permissions.desktop,
    true,
    "a stale dialog cannot overwrite a newer choice"
  );
  await api(
    "/api/device/connections/permissions",
    {
      grantId: grant.grantId,
      permissions: permissions.permissions,
      expectedPermissions: localPermissionInput.permissions,
    },
    200,
    { Authorization: `Bearer ${firstConfig.token}` }
  );
  await recordLocalApprovals(url, firstConfig.token, first.state);

  const widened = await api(
    "/api/console/permissions",
    {
      grantId: grant.grantId,
      ...permissions,
      permissions: { ...permissions.permissions, desktop: true },
    },
    403
  );
  assert.equal((await widened.json()).error, "local_approval_required");
  const afterAccountEdit = await (
    await api("/api/device/connections", {}, 200, {
      Authorization: `Bearer ${firstConfig.token}`,
    })
  ).json();
  assert.equal(
    afterAccountEdit.connections.find((c) => c.grantId === grant.grantId)
      .permissions.desktop,
    false,
    "the dashboard cannot widen past what the machine approved"
  );
  await approve(other, first, permissions);
  const connectionPage = await api(
    `/dashboard?pane=agents&item=${grant.grantId}`
  );
  assert.ok(
    (await connectionPage.text()).includes(`id="connection-${grant.grantId}"`),
    "a connection link opens its dashboard access card"
  );
  const roaming = await oauthAgent(url, cookie, "Roaming");
  const unmanagedState = join(directory, "device-unmanaged");
  await mkdir(unmanagedState);
  const roamingRequest = await (
    await api("/api/connect/request", {}, 201, {
      Authorization: `Bearer ${roaming.token}`,
    })
  ).json();
  const roamingView = await (
    await api("/api/connect/view", {}, 200, {
      Authorization: `Bearer ${new URLSearchParams(new URL(roamingRequest.setupUrl).hash.slice(1)).get("key")}`,
    })
  ).json();
  await localApproval(
    "pair",
    roamingView.code,
    unmanagedState,
    "Allow this connection?"
  );
  const unmanagedId = JSON.parse(
    await readFile(join(unmanagedState, "device.json"), "utf-8")
  ).deviceId;
  const listed = (await snapshot()).devices;
  assert.equal(
    listed.find((d) => d.id === unmanagedId)?.owned,
    false,
    "The dashboard lists a computer an account agent reached without enrollment, marked as not managed"
  );
  assert.deepEqual(
    listed
      .filter((d) => d.owned)
      .map((d) => d.id)
      .toSorted((a, b) => a.localeCompare(b)),
    [first.id, second.id].toSorted((a, b) => a.localeCompare(b)),
    "Only enrolled computers are managed by the account"
  );
  // A setup link from an agent the account signed in offers, beside the
  // approval, to let that account connect its other agents later: only up to
  // what was just approved, never for a temporary link, and changeable or
  // stoppable at the machine.
  const linked = await oauthAgent(url, cookie, "Linked");
  const setupView = async (agent, request) => {
    const created = await (
      await api("/api/connect/request", request, 201, {
        Authorization: `Bearer ${agent.token}`,
      })
    ).json();
    return await (
      await api("/api/connect/view", {}, 200, {
        Authorization: `Bearer ${new URLSearchParams(new URL(created.setupUrl).hash.slice(1)).get("key")}`,
      })
    ).json();
  };
  const linkedState = join(directory, "device-linked");
  await mkdir(linkedState);
  const linkedPairing = await localApproval(
    "pair",
    (await setupView(linked, { permissions: ["read"] })).code,
    linkedState,
    "Allow this connection?",
    false,
    "no",
    () => true
  );
  assert.equal(linkedPairing.shared.length, 2, linkedPairing.output);
  assert.match(linkedPairing.shared[0], /connect its other agents/);
  assert.match(linkedPairing.shared[1], /read anywhere/);
  assert.doesNotMatch(
    linkedPairing.output,
    /change anywhere|Share Terminal|Share the Hither browser|Share desktop/,
    "Nothing beyond the approved grant is offered"
  );
  assert.match(linkedPairing.output, /hither sharing/);
  const linkedMachine = await startDaemon(linkedState);
  const linkedDevice = (await snapshot()).devices.find(
    (d) => d.id === linkedMachine.id
  );
  assert.equal(linkedDevice.owned, true);
  assert.deepEqual(linkedDevice.sharing.permissions, {
    read: "all",
    write: "off",
    terminal: "off",
    browser: false,
    desktop: false,
    mcp: false,
  });
  const helperSays = (...args) =>
    execFileSync(helperExecutable, args, {
      env: { ...process.env, HITHER_STATE_DIR: linkedState },
      encoding: "utf-8",
    });
  assert.match(helperSays("sharing", "show"), /Files: read/);
  const linkedFile = join(directory, "linked.txt");
  await writeFile(linkedFile, "linked without a visit");
  const linkedRemote = await oauthAgent(
    url,
    cookie,
    "Linked friend",
    null,
    (html) => ({
      [`machine:${linkedMachine.id}`]: "on",
      [`revision:${linkedMachine.id}`]: new RegExp(
        `name="revision:${linkedMachine.id}" value="(\\d+)"`
      ).exec(html)[1],
      [`read:${linkedMachine.id}`]: "all",
    })
  );
  const linkedClient = await new Hither({
    url,
    token: linkedRemote.token,
  }).device(linkedMachine.id);
  assert.equal(
    (await linkedClient.read(linkedFile)).content,
    "linked without a visit"
  );
  assert.match(helperSays("sharing", "stop"), /Remote approvals stopped/);
  await assert.rejects(async () => linkedClient.read(linkedFile));
  const temporaryState = join(directory, "device-temporary");
  await mkdir(temporaryState);
  const temporaryPairing = await localApproval(
    "pair",
    (await setupView(linked, { temporary: true })).code,
    temporaryState,
    "Allow this connection?",
    false,
    "no",
    () => true
  );
  assert.deepEqual(
    temporaryPairing.shared,
    [],
    "A temporary link never offers sharing"
  );
  const temporaryId = JSON.parse(
    await readFile(join(temporaryState, "device.json"), "utf-8")
  ).deviceId;
  assert.equal(
    (await snapshot()).devices.find((d) => d.id === temporaryId)?.owned ??
      false,
    false
  );
  await approve(token, second, {
    permissions: {
      read: "all",
      write: "off",
      terminal: "off",
      browser: false,
      mcp: false,
      desktop: false,
    },
    allow: [],
    block: [],
  });
  const client = new Hither({ url, token: token.token });
  const computer = await client.device(first.id);
  assert.equal((await client.devices()).length, 2);
  assert.equal(
    (await computer.read(join(shared, "receipt.txt"))).content,
    "one real task"
  );
  await computer.write(join(shared, "edited.txt"), "allowed");
  await client.invoke(first.id, "files.write", {
    path: join(shared, "upload.bin"),
    content: "AQID",
    encoding: "base64",
  });
  assert.deepEqual(
    new Uint8Array(await readFile(join(shared, "upload.bin"))),
    new Uint8Array([1, 2, 3])
  );
  for (const path of [
    join(blockedPath, "secret.txt"),
    join(outside, "file"),
    join(shared, "escape", "file"),
  ]) {
    await assert.rejects(
      async () => computer.read(path),
      /folder_access_denied/
    );
  }
  await assert.rejects(
    async () => computer.write(join(outside, "write.txt"), "denied"),
    /folder_access_denied/
  );
  assert.equal(
    (await computer.exec("printf console-connected")).stdout,
    "console-connected"
  );
  for (const name of ["receipt.txt", "edited.txt"]) {
    await computer.read(join(shared, name));
  }
  // History shows which agent did what on which computer and how it ended,
  // never the paths, contents or command text behind it.
  const history = await (await api("/api/console/activity")).json();
  const onFirst = history.entries.filter((e) => e.device_id === first.id);
  for (const operation of ["files.read", "files.write", "shell.exec"]) {
    assert.ok(
      onFirst.some((e) => e.operation === operation),
      `history lists ${operation}`
    );
  }
  assert.ok(
    onFirst.some((e) => e.status === "folder_access_denied"),
    "refused calls stay visible on their own"
  );
  const historyText = JSON.stringify(history);
  for (const secret of [shared, "one real task", "console-connected"]) {
    assert.ok(!historyText.includes(secret), "history carries no call data");
  }
  const activityPage = await (await api("/dashboard?pane=activity")).text();
  // Hydration data also includes the folder settings. Inspect the rendered list.
  const list = /<ol aria-label="Activity summary"[\s\S]*?<\/ol>/.exec(
    activityPage
  )?.[0];
  assert.ok(list, "the summary renders on the Activity page");
  assert.match(list, /Muse/, "rows name the agent");
  assert.match(list, /×(?:<!-- -->)?2/, "adjacent successful reads fold");
  assert.ok(!list.includes(shared), "the timeline shows no paths");
  const exported = await computer.exportFile(join(shared, "receipt.txt"));
  const ready = await computer.waitBulk(exported.transferId);
  await action("permissions", {
    grantId: grant.grantId,
    ...permissions,
    block: [folder.id],
  });
  assert.equal((await fetch(ready.downloadUrl)).status, 403);
  await action("device", {
    deviceId: first.id,
    permissions: {
      read: "all",
      write: "off",
      terminal: "off",
      browser: false,
      mcp: false,
      desktop: false,
    },
  });
  await assert.rejects(
    async () => computer.exec("true"),
    /device_operation_not_allowed/
  );
  await action("disconnect", { grantId: grant.grantId });
  await assert.rejects(
    async () => computer.read(join(shared, "receipt.txt")),
    /permission_required/
  );
  await action("revoke-agent", { agentId: token.agentId });
  await assert.rejects(async () => client.devices(), /unauthorized/);
  const anonymous = await oauthAgent(url, "", "Anonymous OAuth agent");
  const guestClient = new Client({
    name: "Anonymous OAuth agent",
    version: "1",
  });
  try {
    await guestClient.connect(
      new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
        requestInit: {
          headers: { Authorization: `Bearer ${anonymous.token}` },
        },
      })
    );
    const empty = await guestClient.callTool({
      name: "devices",
      arguments: { action: "list" },
    });
    assert.deepEqual(
      JSON.parse(empty.content[0].text).devices,
      [],
      "Anonymous OAuth creates identity with zero computers"
    );
    const pendingResult = await guestClient.callTool({
      name: "devices",
      arguments: { action: "connect", durationSeconds: 3600 },
    });
    const pending = JSON.parse(pendingResult.content[0].text);
    const human = new URLSearchParams(
      new URL(pending.setupUrl).hash.slice(1)
    ).get("key");
    const view = await (
      await api("/api/connect/view", {}, 200, {
        Authorization: `Bearer ${human}`,
      })
    ).json();
    await localApproval(
      "pair",
      view.code,
      first.state,
      "Allow this connection?"
    );
    const previous = await (
      await api("/api/connect/view", {}, 200, {
        Authorization: `Bearer ${human}`,
      })
    ).json();
    const remote = new Hither({ url, token: anonymous.token });
    assert.equal(
      (await (await remote.device(first.id)).read(join(shared, "receipt.txt")))
        .content,
      "one real task"
    );
    const claimedTool = await guestClient.callTool({
      name: "devices",
      arguments: { action: "save_to_account" },
    });
    assert.ok(!claimedTool.isError, JSON.stringify(claimedTool));
    const link = JSON.parse(claimedTool.content[0].text);
    const key = new URLSearchParams(new URL(link.claimUrl).hash.slice(1)).get(
      "key"
    );
    const identity = await (
      await api("/api/agent-claims/view", {}, 200, {
        Authorization: `Bearer ${key}`,
      })
    ).json();
    const existing = await oauthAgent(
      url,
      cookie,
      "Anonymous OAuth agent",
      anonymous.clientId
    );
    assert.notEqual(existing.agentId, identity.agentId);
    await api("/api/agent-claims/confirm", { key });
    await api("/api/agent-claims/confirm", { key }, 410);
    const current = await (
      await api("/api/connect/view", {}, 200, {
        Authorization: `Bearer ${human}`,
      })
    ).json();
    assert.deepEqual(
      current,
      previous,
      "Claim keeps the same connection, expiry and permissions"
    );
    assert.equal(
      (await (await remote.device(first.id)).read(join(shared, "receipt.txt")))
        .content,
      "one real task",
      "The original agent token works after claiming"
    );
    const extension = await guestClient.callTool({
      name: "devices",
      arguments: { action: "extend", connectionId: pending.connectionId },
    });
    assert.ok(!extension.isError, JSON.stringify(extension));
    await localApproval(
      "extend",
      pending.connectionId,
      first.state,
      "Allow lasting access?"
    );
    const lasting = await (
      await api("/api/connect/view", {}, 200, {
        Authorization: `Bearer ${human}`,
      })
    ).json();
    assert.equal(
      lasting.expiresAt,
      null,
      "Local CLI decision makes the same connection lasting"
    );
    assert.deepEqual(
      lasting.permissions,
      current.permissions,
      "Extension preserves permissions"
    );
    const reauthorized = await oauthAgent(
      url,
      cookie,
      "Anonymous OAuth agent",
      anonymous.clientId
    );
    assert.equal(
      reauthorized.agentId,
      existing.agentId,
      "A duplicate account/client mapping keeps its original identity"
    );
    assert.ok(
      (await snapshot()).agents.some((a) => a.id === identity.agentId),
      "Both account identities remain visible"
    );
    const refreshed = await fetch(`${url}/api/auth/oauth2/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: anonymous.refreshToken,
        client_id: anonymous.clientId,
        resource: `${url}/mcp`,
      }),
    });
    assert.equal(
      refreshed.status,
      200,
      "Anonymous refresh credentials continue after claim"
    );
  } finally {
    await guestClient.close();
  }
  console.log(
    "PASS: real password signup/login, protected dashboard/download, local daemon enrollment, dashboard listing of computers reached only by an account agent, computer enrollment without agent claiming with the saved service URL and original credential, OAuth identity and anonymous OAuth local approval/claim without permission changes, retained duplicate identities, two agents/two devices, folder read/write/transfer restrictions, terminal, permission invalidation of R2 links, device limits, disconnect and credential revocation"
  );
} finally {
  for (const child of children) {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
  }
  await rm(directory, { recursive: true, force: true });
}

async function checkSetupEmail(token) {
  const client = new Client({ name: "Setup email test", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      })
    );
    const pendingReply = await client.callTool({
      name: "devices",
      arguments: { action: "connect" },
    });
    assert.ok(
      !pendingReply.isError,
      "An account MCP agent can request a computer"
    );
    const pending = JSON.parse(pendingReply.content[0].text);
    assert.equal(
      pending.email.defaultRecipient,
      email,
      "The setup offer uses the signed-in account email"
    );
    const sentReply = await client.callTool({
      name: "devices",
      arguments: { action: "email", setupUrl: pending.setupUrl },
    });
    assert.ok(
      !sentReply.isError,
      "An account MCP agent can email its setup link"
    );
    const sent = JSON.parse(sentReply.content[0].text);
    assert.equal(sent.recipient, email);
    const captured = await (
      await fetch(`${url}/__test/setup-emails`, {
        headers: {
          Authorization: `Bearer ${process.env.HITHER_TEST_EMAIL_CAPTURE_TOKEN}`,
        },
      })
    ).json();
    const message = captured.find(
      (item) =>
        item.to === email &&
        item.subject.startsWith("Connect your computer to ")
    );
    assert.ok(message, "The email binding receives the account setup message");
    assert.equal(message.from, "Hither <connect@device.hither.dev>");
    const link = message.text.match(/https?:\/\/[^\s]+\/setup#key=[^\s]+/)[0];
    assert.equal(
      link,
      pending.setupUrl,
      "The captured message contains this connection's setup URL"
    );
    const key = new URLSearchParams(new URL(link).hash.slice(1)).get("key");
    const view = await (
      await api("/api/connect/view", {}, 200, {
        Authorization: `Bearer ${key}`,
      })
    ).json();
    assert.equal(
      view.requestId,
      pending.connectionId,
      "The emailed link opens the requested setup view"
    );
    assert.ok(
      !message.text.includes(view.code),
      "The email never contains the pairing code"
    );
    await api("/api/connect/cancel", {}, 200, {
      Authorization: `Bearer ${key}`,
    });
    console.log(
      "PASS: account OAuth MCP requests a computer, offers the account email, sends through the email binding and opens the captured setup link"
    );
  } finally {
    await client.close();
  }
}
