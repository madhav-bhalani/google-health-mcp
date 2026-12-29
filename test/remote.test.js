// Runs the real Worker locally and signs in the way Claude does. Google is
// replaced by the stub below, so nothing leaves this machine.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createTestHarness } from "wrangler";
import { SCOPES, WIDGET_GOOGLE_SCOPES } from "../src/core/client.js";

const CLIENT_CALLBACK = "https://client.example.com/callback";
const STATE_COOKIE = "__Host-CONSENTED_STATE";
const TIME_ZONE = "Asia/Kolkata";

const realFetch = globalThis.fetch;
let google;
let server;
let origin;

const json = (body, status = 200) => Response.json(body, { status });

async function fakeGoogle(url, init) {
  const request = new Request(url, init);
  const { hostname, pathname } = new URL(request.url);
  google.calls.push(hostname);
  if (hostname === "oauth2.googleapis.com") {
    const form = new URLSearchParams(await request.text());
    google.tokenRequests.push(Object.fromEntries(form));
    return json({ access_token: "fake-access", refresh_token: "fake-refresh", expires_in: 3600, scope: SCOPES.join(" "), ...google.token });
  }
  if (hostname === "openidconnect.googleapis.com") return json({ sub: "user-1", email: google.email });
  if (hostname === "health.googleapis.com") {
    google.healthPaths.push(pathname);
    const type = pathname.split("/").at(-2);
    return google.health[type]?.clone() || json({});
  }
  return json({ error: `unexpected request to ${hostname}` }, 500);
}

before(async () => {
  server = createTestHarness({
    root: fileURLToPath(new URL("..", import.meta.url)),
    workers: [{
      configPath: "wrangler.jsonc",
      vars: { TIME_ZONE },
      secrets: {
        GOOGLE_CLIENT_ID: "fake-client-id",
        GOOGLE_CLIENT_SECRET: "fake-client-secret",
        COOKIE_ENCRYPTION_KEY: "fake-cookie-key",
        ALLOWED_EMAILS: "Me@example.com, partner@example.com",
        BAYMAX_MEMORY_MODE: "manual",
        BAYMAX_MEMORY_ENCRYPTION_KEY: Buffer.alloc(32,7).toString("base64"),
      },
    }],
  });
  origin = (await server.listen()).url.origin;
  // The harness sends the Worker's outgoing requests through this global.
  globalThis.fetch = (input, init) => {
    const target = new URL(input instanceof Request ? input.url : input);
    return target.origin === origin ? realFetch(input, init) : fakeGoogle(input, init);
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  await server?.close();
});

beforeEach(() => {
  google = { email: "me@example.com", token: {}, calls: [], tokenRequests: [], health: {}, healthPaths: [] };
});

const request = (path, init = {}) => server.fetch(path, { redirect: "manual", ...init });

const cookies = (res) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const hidden = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]*)"`))[1];

/** Registers a client and opens the consent page. */
async function openConsent(resource = "/mcp") {
  const registered = await request("/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Test client", redirect_uris: [CLIENT_CALLBACK], token_endpoint_auth_method: "none" }),
  });
  assert.equal(registered.status, 201);
  const { client_id } = await registered.json();
  const verifier = randomBytes(32).toString("base64url");
  const authorizeUrl = `/authorize?${new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: CLIENT_CALLBACK,
    state: "client-state",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: `${origin}${resource}`,
  })}`;
  const page = await request(authorizeUrl);
  assert.equal(page.status, 200);
  const html = await page.text();
  return { client_id, verifier, authorizeUrl, html, cookie: cookies(page), state: hidden(html, "state"), csrf: hidden(html, "csrf_token") };
}

const approve = ({ state, csrf, cookie }) =>
  request("/authorize", { method: "POST", headers: { Cookie: cookie }, body: new URLSearchParams({ state, csrf_token: csrf }) });

/** Goes through consent and returns the redirect to Google. */
async function consent(resource) {
  const page = await openConsent(resource);
  const res = await approve(page);
  assert.equal(res.status, 302);
  return { ...page, cookie: cookies(res), google: new URL(res.headers.get("location")) };
}

const callback = ({ google: url, cookie }, params = { code: "google-code" }) =>
  request(`/callback?${new URLSearchParams({ state: url.searchParams.get("state"), ...params })}`, { headers: { Cookie: cookie } });

function exchangeToken(signIn, callbackUrl, resource) {
  return request("/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: callbackUrl.searchParams.get("code"),
      client_id: signIn.client_id,
      redirect_uri: CLIENT_CALLBACK,
      code_verifier: signIn.verifier,
      resource: `${origin}${resource}`,
    }),
  });
}

async function mcp(token, method, params) {
  const res = await request("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text();
  if (!res.ok) return { status: res.status };
  const data = res.headers.get("content-type").includes("event-stream") ? text.match(/^data: (.+)$/m)[1] : text;
  return { status: res.status, ...JSON.parse(data) };
}

test("the home page shows the connector URL", async () => {
  const res = await request("/");
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes(`${origin}/mcp`));
});

test("signing in gives the client a token that works on /mcp", async () => {
  const signIn = await consent();
  assert.equal(signIn.google.origin, "https://accounts.google.com");
  assert.equal(signIn.google.searchParams.get("redirect_uri"), `${origin}/callback`);

  const done = await callback(signIn);
  assert.equal(done.status, 302);
  const back = new URL(done.headers.get("location"));
  assert.equal(back.origin + back.pathname, CLIENT_CALLBACK);
  assert.equal(back.searchParams.get("state"), "client-state");
  assert.equal(google.tokenRequests[0].code, "google-code");

  const tokenRes = await exchangeToken(signIn, back, "/mcp");
  assert.equal(tokenRes.status, 200);
  const { access_token } = await tokenRes.json();

  const init = await mcp(access_token, "initialize", {
    protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" },
  });
  assert.equal(init.result.serverInfo.name, "google-health");
  assert.match(init.result.instructions, /Proactively offer to remember/);
  assert.match(init.result.instructions, /explicit confirmation in a new user message before calling health_memory_apply/);
  assert.match(init.result.instructions, /Distinguish Baymax's memory from the AI client's own memory/);

  const { result: { tools } } = await mcp(access_token, "tools/list", {});
  assert.ok(tools.some((t) => t.name === "health_sleep"));

  // A tool call has to refresh the Google token and reach the health API.
  const call = await mcp(access_token, "tools/call", { name: "health_sleep", arguments: {} });
  assert.ok(!call.result.isError, JSON.stringify(call.result));
  assert.equal(google.tokenRequests.at(-1).refresh_token, "fake-refresh");
  assert.ok(google.calls.some((host) => host === "health.googleapis.com"));
  // Exercise actual Worker bindings and SDK tool serialization, not just
  // mocked tool handlers. All data/keys are synthetic; Google is stubbed.
  assert.ok(tools.some(t=>t.name==="health_memory_apply"&&t.annotations.readOnlyHint===false));
  const previewTool = tools.find(t=>t.name==="health_memory_preview");
  assert.equal(previewTool.annotations.readOnlyHint,true);
  assert.match(previewTool.description,/even if the user only informs you/);
  assert.match(previewTool.description,/explicit confirmation in a new user message/);
  assert.match(previewTool.description,/Would you like Baymax to remember this/);
  const memoryCall=async(name,args)=>{
    const res=await mcp(access_token,"tools/call",{name,arguments:args});
    assert.ok(!res.result?.isError,JSON.stringify(res));
    return JSON.parse(res.result.content[0].text);
  };
  const empty=await memoryCall("health_memory_get",{});
  assert.deepEqual(empty.records,[]);
  const proposed=await memoryCall("health_memory_preview",{action:"save",proposal:{
    type:"profile",effective_from:"2026-12-01",settings:{office_days:[1,2,3,4,5]},
  }});
  assert.equal(proposed.status,"preview_only");
  assert.deepEqual((await memoryCall("health_memory_get",{})).records,[]);
  const saved=await memoryCall("health_memory_apply",{confirmation_token:proposed.confirmation_token,confirmed:true});
  assert.equal(saved.status,"saved");
  assert.equal((await memoryCall("health_memory_get",{})).records.length,1);
  assert.equal((await request("/widget?view=activity", { headers: { Authorization: `Bearer ${access_token}` } })).status, 401);
});

test("widgets use their own OAuth audience and only read the requested view", async () => {
  const unauthenticated = await request("/widget?view=activity");
  assert.equal(unauthenticated.status, 401);
  assert.match(unauthenticated.headers.get("www-authenticate"), /oauth-protected-resource\/widget/);
  const discovery = await request("/.well-known/oauth-protected-resource/widget");
  assert.equal((await discovery.json()).resource, `${origin}/widget`);

  const signIn = await consent("/widget");
  const scopes = signIn.google.searchParams.get("scope").split(" ");
  assert.deepEqual(scopes, ["openid", "email", ...WIDGET_GOOGLE_SCOPES]);
  assert.ok(scopes.includes("https://www.googleapis.com/auth/googlehealth.nutrition.readonly"));
  assert.equal(signIn.google.searchParams.get("include_granted_scopes"), "false");
  assert.match(signIn.html, /Google Health Widget/);
  const finished = await callback(signIn);
  assert.equal(finished.status, 302);
  const tokens = await exchangeToken(signIn, new URL(finished.headers.get("location")), "/widget");
  assert.equal(tokens.status, 200);
  const { refresh_token } = await tokens.json();
  const refreshed = await request("/token", {
    method: "POST",
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token, client_id: signIn.client_id, resource: `${origin}/widget` }),
  });
  assert.equal(refreshed.status, 200);
  const { access_token } = await refreshed.json();
  const headers = { Authorization: `Bearer ${access_token}` };
  assert.equal((await mcp(access_token, "tools/list", {})).status, 401);
  assert.equal((await request("/widget?view=unknown", { headers })).status, 400);
  assert.equal((await request("/widget?view=activity", { headers, method: "POST" })).status, 405);
  assert.deepEqual(google.healthPaths, []);

  const date = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "numeric", day: "numeric",
  }).formatToParts().filter(({ type }) => type !== "literal").map(({ type, value }) => [type, Number(value)]));
  const yesterday = new Date(Date.UTC(date.year, date.month - 1, date.day - 1));
  const previousDate = { year: yesterday.getUTCFullYear(), month: yesterday.getUTCMonth() + 1, day: yesterday.getUTCDate() };
  const rollup = (key, value) => json({ rollupDataPoints: [{ civilStartTime: { date }, [key]: value }] });
  google.health = {
    steps: rollup("steps", { countSum: "0" }),
    distance: json({ rollupDataPoints: [
      { civilStartTime: { date }, distance: { millimetersSum: "4600000" } },
      { civilStartTime: { date: previousDate }, distance: { millimetersSum: "3200000" } },
    ] }),
    "active-energy-burned": rollup("activeEnergyBurned", { kcalSum: 340 }),
    "active-zone-minutes": rollup("activeZoneMinutes", { sumInFatBurnHeartZone: "12", sumInCardioHeartZone: "14" }),
    "daily-resting-heart-rate": json({ dataPoints: [{ dailyRestingHeartRate: { date, beatsPerMinute: "57" } }] }),
    "daily-respiratory-rate": json({ dataPoints: [{ dailyRespiratoryRate: { date, breathsPerMinute: 14.2 } }] }),
    "daily-oxygen-saturation": json({ error: { message: "fixture upstream detail" } }, 403),
    "daily-sleep-temperature-derivations": json({ dataPoints: [{ dailySleepTemperatureDerivations: {
      date, nightlyTemperatureCelsius: 34.12, baselineTemperatureCelsius: 33.95,
    } }] }),
  };

  const getWidget = (view) => request(`/widget?view=${view}`, { headers });
  const activity = await getWidget("activity");
  assert.equal(activity.status, 200);
  assert.match(activity.headers.get("cache-control"), /no-store/);
  const activityData = await activity.json();
  assert.equal(activityData.time_zone, TIME_ZONE);
  assert.deepEqual(activityData.data, {
    steps: 0, distance_km: 4.6, active_calories_kcal: 340, active_zone_minutes: 26,
    distance_trend_km: [null, null, null, null, null, 3.2, 4.6],
  });
  assert.equal(google.healthPaths.length, 4);
  assert.ok(google.healthPaths.every((path) => path.endsWith(":dailyRollUp")));
  assert.equal(google.tokenRequests.filter((token) => token.grant_type === "refresh_token").length, 1);

  const sleep = await getWidget("sleep");
  assert.equal(sleep.status, 200);
  assert.equal((await sleep.json()).data, null);
  assert.match(google.healthPaths.at(-1), /\/sleep\/dataPoints:reconcile$/);

  const { year, month, day } = date;
  const wake = Date.UTC(year, month - 1, day, 6);
  const start = new Date(wake - 8 * 3600_000).toISOString();
  const end = new Date(wake).toISOString();
  google.health.sleep = json({ dataPoints: [
    { sleep: { interval: { startTime: end, endTime: new Date(wake + 20 * 60_000).toISOString() }, summary: { minutesAsleep: "20" } } },
    { sleep: {
      interval: { startTime: start, endTime: end },
      metadata: { mainSleep: true },
      summary: { minutesAsleep: "462", minutesInSleepPeriod: "480", minutesAwake: "18", stagesSummary: [{ type: "REM", minutes: "108" }] },
      stages: [{ type: "REM", startTime: new Date(wake - 108 * 60_000).toISOString(), endTime: end }],
    } },
  ] });
  const mainSleep = (await (await getWidget("sleep")).json()).data;
  assert.equal(mainSleep.asleep_min, 462);
  assert.equal(mainSleep.efficiency_pct, 96);
  assert.equal(mainSleep.stages_min.rem, 108);
  assert.equal(mainSleep.timeline[0].stage, "REM");

  const vitals = await getWidget("vitals");
  assert.equal(vitals.status, 200);
  const { data, unavailable } = await vitals.json();
  assert.equal(data.resting_heart_rate_bpm, 57);
  assert.equal(data.breaths_per_minute, 14.2);
  assert.equal(data.skin_temperature_delta_c, 0.17);
  assert.equal(data.hrv_ms, null);
  assert.equal(data.trend.length, 7);
  assert.equal(data.trend[0].resting_heart_rate_bpm, null);
  assert.equal(data.trend.at(-1).resting_heart_rate_bpm, 57);
  assert.deepEqual(unavailable, { spo2_pct: "google_health_access_denied" });

  const measuredAt = new Date(Date.UTC(year, month - 1, day - 1, 6)).toISOString();
  google.health["nutrition-log"] = rollup("nutritionLog", {
    energy: { kcalSum: 828 },
    totalCarbohydrate: { gramsSum: "45" },
    totalFat: { gramsSum: 32 },
    nutrients: [
      { nutrient: "SODIUM", quantity: { gramsSum: 2 } },
      { nutrient: "PROTEIN", quantity: { gramsSum: 90 } },
    ],
  });
  google.health["hydration-log"] = rollup("hydrationLog", { amountConsumed: { millilitersSum: 1200 } });
  google.health.weight = json({ dataPoints: [{ weight: {
    weightGrams: "72400", sampleTime: { physicalTime: measuredAt },
  } }] });
  const daily = await getWidget("daily");
  assert.equal(daily.status, 200);
  assert.deepEqual((await daily.json()).data, {
    consumed_calories_kcal: 828, carbs_g: 45, fat_g: 32, protein_g: 90,
    water_ml: 1200, weight_kg: 72.4, weight_date: measuredAt.slice(0, 10),
  });
  assert.deepEqual(google.healthPaths.slice(-3).map((path) => path.split("/").at(-2)).sort(), ["hydration-log", "nutrition-log", "weight"]);

  google.health["hydration-log"] = json({ error: { message: "fixture missing water scope" } }, 403);
  google.health["nutrition-log"] = rollup("nutritionLog", { energy: { kcalSum: 0 } });
  const partialDaily = await getWidget("daily");
  assert.equal(partialDaily.status, 200);
  const partial = await partialDaily.json();
  assert.equal(partial.data.consumed_calories_kcal, 0);
  assert.equal(partial.data.protein_g, null);
  assert.equal(partial.data.water_ml, null);
  assert.equal(partial.data.weight_kg, 72.4);
  assert.deepEqual(partial.unavailable, { water_ml: "google_health_access_denied" });
});

test("an approved client skips the consent page next time", async () => {
  const signIn = await consent();
  const again = await request(signIn.authorizeUrl, { headers: { Cookie: signIn.cookie } });
  assert.equal(again.status, 302);
  assert.equal(new URL(again.headers.get("location")).origin, "https://accounts.google.com");
});

test("/mcp rejects requests without a valid token", async () => {
  assert.equal((await mcp(undefined, "tools/list", {})).status, 401);
  assert.equal((await mcp("made-up", "tools/list", {})).status, 401);
});

test("consent is refused without the matching CSRF token", async () => {
  const page = await openConsent();
  assert.equal((await approve({ ...page, csrf: "wrong" })).status, 400);
  assert.equal((await approve({ ...page, cookie: "" })).status, 400);
});

test("the callback is refused in a browser that did not start the sign-in", async () => {
  const signIn = await consent();
  const other = signIn.cookie.split("; ").filter((c) => !c.startsWith(STATE_COOKIE)).join("; ");
  assert.equal((await callback({ ...signIn, cookie: other })).status, 400);
  assert.equal((await callback(signIn, { state: "made-up", code: "google-code" })).status, 400);
  assert.deepEqual(google.calls, []);
});

test("Google accounts outside ALLOWED_EMAILS are refused", async () => {
  google.email = "stranger@example.com";
  const res = await callback(await consent());
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("location"), null);
});

test("sign-in stops when Google reports an error or gives no refresh token", async () => {
  const cancelled = await callback(await consent(), { error: "access_denied" });
  assert.equal(cancelled.status, 400);
  assert.match(await cancelled.text(), /access_denied/);

  google.token = { refresh_token: undefined };
  const incomplete = await callback(await consent());
  assert.equal(incomplete.status, 400);
  assert.match(await incomplete.text(), /refresh token/);
});
