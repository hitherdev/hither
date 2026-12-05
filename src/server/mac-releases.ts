import { macRelease } from "../shared/mac-release";

async function latestRelease(env: Env) {
  if (!env.RELEASES) {
    return null;
  }
  const object = await env.RELEASES.get("mac/latest.json");
  if (!object) {
    return null;
  }
  const parsed = macRelease.safeParse(await object.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}
export async function macReleaseRoute(
  request: Request,
  env: Env
): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path === "/checksums.json") {
    return await checksumsManifest(request, env);
  }
  if (!path.startsWith("/downloads/mac/")) {
    return null;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const match =
    /^\/downloads\/mac\/(\d+\.\d+\.\d+)\/(Hither-mac-(arm64|x64)\.zip)$/.exec(
      path
    );
  if (!match || !env.RELEASES) {
    return new Response("Download unavailable", { status: 404 });
  }
  const object = await env.RELEASES.get(`mac/${match[1]}/${match[2]}`);
  if (!object) {
    return new Response("Download unavailable", { status: 404 });
  }
  return new Response(request.method === "HEAD" ? null : object.body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${match[2]}"`,
      "Content-Length": String(object.size),
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      ETag: object.httpEtag,
    },
  });
}

async function checksumsManifest(request: Request, env: Env) {
  const response = await env.ASSETS.fetch(request);
  if (!response.ok) {
    return response;
  }
  const checksums: unknown = await response.json();
  const mac = await latestRelease(env);
  return Response.json(
    { ...(checksums as Record<string, unknown>), ...(mac ? { mac } : {}) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
