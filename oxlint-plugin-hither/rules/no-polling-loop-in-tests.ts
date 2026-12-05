import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import {
  isAstNode,
  isIdentifier,
  memberName,
  someDescendant,
  unwrapExpression,
} from "../utils.ts";

const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const FUNCTIONS = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
  "FunctionDeclaration",
]);
const COUNTER_OPERATORS = new Set(["<", "<=", ">", ">="]);
const TIMERS = new Set(["setImmediate", "setTimeout"]);
const MESSAGE =
  "Polling loop in a test. Spinning on timers or microtasks is load-dependent; await a specific event, callback, or deferred milestone instead.";

type LoopNode =
  | ESTree.ForStatement
  | ESTree.WhileStatement
  | ESTree.DoWhileStatement;

function isTimerReference(node: unknown): boolean {
  const expression = unwrapExpression(node);
  return expression?.type === "Identifier" && TIMERS.has(expression.name);
}

function executorSchedulesTimer(executor: unknown): boolean {
  if (isTimerReference(executor)) {
    return true;
  }
  if (!isAstNode(executor) || !FUNCTIONS.has(executor.type)) {
    return false;
  }
  const body = "body" in executor ? executor.body : undefined;
  return someDescendant(
    body,
    (child) => child.type === "CallExpression" && isTimerReference(child.callee)
  );
}

function isTickPromise(node: unknown): boolean {
  const expression = unwrapExpression(node);
  if (!expression) {
    return false;
  }
  if (expression.type === "CallExpression") {
    const pair = memberName(expression.callee);
    return pair?.[0] === "Promise" && pair[1] === "resolve";
  }
  if (
    expression.type !== "NewExpression" ||
    !isIdentifier(expression.callee, "Promise")
  ) {
    return false;
  }
  return executorSchedulesTimer(expression.arguments[0]);
}

function isWait(node: ESTree.Node): boolean {
  if (node.type === "AwaitExpression") {
    return isTickPromise(node.argument);
  }
  if (node.type === "NewExpression") {
    return isTickPromise(node);
  }
  if (node.type === "CallExpression") {
    return isIdentifier(node.callee, "setImmediate");
  }
  return false;
}

function hasConditionalExit(body: ESTree.Node): boolean {
  return someDescendant(
    body,
    (node) =>
      node.type === "IfStatement" &&
      someDescendant(
        [node.consequent, node.alternate],
        (child) =>
          child.type === "ReturnStatement" ||
          child.type === "BreakStatement" ||
          child.type === "ThrowStatement"
      )
  );
}

function isNumericBound(node: unknown): boolean {
  const expression = unwrapExpression(node);
  return (
    expression !== undefined &&
    (expression.type === "Identifier" ||
      (expression.type === "Literal" && typeof expression.value === "number"))
  );
}

function updatesCounter(node: unknown, name: string): boolean {
  return someDescendant(
    node,
    (child) =>
      (child.type === "UpdateExpression" &&
        isIdentifier(child.argument, name)) ||
      (child.type === "AssignmentExpression" &&
        (child.operator === "+=" || child.operator === "-=") &&
        isIdentifier(child.left, name))
  );
}

function isCounterTest(loop: LoopNode): boolean {
  const expression = unwrapExpression(loop.test);
  if (
    !expression ||
    expression.type !== "BinaryExpression" ||
    !COUNTER_OPERATORS.has(expression.operator)
  ) {
    return false;
  }
  const advances = [
    loop.body,
    loop.type === "ForStatement" ? loop.update : null,
  ];
  const pairs: (readonly [ESTree.Node, ESTree.Node])[] = [
    [expression.left, expression.right],
    [expression.right, expression.left],
  ];
  return pairs.some(([counter, bound]) => {
    const name = unwrapExpression(counter);
    return (
      name?.type === "Identifier" &&
      isNumericBound(bound) &&
      updatesCounter(advances, name.name)
    );
  });
}

function isTrueLiteral(test: ESTree.Expression): boolean {
  const expression = unwrapExpression(test);
  return expression?.type === "Literal" && expression.value === true;
}

function hasPredicateExit(loop: LoopNode): boolean {
  return (
    hasConditionalExit(loop.body) ||
    (loop.test != null && !isTrueLiteral(loop.test) && !isCounterTest(loop))
  );
}

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow loops in tests that spin on timers or microtasks until a predicate holds.",
    },
  },
  create(context) {
    if (!TEST_FILE_PATTERN.test(context.filename)) {
      return {};
    }
    function check(loop: LoopNode) {
      if (someDescendant(loop.body, isWait) && hasPredicateExit(loop)) {
        context.report({ node: loop, message: MESSAGE });
      }
    }
    return {
      ForStatement: check,
      WhileStatement: check,
      DoWhileStatement: check,
    };
  },
});
