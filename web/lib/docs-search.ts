import MiniSearch from "minisearch";

import { agentGuides, guideHeading, guidePath, resolveDoc } from "./agent-docs";
import type { GuideName } from "./agent-docs";

/** One searchable line of a guide, in the shape Fumadocs' search dialog reads. */
interface SearchEntry {
  id: string;
  url: string;
  type: "page" | "heading" | "text";
  content: string;
  breadcrumbs?: string[];
}

const maxResults = 30;

/** Markdown inline syntax a search result shouldn't show. */
function plainText(line: string) {
  return line
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll(/[`*_>|]/g, " ")
    .replaceAll(/^\s*(?:[-+]|\d+\.)\s+/g, "")
    .replaceAll(/\s+/g, " ")
    .trim();
}

function guideEntries(name: GuideName): SearchEntry[] {
  const guide = agentGuides[name];
  const page = guidePath(name);
  const entries: SearchEntry[] = [
    { id: page, url: page, type: "page", content: guide.title },
  ];
  let anchor = page;
  let section = guide.title;
  let inCode = false;
  for (const [index, line] of guide.body.split("\n").entries()) {
    if (line.startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    const heading = /^#{2,3} (.+)$/.exec(line);
    if (!inCode && heading?.[1]) {
      const { id, label } = guideHeading(heading[1]);
      anchor = `${page}#${id}`;
      section = plainText(label);
      entries.push({
        id: anchor,
        url: anchor,
        type: "heading",
        content: section,
        breadcrumbs: [guide.title],
      });
      continue;
    }
    const text = inCode ? line.trim() : plainText(line);
    if (text.length > 2 && !line.startsWith("# ") && !/^[\s|:-]+$/.test(line)) {
      entries.push({
        id: `${page}:${index}`,
        url: anchor,
        type: "text",
        content: text,
        breadcrumbs: [guide.title, section],
      });
    }
  }
  return entries;
}

// Built on the first search, so Worker startup doesn't pay for it.
let index: MiniSearch<SearchEntry> | undefined;

function searchIndex() {
  if (!index) {
    index = new MiniSearch<SearchEntry>({
      fields: ["content"],
      storeFields: ["url", "type", "content", "breadcrumbs"],
      // Lines that match more of the words rank first. A word also matches
      // as a prefix or with a small typo, so half-typed queries find results.
      searchOptions: { prefix: true, fuzzy: 0.2 },
    });
    index.addAll(
      (Object.keys(agentGuides) as GuideName[]).flatMap(guideEntries)
    );
  }
  return index;
}

/** The best-ranked guide lines for a query, with hosted URLs filled in. */
function search(query: string, origin: string): SearchEntry[] {
  return searchIndex()
    .search(query)
    .slice(0, maxResults)
    .map((hit) => ({
      id: String(hit.id),
      url: hit.url as string,
      type: hit.type as SearchEntry["type"],
      content: resolveDoc(hit.content as string, origin),
      breadcrumbs: hit.breadcrumbs as string[] | undefined,
    }));
}

/** GET /docs-search?query=… for the docs search dialog. */
export function docsSearch(request: Request): Response | null {
  const url = new URL(request.url);
  if (url.pathname !== "/docs-search") {
    return null;
  }
  const query = url.searchParams.get("query")?.trim() ?? "";
  return Response.json(query ? search(query, url.origin) : [], {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
