import { parse, serialize } from "hono/utils/cookie";

const bookmarkCookie = "__Host-hither-d1-bookmark";
const browserOAuthPaths = new Set([
  "/api/auth/oauth2/authorize",
  "/api/auth/oauth2/end-session",
  "/api/auth/oauth2/end-session/confirm",
]);

function usesBookmarkCookie(request: Request) {
  if (request.headers.has("Authorization")) {
    return false;
  }
  const path = new URL(request.url).pathname;
  if (path.startsWith("/api/auth/oauth2/")) {
    return browserOAuthPaths.has(path);
  }
  if (path.startsWith("/api/")) {
    return (
      path.startsWith("/api/console") ||
      path.startsWith("/api/auth/") ||
      path === "/api/agent-claims/confirm"
    );
  }
  return path !== "/mcp" && !path.startsWith("/.well-known/");
}

export async function withRequestDatabase(
  request: Request,
  env: WorkerEnv,
  respond: (env: Env) => Promise<Response>
): Promise<Response> {
  const browser = usesBookmarkCookie(request);
  const previous = browser
    ? parse(request.headers.get("Cookie") ?? "", bookmarkCookie)[bookmarkCookie]
    : undefined;
  const session = env.DB.withSession(
    browser ? previous || "first-unconstrained" : "first-primary"
  );
  const response = await respond({ ...env, DB: session });
  if (!browser) {
    return response;
  }
  const bookmark = session.getBookmark();
  if (!bookmark || bookmark === previous) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.append(
    "Set-Cookie",
    serialize(bookmarkCookie, bookmark, {
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
      path: "/",
    })
  );
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
