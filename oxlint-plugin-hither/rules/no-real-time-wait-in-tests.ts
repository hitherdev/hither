import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import {
  getPropertyName,
  isIdentifier,
  memberName,
  unwrapExpression,
} from "../utils.ts";

const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const TIMER_PROMISES_MODULES = new Set([
  "node:timers/promises",
  "timers/promises",
]);
const TIMER_FUNCTIONS = new Set(["setTimeout", "setInterval", "setImmediate"]);
const FUNCTIONS = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
  "FunctionDeclaration",
]);

const MESSAGE =
  "Real-clock sleep in a test. Wait for a specific event, callback, or promise milestone instead of a fixed delay; fixed sleeps make parallel test runs slow or flaky.";

function isPromiseExecutor(fn: ESTree.Node): boolean {
  const { parent } = fn;
  return (
    parent?.type === "NewExpression" &&
    parent.arguments[0] === fn &&
    isIdentifier(parent.callee, "Promise")
  );
}

function isInsidePromiseExecutor(node: ESTree.Node): boolean {
  let current = node.parent;
  while (current) {
    if (FUNCTIONS.has(current.type)) {
      return isPromiseExecutor(current);
    }
    current = current.parent;
  }
  return false;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow fixed real-clock sleeps in tests; await a specific event or milestone instead.",
    },
  },
  create(context) {
    if (!TEST_FILE_PATTERN.test(context.filename)) {
      return {};
    }
    const timerPromiseLocals = new Set<string>();
    const timerPromiseNamespaces = new Set<string>();

    function isTimerPromiseCall(callee: unknown): boolean {
      const expression = unwrapExpression(callee);
      if (!expression) {
        return false;
      }
      if (expression.type === "Identifier") {
        return timerPromiseLocals.has(expression.name);
      }
      const pair = memberName(callee);
      return (
        pair !== undefined &&
        timerPromiseNamespaces.has(pair[0]) &&
        TIMER_FUNCTIONS.has(pair[1])
      );
    }

    function isCallbackTimer(callee: unknown): boolean {
      const expression = unwrapExpression(callee);
      return (
        expression?.type === "Identifier" &&
        TIMER_FUNCTIONS.has(expression.name) &&
        !timerPromiseLocals.has(expression.name)
      );
    }

    return {
      ImportDeclaration(node) {
        if (!TIMER_PROMISES_MODULES.has(node.source.value)) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            timerPromiseNamespaces.add(specifier.local.name);
          } else if (specifier.type === "ImportSpecifier") {
            const imported = getPropertyName(specifier.imported);
            if (imported && TIMER_FUNCTIONS.has(imported)) {
              timerPromiseLocals.add(specifier.local.name);
            }
          }
        }
      },
      CallExpression(node) {
        if (
          isTimerPromiseCall(node.callee) ||
          (isCallbackTimer(node.callee) && isInsidePromiseExecutor(node))
        ) {
          context.report({ node: node.callee, message: MESSAGE });
        }
      },
    };
  },
});
