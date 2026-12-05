import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

export async function checkDirectory(origin, token, request = fetch) {
  const mcp = `${origin}/mcp`;
  const response = await request(mcp, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(
    response.status,
    401,
    "Unauthenticated MCP must start OAuth with 401"
  );
  assert.match(
    response.headers.get("WWW-Authenticate"),
    /Bearer resource_metadata="[^"]+", scope="mcp"/,
    "MCP challenge must advertise resource metadata and scope"
  );
  const resource = await (
    await request(`${origin}/.well-known/oauth-protected-resource/mcp`)
  ).json();
  assert.equal(
    resource.resource,
    mcp,
    "Resource must equal the MCP URL exactly"
  );
  // Clients find the authorization server through the resource metadata and
  // RFC 8414 path insertion, so check the same document they read.
  const issuer = new URL(resource.authorization_servers[0]);
  const metadata = await (
    await request(
      `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname.replace(/\/$/, "")}`
    )
  ).json();
  assert.equal(
    metadata.issuer,
    issuer.href.replace(/\/$/, ""),
    "Authorization server metadata must name its own issuer"
  );
  assert.ok(
    metadata.code_challenge_methods_supported.includes("S256"),
    "OAuth must advertise S256"
  );
  assert.ok(
    metadata.registration_endpoint,
    "OAuth must advertise registration"
  );
  assert.equal(
    metadata.client_id_metadata_document_supported,
    true,
    "OAuth must support CIMD"
  );
  assert.ok(
    metadata.token_endpoint_auth_methods_supported.includes("none"),
    "OAuth must support public clients"
  );
  assert.ok(token, "MCP_TOKEN is required to check authenticated tools/list");
  const listed = await request(mcp, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  });
  assert.equal(listed.status, 200, "Authenticated tools/list must succeed");
  const { result } = await listed.json();
  const names = new Set();
  for (const tool of result.tools) {
    assert.ok(tool.title?.trim(), `${tool.name} must have a title`);
    assert.ok(tool.description?.trim(), `${tool.name} must have a description`);
    assert.ok(
      tool.name.length <= 64 && !names.has(tool.name),
      `${tool.name} must be unique and at most 64 characters`
    );
    names.add(tool.name);
    for (const hint of ["readOnlyHint", "destructiveHint", "openWorldHint"]) {
      assert.equal(
        typeof tool.annotations?.[hint],
        "boolean",
        `${tool.name} must explicitly set ${hint}`
      );
    }
    if (tool.annotations.readOnlyHint) {
      assert.equal(
        tool.annotations.destructiveHint,
        false,
        `${tool.name} retrieval must not be destructive`
      );
    }
  }
  assert.ok(names.size > 0, "The server must expose tools");
  return result.tools;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await checkDirectory(new URL(process.argv[2]).origin, process.env.MCP_TOKEN);
  console.log("PASS: MCP directory tool annotations and OAuth discovery");
}
