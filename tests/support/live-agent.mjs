import assert from "node:assert/strict";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";

import { turnstileProof } from "./turnstile.mjs";

export async function oauthAgent(
  url,
  cookie,
  name,
  existingClientId = null,
  // Picks Connect screen fields, such as machines to connect, from its HTML.
  choose = () => ({})
) {
  // The Worker limits OAuth requests per client IP. Each sign-in gets its own
  // address so suites running together don't share one bucket.
  const client = { "CF-Connecting-IP": `198.51.100.${randomInt(1, 255)}` };
  const post = async (path, body, headers = {}) =>
    await fetch(url + path, {
      method: "POST",
      headers: { Origin: url, ...client, ...headers },
      body,
      redirect: "manual",
    });
  const callback = "http://127.0.0.1:12345/callback";
  let client_id = existingClientId;
  if (!client_id) {
    const registered = await post(
      "/api/auth/oauth2/register",
      JSON.stringify({ client_name: name, redirect_uris: [callback] }),
      { "Content-Type": "application/json" }
    );
    assert.equal(registered.status, 201);
    client_id = (await registered.json()).client_id;
  }
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    client_id,
    redirect_uri: callback,
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    resource: `${url}/mcp`,
  });
  const started = await fetch(`${url}/api/auth/oauth2/authorize?${query}`, {
    headers: { ...client, Cookie: cookie },
    redirect: "manual",
  });
  assert.equal(started.status, 302, await started.clone().text());
  let returned = new URL(started.headers.get("Location"), url);
  // An account that already consented to this client skips the page.
  if (returned.origin === url) {
    const page = await fetch(returned, {
      headers: { ...client, Cookie: cookie },
      redirect: "manual",
    });
    assert.equal(page.status, 200, await page.clone().text());
    const html = await page.text();
    const request_id = consentRequestId(html);
    const approved = await post(
      "/oauth/authorize",
      new URLSearchParams(
        cookie
          ? { request_id, decision: "allow", ...choose(html) }
          : {
              request_id,
              decision: "anonymous",
              "cf-turnstile-response": turnstileProof(
                request_id,
                new URL(url).hostname
              ),
            }
      ),
      {
        Cookie: [cookie, `hither_oauth=${request_id}`]
          .filter(Boolean)
          .join("; "),
      }
    );
    if (approved.headers.get("Content-Type")?.startsWith("text/html")) {
      assert.equal(approved.status, 200, await approved.clone().text());
      const handoff = await approved.text();
      returned = new URL(
        /<a id="oauth-return"[^>]*href="([^"]+)"/
          .exec(handoff)[1]
          .replaceAll("&amp;", "&")
      );
    } else {
      assert.equal(approved.status, 303, await approved.clone().text());
      returned = new URL(approved.headers.get("Location"));
    }
  }
  const exchanged = await post(
    "/api/auth/oauth2/token",
    new URLSearchParams({
      grant_type: "authorization_code",
      client_id,
      redirect_uri: callback,
      resource: `${url}/mcp`,
      code_verifier: verifier,
      code: returned.searchParams.get("code"),
    })
  );
  assert.equal(exchanged.status, 200, await exchanged.clone().text());
  const credentials = await exchanged.json();
  if (!cookie) {
    return {
      token: credentials.access_token,
      refreshToken: credentials.refresh_token,
      clientId: client_id,
    };
  }
  const snapshot = await (
    await fetch(`${url}/api/console`, { headers: { Cookie: cookie } })
  ).json();
  const agent = snapshot.agents.find((a) => a.name === name);
  return {
    token: credentials.access_token,
    refreshToken: credentials.refresh_token,
    agentId: agent.id,
    clientId: client_id,
  };
}

function consentRequestId(html) {
  if (html.trimStart().startsWith("{")) {
    return JSON.parse(html).requestId;
  }
  return /name="request_id" value="([^"]+)"/
    .exec(html)[1]
    .replaceAll("&amp;", "&");
}

export async function waitForOutput(child, pattern, timeoutMs = 30_000) {
  return await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(
      () => finish(new Error(`Timed out waiting for ${pattern}: ${output}`)),
      timeoutMs
    );
    function finish(error, match) {
      clearTimeout(timer);
      child.stdout.off("data", data);
      child.stderr?.off("data", data);
      child.off("exit", exited);
      if (error) {
        reject(error);
      } else {
        resolve(match);
      }
    }
    function data(chunk) {
      output += chunk;
      const match = pattern.exec(output);
      if (match) {
        finish(null, match);
      }
    }
    function exited(code) {
      finish(new Error(`Process exited ${code}: ${output}`));
    }
    child.stdout.on("data", data);
    child.stderr?.on("data", data);
    child.once("exit", exited);
  });
}

export async function availablePort() {
  const server = createServer();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return server.address().port;
  } finally {
    if (server.listening) {
      server.close();
      await once(server, "close");
    }
  }
}
