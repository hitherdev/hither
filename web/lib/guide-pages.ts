import { guideMetadata } from "../../src/shared/guides";
import type { GuideName } from "../../src/shared/guides";
import { pageHead } from "./site";

export function guidePath(name: GuideName) {
  return name === "getting-started" ? "/docs" : `/docs/${name}`;
}

/** The route tree needs guide metadata before it loads any Markdown. */
export function guideHead(name: GuideName) {
  const { title, description } = guideMetadata[name];
  return pageHead({
    path: guidePath(name),
    title: `${title} · Hither docs`,
    description,
    markdown: `/docs/${name}.md`,
  });
}
