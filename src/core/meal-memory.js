// Optional personalization layer. Only typed, explicitly approved data is stored.
import { addDays, daysBetween, today } from "./dates.js";
import { mealProfile, totals } from "./meals.js";
import { normalizeFood } from "./meal-history.js";

export const CATEGORIES = ["breakfast", "lunch", "dinner", "morning_snack", "afternoon_snack", "evening_snack", "unclassified"];
export const LIFESTYLE_ACTIVITIES = ["travel", "vacation", "social_outings", "work_from_home"];
export const LIFESTYLE_WORKOUT_PLANS = ["break", "usual"];
export const LIFESTYLE_MEAL_SCHEDULES = ["irregular", "usual"];
export const LIFESTYLE_LOGGING_EXPECTATIONS = ["may_be_incomplete", "usual"];
export const LIFESTYLE_WAKE_SCHEDULES = ["earlier", "later", "irregular", "usual"];
const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
const date = /^\d{4}-\d{2}-\d{2}$/;
export const validDate = v => typeof v === "string" && date.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z")) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
export const validId = v => typeof v === "string" && /^[0-9a-f-]{36}$/.test(v);
export const validRef = v => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const habitKey = r => JSON.stringify([r.food,r.day_type??null,r.training??null,r.start_time,r.end_time]);
const settingKeys = ["office_days", "lunch_start", "lunch_end", "dinner_start", "snack_food_patterns"];
const category = v => CATEGORIES.includes(v);
const dateRange = (a, b) => validDate(a) && validDate(b) && a <= b && daysBetween(a, b) <= 365;
const exact = (obj, required, optional = []) => {
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || required.some(k => !Object.hasOwn(obj, k)) ||
      Object.keys(obj).some(k => !required.includes(k) && !optional.includes(k))) throw Error("Unsupported or missing memory field.");
};
const expiration = (v, from) => v === undefined || v === null || (validDate(v) && v >= from && v >= today());

/** Planned lifestyle context is deliberately structured, never medical facts,
 * a transcript, or a replacement for source records. */
function validateLifestyleContext(value) {
  exact(value, [], ["activities", "workout_plan", "meal_schedule", "logging_expectation", "wake_schedule", "expected_wake_window"]);
  if (!Object.keys(value).length) throw Error("Lifestyle context must contain at least one explicit field.");
  if (Object.hasOwn(value,"activities") && (!Array.isArray(value.activities) ||
    value.activities.length > LIFESTYLE_ACTIVITIES.length ||
    new Set(value.activities).size !== value.activities.length ||
    value.activities.some(a=>!LIFESTYLE_ACTIVITIES.includes(a)))) throw Error("Invalid lifestyle activities.");
  for (const [field,allowed] of [
    ["workout_plan",LIFESTYLE_WORKOUT_PLANS],["meal_schedule",LIFESTYLE_MEAL_SCHEDULES],
    ["logging_expectation",LIFESTYLE_LOGGING_EXPECTATIONS],["wake_schedule",LIFESTYLE_WAKE_SCHEDULES],
  ]) if (Object.hasOwn(value,field) && !allowed.includes(value[field])) throw Error("Invalid lifestyle context value: "+field);
  if (Object.hasOwn(value,"expected_wake_window") && value.expected_wake_window!==null) {
    const w=value.expected_wake_window;
    exact(w,["start","end"]);
    if (typeof w.start!=="string" || typeof w.end!=="string" || !clock.test(w.start) || !clock.test(w.end) || w.start>w.end) throw Error("Invalid planned wake window.");
  }
  return {...value,...(value.activities?{activities:[...value.activities].sort()}: {})};
}
function lifestylePolicy(context) {
  const activities=context.activities||[];
  const irregularMeals=context.meal_schedule==="irregular";
  const atypical=irregularMeals||activities.length>0||
    (context.wake_schedule!==undefined&&context.wake_schedule!=="usual")||!!context.expected_wake_window;
  const possibleIncomplete=context.logging_expectation==="may_be_incomplete";
  return {atypical_routine:atypical,possible_incomplete_logging:possibleIncomplete,
    flexible_default:irregularMeals||activities.some(a=>["travel","vacation","social_outings"].includes(a)),
    exclude_from_habit_learning:atypical||possibleIncomplete};
}

/** Validate at the server boundary, not just in an AI-facing tool schema. */
export function validateMemoryProposal(input) {
  if (!input || typeof input !== "object") throw Error("A memory proposal is required.");
  if (input.type === "correction") {
    exact(input, ["type", "date", "entry_refs", "category"]);
    if (!validDate(input.date) || input.date > today() || !category(input.category) ||
        !Array.isArray(input.entry_refs) || !input.entry_refs.length || input.entry_refs.length > 100 ||
        input.entry_refs.some(r => !validRef(r)) || new Set(input.entry_refs).size !== input.entry_refs.length) throw Error("Invalid meal correction.");
    return { ...input, entry_refs: [...input.entry_refs].sort() };
  }
  if (input.type === "profile") {
    exact(input, ["type", "effective_from", "settings"], ["expires_on"]);
    if (!validDate(input.effective_from) || !expiration(input.expires_on, input.effective_from)) throw Error("Invalid preference dates.");
    const p = input.settings;
    if (!p || typeof p !== "object" || Array.isArray(p) || !Object.keys(p).length || Object.keys(p).some(k => !settingKeys.includes(k))) throw Error("Only personal meal windows, office days and snack food patterns may be overridden.");
    if (Object.hasOwn(p, "office_days") && (!Array.isArray(p.office_days) || p.office_days.length > 7 || new Set(p.office_days).size !== p.office_days.length ||
      p.office_days.some(d => !Number.isInteger(d) || d < 0 || d > 6))) throw Error("Invalid office days.");
    for (const k of ["lunch_start", "lunch_end", "dinner_start"]) if (Object.hasOwn(p,k) && (typeof p[k] !== "string" || !clock.test(p[k]))) throw Error("Invalid meal window.");
    if (Object.hasOwn(p, "snack_food_patterns") && (!Array.isArray(p.snack_food_patterns) || p.snack_food_patterns.length > 50 ||
      p.snack_food_patterns.some(x => typeof x !== "string" || !x.trim() || x.length > 80))) throw Error("Invalid snack food patterns.");
    return { ...input, expires_on: input.expires_on ?? null };
  }
  if (input.type === "day_override") {
    exact(input, ["type", "start_date", "end_date"], ["day_type", "logging_mode", "lifestyle_context"]);
    if (!dateRange(input.start_date, input.end_date) ||
        (!input.day_type && !input.logging_mode && !Object.hasOwn(input,"lifestyle_context")) || (input.day_type !== undefined && !["office", "flexible"].includes(input.day_type)) ||
        (input.logging_mode !== undefined && (!["recorded", "retrospective"].includes(input.logging_mode) || input.start_date !== input.end_date || input.start_date > today()))) throw Error("Invalid date-specific override; logging mode is limited to a single non-future date.");
    return { ...input, ...(Object.hasOwn(input,"lifestyle_context")?{lifestyle_context:validateLifestyleContext(input.lifestyle_context)}:{}) };
  }
  if (input.type === "food_habit") {
    exact(input, ["type", "food", "category", "start_time", "end_time", "effective_from"], ["expires_on", "day_type", "training"]);
    const food = normalizeFood(input.food);
    if (!food || food.length > 120 || !category(input.category) || input.category === "unclassified" ||
      !clock.test(input.start_time) || !clock.test(input.end_time) || input.start_time > input.end_time ||
      !validDate(input.effective_from) || !expiration(input.expires_on, input.effective_from) ||
      (input.day_type !== undefined && !["office", "flexible"].includes(input.day_type)) ||
      (input.training !== undefined && !["recorded_training", "no_recorded_training"].includes(input.training))) throw Error("Invalid food habit.");
    return { ...input, food, expires_on: input.expires_on ?? null };
  }
  throw Error("Unsupported memory type.");
}

const order = (a,b) => (a.effective_from || a.start_date || "").localeCompare(b.effective_from || b.start_date || "") ||
  a.created_at.localeCompare(b.created_at); // stable sort preserves accepted write order on same-millisecond ties
const active = (r, d, now) => (!r.expires_on || (r.expires_on >= d && r.expires_on >= now)) &&
  (!r.effective_from || r.effective_from <= d) &&
  (!r.start_date || (r.start_date <= d && r.end_date >= d));
/** Effective dated settings; baseline technical fields are immutable. */
export function settingsForDate(records, baseline, d, now = today()) {
  let profile = mealProfile(baseline);
  let dayType, loggingMode;
  const lifestyleContext={};
  const habitMap=new Map(), applied = [], warnings = [];
  for (const r of [...records].filter(x => active(x,d,now)).sort(order)) {
    if (r.type === "profile") {
      try { profile = mealProfile({ ...profile, ...r.settings }); applied.push(r.id); }
      catch { warnings.push(r.id); }
    } else if (r.type === "day_override") {
      if (r.day_type) dayType = r.day_type;
      if (r.logging_mode) loggingMode = r.logging_mode;
      if (r.lifestyle_context) Object.assign(lifestyleContext,r.lifestyle_context);
      applied.push(r.id);
    } else if (r.type === "food_habit") habitMap.set(habitKey(r),r);
  }
  const policy=lifestylePolicy(lifestyleContext);
  if (!dayType && policy.flexible_default) dayType="flexible";
  return { profile, dayType, loggingMode, habits:[...habitMap.values()], applied, warnings,
    ...(Object.keys(lifestyleContext).length?{lifestyleContext,lifestylePolicy:policy}:{}) };
}
export function validateHabitConflict(existing, value) {
  if (value.type!=="food_habit") return;
  for (const r of existing) {
    if (r.type!=="food_habit" || r.food!==value.food || r.category===value.category || habitKey(r)===habitKey(value)) continue;
    const datesOverlap=r.effective_from<=(value.expires_on||"9999-12-31") && value.effective_from<=(r.expires_on||"9999-12-31");
    const contextOverlap=(!r.day_type||!value.day_type||r.day_type===value.day_type)&&(!r.training||!value.training||r.training===value.training);
    const timesOverlap=r.start_time<=value.end_time&&value.start_time<=r.end_time;
    if(datesOverlap&&contextOverlap&&timesOverlap) throw Error("This habit conflicts with an existing overlapping food preference. Inspect or delete the conflicting memory first.");
  }
}
export function validateSettingsTimeline(records, baseline) {
  const boundaries = new Set([today()]);
  for (const r of records) if (r.type === "profile") {
    boundaries.add(r.effective_from);
    if (r.expires_on && r.expires_on < "9999-12-31") boundaries.add(addDays(r.expires_on, 1));
  }
  for (const d of boundaries) if (settingsForDate(records, baseline, d).warnings.length) throw Error("This preference conflicts with the effective meal windows. Review the proposed dates and settings.");
}

export function correctionMap(records) {
  const map = new Map();
  for (const r of records) if (r.type === "correction") for (const ref of r.entry_refs) map.set(ref, r);
  return map;
}

function habitFor(entry, day, habits) {
  const name = normalizeFood(entry.food), at = entry.time_local?.slice(11,16);
  const training = day.recorded_workouts.length ? "recorded_training" : "no_recorded_training";
  const candidates = habits.filter(h => h.food === name && (!h.day_type || h.day_type === day.routine) &&
    (!h.training || h.training === training) && at >= h.start_time && at <= h.end_time);
  if (new Set(candidates.map(h => h.category)).size !== 1) return null;
  return candidates.at(-1);
}

function reconstructHabit(entry, day, habits) {
  const name=normalizeFood(entry.food), at=entry.time_local?.slice(11,16), wake=day.wake_time?.slice(11,16);
  if (!wake || !at) return null;
  const training=day.recorded_workouts.length?"recorded_training":"no_recorded_training";
  const matches=habits.filter(h=>h.food===name&&(!h.day_type||h.day_type===day.routine)&&
    (!h.training||h.training===training)&&h.start_time>=wake&&h.end_time<=at);
  if (!matches.length || new Set(matches.map(h=>h.category)).size!==1) return null;
  const start=matches.map(h=>h.start_time).sort().at(-1), end=matches.map(h=>h.end_time).sort()[0];
  return start<=end?{...matches.at(-1),start_time:start,end_time:end}:null;
}
/** Apply explicit corrections to exactly matching entries. Never change original
 * timestamps, nutrients or workout evidence; split categories without duplication. */
export function applyConfirmedMemory(analysis, { settingsByDate, correctionsByDate, partialContext = false }) {
  for (const day of analysis.days) {
    const settings = settingsByDate.get(day.date);
    const correctionRecords = correctionsByDate.get(day.date) || [];
    const map = correctionMap(correctionRecords);
    const applied = new Set(settings?.applied || []);
    const seen = new Set();
    const originalMeals = day.meals;
    const fresh = [];
    let sequenceUncertain = false;
    for (const meal of originalMeals) {
      const parts = new Map();
      for (const entry of meal.entries) {
        const correction = entry.memory_ref && map.get(entry.memory_ref);
        // Habits are explicit preferences, not confirmed consumption. Do not use
        // them on suspicious, pre-cutoff or unverified timestamps.
        const habit = !partialContext && meal.timestamp_reliability === "after_configured_cutoff" ?
          habitFor(entry, day, settings?.habits || []) : null;
        const chosen = correction || habit;
        if (correction) seen.add(entry.memory_ref);
        if (chosen) applied.add(chosen.id);
        const kind = correction ? "user_confirmed" : habit ? "personal_preference" : meal.classification_method;
        const key = JSON.stringify([chosen?.category ?? meal.category, kind, chosen?.id ?? null]);
        const part = parts.get(key) || { entries: [], chosen, kind, category: chosen?.category ?? meal.category };
        part.entries.push(entry);
        parts.set(key, part);
      }
      for (const part of parts.values()) {
        const { entries, chosen, kind, category } = part;
        const m = { ...meal, start: entries[0].time_local, end: entries.at(-1).time_local, entries, ...totals(entries) };
        if (chosen) {
          m.baseline_category = meal.baseline_category ?? meal.category;
          m.category = category;
          m.classification_method = kind;
          m.memory_id = chosen.id;
          m.confidence = kind === "user_confirmed" ? "high" : "medium";
          if (kind === "personal_preference") m.provisional=true;
          m.reason = kind === "user_confirmed" ? "Category explicitly corrected by the user; consumption time is not independently confirmed." : "Matches a user-approved food preference; actual meal remains inferred.";
          delete m.historical_hint;
        }
        if (sequenceUncertain && kind !== "user_confirmed") {
          m.provisional = true; m.confidence = "low";
          m.reason += " An earlier personalized category changed the inferred meal sequence.";
        }
        fresh.push(m);
      }
      if ([...parts.values()].some(p=>p.chosen && p.category !== meal.category)) sequenceUncertain = true;
    }
    const actuallyChanged = applied.size || correctionRecords.length;
    if (actuallyChanged) {
      day.meals = fresh;
      const categories = new Map();
      for (const meal of fresh) for (const e of meal.entries) {
        const items = categories.get(meal.category) || []; items.push(e); categories.set(meal.category,items);
      }
      day.categories = Object.fromEntries([...categories].map(([cat, entries]) => [cat, totals(entries)]));
      // Historical suggestions use pre-split indices. Remap them using the
      // entry reference and discard estimates that now have a confirmed label.
      if (day.reconstruction) {
        const old = day.reconstruction.suggestions;
        const refs = new Map();
        fresh.forEach((m,mi) => m.entries.forEach((e,ei) => refs.set(e,{meal_index:mi,entry_index:ei})));
        const remapped = new Map();
        const remaining = [];
        old.forEach((suggestion,index)=>{
          const r=suggestion.original_entry_ref;
          const entry=originalMeals[r.meal_index]?.entries[r.entry_index];
          if (!entry || !refs.has(entry) || seen.has(entry.memory_ref)) return;
          remapped.set(index,remaining.length);
          remaining.push({...suggestion,original_entry_ref:refs.get(entry)});
        });
        day.reconstruction.suggestions=remaining;
        day.reconstruction.suggested_occasions=day.reconstruction.suggested_occasions.flatMap(o=>{
          const ids=o.suggestion_indices.map(i=>remapped.get(i)).filter(i=>i!==undefined);
          return ids.length?[{...o,suggestion_indices:ids}]:[];
        });
      }
    }
    // User-approved habits are useful for retrospective suggestions but
    // never upgrade a guessed consumption time into a confirmed meal.
    if (!partialContext && !settings?.lifestylePolicy?.atypical_routine && day.reconstruction && settings?.habits.length) {
      let edited=false;
      for (const suggestion of day.reconstruction.suggestions) {
        const r=suggestion.original_entry_ref;
        const entry=day.meals[r.meal_index]?.entries[r.entry_index];
        const habit=entry && reconstructHabit(entry,day,settings.habits);
        if (!habit) continue;
        edited=true; applied.add(habit.id);
        Object.assign(suggestion,{suggested_category:habit.category,category:habit.category,
          typical_time_window:[habit.start_time,habit.end_time],estimated_workout_context:null,
          classification_method:"personal_preference_inference",confidence:"medium",memory_id:habit.id,
          evidence_type:"user_approved_food_habit"});
        for (const key of ["matching_days","observed_days","consistency","partner","reason"]) delete suggestion[key];
      }
      if (edited) day.reconstruction.suggested_occasions=day.reconstruction.suggestions.flatMap((s,i)=>s.suggested_category?
        [{category:s.suggested_category,estimated_workout_context:s.estimated_workout_context??null,
          typical_time_window:s.typical_time_window,suggestion_indices:[i],provisional:true}]:[]);
    }
    day.memory = { applied_ids: [...applied], unmatched_correction_refs: [...map.keys()].filter(r => !seen.has(r)).length,
      invalid_profile_ids: settings?.warnings || [],
      recorded_timestamps_confirmed: settings?.loggingMode === "recorded",
      note: "Corrections identify exact source records. Edited, removed, ambiguous or unavailable records are not silently re-matched." };
  }
  return analysis;
}
