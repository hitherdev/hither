# Contributing to Hither

Thanks for your interest in Hither.

## Issues and feedback

Bug reports, security concerns, and feature ideas are welcome:

- **Bugs and ideas:** open an issue on [hitherdev/hither](https://github.com/hitherdev/hither/issues) with reproduction steps, OS/runtime details, and expected vs. observed behavior.
- **Security issues:** do not open a public issue — follow [SECURITY.md](SECURITY.md) instead.

## Pull requests

We are not accepting unsolicited external pull requests at this stage. If you want to work on a fix or improvement, please open an issue first to discuss it before writing code.

## Local development

Hither uses Bun (`packageManager` in `package.json`) and Node 26.x. See [AGENTS.md](AGENTS.md) for domain invariants and safety rules (all tests isolate state via `HITHER_STATE_DIR` and never touch `~/.hither`).

```sh
bun install
npm run verify
npm test
npm run test:integration
npx wrangler deploy --dry-run
```

Run `npm run test:web` as well if you modify `web/` or the guides in `skills/hither/`. After changing `skills/hither/`, run `npm run plugins:sync` to update the copies in `plugins/`.
