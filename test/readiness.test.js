import { test } from "node:test";
import assert from "node:assert/strict";
import { assessReadiness } from "../src/core/readiness.js";

const hist = (v, n = 14) => Array.from({ length: n }, (_, i) => v + (i % 2 ? 1 : -1));

test("recovered when everything is in range", () => {
  const r = assessReadiness({ hrv: 60, hrvHistory: hist(58), rhr: 52, rhrHistory: hist(52), sleepMin: 470, sleepHistory: hist(460) });
  assert.equal(r.verdict, "hard_ok");
  assert.equal(r.confidence, "high");
});

test("easy when one signal is off", () => {
  const r = assessReadiness({ hrv: 60, hrvHistory: hist(58), rhr: 56, rhrHistory: hist(52), sleepMin: 470, sleepHistory: hist(460) });
  assert.equal(r.verdict, "easy");
  assert.equal(r.signals.resting_hr.status, "elevated");
});

test("rest when HRV is low and resting HR is up", () => {
  const r = assessReadiness({ hrv: 45, hrvHistory: hist(58), rhr: 57, rhrHistory: hist(52), sleepMin: 470, sleepHistory: hist(460) });
  assert.equal(r.verdict, "rest");
});

test("short sleep plus low HRV means rest", () => {
  const r = assessReadiness({ hrv: 45, hrvHistory: hist(58), rhr: 52, rhrHistory: hist(52), sleepMin: 330, sleepHistory: hist(460) });
  assert.equal(r.verdict, "rest");
  assert.equal(r.signals.sleep.status, "short");
});

test("unknown without a baseline", () => {
  const r = assessReadiness({ hrv: 60, hrvHistory: [58, 59], rhr: 52, rhrHistory: [], sleepMin: 470 });
  assert.equal(r.verdict, "unknown");
});

test("no go-ahead for hard training while a signal is missing", () => {
  const all = { hrv: 60, hrvHistory: hist(58), rhr: 52, rhrHistory: hist(52), sleepMin: 470, sleepHistory: hist(460) };
  for (const [missing, label] of [["hrv", /HRV/], ["rhr", /resting heart rate/i], ["sleepMin", /sleep/i]]) {
    const r = assessReadiness({ ...all, [missing]: null });
    assert.equal(r.verdict, "unknown", `${missing} missing`);
    assert.match(r.reasons.at(-1), label);
  }
});

test("a warning sign still counts when another signal is missing", () => {
  const r = assessReadiness({ hrv: null, rhr: 57, rhrHistory: hist(52), sleepMin: 470, sleepHistory: hist(460) });
  assert.equal(r.verdict, "easy");
});

test("sleep durations read naturally", () => {
  const sleepReason = (sleepMin, usual) =>
    assessReadiness({ hrv: 60, hrvHistory: hist(58), rhr: 52, rhrHistory: hist(52), sleepMin, sleepHistory: usual }).reasons.at(-1);
  assert.equal(sleepReason(480, [479, 480, 480]), "You slept 8 h 0 min (usual 8 h 0 min).");
  assert.equal(sleepReason(340, [330, 330, 330]), "You slept 5 h 40 min (usual 5 h 30 min).");
  assert.equal(sleepReason(330, [450, 450, 450]), "You slept 5 h 30 min, about 2 h less than usual.");
});
