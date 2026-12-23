import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveRange } from "../src/core/dates.js";

test("resolveRange rejects impossible dates at either end of a range", () => {
  for (const date of ["2026-02-29", "2026-04-31", "2026-00-01", "2026-13-01", "2026-03-00"]) {
    assert.throws(() => resolveRange(date, "2026-12-31"), /valid calendar date/);
    assert.throws(() => resolveRange(undefined, date), /valid calendar date/);
  }
});

test("resolveRange validates the end date before deriving the start", () => {
  assert.throws(() => resolveRange(undefined, "bad-date"), /YYYY-MM-DD/);
});

test("resolveRange treats an empty date as not provided", () => {
  assert.deepEqual(resolveRange("", "2026-03-01"), ["2026-02-23", "2026-03-01"]);
  assert.deepEqual(resolveRange("", ""), resolveRange());
});

test("resolveRange accepts leap days and keeps the inclusive default range", () => {
  assert.deepEqual(resolveRange(undefined, "2024-02-29"), ["2024-02-23", "2024-02-29"]);
  assert.deepEqual(resolveRange("2024-02-29", "2024-03-01"), ["2024-02-29", "2024-03-01"]);
});
