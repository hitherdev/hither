interface AuthSecrets {
  OPENAI_APPS_CHALLENGE?: string;
  RELEASES?: R2Bucket;
  POSTHOG_PROJECT_TOKEN?: string;
  POSTHOG_HOST?: string;
  ADMIN_TOKEN: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  TRANSFER_PROBE?: Fetcher;
  TUNNEL_PROBE_SECRET?: string;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  FEEDBACK_GITHUB_TOKEN?: string;
  EMAIL?: SendEmail;
  EMAIL_FROM?: string;
  SETUP_EMAIL_FROM?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  HITHER_MCP_WEBHOOK_ALLOWED_HOSTS?: string;
}

// Declaration merging adds the auth secrets to Wrangler's generated Env types.
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type
interface WorkerEnv extends AuthSecrets {}
declare namespace Cloudflare {
  // oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type -- Declaration merging adds AuthSecrets to Wrangler's Env.
  interface Env extends AuthSecrets {}
}

// Request handlers can query D1 through either the binding or a request session.
type Env = Omit<WorkerEnv, "DB"> & {
  DB: D1Database | D1DatabaseSession;
};
