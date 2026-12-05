import type { McpServer } from "@modelcontextprotocol/server";
import {
  SkillsExtension,
  skillEntry,
} from "@modelcontextprotocol/server/ext/skills";
import type { Skill } from "@modelcontextprotocol/server/ext/skills";
import { z } from "zod";

import { ApiError } from "../shared/api-error";
import { guideTopics, isGuideName } from "../shared/guides";
import type { GuideName } from "../shared/guides";

export const guideInput = z
  .object({
    topic: z
      .enum(guideTopics)
      .describe("Omit for the main Hither skill.")
      .optional(),
  })
  .strict();

const skillUri = "skill://hither/";

function skillPath(topic?: GuideName) {
  return topic ? `references/${topic}.md` : "SKILL.md";
}

function unavailable(origin: string, topic?: GuideName) {
  return new ApiError("guide_unavailable", 503, {
    next: `Read ${origin}/${topic ? `docs/${topic}.md` : "skill.md"}.`,
  });
}

async function skillMarkdown(
  assets: Fetcher,
  origin: string,
  topic?: GuideName
) {
  const response = await assets.fetch(
    `${origin}/skills/hither/${skillPath(topic)}`
  );
  if (!response.ok) {
    throw unavailable(origin, topic);
  }
  return (await response.text()).replaceAll("{{origin}}", origin);
}

interface PackagedSkill {
  skill: Skill;
  files: Map<string, string>;
}

/**
 * Resolved skills per isolate and origin. Holding the value, not a shared
 * promise, keeps a cancelled request from stalling others; misses that race
 * each load their own copy, and a failed load caches nothing.
 */
const packaged = new Map<string, PackagedSkill>();

async function packagedSkill(
  assets: Fetcher,
  origin: string
): Promise<PackagedSkill> {
  const known = packaged.get(origin);
  if (known) {
    return known;
  }
  const files = await Promise.all(
    [undefined, ...guideTopics].map(
      async (topic) =>
        [skillPath(topic), await skillMarkdown(assets, origin, topic)] as const
    )
  );
  const loaded = {
    skill: await skillEntry("hither", Object.fromEntries(files)),
    files: new Map(files.map(([path, text]) => [skillUri + path, text])),
  };
  packaged.set(origin, loaded);
  return loaded;
}

export async function guideText(
  assets: Fetcher,
  origin: string,
  topic?: GuideName
) {
  let text: string | undefined;
  try {
    const { files } = await packagedSkill(assets, origin);
    text = files.get(skillUri + skillPath(topic));
  } catch (error) {
    // Point at the topic asked for, not whichever file failed to load.
    throw error instanceof ApiError ? unavailable(origin, topic) : error;
  }
  if (text === undefined) {
    throw unavailable(origin, topic);
  }
  return text.replaceAll(
    /\]\((?:references\/)?([a-z-]+)\.md(#[a-z0-9-]+)?\)/g,
    (link, name: string, anchor: string | undefined) =>
      isGuideName(name) ? `](${origin}/docs/${name}.md${anchor ?? ""})` : link
  );
}

function skillsExtension(assets: Fetcher, origin: string) {
  const load = async () => await packagedSkill(assets, origin);
  return new SkillsExtension({
    cacheHint: { ttlMs: 300_000, cacheScope: "public" },
    source: {
      list: async () => ({ skills: [(await load()).skill] }),
      get: async (uri) => {
        const { skill } = await load();
        return skill.uri === uri ? skill : undefined;
      },
      read: async (uri) => {
        const text = (await load()).files.get(uri);
        return text === undefined
          ? undefined
          : { text, mimeType: "text/markdown" };
      },
    },
  });
}

export function registerGuides(server: McpServer, env: Env, origin: string) {
  for (const topic of [undefined, ...guideTopics]) {
    const uri = `hither://guides/${topic ?? "skill"}`;
    server.registerResource(
      topic ?? "Hither skill",
      uri,
      { mimeType: "text/markdown" },
      async () => ({
        contents: [
          {
            uri,
            mimeType: "text/markdown",
            text: await guideText(env.ASSETS, origin, topic),
          },
        ],
      })
    );
  }
  skillsExtension(env.ASSETS, origin).attach(server);
}
