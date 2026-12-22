import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cloudflare } from "@cloudflare/vite-plugin";
import type { CloudflareConfig } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import type { CodeSplittingGroup } from "rolldown";
import ultraciteFmt from "ultracite/oxfmt";
import core from "ultracite/oxlint/core";
import reactLint from "ultracite/oxlint/react";
import tanstackLint from "ultracite/oxlint/tanstack";
import { defineConfig, normalizePath } from "vite-plus";
import type { Plugin } from "vite-plus";

import { prerenderHeader } from "./web/lib/prerender";

const isTest = Boolean(process.env.VITEST);

// Lets the build's prerender requests prove they come from the build. Vite
// loads this config again for the prerender's preview server, so the token
// lives in the environment to stay the same for the whole build.
process.env.HITHER_PRERENDER_TOKEN ??= randomBytes(32).toString("hex");
const prerenderToken = process.env.HITHER_PRERENDER_TOKEN;

const streamingServer = "\0react-dom-server-streaming";

function landingSharedChunk(): CodeSplittingGroup {
  const entry = normalizePath(
    fileURLToPath(new URL("web/components/landing-page.tsx", import.meta.url))
  );
  const graphs = new WeakMap<object, Set<string>>();
  return {
    debugName: "landing-shared",
    minShareCount: 2,
    minSize: 20_000,
    name(id, context) {
      let dependencies = graphs.get(context);
      if (!dependencies) {
        // Follow static imports so a common icon can join the landing chunk
        // without pulling in dependencies used only by another route.
        dependencies = new Set([entry]);
        for (const importer of dependencies) {
          for (const dependency of context.getModuleInfo(importer)
            ?.importedIds ?? []) {
            dependencies.add(dependency);
          }
        }
        graphs.set(context, dependencies);
      }
      return dependencies.has(id) ? "landing-shared" : null;
    },
  };
}

/**
 * Production SSR resolves `react-dom/server` straight to the streaming edge
 * renderer to drop the unused 100 KB `renderToString` bundle from Worker start.
 * Fails loudly if React moves the internal CJS file.
 */
function streamingReactServer(): Plugin {
  const reactDom = dirname(
    createRequire(import.meta.url).resolve("react-dom/package.json")
  );
  const renderer = join(reactDom, "cjs/react-dom-server.edge.production.js");
  return {
    name: "hither:streaming-react-server",
    apply: "build",
    enforce: "pre",
    applyToEnvironment: (environment) => environment.name === "ssr",
    resolveId: (id) => (id === "react-dom/server" ? streamingServer : null),
    load: (id) =>
      id === streamingServer
        ? `import server from ${JSON.stringify(renderer)};
export default server;
export const { renderToReadableStream, resume, version } = server;`
        : null,
  };
}

/**
 * The local Worker with the web test's entry and variables. Drops declared
 * secrets, so a developer's `.dev.vars` never reaches the test.
 */
function testConfig(config: CloudflareConfig): CloudflareConfig {
  const vars = JSON.parse(process.env.HITHER_WEB_TEST_VARS!) as Record<
    string,
    string
  >;
  return {
    ...config,
    worker: {
      ...config.worker,
      entrypoint: process.env.HITHER_WEB_TEST_ENTRY,
      env: {
        ...Object.fromEntries(
          Object.entries(config.worker.env ?? {}).filter(
            ([, binding]) => binding.type !== "secret"
          )
        ),
        ...Object.fromEntries(
          Object.entries(vars).map(([name, value]) => [
            name,
            { type: "text" as const, value },
          ])
        ),
      },
    },
  };
}

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("web", import.meta.url)),
      ...(isTest
        ? {
            "cloudflare:workers": fileURLToPath(
              new URL(
                "tests/support/cloudflare-workers-stub.ts",
                import.meta.url
              )
            ),
            "@tanstack/react-start/server": fileURLToPath(
              new URL("tests/support/tanstack-server-stub.ts", import.meta.url)
            ),
            "@tanstack/react-start/server-entry": fileURLToPath(
              new URL("tests/support/tanstack-server-stub.ts", import.meta.url)
            ),
          }
        : {}),
    },
  },
  publicDir: "dist/public",
  plugins: isTest
    ? []
    : [
        cloudflare({
          viteEnvironment: { name: "ssr" },
          // The build's docs prerender runs a local preview of the Worker, and
          // the hither config's VPC service is a remote-only binding. Connecting
          // to it would need Cloudflare credentials during the build, and no
          // prerendered page uses it. Deployed bindings are unaffected.
          remoteBindings: false,
          // worker-configuration.d.ts holds the runtime types.
          types: { generate: false },
          ...(process.env.HITHER_WEB_TEST_VARS ? { config: testConfig } : {}),
          ...(process.env.HITHER_WEB_STATE
            ? { persistState: { path: process.env.HITHER_WEB_STATE } }
            : {}),
        }),
        tanstackStart({
          srcDirectory: "web",
          ...(process.env.HITHER_WEB_TEST_ENTRY
            ? { server: { entry: process.env.HITHER_WEB_TEST_ENTRY } }
            : {}),
          // Guide pages only change with a build, so the build renders them once
          // into Static Assets. The crawl starts at the docs home and follows the
          // sidebar to every guide.
          pages: [{ path: "/docs" }],
          prerender: {
            enabled: true,
            crawlLinks: true,
            autoSubfolderIndex: false,
            failOnError: true,
            headers: { [prerenderHeader]: prerenderToken },
            filter: ({ path }) => /^\/docs(\/[a-z-]+)?$/.test(path),
          },
        }),
        react(),
        tailwindcss(),
        streamingReactServer(),
      ],
  test: {
    include: ["tests/{helper,server}/**/*.test.mjs"],
    pool: "forks",
    testTimeout: 90_000,
    hookTimeout: 60_000,
    ...(process.env.HITHER_TEST_JOBS
      ? { maxWorkers: Number(process.env.HITHER_TEST_JOBS) }
      : {}),
  },
  // Vite leaves SSR output unminified. Minifying halves the Worker upload;
  // the source map lets Cloudflare remap stack traces in Worker logs.
  environments: {
    client: {
      optimizeDeps: {
        include: ["radix-ui/slot", "radix-ui/dropdown-menu"],
      },
      build: {
        rolldownOptions: {
          // Keep the vendor bundle cacheable when the application entry changes.
          experimental: { chunkOptimization: { mergeCommonChunks: false } },
          output: {
            codeSplitting: {
              groups: [
                {
                  debugName: "vendor",
                  tags: ["$initial"],
                  test: /[\\/]node_modules[\\/]/,
                  // TanStack Start supplies the actual client entry as well.
                  name: (id, context) =>
                    context.getModuleInfo(id)?.isEntry ? null : "vendor",
                },
                landingSharedChunk(),
              ],
            },
          },
        },
      },
    },
    ssr: {
      optimizeDeps: {
        include: ["radix-ui/slot", "radix-ui/dropdown-menu"],
      },
      build: { minify: true, sourcemap: true },
      define: {
        __HITHER_PRERENDER_TOKEN__: JSON.stringify(prerenderToken),
      },
    },
  },
  // The Worker sets CORS itself, as in production; Vite's own CORS
  // middleware would answer OPTIONS before the Worker sees it.
  // Vite rejects unknown Host headers; `.ts.net` admits a private Tailscale
  // Serve HTTPS front, which gives remote dev a secure context.
  server: {
    host: "0.0.0.0",
    port: 8840,
    cors: false,
    allowedHosts: [".ts.net"],
  },
  staged: {
    "*.{ts,tsx,js,jsx,mjs,cjs,json,jsonc,css,md,yml,yaml}":
      "bun fmt --no-script --no-error-on-unmatched-pattern",
  },
  fmt: {
    ...ultraciteFmt,
    // Generated by scripts/sync-plugins.mjs from skills/hither.
    ignorePatterns: [
      ...(ultraciteFmt.ignorePatterns ?? []),
      "dist/**",
      ".cloudflare/**",
      "plugins/*/skills/**",
      "drizzle-migrations/**/snapshot.json",
    ],
  },
  // Ultracite's strict preset, plus our own rules. Each rule turned off below
  // says why; add to this list only with a reason.
  lint: {
    extends: [core, reactLint, tanstackLint],
    jsPlugins: ["./oxlint-plugin-hither/index.ts", "@shadcn/lint"],
    settings: {
      shadcn: { ui: "@/components/ui" },
    },
    options: {
      reportUnusedDisableDirectives: "error",
    },
    ignorePatterns: [
      ...(core.ignorePatterns ?? []),
      "dist/**",
      ".cloudflare/**",
      "web/routeTree.gen.ts",
      "src/server/card-html.ts",
    ],
    rules: {
      // Our own rules.
      complexity: ["error", 10],
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],
      "no-empty": ["error", { allowEmptyCatch: true }],
      "typescript/no-explicit-any": "error",
      "typescript/no-floating-promises": "error",
      "typescript/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
      "hither/no-low-value-comments": "error",
      "hither/no-polling-loop-in-tests": "error",
      "hither/no-real-time-wait-in-tests": "error",
      "hither/no-test-timeout-or-unreasoned-skip": "error",
      "hither/require-suppression-reason": "error",

      // Function declarations are the house style: modules read top-down with
      // the main entry first and helpers below, which relies on hoisting.
      "func-style": "off",
      "react/function-component-definition": "off",
      // TypeScript already reports real temporal-dead-zone errors (TS2448);
      // the rule also flags closures that run after the declaration.
      "no-use-before-define": "off",
      // Delivery, journals and transfers run steps in order on purpose.
      "no-await-in-loop": "off",
      // The `u` flag changes what escapes mean; adding it everywhere is a
      // behavior change, not a style fix.
      "require-unicode-regexp": "off",
      "prefer-named-capture-group": "off",
      "no-plusplus": "off",
      // Cloudflare's worker types redefine Element.append for HTMLRewriter, so
      // DOM code that shares a tsconfig with the Worker cannot type-check it.
      "unicorn/prefer-dom-node-append": "off",
      // `promise-function-async` marks every promise-returning function async,
      // so some have no await by design.
      "require-await": "off",
      // Child processes, sockets and timers are callback APIs; wrapping them in
      // a Promise is the readable way to await them.
      "promise/avoid-new": "off",
      "promise/prefer-await-to-callbacks": "off",
      "promise/param-names": "off",
      "no-promise-executor-return": "off",
      // Style preferences that would rewrite working code for no behavior gain.
      "unicorn/no-await-expression-member": "off",
      "unicorn/import-style": "off",
      "no-empty-function": "off",
      "no-inline-comments": "off",
      "no-nested-ternary": "off",
      "typescript/parameter-properties": "off",
      "typescript/no-confusing-void-expression": "off",
      // File modes, byte masks and hashes need bit operations.
      "no-bitwise": "off",
      // `role="status"` is valid ARIA; `<output>` is a form element.
      "jsx-a11y/prefer-tag-over-role": "off",
      // React Compiler reports syntax it cannot optimize yet, not bugs.
      "react/todo": "off",
      // `hither/no-unreasoned-state-sync` audits every effect in `web/` and
      // requires an explicit reason on each kept effect.
      "react/set-state-in-effect": "off",
      // Truthiness checks on optional values are idiomatic here. The rule still
      // catches objects and mixed unions, which are always or oddly truthy.
      "typescript/strict-boolean-expressions": [
        "error",
        {
          allowAny: true,
          allowNullableBoolean: true,
          allowNullableNumber: true,
          allowNullableObject: true,
          allowNullableString: true,
          allowNumber: true,
          allowString: true,
        },
      ],
      // AGENTS.md limits assertions to external interfaces; review enforces it.
      // The rule flags every parsed-JSON boundary and Node error cast.
      "typescript/no-unsafe-type-assertion": "off",
      "typescript/no-non-null-assertion": "off",
      // `no-misused-promises` already catches the async-callback case.
      "typescript/strict-void-return": "off",
      // `||` deliberately treats empty strings as missing in fallbacks.
      "typescript/prefer-nullish-coalescing": "off",
      // `x != null` is the clear way to check for both null and undefined.
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-eq-null": "off",
      // React escapes text; apostrophes in copy are not bugs.
      "react/no-unescaped-entities": "off",
      // TanStack Router redirects by throwing a redirect object.
      "typescript/only-throw-error": "off",
      // Markdown renderers take a map of element overrides by design.
      "react/no-unstable-nested-components": "off",
      "react/jsx-handler-names": "off",
      // The SDK keeps its client and device classes in one public module.
      "max-classes-per-file": "off",
      // Helper code is Node; EventEmitter is the native event API there.
      "unicorn/prefer-event-target": "off",
      // Abort signals reject with their own reason, which is typed `any`.
      "typescript/prefer-promise-reject-errors": [
        "error",
        { allowThrowingAny: true, allowThrowingUnknown: true },
      ],
      // `value ?? fallback` also covers null; a default parameter does not.
      "unicorn/prefer-default-parameters": "off",
      // TypeScript checks return types; a bare `return;` already means
      // undefined, and `no-useless-undefined` forbids spelling it out.
      "consistent-return": "off",
      // Branches that await different calls read better as if/else.
      "unicorn/prefer-ternary": "off",
    },
    overrides: [
      {
        // Keep Kysely (~240 KB) out of the Worker bundle, HTTP routes in
        // router.ts, and lifecycle status writes in their single owner module.
        files: ["src/server/**"],
        rules: {
          "hither/no-hono-route-outside-router": "error",
          "hither/single-status-writer": "error",
          "no-restricted-imports": [
            "error",
            {
              paths: [
                {
                  name: "better-auth",
                  allowTypeImports: true,
                  message:
                    "Import runtime APIs from 'better-auth/minimal' to keep Kysely out of the Worker bundle.",
                },
              ],
            },
          ],
        },
      },
      {
        // Shipped UI and agent copy avoids em dashes.
        files: ["src/**", "web/**"],
        excludeFiles: ["**/*.test.*", "src/server/card-html.ts"],
        rules: {
          "hither/no-em-dash-copy": "error",
        },
      },
      {
        // Protect the shadcn + Tailwind v4 system and Worker/D1 session boundaries across web/.
        files: ["web/**"],
        rules: {
          "hither/no-unreasoned-state-sync": "error",
          "shadcn/no-raw-colors": "error",
          "no-restricted-imports": [
            "error",
            {
              paths: [
                {
                  name: "cloudflare:workers",
                  message:
                    "Take `env` from the request context instead of `cloudflare:workers` so D1 read-replica sessions apply.",
                },
                {
                  name: "better-auth",
                  allowTypeImports: true,
                  message:
                    "Import runtime APIs from 'better-auth/minimal' or 'better-auth/react' to keep Kysely out of the Worker bundle.",
                },
              ],
              patterns: [
                {
                  group: ["**/analytics/**"],
                  message:
                    "Import shared event schemas from `src/shared/product-events` so browser module paths avoid tracker-blocker keywords.",
                },
              ],
            },
          ],
        },
      },
      {
        // Components outside web/components/ui consume primitives rather than
        // restyling them or borrowing their cva class recipes.
        files: ["web/**"],
        excludeFiles: ["web/components/ui/**"],
        rules: {
          "shadcn/no-arbitrary-values": [
            "error",
            { allow: ["layout", "transition"] },
          ],
          "shadcn/no-restyle": ["error", { allow: ["layout"] }],
          "shadcn/require-static-classes": "error",
          "no-restricted-imports": [
            "error",
            {
              paths: [
                {
                  name: "cloudflare:workers",
                  message:
                    "Take `env` from the request context instead of `cloudflare:workers` so D1 read-replica sessions apply.",
                },
                {
                  name: "better-auth",
                  allowTypeImports: true,
                  message:
                    "Import runtime APIs from 'better-auth/minimal' or 'better-auth/react' to keep Kysely out of the Worker bundle.",
                },
              ],
              patterns: [
                {
                  group: ["**/analytics/**"],
                  message:
                    "Import shared event schemas from `src/shared/product-events` so browser module paths avoid tracker-blocker keywords.",
                },
                {
                  group: ["**/components/ui/*", "@/components/ui/*"],
                  importNames: [
                    "badgeVariants",
                    "buttonVariants",
                    "itemVariants",
                    "sidebarMenuButtonVariants",
                    "tabsListVariants",
                    "tabsTriggerVariants",
                    "toggleVariants",
                  ],
                  message:
                    "Render the component from web/components/ui instead of borrowing its *Variants class recipe.",
                },
              ],
            },
          ],
        },
      },
      {
        // Pre-existing files migrated from legacy CSS; remove entries as each
        // file is cleaned onto scale tokens and ui variants. New files fail lint.
        files: [
          "web/components/account-signin.tsx",
          "web/components/ai-picker.tsx",
          "web/components/auth/auth.tsx",
          "web/components/auth/email-otp.tsx",
          "web/components/connection-setup.tsx",
          "web/components/console-activity.tsx",
          "web/components/console-agents.tsx",
          "web/components/console-common.tsx",
          "web/components/console-computers.tsx",
          "web/components/console-device-detail.tsx",
          "web/components/console-home.tsx",
          "web/components/console-resources.tsx",
          "web/components/device-console.tsx",
          "web/components/docs-apps.tsx",
          "web/components/enroll-computer.tsx",
          "web/components/landing-page.tsx",
          "web/components/oauth-consent.tsx",
          "web/components/permission-controls.tsx",
          "web/components/permission-panel.tsx",
          "web/components/platform-command.tsx",
          "web/components/setup-prompt.tsx",
          "web/components/site-brand.tsx",
          "web/components/site-chrome.tsx",
          "web/lib/claim-page.server.tsx",
          "web/lib/oauth-page.server.tsx",
          "web/routes/__root.tsx",
          "web/routes/connect-ai.tsx",
        ],
        rules: {
          "shadcn/no-arbitrary-values": "off",
          "shadcn/no-restyle": "off",
        },
      },
      {
        // The helper runs on people's computers; it shares only src/shared
        // with the hosted service.
        files: ["src/helper/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                {
                  group: ["**/server/**", "**/web/**", "@/**"],
                  message: "Import shared code from src/shared instead.",
                },
              ],
            },
          ],
        },
      },
      {
        // src/shared is the neutral contract layer imported by server, helper, and web.
        files: ["src/shared/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                {
                  group: ["**/server/**", "**/helper/**", "**/web/**", "@/**"],
                  message:
                    "src/shared must stay independent of server, helper, and web.",
                },
              ],
            },
          ],
        },
      },
      {
        // Test and build scripts are plain JavaScript with no types, so rules
        // that need type information only report `any` everywhere.
        files: ["**/*.{mjs,cjs}"],
        rules: {
          "typescript/no-unsafe-argument": "off",
          "typescript/no-unsafe-assignment": "off",
          "typescript/no-unsafe-call": "off",
          "typescript/no-unsafe-member-access": "off",
          "typescript/no-unsafe-return": "off",
          "typescript/strict-boolean-expressions": "off",
          "typescript/return-await": "off",
          "typescript/await-thenable": "off",
          "typescript/strict-void-return": "off",
          "typescript/no-base-to-string": "off",
          "typescript/unbound-method": "off",
          "typescript/restrict-plus-operands": "off",
          "typescript/use-unknown-in-catch-callback-variable": "off",
          // Test scripts favor short, local helpers over shared structure, and
          // the complexity limit covers shipped code only (see AGENTS.md).
          complexity: "off",
          "no-shadow": "off",
          "prefer-destructuring": "off",
          "no-inner-declarations": "off",
          "unicorn/consistent-function-scoping": "off",
          // Fixtures stub browser APIs and feed hostile URLs on purpose.
          "getter-return": "off",
          "no-useless-return": "off",
          "no-script-url": "off",
          "typescript/no-dynamic-delete": "off",
          "no-loop-func": "off",
        },
      },
    ],
  },
});
