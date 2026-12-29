// Browser-facing routes: consent page, Google sign-in and callback.
// Adapted from Cloudflare's remote-mcp-google-oauth demo (MIT).

import { Hono } from "hono";
import {
  addApprovedClient,
  bindStateToSession,
  createOAuthState,
  generateCSRFProtection,
  isClientApproved,
  OAuthError,
  renderApprovalDialog,
  validateCSRFToken,
  validateOAuthState,
} from "./workers-oauth-utils.ts";
import { googleAuthorizeUrl, exchangeGoogleCode, googleUserInfo } from "./google.js";
import { SCOPES, WIDGET_GOOGLE_SCOPES } from "../core/client.js";

const app = new Hono();

// Key for signing the consent cookies. COOKIE_ENCRYPTION_KEY is optional:
// without it a key is derived from the Google client secret.
async function cookieKey(env) {
  if (env.COOKIE_ENCRYPTION_KEY) return env.COOKIE_ENCRYPTION_KEY;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`google-health-mcp:cookies:${env.GOOGLE_CLIENT_SECRET}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const SERVER_INFO = {
  name: "Google Health MCP",
  description: "Read-only access to your Google Health data (Fitbit, Pixel Watch): sleep, HRV, resting heart rate, activity, heart-rate zones, SpO2, breathing rate and workouts. When you ask Claude a question, the matching data is fetched from Google and sent to Claude (Anthropic) to answer it. Nothing is stored except an encrypted sign-in token. By approving and signing in with Google you consent to this. Unofficial; not affiliated with Google. Not a medical device.",
};
const WIDGET_INFO = {
  name: "Google Health Widget",
  description: "Share read-only activity, sleep, overnight vitals, daily food and water totals, and weight with this widget client. The server fetches data from Google Health when the widget updates and sends it to the authorized client. The server stores the sign-in grant encrypted.",
};

const isWidget = (oauthRequest, request) => oauthRequest.resource === new URL("/widget", request.url).href;
const approvalKey = (oauthRequest, request) => isWidget(oauthRequest, request) ? `widget:${oauthRequest.clientId}` : oauthRequest.clientId;

const page = (title, body, status = 200) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
      `<body style="font-family:-apple-system,system-ui,sans-serif;max-width:560px;margin:64px auto;padding:0 20px;line-height:1.5"><h2>${title}</h2>${body}</body>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );

function checkConfig(env) {
  const missing = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"].filter((k) => !env[k]);
  if (!env.OAUTH_KV) missing.push("OAUTH_KV (KV binding)");
  return missing.length ? page("Setup incomplete", `<p>Missing Worker secrets: <code>${missing.join(", ")}</code>. See the README.</p>`, 500) : null;
}

function redirectToGoogle(request, env, oauthRequest, stateToken, responseHeaders) {
  const widget = isWidget(oauthRequest, request);
  const headers = new Headers(responseHeaders);
  headers.set("Location", googleAuthorizeUrl(env, {
    redirectUri: new URL("/callback", request.url).href,
    state: stateToken,
    scopes: widget ? WIDGET_GOOGLE_SCOPES : SCOPES,
    includeGrantedScopes: !widget,
  }));
  return new Response(null, { status: 302, headers });
}

app.get("/", (c) =>
  page(
    "Google Health MCP",
    `<p>This is a private <a href="https://github.com/stasnowaczyk/google-health-mcp">Google Health MCP</a> server.</p>` +
      `<p>Add this URL as a custom connector in Claude:</p><p><code>${new URL("/mcp", c.req.url).href}</code></p>`,
  ),
);

app.get("/authorize", async (c) => {
  const bad = checkConfig(c.env);
  if (bad) return bad;
  const oauthReqInfo = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
  if (!oauthReqInfo.clientId) return c.text("Invalid request", 400);

  if (await isClientApproved(c.req.raw, approvalKey(oauthReqInfo, c.req.raw), await cookieKey(c.env))) {
    const { stateToken } = await createOAuthState(oauthReqInfo, c.env.OAUTH_KV);
    const { setCookie } = await bindStateToSession(stateToken);
    return redirectToGoogle(c.req.raw, c.env, oauthReqInfo, stateToken, { "Set-Cookie": setCookie });
  }

  const { token: csrfToken, setCookie } = generateCSRFProtection();
  return renderApprovalDialog(c.req.raw, {
    client: await c.env.OAUTH_PROVIDER.lookupClient(oauthReqInfo.clientId),
    csrfToken,
    server: isWidget(oauthReqInfo, c.req.raw) ? WIDGET_INFO : SERVER_INFO,
    setCookie,
    state: { oauthReqInfo },
  });
});

app.post("/authorize", async (c) => {
  try {
    const formData = await c.req.raw.formData();
    validateCSRFToken(formData, c.req.raw);
    const encoded = formData.get("state");
    if (typeof encoded !== "string") return c.text("Missing state", 400);
    let state;
    try {
      state = JSON.parse(atob(encoded));
    } catch {
      return c.text("Invalid state", 400);
    }
    if (!state.oauthReqInfo?.clientId) return c.text("Invalid request", 400);

    const approvedCookie = await addApprovedClient(c.req.raw, approvalKey(state.oauthReqInfo, c.req.raw), await cookieKey(c.env));
    const { stateToken } = await createOAuthState(state.oauthReqInfo, c.env.OAUTH_KV);
    const { setCookie } = await bindStateToSession(stateToken);
    const headers = new Headers();
    headers.append("Set-Cookie", approvedCookie);
    headers.append("Set-Cookie", setCookie);
    return redirectToGoogle(c.req.raw, c.env, state.oauthReqInfo, stateToken, headers);
  } catch (e) {
    if (e instanceof OAuthError) return e.toResponse();
    return c.text(`Internal error: ${e.message}`, 500);
  }
});

app.get("/callback", async (c) => {
  let oauthReqInfo, clearCookie;
  try {
    ({ oauthReqInfo, clearCookie } = await validateOAuthState(c.req.raw, c.env.OAUTH_KV));
  } catch (e) {
    if (e instanceof OAuthError) return e.toResponse();
    return c.text("Internal error", 500);
  }

  const err = c.req.query("error");
  if (err) return page("Sign-in cancelled", `<p>Google returned: <code>${err.replace(/[<>&"]/g, "")}</code>. Close this tab and try connecting again.</p>`, 400);
  const code = c.req.query("code");
  if (!code) return c.text("Missing code", 400);

  let tokens, user;
  try {
    tokens = await exchangeGoogleCode(c.env, { code, redirectUri: new URL("/callback", c.req.url).href });
    user = await googleUserInfo(tokens.access_token);
  } catch (e) {
    return page("Sign-in failed", `<p>${String(e.message).replace(/[<>&]/g, "")}</p>`, 502);
  }

  const allowed = (c.env.ALLOWED_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (allowed.length && !allowed.includes(String(user.email).toLowerCase())) {
    return page("Access denied", `<p>The Google account <b>${user.email}</b> is not allowed to use this server.</p>`, 403);
  }
  if (!tokens.refresh_token) {
    return page("Sign-in incomplete", "<p>Google did not return a refresh token. Remove this app's access at <a href=\"https://myaccount.google.com/permissions\">myaccount.google.com/permissions</a> and connect again.</p>", 400);
  }
  const granted = (tokens.scope || "").split(" ");
  const scopes = isWidget(oauthReqInfo, c.req.raw) ? WIDGET_GOOGLE_SCOPES : SCOPES;
  const missing = scopes.filter((s) => !granted.includes(s));

  const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
    request: oauthReqInfo,
    userId: user.sub,
    scope: oauthReqInfo.scope,
    metadata: { label: user.email, missingScopes: missing },
    // Encrypted by the OAuth provider for the authorized client.
    props: { userId: user.sub, email: user.email, refreshToken: tokens.refresh_token },
  });

  const headers = new Headers({ Location: redirectTo });
  if (clearCookie) headers.set("Set-Cookie", clearCookie);
  return new Response(null, { status: 302, headers });
});

export { app as GoogleHandler };
