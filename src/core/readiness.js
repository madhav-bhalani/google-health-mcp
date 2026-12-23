// Daily readiness: compares today's HRV, resting heart rate and last night's sleep
// with the user's own recent baseline and turns it into a simple training call.
// Pure functions only, so the rules are easy to test and explain.

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};
const r1 = (x) => Math.round(x * 10) / 10;
const hm = (min) => `${Math.floor(Math.round(min) / 60)} h ${Math.round(min) % 60} min`;

/** Minimum days of history before a baseline is trusted. */
export const MIN_BASELINE_DAYS = 7;

/**
 * @param {object} p
 * @param {number|null} p.hrv          today's HRV (RMSSD, ms)
 * @param {number[]}    p.hrvHistory   HRV for previous days (baseline window, today excluded)
 * @param {number|null} p.rhr          today's resting heart rate (bpm)
 * @param {number[]}    p.rhrHistory   resting HR for previous days
 * @param {number|null} p.sleepMin     minutes asleep last night (main sleep)
 * @param {number[]}    p.sleepHistory minutes asleep on previous nights
 */
export function assessReadiness({ hrv, hrvHistory = [], rhr, rhrHistory = [], sleepMin, sleepHistory = [] }) {
  const signals = {};
  const flags = [];
  const reasons = [];

  // HRV: below your normal range (mean minus one SD, at least 7%) means the body is under more strain.
  if (typeof hrv === "number" && hrvHistory.length >= MIN_BASELINE_DAYS) {
    const m = mean(hrvHistory);
    const band = Math.max(sd(hrvHistory), m * 0.07);
    const pct = ((hrv - m) / m) * 100;
    const status = hrv < m - band ? "low" : hrv > m + band ? "high" : "normal";
    signals.hrv = { today_ms: r1(hrv), baseline_ms: r1(m), normal_range_ms: [r1(m - band), r1(m + band)], change_pct: Math.round(pct), status };
    if (status === "low") { flags.push("hrv_low"); reasons.push(`HRV ${r1(hrv)} ms is below your normal range (${r1(m - band)}–${r1(m + band)} ms).`); }
    else reasons.push(`HRV ${r1(hrv)} ms is ${status === "high" ? "above" : "within"} your normal range (baseline ${r1(m)} ms).`);
  }

  // Resting HR: 3+ bpm above baseline is a common sign of fatigue, illness, alcohol or heat.
  if (typeof rhr === "number" && rhrHistory.length >= MIN_BASELINE_DAYS) {
    const m = mean(rhrHistory);
    const diff = rhr - m;
    const status = diff >= 3 ? "elevated" : diff <= -2 ? "low" : "normal";
    signals.resting_hr = { today_bpm: rhr, baseline_bpm: r1(m), change_bpm: r1(diff), status };
    if (status === "elevated") { flags.push("rhr_elevated"); reasons.push(`Resting heart rate ${rhr} bpm is ${r1(diff)} bpm above your baseline (${r1(m)}).`); }
    else reasons.push(`Resting heart rate ${rhr} bpm is ${status === "low" ? "below" : "close to"} your baseline (${r1(m)}).`);
  }

  // Sleep: under 6 h, or an hour less than usual, is short.
  if (typeof sleepMin === "number") {
    const usual = sleepHistory.length >= 3 ? mean(sleepHistory) : null;
    const short = sleepMin < 360 || (usual !== null && sleepMin < usual - 60);
    signals.sleep = { asleep_min: sleepMin, usual_min: usual === null ? null : Math.round(usual), status: short ? "short" : "ok" };
    if (short) flags.push("sleep_short");
    const lessH = short && usual !== null ? r1((usual - sleepMin) / 60) : 0;
    reasons.push(`You slept ${hm(sleepMin)}${lessH > 0 ? `, about ${lessH} h less than usual` : usual !== null ? ` (usual ${hm(usual)})` : ""}.`);
  }

  const missing = [
    !signals.hrv && "HRV",
    !signals.resting_hr && "resting heart rate",
    !signals.sleep && "last night's sleep",
  ].filter(Boolean);
  if (missing.length) reasons.push(`Not enough data for: ${missing.join(", ")}.`);
  const known = Object.keys(signals).length;
  let verdict;
  if (!signals.hrv && !signals.resting_hr) verdict = "unknown";
  else if ((flags.includes("hrv_low") && flags.includes("rhr_elevated")) || (flags.length >= 2)) verdict = "rest";
  else if (flags.length === 1) verdict = "easy";
  else if (missing.length) verdict = "unknown"; // one good signal is not a go-ahead
  else verdict = "hard_ok";

  const advice = {
    hard_ok: "Recovered: a hard or long session is fine today.",
    easy: "Partly recovered: keep it easy or moderate today (zone 2, technique, mobility).",
    rest: "Under-recovered: rest or very light movement today, and prioritise sleep tonight.",
    unknown: "Not enough data for a call today. It needs last night's sleep, HRV and resting heart rate, plus at least a week of history.",
  }[verdict];

  return {
    verdict,
    advice,
    reasons,
    signals,
    confidence: known >= 3 ? "high" : known === 2 ? "medium" : "low",
  };
}
