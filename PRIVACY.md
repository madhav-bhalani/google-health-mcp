# Privacy Policy

_Last updated: 24 December 2026_

Google Health MCP is open-source software that each user runs for themselves, either on their own computer or in their own Cloudflare account. This policy covers the software and any instance its operator runs for their own use.

## What data is accessed

With your consent, the software reads from the Google Health API: sleep, heart rate and heart rate variability, resting heart rate, oxygen saturation, breathing rate, activity (steps, distance, floors, calories, active and sedentary minutes, Active Zone Minutes), workouts and their GPS routes, cardio fitness, body measurements (weight, body fat, height), skin and body temperature, logged food and water, blood glucose, ECG results, irregular rhythm notifications and mindfulness sessions. GPS routes are read only when you ask for a specific workout's route. It also reads your Google account email address to identify you. Access is **read-only**.

## How it is used

Data is fetched on request through your connected MCP client (such as Claude or ChatGPT) and returned to that client with your consent. When an authorized widget requests an update, the Worker fetches the requested activity, sleep, vitals, daily food and water totals, or weight data from Google Health and returns it to that widget client. Optional remote memory may retain only the structured personalization changes you explicitly approve. The data is not used for any other purpose, not sold, not shared with anyone else, and not used for advertising, credit or lending decisions, or to train models by this software. No person reads your data.

## Storage

- By default, raw health records are not persisted. Responses are returned to the authorized MCP or widget client.
- If you opt into remote Baymax Memory, your own separate Cloudflare KV namespace stores encrypted meal-category corrections, opaque record references, routine preferences, date-specific exceptions, temporary lifestyle plans and food habits that you approve. No raw nutrition records, chat transcripts, or computed historical suggestions are archived. Account-derived key prefixes and correction dates are storage metadata.
- Memories are retained until deleted; date-specific exceptions stop applying outside their date range and temporary preferences expire logically. Expired preferences remain reviewable until deletion.
- The OAuth refresh token is stored encrypted: in the operator's Cloudflare Workers KV (remote mode) or the macOS Keychain (local mode). Short-lived access tokens are kept only in memory.
- Data passed to your MCP client is handled under its provider’s privacy policy, such as [Anthropic](https://www.anthropic.com/legal/privacy) or [OpenAI](https://openai.com/policies/privacy-policy/).

## Your control

Revoking Google access stops new Google Health reads after token revocation; it does not automatically delete optional memories. Delete saved memories before disconnecting, or use the Cloudflare namespace as operator to remove your account’s memory. Disabling memory hides its tools and stops applying it but does not erase storage. For a single-user deployment, deleting the dedicated memory namespace removes its data. Do not delete the OAuth namespace.


You can revoke access at any time at <https://myaccount.google.com/permissions>, by disconnecting the connector in Claude, or with `./health logout` (local mode). Revoking access makes the stored token useless.

## Google API Services User Data Policy

Use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements, and to the [Google Health API Developer and User Data Policy](https://developers.google.com/health/policies/health-api-developer-user-data-policy).

## Not medical advice

The software only relays data your device recorded. It is not a medical device and does not diagnose, treat or prevent any condition. Talk to a doctor about health decisions.

## Contact

Open an issue at <https://github.com/stasnowaczyk/google-health-mcp/issues>.
