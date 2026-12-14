import {
  downloadKey,
  downloadPattern,
  latestKey,
  latestPath,
} from "../shared/release";

/**
 * Serves helper releases from R2: the signed `latest.json` and immutable
 * archives. Helpers verify the signature themselves, so this route only
 * forwards stored bytes.
 */
export async function releaseRoute(
  request: Request,
  env: Env
): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path !== latestPath && !path.startsWith("/downloads/")) {
    return null;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const head = request.method === "HEAD";
  return path === latestPath
    ? await latestResponse(env, head)
    : await archiveResponse(env, path, head);
}

async function latestResponse(env: Env, head: boolean): Promise<Response> {
  const object = await env.RELEASES?.get(latestKey);
  if (!object) {
    return new Response("No release published", { status: 404 });
  }
  return new Response(head ? null : object.body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function archiveResponse(
  env: Env,
  path: string,
  head: boolean
): Promise<Response> {
  const match = downloadPattern.exec(path);
  const object =
    match && env.RELEASES
      ? await env.RELEASES.get(downloadKey(match[1]!, match[2]!))
      : null;
  if (!match || !object) {
    return new Response("Download unavailable", { status: 404 });
  }
  return new Response(head ? null : object.body, {
    headers: {
      "Content-Type": match[2]!.endsWith(".zip")
        ? "application/zip"
        : "application/gzip",
      "Content-Disposition": `attachment; filename="${match[2]}"`,
      // Helpers compare the length with the signed manifest before reading.
      "Content-Length": String(object.size),
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      ETag: object.httpEtag,
    },
  });
}
