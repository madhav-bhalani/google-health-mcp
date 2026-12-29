import { ApiError, AuthError, createClient } from "../core/client.js";
import { addDays, civilToString, getTimeZone, localTime, setTimeZone, today } from "../core/dates.js";
import { dailyDate, formatRollup, num, round } from "../core/format.js";
import { createHealthQueries, isMainNight } from "../core/health-queries.js";
import { refreshGoogleToken } from "./google.js";

const asNumber = (value) => Number.isFinite(num(value)) ? num(value) : null;
const json = (body, status = 200, headers) => Response.json(body, {
  status,
  headers: { "Cache-Control": "private, no-store", ...headers },
});

function googleError(error) {
  if (error instanceof AuthError) return { code: "google_reauthorization_required", status: 403 };
  if (error instanceof ApiError && error.status === 403) return { code: "google_health_access_denied", status: 403 };
  if (error instanceof ApiError && error.status === 429) return { code: "google_health_rate_limited", status: 503 };
  return { code: "google_health_unavailable", status: 502 };
}

async function readMetrics(readers) {
  const keys = Object.keys(readers);
  const results = await Promise.allSettled(keys.map(async (key) => readers[key]()));
  const values = {};
  const unavailable = {};
  for (const [i, result] of results.entries()) {
    const key = keys[i];
    values[key] = result.status === "fulfilled" ? result.value : null;
    if (result.status === "rejected") unavailable[key] = googleError(result.reason).code;
  }
  if (Object.keys(unavailable).length === keys.length) throw results[0].reason;
  return { values, unavailable };
}

async function rollupForDay(client, date, type, key) {
  const rows = await client.dailyRollUp(type, date, date);
  return rows.map(formatRollup).find((row) => row.date?.slice(0, 10) === date)?.[key];
}

async function activity(client, date) {
  const rollup = (type, key) => rollupForDay(client, date, type, key);
  const { values, unavailable } = await readMetrics({
    steps: async () => asNumber((await rollup("steps", "steps"))?.countSum),
    active_calories_kcal: async () => asNumber((await rollup("active-energy-burned", "activeEnergyBurned"))?.kcalSum),
    distance_km: async () => {
      const start = addDays(date, -6);
      const rows = await client.dailyRollUp("distance", start, date);
      const byDay = new Map(rows.map(formatRollup).map((row) => [row.date?.slice(0, 10), asNumber(row.distance?.millimetersSum)]));
      return Array.from({ length: 7 }, (_, index) => {
        const millimeters = byDay.get(addDays(start, index));
        return Number.isFinite(millimeters) ? round(millimeters / 1e6, 2) : null;
      });
    },
    active_zone_minutes: async () => {
      const zones = await rollup("active-zone-minutes", "activeZoneMinutes");
      const minutes = [zones?.sumInFatBurnHeartZone, zones?.sumInCardioHeartZone, zones?.sumInPeakHeartZone]
        .map(asNumber).filter((value) => value !== null);
      return minutes.length ? minutes.reduce((sum, value) => sum + value, 0) : null;
    },
  });
  const distance = values.distance_km;
  return { data: { ...values, distance_km: distance?.at(-1) ?? null, distance_trend_km: distance }, unavailable };
}

async function daily(client, date) {
  const { values, unavailable } = await readMetrics({
    consumed_calories_kcal: () => rollupForDay(client, date, "nutrition-log", "nutritionLog"),
    water_ml: async () => {
      const water = await rollupForDay(client, date, "hydration-log", "hydrationLog");
      return asNumber(water?.amountConsumed?.millilitersSum ?? water?.millilitersSum);
    },
    weight_kg: async () => {
      const points = await client.listPoints("weight", "sample", addDays(date, -89), date, { pageSize: 1, maxItems: 1 });
      const point = points[0]?.weight;
      const grams = asNumber(point?.weightGrams);
      if (grams === null) return null;
      const time = point?.sampleTime;
      const measuredAt = localTime(time?.physicalTime) ?? civilToString(time?.civilTime);
      return { kg: round(grams / 1000, 2), date: measuredAt?.slice(0, 10) ?? null };
    },
  });
  const { consumed_calories_kcal: nutrition, water_ml, weight_kg: weight } = values;
  const protein = nutrition?.nutrients?.find((entry) => entry?.nutrient === "PROTEIN");
  return {
    data: {
      consumed_calories_kcal: asNumber(nutrition?.energy?.kcalSum),
      carbs_g: asNumber(nutrition?.totalCarbohydrate?.gramsSum),
      fat_g: asNumber(nutrition?.totalFat?.gramsSum),
      protein_g: asNumber(protein?.quantity?.gramsSum),
      water_ml,
      weight_kg: weight?.kg ?? null,
      weight_date: weight?.date ?? null,
    },
    unavailable,
  };
}

async function sleep(client, date) {
  const nights = await createHealthQueries(client).sleepData(date, date, true);
  const night = nights.findLast((night) => night.night_ending === date && isMainNight(night));
  if (!night) return { data: null };
  const { start, end, asleep_min, in_bed_min, awake_min, efficiency_pct, stages_min, timeline } = night;
  return {
    data: { start, end, asleep_min, in_bed_min: in_bed_min ?? null, awake_min: awake_min ?? null, efficiency_pct: efficiency_pct ?? null, stages_min, timeline },
  };
}

async function vitals(client, date) {
  const { hrvData, rhrData, spo2Data, breathingData } = createHealthQueries(client);
  const start = addDays(date, -6);
  const { values, unavailable } = await readMetrics({
    hrv_ms: () => hrvData(start, date),
    resting_heart_rate_bpm: () => rhrData(start, date),
    spo2_pct: async () => (await spo2Data(date, date)).find((row) => row.date === date)?.spo2_avg_pct,
    breaths_per_minute: async () => (await breathingData(date, date)).find((row) => row.date === date)?.breathsPerMinute,
    skin_temperature_delta_c: async () => {
      const points = await client.listPoints("daily-sleep-temperature-derivations", "daily", date, date);
      const value = points.map((point) => point.dailySleepTemperatureDerivations).find((row) => row && dailyDate(row) === date);
      const nightly = asNumber(value?.nightlyTemperatureCelsius);
      const baseline = asNumber(value?.baselineTemperatureCelsius);
      return nightly === null || baseline === null ? null : round(nightly - baseline, 2);
    },
  });
  const hrv = new Map(values.hrv_ms?.map((row) => [row.date, row.rmssd_ms]));
  const resting = new Map(values.resting_heart_rate_bpm?.map((row) => [row.date, row.resting_hr_bpm]));
  const trend = Array.from({ length: 7 }, (_, index) => {
    const day = addDays(start, index);
    return { date: day, hrv_ms: asNumber(hrv.get(day)), resting_heart_rate_bpm: asNumber(resting.get(day)) };
  });
  const data = {
    hrv_ms: asNumber(hrv.get(date)),
    resting_heart_rate_bpm: asNumber(resting.get(date)),
    spo2_pct: asNumber(values.spo2_pct),
    breaths_per_minute: asNumber(values.breaths_per_minute),
    skin_temperature_delta_c: values.skin_temperature_delta_c,
    trend,
  };
  return { data, unavailable };
}

const views = { activity, daily, sleep, vitals };
const REAUTH_HINT = "Sign in to Google Health again from your widget client";

export async function widgetHandler(request, env, ctx) {
  const url = new URL(request.url);
  if (url.pathname !== "/widget") return json({ error: "not_found" }, 404);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { Allow: "GET" });
  const view = url.searchParams.get("view");
  if (url.searchParams.getAll("view").length !== 1 || !Object.hasOwn(views, view)) {
    return json({ error: "invalid_view", views: Object.keys(views) }, 400);
  }
  if (!ctx.props?.refreshToken) return json({ error: "google_reauthorization_required" }, 403);

  setTimeZone(env.TIME_ZONE || "Europe/Warsaw");
  const date = today();
  // Share a Google token refresh within this request, including parallel metric reads.
  let accessToken;
  let retryToken;
  const fetchToken = () => refreshGoogleToken(env, ctx.props.refreshToken, REAUTH_HINT).then(({ accessToken }) => accessToken);
  const client = createClient({
    getAccessToken: ({ forceRefresh }) => forceRefresh ? (retryToken ||= fetchToken()) : (retryToken || (accessToken ||= fetchToken())),
    reauthHint: REAUTH_HINT,
  });
  try {
    const { data, unavailable = {} } = await views[view](client, date);
    return json({
      view, date, time_zone: getTimeZone(), fetched_at: new Date().toISOString(), data,
      ...(Object.keys(unavailable).length ? { unavailable } : {}),
    });
  } catch (error) {
    const { code, status } = googleError(error);
    return json({ error: code }, status);
  }
}
