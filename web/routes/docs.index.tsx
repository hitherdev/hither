import { createFileRoute } from "@tanstack/react-router";

import { DocsGuide } from "../components/docs-guide";
import { guideHead } from "../lib/guide-pages";

export const Route = createFileRoute("/docs/")({
  head: () => guideHead("getting-started"),
  component: () => <DocsGuide guide="getting-started" />,
});
