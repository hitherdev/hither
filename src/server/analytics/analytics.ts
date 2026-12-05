import { waitUntil } from "cloudflare:workers";

import type { BrowserEvent, ServerEvent } from "../../shared/product-events";

/**
 * Each purpose gets its own HMAC domain, so a connection's pseudonym never
 * matches its agent's: a setup funnel can't be joined to later work.
 */
type Purpose = "connection" | "agent" | "oauth";
export interface Milestone {
  purpose: Purpose;
  id: string;
  data: ServerEvent;
}
type Defer = (promise: Promise<unknown>) => void;
type Keyed = Pick<Env, "BETTER_AUTH_SECRET">;

const hosts = new Set(["https://us.i.posthog.com", "https://eu.i.posthog.com"]);
function posthog(env: Pick<Env, "POSTHOG_PROJECT_TOKEN" | "POSTHOG_HOST">) {
  const host = env.POSTHOG_HOST ?? "https://us.i.posthog.com";
  if (!env.POSTHOG_PROJECT_TOKEN || !hosts.has(host)) {
    return null;
  }
  return { token: env.POSTHOG_PROJECT_TOKEN, host };
}
type PostHog = NonNullable<ReturnType<typeof posthog>>;

const keys = new Map<string, Promise<CryptoKey>>();
async function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    keys.set(secret, key);
  }
  return await key;
}

/** A stable `purpose:<hex>` stand-in for an ID; the ID can't be recovered from it. */
export async function pseudonym(
  env: Keyed,
  purpose: Purpose,
  id: string
): Promise<string> {
  const key = await hmacKey(
    env.BETTER_AUTH_SECRET ?? "hither-local-analytics-key"
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`hither-analytics/${purpose}\n${id}`)
  );
  const hex = [...new Uint8Array(mac)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${purpose}:${hex}`;
}

/** Sends milestones after the response; delivery never blocks or fails a request. */
export function track(
  env: Env,
  milestones: Milestone[],
  defer: Defer = waitUntil
): void {
  const config = posthog(env);
  if (!config || milestones.length === 0) {
    return;
  }
  defer(
    Promise.all(
      milestones.map(async ({ purpose, id, data }) => ({
        distinctId: await pseudonym(env, purpose, id),
        data,
      }))
    )
      .then(async (rows) => await deliver(config, rows))
      .catch((error: unknown) => {
        console.warn("analytics_delivery_failed", {
          name: error instanceof Error ? error.name : "UnknownError",
        });
      })
  );
}

/** A browser event, rebuilt here: nothing from the browser's request is forwarded. */
export function trackBrowserEvent(env: Env, event: BrowserEvent): void {
  const config = posthog(env);
  if (!config) {
    return;
  }
  const row =
    event.event === "setup_opened"
      ? {
          distinctId: event.connection,
          data: { event: event.event, form_factor: event.form_factor },
        }
      : {
          distinctId: event.visitor,
          data: {
            event: event.event,
            app: event.app,
            surface: event.surface,
            action: event.action,
          },
        };
  waitUntil(deliver(config, [row]));
}

function capture(distinctId: string, data: ServerEvent, timestamp: string) {
  const { event, ...properties } = data;
  return {
    event,
    timestamp,
    properties: {
      ...properties,
      distinct_id: distinctId,
      $process_person_profile: false,
      $geoip_disable: true,
      $ip: null,
    },
  };
}

async function deliver(
  config: PostHog,
  rows: { distinctId: string; data: ServerEvent }[]
): Promise<void> {
  const timestamp = new Date().toISOString();
  const events = rows.map((row) =>
    capture(row.distinctId, row.data, timestamp)
  );
  const [single] = events;
  const body =
    events.length === 1 && single
      ? { api_key: config.token, ...single }
      : { api_key: config.token, batch: events };
  try {
    const response = await fetch(
      `${config.host}${events.length === 1 ? "/i/v0/e/" : "/batch/"}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(3000),
        redirect: "manual",
      }
    );
    await response.body?.cancel();
    if (!response.ok) {
      console.warn("analytics_delivery_failed", { status: response.status });
    }
  } catch (error) {
    console.warn("analytics_delivery_failed", {
      name: error instanceof Error ? error.name : "UnknownError",
      message:
        error instanceof Error
          ? error.message.replaceAll(config.token, "[redacted]")
          : "Unknown delivery error",
    });
  }
}
