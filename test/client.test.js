import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../src/core/client.js";

/** Client whose API serves the given pages in order; page tokens are page indexes. */
function pagedClient(t, pages) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const i = Number(url.searchParams.get("pageToken") ?? 0);
    requests.push(url);
    return Response.json({ dataPoints: pages[i], nextPageToken: i + 1 < pages.length ? String(i + 1) : undefined });
  });
  const client = createClient({ getAccessToken: async () => "test-token", reauthHint: "Sign in again" });
  return { requests, list: (opts) => client.listPoints("steps", "interval", "2026-12-01", "2026-12-02", opts) };
}

test("listPoints reads every page, including empty ones in between", async (t) => {
  const { list } = pagedClient(t, [[1, 2], [], [3]]);
  const points = await list();
  assert.deepEqual([...points], [1, 2, 3]);
  assert.equal(points.truncated, false);
});

test("listPoints marks the result when the page limit cuts it short", async (t) => {
  const { list } = pagedClient(t, [[1], [2], [3]]);
  const points = await list({ maxPages: 2 });
  assert.deepEqual([...points], [1, 2]);
  assert.equal(points.truncated, true);
});

test("listPoints stops once it has enough items", async (t) => {
  const { list, requests } = pagedClient(t, [[1, 2], [3, 4], [5]]);
  const points = await list({ maxItems: 3 });
  assert.equal(requests.length, 2);
  assert.equal(points.truncated, true);
});
