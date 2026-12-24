# Baymax Memory (optional, remote only)

Baymax Memory extends the read-only Google Health MCP with private, user-approved personalization. It is disabled by default, does not change Google scopes or `MEAL_PROFILE_JSON`, and does not expose write tools in local stdio. ChatGPT and Claude can use the same memory when connected to the same Worker as the same authenticated Google account.

## Configure your own Worker

1. Deploy the updated Worker in your own Cloudflare account. The repository declares an ID-less `BAYMAX_MEMORY` binding; Wrangler can automatically provision a separate namespace, just as for `OAUTH_KV`. Verify the actual binding in the Cloudflare dashboard. Do not reuse the OAuth namespace.
2. If provisioning is unavailable, create a separate KV namespace manually and bind it as `BAYMAX_MEMORY`. Keep any account-specific namespace IDs in your private deployment configuration, not the public fork. Verify subsequent deployments preserve the same namespace.
3. Generate a new dedicated encryption key using `openssl rand -base64 32`. Save the key securely (for example a password manager), and set it as the Worker secret `BAYMAX_MEMORY_ENCRYPTION_KEY`. Never reuse an OAuth/client secret or publish the key.
4. Set the Worker variable or secret `BAYMAX_MEMORY_MODE` to `manual`. Deploy the updated Worker. Reconnect or refresh the MCP client so it discovers the new tools. No new Google authorization scopes are required.
5. For development, use Wrangler’s separate local KV binding and ignored `.dev.vars` containing a **test** key, not production secrets. To disable, remove the mode or set it to a value other than `manual`; this does not erase memory.

The default Wrangler configuration declares an empty separate namespace for automatic provisioning, but does not enable memory tools or write any data. Existing stateless classification behavior is unaffected.

## What the tools do

- `health_memory_get`: inspect settings, a specific date's corrections, or paginated correction dates (`list_dates: true`). No write.
- `health_memory_preview`: prepare a save, single-record deletion or whole-scope deletion. Returns the exact before/after records, selected source foods, and a five-minute encrypted, account-bound confirmation token. No write.
- `health_memory_apply`: accepts that exact confirmation token and `confirmed: true` only after the user explicitly confirms the preview. Writes one private KV bucket, never Google Health.

The connected model must show the preview and wait for an explicit user response before every change, including deletions. If the user modifies the proposal, prepare a fresh preview. MCP clients may additionally require permission for writable tools. **The server validates and binds the proposed operation but cannot prove the model actually received a human response.** For an independently enforced human approval guarantee, disable writes or add a separate trusted approval interface (not included here). Never authorize a write based solely on inferred history or a tool-generated estimate.

### Proactive memory suggestions

When memory is enabled, the Worker advertises memory-discovery guidance in its MCP initialization instructions and tool descriptions. The connected model should offer to remember useful user-stated information even if the user has not explicitly said “remember.” The server does not receive the conversation or run a background memory detector; it validates only the structured proposals the client sends. Model compliance varies by client.

| User tells the model | Expected behavior |
| --- | --- |
| “That fruit was part of breakfast, not a snack.” | Offer an exact entry or meal-group correction after identifying the source entries. |
| “I usually eat oats for breakfast between 8 and 9.” | Offer a recurring food habit; clarify any missing effective dates or scope. |
| “Next weekend I may eat irregularly and forget to log meals.” | Offer a dated lifestyle plan with possible incomplete logging; confirm inclusive dates, without assuming retrospective logging or a workout break. |
| “What if I changed my office hours?” | Do not propose a hypothetical change as a memory. |
| “How many calories are in oats?” | Do not propose a memory. |

Check existing memory when relevant and avoid duplicate suggestions. If the preview returns `already_saved`, no confirmation or write is needed. Respect a declined proposal; do not repeatedly ask about the same information. If the user requests deletion, preview it and obtain confirmation just like any other change. Merely telling the model a preference, asking it to remember, or confirming a meal estimate is not approval of an exact memory preview. Nothing is written until the separate confirmation and apply step. If a five-minute token expires, preview again and obtain fresh confirmation.

Always identify the memory owner in user-facing messages: “Would you like Baymax to remember this?”, “This is a proposed change to Baymax's memory; nothing has been saved yet”, or, after successful apply, “Saved to Baymax's memory.” Use the same distinction when reading, updating, deleting, declining or reporting an error. Baymax's memory is separate from the AI client's native memory and current conversation context. Consent for one memory system is not consent for the other. Avoid ambiguous wording such as “I'll remember that.”

After deploying a guidance change, refresh or reconnect the MCP client and start a fresh conversation to test it. If a client ignores the initialization instructions or tool descriptions, add equivalent guidance to that client's custom instructions when available. There is no guarantee that every model will proactively call the tools.

### Supported proposals

| Type | Fields and behavior |
| --- | --- |
| `correction` | Date, exact `entry_refs` from `health_meal_analysis`, and a category (breakfast, lunch, dinner, morning/afternoon/evening snack, unclassified). One ref corrects a food; all refs from a meal correct the entire group in one write. |
| `profile` | Effective date, optional expiry date, and allowed personal settings: `office_days`, `lunch_start`, `lunch_end`, `dinner_start`, `snack_food_patterns`. Technical thresholds, timestamp cutoff and credentials cannot be changed. |
| `day_override` | Inclusive start/end dates, optional routine, confirmed single-date logging mode, and structured temporary lifestyle context. Only applies within that date range. |
| `food_habit` | Exact normalized food name, category, typical clock window, effective date, optional expiry, office/flexible routine and recorded-training/no-recorded-training context. These are preferences, not proof an occasion occurred. |

The server checks source records again before applying a correction. Records that are edited, removed or ambiguous do not get silently re-matched. Corrections never change original timestamps or nutrients. Group and individual corrections can coexist; newer explicitly approved corrections replace overlapping refs without reviving older categories upon deletion. A later update to a profile or the exact same food-habit scope can supersede earlier dated preferences; deleting it can expose earlier applicable preferences. Overlapping contradictory food habits with differing scopes are rejected until the conflict is resolved. Preview shows the affected scope so the user can decide.

### Temporary lifestyle context

A day override can contain optional `lifestyle_context` fields:

| Field | Values |
| --- | --- |
| `activities` | List of `travel`, `vacation`, `social_outings`, `work_from_home` |
| `workout_plan` | `break`, `usual` |
| `meal_schedule` | `irregular`, `usual` |
| `logging_expectation` | `may_be_incomplete`, `usual` |
| `wake_schedule` | `earlier`, `later`, `irregular`, `usual` |
| `expected_wake_window` | Optional planned `start` and `end` in HH:MM, or `null` to clear a previous overlapping plan |

Example (fictional dates):

```json
{
  "type": "day_override",
  "start_date": "2027-01-10",
  "end_date": "2027-01-12",
  "day_type": "flexible",
  "lifestyle_context": {
    "activities": ["vacation", "social_outings"],
    "workout_plan": "break",
    "meal_schedule": "irregular",
    "logging_expectation": "may_be_incomplete"
  }
}
```

Preview and confirm these dates and plans before writing. Only the listed dates get the context; later days automatically use their normal preferences. Date overrides remain available when reviewing their original historical dates. Overlapping plans merge by field; a more recent applicable plan can explicitly set activities to an empty list, schedules to `usual`, or the expected wake window to `null` to clear an earlier plan.

- Travel, vacation, social outings or irregular meals use the flexible routine by default unless a dated or per-call routine was explicitly selected. Working from home alone does not imply flexible hours.
- Unusual activities, meal schedules or planned wake changes disable ordinary historical cohort comparisons, routine batch reconstructions and retrospective food-habit guesses on those dates. Structural batch warnings and explicitly confirmed retrospective logging still work. Confirmed entry corrections and exact recorded-time food preferences continue to apply.
- Possible incomplete logging suppresses sparse-day comparisons; it does **not** declare records incomplete, invent missed food, or activate retrospective mode. Atypical or possibly incomplete days are excluded from learning normal recurring patterns. Strong historical batch evidence is still available on otherwise ordinary days with only a possible logging difficulty.
- Planned workout breaks never override an actual recorded workout, and planned wake times never replace observed main sleep. When the recorded workout contradicts the plan, the result explicitly says so; no recorded workout is not proof of rest. Food totals and source timestamps remain unchanged.
- `logging_mode` remains an explicit actual logging report for a single non-future date, independent of the prospective `logging_expectation`.

### Example workflow

Ask “Change yesterday’s fruit entry to an afternoon snack, and remember it.” Baymax retrieves the meal analysis, uses the exact opaque reference for that entry, and previews the proposed correction. Review the date, food, timestamp and intended category; reply affirmatively only if accurate. Baymax calls apply and reports whether the KV write was accepted. Ask for the same date again to see the confirmed category. You can also ask to inspect, update or forget particular memories.

## How memory affects analysis

The baseline `MEAL_PROFILE_JSON` remains untouched. Dated approved profile preferences overlay the permitted settings, date-specific exceptions override the routine/logging mode, and explicit per-call settings override saved date exceptions for that request. Confirmed entry corrections override inferred categories. Matching food preferences can produce a provisional category or retrospective suggestion but never confirm consumption times. Incomplete source context or uncertain timestamps limit preference use. A changed meal can alter the inferred sequence; nearby later meals may remain provisional.

Historical evidence is recalculated on demand; it is never silently persisted. A retrospective/unreliable day cannot establish a trustworthy timing pattern merely because a category was corrected. User-confirmed corrected labels contribute timing evidence only if the day also has a saved explicit recorded-timestamps confirmation and meets the existing history requirements. AI-generated suggestions and food-preference classifications are not treated as ground truth.

## Storage and guardrails

- Encrypted AES-GCM bucket contents with fresh nonces and associated data bound to their account/scope. The dedicated root secret derives separate per-account encryption and reference keys. Keys include an opaque account prefix and date for date-scoped correction buckets; dates are visible KV metadata, not encrypted values. The authenticated OAuth subject, never a tool argument, determines the account.
- Separate settings bucket and per-date correction buckets; each accepted change writes only one bucket. No raw food logs or nutrients in KV: references are account-keyed fingerprints of source data, not raw IDs or whole records. Exact duplicate indistinguishable entries cannot be corrected until distinguishable source records exist.
- Strict typed proposals, bounded bucket size, short-lived authenticated confirmation token, revision checks, and duplicate no-ops. Expiry and date ranges are validated. A correction requires current Google access and complete source data; standalone memory tools also check Google access.
- Cloudflare KV is eventually consistent and does not provide atomic compare-and-swap. The revision checks catch stale previews when the latest value is visible; simultaneous writes across locations can still race. Avoid concurrent memory edits from multiple clients. A successful write may not immediately appear in another region. No absolute cross-location transaction or replay-prevention guarantee is claimed.
- Confirmed memories stay until you delete them. Temporary preferences cease applying after their inclusive expiry date; expired preference records remain inspectable until explicitly deleted. Date overrides naturally stop applying outside the specified dates. Deletions remove personal values from the bucket; when empty, a revision-only tombstone expires after 24 hours to reduce replay risk. No shadow history or copy of deleted corrections is retained. Inspect settings and list correction dates; delete an individual memory or entire settings/date scope after confirmation. There is no multi-bucket atomic delete-all tool. For a single-user deployment the operator can erase the dedicated namespace to remove everything.
- If memory reads or decryption fail, analysis explicitly reports it and falls back to Phase 2. Standalone writes fail rather than claiming success. Losing the encryption key leaves existing values unreadable; changing it also changes the account prefixes. Keep a secure backup; automatic key rotation/migration is not implemented. Revoking Google access or disabling the feature does not automatically erase KV data.
- Never store arbitrary chat text, credentials, exact consumption guesses, or unconfirmed inferred habits. This software organizes logs, not medical or dietary prescriptions.

See the [Cloudflare KV consistency documentation](https://developers.cloudflare.com/kv/concepts/how-kv-works/) for limitations and [privacy policy](../PRIVACY.md) for retention.
