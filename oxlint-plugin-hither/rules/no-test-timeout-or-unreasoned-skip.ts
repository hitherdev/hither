import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { getPropertyName, unwrapExpression } from "../utils.ts";

const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const TEST_FUNCTIONS = new Set(["describe", "it", "suite", "test"]);
const HOOK_FUNCTIONS = new Set([
  "afterAll",
  "afterEach",
  "beforeAll",
  "beforeEach",
]);
const FOCUS_OR_SKIP_MODIFIERS = new Set(["only", "skip", "todo"]);
const FOCUS_OR_SKIP_FUNCTIONS = new Set([
  "fdescribe",
  "fit",
  "xdescribe",
  "xit",
  "xtest",
]);
const TIMEOUT_OPTIONS = new Set(["retry", "timeout"]);
const SET_CONFIG_OPTIONS = new Set(["hookTimeout", "retry", "testTimeout"]);
const QUARANTINE_PATTERN =
  /quarantine:\s*#\d+|https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/issues\/\d+/u;

const TIMEOUT_MESSAGE =
  "Per-test timeouts and retries hide waits that should be event-driven; the project timeout is the ceiling. Remove the override and await the milestone.";
const SKIP_MESSAGE =
  "A skipped or focused test needs a tracking issue in the comment above it: `// quarantine: #123 <why>`.";

function chainRoot(node: unknown): string | undefined {
  const expression = unwrapExpression(node);
  if (!expression) {
    return undefined;
  }
  if (expression.type === "Identifier") {
    return expression.name;
  }
  if (expression.type === "MemberExpression") {
    return chainRoot(expression.object);
  }
  if (expression.type === "CallExpression") {
    return chainRoot(expression.callee);
  }
  return undefined;
}

function isTestChain(node: unknown): boolean {
  const root = chainRoot(node);
  return root !== undefined && TEST_FUNCTIONS.has(root);
}

function hasOption(node: unknown, names: ReadonlySet<string>): boolean {
  const expression = unwrapExpression(node);
  if (!expression || expression.type !== "ObjectExpression") {
    return false;
  }
  return expression.properties.some((property) => {
    if (property.type !== "Property") {
      return false;
    }
    const name = getPropertyName(property.key);
    return name !== undefined && names.has(name);
  });
}

function hasEnabledOption(node: unknown, names: ReadonlySet<string>): boolean {
  const expression = unwrapExpression(node);
  if (!expression || expression.type !== "ObjectExpression") {
    return false;
  }
  return expression.properties.some((property) => {
    if (property.type !== "Property") {
      return false;
    }
    const name = getPropertyName(property.key);
    const value = unwrapExpression(property.value);
    return (
      name !== undefined &&
      names.has(name) &&
      value?.type === "Literal" &&
      value.value === true
    );
  });
}

function isNumericLiteral(node: unknown): boolean {
  const expression = unwrapExpression(node);
  return expression?.type === "Literal" && typeof expression.value === "number";
}

function isStringLiteral(node: unknown): boolean {
  const expression = unwrapExpression(node);
  return expression?.type === "Literal" && typeof expression.value === "string";
}

function enclosingStatement(node: ESTree.Node): ESTree.Node {
  let current: ESTree.Node = node;
  while (current.parent && !/(?:Statement|Declaration)$/u.test(current.type)) {
    current = current.parent;
  }
  return current;
}

function isViSetConfig(callee: ESTree.Node): boolean {
  return (
    callee.type === "MemberExpression" &&
    chainRoot(callee.object) === "vi" &&
    getPropertyName(callee.property) === "setConfig"
  );
}

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow per-test timeouts and retries, and require a tracking issue for skipped or focused tests.",
    },
  },
  create(context) {
    if (!TEST_FILE_PATTERN.test(context.filename)) {
      return {};
    }

    function reportUnlessQuarantined(node: ESTree.Node) {
      const comments = context.sourceCode.getCommentsBefore(
        enclosingStatement(node)
      );
      if (comments.some((comment) => QUARANTINE_PATTERN.test(comment.value))) {
        return;
      }
      context.report({ node, message: SKIP_MESSAGE });
    }

    function checkTestCall(node: ESTree.CallExpression) {
      const [, second, third] = node.arguments;
      if (
        isNumericLiteral(third) ||
        hasOption(third, TIMEOUT_OPTIONS) ||
        hasOption(second, TIMEOUT_OPTIONS)
      ) {
        context.report({ node, message: TIMEOUT_MESSAGE });
      }
      if (
        hasEnabledOption(second, FOCUS_OR_SKIP_MODIFIERS) ||
        hasEnabledOption(third, FOCUS_OR_SKIP_MODIFIERS)
      ) {
        reportUnlessQuarantined(node);
      }
    }

    return {
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (!callee) {
          return;
        }
        if (isViSetConfig(callee)) {
          if (hasOption(node.arguments[0], SET_CONFIG_OPTIONS)) {
            context.report({ node, message: TIMEOUT_MESSAGE });
          }
          return;
        }
        if (callee.type === "Identifier" && HOOK_FUNCTIONS.has(callee.name)) {
          if (isNumericLiteral(node.arguments[1])) {
            context.report({ node, message: TIMEOUT_MESSAGE });
          }
          return;
        }
        if (isTestChain(callee)) {
          checkTestCall(node);
        }
      },
      Identifier(node) {
        if (!FOCUS_OR_SKIP_FUNCTIONS.has(node.name)) {
          return;
        }
        if (
          node.parent?.type === "CallExpression" &&
          node.parent.callee === node
        ) {
          reportUnlessQuarantined(node);
        }
      },
      MemberExpression(node) {
        const prop = getPropertyName(node.property);
        if (!prop || !FOCUS_OR_SKIP_MODIFIERS.has(prop)) {
          return;
        }
        if (node.computed && !isStringLiteral(node.property)) {
          return;
        }
        if (isTestChain(node.object)) {
          reportUnlessQuarantined(node);
        }
      },
    };
  },
});
