import { z } from "zod";

import { oauthBody } from "./body";

// Published metadata may add grants and responses, but must support ours.
const metadata = z.object({
  client_name: z.string().trim().min(1).max(200).default("MCP client"),
  redirect_uris: z.array(z.url().max(2048)).min(1).max(20),
  token_endpoint_auth_method: z.string().default("none"),
  token_endpoint_auth_methods_supported: z
    .array(z.string())
    .min(1)
    .max(10)
    .optional(),
  jwks_uri: z.url().max(2048).optional(),
  jwks: z
    .object({ keys: z.array(z.looseObject({})).min(1).max(20) })
    .optional(),
  token_endpoint_auth_signing_alg: z.string().max(20).optional(),
  grant_types: z
    .array(z.string().min(1))
    .refine((values) => values.includes("authorization_code"))
    .optional(),
  response_types: z
    .array(z.string().min(1))
    .refine((values) => values.includes("code"))
    .optional(),
});

export function publicHostname(hostname: string) {
  // Reject every IP literal, including URL-normalized numeric IPv4 and IPv6,
  // and local/special-use names. DNS rebinding is blocked by Workers' public
  // Internet fetch network policy, not by a separate racy DNS lookup.
  return (
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(hostname) &&
    !/^[\d.]+$/.test(hostname) &&
    !/\.(localhost|local|internal|home|lan|invalid|test)$/i.test(hostname)
  );
}

/** Exact HTTPS callbacks on public hosts, or loopback HTTP for native apps. */
export function redirectAllowed(uri: string) {
  const url = URL.parse(uri);
  if (!url || uri.includes("#") || url.username || url.password) {
    return false;
  }
  if (url.protocol === "http:") {
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  }
  return url.protocol === "https:" && publicHostname(url.hostname);
}

// A metadata document has no shared secret, so its client is either public
// or signs token requests with a published key, as ChatGPT does. Better Auth
// verifies the signature. Honour the client's preference when we can.
function authMethod(client: z.infer<typeof metadata>) {
  const keys = Boolean(client.jwks_uri ?? client.jwks);
  const offered = client.token_endpoint_auth_methods_supported ?? [
    client.token_endpoint_auth_method,
  ];
  if (client.token_endpoint_auth_method === "private_key_jwt" && keys) {
    return "private_key_jwt";
  }
  if (offered.includes("none")) {
    return "none";
  }
  if (offered.includes("private_key_jwt") && keys) {
    return "private_key_jwt";
  }
  throw new TypeError("client metadata offers no supported client method");
}

function parseMetadata(value: unknown) {
  const parsed = metadata.safeParse(value);
  if (!parsed.success) {
    throw new TypeError("client metadata is malformed");
  }
  if (!parsed.data.redirect_uris.every(redirectAllowed)) {
    throw new TypeError("client metadata lists an unsafe redirect");
  }
  const method = authMethod(parsed.data);
  return {
    ...parsed.data,
    token_endpoint_auth_method: method,
    token_endpoint_auth_methods_supported: [method],
  };
}

// Better Auth fetches a private_key_jwt client's jwks_uri through this same
// transport and validates the keys itself.
const keySet = z.object({ keys: z.array(z.looseObject({})).min(1).max(20) });

/** An HTTPS document URL with a path and nothing that changes where it goes. */
function plainDocumentUrl(url: URL, address: string) {
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    !url.search &&
    !url.port &&
    url.pathname !== "/" &&
    !/#|\\|(?:\/|%2f)(?:\.|%2e){1,2}(?:\/|%2f|$)/i.test(address)
  );
}

// Better Auth's CIMD checks run first; this keeps our stricter address rules,
// such as refusing our own host and custom ports, at the network boundary.
function metadataAddressAllowed(address: string, origin: string) {
  const url = URL.parse(address);
  const service = new URL(origin).hostname;
  return (
    url !== null &&
    plainDocumentUrl(url, address) &&
    publicHostname(url.hostname) &&
    url.hostname !== service &&
    !url.hostname.endsWith(`.${service}`)
  );
}

// RFC 8252 permits an ephemeral port, while the registered host stays binding.
export function redirectMatches(
  registered: string,
  requested: string
): boolean {
  if (registered === requested) {
    return true;
  }
  const expected = new URL(registered);
  if (
    expected.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(expected.hostname)
  ) {
    return false;
  }
  const port =
    /^(http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]))(?::[0-9]+)?(?=\/)/;
  return registered.replace(port, "$1") === requested.replace(port, "$1");
}

// CIMD revalidates with these request headers and reads its freshness and
// validators from these response headers.
const conditionalHeaders = ["If-None-Match", "If-Modified-Since"];
const cacheHeaders = [
  "ETag",
  "Last-Modified",
  "Cache-Control",
  "Expires",
  "Age",
  "Date",
  "Vary",
];

function copyHeaders(from: Headers, names: string[], to = new Headers()) {
  for (const name of names) {
    const value = from.get(name);
    if (value !== null) {
      to.set(name, value);
    }
  }
  return to;
}

// Workers public fetch provides the network boundary; never use a VPC binding here.
export function metadataTransport(origin: string) {
  return async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const address = input instanceof Request ? input.url : String(input);
    if (!metadataAddressAllowed(address, origin)) {
      throw new TypeError("client metadata address is not public");
    }
    const response = await fetch(address, {
      method: init?.method ?? "GET",
      redirect: "manual",
      headers: copyHeaders(
        new Headers(init?.headers),
        conditionalHeaders,
        new Headers({ Accept: "application/json" })
      ),
      signal: AbortSignal.any([
        AbortSignal.timeout(5000),
        ...(init?.signal ? [init.signal] : []),
      ]),
    });
    const headers = copyHeaders(response.headers, cacheHeaders);
    if (response.status === 304) {
      return new Response(null, { status: 304, headers });
    }
    const value = await metadataJson(response);
    return Response.json(publishedDocument(value, address), { headers });
  };
}

async function metadataJson(response: Response): Promise<unknown> {
  if (
    !response.ok ||
    !response.headers
      .get("Content-Type")
      ?.toLowerCase()
      .includes("application/json")
  ) {
    throw new TypeError("client metadata response is not JSON");
  }
  return JSON.parse(await oauthBody(response, 5120));
}

/** A client's key set as published, or its metadata in the shape we support. */
function publishedDocument(value: unknown, address: string) {
  const keys = keySet.safeParse(value);
  if (keys.success) {
    return keys.data;
  }
  const client = parseMetadata(value);
  const identity = z.object({ client_id: z.literal(address) }).parse(value);
  return {
    ...client,
    ...identity,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };
}
