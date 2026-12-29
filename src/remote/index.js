// Remote Google Health MCP server on Cloudflare Workers.
//
// Claude (web, mobile, desktop) connects to https://<worker>/mcp. The Worker
// is its own OAuth server for Claude and signs you in with Google upstream:
// your Google refresh token lives only inside the encrypted grant that the
// OAuth provider stores in KV, and is decrypted per request. Widget clients
// authorize separately and receive tokens for /widget only.

import { env as workerEnv } from "cloudflare:workers";
import { OAuthAuthorizationServer, OAuthResourceServer } from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp";
import { z } from "zod";

import { createClient } from "../core/client.js";
import { setTimeZone } from "../core/dates.js";
import { registerTools } from "../core/tools.js";
import { GoogleHandler } from "./google-handler.js";
import { refreshGoogleToken } from "./google.js";
import { createMemoryStore } from "./memory-store.js";
import { MEMORY_INSTRUCTIONS, registerMemoryTools } from "./memory-tools.js";
import { widgetHandler } from "./widget.js";

const VERSION = "1.5.0"; // x-release-please-version
const REAUTH_HINT = "Reconnect the Google Health connector in Claude (Settings → Connectors → Google Health → Disconnect, then Connect)";

// Google access tokens cached per user for the life of this isolate (never persisted).
const tokenCache = new Map();

async function googleAccessToken(props, forceRefresh) {
  const key = props.userId;
  const hit = tokenCache.get(key);
  if (hit && !forceRefresh && hit.expiresAt - Date.now() > 120_000) return hit.accessToken;
  const fresh = await refreshGoogleToken(workerEnv, props.refreshToken, REAUTH_HINT);
  tokenCache.set(key, fresh);
  return fresh.accessToken;
}

function createServer() {
  const props = getMcpAuthContext()?.props;
  if (!props?.refreshToken) throw new Error("Not authenticated");
  setTimeZone(workerEnv.TIME_ZONE || "Europe/Warsaw");

  const client = createClient({ getAccessToken: ({ forceRefresh }) => googleAccessToken(props, forceRefresh), reauthHint: REAUTH_HINT });
  // Disabled by default and never available through local stdio. The account
  // comes exclusively from the signed OAuth grant, not tool arguments.
  let memoryPromise;
  const getMemoryStore = workerEnv.BAYMAX_MEMORY_MODE === "manual" ?
    () => memoryPromise ||= createMemoryStore({kv:workerEnv.BAYMAX_MEMORY,secret:workerEnv.BAYMAX_MEMORY_ENCRYPTION_KEY,userId:props.userId}) : undefined;
  const server = new McpServer({ name: "google-health", version: VERSION },
    getMemoryStore ? { instructions: MEMORY_INSTRUCTIONS } : undefined);
  registerTools(server, {
    client,
    getMemoryStore,
    mealProfileJson: workerEnv.MEAL_PROFILE_JSON,
    z,
    connectionInfo: async () => ({ mode:"remote",account:props.email,version:VERSION,
      memory_mode:getMemoryStore?"manual":"disabled",
      memory_configured:!!(getMemoryStore&&workerEnv.BAYMAX_MEMORY&&workerEnv.BAYMAX_MEMORY_ENCRYPTION_KEY) }),
  });
  if (getMemoryStore) registerMemoryTools(server,{client,z,getStore:getMemoryStore,mealProfileJson:workerEnv.MEAL_PROFILE_JSON});
  return server;
}

const mcpHandler = createMcpHandler(createServer);

function createRoutes(origin) {
  const mcpResource = new URL("/mcp", origin).href;
  const widgetResource = new URL("/widget", origin).href;
  const authorizationServer = new OAuthAuthorizationServer({
    issuer: origin,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientRegistrationEndpoint: "/register",
    resources: [mcpResource, widgetResource],
    defaultResource: mcpResource,
    legacyGrantResource: mcpResource,
    accessTokenTTL: 3600,
  });
  const protect = (resource, fetch) => new OAuthResourceServer({
    resourceMetadata: { resource, authorization_servers: [origin] },
    validateToken: (env) => (audience, token) => authorizationServer.validateToken(audience, token, env),
    handler: { fetch },
  });
  return { authorizationServer, mcp: protect(mcpResource, mcpHandler), widget: protect(widgetResource, widgetHandler) };
}

// Build from the first request so fresh Workers need no origin configuration.
let routes;

export default {
  fetch(request, env, ctx) {
    const { origin, pathname } = new URL(request.url);
    routes ||= createRoutes(origin);
    const metadata = "/.well-known/oauth-protected-resource";
    if (pathname === "/mcp" || pathname.startsWith("/mcp/") || pathname === `${metadata}/mcp`) {
      return routes.mcp.fetch(request, env, ctx);
    }
    if (pathname === "/widget" || pathname.startsWith("/widget/") || pathname === `${metadata}/widget`) {
      return routes.widget.fetch(request, env, ctx);
    }
    if (pathname === "/authorize" || pathname === "/callback" || pathname === "/") {
      return GoogleHandler.fetch(request, { ...env, OAUTH_PROVIDER: routes.authorizationServer.getOAuthApi(env) }, ctx);
    }
    return routes.authorizationServer.fetch(request, env, ctx);
  },
};
