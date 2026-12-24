#!/usr/bin/env node
// Local MCP server (stdio) for Claude Desktop: tokens come from the macOS Keychain.
//
// Two ways to get connected:
//  - the setup wizard (`npx -y @stasnowaczyk/google-health-mcp setup`), or
//  - the one-click Claude Desktop extension (.mcpb), which passes the OAuth client
//    as GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET; the first tool call then opens the
//    Google sign-in page in the browser.

import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { createClient } from "../core/client.js";
import { setTimeZone } from "../core/dates.js";
import { registerTools } from "../core/tools.js";
import { getAccessToken, exchangeCode, resetTokenCache, AuthError, REAUTH_HINT } from "./auth.js";
import { loadSecrets, saveSecrets } from "./keychain.js";
import { waitForCode, authUrl } from "./oauth.js";
import { TIME_ZONE } from "./config.js";

setTimeZone(TIME_ZONE);

const envCreds =
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
    ? { clientId: process.env.GOOGLE_CLIENT_ID.trim(), clientSecret: process.env.GOOGLE_CLIENT_SECRET.trim() }
    : null;

const SIGN_IN_OPENED =
  "A Google sign-in page just opened in your browser. Sign in with the account you use for Fitbit, tick every permission, then ask again.";

let signIn = null; // pending browser sign-in, so repeated calls do not open several tabs

function startSignIn() {
  if (signIn) return;
  const state = crypto.randomBytes(16).toString("hex");
  const codePromise = waitForCode(state, { doneMessage: "You can close this tab and go back to Claude." });
  execFile("open", [authUrl(envCreds.clientId, state)]);
  signIn = codePromise
    .then((code) => exchangeCode({ ...envCreds, code }))
    .then((tokens) => saveSecrets({ ...envCreds, ...tokens, connectedAt: new Date().toISOString() }))
    .then(() => resetTokenCache())
    .catch((e) => console.error(`Google sign-in failed: ${e.message}`))
    .finally(() => (signIn = null));
}

// With extension credentials, a missing or expired connection starts the browser sign-in.
async function accessToken(opts) {
  try {
    return await getAccessToken(opts);
  } catch (e) {
    if (!(e instanceof AuthError) || !envCreds) throw e;
    resetTokenCache();
    startSignIn();
    throw new AuthError(SIGN_IN_OPENED);
  }
}

const server = new McpServer({ name: "google-health", version: "1.5.0" }); // x-release-please-version
registerTools(server, {
  client: createClient({ getAccessToken: accessToken, reauthHint: REAUTH_HINT }),
  mealProfileJson: process.env.MEAL_PROFILE_JSON,
  z,
  connectionInfo: async () => {
    const s = await loadSecrets();
    if (s?.refreshToken) return { mode: envCreds ? "claude-desktop-extension" : "local", connected_at: s.connectedAt };
    if (envCreds) {
      startSignIn();
      return { mode: "claude-desktop-extension", fix: SIGN_IN_OPENED };
    }
    return { mode: "local", fix: REAUTH_HINT };
  },
});

await server.connect(new StdioServerTransport());
