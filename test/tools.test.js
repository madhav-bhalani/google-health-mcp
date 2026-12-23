// Runs the real tool handlers against a fake Google Health client.
import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { registerTools } from "../src/core/tools.js";

function loadTools(client) {
  const tools = {};
  registerTools({ registerTool: (name, _config, handler) => (tools[name] = handler) }, { client, z });
  return tools;
}

async function call(client, name, args = {}) {
  const res = await loadTools(client)[name](args);
  assert.ok(!res.isError, res.content[0].text);
  return JSON.parse(res.content[0].text);
}

const night = (start, end, asleep, metadata) => ({
  sleep: { interval: { startTime: start, endTime: end }, metadata, summary: { minutesAsleep: String(asleep), minutesInSleepPeriod: String(asleep + 20) } },
});
// Google leaves mainSleep out for naps instead of sending false.
const nightAndNap = [
  night("2026-12-10T13:00:00Z", "2026-12-10T13:40:00Z", 20, {}),
  night("2026-12-09T22:00:00Z", "2026-12-10T06:00:00Z", 460, { mainSleep: true }),
];
const day = (i) => ({ year: 2026, month: 12, day: i });
const tenDays = Array.from({ length: 10 }, (_, i) => i + 1);

test("no tool passes off a Google API failure as missing data", async () => {
  const down = async () => { throw new Error("API is down"); };
  const tools = loadTools({ listPoints: down, dailyRollUp: down, rollUp: down, exportTcx: down, getIdentity: down });
  for (const [name, handler] of Object.entries(tools)) {
    const res = await handler(name === "health_raw_data" ? { data_type: "steps" } : {});
    assert.match(res.content[0].text, /API is down/, `${name} hides the error`);
  }
});

test("health_daily_overview reports a failed activity request", async () => {
  const client = { listPoints: async () => [], dailyRollUp: async () => { throw new Error("API is down"); } };
  const r = await call(client, "health_daily_overview", { date: "2026-12-10" });
  assert.equal(r.activity_unavailable.steps, "API is down");
});

test("health_sleep lists naps but keeps them out of the averages", async () => {
  const r = await call({ listPoints: async () => nightAndNap }, "health_sleep", { start_date: "2026-12-10", end_date: "2026-12-10" });
  assert.equal(r.nights.length, 2);
  assert.deepEqual(r.averages_main_sleep, { asleep_min: 460, efficiency_pct: 96, nights: 1 });
});

test("health_readiness judges the night, not a later nap", async () => {
  const data = {
    sleep: nightAndNap,
    "daily-resting-heart-rate": tenDays.map((d) => ({ dailyRestingHeartRate: { date: day(d), beatsPerMinute: "52" } })),
    "daily-heart-rate-variability": tenDays.map((d) => ({ dailyHeartRateVariability: { date: day(d), averageHeartRateVariabilityMilliseconds: 80 } })),
  };
  const r = await call({ listPoints: async (type) => data[type] }, "health_readiness", { date: "2026-12-10" });
  assert.equal(r.signals.sleep.asleep_min, 460);
  assert.equal(r.verdict, "hard_ok");
});

test("health_raw_data keeps the latest records, newest last", async () => {
  // Google returns the newest point first.
  const points = [...tenDays].reverse().map((d) => ({ dailyRestingHeartRate: { date: day(d), beatsPerMinute: "52" } }));
  const r = await call({ listPoints: async () => points }, "health_raw_data", { data_type: "daily-resting-heart-rate", limit: 2 });
  assert.deepEqual(r.records.map((x) => x.date), ["2026-12-09", "2026-12-10"]);
  assert.equal(r.total, 10);
  assert.equal(r.note, undefined);
});

test("health_raw_data says so when it did not read everything", async () => {
  const points = Object.assign([], { truncated: true });
  const r = await call({ listPoints: async () => points }, "health_raw_data", { data_type: "heart-rate" });
  assert.equal(r.total, undefined);
  assert.match(r.note, /shorter date range/);
});
