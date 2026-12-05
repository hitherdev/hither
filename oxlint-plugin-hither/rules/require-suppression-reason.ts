import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const DIRECTIVE_PATTERN =
  /^\s*\*?\s*(?:(?:oxlint|eslint)-(?:disable|enable)|@ts-(?:expect-error|ignore|nocheck))/u;
const TS_DIRECTIVE_PATTERN =
  /^\s*\*?\s*@ts-(?:expect-error|ignore|nocheck)(?![\w-])(.*)$/su;
const EMPTY_COMMENT_PATTERN = /^[\s*]*$/u;

function ownLineComments(
  comments: readonly ESTree.Comment[],
  lines: readonly string[]
): Map<number, ESTree.Comment> {
  const byEndLine = new Map<number, ESTree.Comment>();
  for (const comment of comments) {
    const { line, column } = comment.loc.start;
    if ((lines[line - 1] ?? "").slice(0, column).trim() === "") {
      byEndLine.set(comment.loc.end.line, comment);
    }
  }
  return byEndLine;
}

function explainedAbove(
  directive: ESTree.Comment,
  byEndLine: ReadonlyMap<number, ESTree.Comment>
): boolean {
  let above = byEndLine.get(directive.loc.start.line - 1);
  while (
    above &&
    (DIRECTIVE_PATTERN.test(above.value) ||
      EMPTY_COMMENT_PATTERN.test(above.value))
  ) {
    above = byEndLine.get(above.loc.start.line - 1);
  }
  return above !== undefined;
}

function hasTsReason(comment: ESTree.Comment): boolean {
  const after = TS_DIRECTIVE_PATTERN.exec(comment.value)?.[1];
  if (after === undefined) {
    return true;
  }
  return after.replace(/^[\s:-]+/u, "").trim().length > 0;
}

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: "Require every lint or type-checker suppression to say why.",
    },
  },
  create(context) {
    const { sourceCode } = context;

    function checkLintDirectives(
      byEndLine: ReadonlyMap<number, ESTree.Comment>
    ) {
      for (const directive of sourceCode.getDisableDirectives().directives) {
        if (
          directive.type === "enable" ||
          directive.justification?.trim() ||
          explainedAbove(directive.node, byEndLine)
        ) {
          continue;
        }
        context.report({
          loc: directive.node.loc,
          message:
            "Say why: end the directive with `-- reason` or explain it in a comment on the line above.",
        });
      }
    }

    function checkTsDirectives(
      comments: readonly ESTree.Comment[],
      byEndLine: ReadonlyMap<number, ESTree.Comment>
    ) {
      for (const comment of comments) {
        if (hasTsReason(comment) || explainedAbove(comment, byEndLine)) {
          continue;
        }
        context.report({
          loc: comment.loc,
          message:
            "Say why: write the reason after the directive or in a comment on the line above.",
        });
      }
    }

    return {
      Program() {
        const comments = sourceCode.getAllComments();
        const byEndLine = ownLineComments(comments, sourceCode.lines);
        checkLintDirectives(byEndLine);
        checkTsDirectives(comments, byEndLine);
      },
    };
  },
});
