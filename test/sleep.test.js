import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { registerTools } from "../src/core/tools.js";

async function sleepAverages(summaries) {
  let sleep;
  const server = {
    registerTool(name, config, handler) {
      if (name === "health_sleep") sleep = handler;
    },
  };
  const client = {
    listPoints: async () => summaries.map((summary) => ({ sleep: { metadata: { mainSleep: true }, summary } })),
  };
  registerTools(server, { client, z });
  const result = await sleep({ start_date: "2026-12-01", end_date: "2026-12-02" });
  return JSON.parse(result.content[0].text).averages_main_sleep;
}

test("health_sleep averages each metric over nights with a measurement", async () => {
  const averages = await sleepAverages([
    { minutesAsleep: 360, minutesInSleepPeriod: 400 },
    { minutesAsleep: 420 },
  ]);
  assert.deepEqual(averages, { asleep_min: 390, efficiency_pct: 90, nights: 2 });
});

test("health_sleep omits average efficiency when no night has it", async () => {
  assert.deepEqual(await sleepAverages([{ minutesAsleep: 420 }]), { asleep_min: 420, nights: 1 });
});

test("health_sleep includes measured zero efficiency", async () => {
  const averages = await sleepAverages([
    { minutesAsleep: 360, minutesInSleepPeriod: 400 },
    { minutesAsleep: 0, minutesInSleepPeriod: 400 },
  ]);
  assert.deepEqual(averages, { asleep_min: 180, efficiency_pct: 45, nights: 2 });
});
