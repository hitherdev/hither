import geistLatinWoff2 from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import { QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  Scripts,
  Outlet,
  Link,
} from "@tanstack/react-router";

import { favicon } from "../../src/shared/branding";
import newsreaderLatinWoff2 from "../assets/fonts/newsreader-420.woff2?url";
import { HandoffToaster } from "../components/handoff-toast";
import { aiCatalogPath } from "../lib/discovery-paths";
import {
  onPhone,
  siteDescription,
  siteName,
  siteOrigin,
  siteTitle,
} from "../lib/site";

import styles from "../styles.css?url";

const messagePage = "mx-auto my-[100px] max-w-[560px] p-[25px]";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()(
  {
    beforeLoad: () => ({
      visitor: { origin: siteOrigin(), phone: onPhone() },
    }),
    head: () => ({
      meta: [
        { charSet: "utf-8" },
        { name: "viewport", content: "width=device-width, initial-scale=1" },
        { title: siteTitle },
        { name: "description", content: siteDescription },
        { name: "referrer", content: "no-referrer" },
        { property: "og:site_name", content: siteName },
        {
          property: "og:title",
          content: "Your devices here, for your AI agents everywhere",
        },
        {
          property: "og:description",
          content:
            "Connect a Mac, Linux box, or private devbox once. Let any AI agent safely reach your files, terminal, browser, desktop, and local MCPs.",
        },
        {
          property: "og:image",
          content: `${siteOrigin()}/brand/hither-social.png`,
        },
        {
          property: "og:image:alt",
          content: "Hither: Your devices here, for your AI agents everywhere.",
        },
        { property: "og:type", content: "website" },
        { name: "twitter:card", content: "summary_large_image" },
      ],
      links: [
        {
          rel: "preload",
          as: "font",
          type: "font/woff2",
          crossOrigin: "anonymous",
          href: newsreaderLatinWoff2,
        },
        {
          rel: "preload",
          as: "font",
          type: "font/woff2",
          crossOrigin: "anonymous",
          href: geistLatinWoff2,
        },
        { rel: "stylesheet", href: styles },
        {
          rel: "icon",
          type: "image/png",
          sizes: favicon.sizes,
          href: favicon.path,
        },
        { rel: "ai-catalog", type: "application/json", href: aiCatalogPath },
        { rel: "describedby", type: "text/plain", href: "/llms.txt" },
      ],
    }),
    component: Root,
    notFoundComponent: () => (
      <main className={messagePage}>
        <h1>Page not found</h1>
        <p className="my-5">
          Return home for connection instructions, or open your invitation link.
        </p>
        <Link to="/" className="text-primary">
          Back to Hither
        </Link>
      </main>
    ),
    errorComponent: () => (
      <main className={messagePage}>
        <h1>Could not load this page</h1>
        <p className="my-5">
          Refresh to check the current state before trying the action again.
        </p>
        <button
          type="button"
          className="text-primary"
          onClick={() => {
            window.location.reload();
          }}
        >
          Refresh page
        </button>
      </main>
    ),
  }
);

function Root() {
  const { queryClient } = Route.useRouteContext();
  return (
    <html lang="en" data-console-theme="dark" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <QueryClientProvider client={queryClient}>
          <Outlet />
          <HandoffToaster />
        </QueryClientProvider>
        <Scripts />
      </body>
    </html>
  );
}
