import { createFileRoute, notFound } from "@tanstack/react-router";

import { isGuideName } from "../../src/shared/guides";
import { DocsGuide } from "../components/docs-guide";
import { guideHead } from "../lib/guide-pages";

export const Route = createFileRoute("/docs/$guide")({
  loader: ({ params }) => {
    if (!isGuideName(params.guide)) {
      throw notFound();
    }
    return params.guide;
  },
  head: ({ loaderData }) => (loaderData ? guideHead(loaderData) : {}),
  component: GuideRoute,
});

function GuideRoute() {
  return <DocsGuide guide={Route.useLoaderData()} />;
}
