import { publicHostname } from "../oauth/client";

const maxWebhookUrlLength = 2048;

function allowedHostSet(raw: string | undefined): Set<string> {
  if (!raw) {
    return new Set();
  }
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean)
  );
}

function hasPathTraversal(address: string, url: URL): boolean {
  const withoutQuery = address.split("?", 1)[0] ?? address;
  const pathSection = withoutQuery.slice(url.origin.length);
  return /#|\\|(?:\/|%2f)(?:\.|%2e){1,2}(?:\/|%2f|$)/i.test(pathSection);
}

function hasUnsafeUrlParts(address: string, parsed: URL): boolean {
  return Boolean(
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    hasPathTraversal(address, parsed)
  );
}

function isServiceOriginHost(host: string, origin: string): boolean {
  const service = URL.parse(origin)?.hostname.toLowerCase();
  return Boolean(service && (host === service || host.endsWith(`.${service}`)));
}

function isPublicWebhookUrl(
  parsed: URL,
  host: string,
  origin: string
): boolean {
  if (parsed.protocol !== "https:" || parsed.port) {
    return false;
  }
  return publicHostname(host) && !isServiceOriginHost(host, origin);
}

/**
 * Validates a webhook destination URL using the same egress rules as CIMD
 * metadata fetches, while permitting query strings for receiver tokens.
 */
export function validateWebhookUrl(
  address: string,
  origin: string,
  allowedHostsRaw?: string
): { url: string; host: string } | null {
  if (!address || address.length > maxWebhookUrlLength) {
    return null;
  }
  const parsed = URL.parse(address);
  if (!parsed || hasUnsafeUrlParts(address, parsed)) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (allowedHostSet(allowedHostsRaw).has(host)) {
    const httpScheme =
      parsed.protocol === "https:" || parsed.protocol === "http:";
    return httpScheme ? { url: parsed.toString(), host } : null;
  }
  return isPublicWebhookUrl(parsed, host, origin)
    ? { url: parsed.toString(), host }
    : null;
}
