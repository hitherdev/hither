import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

import { siteIcon } from "../../src/shared/branding";
import { isPrerenderRequest, prerenderOrigin } from "./prerender";

export const siteName = "Hither";
export const siteTitle =
  "Hither · Your devices here, for your AI agents everywhere";
export const siteDescription =
  "Connect a Mac, Linux box, or private devbox once, and let Claude, ChatGPT, Codex, or any MCP agent safely reach your files, terminal, browser, desktop, and local MCPs. You approve every device locally.";

/** The deployment's public origin, so canonical URLs follow the host. */
export const siteOrigin = createIsomorphicFn()
  .server(() => {
    const request = getRequest();
    return isPrerenderRequest(request)
      ? prerenderOrigin
      : new URL(request.url).origin;
  })
  .client(() => window.location.origin);

const phoneAgent = /iPhone|iPad|Android/i;

/** Whether the visitor is on a phone, from the same user agent both sides see. */
export const onPhone = createIsomorphicFn()
  .server(() => phoneAgent.test(getRequest().headers.get("user-agent") ?? ""))
  .client(() => phoneAgent.test(navigator.userAgent));

/**
 * Canonical URL, description and social cards for an indexable page.
 * `markdown` names the page's Markdown alternate for agents.
 */
export function pageHead({
  path,
  title,
  description,
  markdown,
}: {
  path: string;
  title: string;
  description: string;
  markdown?: string;
}) {
  const origin = siteOrigin();
  const url = `${origin}${path}`;
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:url", content: url },
    ],
    links: [
      { rel: "canonical", href: url },
      ...(markdown
        ? [{ rel: "alternate", type: "text/markdown", href: markdown }]
        : []),
    ],
  };
}

/** WebSite, Organization and SoftwareApplication data for the home page. */
export function homeStructuredData() {
  const origin = siteOrigin();
  const organization = { "@id": `${origin}/#organization` };
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${origin}/#website`,
        name: siteName,
        url: `${origin}/`,
        description: siteDescription,
        publisher: organization,
      },
      {
        "@type": "Organization",
        ...organization,
        name: siteName,
        url: `${origin}/`,
        logo: `${origin}${siteIcon.path}`,
      },
      {
        "@type": "SoftwareApplication",
        name: siteName,
        url: `${origin}/`,
        description: siteDescription,
        applicationCategory: "UtilitiesApplication",
        operatingSystem: "macOS, Linux, Windows",
        publisher: organization,
      },
    ],
  };
}
