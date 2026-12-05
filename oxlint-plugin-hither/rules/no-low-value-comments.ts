import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const TS_FILE_PATTERN = /\.[cm]?tsx?$/u;
const DIRECTIVE_PATTERN =
  /^\s*(?:(?:oxlint|eslint)-|@ts-|prettier-ignore|biome-ignore|c8 |istanbul |#(?:end)?region)/u;
const DIVIDER_LINE_PATTERN = /^(?:[-=*#~_/+]{3,}.*|.*[-=*#~_]{3,})$/u;
const TEST_STEP_PATTERN = /^(?:arrange|act|assert|given|when|then)\s*[:.]?$/iu;
const TASK_MARKER_PATTERN = /\b(?:TODO|FIXME|XXX|HACK)\b/u;
const TEST_MARKER_PATTERN = /^\s*(?:regression|quarantine):/u;
const TASK_LINK_PATTERN = /#\d+|https?:\/\//u;
const BARE_ISSUE_REF_PATTERN = /(?<![\w/&#-])#[1-9]\d{1,4}(?![\w-])/u;
const CODE_SPAN_PATTERN = /`[^`]*`/gu;
const MAX_COMMENT_LINES = 4;
const LICENSE_PATTERN =
  /^!|@license|\bcopyright\b|\bSPDX-License-Identifier\b/iu;
const JSDOC_TYPE_PATTERN = /^@(?:param|returns?|type|typedef)\s+\{/u;
const EMPTY_JSDOC_TAG_PATTERN = /^@(?:param(?:\s+\[?[\w$.]+\]?)?|returns?)$/u;
const COMMENTED_CODE_PATTERN =
  /^(?:(?:(?:const|let|var)\s+[\w${}[\], ]+=.*|import\s.+\sfrom\s+["'].+["']|(?:await\s+|return\s+)?[\w$.]+\(.*\)|[\w$.[\]]+\s*=\s*.+);|(?:if|for|while|switch)\s*\(.*\)\s*\{|\}(?:\s*else\s*\{)?)$/u;
const DECLARATION_PATTERN =
  /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:static\s+)?(?:readonly\s+)?(?:(?:const|let|var|function\*?|class|interface|type|enum)\s+)?([A-Za-z_$][\w$]*)\s*[?!]?\s*[:=(<{]/u;
const FILLER_WORDS = new Set(
  "a an the of for to in on at by with from and or is are be this that it its as get set return create new current value given whether".split(
    " "
  )
);

interface CommentGroup {
  comments: ESTree.Comment[];
  lines: string[];
}

function stem(word: string): string {
  return word.length > 3 ? word.replace(/([^s])s$/u, "$1") : word;
}

function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/gu) ?? [])
    .filter((word) => !FILLER_WORDS.has(word))
    .map(stem)
    .filter((word) => !FILLER_WORDS.has(word));
}

function identifierWords(name: string): string[] {
  return words(
    name
      .replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2")
      .replaceAll(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
  );
}

function commentLines(comment: ESTree.Comment): string[] {
  return comment.value
    .split("\n")
    .map((line) => line.replace(/^\s*\*?\s?/u, "").trim())
    .filter((line) => line !== "");
}

function groupComments(allComments: readonly ESTree.Comment[]): CommentGroup[] {
  const groups: CommentGroup[] = [];
  for (const comment of allComments) {
    const lastGroup = groups.at(-1);
    const previous = lastGroup?.comments.at(-1);
    const continues =
      comment.type === "Line" &&
      previous?.type === "Line" &&
      previous.loc.end.line === comment.loc.start.line - 1 &&
      previous.loc.start.column === comment.loc.start.column;
    if (continues && lastGroup) {
      lastGroup.comments.push(comment);
      lastGroup.lines.push(...commentLines(comment));
    } else {
      groups.push({ comments: [comment], lines: commentLines(comment) });
    }
  }
  return groups;
}

function restatesNextName(
  sourceLines: readonly string[],
  lastLine: number,
  lines: readonly string[]
): boolean {
  if (lines.some((line) => line.startsWith("@"))) {
    return false;
  }
  const name = DECLARATION_PATTERN.exec(sourceLines[lastLine] ?? "")?.[1];
  if (name === undefined) {
    return false;
  }
  const content = words(lines.join(" "));
  if (content.length === 0 || content.length > 6) {
    return false;
  }
  const nameWords = new Set(identifierWords(name));
  return content.every((word) => nameWords.has(word));
}

function checkMarkersAndJsdoc(
  text: string,
  lines: readonly string[],
  isTypeScript: boolean
): string | undefined {
  if (TASK_MARKER_PATTERN.test(text) && !TASK_LINK_PATTERN.test(text)) {
    return "Link the issue that tracks this, or drop the marker.";
  }
  if (
    !TASK_MARKER_PATTERN.test(text) &&
    !TEST_MARKER_PATTERN.test(text) &&
    BARE_ISSUE_REF_PATTERN.test(text.replaceAll(CODE_SPAN_PATTERN, ""))
  ) {
    return "Drop the PR or issue number; git history records it. Keep the reason.";
  }
  if (isTypeScript && lines.some((line) => JSDOC_TYPE_PATTERN.test(line))) {
    return "Drop the JSDoc type; TypeScript already has it.";
  }
  if (lines.some((line) => EMPTY_JSDOC_TAG_PATTERN.test(line))) {
    return "Drop the JSDoc tag that has no description.";
  }
  return undefined;
}

function checkLineNoise(
  isLine: boolean,
  lines: readonly string[]
): string | undefined {
  if (lines.some((line) => DIVIDER_LINE_PATTERN.test(line))) {
    return "Drop the section divider; split the file or let the code structure show the grouping.";
  }
  if (isLine && lines.length === 1 && TEST_STEP_PATTERN.test(lines[0] ?? "")) {
    return "Drop the test step label.";
  }
  if (isLine && lines.every((line) => COMMENTED_CODE_PATTERN.test(line))) {
    return "Delete commented-out code; git keeps the history.";
  }
  return undefined;
}

function findProblem(
  group: CommentGroup,
  sourceLines: readonly string[],
  isTypeScript: boolean
): string | undefined {
  const { comments, lines } = group;
  const [first] = comments;
  const last = comments.at(-1);
  if (
    !first ||
    !last ||
    lines.length === 0 ||
    comments.some((comment) => DIRECTIVE_PATTERN.test(comment.value))
  ) {
    return undefined;
  }
  const text = comments.map((comment) => comment.value).join("\n");
  const noise =
    checkLineNoise(first.type === "Line", lines) ??
    checkMarkersAndJsdoc(text, lines, isTypeScript);
  if (noise) {
    return noise;
  }
  if (restatesNextName(sourceLines, last.loc.end.line, lines)) {
    return "Drop the comment; it only repeats the name below it. Say why, or say nothing.";
  }
  if (lines.length > MAX_COMMENT_LINES && !LICENSE_PATTERN.test(text)) {
    return `Cut this to ${MAX_COMMENT_LINES} lines or fewer: keep the constraint, drop the background.`;
  }
  return undefined;
}

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Reject comments that repeat code, divide sections, narrate tests, or exceed 4 lines.",
    },
  },
  create(context) {
    const { sourceCode } = context;
    const isTypeScript = TS_FILE_PATTERN.test(context.filename);
    return {
      Program() {
        for (const group of groupComments(sourceCode.getAllComments())) {
          const message = findProblem(group, sourceCode.lines, isTypeScript);
          const [first] = group.comments;
          const last = group.comments.at(-1);
          if (message && first && last) {
            context.report({
              loc: { start: first.loc.start, end: last.loc.end },
              message,
            });
          }
        }
      },
    };
  },
});
