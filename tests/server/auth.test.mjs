import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { test } from "vite-plus/test";

import { createAuth } from "../../web/lib/auth.server.ts";
import { workerFixture } from "../support/worker-fixture.mjs";

test("auth", async () => {
  const { db, env } = await workerFixture();
  function prepared(sql, values = []) {
    const statement = db.prepare(sql);
    return {
      bind: (...args) => prepared(sql, args),
      first: async () => statement.get(...values) ?? null,
      raw: async () =>
        statement.all(...values).map((row) => Object.values(row)),
      all: async () => ({
        results: statement.all(...values),
        meta: db
          .prepare(
            "SELECT changes() AS changes, last_insert_rowid() AS last_row_id"
          )
          .get(),
      }),
      run: async () => ({
        meta: { changes: statement.run(...values).changes },
      }),
    };
  }
  env.DB.prepare = prepared;
  env.DB.exec = async (sql) => {
    db.exec(sql);
  };
  env.DB.batch = async (statements) =>
    await Promise.all(statements.map((statement) => statement.all()));
  Object.assign(env, {
    ADMIN_TOKEN: "local-human-test-admin",
    BETTER_AUTH_URL: "http://localhost:8840",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    GOOGLE_CLIENT_ID: "local-google-client",
    GOOGLE_CLIENT_SECRET: "local-google-secret",
  });
  let delivered;
  env.EMAIL_FROM = "Hither <sign-in@hither.dev>";
  let sentEmail;
  env.EMAIL = {
    async send(message) {
      sentEmail = message;
      delivered = {
        email: message.to,
        otp: message.text.match(/\b\d{6}\b/)[0],
      };
      return { messageId: "synthetic-message" };
    },
  };
  const auth = createAuth(env);
  const origin = env.BETTER_AUTH_URL;
  const request = async (path, body, cookie, ip = "127.0.0.1") =>
    auth.handler(
      new Request(`${origin}/api/auth${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "cf-connecting-ip": ip,
          ...(cookie ? { Cookie: cookie } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    );
  const send = await request("/email-otp/send-verification-otp", {
    email: "owner@example.test",
    type: "sign-in",
  });
  assert.equal(send.status, 200, await send.text());
  assert.equal(
    sentEmail.to,
    "owner@example.test",
    "EMAIL receives the recipient"
  );
  assert.equal(sentEmail.from, env.EMAIL_FROM, "EMAIL receives the sender");
  assert.ok(
    sentEmail.html.includes(delivered.otp),
    "HTML contains the sign-in code"
  );
  assert.ok(
    sentEmail.text.includes(delivered.otp),
    "Plain text contains the sign-in code"
  );
  for (const missing of ["EMAIL", "EMAIL_FROM"]) {
    const unavailable = createAuth({ ...env, [missing]: undefined });
    const plugin = unavailable.options.plugins.find(
      (plugin) => plugin.id === "email-otp"
    );
    await assert.rejects(
      plugin.options.sendVerificationOTP({
        email: "missing@example.test",
        otp: "123456",
      }),
      (error) => {
        assert.equal(
          error.statusCode,
          503,
          `${missing} is required for email sign-in`
        );
        assert.equal(
          error.body.message,
          "Email sign-in is not configured yet. Contact the person who gave you this link."
        );
        return true;
      }
    );
  }
  const sendFailure = new Error("synthetic send failure");
  const failingAuth = createAuth({
    ...env,
    EMAIL: {
      async send() {
        throw sendFailure;
      },
    },
  });
  await assert.rejects(
    failingAuth.options.plugins
      .find((plugin) => plugin.id === "email-otp")
      .options.sendVerificationOTP({
        email: "failure@example.test",
        otp: "123456",
      }),
    (error) => {
      assert.equal(
        error.cause,
        sendFailure,
        "Send failure preserves its cause"
      );
      assert.equal(
        error.body.message,
        "We could not send your code. Try again shortly."
      );
      return true;
    }
  );

  assert.match(delivered.otp, /^\d{6}$/);
  const stored = db.prepare("SELECT value FROM auth_verification").get();
  assert.ok(
    !stored.value.includes(delivered.otp),
    "OTP must be hashed at rest"
  );
  const wrong = await request("/sign-in/email-otp", {
    email: delivered.email,
    otp: "wrong",
  });
  assert.notEqual(wrong.status, 200);
  const login = await request("/sign-in/email-otp", {
    email: delivered.email,
    otp: delivered.otp,
  });
  assert.equal(login.status, 200, await login.clone().text());
  const account = await login.json();
  assert.equal(account.user.emailVerified, true);
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  assert.ok(cookie.includes("session_token"));
  assert.match(
    cookie,
    /better-auth\.last_used_login_method=email-otp(?:;|$)/,
    "Email code sign-in must record the method"
  );
  assert.match(login.headers.get("set-cookie"), /HttpOnly/i);
  assert.match(login.headers.get("set-cookie"), /SameSite=Lax/i);
  const reused = await request("/sign-in/email-otp", {
    email: delivered.email,
    otp: delivered.otp,
  });
  assert.notEqual(reused.status, 200, "OTP must be single use");
  const session = await request("/get-session", null, cookie);
  assert.equal((await session.json()).user.id, account.user.id);
  const crossOrigin = await auth.handler(
    new Request(`${origin}/api/auth/email-otp/send-verification-otp`, {
      method: "POST",
      headers: {
        Origin: "https://attacker.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "other@example.test", type: "sign-in" }),
    })
  );
  assert.equal(crossOrigin.status, 403);
  const google = await request("/sign-in/social", {
    provider: "google",
    callbackURL: `${origin}/setup`,
  });
  assert.equal(google.status, 200, await google.clone().text());
  const googleURL = new URL((await google.json()).url);
  assert.equal(googleURL.hostname, "accounts.google.com");
  assert.equal(
    googleURL.searchParams.get("redirect_uri"),
    `${origin}/api/auth/callback/google`
  );
  assert.ok(googleURL.searchParams.get("state"));

  await request(
    "/email-otp/send-verification-otp",
    { email: "attempts@example.test", type: "sign-in" },
    null,
    "192.0.2.101"
  );
  const attemptsOTP = delivered.otp;
  for (let i = 0; i < 3; i++) {
    const attempt = await request(
      "/sign-in/email-otp",
      {
        email: "attempts@example.test",
        otp: attemptsOTP === "000000" ? "111111" : "000000",
      },
      null,
      "192.0.2.101"
    );
    assert.notEqual(attempt.status, 200);
  }
  const exhausted = await request(
    "/sign-in/email-otp",
    { email: "attempts@example.test", otp: attemptsOTP },
    null,
    "192.0.2.101"
  );
  assert.notEqual(
    exhausted.status,
    200,
    "A correct code must fail after three wrong attempts"
  );
  await request(
    "/email-otp/send-verification-otp",
    { email: "expired@example.test", type: "sign-in" },
    null,
    "192.0.2.102"
  );
  db.prepare(
    "UPDATE auth_verification SET expiresAt = ? WHERE identifier = ?"
  ).run(0, "sign-in-otp-expired@example.test");
  const expiredOTP = await request(
    "/sign-in/email-otp",
    { email: "expired@example.test", otp: delivered.otp },
    null,
    "192.0.2.102"
  );
  assert.notEqual(expiredOTP.status, 200, "An expired code must not sign in");

  const newUser = {
    name: "New person",
    email: "new-person@example.test",
    password: "mossylog",
  };
  delivered = undefined;
  const tooShort = await request(
    "/sign-up/email",
    { ...newUser, password: newUser.password.slice(0, -1) },
    null,
    "192.0.2.104"
  );
  assert.equal(
    (await tooShort.json()).code,
    "PASSWORD_TOO_SHORT",
    "The server must refuse a seven-character password"
  );
  const signup = await request("/sign-up/email", newUser, null, "192.0.2.104");
  assert.equal(signup.status, 200, await signup.clone().text());
  assert.ok(
    !signup.headers.get("set-cookie")?.includes("session_token"),
    "Password sign-up must not sign in before the email is verified"
  );
  assert.equal(
    delivered?.email,
    newUser.email,
    "Password sign-up must email a verification code"
  );
  assert.equal(
    sentEmail.subject,
    `${delivered.otp} is your Hither code`,
    "The subject carries the code so mail apps can offer to copy it"
  );
  assert.match(sentEmail.text, /Verify your email/);
  const unverified = await request(
    "/sign-in/email",
    { email: newUser.email, password: newUser.password },
    null,
    "192.0.2.104"
  );
  assert.equal(
    unverified.status,
    403,
    "Password sign-in must refuse an unverified email"
  );
  assert.equal(
    (await unverified.json()).code,
    "EMAIL_NOT_VERIFIED",
    "The refusal must say the email needs verifying"
  );
  const resentCode = delivered.otp;
  assert.ok(resentCode, "Password sign-in must resend a verification code");
  const verified = await request(
    "/email-otp/verify-email",
    { email: newUser.email, otp: resentCode },
    null,
    "192.0.2.104"
  );
  assert.equal(verified.status, 200, await verified.clone().text());
  assert.ok(
    verified.headers.get("set-cookie")?.includes("session_token"),
    "A correct verification code must sign the person in"
  );
  assert.match(
    verified.headers.get("set-cookie"),
    /better-auth\.last_used_login_method=email;/,
    "Password sign-up verification must record password as the sign-in method"
  );
  assert.equal(
    db
      .prepare("SELECT emailVerified FROM auth_user WHERE email=?")
      .get(newUser.email).emailVerified,
    1,
    "A correct verification code must mark the email verified"
  );
  const verifiedSignIn = await request(
    "/sign-in/email",
    { email: newUser.email, password: newUser.password },
    null,
    "192.0.2.104"
  );
  assert.equal(
    verifiedSignIn.status,
    200,
    "Password sign-in must work once the email is verified"
  );
  assert.match(
    verifiedSignIn.headers.get("set-cookie"),
    /better-auth\.last_used_login_method=email;/,
    "A verified password sign-in must set the last-used method"
  );

  const secureOrigin = "https://hither.example.test";
  const secureAuth = createAuth(
    { ...env, BETTER_AUTH_URL: secureOrigin },
    async (message) => {
      delivered = message;
    }
  );
  const secureRequest = async (path, body) =>
    secureAuth.handler(
      new Request(`${secureOrigin}/api/auth${path}`, {
        method: "POST",
        headers: {
          Origin: secureOrigin,
          "Content-Type": "application/json",
          "cf-connecting-ip": "192.0.2.103",
        },
        body: JSON.stringify(body),
      })
    );
  await secureRequest("/email-otp/send-verification-otp", {
    email: "secure@example.test",
    type: "sign-in",
  });
  const secureLogin = await secureRequest("/sign-in/email-otp", {
    email: "secure@example.test",
    otp: delivered.otp,
  });
  assert.equal(secureLogin.status, 200);
  assert.match(secureLogin.headers.get("set-cookie"), /; Secure/i);

  for (const [table, columns] of Object.entries({
    auth_user: ["createdAt", "updatedAt"],
    auth_session: ["expiresAt", "createdAt", "updatedAt"],
    auth_account: [
      "accessTokenExpiresAt",
      "refreshTokenExpiresAt",
      "createdAt",
      "updatedAt",
    ],
    auth_verification: ["expiresAt", "createdAt", "updatedAt"],
  })) {
    for (const column of columns) {
      assert.equal(
        db
          .prepare(
            `SELECT count(*) AS n FROM "${table}" WHERE "${column}" IS NOT NULL AND typeof("${column}") != 'integer'`
          )
          .get().n,
        0,
        `${table}.${column}: the Drizzle adapter writes INTEGER milliseconds`
      );
    }
  }
  assert.equal(
    db
      .prepare(
        "SELECT count(*) AS n FROM auth_user WHERE emailVerified NOT IN (0,1)"
      )
      .get().n,
    0,
    "the adapter stores emailVerified as a SQLite boolean"
  );
  db.close();
  console.log(
    "PASS: account sign-in, eight-character password minimum, email codes and verification, last-used method cookies, expiry, attempt limits, Google redirect and secure cookies"
  );
});
