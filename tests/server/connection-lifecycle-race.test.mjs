import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";

import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { test } from "vite-plus/test";

import { bundleTest, virtualEntry } from "../support/rolldown.mjs";

test("connection lifecycle race", async () => {
  const built = await bundleTest(
    {
      ...virtualEntry(
        `import {confirmAgentClaim} from './src/server/agents/claim';import {requestComputer} from './src/server/connections/connect';import {decideExtension,requestExtension} from './src/server/connections/extensions';import {cleanupIdentities} from './src/server/agents/lifecycle';export default {async fetch(request,env){env.DEVICES={getByName:()=>({notifyExtensions:async()=>{},connectionExtended:async()=>{}})};const data=await request.json();try {let result;if(data.action==='connect'){result=await requestComputer(env,{agentId:data.user},'https://fixture.test',{});}else if(data.action==='decide'){result=await decideExtension(env,'device',data.input);}else if(data.action==='request'){result=await requestExtension(env,{agentId:data.user},data.input);}else if(data.action==='claim'){return await confirmAgentClaim(new Request('https://fixture.test/api/agent-claims/confirm',{method:'POST',headers:{Origin:'https://fixture.test'},body:JSON.stringify({key:'idle-claim'})}),env,'owner');}else {await cleanupIdentities(env);result={};}return Response.json(result);}catch(e){return Response.json({error:e.message},{status:e.status||500});}}}`,
        process.cwd(),
        [
          {
            // Lets the test move the clock that extension requests and decisions read.
            name: "extension-clock",
            async load(id) {
              if (id.endsWith("server/connections/extensions.ts")) {
                return {
                  code: (await readFile(id, "utf-8")).replace(
                    "CAST(unixepoch('subsec')*1000 AS INTEGER)",
                    "(SELECT now FROM test_clock)"
                  ),
                  moduleType: "ts",
                };
              }
            },
          },
        ]
      ),
      external: ["cloudflare:workers"],
      platform: "node",
    },
    {
      format: "es",
      codeSplitting: false,
    },
    false
  );
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: built.output[0].code,
      compatibilityDate: "2026-09-28",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: { DB: "races" },
    })
  );
  const call = async (data) =>
    await runtime.dispatchFetch("https://fixture.test", {
      method: "POST",
      body: JSON.stringify(data),
    });
  try {
    const db = await runtime.getD1Database("DB");
    for (const file of (await readdir("migrations"))
      .filter((f) => f.endsWith(".sql"))
      .toSorted()) {
      await db.exec(
        (await readFile(`migrations/${file}`, "utf-8"))
          .replaceAll(/^--.*$/gm, "")
          .replaceAll("\n", " ")
      );
    }
    const now = Date.now();
    await db.exec(
      `CREATE TABLE test_clock(now INTEGER NOT NULL); INSERT INTO test_clock VALUES(${now});`
    );
    const advanceTo = async (time) =>
      await db.prepare("UPDATE test_clock SET now=?").bind(time).run();
    await db.exec(
      `INSERT INTO auth_user(id,name,email,createdAt,updatedAt) VALUES('owner','Owner','owner@example.test',${now},${now}); INSERT INTO devices(id,name,token_hash,protocol) VALUES('device','Computer','device-secret',6);`
    );
    async function identity(
      id,
      kind = "anonymous_oauth",
      created = Date.now()
    ) {
      await db.exec(
        `INSERT INTO agents(id,kind,name,account_id,created_at,idle_since) VALUES('${id}','${kind}','Agent',${kind === "account" ? "'owner'" : "NULL"},${created},${created});`
      );
    }
    await identity("anon");
    const admission = await Promise.all(
      Array.from(
        { length: 12 },
        async () => await call({ action: "connect", user: "anon" })
      )
    );
    assert.equal(
      admission.filter((r) => r.status === 200).length,
      5,
      "Concurrent D1 admission accepts exactly five pending connections"
    );
    await db.exec(
      "UPDATE connections SET status='ended',ended_reason='cancelled',ended_at=unixepoch('subsec')*1000 WHERE agent_id='anon'; UPDATE agents SET connections_today=19 WHERE id='anon';"
    );
    const daily = await Promise.all(
      Array.from(
        { length: 5 },
        async () => await call({ action: "connect", user: "anon" })
      )
    );
    assert.equal(
      daily.filter((r) => r.status === 200).length,
      1,
      "Concurrent daily admission cannot exceed twenty creations"
    );
    await identity("flood");
    await identity("bystander");
    await db
      .prepare(
        "INSERT INTO connection_request_limits(key,count,expires_at) VALUES(?,470,?) ON CONFLICT(key) DO UPDATE SET count=470"
      )
      .bind(`connect:${Math.floor(now / 3_600_000)}:global`, now + 7_200_000)
      .run();
    const flood = await Promise.all(
      Array.from(
        { length: 40 },
        async () => await call({ action: "connect", user: "flood" })
      )
    );
    assert.equal(
      flood.filter((r) => r.status === 200).length,
      5,
      "A flooding anonymous agent still gets only its five live connections"
    );
    const bystander = await call({ action: "connect", user: "bystander" });
    assert.equal(
      bystander.status,
      200,
      "One anonymous agent cannot spend the global connect budget"
    );
    await identity("account", "account");
    async function connection(
      id,
      status = "active",
      reason = "NULL",
      expiry = Date.now() - 1000
    ) {
      await db.exec(
        `INSERT INTO connections(id,agent_id,device_id,status,ended_reason,created_at,approved_at,ended_at,access_expires_at,requested_permissions,permissions) VALUES('${id}','account','device','${status}',${reason},${now},${now},${status === "ended" ? expiry : "NULL"},${expiry},'{"read": "all", "write": "off", "terminal": "off", "browser": false, "mcp": false, "desktop": false}','{"read": "all", "write": "off", "terminal": "off", "browser": false, "mcp": false, "desktop": false}');`
      );
    }
    const id = crypto.randomUUID();
    await connection(id);
    const requested = await call({
      action: "request",
      user: "account",
      input: { connectionId: id },
    });
    assert.equal(requested.status, 200, await requested.clone().text());
    const { requestedAt } = await requested.json();
    const repeated = await call({
      action: "request",
      user: "account",
      input: { connectionId: id },
    });
    assert.equal(
      (await repeated.json()).requestedAt,
      requestedAt,
      "Repeated requests coalesce"
    );
    const decisions = await Promise.all(
      ["allow", "deny"].map(async (decision) =>
        call({
          action: "decide",
          input: { connectionId: id, decision, requestedAt },
        })
      )
    );
    assert.equal(
      decisions.filter((r) => r.status === 200).length,
      1,
      "Only one concurrent decision consumes the request"
    );
    await db
      .prepare(
        "UPDATE connections SET status='ended', ended_reason='revoked', ended_at=? WHERE id=?"
      )
      .bind(now, id)
      .run();
    const cooldownId = crypto.randomUUID();
    await connection(cooldownId);
    const ask = async () =>
      await call({
        action: "request",
        user: "account",
        input: { connectionId: cooldownId },
      });
    const firstRequest = await (await ask()).json();
    await advanceTo(now + 15 * 60_000);
    assert.equal(
      (await (await ask()).json()).requestedAt,
      firstRequest.requestedAt,
      "A request still waiting after fifteen minutes coalesces"
    );
    assert.equal(
      (
        await call({
          action: "decide",
          input: {
            connectionId: cooldownId,
            decision: "deny",
            requestedAt: firstRequest.requestedAt,
          },
        })
      ).status,
      200,
      "The owner can deny a request after fifteen minutes"
    );
    assert.equal(
      (await ask()).status,
      429,
      "A delayed decision starts a fresh ten-minute cooldown"
    );
    await advanceTo(now + 25 * 60_000 - 1);
    assert.equal(
      (await ask()).status,
      429,
      "Requests are refused until ten minutes after the decision"
    );
    await advanceTo(now + 25 * 60_000);
    assert.equal(
      (await ask()).status,
      200,
      "Requests resume exactly ten minutes after the decision"
    );
    await advanceTo(now);
    const expired = crypto.randomUUID();
    await db.exec(
      `UPDATE connections SET status='ended',ended_reason='revoked',ended_at=${now} WHERE agent_id='account';`
    );
    await connection(expired, "ended", "'expired'");
    assert.equal(
      (
        await call({
          action: "decide",
          input: { connectionId: expired, decision: "allow" },
        })
      ).status,
      200,
      "Previously active expired row extends on the same authority during grace"
    );
    const row = await db
      .prepare("SELECT * FROM connections WHERE id=?")
      .bind(expired)
      .first();
    assert.equal(row.access_expires_at, null);
    assert.ok(
      row.extension_cooldown_started_at >= now,
      "Allow records the decision time in the cooldown column"
    );
    assert.deepEqual(
      JSON.parse(row.permissions),
      {
        read: "all",
        write: "off",
        terminal: "off",
        browser: false,
        mcp: false,
        desktop: false,
      },
      "Extension preserves permissions"
    );
    await db.exec(
      `UPDATE connections SET status='ended',ended_reason='revoked',ended_at=${now},access_expires_at=${now - 1000} WHERE id='${expired}';`
    );
    assert.equal(
      (
        await call({
          action: "decide",
          input: { connectionId: expired, decision: "allow" },
        })
      ).status,
      409,
      "Revocation during grace is final"
    );
    await identity("idle", "anonymous_oauth", now - 8 * 86_400_000);
    const cleanup = await Promise.all([
      call({ action: "cleanup" }),
      call({ action: "connect", user: "idle" }),
    ]);
    assert.ok(
      cleanup[1].status !== 200,
      "Connect cannot revive an idle identity racing cleanup"
    );
    assert.equal(
      await db.prepare("SELECT id FROM agents WHERE id='idle'").first(),
      null,
      "Cleanup deletes idle anonymous OAuth identities"
    );
    const hash = (value) => createHash("sha256").update(value).digest("hex");
    await identity("idle-race", "anonymous_oauth", now - 8 * 86_400_000);
    await db.exec(
      `UPDATE agents SET claim_hash='${hash("idle-claim")}',claim_expires_at=${now + 600_000} WHERE id='idle-race';`
    );
    const closing = await Promise.all([
      call({ action: "cleanup" }),
      call({ action: "claim" }),
    ]);
    assert.equal(
      closing[1].status,
      410,
      "Cleanup versus claim cannot recover an idle identity"
    );
    const raceId = crypto.randomUUID();
    await connection(raceId);
    await Promise.all([
      call({
        action: "decide",
        input: { connectionId: raceId, decision: "allow" },
      }),
      db
        .prepare(
          "UPDATE connections SET status='ended',ended_reason='expired',ended_at=access_expires_at WHERE id=? AND access_expires_at<=unixepoch('subsec')*1000 AND status='active'"
        )
        .bind(raceId)
        .run(),
    ]);
    const winner = await db
      .prepare("SELECT status,access_expires_at FROM connections WHERE id=?")
      .bind(raceId)
      .first();
    assert.equal(
      winner.status,
      "active",
      "Expiry sweep versus extension retains extended active row"
    );
    assert.equal(winner.access_expires_at, null);
    await db.exec(
      `UPDATE connections SET status='ended',ended_reason='expired',ended_at=${now - 1000},access_expires_at=${now - 1000} WHERE id='${raceId}';`
    );
    await Promise.all([
      call({
        action: "decide",
        input: { connectionId: raceId, decision: "allow" },
      }),
      db
        .prepare(
          "UPDATE connections SET status='ended',ended_reason='revoked',ended_at=? WHERE id=? AND (status!='ended' OR ended_reason='expired')"
        )
        .bind(now, raceId)
        .run(),
    ]);
    assert.equal(
      (
        await db
          .prepare("SELECT ended_reason FROM connections WHERE id=?")
          .bind(raceId)
          .first()
      ).ended_reason,
      "revoked",
      "Revoke wins during grace even when Allow races it"
    );
    console.log(
      "PASS: real D1 concurrent five-connection and daily cap admission, coalescing, decision-based cooldown, single-use decisions, expired-row grace, unchanged permissions, final revocation and cleanup/connect exclusion"
    );
  } finally {
    await runtime.dispose();
  }
});
