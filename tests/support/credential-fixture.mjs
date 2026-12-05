import { randomUUID, createHash } from "node:crypto";

import { Hither } from "../../dist/sdk/index.js";
import { oauthTokenFixture } from "./oauth-token-fixture.mjs";

function fixtureAgent(db, namespace, name) {
  const label = `${namespace}:${name}`;
  const existing = db.prepare("SELECT id FROM agents WHERE name=?").get(label);
  if (existing) {
    return existing.id;
  }
  const id = randomUUID();
  db.prepare(
    "INSERT INTO agents(id,kind,name,created_at) VALUES(?,'anonymous_oauth',?,?)"
  ).run(id, label, Date.now());
  return id;
}
export function credentialFixture(db, fetch, origin, namespace) {
  const defaults = new Map();
  function agent(name) {
    const agentId = fixtureAgent(db, namespace, name);
    const credential = oauthTokenFixture(db, agentId, undefined, origin);
    if (!defaults.has(name)) {
      defaults.set(name, credential);
    }
    return credential;
  }
  return {
    agent,
    client(name) {
      return new Hither({
        url: origin,
        fetch,
        token: (defaults.get(name) ?? agent(name)).token,
      });
    },
  };
}
export function pairingFixture(db, namespace, name) {
  const agentId = fixtureAgent(db, namespace, name);
  const code = randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
  db.prepare(
    "INSERT INTO connections(id,agent_id,status,created_at,setup_expires_at,access_expires_at,pairing_code_hash,requested_permissions,permissions) VALUES(?,?,'pending',?,?,?,?,?,?)"
  ).run(
    randomUUID(),
    agentId,
    Date.now(),
    Date.now() + 600_000,
    Date.now() + 86_400_000,
    createHash("sha256").update(code).digest("hex"),
    JSON.stringify(defaultPermissions),
    JSON.stringify(defaultPermissions)
  );
  return { code };
}

export const defaultPermissions = {
  read: "all",
  write: "all",
  terminal: "sandboxed",
  browser: true,
  mcp: false,
  desktop: false,
};
