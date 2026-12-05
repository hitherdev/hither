import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { getPropertyName, isIdentifier, unwrapExpression } from "../utils.ts";

interface StatusOwner {
  file: RegExp;
  writer: string;
}

const OWNERS: Record<string, StatusOwner> = {
  connections: {
    file: /(?:^|[\\/])src[\\/]server[\\/]connections[\\/]state\.ts$/u,
    writer: "`moveConnection` in `src/server/connections/state.ts`",
  },
  jobs: {
    file: /(?:^|[\\/])src[\\/]server[\\/]jobs[\\/]store\.ts$/u,
    writer: "`JobStore.move` in `src/server/jobs/store.ts`",
  },
  transfers: {
    file: /(?:^|[\\/])src[\\/]server[\\/]bulk[\\/]store\.ts$/u,
    writer:
      "`TransferStore.move`/`TransferStore.end` in `src/server/bulk/store.ts`",
  },
};

function methodCallObject(
  node: ESTree.Node | undefined,
  method: string
): ESTree.Node | undefined {
  if (node?.type !== "CallExpression") {
    return undefined;
  }
  const callee = unwrapExpression(node.callee);
  if (
    callee?.type !== "MemberExpression" ||
    getPropertyName(callee.property) !== method
  ) {
    return undefined;
  }
  return unwrapExpression(callee.object);
}

function updatedTable(node: ESTree.CallExpression): string | undefined {
  const parentCall = methodCallObject(node, "set");
  if (
    parentCall?.type !== "CallExpression" ||
    !methodCallObject(parentCall, "update")
  ) {
    return undefined;
  }
  const tableArg = unwrapExpression(parentCall.arguments[0]);
  return tableArg?.type === "Identifier" ? tableArg.name : undefined;
}

function writesStatus(arg: unknown): boolean {
  const expression = unwrapExpression(arg);
  if (expression?.type !== "ObjectExpression") {
    return false;
  }
  return expression.properties.some(
    (property) =>
      property.type === "Property" &&
      getPropertyName(property.key) === "status" &&
      !isIdentifier(property.key, "__proto__")
  );
}

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce a single lifecycle status writer per stateful table (connections, jobs, transfers).",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const table = updatedTable(node);
        const owner = table ? OWNERS[table] : undefined;
        if (
          !owner ||
          owner.file.test(context.filename) ||
          !writesStatus(node.arguments[0])
        ) {
          return;
        }
        context.report({
          node: node.arguments[0] ?? node,
          message: `Only ${owner.writer} may write \`${table}.status\`.`,
        });
      },
    };
  },
});
