import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

test("Scriptable sends a primitive WebView result and receives PKCE values as JSON", async () => {
  const origin = "https://widget.example.test";
  const script = await readFile(new URL("../scriptable/Google Health Vitals.js", import.meta.url), "utf8");
  const stored = new Map();
  let authorizeUrl;

  class WebView {
    async loadURL(url) {
      assert.equal(url, origin + "/");
    }

    evaluateJavaScript(source, useCallback) {
      assert.equal(useCallback, true);
      return new Promise((resolve, reject) => {
        const result = runInNewContext(source, {
          location: { origin },
          btoa,
          TextEncoder,
          crypto: webcrypto,
          completion(value) {
            if (typeof value !== "string") {
              reject(new Error("WebView completion must receive a string"));
              return;
            }
            resolve(value);
          },
        });
        assert.equal(typeof result, "boolean", "a native WKWebView rejects a Promise as the immediate result");
      });
    }
  }

  class Alert {
    addTextField() {}
    textFieldValue() { return origin; }
    addAction() {}
    addCancelAction() {}
    async presentAlert() {
      assert.equal(this.title, "Connect Google Health", this.message);
      return 0;
    }
  }

  class Request {
    constructor(url) { assert.equal(url, origin + "/register"); }
    async loadString() {
      this.response = { statusCode: 201 };
      return '{"client_id":"widget-test-client"}';
    }
  }

  await runInNewContext(`(async () => { ${script} })()`, {
    Alert,
    Request,
    WebView,
    config: { runsInWidget: false },
    args: { queryParameters: {} },
    Keychain: { contains: (key) => stored.has(key), set: (key, value) => stored.set(key, value) },
    Safari: { open: (url) => { authorizeUrl = new URL(url); } },
    Script: { name: () => "Google Health Vitals", complete() {} },
  });

  const pending = JSON.parse(stored.get("google-health-vitals.v1.pending"));
  assert.equal(authorizeUrl.pathname, "/authorize");
  assert.equal(authorizeUrl.searchParams.get("state"), pending.state);
  assert.equal(authorizeUrl.searchParams.get("code_challenge"), createHash("sha256").update(pending.verifier).digest("base64url"));
  assert.equal(authorizeUrl.searchParams.has("code_verifier"), false);
});

test("Each Small metric, Medium sleep, and Large vitals use the matching data and refresh action", async () => {
  const origin = "https://widget.example.test";
  const script = await readFile(new URL("../scriptable/Google Health Vitals.js", import.meta.url), "utf8");
  const session = { origin, clientId: "widget-client", accessToken: "test-access", expiresAt: Date.now() + 3600_000 };
  const stored = new Map([["google-health-vitals.v1.session", JSON.stringify(session)]]);
  const requests = [];
  let unavailable;
  let fetchedAt = "2026-12-29T08:15:00Z";
  let presented;
  const sleep = {
    start: "2026-12-28 23:06", end: "2026-12-29 07:12",
    asleep_min: 462, awake_min: 24, efficiency_pct: 95,
    stages_min: { deep: 91, light: 263, rem: 108 },
    timeline: [
      { stage: "LIGHT", from: "23:06", to: "00:20" },
      { stage: "DEEP", from: "00:20", to: "01:25" },
    ],
  };
  const data = {
    activity: { steps: 6240, active_calories_kcal: 340, active_zone_minutes: 26 },
    daily: { consumed_calories_kcal: 828, carbs_g: 45, fat_g: 32, protein_g: 90, water_ml: 1200, weight_kg: 72.4, weight_date: "2026-12-28" },
    sleep,
    vitals: { resting_heart_rate_bpm: 57, hrv_ms: 48, trend: [] },
  };

  class Request {
    constructor(url) { this.url = url; }
    async loadString() {
      assert.equal(this.headers.Authorization, "Bearer test-access");
      const view = new URL(this.url).searchParams.get("view");
      assert.equal(this.url, `${origin}/widget?view=${view}`);
      requests.push(view);
      this.response = { statusCode: 200 };
      return JSON.stringify({
        view, date: "2026-12-29", fetched_at: fetchedAt,
        data: data[view], unavailable,
      });
    }
  }

  const point = class { constructor(x, y) { Object.assign(this, { x, y }); } };
  class DrawContext {
    constructor() { this.paths = []; this.ellipses = []; }
    addPath(path) { this.paths.push(path); }
    setFillColor() {}
    fillRect() {}
    fillEllipse(rect) { this.ellipses.push(rect); }
    setStrokeColor() {}
    setLineWidth() {}
    strokePath() {}
    getImage() { return { paths: this.paths, size: this.size, ellipses: this.ellipses }; }
  }
  class Font {
    constructor(name, size) { Object.assign(this, { name, size }); }
    static systemFont(size) { return new Font("system", size); }
    static semiboldSystemFont(size) { return new Font("system-semibold", size); }
  }
  class Widget {
    constructor(parent) {
      this.labels = parent?.labels ?? [];
      this.images = parent?.images ?? [];
      this.buttons = parent?.buttons ?? [];
      this.actions = parent?.actions ?? [];
      this.items = [];
    }
    addText(value) {
      const label = { value, rightAlignText() {} };
      this.labels.push(label);
      this.items.push(label);
      return label;
    }
    addImage(image) { this.images.push(image); return {}; }
    set backgroundImage(image) { this.images.push(image); }
    addButton(title, { id }) { this.buttons.push({ title, id }); }
    setAction(title, { id }) { this.actions.push({ title, id }); }
    addStack() {
      const stack = new this.constructor(this);
      this.items.push(stack);
      return stack;
    }
    setPadding(...padding) { this.padding = padding; }
    addSpacer(length) { this.items.push({ spacer: length }); }
    layoutVertically() {}
    centerAlignContent() {}
    bottomAlignContent() {}
    presentMedium() { presented = this; }
  }
  class LinkWidget extends Widget { setAction = undefined; }

  async function render(widgetFamily, refresh = false, widgetParameter, systemDark = true, { linkFallback = false, queryParameters } = {}) {
    let widget;
    presented = undefined;
    await runInNewContext(`(async () => { ${script} })()`, {
      Request, Font, DrawContext, Point: point, Size: point, Color: class { constructor(hex) { this.hex = hex; } }, LinearGradient: class {},
      Rect: class { constructor(x, y, width, height) { Object.assign(this, { x, y, width, height }); } },
      Path: class {
        move(start) { this.start = start; }
        addLine(end) { this.end = end; }
        addEllipse(rect) { this.ellipse = rect; }
      },
      config: { runsInWidget: !queryParameters, widgetFamily },
      args: { widgetParameter, queryParameters, widgetAction: refresh ? { id: "refresh" } : undefined },
      Keychain: {
        contains: (key) => stored.has(key),
        get: (key) => stored.get(key),
        set: (key, value) => stored.set(key, value),
      },
      Script: { setWidget: (rendered) => { widget = rendered; }, complete() {} },
      SFSymbol: { named: (name) => ({ image: name }) },
      Device: { isUsingDarkAppearance: () => systemDark },
      URLScheme: { forRunningScript: () => "scriptable:///run" },
      ListWidget: linkFallback ? LinkWidget : Widget,
    });
    return widget ?? presented;
  }

  const medium = await render("medium");
  assert.equal(medium.labels.find(({ value }) => value === "7h42m").font.name, "Doto-Bold");
  assert.ok(medium.labels.some(({ value }) => value === "11:06 PM"));
  assert.ok(medium.labels.some(({ value }) => value === "7:12 AM"));
  assert.ok(medium.labels.some(({ value }) => value === "24m"));
  assert.deepEqual(medium.actions, [{ title: "Refresh", id: "refresh" }]);
  assert.deepEqual(medium.buttons, []);
  assert.equal(medium.images[0], "arrow.clockwise");
  assert.equal(medium.images[1].paths.length, 7, "draws four guides, two stage segments and a midnight transition");
  assert.deepEqual(medium.images[1].size, new point(208, 42));
  assert.deepEqual(medium.items.at(-2), { spacer: undefined }, "the flexible space sits above the fetched timestamp");

  const large = await render("large");
  assert.ok(large.labels.some(({ value }) => value === "Overnight vitals"));
  assert.deepEqual(large.actions, [{ title: "Refresh", id: "refresh" }]);
  assert.deepEqual(large.buttons, []);
  assert.equal(large.images[0], "arrow.clockwise");
  assert.deepEqual(large.items.at(-2), { spacer: undefined });
  assert.deepEqual(requests, ["sleep", "vitals"]);

  sleep.asleep_min = 725;
  fetchedAt = "2026-12-29T08:15:14Z";
  const refreshed = await render("medium", true);
  assert.equal(refreshed.labels.find(({ value }) => value === "12h05m").font.size, 25);
  assert.match(refreshed.labels.at(-1).value, /^Fetched .*:14/);
  const cached = await render("medium");
  assert.equal(cached.labels.at(-1).value, refreshed.labels.at(-1).value);
  assert.deepEqual(requests, ["sleep", "vitals", "sleep"], "the refreshed sleep snapshot survives the next render");

  const smallMetrics = [
    ["steps", "Steps", "6,240", "figure.walk"],
    ["active-zone-minutes", "Active Zone Minutes", "26", "bolt.heart.fill"],
    ["active-calories", "Active Calories", "340", "flame.fill", "kcal burned"],
    ["total-calories", "Total Calories", "828", "fork.knife", "kcal consumed", "C - 45g   F - 32g   P - 90g"],
    ["water", null, "1200", "drop.fill", "mL", "Goal 2,000 mL"],
    ["weight", "Weight", "72.4", "dumbbell.fill", "kg · Dec 28"],
  ];
  const palettes = new Set();
  for (const [metric, title, reading, symbol, unit, detail] of smallMetrics) {
    const widget = await render("small", false, `metric=${metric}`);
    assert.deepEqual(widget.labels.slice(0, -1).map(({ value }) => value), [title, reading, unit, detail].filter(Boolean));
    assert.equal(widget.labels[title ? 1 : 0].font.name, "Doto-Bold");
    assert.deepEqual(widget.images.slice(0, 2), [symbol, "arrow.clockwise"]);
    assert.deepEqual(widget.buttons, []);
    assert.deepEqual(widget.actions, [{ title: "Refresh", id: "refresh" }]);
    const refresh = widget.items[0].items.at(-1);
    assert.deepEqual(refresh.size, new point(36, 26));
    assert.deepEqual(refresh.items[1].size, new point(22, 22));
    assert.equal(widget.padding[2], 14);
    assert.equal(widget.items.at(-3).spacer, metric === "water" ? 4 : 6);
    if (metric === "water") {
      assert.deepEqual(widget.images.at(-1).size, new point(98, 98));
    } else {
      assert.equal(widget.images.length, 2);
    }
    if (metric === "weight") assert.match(widget.labels.at(-1).value, /^Fetched /);
    palettes.add(widget.backgroundGradient.colors[0].hex);
  }
  assert.equal(palettes.size, smallMetrics.length, "every small metric has a distinct palette");
  const standardWater = await render("small", false, "metric=water");
  const customWater = await render("small", false, "metric=water&goal=2400");
  assert.ok(customWater.labels.some(({ value }) => value === "Goal 2,400 mL"));
  const track = standardWater.images.at(-1).paths[0].ellipse;
  assert.equal(track.width, track.height, "track is a full circle");
  assert.ok(customWater.images.at(-1).ellipses.at(-1).x > standardWater.images.at(-1).ellipses.at(-1).x);
  const legacyWater = await render("small", false, "metric=water", true, { linkFallback: true });
  assert.deepEqual(legacyWater.buttons, [{ title: "↻", id: "refresh" }]);
  assert.deepEqual(legacyWater.images.at(-1).size, new point(84, 84));
  const defaults = await render("small");
  assert.equal(defaults.labels[0].value, "Steps");
  const removedDistance = await render("small", false, "metric=distance");
  assert.equal(removedDistance.labels[0].value, "Steps", "a retired parameter follows the existing default");
  const previousDaily = await render("small", false, "view=daily");
  assert.equal(previousDaily.labels[0].value, "Total Calories");
  const light = await render("small", false, "metric=steps&theme=light");
  const system = await render("small", false, "metric=steps&theme=system", false);
  assert.notEqual(light.backgroundGradient.colors[0].hex, defaults.backgroundGradient.colors[0].hex);
  assert.equal(system.backgroundGradient.colors[0].hex, light.backgroundGradient.colors[0].hex);
  assert.deepEqual(requests, ["sleep", "vitals", "sleep", "activity", "daily"], "small metrics share snapshots within their data view");

  data.daily.water_ml = 2800;
  const overGoal = await render("small", true, "metric=water");
  assert.deepEqual(overGoal.labels.slice(0, 2).map(({ value }) => value), ["2800", "mL"]);
  const completedRing = overGoal.images.at(-1);
  assert.equal(completedRing.paths.length, 1, "a completed ring draws one unbroken circle");
  assert.deepEqual({ ...completedRing.paths[0].ellipse }, { ...track });
  assert.deepEqual(completedRing.ellipses, [], "a completed ring has no end marker");

  unavailable = { water_ml: "google_health_access_denied" };
  data.daily.water_ml = null;
  const water = await render("small", true, "metric=water");
  assert.deepEqual(water.labels.map(({ value }) => value), ["–", "mL", "Reconnect for water"]);
  assert.equal(water.images.at(-1).paths.length, 1, "only the track is drawn for an unavailable reading");
  assert.deepEqual(water.images.at(-1).size, new point(88, 88));
  const weight = await render("small", false, "metric=weight");
  assert.deepEqual(weight.labels.slice(0, -1).map(({ value }) => value), ["Weight", "72.4", "kg · Dec 28"]);
  assert.match(weight.labels.at(-1).value, /^Fetched /);
  data.daily.carbs_g = 0;
  data.daily.fat_g = null;
  const calories = await render("small", true, "metric=total-calories");
  assert.equal(calories.labels[3].value, "C - 0g   F - –   P - 90g");
  assert.equal(requests.at(-1), "daily");

  const fallback = await render("medium", false, "metric=efficiency&theme=light", true, { linkFallback: true });
  const link = new URL(fallback.items[0].items.at(-1).url);
  assert.equal(link.searchParams.get("widgetRefresh"), "sleep");
  assert.equal(link.searchParams.get("widgetParameter"), "metric=efficiency&theme=light");
  const fallbackRefresh = await render(null, false, undefined, true, { queryParameters: Object.fromEntries(link.searchParams) });
  assert.ok(fallbackRefresh.labels.some(({ value }) => value === "95%"));
  assert.equal(fallbackRefresh.backgroundGradient.colors[0].hex, fallback.backgroundGradient.colors[0].hex);
  assert.equal(requests.at(-1), "sleep");

  unavailable = undefined;
  data.vitals.hrv_ms = 50;
  const refreshedVitals = await render("large", true, "metric=hrv");
  assert.ok(refreshedVitals.labels.some(({ value }) => value === "50"));
  assert.match(refreshedVitals.labels.at(-1).value, /^Fetched .*:14/);
  assert.equal(requests.at(-1), "vitals");
});
