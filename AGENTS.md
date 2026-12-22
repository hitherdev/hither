# Working on Hither

Hither lets an AI agent use a person's computer. The person approves access on that computer; the hosted Cloudflare Worker authorizes MCP/REST calls and forwards them through a per-computer Durable Object broker (`DeviceConnection`) to the local helper, which independently rechecks permissions and runs each call as its OS user.

In user copy, say **machine** and **helper**. Keep systems simple and obvious: build the smallest model that makes correct behavior unsurprising.

## Safety

- Never kill processes by name or pattern (`pkill -f`, `pgrep | kill`); kill only PIDs you spawned.
- Isolate all tests via `HITHER_STATE_DIR` and local Miniflare fixtures; never touch `~/.hither`, real Mac TCC grants, production D1/R2, or live tokens.
- Multiple agents may work in sibling worktrees. Treat your current checkout as truth, and keep `.dev.vars`, scratch files, plans, and PR-only media out of Git.

## Domain invariants

- **Hit every applicable surface**: shared contracts (`src/shared/`), MCP + context budget (`src/server/mcp-groups.ts`, `tests/server/agent-context-budget.json`), Worker authorization + broker, independent helper re-validation (`src/helper/`), Web UI, platforms (macOS/Linux/Windows), and `skills/hither/` (run `npm run plugins:sync`).
- **Reverse states**: every way in needs a way out and a way to inspect it.
- **No legacy shims**: while in the no-users phase, delete removed tables, columns, flags, and error codes in the same PR. Never edit shipped migrations.
- **Uncertain outcomes**: distinguish failed calls from `outcome_unknown`; never auto-retry `outcome_unknown`.
- **Approval & access boundary**: discuss changes to approval, consent, or access defaults with the owner before building. Keep consent facts beside the approve action.
- **Testing taste**: extend existing E2E suites before adding isolated unit tests; add isolated tests only when E2E cannot reach the failure mode (security boundary, concurrency race, crash recovery, parser, contract). Write a failing test first for bugs. No mock theater or tautological tests.

## Checks

Run before pushing:

```sh
npm run verify
npm test
npm run test:integration
npx cf deploy --prebuilt --dry-run
```

Add `npm run test:web` for `web/` or guide changes.
