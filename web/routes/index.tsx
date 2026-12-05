import { createFileRoute } from "@tanstack/react-router";

import { LandingPage } from "../components/landing-page";
import {
  homeStructuredData,
  pageHead,
  siteDescription,
  siteTitle,
} from "../lib/site";

export const Route = createFileRoute("/")({
  validateSearch: ({ design }: Record<string, unknown>): { design?: "1" } => {
    if (design === undefined) {
      return {};
    }
    if (design !== "1" && design !== 1) {
      throw new Error("Invalid design search parameter");
    }
    return { design: "1" };
  },
  head: () => ({
    ...pageHead({
      path: "/",
      title: siteTitle,
      description: siteDescription,
      markdown: "/index.md",
    }),
    scripts: [
      {
        type: "application/ld+json",
        // Escape "<" so the JSON can never close the script element.
        children: JSON.stringify(homeStructuredData()).replaceAll(
          "<",
          "\\u003c"
        ),
      },
    ],
  }),
  component: Home,
});

function Home() {
  const { visitor } = Route.useRouteContext();
  return <LandingPage origin={visitor.origin} />;
}
