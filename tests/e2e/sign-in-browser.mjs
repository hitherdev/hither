import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { on, once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";

export async function testOAuthRedirectBrowser({ origin, state, cookie }) {
  // Model a hosted callback that redirects once more to the app, as Gemini does.
  let returned = false;
  let callbackUrl;
  const app = createServer((_request, response) => {
    returned = true;
    response.end("OAuth return finished");
  });
  const callback = createServer((request, response) => {
    callbackUrl = new URL(request.url, "http://127.0.0.1");
    response.writeHead(302, {
      Location: `http://127.0.0.1:${app.address().port}/finished`,
    });
    response.end();
  });
  try {
    app.listen(0, "127.0.0.1");
    await once(app, "listening");
    callback.listen(0, "127.0.0.1");
    await once(callback, "listening");
    const redirectUri = `http://127.0.0.1:${callback.address().port}/callback`;
    const registration = await fetch(`${origin}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Redirecting app",
        redirect_uris: [redirectUri],
      }),
    });
    assert.equal(registration.status, 201);
    const { client_id: clientId } = await registration.json();
    const verifier = randomBytes(32).toString("base64url");
    const start = await fetch(
      `${origin}/api/auth/oauth2/authorize?${new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        code_challenge_method: "S256",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        scope: "mcp",
        resource: `${origin}/mcp`,
        state: "redirect-browser-state",
      })}`,
      { redirect: "manual" }
    );
    assert.equal(start.status, 302);
    await withBrowser(state, "oauth-redirect-browser", async (client) => {
      await client.setCookies(cookie, origin);
      await client.navigate(
        new URL(start.headers.get("Location"), origin).href
      );
      await client.wait('button[value="allow"]');
      await assertArmed(client, 'button[value="allow"]');
      const submission = await client.evaluate(`(() => {
        const button = document.querySelector("button[value=allow]");
        const form = button.form;
        let count = 0;
        form.addEventListener("submit", () => { count++; });
        button.click();
        button.click();
        return {
          disabled: button.disabled,
          count,
          decision: new FormData(form).get("decision"),
        };
      })()`);
      assert.deepEqual(
        submission,
        { disabled: true, count: 1, decision: "allow" },
        "Rapid double clicks submit one approval and preserve the decision"
      );
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (returned) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.ok(
        returned,
        "The first Connect click must finish a cross-origin callback redirect chain"
      );
    });
    assert.equal(
      callbackUrl.searchParams.get("state"),
      "redirect-browser-state"
    );
    const exchange = await fetch(`${origin}/api/auth/oauth2/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        redirect_uri: redirectUri,
        code: callbackUrl.searchParams.get("code"),
        code_verifier: verifier,
        resource: `${origin}/mcp`,
      }),
    });
    assert.equal(exchange.status, 200, await exchange.clone().text());
  } finally {
    await Promise.all(
      [app, callback].map(
        async (server) => await new Promise((resolve) => server.close(resolve))
      )
    );
  }
  console.log(
    "PASS: first OAuth approval returns through a cross-origin callback redirect chain"
  );
}

export async function testSignInBrowser({
  consentUrl,
  origin,
  state,
  adminToken,
}) {
  await withBrowser(state, "sign-in-browser", async (client) => {
    // The local server's auth allowance is shared by requests from the same IP.
    await client.setIp("192.0.2.10");
    await exerciseSignIn(client, { consentUrl, origin, adminToken });
    await client.setIp("192.0.2.11");
    await exerciseEmailCode(client, { origin, adminToken });
    await exerciseGoogleBadge(client, origin);
  });
}

export async function testShellControlsBrowser({
  origin,
  setupUrl,
  setupCode,
  state,
}) {
  await withBrowser(state, "shell-controls-browser", async (client) => {
    await exerciseShellControls(client, { origin, setupUrl, setupCode });
  });
}

export async function testLandingArt({ origin, state }) {
  for (const [scheme, tower] of [
    ["light", "/art/broker/tower-light.webp"],
    ["dark", "/art/broker/tower.webp"],
  ]) {
    await withBrowser(state, `landing-${scheme}`, async (client) => {
      await client.setColorScheme(scheme);
      await client.setPhoneViewport();
      await client.navigate(origin);
      const requests = await client.evaluate(
        `(${landingArtRequests.toString()})()`
      );
      assert.deepEqual(
        requests.filter((path) => path.startsWith("/art/broker/")),
        [tower],
        `The ${scheme} theme fetches only its own tower`
      );
      assert.ok(!requests.includes("/art/gouache/postcard-seal.webp"));
      await client.evaluate(
        'document.querySelector(".landing-cta-postcard").scrollIntoView()'
      );
      await client.wait(".landing-cta-postcard[src]");
      await client.evaluate(
        'document.querySelector(".landing-cta-postcard").decode()'
      );
    });
  }
  console.log(
    "PASS: each landing theme fetches one tower, and below-fold art loads on scroll"
  );
}

async function withBrowser(state, profile, exercise) {
  const chrome = spawn(
    process.env.HITHER_TEST_HEADLESS_SHELL ?? "chrome-headless-shell",
    [
      "--headless",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-background-networking",
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
      `--user-data-dir=${join(state, profile)}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );
  const closed = once(chrome, "close");
  void closed.catch(() => {});
  let socket;
  try {
    const debuggerOrigin = await debuggerUrl(chrome);
    const [page] = await (await fetch(`${debuggerOrigin}/json/list`)).json();
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await once(socket, "open", { signal: AbortSignal.timeout(10_000) });
    const client = debuggerPage(socket);
    await client.enable();
    await exercise(client);
  } finally {
    socket?.close();
    chrome.kill();
    await closed;
  }
}

async function debuggerUrl(chrome) {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 15_000);
  let stderr = "";
  try {
    for (;;) {
      const [data] = await once(chrome.stderr, "data", {
        signal: abort.signal,
      });
      stderr += data.toString();
      const match = /DevTools listening on ws:\/\/(127\.0\.0\.1:\d+)\//.exec(
        stderr
      );
      if (match) {
        return `http://${match[1]}`;
      }
    }
  } finally {
    clearTimeout(timeout);
  }
}

function debuggerPage(socket) {
  let id = 0;
  async function receive(matches) {
    const events = on(socket, "message", {
      signal: AbortSignal.timeout(20_000),
    });
    for await (const [event] of events) {
      const message = JSON.parse(event.data);
      if (matches(message)) {
        return message;
      }
    }
  }
  async function send(method, params) {
    const requestId = ++id;
    const reply = receive((message) => message.id === requestId);
    socket.send(JSON.stringify({ id: requestId, method, params }));
    const message = await reply;
    assert.ok(!message.error, JSON.stringify(message.error));
    return message.result;
  }
  async function afterNavigation(action) {
    await Promise.all([
      receive((message) => message.method === "Page.domContentEventFired"),
      action(),
    ]);
  }
  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    assert.ok(
      !result.exceptionDetails,
      result.exceptionDetails?.exception?.description
    );
    return result.result.value;
  }
  return {
    enable: async () => {
      await send("Page.enable");
      await send("Network.enable");
    },
    setPhoneViewport: async () =>
      await send("Emulation.setDeviceMetricsOverride", {
        width: 375,
        height: 812,
        deviceScaleFactor: 1,
        mobile: false,
      }),
    setColorScheme: async (value) =>
      await send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value }],
      }),
    setIp: async (ip) =>
      await send("Network.setExtraHTTPHeaders", {
        headers: { "CF-Connecting-IP": ip },
      }),
    afterNavigation,
    navigate: async (url) =>
      await afterNavigation(async () => await send("Page.navigate", { url })),
    evaluate,
    pasteCode: async (value) =>
      await evaluate(`(${pasteCode.toString()})(${JSON.stringify(value)})`),
    wait: async (selector, buttonText = "") =>
      await evaluate(
        `(${waitFor.toString()})(${JSON.stringify(selector)}, ${JSON.stringify(buttonText)})`
      ),
    submit: async (values, requestSubmit = true) =>
      await evaluate(
        `(${submit.toString()})(${JSON.stringify(values)}, ${requestSubmit})`
      ),
    cookies: async () => (await send("Network.getCookies")).cookies,
    setCookies: async (cookie, url) => {
      for (const entry of cookie.split("; ")) {
        const separator = entry.indexOf("=");
        await send("Network.setCookie", {
          name: entry.slice(0, separator),
          value: entry.slice(separator + 1),
          url,
          secure: true,
        });
      }
    },
    clearCookies: async () => await send("Network.clearBrowserCookies"),
  };
}

async function landingArtRequests() {
  const deadline = performance.now() + 10_000;
  let paths;
  do {
    paths = performance
      .getEntriesByType("resource")
      .map((entry) => new URL(entry.name).pathname);
    if (paths.some((path) => path.startsWith("/art/broker/"))) {
      return paths;
    }
    await new Promise(requestAnimationFrame);
  } while (performance.now() < deadline);
  return paths;
}

// These functions are evaluated in Chromium, in the page's own origin.
async function waitFor(selector, buttonText) {
  const deadline = performance.now() + 10_000;
  return await new Promise((resolve, reject) => {
    function check() {
      if (document.querySelector(selector)) {
        resolve(true);
      } else if (performance.now() >= deadline) {
        reject(
          new Error(
            `No ${selector} on ${location.pathname}: ${document.querySelector("main")?.textContent}`
          )
        );
      } else {
        // The server-rendered button can be visible before React is ready.
        if (buttonText) {
          const buttons = [...document.querySelectorAll(".signin button")];
          buttons
            .find((button) => button.textContent.trim() === buttonText)
            ?.click();
        }
        requestAnimationFrame(check);
      }
    }
    check();
  });
}

function submit(values, requestSubmit = true) {
  const form = document.querySelector(".signin form");
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  ).set;
  for (const [key, value] of Object.entries(values)) {
    const field = form.elements.namedItem(key);
    setValue.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
  if (requestSubmit) {
    form.requestSubmit();
  }
}

function pasteCode(value) {
  const input = document.querySelector('.signin [name="otp"]');
  const { left, top, width, height } = input.getBoundingClientRect();
  input.focus();
  input.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      clientX: left + width * 0.58,
      clientY: top + height / 2,
    })
  );
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", value);
  input.dispatchEvent(
    new ClipboardEvent("paste", { bubbles: true, clipboardData })
  );
}

/** @param {{ consentUrl: string, origin: string, adminToken: string }} options - The isolated Worker and OAuth request. */
async function exerciseSignIn(page, options) {
  const { consentUrl, origin } = options;
  const email = "browser-sign-up@example.com";
  const password = "mossylog";
  await page.navigate(consentUrl);
  await page.wait('a[href="/auth?connect=oauth"]');
  await assertArmed(page, 'button[value="anonymous"]');
  assert.ok((await page.cookies()).some(({ name }) => name === "hither_oauth"));
  await page.navigate(`${origin}/auth?connect=oauth`);
  await page.wait('.signin [name="password"]');
  assert.equal(
    await page.evaluate(
      'document.querySelector(".signin button svg")?.closest("button").textContent.trim()'
    ),
    "Continue with Google"
  );
  await page.wait('.signin [name="name"]', "Create an account");
  await exercisePasswordStrength(page, password);
  await page.submit({ name: "Browser test", email, password });
  await page.wait('.signin [name="otp"]');
  assert.ok(
    !(await page.cookies()).some(({ name }) => name.includes("session_token")),
    "Sign-up cannot enter OAuth consent before email verification"
  );

  await page.wait('.signin [name="password"]', "Back to sign in");
  await page.submit({ email, password });
  await page.wait('.signin [name="otp"]');
  const messages = await capturedCodes(options, email, "Verify your email");
  assert.equal(
    messages.length,
    2,
    "Unverified password sign-in sends a fresh verification email"
  );
  const code = messages.at(-1);
  await page.submit({ otp: code === "000000" ? "111111" : "000000" });
  await page.wait('.signin [role="alert"]');
  assert.ok(
    !(await page.cookies()).some(({ name }) => name.includes("session_token")),
    "A wrong code cannot create a session"
  );
  await page.afterNavigation(
    async () => await page.pasteCode(` ${code.slice(0, 3)} ${code.slice(3)} \n`)
  );
  await page.wait(".consent-account");
  assert.equal(
    await page.evaluate(
      'document.querySelector(".consent-account").textContent'
    ),
    email
  );
  assert.equal(await page.evaluate("location.pathname"), "/oauth/authorize");
  await assertArmed(page, 'button[value="allow"]');
  await assertLastUsed(page, origin, "email", 'button[type="submit"]');
  console.log(
    "PASS: browser sign-up, unverified password sign-in, inline code error and automatic verification after pasting a spaced code into a filled box"
  );
}

/** A consent approve button loads disabled, then enables once its delay passes. */
async function assertArmed(page, selector) {
  assert.equal(
    await page.evaluate(
      `document.querySelector(${JSON.stringify(selector)}).disabled`
    ),
    true,
    `${selector} starts disabled so a stray click cannot approve`
  );
  await page.evaluate(`(${enabled.toString()})(${JSON.stringify(selector)})`);
}

async function enabled(selector) {
  const button = document.querySelector(selector);
  await new Promise((resolve) => {
    if (!button.disabled) {
      resolve();
      return;
    }
    const observer = new MutationObserver(() => {
      if (!button.disabled) {
        observer.disconnect();
        resolve();
      }
    });
    observer.observe(button, {
      attributes: true,
      attributeFilter: ["disabled"],
    });
  });
}

async function exercisePasswordStrength(page, password) {
  for (const [value, level] of [
    ["mossy", "Too short"],
    [password, "Weak"],
    ["J7!mossy-trail", "Strong"],
  ]) {
    await page.submit({ password: value }, false);
    await page.wait(".signin [role='status']");
    assert.equal(
      await page.evaluate(
        'document.querySelector(".signin [role=status]").textContent'
      ),
      `Password strength: ${level}`
    );
  }
  console.log("PASS: sign-up shows the advisory password strength as you type");
}

async function assertLastUsed(page, origin, method, buttonSelector) {
  assert.equal(
    (await page.cookies()).find(
      ({ name }) => name === "better-auth.last_used_login_method"
    )?.value,
    method,
    "The last-login cookie stores the method"
  );
  await page.setIp("192.0.2.13");
  assert.equal(
    await page.evaluate(
      `fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}"
      }).then((response) => response.status)`
    ),
    200,
    "Sign out before reopening the sign-in form"
  );
  await page.navigate(`${origin}/auth`);
  await assertLastUsedBadge(page, buttonSelector);
}

async function assertLastUsedBadge(page, buttonSelector) {
  const badge = `.signin ${buttonSelector} [data-slot="badge"]`;
  await page.wait(badge);
  assert.equal(
    await page.evaluate(
      `document.querySelector(${JSON.stringify(badge)}).textContent`
    ),
    "Last used",
    "The previous sign-in method displays its badge"
  );
}

async function exerciseGoogleBadge(page, origin) {
  await page.evaluate(
    'document.cookie = "better-auth.last_used_login_method=google; path=/"'
  );
  await page.navigate(`${origin}/auth`);
  await assertLastUsedBadge(page, 'button[data-variant="outline"]');
  console.log("PASS: a stored Google method marks the Google button");
}

/** @param {{ origin: string, adminToken: string }} options - The isolated Worker.
 * @param {string} email - The recipient.
 * @param {string} heading - The code email heading.
 */
async function capturedCodes({ origin, adminToken }, email, heading) {
  const response = await fetch(`${origin}/__test/setup-emails`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(response.status, 200);
  const messages = (await response.json()).filter(
    (message) => message.to === email
  );
  return messages.map((message) => {
    const code = message.text.match(/\b\d{6}\b/)[0];
    assert.equal(message.subject, `${code} is your Hither code`);
    assert.match(message.html, new RegExp(`<h1[^>]*>${heading}</h1>`));
    assert.match(message.html, /expires in 5 minutes/);
    return code;
  });
}

/** @param {{ origin: string, adminToken: string }} options - The isolated Worker. */
async function exerciseEmailCode(page, options) {
  const email = "browser-sign-in-code@example.com";
  await page.clearCookies();
  await page.navigate(`${options.origin}/auth`);
  await page.wait(
    '.signin form:not(:has([name="password"])) [name="email"]',
    "Use an email code"
  );
  await page.submit({ email });
  await page.wait('.signin [name="otp"]');
  const [code] = await capturedCodes(options, email, "Your sign-in code");
  assert.ok(code, "Email code sign-in sends a sign-in code");
  await page.afterNavigation(
    async () =>
      await page.evaluate(
        `(${submit.toString()})(${JSON.stringify({ otp: `x${code.slice(0, 3)} ${code.slice(3)}` })}, false)`
      )
  );
  assert.equal(await page.evaluate("location.pathname"), "/dashboard");
  assert.ok(
    (await page.cookies()).some(({ name }) => name.includes("session_token"))
  );
  await assertLastUsed(
    page,
    options.origin,
    "email-otp",
    'button[type="button"]'
  );
  console.log(
    "PASS: email code entry strips non-digits and signs in, and password and email-code sign-in show the last-used badge"
  );
}

async function exerciseShellControls(page, { origin, setupUrl, setupCode }) {
  await page.setPhoneViewport();
  await page.navigate(`${origin}/dashboard?pane=helper`);
  const trigger = 'button[aria-label="Open dashboard navigation"]';
  await page.wait(
    `.console-shell:not(:has(aside[data-slot="sidebar"])) ${trigger}`
  );
  await assertPhoneLayout(page, ".console-main");
  await page.evaluate(`document.querySelector('${trigger}').click()`);
  const dialog = '[role="dialog"]';
  const home = `${dialog} [data-sidebar="menu-button"]:first-child`;
  await page.wait(home);
  assert.equal(
    await page.evaluate(
      `document.querySelector('${dialog} [aria-current="page"]').textContent`
    ),
    "Add a computer",
    "The mobile drawer identifies the current pane"
  );
  await page.evaluate(`document.querySelector('${home}').click()`);
  await page.wait('.signin [name="password"]');
  assert.equal(
    await page.evaluate(`document.querySelector('${dialog}') === null`),
    true
  );

  await page.navigate(setupUrl);
  const custom = 'input[name="access-level"][value="custom"]';
  await page.wait(custom);
  const continueButton = `Array.from(document.querySelectorAll('button')).find((b) => /^(Choose what it may do|Continue with )/.test(b.textContent))`;
  assert.equal(
    await page.evaluate(`${continueButton}.disabled`),
    true,
    "Setup asks for a level before it can continue"
  );
  await page.evaluate(`document.querySelector('${custom}').click()`);
  const files = '[role="switch"][aria-label="Files"]';
  await page.wait(files);
  assert.equal(
    await page.evaluate(`${continueButton}.textContent`),
    "Continue with Custom"
  );
  assert.equal(
    await page.evaluate(
      `document.querySelector('${files}').getAttribute('aria-checked')`
    ),
    "true"
  );
  const fileDetails =
    '.permission-row:has([aria-label="Files"]) [aria-expanded]';
  await page.evaluate(`document.querySelector('${fileDetails}').click()`);
  await page.wait(`${fileDetails}[aria-expanded="true"]`);
  assert.equal(
    await page.evaluate(
      'document.querySelector(".permission-row:has([aria-label=Files]) [role=checkbox]").getAttribute("aria-checked")'
    ),
    "true",
    "The Files disclosure shows the existing read permission"
  );
  await assertPhoneLayout(page, ".setup");
  await page.evaluate('document.querySelector("input[value=look]").click()');
  await page.evaluate(`${continueButton}.click()`);
  await page.wait('a[href^="hither:"]');
  // Capture the actual click without launching the host machine's helper.
  assert.equal(
    await page.evaluate(`(() => {
      const link = Array.from(document.links).find(a => a.textContent === "Open in Hither");
      let destination;
      document.addEventListener("click", event => {
        if (!event.defaultPrevented) destination = event.target.closest("a").href;
        event.preventDefault();
      }, {once:true});
      link.click();
      return destination;
    })()`),
    `hither://connect?code=${setupCode}`
  );
  assert.doesNotMatch(
    await page.evaluate("document.body.innerText"),
    /commands run/i
  );
  await page.evaluate(
    `Array.from(document.querySelectorAll("button")).find((b) => b.textContent.includes("I don’t have Hither")).click()`
  );
  await page.wait('[role="tabpanel"] pre');
  assert.match(
    await page.evaluate(
      'document.querySelector("[role=tabpanel] pre").textContent'
    ),
    new RegExp(setupCode.slice(2)),
    "Installing shows this computer's command with its code"
  );
  await assertPhoneLayout(page, ".setup");
  console.log(
    "PASS: phone dashboard drawer navigates, and setup requires a level and reveals file permissions under Custom without horizontal scroll"
  );
}

async function assertPhoneLayout(page, selector) {
  assert.equal(
    await page.evaluate(
      "document.documentElement.scrollWidth === document.documentElement.clientWidth"
    ),
    true,
    `${selector} fits the phone viewport without horizontal scroll`
  );
  assert.deepEqual(
    await page.evaluate(`(() => {
      const style = getComputedStyle(document.querySelector(${JSON.stringify(selector)}));
      return [style.paddingInlineStart, style.paddingInlineEnd];
    })()`),
    ["16px", "16px"],
    `${selector} keeps a 16px gutter on both sides`
  );
}
