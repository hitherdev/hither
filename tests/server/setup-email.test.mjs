import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { test } from "vite-plus/test";

import { bundleTest, virtualEntry } from "../support/rolldown.mjs";

test("setup email", async () => {
  const built = await bundleTest(
    {
      ...virtualEntry(
        `
import { connectionView } from "./src/server/connections/connect";
import { setupEmailAccount, setupEmailOffer, sendSetupEmail, limitSetupEmail } from "./src/server/connections/setup-email";
export default { async fetch(request, env) {
 const input = await request.json();
 const captured = [];
 try {
  if (input.view) return connectionView(new Request("https://hither.test/api/connect/view", {headers:{Authorization:"Bearer "+input.view}}),env);
  if (input.offer) return Response.json(setupEmailOffer(await setupEmailAccount(env, input.actor).get()));
  if (input.limit) {
   await limitSetupEmail(env, input.connection, input.agent, input.recipient);
   return Response.json({ok:true});
  }
  const result = await sendSetupEmail({...env, EMAIL: input.unavailable ? undefined : {send: async (message) => {if (input.fail) throw new Error("synthetic sending failure"); captured.push(message);}}}, input.actor, "https://hither.test", input.input);
  return Response.json({result,captured});
 } catch(error) { return Response.json({error:error.message},{status:error.status ?? 500}); }
}};
`,
        process.cwd()
      ),
      platform: "node",
      external: ["cloudflare:workers"],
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
      d1Databases: { DB: "setup-email" },
      bindings: { SETUP_EMAIL_FROM: "Hither <connect@device.hither.dev>" },
    })
  );
  try {
    const db = await runtime.getD1Database("DB");
    for (const file of (await readdir("migrations"))
      .filter((f) => f.endsWith(".sql"))
      .toSorted()) {
      const sql = await readFile(`migrations/${file}`, "utf-8");
      for (const statement of sql.split("--> statement-breakpoint")) {
        if (statement.trim()) {
          await db.exec(
            statement.replaceAll(/^--.*$/gm, "").replaceAll("\n", " ")
          );
        }
      }
    }
    const call = async (data) => {
      const response = await runtime.dispatchFetch("https://hither.test/test", {
        method: "POST",
        body: JSON.stringify(data),
      });
      return { status: response.status, ...(await response.json()) };
    };

    await db.exec(
      "INSERT INTO auth_user(id,name,email,createdAt,updatedAt) VALUES ('owner','Owner','owner@example.test',0,0); INSERT INTO agents(id,account_id,kind,name,created_at) VALUES ('agent','owner','account','<Requester>',0);"
    );
    const actor = { agentId: "agent" };
    assert.equal(
      (await call({ offer: true, actor })).email.defaultRecipient,
      "owner@example.test",
      "Account agents receive their default email offer"
    );
    const key = "synthetic-private-key";
    const { createHash } = await import("node:crypto");
    const digest = (value) => createHash("sha256").update(value).digest("hex");
    await db
      .prepare(
        `INSERT INTO connections(id,agent_id,status,created_at,setup_expires_at,setup_key_hash,requested_permissions,permissions) VALUES ('request','agent','pending',0,?,?,'{"read": "off", "write": "off", "terminal": "off", "browser": false, "mcp": false}','{"read": "off", "write": "off", "terminal": "off", "browser": false, "mcp": false}')`
      )
      .bind(Date.now() + 600_000, digest(key))
      .run();
    const input = { setupUrl: `https://untrusted.test/setup#key=${key}` };
    const view = await call({ view: key });
    assert.equal(
      view.requestId,
      "request",
      "The emailed key opens the setup view"
    );
    assert.equal(
      (await call({ actor, input, unavailable: true })).status,
      503,
      "Missing email binding is unavailable"
    );

    await db.exec("UPDATE agents SET revoked_at=1 WHERE id='agent'");
    assert.equal(
      (await call({ actor, input })).status,
      403,
      "Revoked account identities cannot send"
    );
    assert.deepEqual(
      await call({ offer: true, actor }),
      { status: 200 },
      "Revoked account identities receive no email offer"
    );
    await db.exec(
      "UPDATE agents SET revoked_at=NULL,expires_at=1 WHERE id='agent'"
    );
    assert.equal(
      (await call({ actor, input })).status,
      403,
      "Expired account identities cannot send"
    );
    assert.deepEqual(
      await call({ offer: true, actor }),
      { status: 200 },
      "Expired account identities receive no email offer"
    );
    await db.exec("UPDATE agents SET expires_at=NULL WHERE id='agent'");
    const sent = await call({ actor, input });
    assert.equal(
      sent.status,
      200,
      "Account agents can send their pending link"
    );
    assert.equal(
      sent.result.recipient,
      "owner@example.test",
      "Default recipient is the account email"
    );
    assert.equal(
      sent.captured[0].from,
      "Hither <connect@device.hither.dev>",
      "The binding receives the setup sender"
    );
    assert.ok(
      sent.captured[0].text.includes(`https://hither.test/setup#key=${key}`),
      "The server rebuilds the setup URL"
    );
    assert.ok(
      !sent.captured[0].text.includes("untrusted.test"),
      "The supplied origin is never emailed"
    );
    assert.ok(
      sent.captured[0].html.includes("&lt;Requester&gt;"),
      "Requester names are escaped in HTML"
    );
    assert.doesNotMatch(
      sent.captured[0].html,
      /<Requester>/,
      "The agent name cannot introduce HTML"
    );
    const setupLink = `https://hither.test/setup#key=${key}`;
    assert.ok(
      sent.captured[0].html.includes(`href="${setupLink}" style=`) &&
        sent.captured[0].html.includes(`>${setupLink}</a>`),
      "The button and visible fallback use the same rebuilt link"
    );
    assert.ok(
      !sent.captured[0].text.includes(
        digest(`pair:${key}`).slice(0, 12).toUpperCase()
      ),
      "The pairing code is never emailed"
    );
    const custom = await call({
      actor,
      input: { ...input, email: "Custom@example.test" },
    });
    assert.equal(
      custom.captured[0].to,
      "custom@example.test",
      "Custom recipients are normalized"
    );
    assert.equal(
      (await call({ actor, input })).status,
      200,
      "A third send is admitted"
    );
    assert.equal(
      (await call({ actor, input })).status,
      429,
      "The fourth send is refused"
    );
    await db.exec(
      "INSERT INTO agents(id,account_id,kind,name,created_at) VALUES ('other','owner','account','Other',0);"
    );
    await db
      .prepare("UPDATE connections SET agent_id='other' WHERE id='request'")
      .run();
    assert.equal(
      (await call({ actor, input })).status,
      404,
      "Another agent's valid setup key is refused"
    );
    await db
      .prepare("UPDATE connections SET agent_id='agent' WHERE id='request'")
      .run();
    await db
      .prepare(
        "UPDATE connections SET status='ended',ended_at=1,ended_reason='cancelled' WHERE id='request'"
      )
      .run();
    assert.equal(
      (await call({ actor, input })).status,
      404,
      "Cancelled links are refused"
    );
    await db
      .prepare(
        "UPDATE connections SET status='pending',ended_at=NULL,ended_reason=NULL,setup_expires_at=0 WHERE id='request'"
      )
      .run();
    assert.equal(
      (await call({ actor, input })).status,
      404,
      "Expired links are refused"
    );
    assert.equal(
      (
        await call({
          actor,
          input: { setupUrl: "https://hither.test/setup#key=other" },
        })
      ).status,
      404,
      "Other keys are refused"
    );
    await db.exec(
      "UPDATE agents SET kind='anonymous_oauth',account_id=NULL WHERE id='agent'"
    );
    assert.equal(
      (await call({ actor, input })).status,
      403,
      "Anonymous agents cannot email setup links"
    );
    const race = await Promise.all(
      Array.from({ length: 20 }, async () =>
        call({
          limit: true,
          connection: "one",
          agent: "one",
          recipient: "race@example.test",
        })
      )
    );
    assert.equal(
      race.filter((r) => r.status === 200).length,
      3,
      "Concurrent sends never exceed the three-request cap"
    );
    assert.ok(
      race
        .filter((r) => r.status !== 200)
        .every((r) => r.status === 429 && r.error === "setup_email_limited"),
      "Over-cap races return the stable limit error"
    );
    const recipientRace = await Promise.all(
      Array.from({ length: 20 }, async (_, i) =>
        call({
          limit: true,
          connection: `r${i}`,
          agent: `a${i}`,
          recipient: "Recipient@example.test",
        })
      )
    );
    assert.equal(
      recipientRace.filter((r) => r.status === 200).length,
      5,
      "Concurrent recipient sends never exceed the daily cap"
    );
    const agentRace = await Promise.all(
      Array.from({ length: 20 }, async (_, i) =>
        call({
          limit: true,
          connection: `b${i}`,
          agent: "shared",
          recipient: `b${i}@example.test`,
        })
      )
    );
    assert.equal(
      agentRace.filter((r) => r.status === 200).length,
      10,
      "Concurrent agent sends never exceed the hourly cap"
    );
    const hour = Math.floor(Date.now() / 3_600_000);
    await db
      .prepare("UPDATE connection_request_limits SET count=499 WHERE key=?")
      .bind(`setup-email:global:${hour}`)
      .run();
    const globalRace = await Promise.all(
      Array.from({ length: 10 }, async (_, i) =>
        call({
          limit: true,
          connection: `g${i}`,
          agent: `g${i}`,
          recipient: `g${i}@example.test`,
        })
      )
    );
    assert.equal(
      globalRace.filter((r) => r.status === 200).length,
      1,
      "Concurrent global sends never exceed the hourly cap"
    );
    const keys = await db
      .prepare("SELECT key FROM connection_request_limits")
      .all();
    assert.ok(
      keys.results.every((r) => !r.key.includes("@")),
      "Limit storage never contains plaintext addresses"
    );
    console.log(
      "PASS: captured setup emails, default/custom recipient, escaped identity, private links, invalid state and atomic setup email caps under concurrent request, agent, recipient and global admission"
    );
  } finally {
    await runtime.dispose();
  }
});
