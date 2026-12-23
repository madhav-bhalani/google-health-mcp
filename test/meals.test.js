import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { setTimeZone, getTimeZone } from "../src/core/dates.js";
import { analyzeMeals, mealProfile } from "../src/core/meals.js";
import { registerTools } from "../src/core/tools.js";

// Synthetic records model the documented Google Health nutrition-log payload.
const date = "2026-12-21";
const at = (d, time) => d + "T" + time + ":00+05:30";
const food = (d, time, label, kcal, protein = 10, carbs = 20, fat = 5) => ({
  nutritionLog: {
    interval: { startTime: at(d, time) }, foodDisplayName: label, mealType: "SNACK",
    energy: { kcal }, nutrients: [{ nutrient: "PROTEIN", quantity: { grams: protein } }],
    totalCarbohydrate: { grams: carbs }, totalFat: { grams: fat },
  },
});
const night = (d, time, main = true) => ({ sleep: { interval: { endTime: at(d, time) }, metadata: main ? { mainSleep: true } : {} } });
const exercise = (d, start, end, type = "WORKOUT") => ({ exercise: { interval: { startTime: at(d, start), endTime: at(d, end) }, exerciseType: type } });
const profile = { lunch_start: "13:00", lunch_end: "14:30", dinner_start: "20:00", snack_food_patterns: ["fruit", "nuts", "boiled eggs"], reliable_from: "2026-12-01T00:00:00+05:30" };
function run(d, nutrition, sleep = [], workouts = [], opts = {}) {
  const old = getTimeZone();
  setTimeZone("Asia/Kolkata");
  try { return analyzeMeals({ nutrition, sleep, workouts, start: d, end: d, profile, ...opts }); }
  finally { setTimeZone(old); }
}

test("training weekday uses actual sleep and exercise; grouping and macros preserve source labels", () => {
  const r = run(date, [
    food(date, "20:40", "Main dinner", 500), food(date, "19:40", "Boiled eggs", 150),
    food(date, "13:45", "Main lunch", 500), food(date, "11:05", "Fruit", 90),
    food(date, "09:22", "Toast", 160, 6), food(date, "09:10", "Main breakfast", 270, 20),
    food(date, "05:45", "Small breakfast bar", 120),
  ], [night(date, "05:20"), night(date, "16:00", false)], [exercise(date, "07:00", "08:45")]);
  const day = r.days[0], m = day.meals;
  assert.equal(day.wake_time, date + " 05:20");
  assert.deepEqual(m.map(x => x.category), ["morning_snack", "breakfast", "morning_snack", "lunch", "evening_snack", "dinner"]);
  assert.deepEqual(m.map(x => x.workout_context), ["pre_workout", "post_workout", null, null, null, null]);
  assert.equal(m[1].entries.length, 2);
  assert.equal(m[1].entries[0].original_category, "SNACK");
  assert.equal(m[1].totals.protein_g, 26);
  assert.equal(day.totals.calories_kcal, 1790);
  assert.equal(day.categories.breakfast.totals.calories_kcal, 430);
  assert.equal(day.routine, "office");
});

test("late Saturday wake makes 10:30 the first breakfast; later weekday wake also works", () => {
  for (const d of ["2026-12-19", date]) {
    const day = run(d, [food(d, "10:30", "Breakfast", 350)], [night(d, "09:45")]).days[0];
    assert.equal(day.meals[0].category, "breakfast");
    assert.equal(day.routine, d === date ? "office" : "flexible");
  }
});

test("late Sunday workout permits post-workout brunch despite clock time", () => {
  const d = "2026-12-20";
  const day = run(d, [food(d, "09:30", "Fruit", 100), food(d, "12:20", "Main meal", 400)], [night(d, "08:30")], [exercise(d, "10:30", "12:00")]).days[0];
  assert.deepEqual(day.meals.map(m => [m.category, m.workout_context]), [["morning_snack", "pre_workout"], ["breakfast", "post_workout"]]);
});

test("flexible day override and delayed lunch use the actual sequence", () => {
  const day = run(date, [food(date, "11:30", "Main meal", 450), food(date, "16:00", "Main meal", 550), food(date, "22:00", "Dinner", 500)], [night(date, "10:30")], [], { dayType: "flexible" }).days[0];
  assert.equal(day.routine, "flexible");
  assert.deepEqual(day.meals.map(m => m.category), ["breakfast", "lunch", "dinner"]);
});

test("historical cutoff prevents inferred labels from stale timestamps", () => {
  const r = run(date, [food(date, "09:00", "Breakfast", 450), food(date, "13:30", "Lunch", 500)], [night(date, "08:00")], [], { profile: { ...profile, reliable_from: at(date, "13:00") } });
  assert.equal(r.days[0].meals[0].category, "unclassified");
  assert.equal(r.days[0].meals[0].timestamp_reliability, "before_reliable_from");
  assert.equal(r.days[0].meals[1].category, "lunch");
  assert.equal(r.days[0].totals.calories_kcal, 950);
});

test("missing metrics, timestamps, and partial sources are explicit; valid zero is retained", () => {
  const missing = food(date, "10:00", "Food", undefined, undefined, null, 0);
  missing.nutritionLog.nutrients = [];
  const noTime = food(date, "13:00", "Unknown time", 100);
  delete noTime.nutritionLog.interval;
  const r = run(date, [missing, noTime], [], [], { unavailable: { sleep: "API unavailable" }, truncated: ["nutrition"] });
  const m = r.days[0].meals[0];
  assert.deepEqual(m.totals, { calories_kcal: null, protein_g: null, carbs_g: null, fat_g: 0 });
  assert.deepEqual(m.coverage.fat_g, { measured: 1, entries: 1 });
  assert.equal(m.confidence, "low");
  assert.equal(m.provisional, true);
  assert.equal(r.unassigned_entries.length, 1);
  assert.equal(r.unavailable.sleep, "API unavailable");
  assert.deepEqual(r.truncated_sources, ["nutrition"]);
});

test("grouping respects maximum span and separates workout boundaries", () => {
  const day = run(date, ["09:00", "09:20", "09:40", "10:00"].map(t => food(date, t, "Food", 100)), [night(date, "08:00")], [exercise(date, "09:30", "10:00")], { profile: { ...profile, grouping_gap_minutes: 20, grouping_span_minutes: 30 } }).days[0];
  assert.deepEqual(day.meals.map(m => m.entries.length), [2, 1, 1]);
  assert.deepEqual(day.meals.map(m => m.workout_context), ["pre_workout", "during_workout", "post_workout"]);
  assert.equal(day.totals.calories_kcal, 400);
});

test("profile validates configuration", () => {
  assert.throws(() => mealProfile({ lunch_start: "25:00" }), /HH:MM/);
  assert.throws(() => mealProfile({ grouping_gap_minutes: -1 }), /positive/);
  assert.throws(() => mealProfile('{"unknown":true}'), /unknown setting/);
  assert.throws(() => mealProfile("{"), /valid JSON/);
});

test("MCP integration fetches nutrition, sleep and workouts; reports context errors", async () => {
  const old = getTimeZone();
  setTimeZone("Asia/Kolkata");
  try {
    let handler;
    const calls = [];
    const client = { listPoints: async (type, kind, s, e) => {
      calls.push([type, kind, s, e]);
      if (type === "sleep") throw Error("Sleep not available");
      if (type === "nutrition-log") return [food(date, "10:30", "Main meal", 350)];
      return [];
    } };
    registerTools({ registerTool(name, _, fn) { if (name === "health_meal_analysis") handler = fn; } }, { client, z, mealProfileJson: JSON.stringify(profile) });
    const res = await handler({ start_date: date, end_date: date });
    assert.ok(!res.isError, res.content[0].text);
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(parsed.unavailable.sleep, "Sleep not available");
    assert.equal(parsed.days[0].meals[0].category, "breakfast");
    assert.deepEqual(calls.find(c => c[0] === "exercise"), ["exercise", "session", "2026-12-20", date]);
    assert.equal((await handler({ end_date: "2026-02-30" })).isError, true);
  } finally { setTimeZone(old); }
});

test("unverified older timestamps still use normal classification rules", () => {
  const m = run(date, [food(date, "10:30", "Breakfast", 350)], [night(date, "09:45")], [], { profile: { ...profile, reliable_from: null } }).days[0].meals[0];
  assert.equal(m.category, "breakfast");
  assert.equal(m.timestamp_reliability, "unverified");
  assert.equal(m.confidence, "high");
});

test("exercise filter and minimum duration avoid attributing snacks to excluded sessions", () => {
  const d = "2026-12-20";
  const r = run(d, [food(d, "09:15", "Food", 380)], [night(d, "08:00")], [exercise(d, "08:00", "09:00", "WALK"), exercise(d, "09:30", "09:35", "WORKOUT")],
    { profile: { ...profile, workout_types: ["WORKOUT"] } });
  assert.equal(r.days[0].meals[0].workout_context, null);
  assert.deepEqual(r.days[0].recorded_workouts, []);
});

test("unfamiliar restaurant food follows meal sequence even when a snack is larger than lunch", () => {
  const d = "2026-12-19";
  const day = run(d, [
    food(d, "10:30", "Restaurant sandwich", 220),
    food(d, "13:40", "Soup", 180),
    food(d, "16:00", "Burger and fries", 800),
    food(d, "20:45", "Pizza", 600),
    food(d, "22:30", "Ice cream", 350),
  ], [night(d, "09:45")]).days[0];
  assert.deepEqual(day.meals.map(m => m.category), ["breakfast", "lunch", "afternoon_snack", "dinner", "evening_snack"]);
  assert.equal(day.categories.afternoon_snack.totals.calories_kcal, 800);
});

test("same restaurant food at the same time is delayed lunch if lunch was skipped", () => {
  const d = "2026-12-19";
  const day = run(d, [food(d, "10:30", "Restaurant sandwich", 220), food(d, "16:00", "Burger and fries", 800)], [night(d, "09:45")]).days[0];
  assert.deepEqual(day.meals.map(m => m.category), ["breakfast", "lunch"]);
});

test("light and unfamiliar lunch and dinner do not depend on an energy threshold", () => {
  const d = "2026-12-20";
  const day = run(d, [
    food(d, "10:00", "Toast", 180),
    food(d, "14:00", "Soup", 150),
    food(d, "20:30", "Small sandwich", 220),
  ], [night(d, "09:00")]).days[0];
  assert.deepEqual(day.meals.map(m => m.category), ["breakfast", "lunch", "dinner"]);
});

test("a snack food can itself be a meal, and a later snack stays a snack", () => {
  const day = run(date, [
    food(date, "08:30", "Boiled eggs", 150),
    food(date, "13:40", "Fruit", 280),
    food(date, "16:00", "Unknown food", 450),
    food(date, "20:30", "Nuts", 320),
  ], [night(date, "08:00")]).days[0];
  assert.deepEqual(day.meals.map(m => m.category), ["breakfast", "lunch", "afternoon_snack", "dinner"]);
});

test("proximity to a previous main meal makes an additional eating occasion ambiguous", () => {
  const d = "2026-12-19";
  const day = run(d, [food(d, "12:20", "Breakfast", 400), food(d, "13:20", "Restaurant food", 500)], [night(d, "11:30")]).days[0];
  assert.equal(day.meals[0].category, "breakfast");
  assert.ok(["afternoon_snack", "unclassified"].includes(day.meals[1].category));
});

test("a familiar commute snack just before a later dinner does not consume the dinner category", () => {
  const day = run(date, [
    food(date, "08:30", "Breakfast", 350),
    food(date, "13:30", "Lunch", 500),
    food(date, "20:10", "Boiled eggs", 150),
    food(date, "21:20", "Restaurant meal", 550),
  ], [night(date, "08:00")]).days[0];
  assert.deepEqual(day.meals.map(m => m.category), ["breakfast", "lunch", "evening_snack", "dinner"]);
});

test("unknown food categories work even with an empty snack pattern list", () => {
  const d = "2026-12-19";
  const day = run(d, [
    food(d, "10:30", "Cafe breakfast", 230),
    food(d, "13:40", "Restaurant soup", 180),
    food(d, "16:00", "Restaurant platter", 700),
    food(d, "20:30", "Small restaurant sandwich", 200),
    food(d, "22:15", "Dessert", 500),
  ], [night(d, "09:45")], [], { profile: { ...profile, snack_food_patterns: [] } }).days[0];
  assert.deepEqual(day.meals.map(m => m.category), ["breakfast", "lunch", "afternoon_snack", "dinner", "evening_snack"]);
});

test("a larger pre-workout snack does not consume breakfast when a post-workout meal follows", () => {
  const day = run(date, [
    food(date, "05:40", "Unknown food", 420),
    food(date, "09:15", "Breakfast", 330),
  ], [night(date, "05:15")], [exercise(date, "07:00", "08:45")]).days[0];
  assert.deepEqual(day.meals.map(m => [m.category, m.workout_context]), [["morning_snack", "pre_workout"], ["breakfast", "post_workout"]]);
});

test("an ambiguous familiar snack after a missed lunch is not forced into lunch", () => {
  const day = run(date, [
    food(date, "09:00", "Breakfast", 400),
    food(date, "16:00", "Nuts", 120),
  ], [night(date, "08:00")]).days[0];
  assert.equal(day.meals[1].category, "unclassified");
  assert.equal(day.meals[1].confidence, "low");
});
