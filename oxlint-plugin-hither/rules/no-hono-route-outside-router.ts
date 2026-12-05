import { defineRule } from "@oxlint/plugins";

const MESSAGE =
  "HTTP routes belong only in `src/server/router.ts`. Export a handler `(request, env) => Promise<Response>` here and register it with `backend(handler)` in `router.ts`.";

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep Hono router instantiation inside src/server/router.ts so every HTTP route is registered in one place.",
    },
  },
  create(context) {
    if (/(?:^|[\\/])src[\\/]server[\\/]router\.ts$/u.test(context.filename)) {
      return {};
    }
    return {
      ImportDeclaration(node) {
        if (node.source.value !== "hono" || node.importKind === "type") {
          return;
        }
        for (const specifier of node.specifiers) {
          if (
            specifier.type === "ImportSpecifier" &&
            specifier.importKind !== "type" &&
            specifier.imported.type === "Identifier" &&
            specifier.imported.name === "Hono"
          ) {
            context.report({ node: specifier, message: MESSAGE });
          }
        }
      },
    };
  },
});
