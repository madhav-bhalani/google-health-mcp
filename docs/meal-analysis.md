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

## Reading the results

- `days[].wake_time` comes only from main sleep. A missing main sleep stays null.
- `days[].meals[].category` is inferred. The original meal type and source timestamp remain on every entry.
- `workout_context` is independent from category, so breakfast can also be a post-workout meal. The same food is counted only once toward daily totals.
- `categories` contains summed nutrients by inferred category. Each nutrient has a separate coverage count so absent values are distinguishable from measured zero.
- `provisional`, `confidence`, `reason`, `timestamp_reliability`, `unavailable`, and `truncated_sources` describe uncertainty and partial data. The tool reruns classification with fresh records on each call.
- `unassigned_entries` holds returned records without usable timestamps. These cannot safely be assigned to any day's totals.
- Daily totals here are sums of returned individual logs and may differ from the API's official daily rollups. Check coverage, truncation and the original nutrition tool before using them as complete totals.

This classifier does not track calendar holidays, learn from past corrections, store manual overrides, predict future workouts or reconstruct consumption times that FoodNoms or another app replaced. It is designed to help organize food logs and is not dietary or medical advice.
