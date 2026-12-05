// Syncs skills/hither into each plugins/<app>/ copy with {{origin}} rewritten
// to https://hither.dev (plugin installers reject paths outside the plugin).
// Pass `--check` to verify manifest parity, internal doc links, and sync.
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const source = "skills/hither";
const origin = "https://hither.dev";
const plugins = ["claude-code", "codex", "cursor", "pi"];

async function snapshot(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = new Map();
  for (const entry of entries.filter((item) => item.isFile())) {
    const path = join(entry.parentPath, entry.name);
    const text = await readFile(path, "utf-8");
    files.set(path.slice(dir.length), text);
  }
  return files;
}

async function differs(expected, dir) {
  const actual = await snapshot(dir).catch(() => new Map());
  if (actual.size !== expected.size) {
    return true;
  }
  return [...expected].some(([path, text]) => actual.get(path) !== text);
}

function headingId(text) {
  const explicit = /^(.*?)\s*\{#([a-z0-9-]+)\}$/.exec(text);
  if (explicit) {
    return explicit[2];
  }
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
}

function anchorsOf(markdown) {
  const withoutCode = markdown.replaceAll(/^```[\s\S]*?^```/gm, "");
  return new Set(
    [...withoutCode.matchAll(/^#{1,6} (.+)$/gm)].map(([, text]) =>
      headingId(text)
    )
  );
}

function resolveDocTarget(fromPath, rawTarget) {
  const [target, anchor] = rawTarget.split("#");
  if (target === "") {
    return { file: fromPath, anchor };
  }
  if (target === "{{origin}}/skill.md") {
    return { file: "/SKILL.md", anchor };
  }
  if (target.startsWith("http") || target.startsWith("{{origin}}")) {
    return null;
  }
  if (!target.endsWith(".md")) {
    return null;
  }
  const base = fromPath.startsWith("/references/") ? "/references/" : "/";
  const normalized = target.startsWith("references/")
    ? `/${target}`
    : `${base}${target}`;
  return { file: normalized, anchor };
}

async function manifestGuideKeys() {
  const text = await readFile("src/shared/guides.ts", "utf-8");
  const block = /export const guideMetadata = \{([\s\S]*?)\} as const/.exec(
    text
  )?.[1];
  if (!block) {
    throw new Error("Could not locate guideMetadata in src/shared/guides.ts");
  }
  return [...block.matchAll(/^ {2}(?:"([a-z-]+)"|([a-z]+)):\s*\{$/gm)].map(
    (match) => match[1] ?? match[2]
  );
}

async function validateGuides(rawFiles) {
  const errors = [];
  const manifestKeys = new Set(await manifestGuideKeys());
  const diskKeys = new Set(
    [...rawFiles.keys()]
      .filter((path) => path.startsWith("/references/") && path.endsWith(".md"))
      .map((path) => path.slice("/references/".length, -".md".length))
  );
  for (const key of manifestKeys) {
    if (!diskKeys.has(key)) {
      errors.push(`Manifest guide missing file: references/${key}.md`);
    }
  }
  for (const key of diskKeys) {
    if (!manifestKeys.has(key)) {
      errors.push(
        `Reference file missing from src/shared/guides.ts: references/${key}.md`
      );
    }
  }
  const anchorsByFile = new Map(
    [...rawFiles].map(([path, text]) => [path, anchorsOf(text)])
  );
  for (const [path, text] of rawFiles) {
    if (/https?:\/\/hither\.dev\b/.test(text)) {
      errors.push(`Hardcoded origin in ${path}: use {{origin}} instead.`);
    }
    if (text.includes("\u2014")) {
      errors.push(`Em dash in ${path}: avoid em dashes in shipped copy.`);
    }
    if (/@hither\/sdk|packages\/sdk/.test(text)) {
      errors.push(
        `Internal SDK reference in ${path}: never mention @hither/sdk in public guides.`
      );
    }
    const withoutCode = text.replaceAll(/^```[\s\S]*?^```/gm, "");
    for (const [, target] of withoutCode.matchAll(/\]\(([^)\s]+)\)/g)) {
      const resolved = resolveDocTarget(path, target);
      if (!resolved) {
        continue;
      }
      const anchors = anchorsByFile.get(resolved.file);
      if (!anchors) {
        errors.push(`Broken doc link in ${path}: ${target}`);
        continue;
      }
      if (resolved.anchor && !anchors.has(resolved.anchor)) {
        errors.push(`Broken anchor in ${path}: ${target}`);
      }
    }
  }
  return errors;
}

const rawSource = await snapshot(source);
const expected = new Map(
  [...rawSource].map(([path, text]) => [
    path,
    text.replaceAll("{{origin}}", origin),
  ])
);
const targets = plugins.map((plugin) => join("plugins", plugin, source));

if (process.argv.includes("--check")) {
  const guideErrors = await validateGuides(rawSource);
  const stale = [];
  for (const target of targets) {
    if (await differs(expected, target)) {
      stale.push(target);
    }
  }
  if (guideErrors.length > 0) {
    console.error(guideErrors.join("\n"));
  }
  if (stale.length > 0) {
    console.error(
      `Out of date: ${stale.join(", ")}. Run node scripts/sync-plugins.mjs.`
    );
  }
  if (guideErrors.length > 0 || stale.length > 0) {
    process.exit(1);
  }
} else {
  for (const target of targets) {
    await rm(target, { recursive: true, force: true });
    for (const [path, text] of expected) {
      await mkdir(dirname(target + path), { recursive: true });
      await writeFile(target + path, text);
    }
  }
}
