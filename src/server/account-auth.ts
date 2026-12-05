import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { lastLoginMethod } from "better-auth/plugins";
import { emailOTP } from "better-auth/plugins/email-otp";

import {
  accountPasswordMinLength,
  authSchema,
} from "../../web/lib/auth-schema";
import { otpExpirySeconds } from "./connections/timings";
import { database } from "./db/client";
import {
  oauthClient,
  oauthResource,
  oauthClientResource,
  oauthAccessToken,
  oauthRefreshToken,
  oauthConsent,
  oauthClientAssertion,
  authUser,
  authSession,
  authAccount,
  authVerification,
} from "./db/schema";
import { emailIgnoreLine, emailLayout, escapeEmailHtml } from "./email-layout";
import { oauthPlugins } from "./oauth/plugin";

const codeEmailPrompt =
  "Enter this code in the browser window where you started.";

type SendOTP = (data: {
  email: string;
  otp: string;
  type: string;
}) => Promise<void>;

export function authConfigured(env: Env) {
  return Boolean(env.BETTER_AUTH_SECRET && env.BETTER_AUTH_URL);
}

// Each HTTP request has its own DB session. Reuse auth within that session.
const authInstances = new WeakMap<
  Env["DB"],
  {
    configuration: string;
    email: Env["EMAIL"];
    auth: ReturnType<typeof buildAuth>;
  }
>();

export function createAuth(env: Env, sendOTP?: SendOTP) {
  if (!authConfigured(env)) {
    throw new Error(
      "Sign-in is not configured. Set BETTER_AUTH_SECRET and BETTER_AUTH_URL."
    );
  }
  if (sendOTP) {
    return buildAuth(env, sendOTP);
  }
  const configuration = JSON.stringify([
    env.BETTER_AUTH_SECRET,
    env.BETTER_AUTH_URL,
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_CLIENT_SECRET,
    env.EMAIL_FROM,
  ]);
  const cached = authInstances.get(env.DB);
  if (cached?.configuration === configuration && cached.email === env.EMAIL) {
    return cached.auth;
  }
  const auth = buildAuth(env, async (data) => await sendEmail(env, data));
  authInstances.set(env.DB, { configuration, email: env.EMAIL, auth });
  return auth;
}

function buildAuth(env: Env, sendOTP: SendOTP) {
  return betterAuth({
    ...authSchema,
    appName: "Hither",
    user: {
      modelName: "auth_user",
      additionalFields: {
        isGuest: { type: "boolean", defaultValue: false, input: false },
      },
    },
    database: drizzleAdapter(database(env), {
      provider: "sqlite",
      schema: {
        oauthClient,
        oauthResource,
        oauthClientResource,
        oauthAccessToken,
        oauthRefreshToken,
        oauthConsent,
        oauthClientAssertion,
        auth_user: authUser,
        auth_session: authSession,
        auth_account: authAccount,
        auth_verification: authVerification,
      },
    }),
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: [env.BETTER_AUTH_URL!],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: accountPasswordMinLength,
      maxPasswordLength: 128,
      requireEmailVerification: true,
    },
    // The email-otp plugin sends these as codes. A code keeps the person in
    // the browser that holds the pending MCP authorization; a link could open
    // elsewhere and lose it.
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
    },
    socialProviders:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? {
            google: {
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
            },
          }
        : {},
    advanced: {
      disableOriginCheck: false,
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    plugins: [
      ...oauthPlugins(env, new URL(env.BETTER_AUTH_URL!).origin),
      lastLoginMethod({
        // Hither completes a password sign-in by verifying the address here.
        customResolveMethod: ({ path }) =>
          path === "/email-otp/verify-email" ? "email" : null,
      }),
      emailOTP({
        expiresIn: otpExpirySeconds,
        allowedAttempts: 3,
        storeOTP: "hashed",
        overrideDefaultEmailVerification: true,
        sendVerificationOTP: sendOTP,
      }),
    ],
  });
}

async function sendEmail(
  env: Env,
  { email, otp, type }: { email: string; otp: string; type: string }
) {
  if (!env.EMAIL || !env.EMAIL_FROM) {
    throw new APIError("SERVICE_UNAVAILABLE", {
      message:
        "Email sign-in is not configured yet. Contact the person who gave you this link.",
    });
  }
  try {
    await env.EMAIL.send({
      from: env.EMAIL_FROM,
      to: email,
      ...codeEmailContent(otp, type),
    });
  } catch (error) {
    throw new APIError("SERVICE_UNAVAILABLE", {
      message: "We could not send your code. Try again shortly.",
      cause: error,
    });
  }
}

function codeEmailContent(otp: string, type: string) {
  const heading =
    type === "email-verification" ? "Verify your email" : "Your sign-in code";
  const expiry = `This code expires in ${otpExpirySeconds / 60} minutes.`;
  return {
    subject: `${otp} is your Hither code`,
    text: `${heading}\n\n${codeEmailPrompt}\n\n${otp}\n\n${expiry}\n\n${emailIgnoreLine}`,
    html: emailLayout({
      heading,
      expiry,
      contentHtml: `<p style="margin:0 0 16px;">${codeEmailPrompt}</p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
        <tr><td class="email-code" align="center" style="padding:18px 8px;background-color:#F2EDDD;border:1px solid #D4C7A7;border-radius:10px;color:#30382B;font-family:'Courier New',monospace;font-size:36px;font-weight:bold;line-height:1.2;letter-spacing:0.18em;">${escapeEmailHtml(otp)}</td></tr>
      </table>`,
    }),
  };
}
