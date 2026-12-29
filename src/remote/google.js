// Google OAuth helpers for the Worker.

import { SCOPES, AuthError } from "../core/client.js";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
export function googleAuthorizeUrl(env, { redirectUri, state, scopes = SCOPES, includeGrantedScopes = true }) {
  const u = new URL(GOOGLE_AUTH_URL);
  u.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: ["openid", "email", ...scopes].join(" "),
    access_type: "offline",
    prompt: "consent", // always return a refresh token
    include_granted_scopes: String(includeGrantedScopes),
    state,
  });
  return u.href;
}

async function postToken(params) {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
}

export async function exchangeGoogleCode(env, { code, redirectUri }) {
  const r = await postToken({
    code,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  if (!r.ok) throw new Error(`Google token exchange failed (${r.status}): ${r.body.error_description || r.body.error}`);
  return r.body; // access_token, refresh_token, expires_in, scope, id_token
}

export async function refreshGoogleToken(env, refreshToken, reauthHint) {
  const r = await postToken({
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  if (!r.ok) {
    if (r.body.error === "invalid_grant" || r.status === 400 || r.status === 401) {
      throw new AuthError(`Google Health access expired or was revoked. ${reauthHint}.`);
    }
    throw new Error(`Google token refresh failed (${r.status}): ${r.body.error_description || r.body.error}`);
  }
  return { accessToken: r.body.access_token, expiresAt: Date.now() + (r.body.expires_in ?? 3599) * 1000 };
}

export async function googleUserInfo(accessToken) {
  const res = await fetch(GOOGLE_USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`Could not read Google account info (${res.status})`);
  return res.json(); // sub, email, email_verified
}
