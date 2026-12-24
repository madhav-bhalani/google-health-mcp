// Read-only historical evidence. No persistence, external AI, or reconstructed timestamps.
import { addDays, daysBetween, today } from "./dates.js";

const MINUTE = 60_000;
const MIN_DAYS = 5;
const MIN_SHARE = .7;
const WINDOW = 90;
const BATCH_WINDOW = 10 * MINUTE;
const clock = value => value ? Number(value.slice(11, 13)) * 60 + Number(value.slice(14, 16)) : NaN;
const hhmm = minutes => String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
const contextKey = (category, workout) => JSON.stringify([category, workout]);
const pairKey = (a, b) => JSON.stringify([a, b].sort());

// Conservative matching: punctuation, case and whitespace only. Do not merge
// different preparations, brands, portions, or unrelated foods by substring.
export function normalizeFood(value) {
  return typeof value === "string" ? value.normalize("NFKC").toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim() : "";
}

function entriesOf(day) {
  return day.meals.flatMap(meal => meal.entries.map(entry => ({ entry, meal, ms: Date.parse(entry.timestamp), name: normalizeFood(entry.food) })))
    .filter(e => Number.isFinite(e.ms)).sort((a, b) => a.ms - b.ms);
}

// Candidate runs of at least four distinct foods within ten elapsed minutes.
// Non-overlapping candidate windows keep the scan and reconstruction bounded.
function denseWindows(records) {
  const out = [];
  for (let i = 0; i < records.length;) {
    let j = i;
    while (j < records.length && records[j].ms - records[i].ms <= BATCH_WINDOW) j++;
    const run = records.slice(i, j);
    if (new Set(run.map(r => r.name).filter(Boolean)).size >= 4) {
      out.push(run);
      i = j;
    } else i++;
  }
  return out;
}

function sample(map, key, observation) {
  const items = map.get(key) || [];
  items.push(observation);
  map.set(key, items);
}

function patternCandidates(observations = [], observedDayCount) {
  const observedDays = observedDayCount ?? new Set(observations.map(o => o.date)).size;
  const byContext = new Map();
  for (const o of observations) if (o.eligible !== false) sample(byContext, contextKey(o.category, o.workout), o);
  const candidates = [];
  for (const group of byContext.values()) {
    const sorted = [...group].sort((a, b) => a.time - b.time);
    let best = [];
    for (let i = 0; i < sorted.length; i++) {
      const window = sorted.slice(i).filter(o => o.time - sorted[i].time <= WINDOW);
      if (new Set(window.map(o => o.date)).size > new Set(best.map(o => o.date)).size) best = window;
    }
    if (!best.length) continue;
    const matchingDays = new Set(best.map(o => o.date)).size;
    // Different, equally frequent windows in the same category are ambiguous too.
    const outside = new Set(group.filter(o => o.time < best[0].time || o.time > best.at(-1).time).map(o => o.date)).size;
    candidates.push({
      category: best[0].category, workout_context: best[0].workout,
      start_minute: best[0].time, end_minute: best.at(-1).time,
      matching_days: matchingDays, observed_days: observedDays,
      share: matchingDays / observedDays, competing_days: outside,
    });
  }
  return candidates.sort((a, b) => b.matching_days - a.matching_days);
}

function dominant(observations, observedDayCount) {
  const [first, ...others] = patternCandidates(observations, observedDayCount);
  if (!first || first.matching_days < MIN_DAYS || first.share < MIN_SHARE ||
      first.competing_days >= 3 || others.some(o => o.matching_days >= 3 && o.share >= .3)) return null;
  const conflicts = new Set((observations || []).filter(o =>
    o.category !== "unclassified" && (o.category !== first.category || o.workout !== first.workout_context)
  ).map(o => o.date)).size;
  if (conflicts >= 3 && conflicts / first.observed_days >= .3) return null;
  return first;
}

function publicPattern(p) {
  return { category: p.category, estimated_workout_context: p.workout_context,
    typical_time_window: [hhmm(p.start_minute), hhmm(p.end_minute)],
    matching_days: p.matching_days, observed_days: p.observed_days,
    consistency: Math.round(p.share * 100) / 100 };
}

function cohortKey(day) {
  return day.routine + ":" + (day.recorded_workouts.length ? "recorded_training" : "no_recorded_training");
}

/** Build evidence only from dispersed, non-truncated, previous-day records after the
 * configured cutoff. Never learn from this run's reconstructed classifications. */
export function buildMealHistory(analysis, { start, end }) {
  const cohorts = new Map();
  const exclusions = { empty: 0, unreliable_or_incomplete: 0, concentrated_or_sparse: 0, temporary_lifestyle_context: 0 };
  const currentDate = today();
  for (const day of analysis.days) {
    if (day.date < start || day.date > end || day.date >= currentDate) continue;
    if (day.lifestyle_context?.excluded_from_habit_learning) { exclusions.temporary_lifestyle_context++; continue; }
    const records = entriesOf(day);
    if (!records.length) { exclusions.empty++; continue; }
    if (!day.wake_time || day.meals.some(m => m.timestamp_reliability !== "after_configured_cutoff" || m.provisional)) {
      exclusions.unreliable_or_incomplete++; continue;
    }
    if (day.meals.length < 3 || records.at(-1).ms - records[0].ms < 240 * MINUTE ||
        denseWindows(records).some(run => run.length >= .8 * records.length)) {
      exclusions.concentrated_or_sparse++; continue;
    }
    const key = cohortKey(day);
    const cohort = cohorts.get(key) || { days: [], occasionCounts: [], foods: new Map(), pairs: new Map() };
    cohort.days.push(day.date);
    cohort.occasionCounts.push(day.meals.length);
    // A dense set of ingredients might be legitimate, but don't learn labels
    // from it: it could be a partial retrospective batch on a dispersed day.
    const dense = new Set(denseWindows(records).flat().map(r => r.entry));
    for (const meal of day.meals) {
      const named = meal.entries.filter(e => normalizeFood(e.food));
      if (named.some(e => dense.has(e))) continue;
      const names = [...new Set(named.map(e => normalizeFood(e.food)))].sort();
      const observation = { date: day.date, category: meal.category, workout: meal.workout_context, time: clock(meal.start),
        eligible: meal.category !== "unclassified" && meal.confidence !== "low" &&
          (meal.classification_method !== "user_confirmed" || day.memory?.recorded_timestamps_confirmed === true) &&
          meal.classification_method !== "personal_preference" };
      for (const name of names) sample(cohort.foods, name, observation);
      // Pair observations use bounded groups and one distinct-day vote per pair.
      for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
        sample(cohort.pairs, pairKey(names[i], names[j]), observation);
      }
    }
    cohorts.set(key, cohort);
  }
  return { cohorts, exclusions, range: [start, end] };
}

function foodPattern(cohort, name) {
  cohort.foodPatterns ||= new Map();
  if (!cohort.foodPatterns.has(name)) cohort.foodPatterns.set(name, dominant(cohort.foods.get(name)));
  return cohort.foodPatterns.get(name);
}
function combinationPattern(cohort, key) {
  const samples = cohort.pairs.get(key);
  if (!samples) return null;
  cohort.pairPatterns ||= new Map();
  if (!cohort.pairPatterns.has(key)) {
    const [a, b] = JSON.parse(key);
    const firstDays = new Set((cohort.foods.get(a) || []).map(o => o.date));
    const secondDays = new Set((cohort.foods.get(b) || []).map(o => o.date));
    const coObservedDays = [...firstDays].filter(d => secondDays.has(d)).length;
    cohort.pairPatterns.set(key, dominant(samples, coObservedDays));
  }
  return cohort.pairPatterns.get(key);
}

function sameContext(a, b) {
  return a.category === b.category && a.workout_context === b.workout_context &&
    a.start_minute <= b.end_minute + WINDOW && b.start_minute <= a.end_minute + WINDOW;
}
function fitsDay(pattern, day, profile, loggedAt) {
  const wake = clock(day.wake_time);
  if (Number.isFinite(wake) && pattern.start_minute < wake) return false;
  if (pattern.end_minute > loggedAt) return false; // never suggest future consumption
  if (!pattern.workout_context) return true;
  return day.recorded_workouts.some(w => {
    const start = clock(w.start), end = clock(w.end);
    const lower = pattern.start_minute, upper = pattern.end_minute;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return false;
    if (pattern.workout_context === "pre_workout") return lower >= start - profile.pre_workout_minutes && upper < start;
    if (pattern.workout_context === "post_workout") return lower >= end && upper <= end + profile.post_workout_minutes;
    return lower >= start && upper < end;
  });
}
function evidenceFor(record, run, cohort, day, profile, retrospective = true) {
  if (!record.name || !cohort) return null;
  const solo = foodPattern(cohort, record.name);
  const pairMatches = [];
  for (const other of new Set(run.map(r => r.name))) {
    if (!other || other === record.name) continue;
    const p = combinationPattern(cohort, pairKey(record.name, other));
    if (p) pairMatches.push({ ...p, partner: other });
  }
  // A batch may contain partners from several actual meals. Do not choose one
  // arbitrarily; only use pair evidence when the candidates agree.
  if (pairMatches.some(p => pairMatches.some(q => !sameContext(p, q)))) return null;
  // Repeated copies of a food in a retrospective batch cannot be matched
  // one-to-one with its partners. Do not disambiguate them using a pair.
  const pair = run.filter(r => r.name === record.name).length > 1 ? null : pairMatches.sort((a, b) => b.matching_days - a.matching_days)[0];
  if (solo && pair && !sameContext(solo, pair)) return null;
  const chosen = pair || solo;
  if (!chosen || !fitsDay(chosen, day, profile, retrospective ? clock(record.entry.time_local) : 1439)) return null;
  return { ...chosen, evidence_type: pair ? "recurring_food_combination" : "recurring_food", ...(pair ? { partner: pair.partner } : {}) };
}

function summary(history, includeHabits) {
  const cohorts = [...history.cohorts.entries()].map(([context, c]) => {
    const result = { context, eligible_days: c.days.length };
    if (includeHabits) {
      const habits = [...c.foods.keys()].map(food => ({ food, p: foodPattern(c, food) }))
        .filter(x => x.p).sort((a, b) => b.p.matching_days - a.p.matching_days);
      result.food_habits = habits.slice(0, 50).map(({ food, p }) => ({ food, ...publicPattern(p),
        fraction_of_eligible_logged_days: Math.round(p.matching_days / c.days.length * 100) / 100 }));
      result.food_habits_omitted = Math.max(0, habits.length - 50);
      const pairs = [...c.pairs.keys()].map(pair => ({ foods: JSON.parse(pair), p: combinationPattern(c, pair) }))
        .filter(x => x.p).sort((a, b) => b.p.matching_days - a.p.matching_days);
      result.food_combinations = pairs.slice(0, 25).map(({ foods, p }) => ({ foods, ...publicPattern(p) }));
      result.food_combinations_omitted = Math.max(0, pairs.length - 25);
    }
    return result;
  });
  return { range: history.range, status: cohorts.some(c => c.eligible_days >= MIN_DAYS) ? "available" : "insufficient_history",
    eligible_days: cohorts.reduce((sum, c) => sum + c.eligible_days, 0), exclusions: history.exclusions,
    requested_days: daysBetween(...history.range) + 1, cohorts,
    note: "Based on dispersed logged days, not proof of complete intake or actual office attendance. Consistency is among days a food was observed or both pair members were observed; no recorded workout does not prove rest." };
}

/** Flag anomalies before presenting baseline categories as final. Suggestions are
 * separate from recorded category totals, and never treated as confirmed meals. */
export function applyMealHistory(analysis, { history, historyStatus, profile, includeHabits = false, loggingMode = "auto", settingsByDate, totals }) {
  const historical = history ? summary(history, includeHabits) : historyStatus;
  const currentDate = today();
  const partialNutrition = !!analysis.unavailable?.nutrition || analysis.truncated_sources?.includes("nutrition");
  const partialWorkouts = !!analysis.unavailable?.workouts || analysis.truncated_sources?.includes("workouts");
  const partialContext = !!analysis.unavailable?.sleep || partialWorkouts || analysis.truncated_sources?.includes("sleep");
  for (const day of analysis.days) {
    const effective = settingsByDate?.get(day.date);
    const dayProfile = effective?.profile ?? profile;
    const lifestyle = effective?.lifestyleContext;
    const policy = effective?.lifestylePolicy;
    if (lifestyle) {
      day.lifestyle_context = {
        user_confirmed_plan:lifestyle,
        historical_comparison:policy?.atypical_routine?"limited_atypical_routine":"normal",
        excluded_from_habit_learning:!!policy?.exclude_from_habit_learning,
        ...(lifestyle.workout_plan==="break"?{workout_evidence:day.recorded_workouts.length?"recorded_workout_despite_planned_break":partialWorkouts?
          "workout_source_incomplete":"no_qualifying_workout_recorded"}:{}),
        note:"Temporary plans are context, not observed behavior. Recorded sleep, workouts and food timestamps remain authoritative.",
      };
    }
    const mode = loggingMode === "auto" ? effective?.loggingMode ?? loggingMode : loggingMode;
    for (const meal of day.meals) meal.classification_method = meal.category === "unclassified" ? "unresolved" : "timestamp_based";
    const records = entriesOf(day);
    const cohort = !policy?.atypical_routine && !partialContext && !partialNutrition && day.wake_time ? history?.cohorts.get(cohortKey(day)) : undefined;
    day.historical_inference_status = partialNutrition || partialContext ? "partial_current_sources" : policy?.atypical_routine ? "temporary_atypical_routine" : !day.wake_time ? "missing_main_wake" : !cohort || cohort.days.length < MIN_DAYS ? "insufficient_comparable_history" : "available";
    const flags = [];
    const affected = new Set();
    const suggestions = [];
    if ((!partialNutrition || mode === "retrospective") && mode !== "recorded") for (const run of mode === "retrospective" ? [records] : denseWindows(records)) {
      if (!run.length || (mode !== "retrospective" && run.some(r => r.meal.timestamp_reliability === "before_reliable_from"))) continue;
      const names = new Set(run.map(r => r.name).filter(Boolean));
      const evidence = run.map(r => r.meal.timestamp_reliability === "before_reliable_from" ? null : evidenceFor(r, run, cohort, day, dayProfile));
      const distinctContexts = new Set(evidence.filter(Boolean).map(p => contextKey(p.category, p.workout_context)));
      const mismatches = new Set(run.filter((r, i) => {
        const p = evidence[i], t = clock(r.entry.time_local);
        return p && (t < p.start_minute - WINDOW || t > p.end_minute + WINDOW);
      }).map(r => r.name));
      const concentrated = run.length / records.length >= .8;
      const late = clock(run[0].entry.time_local) >= Number(dayProfile.dinner_start.slice(0, 2)) * 60 + Number(dayProfile.dinner_start.slice(3));
      // Multiple independent signals required. A big late dinner alone is not
      // proof; the structural fallback is deliberately labeled only possible.
      const historicalMismatch = distinctContexts.size >= 2 && mismatches.size >= 2;
      const structural = names.size >= 6 && run.length === records.length && run.at(-1).ms - run[0].ms <= BATCH_WINDOW && late &&
        day.wake_time && clock(run[0].entry.time_local) - clock(day.wake_time) >= 480;
      if (!historicalMismatch && !structural && mode !== "retrospective") continue;
      const status = mode === "retrospective" ? "user_reported_retrospective_logging" : historicalMismatch ? "suspected_batch_logging" : "possible_batch_logging";
      const reasons = mode === "retrospective" ? ["User reported retrospective logging for the whole day"] : ["At least four distinct food names recorded within ten minutes"];
      if (concentrated && mode !== "retrospective") reasons.push("At least 80% of returned daily entries are in this cluster");
      if (structural && mode !== "retrospective") reasons.push("Large late cluster after a long recorded waking interval");
      if (historicalMismatch) reasons.push("Multiple historical meal contexts and at least two foods far outside their usual windows");
      flags.push({ status, original_window: [run[0].entry.time_local, run.at(-1).entry.time_local],
        entry_count: run.length, distinct_foods: names.size, reasons });
      // Baseline groups touching a suspicious cluster cannot be reliably
      // partitioned from their adjacent entries; flag whole groups, but offer
      // individual estimates only for the actual detected window.
      for (const r of run) affected.add(r.meal);
      for (let i = 0; i < run.length; i++) {
        const r = run[i], p = evidence[i];
        suggestions.push({ original_entry_ref: { meal_index: day.meals.indexOf(r.meal), entry_index: r.meal.entries.indexOf(r.entry) },
          ...(r.entry.memory_ref ? { memory_ref: r.entry.memory_ref } : {}), food: r.entry.food, original_timestamp: r.entry.timestamp, classification_method: p ? "historical_inference" : "unresolved",
          suggested_category: p?.category ?? null, confidence: p ? "medium" : "low",
          ...(p ? { ...publicPattern(p), evidence_type: p.evidence_type, ...(p.partner ? { partner: p.partner } : {}) } :
            { reason: "Insufficient, conflicting, or incompatible historical evidence." }) });
      }
    }
    if (flags.length) {
      for (const meal of affected) {
        meal.baseline_category = meal.category;
        meal.category = "unclassified";
        meal.classification_method = "unresolved";
        meal.baseline_timestamp_reliability = meal.timestamp_reliability;
        meal.timestamp_reliability = mode === "retrospective" ? "user_reported_retrospective_logging" : "suspected_batch_logging";
        meal.recorded_workout_context = meal.workout_context;
        meal.workout_context = null;
        meal.confidence = "low";
        meal.provisional = true;
        meal.reason = "Original timestamps may represent retrospective logging. Review historical suggestions; do not treat them as confirmed.";
      }
      // A suspect main meal may have influenced subsequent baseline state.
      // Keep those categories as provisional rather than claiming a precise sequence.
      for (const meal of day.meals) if (!affected.has(meal)) {
        meal.provisional = true;
        meal.confidence = "low";
      }
      const byCategory = new Map();
      for (const meal of day.meals) for (const entry of meal.entries) sample(byCategory, meal.category, entry);
      day.categories = Object.fromEntries([...byCategory].map(([category, entries]) => [category, totals(entries)]));
      day.classification_status = mode === "retrospective" ? "user_reported_retrospective_logging" : flags.some(f => f.status === "suspected_batch_logging") ? "suspected_batch_logging" : "possible_batch_logging";
      day.requires_confirmation = true;
      day.anomalies = flags;
      // Group estimates only when category, workout context and historical
      // windows agree; these are proposed occasions, not additional food logs.
      const occasions = [];
      suggestions.forEach((suggestion, index) => {
        if (!suggestion.suggested_category) return;
        const [start, end] = suggestion.typical_time_window;
        const match = occasions.find(o => o.category === suggestion.suggested_category &&
          o.estimated_workout_context === suggestion.estimated_workout_context &&
          start <= o.typical_time_window[1] && o.typical_time_window[0] <= end);
        if (match) {
          match.suggestion_indices.push(index);
          match.typical_time_window = [start > match.typical_time_window[0] ? start : match.typical_time_window[0],
            end < match.typical_time_window[1] ? end : match.typical_time_window[1]];
        } else occasions.push({ category: suggestion.suggested_category,
          estimated_workout_context: suggestion.estimated_workout_context,
          typical_time_window: [start, end], suggestion_indices: [index], provisional: true });
      });
      day.reconstruction = { suggestions, suggested_occasions: occasions, note: "Suggestions reference original entries by zero-based indices; never add these to totals. Time windows are historical estimates, not recovered consumption timestamps. Confirm or correct with the user." };
    } else {
      day.classification_status = partialNutrition ? "not_assessed_partial_nutrition" : mode === "recorded" ? "recorded_timestamps_requested" : "no_batch_anomaly_detected";
      // Support ordinary low-confidence groups only if the historical category
      // and time are compatible with the actual timestamp; never overwrite them.
      for (const meal of day.meals) {
        if (!cohort || meal.confidence !== "low" || meal.timestamp_reliability !== "after_configured_cutoff") continue;
        const run = records.filter(r => r.meal === meal);
        const hints = run.map(r => evidenceFor(r, run, cohort, day, dayProfile, false)).filter(Boolean);
        if (hints.length && hints.every(p => sameContext(p, hints[0])) &&
            hints.every(p => clock(meal.start) >= p.start_minute - WINDOW && clock(meal.start) <= p.end_minute + WINDOW)) {
          meal.historical_hint = { ...publicPattern(hints[0]), note: "Supporting historical association only; source classification unchanged." };
        }
      }
    }
    const typicalCounts = cohort?.occasionCounts ?? [];
    const compareCounts = !policy?.possible_incomplete_logging && day.date < currentDate && typicalCounts.length >= MIN_DAYS && !partialNutrition && !flags.length;
    const sparse = compareCounts && day.meals.length < Math.min(...typicalCounts);
    day.logging_coverage = { recorded_entries: records.length, recorded_occasions: day.meals.length,
      similar_eligible_history_days: cohort?.days.length ?? 0,
      ...(policy?.possible_incomplete_logging?{user_anticipated_possible_incomplete_logging:true}:{}),
      status: partialNutrition ? "partial_source" : !records.length ? "no_records_returned" : sparse ?
        "fewer_recorded_occasions_than_history" : "completeness_unknown",
      ...(compareCounts ? { comparable_historical_occasion_range: [Math.min(...typicalCounts), Math.max(...typicalCounts)] } : {}),
      note: policy?.possible_incomplete_logging ? "User anticipated possible incomplete logging; completeness remains unknown. Missing logs do not establish skipped meals." : "Missing logs do not establish skipped meals." };
  }
  return { ...analysis, history: historical, note: analysis.note + " Batch-log warnings and historical suggestions are provisional; original timestamps and daily totals are unchanged." };
}
