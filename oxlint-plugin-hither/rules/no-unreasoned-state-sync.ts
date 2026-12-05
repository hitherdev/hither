import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { getPropertyName, unwrapExpression } from "../utils.ts";

const EFFECT_HOOKS = new Set([
  "useEffect",
  "useLayoutEffect",
  "useInsertionEffect",
]);
const EFFECT_HOOK_TEXT = /use(?:Layout|Insertion)?Effect/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|[\\/]tests[\\/]/;

function isEffectHookCall(node: ESTree.CallExpression): boolean {
  const callee = unwrapExpression(node.callee);
  if (!callee) {
    return false;
  }
  if (callee.type === "Identifier") {
    return EFFECT_HOOKS.has(callee.name);
  }
  if (callee.type === "MemberExpression" && !callee.computed) {
    const name = getPropertyName(callee.property);
    return name !== undefined && EFFECT_HOOKS.has(name);
  }
  return false;
}

// Agents read this message and act on it, so it walks alternatives before the escape hatch.
const MESSAGE =
  "Stop and reconsider before keeping this effect. " +
  "Is it computable from props or state? Compute it during render. " +
  "Does it respond to a user action? Do it in that event handler. " +
  "Does it reset state when a prop changes? Key the component on that prop. " +
  "Does it load server data? Use TanStack Query or a route loader. " +
  "Does it read browser/external state? Prefer useSyncExternalStore. " +
  "An effect is right only when it keeps something outside React in step while mounted: " +
  "a DOM node, event listener, timer, media query, post-hydration browser API, or external SDK lifecycle. " +
  "If the effect does that, name what it syncs with on the line above: " +
  "`// oxlint-disable-next-line hither/no-unreasoned-state-sync -- <what it syncs with and why>`.";

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Report every React effect hook; one that stays must state what external system it syncs with.",
    },
  },
  create(context) {
    if (
      TEST_FILE.test(context.filename) ||
      !EFFECT_HOOK_TEXT.test(context.sourceCode.text)
    ) {
      return {};
    }
    return {
      CallExpression(node) {
        if (isEffectHookCall(node)) {
          context.report({ node, message: MESSAGE });
        }
      },
    };
  },
});
