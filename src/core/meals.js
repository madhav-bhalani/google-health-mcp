// Read-only, runtime-independent meal analysis. Rules are heuristics, not dietary recommendations.
import { localTime, addDays } from "./dates.js";

const MINUTE = 60_000;
const stamp = (value) => typeof value === "string" ? Date.parse(value) : NaN;
const local = (ms) => Number.isFinite(ms) ? localTime(new Date(ms).toISOString()) : null;
const clock = (value) => value ? +value.slice(11, 13) * 60 + +value.slice(14, 16) : NaN;
const fromClock = (value) => +value.slice(0, 2) * 60 + +value.slice(3);
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const metric = (v) => {
  if (typeof v !== "number" && (typeof v !== "string" || !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const keys = ["calories_kcal", "protein_g", "carbs_g", "fat_g"];
const round = (n) => Math.round(n * 100) / 100;

const defaults = {
  office_days: [1, 2, 3, 4, 5],
  lunch_start: "12:00",
  lunch_end: "15:00",
  dinner_start: "19:00",
  grouping_gap_minutes: 20,
  grouping_span_minutes: 45,
  main_meal_kcal: 300,
  breakfast_after_wake_minutes: 240,
  min_main_meal_gap_minutes: 120,
  delayed_meal_gap_minutes: 180,
  pre_workout_minutes: 120,
  post_workout_minutes: 120,
  workout_min_duration_minutes: 20,
  workout_types: [],
  snack_food_patterns: [],
  reliable_from: null,
};

/** Optional JSON configuration, supplied at runtime (never commit personal schedules). */
export function mealProfile(value) {
  let input = value;
  if (typeof input === "string") {
    try { input = JSON.parse(input); } catch { throw new Error("MEAL_PROFILE_JSON must contain valid JSON."); }
  }
  if (input == null) input = {};
  if (typeof input !== "object" || Array.isArray(input)) throw new Error("Meal profile must be an object.");
  const result = { ...defaults, ...input };
  if (Object.keys(input).some(k => !Object.hasOwn(defaults, k))) throw new Error("Meal profile contains an unknown setting.");
  for (const k of ["lunch_start", "lunch_end", "dinner_start"]) {
    if (typeof result[k] !== "string" || !clockPattern.test(result[k])) throw new Error(`Meal profile ${k} must be HH:MM.`);
  }
  if (!(fromClock(result.lunch_start) < fromClock(result.lunch_end) && fromClock(result.lunch_end) <= fromClock(result.dinner_start))) {
    throw new Error("Meal profile meal windows must be in chronological order.");
  }
  if (!Array.isArray(result.office_days) || result.office_days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) {
    throw new Error("Meal profile office_days must contain weekday numbers 0–6 (Sunday–Saturday).");
  }
  for (const k of ["grouping_gap_minutes", "grouping_span_minutes", "main_meal_kcal", "breakfast_after_wake_minutes", "min_main_meal_gap_minutes", "delayed_meal_gap_minutes", "pre_workout_minutes", "post_workout_minutes", "workout_min_duration_minutes"]) {
    if (!Number.isFinite(result[k]) || result[k] <= 0) throw new Error(`Meal profile ${k} must be positive.`);
  }
  if (result.grouping_span_minutes < result.grouping_gap_minutes) throw new Error("Meal grouping span must be at least the grouping gap.");
  if (result.delayed_meal_gap_minutes < result.min_main_meal_gap_minutes) throw new Error("Delayed meal gap must be at least the main meal gap.");
  if (!Array.isArray(result.snack_food_patterns) || result.snack_food_patterns.some(p => typeof p !== "string" || !p.trim())) {
    throw new Error("Meal profile snack_food_patterns must contain nonempty strings.");
  }
  if (!Array.isArray(result.workout_types) || result.workout_types.some(t => typeof t !== "string" || !t.trim())) {
    throw new Error("Meal profile workout_types must contain exercise type names.");
  }
  if (result.reliable_from !== null && (typeof result.reliable_from !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(result.reliable_from) || !Number.isFinite(stamp(result.reliable_from)))) {
    throw new Error("Meal profile reliable_from must be an RFC3339 timestamp or null.");
  }
  return result;
}

function entry(point) {
  const v = point?.nutritionLog;
  if (!v) return null;
  const ms = stamp(v.interval?.startTime);
  const protein = (Array.isArray(v.nutrients) ? v.nutrients : []).find(n => n?.nutrient === "PROTEIN");
  return {
    ms,
    ...(point.memory_ref ? { memory_ref: point.memory_ref } : {}),
    timestamp: v.interval?.startTime ?? null,
    time_local: local(ms),
    food: v.foodDisplayName || v.food || null,
    original_category: v.mealType ?? null,
    calories_kcal: metric(v.energy?.kcal),
    protein_g: metric(protein?.quantity?.grams),
    carbs_g: metric(v.totalCarbohydrate?.grams),
    fat_g: metric(v.totalFat?.grams),
  };
}

export function totals(entries) {
  const result = {}, coverage = {};
  for (const k of keys) {
    const values = entries.map(e => e[k]).filter(Number.isFinite);
    result[k] = values.length ? round(values.reduce((a, b) => a + b, 0)) : null;
    coverage[k] = { measured: values.length, entries: entries.length };
  }
  return { totals: result, coverage };
}

function mainWake(sleep, day) {
  const main = sleep.map(p => p?.sleep).filter(s => s?.metadata?.mainSleep === true)
    .map(s => stamp(s.interval?.endTime)).filter(t => local(t)?.startsWith(day + " "));
  return main.length ? Math.max(...main) : NaN;
}

function exerciseIntervals(workouts, profile) {
  return workouts.map(p => {
    const e = p?.exercise;
    return { start: stamp(e?.interval?.startTime), end: stamp(e?.interval?.endTime), type: e?.exerciseType };
  }).filter(w => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end - w.start >= profile.workout_min_duration_minutes * MINUTE &&
    (!profile.workout_types.length || profile.workout_types.includes(w.type)));
}

function workoutContext(ms, workouts, profile) {
  const active = workouts.find(w => ms >= w.start && ms < w.end);
  if (active) return "during_workout";
  const distances = [];
  for (const w of workouts) {
    if (ms < w.start && w.start - ms <= profile.pre_workout_minutes * MINUTE) distances.push({ kind: "pre_workout", gap: w.start - ms });
    if (ms >= w.end && ms - w.end <= profile.post_workout_minutes * MINUTE) distances.push({ kind: "post_workout", gap: ms - w.end });
  }
  return distances.sort((a, b) => a.gap - b.gap)[0]?.kind ?? null;
}

function snackType(time) {
  return time < 12 * 60 ? "morning_snack" : time < 17 * 60 ? "afternoon_snack" : "evening_snack";
}

// Food names and energy provide supporting evidence only. The same food may be
// breakfast, lunch, dinner or a snack depending on the eating occasion.
function looksLikeSnack(entries, profile) {
  return entries.every(e => e.food && profile.snack_food_patterns.some(p => e.food.toLowerCase().includes(p.toLowerCase())));
}

function classify(group, nextGroup, state, profile, dayType, wake, uncertain, provisional) {
  const { entries, context, start, end, reliability } = group;
  if (reliability === "before_reliable_from") {
    return { category: "unclassified", confidence: "low", reason: "Timestamp cannot be used reliably for this entry.", provisional: true };
  }
  const t = clock(local(start));
  const elapsed = Number.isFinite(wake) ? (start - wake) / MINUTE : null;
  if (elapsed !== null && elapsed < 0) {
    return { category: "unclassified", confidence: "low", reason: "Logged before the recorded main wake-up; the eating occasion is uncertain.", provisional: true };
  }

  const seen = state.categories;
  const gap = state.lastMainEnd === null ? Infinity : (start - state.lastMainEnd) / MINUTE;
  const energy = totals(entries).totals.calories_kcal;
  const namedSnack = looksLikeSnack(entries, profile);
  const substantial = energy !== null && energy >= profile.main_meal_kcal;
  const nearWake = elapsed !== null && elapsed <= profile.breakfast_after_wake_minutes;
  const lunchStart = fromClock(profile.lunch_start);
  const lunchEnd = fromClock(profile.lunch_end);
  const dinnerStart = fromClock(profile.dinner_start);
  const lunchWindow = t >= lunchStart && t < lunchEnd;
  const dinnerWindow = t >= dinnerStart;

  const nextTime = nextGroup ? clock(local(nextGroup.start)) : NaN;
  const nextEnergy = nextGroup ? totals(nextGroup.entries).totals.calories_kcal : null;
  const nextNearby = nextGroup && nextGroup.reliability !== "before_reliable_from" &&
    nextGroup.start - end <= profile.delayed_meal_gap_minutes * MINUTE;
  // Only defer a plausible meal when a familiar snack is followed shortly by
  // another stronger candidate. A larger meal hours later is not enough evidence.
  const nextLooksMoreMealLike = namedSnack && nextNearby &&
    nextGroup.start - end <= profile.min_main_meal_gap_minutes * MINUTE &&
    !looksLikeSnack(nextGroup.entries, profile) &&
    nextEnergy !== null && (energy === null || nextEnergy > energy);
  const finish = (category, reason, confidence = "medium") => {
    if (["breakfast", "lunch", "dinner"].includes(category)) {
      state.categories.add(category);
      state.lastMainEnd = end;
    }
    return { category, confidence: uncertain ? "low" : confidence, reason, provisional };
  };
  const snack = (reason, confidence = "medium") => finish(snackType(t), reason, confidence);

  if (seen.has("dinner")) return snack("An additional eating occasion after dinner.");
  if (gap < profile.min_main_meal_gap_minutes) {
    return snack("Close to the preceding main meal; may be a snack or a separate part of that meal.", "low");
  }

  // There may be a pre-workout snack even if its energy exceeds the nominal meal size.
  const followedByPostWorkout = nextGroup?.context === "post_workout" && nextGroup.reliability !== "before_reliable_from";
  if (context === "during_workout") return snack("Food logged during a recorded workout.", "low");
  if (!seen.size && context === "pre_workout" && t < lunchStart &&
      (followedByPostWorkout || namedSnack || !substantial)) {
    return snack("Food before training, with the first main meal still uncertain.", followedByPostWorkout ? "medium" : "low");
  }

  if (!seen.size && !dinnerWindow && (nearWake || context === "post_workout" || t < lunchStart)) {
    if (nextLooksMoreMealLike && (nextTime < lunchStart || nextGroup.context === "post_workout")) {
      return snack("A smaller or familiar snack followed by a more likely first main meal.", "low");
    }
    return finish("breakfast",
      context === "post_workout" ? "First likely main meal after training." :
        nearWake ? "First eating occasion near the actual wake-up time." : "First eating occasion before the lunch window.",
      nearWake && !namedSnack && substantial ? "high" : nearWake || context === "post_workout" ? "medium" : "low");
  }

  if (!seen.has("lunch") && !dinnerWindow && lunchWindow) {
    if (nextLooksMoreMealLike && nextTime < lunchEnd && nextTime >= lunchStart) {
      return snack("A smaller or familiar snack followed by another likely lunch occasion.", "low");
    }
    return finish("lunch", "First likely lunch in the usual lunch window.");
  }

  if (!seen.has("lunch") && t >= lunchEnd && !dinnerWindow &&
      (seen.has("breakfast") ? gap >= profile.delayed_meal_gap_minutes : elapsed === null || elapsed > profile.breakfast_after_wake_minutes)) {
    if (namedSnack && nextLooksMoreMealLike && nextTime >= dinnerStart) {
      return snack("Familiar snack after the usual lunch window with a later evening meal.", "low");
    }
    if (namedSnack && !substantial) {
      return finish("unclassified", "Lunch has not been identified; this could be a snack or a light delayed lunch.", "low");
    }
    return finish("lunch", "Lunch has not been identified and enough time has passed for a delayed main meal.", "low");
  }

  if (dinnerWindow) {
    if (nextLooksMoreMealLike && nextTime >= dinnerStart) {
      return snack("A smaller or familiar evening snack followed by a more likely dinner.", "low");
    }
    return finish("dinner", "First likely main meal in the evening window.", namedSnack || !seen.has("lunch") ? "low" : "medium");
  }

  // An earlier dinner is plausible on a flexible day after a sufficiently separated lunch.
  // Use portion evidence only alongside timing and meal sequence.
  if (dayType === "flexible" && seen.has("lunch") && t >= dinnerStart - 90 &&
      gap >= profile.delayed_meal_gap_minutes && substantial && !namedSnack) {
    if (nextNearby && nextTime >= dinnerStart) return snack("Between lunch and a later possible dinner.", "low");
    return finish("dinner", "A possible early dinner on a flexible day, after a long gap from lunch.", "low");
  }

  if (seen.has("lunch") || seen.has("breakfast")) {
    return snack("Between identified main meals and outside the next usual meal window.");
  }
  return finish("unclassified", "Meal sequence and timing are ambiguous.", "low");
}

/**
 * Input arrays contain raw API points; preserve each original timestamp/category and
 * report partial totals rather than turning missing nutritional values into zero.
 */
export function analyzeMeals({ nutrition, sleep, workouts, start, end, profile, dayType = "auto", unavailable = {}, truncated = [], settingsByDate, correctionsByDate }) {
  const p = mealProfile(profile);
  const entries = nutrition.map(entry);
  const invalidEntries = entries.filter(e => !e || !Number.isFinite(e.ms));
  const byDay = new Map();
  for (const e of entries.filter(e => e && Number.isFinite(e.ms)).sort((a, b) => a.ms - b.ms)) {
    const d = e.time_local.slice(0, 10);
    if (d < start || d > end) continue;
    const day = byDay.get(d) || [];
    day.push(e);
    byDay.set(d, day);
  }
  const intervals = exerciseIntervals(workouts, p);
  const days = [];
  const cutoff = stamp(p.reliable_from);
  const partial = truncated.length > 0 || Object.keys(unavailable).length > 0;
  const serialize = ({ ms, ...e }) => e;
  for (let date = start; date <= end; date = addDays(date, 1)) {
    const records = byDay.get(date) || [];
    const effective = settingsByDate?.get(date);
    const dayProfile = effective?.profile ?? p;
    const effectiveDayType = dayType === "auto" ? effective?.dayType ?? dayType : dayType;
    const wake = mainWake(sleep, date);
    const routine = effectiveDayType === "auto" ? (dayProfile.office_days.includes(new Date(date + "T00:00:00Z").getUTCDay()) ? "office" : "flexible") : effectiveDayType;
    const groups = [];
    for (const e of records) {
      const reliability = p.reliable_from === null ? "unverified" : e.ms < cutoff ? "before_reliable_from" : "after_configured_cutoff";
      const context = reliability === "before_reliable_from" ? null : workoutContext(e.ms, intervals, p);
      const last = groups[groups.length - 1];
      if (last && last.context === context && last.reliability === reliability &&
          e.ms - last.end <= p.grouping_gap_minutes * MINUTE && e.ms - last.start <= p.grouping_span_minutes * MINUTE) {
        last.entries.push(e);
        last.end = e.ms;
      } else groups.push({ start: e.ms, end: e.ms, context, reliability, entries: [e] });
    }
    const state = { categories: new Set(), lastMainEnd: null };
    const corrections = new Map((correctionsByDate?.get(date)||[]).flatMap(r=>r.entry_refs.map(ref=>[ref,r.category])));
    const meals = groups.map((g, i) => {
      const originalState = corrections.size ? {categories:new Set(state.categories),lastMainEnd:state.lastMainEnd} : null;
      const inferred = classify(g, groups[i + 1], state, dayProfile, routine, wake, partial || !Number.isFinite(wake),
        partial || !Number.isFinite(wake) || date === local(Date.now())?.slice(0, 10));
      // A fully corrected group can inform the subsequent sequence, but only
      // when all entries agree and logged timestamps are configured reliable.
      // Phase 2 may still flag the sequence if those timestamps look suspicious.
      const corrected = corrections.size && new Set(g.entries.map(e=>corrections.get(e.memory_ref)));
      if (originalState && corrected.size===1 && !corrected.has(undefined) && g.reliability==="after_configured_cutoff" && effective?.loggingMode!=="retrospective") {
        const category=[...corrected][0];
        state.categories=originalState.categories;
        state.lastMainEnd=originalState.lastMainEnd;
        if (["breakfast","lunch","dinner"].includes(category)) {
          state.categories.add(category); state.lastMainEnd=g.end;
        }
      }
      return {
        start:local(g.start),end:local(g.end),...inferred,workout_context:g.context,
        timestamp_reliability:g.reliability,...totals(g.entries),entries:g.entries.map(serialize),
      };
    });
    const byCategory = {};
    for (const meal of meals) (byCategory[meal.category] ||= []).push(...meal.entries);
    days.push({
      date, routine, wake_time: local(wake),
      recorded_workouts: intervals.filter(w => local(w.start)?.startsWith(date + " ")).map(w => ({ start: local(w.start), end: local(w.end), type: w.type })),
      meals,
      categories: Object.fromEntries(Object.entries(byCategory).map(([category, items]) => [category, totals(items)])),
      ...totals(records),
    });
  }
  return {
    days,
    ...(invalidEntries.length ? { unassigned_entries: invalidEntries.map(e => e ? serialize(e) : { reason: "Missing nutritionLog payload" }) } : {}),
    ...(Object.keys(unavailable).length ? { unavailable } : {}),
    ...(truncated.length ? { truncated_sources: truncated } : {}),
    note: "Categories and confidence are inferred assuming the logged timestamps are accurate. They may differ from actual consumption. Totals cover returned entries only; consult coverage and truncated_sources. Today's classifications may change as data syncs.",
  };
}
