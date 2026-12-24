# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Report them privately through GitHub: *Security → Report a vulnerability* on this repository ([private advisory form](https://github.com/stasnowaczyk/google-health-mcp/security/advisories/new)). You should get a reply within 7 days.

Include what you found, how to reproduce it and what an attacker could do with it.

## Scope

In scope: the code in this repository (the Cloudflare Worker, the local server, OAuth handling, token storage).

Out of scope: Google, Cloudflare or Anthropic services themselves, and instances you do not run yourself. Each user deploys and operates their own instance.

## How the project handles your data

- Read-only Google scopes. By default no raw health record archive is stored. Optional remote personalization uses a separate encrypted KV namespace, account-scoped keys, strict schemas and a confirmation preview; see [memory security and limitations](docs/baymax-memory.md).
- Google refresh tokens are encrypted at rest (Cloudflare Workers KV via `workers-oauth-provider`, or the macOS Keychain in local mode).
- The remote server can be restricted to specific Google accounts with `ALLOWED_EMAILS`.

If you believe your own instance was accessed without permission, revoke access at <https://myaccount.google.com/permissions> and rotate your Google OAuth client secret.
