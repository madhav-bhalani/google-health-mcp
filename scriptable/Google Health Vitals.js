// Runs in Scriptable on iOS. Choose one metric for each Small widget. Medium shows sleep and Large shows overnight vitals.
const PREFIX = "google-health-vitals.v1.";
const CLIENT_NAME = "Google Health Vitals for Scriptable";
const WIDGET_PATH = "/widget";
const REFRESH_MS = 30 * 60 * 1000;
const PENDING_MS = 10 * 60 * 1000;
const WATER_GOAL_ML = 2000;
const WATER_RING_SIZE = 98;
const SNAPSHOTS = { activity: "activity-snapshot", daily: "daily-snapshot", sleep: "sleep-snapshot", vitals: "snapshot" };
const METRICS = {
  resting: { key: "resting_heart_rate_bpm", label: "Resting heart rate", unit: "bpm" },
  hrv: { key: "hrv_ms", label: "Heart rate variability", unit: "ms" },
};
const THEMES = {
  dark: { background: ["142F54", "0B1025", "221437"], ink: "F0F7FF", muted: "BBCFED", accent: "A1E8FF", line: "89D9FF", grid: "7294C4", panel: "A4BFFF", digits: "E6F7FF" },
  light: { background: ["D7ECFC", "F8FBFF", "EBE5FB"], ink: "162B49", muted: "3C5477", accent: "1B588F", line: "235FA9", grid: "5479A5", panel: "FFFFFF", digits: "174F84" },
};
const SLEEP_THEMES = {
  dark: {
    background: ["4A1745", "24102B", "37234F"], ink: "FFF0FB", muted: "E4C0DD", digits: "FFE3F3",
    stages: { deep: "BB83FB", light: "F48AC9", rem: "FFACC5", awake: "FFD1A2" },
  },
  light: {
    background: ["F7C9E7", "FFF4FB", "E6D5FC"], ink: "462042", muted: "66435F", digits: "82265C",
    stages: { deep: "7738A3", light: "AB408C", rem: "A34C70", awake: "946044" },
  },
};
const SLEEP_STAGES = [
  { key: "deep", label: "Deep", lane: 3 },
  { key: "light", label: "Light", lane: 2 },
  { key: "rem", label: "REM", lane: 1 },
  { key: "awake", label: "Awake", lane: 0 },
];
const SMALL_METRICS = {
  steps: { view: "activity", key: "steps", label: "Steps", icon: "figure.walk" },
  "active-zone-minutes": { view: "activity", key: "active_zone_minutes", label: "Active Zone Minutes", icon: "bolt.heart.fill" },
  "active-calories": { view: "activity", key: "active_calories_kcal", label: "Active Calories", icon: "flame.fill", unit: "kcal burned" },
  "total-calories": { view: "daily", key: "consumed_calories_kcal", label: "Total Calories", icon: "fork.knife", unit: "kcal consumed", macros: true },
  water: { view: "daily", key: "water_ml", label: "Water", icon: "drop.fill", unit: "mL" },
  weight: { view: "daily", key: "weight_kg", label: "Weight", icon: "dumbbell.fill", unit: "kg", decimals: 2 },
};
const SMALL_THEMES = {
  steps: {
    dark: { background: ["164B36", "081E17", "102C26"], ink: "E9FBF0", muted: "BBE0CD", digits: "C5FFDB" },
    light: { background: ["C9EFDA", "F2FFF6", "DBF3E8"], ink: "164232", muted: "355F4D", digits: "176D46" },
  },
  "active-zone-minutes": {
    dark: { background: ["40276C", "1D1432", "2C204C"], ink: "F6F0FF", muted: "D3C5EE", digits: "EDDFFF" },
    light: { background: ["E6D6FF", "FBF7FF", "E6DFF7"], ink: "3B275C", muted: "5F4C7D", digits: "573386" },
  },
  "active-calories": {
    dark: { background: ["594012", "2C220F", "382C10"], ink: "FFF5D8", muted: "EDDBA5", digits: "FFE6A0" },
    light: { background: ["FFE7A3", "FFFBEC", "F4E5BB"], ink: "4C350F", muted: "6E531F", digits: "72500D" },
  },
  "total-calories": {
    dark: { background: ["69331D", "2C171A", "49232C"], ink: "FFF3E9", muted: "F2CAB9", digits: "FFDDC2" },
    light: { background: ["FBCAB1", "FFF5EA", "F8D9D3"], ink: "522D24", muted: "70493A", digits: "843B23" },
  },
  water: {
    dark: { background: ["1B5284", "0F243F", "23496C"], ink: "EFF8FF", muted: "C8E3F5", digits: "E4F5FF", chart: "86D7FF" },
    light: { background: ["C4E7FF", "F1F9FF", "D4EAF9"], ink: "163F60", muted: "3C627D", digits: "16476E", chart: "237BB6" },
  },
  weight: {
    dark: { background: ["444950", "202329", "363B43"], ink: "F6F7F9", muted: "D2D7DF", digits: "EBEFF5" },
    light: { background: ["DCE1E7", "F7F8FA", "E4E8ED"], ink: "252A31", muted: "535D6B", digits: "303946" },
  },
};

function read(key) {
  const name = PREFIX + key;
  if (!Keychain.contains(name)) return null;
  try {
    return JSON.parse(Keychain.get(name));
  } catch {
    return null;
  }
}

function write(key, value) {
  Keychain.set(PREFIX + key, JSON.stringify(value));
}

function remove(key) {
  const name = PREFIX + key;
  if (Keychain.contains(name)) Keychain.remove(name);
}

function clearSnapshots() {
  Object.values(SNAPSHOTS).forEach(remove);
}

function queryString(values) {
  return Object.entries(values).map(([key, val]) => `${encodeURIComponent(key)}=${encodeURIComponent(val)}`).join("&");
}

function queryValues(text) {
  const values = Object.create(null);
  for (const entry of String(text || "").split("&")) {
    const separator = entry.indexOf("=");
    if (separator < 0) continue;
    try {
      const key = decodeURIComponent(entry.slice(0, separator).replace(/\+/g, " "));
      values[key] = decodeURIComponent(entry.slice(separator + 1).replace(/\+/g, " "));
    } catch {
      // A malformed widget parameter falls back to the default.
    }
  }
  return values;
}

function settings() {
  const params = queryValues(args.widgetParameter ?? args.queryParameters?.widgetParameter);
  const theme = ["dark", "light", "system"].includes(params.theme) ? params.theme : "dark";
  const dark = theme === "dark" || (theme === "system" && Device.isUsingDarkAppearance());
  const smallMetric = Object.hasOwn(SMALL_METRICS, params.metric) ? params.metric : params.view === "daily" ? "total-calories" : "steps";
  const goal = Number(params.goal);
  const waterGoal = Number.isSafeInteger(goal) && goal > 0 ? goal : WATER_GOAL_ML;
  return { dark, metric: params.metric, smallMetric, waterGoal };
}

async function requestJson(url, headers, postBody) {
  const request = new Request(url);
  request.timeoutInterval = 12;
  request.onRedirect = () => null;
  request.headers = { Accept: "application/json", ...headers };
  if (postBody !== undefined) {
    request.method = "POST";
    request.body = postBody;
  }
  const text = await request.loadString();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: request.response.statusCode, data };
}

const resource = (origin) => origin + WIDGET_PATH;

function tokenRequest(client, parameters) {
  return requestJson(client.origin + "/token", { "Content-Type": "application/x-www-form-urlencoded" }, queryString({
    client_id: client.clientId,
    resource: resource(client.origin),
    ...parameters,
  }));
}

function sessionFrom(client, token) {
  if (!token?.access_token || !(token.refresh_token || client.refreshToken) || !Number.isFinite(token.expires_in)) {
    throw new Error("The Worker did not return a usable sign-in token.");
  }
  return {
    origin: client.origin,
    clientId: client.clientId,
    accessToken: token.access_token,
    refreshToken: token.refresh_token || client.refreshToken,
    expiresAt: Date.now() + token.expires_in * 1000,
  };
}

async function createProof(origin) {
  // JavaScriptCore does not expose Web Crypto to scripts. The Worker home page
  // gives an offscreen WebView a secure origin for the standard browser APIs.
  const browser = new WebView();
  await browser.loadURL(origin + "/");
  const result = await browser.evaluateJavaScript(`
    (async () => {
      if (location.origin !== ${JSON.stringify(origin)}) throw new Error("Unexpected Worker origin");
      const base64url = bytes => btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const state = base64url(crypto.getRandomValues(new Uint8Array(24)));
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      return { verifier, state, challenge: base64url(new Uint8Array(hash)) };
    })().then(proof => completion(JSON.stringify(proof)), () => completion(""));
    // WKWebView must see a primitive as the immediate evaluation result.
    true;
  `, true);
  return result ? JSON.parse(result) : null;
}

async function connect() {
  const dialog = new Alert();
  dialog.title = "Connect Google Health";
  dialog.message = "Enter the base HTTPS URL of your deployed Google Health Worker.";
  dialog.addTextField("https://your-worker.workers.dev", read("session")?.origin || read("pending")?.origin || "");
  dialog.addAction("Continue");
  dialog.addCancelAction("Cancel");
  if (await dialog.presentAlert() < 0) return;

  const origin = dialog.textFieldValue(0).trim().replace(/\/$/, "").toLowerCase();
  if (!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(origin)) {
    throw new Error("Enter the HTTPS origin without /widget, /mcp, or other path.");
  }
  const redirectUri = "https://open.scriptable.app/run/" + encodeURIComponent(Script.name());
  const proof = await createProof(origin);
  if (!proof) throw new Error("Could not prepare a secure sign-in. Check your Worker URL.");
  const result = await requestJson(origin + "/register", { "Content-Type": "application/json" }, JSON.stringify({
    client_name: CLIENT_NAME,
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }));
  if (result.status !== 201 || typeof result.data?.client_id !== "string") {
    throw new Error("Could not register with this Worker. Check that the widget endpoint is deployed.");
  }
  write("pending", { origin, redirectUri, clientId: result.data.client_id, state: proof.state, verifier: proof.verifier, expiresAt: Date.now() + PENDING_MS });
  Safari.open(origin + "/authorize?" + queryString({
    response_type: "code",
    client_id: result.data.client_id,
    redirect_uri: redirectUri,
    resource: resource(origin),
    state: proof.state,
    code_challenge: proof.challenge,
    code_challenge_method: "S256",
  }));
}

async function finishConnect(params) {
  const pending = read("pending");
  if (!pending || pending.expiresAt < Date.now() || !params.state || params.state !== pending.state) {
    throw new Error("This sign-in has expired or does not match. Run the script to connect again.");
  }
  if (params.error || !params.code) {
    remove("pending");
    throw new Error("Google Health sign-in was not completed.");
  }
  const result = await tokenRequest(pending, {
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: pending.redirectUri,
    code_verifier: pending.verifier,
  });
  if (result.status !== 200) throw new Error("Sign-in could not be completed. Start a new sign-in from Scriptable.");
  write("session", sessionFrom(pending, result.data));
  remove("pending");
  clearSnapshots();
}

function sameClient(a, b) {
  return a?.origin === b.origin && a.clientId === b.clientId;
}

async function renew(session) {
  const current = read("session");
  if (!sameClient(current, session)) throw new Error("The widget was disconnected.");
  if (current.refreshToken !== session.refreshToken) return current;
  const result = await tokenRequest(current, { grant_type: "refresh_token", refresh_token: current.refreshToken });
  if (result.data?.error === "invalid_grant") {
    // A widget reload and an in-app preview may rotate the token concurrently.
    await new Promise((resolve) => Timer.schedule(600, false, resolve));
    const latest = read("session");
    if (sameClient(latest, current) && latest.refreshToken !== current.refreshToken) return latest;
    throw new Error("Sign-in expired. Open Scriptable to connect again.");
  }
  if (result.status !== 200) throw new Error("Could not renew the widget sign-in.");
  const renewed = sessionFrom(current, result.data);
  const latest = read("session");
  if (!sameClient(latest, current)) throw new Error("The widget was disconnected.");
  if (latest.refreshToken !== current.refreshToken) return latest;
  write("session", renewed);
  return renewed;
}

async function getWidgetData(session, view, force) {
  const snapshotKey = SNAPSHOTS[view];
  const saved = read(snapshotKey);
  const cached = sameClient(saved, session) ? saved.response : null;
  // The manual action triggers a second widget render. Reuse the result of the
  // first fetch for that render without delaying later scheduled updates.
  if (!force && cached && Date.now() - saved.storedAt < 30_000) {
    return { response: cached, note: saved.note ?? null };
  }

  try {
    let authorized = session.expiresAt - Date.now() > 60_000 ? session : await renew(session);
    const fetchView = () => requestJson(resource(authorized.origin) + "?view=" + view, { Authorization: `Bearer ${authorized.accessToken}` });
    let reply = await fetchView();
    if (reply.status === 401) {
      authorized = await renew(authorized);
      reply = await fetchView();
    }
    if (reply.status === 401 || reply.status === 403) {
      if (sameClient(read("session"), authorized)) remove(snapshotKey);
      return { response: null, note: "Open Scriptable to reconnect Google Health" };
    }
    const data = reply.data?.data;
    let validData;
    if (view === "sleep") validData = data === null || Number.isFinite(data?.asleep_min);
    else if (view === "vitals") validData = Array.isArray(data?.trend);
    else validData = data && typeof data === "object" && !Array.isArray(data);
    if (reply.status !== 200 || reply.data?.view !== view || !validData) {
      throw new Error("The Worker did not return the requested data.");
    }
    if (!sameClient(read("session"), authorized)) return { response: null, note: "Open Scriptable to connect" };
    const isSmall = view === "activity" || view === "daily";
    const note = !isSmall && Object.keys(reply.data.unavailable ?? {}).length ? "Some readings unavailable" : null;
    write(snapshotKey, { origin: authorized.origin, clientId: authorized.clientId, storedAt: Date.now(), response: reply.data, note });
    return { response: reply.data, note };
  } catch (error) {
    if (!sameClient(read("session"), session)) {
      return { response: null, note: "Open Scriptable to connect" };
    }
    if (error.message?.startsWith("Sign-in expired")) {
      remove(snapshotKey);
      return { response: null, note: "Open Scriptable to reconnect Google Health" };
    }
    const latest = read(snapshotKey);
    if (sameClient(latest, session)) {
      const note = "Showing last fetched readings";
      write(snapshotKey, { ...latest, storedAt: Date.now(), note });
      return { response: latest.response, note };
    }
    return { response: null, note: "Could not fetch readings" };
  }
}

function text(node, value, size, hex, bold = false) {
  const label = node.addText(String(value));
  label.font = bold ? Font.semiboldSystemFont(size) : Font.systemFont(size);
  label.textColor = new Color(hex);
  label.lineLimit = 1;
  label.minimumScaleFactor = 0.75;
  return label;
}

function valueFor(value, signed = false) {
  return Number.isFinite(value) ? `${signed && value > 0 ? "+" : ""}${value}` : "–";
}

function readingFont(size) {
  try {
    return new Font("Doto-Bold", size);
  } catch {
    return Font.boldMonospacedSystemFont(size);
  }
}

function readingText(node, value, size, palette) {
  const label = node.addText(value);
  label.font = readingFont(size);
  label.textColor = new Color(palette.digits);
  label.lineLimit = 1;
  label.minimumScaleFactor = 0.75;
}

function stroke(draw, points, color, width) {
  const path = new Path();
  path.move(points[0]);
  for (const point of points.slice(1)) path.addLine(point);
  strokePath(draw, path, color, width);
}

function strokePath(draw, path, color, width) {
  draw.addPath(path);
  draw.setStrokeColor(color);
  draw.setLineWidth(width);
  draw.strokePath();
}

function drawTrend(values, palette, dark) {
  const width = 304;
  const height = 70;
  const draw = new DrawContext();
  draw.size = new Size(width, height);
  draw.opaque = false;
  draw.respectScreenScale = true;
  for (const y of [14, 35, 56]) {
    stroke(draw, [new Point(0, y), new Point(width, y)], new Color(palette.grid, 0.3), 1);
  }
  const valid = values.filter(Number.isFinite);
  if (!valid.length) return draw.getImage();
  const low = Math.min(...valid) - 2;
  const high = Math.max(...valid) + 2;
  let segment = [];
  let latest;
  function paintSegment() {
    if (segment.length > 1) {
      if (dark) {
        stroke(draw, segment, new Color(palette.line, 0.15), 10);
        stroke(draw, segment, new Color(palette.line, 0.27), 5);
      }
      stroke(draw, segment, new Color(palette.line), 2);
    } else if (segment.length === 1) {
      draw.setFillColor(new Color(palette.line));
      draw.fillEllipse(new Rect(segment[0].x - 2, segment[0].y - 2, 4, 4));
    }
    segment = [];
  }
  values.forEach((value, index) => {
    if (!Number.isFinite(value)) {
      paintSegment();
      return;
    }
    latest = new Point(5 + index * (width - 10) / 6, 7 + (high - value) / (high - low) * (height - 14));
    segment.push(latest);
  });
  paintSegment();
  draw.setFillColor(new Color(palette.accent));
  draw.fillEllipse(new Rect(latest.x - 3, latest.y - 3, 6, 6));
  return draw.getImage();
}

function cell(row, label, value, unit, palette, signed = false) {
  const tile = row.addStack();
  tile.layoutVertically();
  tile.setPadding(5, 8, 5, 8);
  tile.size = new Size(148, 41);
  tile.cornerRadius = 9;
  tile.backgroundColor = new Color(palette.panel, 0.21);
  text(tile, label, 10, palette.muted);
  text(tile, `${valueFor(value, signed)} ${unit}`, 16, palette.ink, true);
}

function addSymbol(stack, name, size, tint) {
  const image = stack.addImage(SFSymbol.named(name).image);
  image.imageSize = new Size(size, size);
  image.tintColor = new Color(tint);
}

function addRefreshIcon(header, family, palette, scriptUrl) {
  const compact = family === "small";
  const diameter = compact ? 22 : 28;
  const target = header.addStack();
  target.size = compact ? new Size(36, 26) : new Size(44, 36);
  target.centerAlignContent();
  target.addSpacer();
  const circle = target.addStack();
  circle.size = new Size(diameter, diameter);
  circle.cornerRadius = diameter / 2;
  circle.backgroundColor = new Color(palette.ink, 0.12);
  circle.centerAlignContent();
  circle.addSpacer();
  addSymbol(circle, "arrow.clockwise", compact ? 12 : 15, palette.ink);
  circle.addSpacer();
  target.addSpacer();

  if (typeof target.setAction === "function") {
    target.setAction("Refresh", { id: "refresh" });
  } else {
    const widgetRefresh = family === "medium" ? "sleep" : "vitals";
    const widgetParameter = args.widgetParameter ?? args.queryParameters?.widgetParameter ?? "";
    target.url = `${scriptUrl}${scriptUrl.includes("?") ? "&" : "?"}${queryString({ widgetRefresh, widgetParameter })}`;
  }
}

function makeWidget(palette, title, family = "large", icon) {
  const widget = new ListWidget();
  const gradient = new LinearGradient();
  gradient.colors = palette.background.map((hex) => new Color(hex));
  gradient.locations = [0, 0.52, 1];
  gradient.startPoint = new Point(palette.chart ? 0.5 : 1, 0);
  gradient.endPoint = new Point(palette.chart ? 0.5 : 0, 1);
  widget.backgroundGradient = gradient;
  if (family === "small") {
    widget.setPadding(palette.chart ? 6 : 8, 11, 14, 11);
    widget.spacing = 0;
  } else if (family === "medium") widget.setPadding(8, 14, 13, 14);
  else widget.setPadding(14, 15, 17, 15);
  widget.url = URLScheme.forRunningScript();
  widget.refreshAfterDate = new Date(Date.now() + REFRESH_MS);

  const header = widget.addStack();
  header.centerAlignContent();
  if (icon) {
    addSymbol(header, icon, 17, palette.ink);
  } else {
    text(header, title, 13, palette.ink, true);
  }
  let usesDefaultRefresh = false;
  if (read("session")) {
    if (family !== "small" || typeof header.setAction === "function") {
      header.addSpacer();
      addRefreshIcon(header, family, palette, widget.url);
    } else if (typeof header.addButton === "function") {
      header.addSpacer();
      header.addButton("↻", { id: "refresh" });
      usesDefaultRefresh = true;
    }
  }
  return { widget, usesDefaultRefresh };
}

function fetchedLabel(response, note, showSeconds = false) {
  const fetched = new Date(response.fetched_at);
  const format = { hour: "numeric", minute: "2-digit" };
  if (showSeconds) format.second = "2-digit";
  const stamp = Number.isNaN(fetched.getTime()) ? "" : fetched.toLocaleTimeString([], format);
  return `${stamp ? `Fetched ${stamp}` : "Google Health"}${note ? ` · ${note}` : ""}`;
}

function addFetchedFooter(widget, response, note, palette) {
  widget.addSpacer(8);
  widget.addSpacer();
  text(widget, fetchedLabel(response, note, true), 9, palette.muted);
}

function renderVitals({ response, note }, { dark, metric: selectedMetric }) {
  const palette = dark ? THEMES.dark : THEMES.light;
  const metric = selectedMetric === "hrv" ? METRICS.hrv : METRICS.resting;
  const { widget } = makeWidget(palette, "Overnight vitals");
  widget.addSpacer(8);
  if (!response) {
    text(widget, note || "No readings available", 12, palette.muted);
    widget.addSpacer();
    return widget;
  }

  const data = response.data;
  const history = data.trend.slice(-7);
  const values = history.map((row) => row[metric.key]);
  while (values.length < 7) values.unshift(null);
  const recorded = values.filter(Number.isFinite);
  const average = recorded.length ? Math.round(recorded.reduce((sum, value) => sum + value, 0) / recorded.length) : null;

  const hero = widget.addStack();
  hero.bottomAlignContent();
  const primary = hero.addStack();
  primary.layoutVertically();
  text(primary, metric.label, 11, palette.muted);
  primary.addSpacer(3);
  const reading = primary.addStack();
  reading.bottomAlignContent();
  readingText(reading, valueFor(data[metric.key]), 42, palette);
  reading.addSpacer(4);
  text(reading, metric.unit, 11, palette.muted);
  hero.addSpacer();
  const baseline = hero.addStack();
  baseline.layoutVertically();
  text(baseline, `${valueFor(average)} ${metric.unit}`, 14, palette.ink, true).rightAlignText();
  text(baseline, "7-night average", 9, palette.muted).rightAlignText();

  widget.addSpacer(5);
  widget.addImage(drawTrend(values, palette, dark)).imageSize = new Size(304, 70);
  const axis = widget.addStack();
  text(axis, "6 nights ago", 9, palette.muted);
  axis.addSpacer();
  text(axis, "Last night", 9, palette.muted);
  widget.addSpacer(7);
  const firstRow = widget.addStack();
  const companion = metric === METRICS.resting ? METRICS.hrv : METRICS.resting;
  cell(firstRow, companion.label, data[companion.key], companion.unit, palette);
  firstRow.addSpacer(6);
  cell(firstRow, "Blood oxygen", data.spo2_pct, "%", palette);
  widget.addSpacer(4);
  const secondRow = widget.addStack();
  cell(secondRow, "Breathing rate", data.breaths_per_minute, "br/min", palette);
  secondRow.addSpacer(6);
  cell(secondRow, "Skin temperature vs. baseline", data.skin_temperature_delta_c, "°C", palette, true);
  addFetchedFooter(widget, response, note, palette);
  return widget;
}

function durationLabel(minutes, showHours = false) {
  if (!Number.isFinite(minutes) || minutes < 0) return "–";
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const remainder = rounded % 60;
  return showHours || hours > 0 ? `${hours}h${String(remainder).padStart(2, "0")}m` : `${remainder}m`;
}

function minuteOfDay(value) {
  const match = /(?:^| )(\d{2}):(\d{2})$/.exec(value || "");
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function sleepClock(value) {
  const minutes = minuteOfDay(value);
  if (minutes === null) return "–";
  const hour = Math.floor(minutes / 60);
  return `${hour % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

function sleepChart(night, totals, palette, width, height) {
  const start = minuteOfDay(night.start);
  const offset = (clock) => {
    const minutes = minuteOfDay(clock);
    return start === null || minutes === null ? null : (minutes - start + 1440) % 1440;
  };
  const span = offset(night.end);
  const timeline = span > 0 && Array.isArray(night.timeline) ? night.timeline : [];
  const segments = timeline.flatMap((segment) => {
    const stage = SLEEP_STAGES.find(({ key }) => key === String(segment.stage).toLowerCase());
    const from = offset(segment.from);
    const to = offset(segment.to);
    if (!stage || from === null || to === null || from >= to || from >= span) return [];
    return [{ stage, from, to: Math.min(to, span) }];
  }).sort((a, b) => a.from - b.from);
  const totalMinutes = SLEEP_STAGES.reduce((sum, { key }) => sum + (totals[key] > 0 ? totals[key] : 0), 0);
  if (!segments.length && !totalMinutes) return null;

  const draw = new DrawContext();
  draw.size = new Size(width, height);
  draw.opaque = false;
  draw.respectScreenScale = true;
  if (segments.length) {
    const x = (minute) => 2 + minute / span * (width - 4);
    const y = (stage) => 4 + stage.lane * (height - 8) / (SLEEP_STAGES.length - 1);
    const guide = new Color(palette.muted, 0.2);
    for (const stage of SLEEP_STAGES) {
      stroke(draw, [new Point(0, y(stage)), new Point(width, y(stage))], guide, 0.5);
    }
    let previous;
    for (const { stage, from, to } of segments) {
      const laneY = y(stage);
      if (previous?.to === from) {
        stroke(draw, [new Point(x(from), previous.y), new Point(x(from), laneY)], guide, 1);
      }
      stroke(draw, [new Point(x(from), laneY), new Point(x(to), laneY)], new Color(palette.stages[stage.key]), 2.8);
      previous = { to, y: laneY };
    }
  } else {
    let x = 0;
    for (const { key } of SLEEP_STAGES) {
      if (!(totals[key] > 0)) continue;
      const length = totals[key] / totalMinutes * width;
      draw.setFillColor(new Color(palette.stages[key]));
      draw.fillRect(new Rect(x, height / 2 - 3, length, 6));
      x += length;
    }
  }
  return draw.getImage();
}

function renderSleep({ response, note }, { dark, metric }) {
  const palette = dark ? SLEEP_THEMES.dark : SLEEP_THEMES.light;
  const { widget } = makeWidget(palette, "Last night", "medium");
  widget.addSpacer(3);
  const night = response?.data;
  if (!night) {
    text(widget, note || "No sleep synced for last night", 12, palette.muted);
    if (response) addFetchedFooter(widget, response, note, palette);
    else widget.addSpacer();
    return widget;
  }

  const totals = { ...night.stages_min, awake: night.stages_min?.awake ?? night.awake_min };
  const options = {
    deep: ["Deep sleep", durationLabel(totals.deep)],
    rem: ["REM sleep", durationLabel(totals.rem)],
    efficiency: ["Sleep efficiency", Number.isFinite(night.efficiency_pct) ? `${night.efficiency_pct}%` : "–"],
  };
  const [label, value] = Object.hasOwn(options, metric) ? options[metric] : ["Time asleep", durationLabel(night.asleep_min, true)];

  const body = widget.addStack();
  body.centerAlignContent();
  const main = body.addStack();
  main.layoutVertically();
  main.size = new Size(94, 0);
  text(main, label, 10, palette.muted);
  readingText(main, value, value.length > 5 ? 25 : 29, palette);
  body.addSpacer(8);

  const chart = body.addStack();
  chart.layoutVertically();
  const chartWidth = 208;
  const chartHeight = 42;
  chart.size = new Size(chartWidth, 0);
  const image = sleepChart(night, totals, palette, chartWidth, chartHeight);
  if (image) chart.addImage(image).imageSize = new Size(chartWidth, chartHeight);
  else text(chart, "Sleep stages unavailable", 10, palette.muted);
  chart.addSpacer(2);
  const axis = chart.addStack();
  text(axis, sleepClock(night.start), 9, palette.muted);
  axis.addSpacer();
  text(axis, sleepClock(night.end), 9, palette.muted);

  widget.addSpacer(4);
  const stages = widget.addStack();
  SLEEP_STAGES.forEach(({ key, label }, index) => {
    if (index > 0) stages.addSpacer();
    const cell = stages.addStack();
    cell.centerAlignContent();
    text(cell, label, 9, palette.stages[key], true);
    cell.addSpacer(3);
    text(cell, durationLabel(totals[key]), 10, palette.ink, true);
  });
  addFetchedFooter(widget, response, note, palette);
  return widget;
}

function smallFooter(response, note, metric, hasValue) {
  if (note) return note;
  const unavailable = response?.unavailable?.[metric.key];
  if (metric.key === "water_ml" && unavailable === "google_health_access_denied") return "Reconnect for water";
  if (metric.macros && unavailable === "google_health_access_denied") return "Reconnect for food log";
  if (unavailable) return "Reading unavailable";
  if (!hasValue) return "No reading available";
  return fetchedLabel(response);
}

function weightUnit(unit, response) {
  const date = response.data.weight_date;
  if (!date || date === response.date) return unit;
  const measured = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(measured.getTime())) return unit;
  return `${unit} · ${measured.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;
}

function macroLabel(data) {
  const macros = [["C", data?.carbs_g], ["F", data?.fat_g], ["P", data?.protein_g]];
  if (!macros.some(([, grams]) => Number.isFinite(grams))) return null;
  return macros.map(([label, grams]) => `${label} - ${Number.isFinite(grams) ? `${Math.round(grams)}g` : "–"}`).join("   ");
}

function smallReadingSize(number, maxSize, width) {
  return Math.min(maxSize, Math.floor(width / (number.length * 0.6)));
}

function chartMarker(draw, point, palette) {
  draw.setFillColor(new Color(palette.chart, 0.29));
  draw.fillEllipse(new Rect(point.x - 6, point.y - 6, 12, 12));
  draw.setFillColor(new Color(palette.ink));
  draw.fillEllipse(new Rect(point.x - 3.5, point.y - 3.5, 7, 7));
}

function drawWaterRing(milliliters, goal, palette, size) {
  const center = size / 2;
  const radius = center - 7;
  const draw = new DrawContext();
  draw.size = new Size(size, size);
  draw.opaque = false;
  draw.respectScreenScale = true;
  const track = new Path();
  track.addEllipse(new Rect(7, 7, 2 * radius, 2 * radius));
  if (Number.isFinite(milliliters) && milliliters >= goal) {
    strokePath(draw, track, new Color(palette.chart), 5);
    return draw.getImage();
  }

  strokePath(draw, track, new Color(palette.chart, 0.20), 5);
  if (Number.isFinite(milliliters)) {
    const fraction = Math.max(0, milliliters / goal);
    const pointAt = (progress) => {
      const angle = progress * 2 * Math.PI - Math.PI / 2;
      return new Point(center + radius * Math.cos(angle), center + radius * Math.sin(angle));
    };
    if (fraction > 0) {
      const arc = Array.from({ length: 73 }, (_, i) => pointAt(fraction * i / 72));
      stroke(draw, arc, new Color(palette.chart), 5);
    }
    chartMarker(draw, pointAt(fraction), palette);
  }
  return draw.getImage();
}

function addWaterRing(widget, number, unit, value, goal, palette, size) {
  const row = widget.addStack();
  row.addSpacer();
  const ring = row.addStack();
  ring.layoutVertically();
  ring.size = new Size(size, size);
  ring.backgroundImage = drawWaterRing(value, goal, palette, size);
  ring.addSpacer();
  const digits = ring.addStack();
  digits.addSpacer();
  readingText(digits, number, smallReadingSize(number, 29, size - 32), palette);
  digits.addSpacer();
  const caption = ring.addStack();
  caption.addSpacer();
  text(caption, unit, 11, palette.muted, true);
  caption.addSpacer();
  ring.addSpacer();
  row.addSpacer();
}

function renderSmall({ response, note }, { dark, waterGoal }, selection) {
  const metric = SMALL_METRICS[selection];
  const palette = SMALL_THEMES[selection][dark ? "dark" : "light"];
  const { widget, usesDefaultRefresh } = makeWidget(palette, metric.label, "small", metric.icon);
  const value = response?.data[metric.key];
  const hasValue = Number.isFinite(value);
  const number = hasValue
    ? value.toLocaleString("en-US", { maximumFractionDigits: metric.decimals ?? 0, useGrouping: selection !== "water" })
    : "–";
  const macros = metric.macros ? macroLabel(response?.data) : null;
  const unit = hasValue ? metric.unit : null;
  const showWaterDetails = selection === "water" && hasValue && !note;

  widget.addSpacer();
  if (selection === "water") {
    let size = WATER_RING_SIZE;
    if (usesDefaultRefresh) size -= 14;
    if (!showWaterDetails) size -= 10;
    addWaterRing(widget, number, metric.unit, value, waterGoal, palette, size);
  } else {
    text(widget, metric.label, 12, palette.ink, true);
    widget.addSpacer(2);
    readingText(widget, number, smallReadingSize(number, macros ? 34 : 38, 128), palette);
    if (unit) text(widget, selection === "weight" ? weightUnit(unit, response) : unit, 10, palette.muted);
    if (macros) {
      widget.addSpacer(4);
      text(widget, macros, 9, palette.ink, true);
    }
  }
  widget.addSpacer(selection === "water" ? 4 : 6);
  widget.addSpacer();
  const footerText = smallFooter(response, note, metric, hasValue);
  if (showWaterDetails) {
    const footer = widget.addStack();
    footer.setPadding(0, 3, 0, 3);
    text(footer, `Goal ${waterGoal.toLocaleString("en-US")} mL`, 8, palette.muted);
    footer.addSpacer();
    text(footer, footerText, 8, palette.muted).rightAlignText();
  } else {
    text(widget, footerText, 9, palette.muted).lineLimit = 2;
  }
  return widget;
}

async function show(message) {
  const alert = new Alert();
  alert.title = "Overnight vitals";
  alert.message = message;
  alert.addAction("OK");
  await alert.presentAlert();
}

async function preview(force, selection = "vitals") {
  const view = SMALL_METRICS[selection]?.view ?? selection;
  const session = read("session");
  const result = session ? await getWidgetData(session, view, force) : { response: null, note: "Open Scriptable to connect" };
  const options = settings();
  let widget;
  if (view === "sleep") widget = renderSleep(result, options);
  else if (view === "vitals") widget = renderVitals(result, options);
  else widget = renderSmall(result, options, selection);
  if (config.runsInWidget) Script.setWidget(widget);
  else if (view === "sleep") await widget.presentMedium();
  else if (view === "vitals") await widget.presentLarge();
  else await widget.presentSmall();
}

async function openSettings() {
  const pending = read("pending");
  const session = read("session");
  if (!session && (!pending || pending.expiresAt < Date.now())) {
    await connect();
    return;
  }

  const menu = new Alert();
  menu.title = "Google Health Vitals";
  const actions = [];
  function add(title, action) {
    menu.addAction(title);
    actions.push(action);
  }
  if (session) {
    add("Preview Large Overnight Vitals", () => preview(true));
    add("Preview Medium Sleep", () => preview(true, "sleep"));
    add("Preview Small Widget", async () => {
      const picker = new Alert();
      picker.title = "Small Widgets";
      const metrics = Object.entries(SMALL_METRICS);
      for (const [, metric] of metrics) picker.addAction(metric.label);
      picker.addCancelAction("Cancel");
      const selected = metrics[await picker.presentSheet()];
      if (selected) await preview(true, selected[0]);
    });
  }
  if (pending && pending.expiresAt >= Date.now()) add("Paste Safari callback URL", async () => {
    const prompt = new Alert();
    prompt.title = "Finish Google sign-in";
    prompt.message = "If Safari stayed on the callback page, paste its address.";
    prompt.addTextField(pending.redirectUri + "?…");
    prompt.addAction("Continue");
    prompt.addCancelAction("Cancel");
    if (await prompt.presentAlert() < 0) return;
    const url = prompt.textFieldValue(0).trim();
    if (!url.startsWith(pending.redirectUri + "?")) throw new Error("That address does not match the current sign-in.");
    await finishConnect(queryValues(url.slice(pending.redirectUri.length + 1).split("#")[0]));
    await preview(true);
  });
  add("Connect or change Worker", connect);
  if (session) add("Remove sign-in from this iPhone", () => {
    remove("session");
    clearSnapshots();
    remove("pending");
  });
  menu.addCancelAction("Cancel");
  const action = actions[await menu.presentSheet()];
  if (action) await action();
}

if (config.runsInWidget) {
  const force = args.widgetAction?.id === "refresh";
  if (config.widgetFamily === "medium") await preview(force, "sleep");
  else if (config.widgetFamily === "large") await preview(force);
  else if (config.widgetFamily === "small") await preview(force, settings().smallMetric);
  else {
    const palette = settings().dark ? THEMES.dark : THEMES.light;
    const widget = new ListWidget();
    widget.backgroundColor = new Color(palette.background[0]);
    text(widget, "Use a Small, Medium, or Large Home Screen widget", 12, palette.ink).lineLimit = 3;
    Script.setWidget(widget);
  }
} else {
  try {
    const params = args.queryParameters || {};
    if (params.state && (params.code || params.error)) {
      await finishConnect(params);
      await preview(true);
    } else if (params.widgetRefresh === "sleep" || params.widgetRefresh === "vitals") {
      await preview(true, params.widgetRefresh);
    } else {
      await openSettings();
    }
  } catch (error) {
    await show(error.message || "The request failed. Try again from Scriptable.");
  }
}
Script.complete();
