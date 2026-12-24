// Runs the real Worker locally and signs in the way Claude does. Google is
// replaced by the stub below, so nothing leaves this machine.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createTestHarness } from "wrangler";
import { SCOPES } from "../src/core/client.js";

const CLIENT_CALLBACK = "https://client.example.com/callback";
const STATE_COOKIE = "__Host-CONSENTED_STATE";

const realFetch = globalThis.fetch;
let google;
let server;
let origin;

const json = (body, status = 200) => Response.json(body, { status });

async function fakeGoogle(url, init) {
  const request = new Request(url, init);
  const { hostname } = new URL(request.url);
  google.calls.push(hostname);
  if (hostname === "oauth2.googleapis.com") {
    const form = new URLSearchParams(await request.text());
    google.tokenRequests.push(Object.fromEntries(form));
    return json({ access_token: "fake-access", refresh_token: "fake-refresh", expires_in: 3600, scope: SCOPES.join(" "), ...google.token });
  }
  if (hostname === "openidconnect.googleapis.com") return json({ sub: "user-1", email: google.email });
  if (hostname === "health.googleapis.com") return json({});
  return json({ error: `unexpected request to ${hostname}` }, 500);
}

before(async () => {
  server = createTestHarness({
    root: fileURLToPath(new URL("..", import.meta.url)),
    workers: [{
      configPath: "wrangler.jsonc",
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
  google = { email: "me@example.com", token: {}, calls: [], tokenRequests: [] };
});

const request = (path, init = {}) => server.fetch(path, { redirect: "manual", ...init });

const cookies = (res) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const hidden = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]*)"`))[1];

/** Registers a client and opens the consent page. */
async function openConsent() {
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
    resource: `${origin}/mcp`,
  })}`;
  const page = await request(authorizeUrl);
  assert.equal(page.status, 200);
  const html = await page.text();
  return { client_id, verifier, authorizeUrl, html, cookie: cookies(page), state: hidden(html, "state"), csrf: hidden(html, "csrf_token") };
}

const approve = ({ state, csrf, cookie }) =>
  request("/authorize", { method: "POST", headers: { Cookie: cookie }, body: new URLSearchParams({ state, csrf_token: csrf }) });

/** Goes through consent and returns the redirect to Google. */
async function consent() {
  const page = await openConsent();
  const res = await approve(page);
  assert.equal(res.status, 302);
  return { ...page, cookie: cookies(res), google: new URL(res.headers.get("location")) };
}

const callback = ({ google: url, cookie }, params = { code: "google-code" }) =>
  request(`/callback?${new URLSearchParams({ state: url.searchParams.get("state"), ...params })}`, { headers: { Cookie: cookie } });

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

  const tokenRes = await request("/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: back.searchParams.get("code"),
      client_id: signIn.client_id,
      redirect_uri: CLIENT_CALLBACK,
      code_verifier: signIn.verifier,
      resource: `${origin}/mcp`,
    }),
  });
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
