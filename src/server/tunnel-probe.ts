import { failure, secretMatches } from "./http";

const maxBytes = 64 * 1024 ** 2;

function probeSize(request: Request): number {
  return request.method === "POST"
    ? Number(request.headers.get("Content-Length"))
    : Number(new URL(request.url).searchParams.get("size"));
}

function probeResponse(upstream: Response): Response {
  if (upstream.status >= 300 && upstream.status < 400) {
    return failure("tunnel_probe_redirect", 502);
  }
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Type": "application/octet-stream",
  });
  for (const name of ["Content-Length", "X-Content-SHA256"]) {
    if (upstream.headers.has(name)) {
      headers.set(name, upstream.headers.get(name)!);
    }
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

function probeRequest(
  request: Request,
  size: number,
  secret: string
): RequestInit {
  return {
    method: request.method,
    headers: {
      "X-Probe-Key": secret,
      ...(request.method === "POST" ? { "Content-Length": String(size) } : {}),
    },
    body: request.method === "POST" ? request.body : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(60_000),
  };
}

// Operator diagnostics against one fixed synthetic origin. This is not a
// device file API: agent credentials never authorize it or choose its target.
export async function tunnelProbe(
  request: Request,
  env: Env
): Promise<Response> {
  if (
    !(await secretMatches(
      request.headers.get("X-Admin-Token") ?? "",
      env.ADMIN_TOKEN
    ))
  ) {
    return failure("unauthorized", 401);
  }
  if (!env.TRANSFER_PROBE || !env.TUNNEL_PROBE_SECRET) {
    return failure("tunnel_probe_unconfigured", 503);
  }
  const size = probeSize(request);
  if (!Number.isSafeInteger(size) || size < 1 || size > maxBytes) {
    return failure("invalid_probe_size", 400);
  }
  let upstream: Response;
  try {
    upstream = await env.TRANSFER_PROBE.fetch(
      `http://transfer-probe/probe?size=${size}`,
      probeRequest(request, size, env.TUNNEL_PROBE_SECRET)
    );
  } catch {
    return failure("tunnel_probe_offline", 503);
  }
  return probeResponse(upstream);
}
