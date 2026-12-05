import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { test } from "vite-plus/test";

import { agentFixture } from "../support/agent-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

test("pairing cancellation, duplicate-approval races, and active uniqueness", async () => {
  const fixture = await workerFixture();
  const { db, env } = fixture;
  env.DEVICES = {
    getByName: () => ({
      revokeSessions: async () => {},
      connected: async () => false,
    }),
  };
  const { api, anonymous, connect } = agentFixture(fixture);
  try {
    const agent = await anonymous();
    const pending = await connect(agent.token);
    const originalBatch = env.DB.batch;
    let intercept = true;
    env.DB.batch = async (statements) => {
      if (intercept) {
        intercept = false;
        assert.equal(
          (await api("/api/connect/cancel", pending.human)).status,
          200
        );
      }
      return await originalBatch(statements);
    };
    const cancelled = await api("/api/devices/register", null, {
      code: pending.code,
      name: "Race",
      deviceToken: randomBytes(32).toString("hex"),
    });
    assert.equal(
      cancelled.status,
      409,
      "Approval must recheck cancellation in its atomic activation write"
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM devices").get().n,
      0,
      "A cancelled new-computer claim leaves no orphan helper credential"
    );
    const edited = await connect(agent.token);
    let editFirst = true;
    env.DB.batch = async (statements) => {
      if (editFirst) {
        editFirst = false;
        const saved = await api("/api/connect/permissions", edited.human, {
          read: "off",
          write: "off",
          terminal: "off",
          browser: false,
          mcp: false,
          desktop: false,
        });
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
      }
      return await originalBatch(statements);
    };
    const stale = await api("/api/devices/register", null, {
      code: edited.code,
      name: "Stale",
      deviceToken: randomBytes(32).toString("hex"),
    });
    assert.equal(
      stale.status,
      409,
      "Approval must not activate permissions the setup page has replaced"
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM devices").get().n,
      0,
      "A permission edit during a new-computer claim leaves no orphan helper credential"
    );
    await api("/api/connect/cancel", edited.human);
    env.DB.batch = originalBatch;
    const second = await connect(agent.token);
    const deviceToken = randomBytes(32).toString("hex");
    const duplicate = await Promise.all([
      api("/api/devices/register", null, {
        code: second.code,
        name: "One",
        deviceToken,
      }),
      api("/api/devices/register", null, {
        code: second.code,
        name: "Two",
        deviceToken: randomBytes(32).toString("hex"),
      }),
    ]);
    assert.equal(
      duplicate.filter((r) => r.status === 201).length,
      1,
      "Only one concurrent approval may consume the code"
    );
    assert.equal(db.prepare("SELECT count(*) n FROM devices").get().n, 1);
    const next = await connect(agent.token);
    assert.equal(
      (await api("/api/devices/grant", deviceToken, { code: next.code }))
        .status,
      409,
      "An active connection cannot be replaced"
    );
    await api("/api/connect/cancel", second.human);
    assert.equal(
      (await api("/api/devices/grant", deviceToken, { code: next.code }))
        .status,
      201,
      "Fresh local approval creates a different row without reviving the revoked one"
    );
    assert.equal(
      db
        .prepare("SELECT ended_reason FROM connections WHERE id=?")
        .get(second.connectionId).ended_reason,
      "revoked"
    );
    db.prepare(
      "UPDATE connections SET access_expires_at=1,extension_requested_at=1 WHERE id=?"
    ).run(next.connectionId);
    const fresh = await connect(agent.token);
    assert.equal(
      (await api("/api/devices/grant", deviceToken, { code: fresh.code }))
        .status,
      201,
      "Fresh approval expires only the previous authority for this agent and computer"
    );
    assert.equal(
      db
        .prepare("SELECT ended_reason FROM connections WHERE id=?")
        .get(next.connectionId).ended_reason,
      "expired"
    );
    assert.equal(
      db
        .prepare("SELECT extension_requested_at FROM connections WHERE id=?")
        .get(next.connectionId).extension_requested_at,
      null,
      "Replacing expired access clears the old extension request"
    );
    const racingAgent = await anonymous();
    const racing = await connect(racingAgent.token);
    const batch = env.DB.batch.bind(env.DB);
    let approveBeforeCancel = true;
    env.DB.batch = async (statements) => {
      if (approveBeforeCancel) {
        approveBeforeCancel = false;
        const approved = await api("/api/devices/grant", deviceToken, {
          code: racing.code,
        });
        assert.equal(
          approved.status,
          201,
          "approval wins after cancel reads pending but before it writes"
        );
      }
      return await batch(statements);
    };
    try {
      assert.equal(
        (await api("/api/connect/cancel", racing.human)).status,
        200
      );
      assert.equal(
        db
          .prepare("SELECT ended_reason FROM connections WHERE id=?")
          .get(racing.connectionId).ended_reason,
        "revoked",
        "a cancel racing successful approval chooses the end reason from its recorded approval"
      );
    } finally {
      env.DB.batch = batch;
    }
    const expiredPending = await connect(racingAgent.token);
    db.prepare(
      "UPDATE connections SET status='ended',ended_reason='expired',setup_expires_at=1,ended_at=1 WHERE id=?"
    ).run(expiredPending.connectionId);
    assert.equal(
      db
        .prepare("SELECT approved_at FROM connections WHERE id=?")
        .get(expiredPending.connectionId).approved_at,
      null,
      "the expired pending request was never approved"
    );
    assert.equal(
      (await api("/api/connect/cancel", expiredPending.human)).status,
      200
    );
    assert.equal(
      db
        .prepare("SELECT ended_reason FROM connections WHERE id=?")
        .get(expiredPending.connectionId).ended_reason,
      "cancelled",
      "cancelling an expired pending request records cancellation rather than revocation"
    );
  } finally {
    db.close();
  }
});
