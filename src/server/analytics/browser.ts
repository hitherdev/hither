import { browserEvent } from "../../shared/product-events";
import { body, failure, hash } from "../http";
import { trackBrowserEvent } from "./analytics";

/**
 * First-party endpoint for the site's two browser events. It answers at once
 * and rebuilds the PostHog event itself, so no header, cookie, or IP leaves.
 */
export async function productEventRoute(
  request: Request,
  env: Env
): Promise<Response> {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return failure("invalid_origin", 403);
  }
  const key = await hash(request.headers.get("CF-Connecting-IP") ?? "local");
  if (!(await env.EVENTS_RATE_LIMIT.limit({ key })).success) {
    return failure("rate_limited", 429);
  }
  const parsed = browserEvent.safeParse(await body(request).catch(() => null));
  if (!parsed.success) {
    return failure("invalid_event", 400);
  }
  trackBrowserEvent(env, parsed.data);
  return new Response(null, { status: 204 });
}
