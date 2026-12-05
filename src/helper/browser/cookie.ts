export interface BrowserCookie {
  url: string;
  name: string;
  value: string;
  domain?: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  partitionKey?: { topLevelSite: string; hasCrossSiteAncestor: boolean };
  expires?: number;
  sameSite?: "None" | "Lax" | "Strict";
}

export interface CookieRead {
  cookies: BrowserCookie[];
  skipped: number;
  skippedReasons: Record<string, number>;
}

export function cookieScope(host: string, path: string, secure: boolean) {
  const bare = host.startsWith(".") ? host.slice(1) : host;
  const authority =
    bare.includes(":") && !bare.startsWith("[") ? `[${bare}]` : bare;
  return {
    url: `${secure ? "https" : "http"}://${authority}${path}`,
    ...(host.startsWith(".") ? { domain: host } : {}),
  };
}

export function cookieSameSite(
  value: number | null
): BrowserCookie["sameSite"] {
  return (["None", "Lax", "Strict"] as const)[value ?? -1];
}
