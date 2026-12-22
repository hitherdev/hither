import { bindings, defineConfig, exports, triggers } from "cf/config";

import * as entrypoint from "./web/server.ts" with { type: "cf-worker" };

// Git holds placeholder IDs; CI builds the release with the real ones.
const placeholderId = "00000000-0000-0000-0000-000000000000";
// `cf d1 --local` accepts only well-formed UUIDs, so not the placeholder.
const localDatabaseId = "00000000-0000-4000-8000-000000000000";

const local = {
  name: "hither-local",
  domains: [],
  database: { name: "hither-local", id: localDatabaseId },
  bulkBucket: "hither-local-bulk",
  rateLimits: {
    auth: "37103",
    oauth: "37104",
    events: "37108",
    hooks: "37110",
  },
  // Local development reads only declared secrets from `.dev.vars`. The release
  // must not declare them: a declared secret is required, and most of these are
  // optional. Secrets already on the deployed Worker stay either way.
  env: {
    ADMIN_TOKEN: bindings.secret(),
    BETTER_AUTH_SECRET: bindings.secret(),
    BETTER_AUTH_URL: bindings.secret(),
    FEEDBACK_GITHUB_TOKEN: bindings.secret(),
    GOOGLE_CLIENT_ID: bindings.secret(),
    GOOGLE_CLIENT_SECRET: bindings.secret(),
    HITHER_MCP_WEBHOOK_ALLOWED_HOSTS: bindings.secret(),
    OPENAI_APPS_CHALLENGE: bindings.secret(),
    POSTHOG_HOST: bindings.secret(),
    POSTHOG_PROJECT_TOKEN: bindings.secret(),
    TUNNEL_PROBE_SECRET: bindings.secret(),
    TURNSTILE_SECRET_KEY: bindings.secret(),
    TURNSTILE_SITE_KEY: bindings.secret(),
  },
};

const release = {
  name: "hither",
  domains: ["hither.dev"],
  database: {
    name: "hither-apac",
    id: process.env.HITHER_D1_DATABASE_ID ?? placeholderId,
  },
  bulkBucket: "hither-bulk",
  rateLimits: {
    auth: "37101",
    oauth: "37102",
    events: "37107",
    hooks: "37112",
  },
  env: {
    BETTER_AUTH_URL: bindings.text("https://hither.dev"),
    RELEASES: bindings.r2({ name: "hither-releases" }),
    TRANSFER_PROBE: bindings.vpcService({
      id: process.env.HITHER_VPC_SERVICE_ID ?? placeholderId,
    }),
  },
};

const rateLimit = (namespace: string, limit: number) =>
  bindings.rateLimit({ namespace, simple: { limit, period: 60 } });

/**
 * The Worker for `hither.dev` in `hither` mode, and a local one in every other
 * mode. Vite builds in `production` mode by default, so the release has a mode
 * of its own that no plain build selects by accident.
 */
export default defineConfig(({ mode }) => {
  const target = mode === "hither" ? release : local;
  const { name, rateLimits } = target;
  return {
    worker: {
      name,
      entrypoint,
      compatibilityDate: "2026-11-01",
      compatibilityFlags: ["nodejs_compat"],
      workersDev: false,
      domains: target.domains,
      observability: { enabled: true },
      assets: {
        runWorkerFirst: [
          "/",
          "/connect",
          "/connect-ai",
          "/privacy",
          "/terms",
          "/support",
          "/setup",
          "/dashboard",
          "/install",
          "/client.command",
          "/client.sh",
          "/docs",
          "/docs/*",
          "/skill.md",
          "/skills/*",
          "/references/*",
          "/llms.txt",
          "/llms-full.txt",
          "/index.md",
          "/agent.json",
          "/api/*",
          "/_serverFn/*",
          "/mcp",
          "/mcp/server-card",
          "/robots.txt",
          "/sitemap.xml",
          "/favicon.ico",
          "/.well-known/ai-catalog.json",
          "/.well-known/agent-skills/index.json",
          "/.well-known/mcp/server-card.json",
          "/.well-known/oauth-authorization-server",
          "/.well-known/oauth-authorization-server/api/auth",
          "/.well-known/oauth-protected-resource",
          "/.well-known/oauth-protected-resource/mcp",
          "/.well-known/openai-apps-challenge",
          "/health",
          "/install.sh",
          "/install.ps1",
          "/downloads/*",
        ],
      },
      exports: {
        DeviceConnection: exports.durableObject({ storage: "sqlite" }),
        AgentEvents: exports.durableObject({ storage: "sqlite" }),
      },
      triggers: [triggers.scheduled({ schedule: "*/15 * * * *" })],
      env: {
        ASSETS: bindings.assets(),
        EMAIL: bindings.sendEmail(),
        SETUP_EMAIL_FROM: bindings.text("Hither <connect@device.hither.dev>"),
        EMAIL_FROM: bindings.text("Hither <sign-in@hither.dev>"),
        ...target.env,
        DEVICES: bindings.durableObject({
          worker: name,
          exportName: "DeviceConnection",
        }),
        AGENT_EVENTS: bindings.durableObject({
          worker: name,
          exportName: "AgentEvents",
        }),
        DB: bindings.d1(target.database),
        BULK: bindings.r2({ name: target.bulkBucket }),
        ANALYTICS: bindings.analyticsEngineDataset({
          name: "hither_operations",
        }),
        AUTH_RATE_LIMIT: rateLimit(rateLimits.auth, 20),
        OAUTH_RATE_LIMIT: rateLimit(rateLimits.oauth, 20),
        EVENTS_RATE_LIMIT: rateLimit(rateLimits.events, 60),
        WEBHOOK_VERIFY_RATE_LIMIT: rateLimit(rateLimits.hooks, 10),
      },
    },
  };
});
