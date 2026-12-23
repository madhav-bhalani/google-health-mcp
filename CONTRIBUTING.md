# Contributing

Thanks for helping. Bug reports, fixes and new tools are all welcome.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on the approach.
- Keep the server **read-only**. Changes that write to a user's Google Health data will not be merged.
- Never commit real health data, tokens or `client_secret*.json` files. Use made-up values in tests.

## Development setup

```bash
npm install
npm test            # unit tests and a local sign-in to the Worker (Node >= 22.19)
npm run dev         # remote Worker locally on http://localhost:8788
./health setup      # local mode for Claude Desktop (macOS)
```

The code is split into:

- `src/core/`: Google Health API client, tool definitions and formatting, shared by both modes. Most changes belong here.
- `src/remote/`: Cloudflare Worker (OAuth, MCP endpoint).
- `src/local/`: Claude Desktop stdio server and setup wizard.

## Pull requests

`main` is protected: every change, the maintainer's included, lands through a pull request with a green `test` check. Squash merge only.

The PR title becomes the commit on `main` and drives releases, so write it as a [Conventional Commit](https://www.conventionalcommits.org/): `feat: add VO2 max trend`, `fix(remote): handle expired refresh token`, `docs: clarify setup`. Use `feat:` or `fix:` only for changes users will notice. Don't edit versions or `CHANGELOG.md` by hand; the release PR does that.

1. Fork (or branch, if you have write access), make your change.
2. Add or update a test in `test/` when you change formatting or date logic.
3. Run `npm test` and `npx wrangler deploy --dry-run`.
4. Describe what changed and how you tested it (which device, which tool).

By contributing you agree that your contribution is licensed under the MIT License.
