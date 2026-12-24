# Personalized meal analysis

`health_meal_analysis` is an optional custom tool for read-only interpretation of logged nutrition. It does not change the original records or the existing nutrition tool. The default range is today; request up to 14 days using inclusive `start_date` and `end_date`. Use `day_type: "flexible"` for a holiday or outing, `"office"` for an office routine, or omit it to use the configured weekdays.

## Configuration

The Worker and local server accept an optional JSON environment value, `MEAL_PROFILE_JSON`. Without it the tool uses generic defaults. Configure it privately in a single-user deployment. Do not commit a personal routine or real food records to the public fork.

For local Worker development, set the value in the ignored `.dev.vars` file. For the remote Worker, configure the value as a Cloudflare secret when ready to deploy. For the stdio server, supply the environment variable when launching the process. The same `TIME_ZONE` setting used by the other health tools determines local meal dates.

Example with fictional preferences:

```json
{
  "office_days": [1, 2, 3, 4, 5],
  "lunch_start": "12:00",
  "lunch_end": "15:00",
  "dinner_start": "19:00",
  "grouping_gap_minutes": 20,
  "grouping_span_minutes": 45,
  "main_meal_kcal": 300,
  "breakfast_after_wake_minutes": 240,
  "min_main_meal_gap_minutes": 120,
  "delayed_meal_gap_minutes": 180,
  "pre_workout_minutes": 120,
  "post_workout_minutes": 120,
  "workout_min_duration_minutes": 20,
  "workout_types": [],
  "snack_food_patterns": ["fruit", "nuts"],
  "reliable_from": null
}
```

- Weekday numbers run from 0 (Sunday) to 6 (Saturday).
- Meal windows are hints and never specify a fixed wake time. Main sleep provides the actual wake time if recorded.
- Nearby food entries are grouped only within the configured gap and maximum span, and never across a workout-context boundary. A group is an inference, not proof that the entries were eaten together.
- The main signals are actual wake-up time, recorded workout times, usual meal windows, previous main meals and time between eating occasions. `min_main_meal_gap_minutes` and `delayed_meal_gap_minutes` are configurable timing hints. Closely spaced main meals may receive low-confidence snack classifications.
- `main_meal_kcal` is a supporting classification heuristic, not a calorie target or a mandatory minimum for breakfast, lunch or dinner. Unfamiliar foods and restaurant meals follow the same rules. The optional `snack_food_patterns` list helps distinguish ambiguous occasions, such as a familiar snack followed shortly by another likely meal. A food can be a snack or main meal depending on context.
- `workout_types` is an optional list of Google Health exercise type values. An empty list includes any recorded exercise meeting the minimum duration.
- Set `reliable_from` to an RFC3339 date and time (with offset) when imported timestamps began representing actual log times. Earlier entries remain unclassified and retain their nutritional values. With no cutoff, timestamps are unverified.
- `day_type` is a per-call override; holidays and outings are not detected automatically.

A single-user deployment can pass the profile to the deployed Worker using `npx wrangler secret put MEAL_PROFILE_JSON`. Do not include private schedule contents in command arguments or source control.

## Phase 2: historical patterns and retrospective logging

The default analysis also requests up to 30 preceding calendar days (before the *first* requested date). Use `history_days: 0` to disable the additional history reads, or 1–60 to change the window. The default requires an explicit `reliable_from` cutoff; without one, historical learning is disabled. It may take several weeks to accumulate enough trustworthy examples. This is read-only, on-demand inference: the analysis never writes KV or Google Health. Optional [Baymax Memory](baymax-memory.md) can supply separately user-approved corrections and preferences. Historical suggestions are never automatically saved.

Set `include_habits: true` to include summaries of recurring foods and food combinations with their typical time windows, inferred categories, and distinct-day counts (up to 50 foods and 25 combinations per cohort). Example:

```json
{
  "start_date": "2026-12-21",
  "end_date": "2026-12-21",
  "history_days": 30,
  "include_habits": true
}
```

### Historical evidence and safeguards

- Separate cohorts by configured office/flexible routine and presence/absence of a recorded qualifying workout. These are not verified office attendance or proof of rest. Historical days use their configured routine, not the target day's override.
- Learn only from earlier days with a main sleep, reliable configured timestamps, at least three recorded occasions spread over at least four hours, and no overwhelmingly concentrated recording window. Exclude dense groups of four or more distinct foods recorded within ten minutes from historical evidence; ordinary meals may also meet that criterion, so coverage is deliberately conservative. Low-confidence or unclassified observations cannot establish habits, and competing labels/times weaken evidence.
- Normalize Unicode, case, punctuation and spacing; do not fuzzy-merge different foods or preparations. A food or pair needs at least five matching distinct days, at least 70% consistency among days the food was observed (or both members of the pair were observed), and a consistent window of no more than 90 minutes. Repeated entries on one day do not increase day support. Recurring pairs come from previously grouped occasions, not verified co-consumption. Conflicting patterns stay unresolved.
- A historical window must be compatible with the target's recorded wake time, workout context and, for reconstruction, the original log time. History never overrides a normally timestamped meal; compatible evidence may appear as a `historical_hint` on low-confidence meals.
- If a historical source fails or is truncated, the tool keeps normal current-date analysis, marks history unavailable and does not reconstruct from incomplete history. Current missing sleep/workout context also prevents history-based estimates. A truncated current nutrition response prevents anomaly assessment.

### Batch detection and reconstruction

If you explicitly tell Baymax that all of a single day's entries were logged retrospectively, it can rerun with `logging_mode: "retrospective"` even when the automatic detector misses a small batch. If you instead confirm the timestamps are accurate (e.g. a real late dinner), use `logging_mode: "recorded"` to suppress the automatic batch warning. These per-call overrides never change the original data, reliability cutoff or future analyses; use them only after user confirmation. Default `"auto"` is unchanged.

The detector searches for groups of at least four distinct named foods logged within ten elapsed minutes (including partial-day batches). It reports `suspected_batch_logging` when foods point to at least two historical meal/workout contexts and at least two distinct foods are more than 90 minutes outside their typical windows. Without such evidence, the conservative structural fallback reports `possible_batch_logging` only when all returned food entries are in one late cluster with at least six distinct foods and at least eight hours since recorded wake-up. This can still be a real late meal; it is not proof of retrospective logging.

Affected timestamp groups are returned as provisional `unclassified` meals rather than silently treated as dinner. `baseline_category` preserves the original rule-based label for comparison. Other categories on that day remain provisional because the sequence may be incomplete. `requires_confirmation` instructs the connected AI to ask the user to clarify the proposed reconstruction.

`reconstruction.suggestions` references original entries by zero-based meal/entry indices and provides the proposed category, medium or low confidence, observed-day support and **historical** time window, or an unresolved result. `suggested_occasions` groups compatible estimates using intersecting time windows and the same category/workout context. Never add suggestions to daily totals: their source entries are already included among the recorded meals. No actual consumption timestamps are recovered or invented.

`logging_coverage` describes returned records and compares recorded occasion counts with similar eligible past days when a completed day is available. An unusually sparse logging day is not proof of a missed meal. Smaller or less distinctive batches may go undetected; a large genuine meal may be flagged. The thresholds are conservative heuristics, not calibrated probabilities. They should be evaluated with real logs before relying on inferred classifications.

### Optional temporary lifestyle context

With remote memory enabled, user-confirmed date-specific lifestyle plans can select a flexible routine, limit ordinary historical comparisons on atypical days, and suppress sparse-day comparisons when logging may be incomplete. These are plans, not recorded observations. The classifier still returns the recorded workout, sleep and nutrition data and can flag structural batch logging. See [Baymax Memory](baymax-memory.md#temporary-lifestyle-context).

## Reading the results

- `days[].wake_time` comes only from main sleep. A missing main sleep stays null.
- `days[].meals[].category` is inferred. The original meal type and source timestamp remain on every entry.
- `workout_context` is independent from category, so breakfast can also be a post-workout meal. The same food is counted only once toward daily totals.
- `categories` contains summed nutrients by inferred category. Each nutrient has a separate coverage count so absent values are distinguishable from measured zero.
- `provisional`, `confidence`, `reason`, `timestamp_reliability`, `unavailable`, and `truncated_sources` describe uncertainty and partial data. The tool reruns classification with fresh records on each call.
- `unassigned_entries` holds returned records without usable timestamps. These cannot safely be assigned to any day's totals.
- Daily totals here are sums of returned individual logs and may differ from the API's official daily rollups. Check coverage, truncation and the original nutrition tool before using them as complete totals.

This classifier does not automatically track calendar holidays, predict future workouts, or recover exact consumption times that FoodNoms or another app replaced. Optional remote memory can retain explicitly approved corrections and date overrides, while the default classifier remains stateless. It is designed to help organize food logs and is not dietary or medical advice.
