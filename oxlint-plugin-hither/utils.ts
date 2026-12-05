import type { ESTree } from "@oxlint/plugins";

type ExpressionWrapper =
  | ESTree.ChainExpression
  | ESTree.ParenthesizedExpression
  | ESTree.TSNonNullExpression
  | ESTree.TSAsExpression
  | ESTree.TSTypeAssertion;

const FUNCTIONS = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
  "FunctionDeclaration",
]);

export function isAstNode(value: unknown): value is ESTree.Node {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string"
  );
}

function isExpressionWrapper(node: ESTree.Node): node is ExpressionWrapper {
  return (
    node.type === "ChainExpression" ||
    node.type === "ParenthesizedExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSAsExpression" ||
    node.type === "TSTypeAssertion"
  );
}

export function unwrapExpression(node: unknown): ESTree.Node | undefined {
  let current = isAstNode(node) ? node : undefined;
  while (current && isExpressionWrapper(current)) {
    current = isAstNode(current.expression) ? current.expression : undefined;
  }
  return current;
}

export function getPropertyName(node: unknown): string | undefined {
  if (!isAstNode(node)) {
    return undefined;
  }
  if (
    (node.type === "Identifier" || node.type === "PrivateIdentifier") &&
    typeof node.name === "string"
  ) {
    return node.name;
  }
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  return undefined;
}

export function isIdentifier(node: unknown, name?: string): boolean {
  const unwrapped = unwrapExpression(node);
  if (!unwrapped || unwrapped.type !== "Identifier") {
    return false;
  }
  return name === undefined || unwrapped.name === name;
}

export function memberName(
  node: unknown
): readonly [string, string] | undefined {
  const expression = unwrapExpression(node);
  if (!expression || expression.type !== "MemberExpression") {
    return undefined;
  }
  const object = unwrapExpression(expression.object);
  const property = getPropertyName(expression.property);
  if (!object || object.type !== "Identifier" || property === undefined) {
    return undefined;
  }
  return [object.name, property];
}

// Stops at nested functions so callbacks do not bleed into an enclosing loop check.
export function someDescendant(
  node: unknown,
  match: (node: ESTree.Node) => boolean
): boolean {
  if (Array.isArray(node)) {
    return node.some((child) => someDescendant(child, match));
  }
  if (!isAstNode(node)) {
    return false;
  }
  if (match(node)) {
    return true;
  }
  if (FUNCTIONS.has(node.type)) {
    return false;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key !== "parent" && someDescendant(value, match)) {
      return true;
    }
  }
  return false;
}
