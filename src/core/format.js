// Turns raw Google Health API payloads into compact, readable records.

import { civilToString, localTime } from "./dates.js";

const NUMERIC = /^-?\d+(\.\d+)?$/;
const num = (v) => (typeof v === "string" && NUMERIC.test(v) ? Number(v) : v);
const round = (v, d = 1) => (typeof v === "number" ? Math.round(v * 10 ** d) / 10 ** d : v);
const minutes = (dur) => (typeof dur === "string" && dur.endsWith("s") ? Math.round(parseFloat(dur) / 60) : undefined);

/** Generic cleaner: drops ids/offsets, converts numeric strings, flattens times. */
export function clean(value) {
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === "object") {
    if (value.year !== undefined && value.month !== undefined) return civilToString(value);
    const isCivil = Object.keys(value).every((k) => k === "date" || k === "time");
    if (isCivil && value.date?.year !== undefined) return civilToString(value);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (["name", "dataPointName", "dataSource", "startUtcOffset", "endUtcOffset", "utcOffset", "createTime", "updateTime"].includes(k)) continue;
      if (k === "physicalTime" || k === "startTime" || k === "endTime") {
        out[k.replace("Time", "") + "Local"] = localTime(v);
        continue;
      }
      out[k] = clean(v);
    }
    return out;
  }
  const n = num(value);
  return typeof n === "number" && !Number.isInteger(n) ? round(n, 2) : n;
}

/** The data-type payload of a reconciled data point, e.g. point.dailyRestingHeartRate. */
export function payload(point, key) {
  return point[key] ?? Object.values(point).find((v) => v && typeof v === "object" && !Array.isArray(v));
}

export function formatSleep(point, { timeline = false } = {}) {
  const s = point.sleep ?? point;
  const sum = s.summary || {};
  const stages = {};
  for (const st of sum.stagesSummary || []) stages[st.type.toLowerCase()] = { minutes: num(st.minutes), count: num(st.count) };
  const inBed = num(sum.minutesInSleepPeriod);
  const asleep = num(sum.minutesAsleep);
  const rec = {
    night_ending: localTime(s.interval?.endTime)?.slice(0, 10),
    start: localTime(s.interval?.startTime),
    end: localTime(s.interval?.endTime),
    main_sleep: s.metadata?.mainSleep,
    type: s.type,
    asleep_min: asleep,
    asleep_h: typeof asleep === "number" ? round(asleep / 60, 2) : undefined,
    in_bed_min: inBed,
    awake_min: num(sum.minutesAwake),
    efficiency_pct: inBed ? round((asleep / inBed) * 100, 0) : undefined,
    fall_asleep_min: num(sum.minutesToFallAsleep),
    stages_min: Object.fromEntries(Object.entries(stages).map(([k, v]) => [k, v.minutes])),
    stages_pct: asleep
      ? Object.fromEntries(Object.entries(stages).filter(([k]) => k !== "awake").map(([k, v]) => [k, round((v.minutes / asleep) * 100, 0)]))
      : undefined,
    awakenings: stages.awake?.count,
    manually_edited: s.metadata?.manuallyEdited || undefined,
  };
  if (timeline) {
    rec.timeline = (s.stages || []).map((x) => ({ from: localTime(x.startTime)?.slice(11), to: localTime(x.endTime)?.slice(11), stage: x.type }));
  }
  return rec;
}

/** Daily roll-up point -> { date, ...values } using whichever value field is present. */
export function formatRollup(p) {
  const { civilStartTime, civilEndTime, startTime, endTime, ...rest } = p;
  const [key, val] = Object.entries(rest)[0] || [];
  const date = civilStartTime ? civilToString(civilStartTime)?.replace(/ 00:00$/, "") : localTime(startTime);
  if (!key) return { date };
  return { date, [key]: clean(val) };
}

export function formatWorkout(point) {
  const e = point.exercise ?? point;
  const m = e.metricsSummary || {};
  const hz = m.heartRateZoneDurations || {};
  return {
    start: localTime(e.interval?.startTime),
    end: localTime(e.interval?.endTime),
    type: e.exerciseType,
    name: e.displayName,
    active_min: minutes(e.activeDuration),
    distance_km: m.distanceMillimeters !== undefined ? round(num(m.distanceMillimeters) / 1e6, 2) : undefined,
    avg_hr_bpm: num(m.averageHeartRateBeatsPerMinute),
    calories_kcal: round(num(m.caloriesKcal), 0),
    steps: num(m.steps),
    avg_pace_min_per_km: m.averagePaceSecondsPerMeter ? round((num(m.averagePaceSecondsPerMeter) * 1000) / 60, 2) : undefined,
    elevation_gain_m: m.elevationGainMillimeters !== undefined ? round(num(m.elevationGainMillimeters) / 1000, 0) : undefined,
    active_zone_minutes: num(m.activeZoneMinutes),
    hr_zone_min: Object.keys(hz).length
      ? { light: minutes(hz.lightTime), moderate: minutes(hz.moderateTime), vigorous: minutes(hz.vigorousTime), peak: minutes(hz.peakTime) }
      : undefined,
    cadence_spm: round(num(m.mobilityMetrics?.avgCadenceStepsPerMinute), 0),
    run_vo2max: round(num(m.runVo2Max), 1),
    swim_lengths: num(m.totalSwimLengths),
    has_gps: e.exerciseMetadata?.hasGps,
    notes: e.notes,
  };
}

/** Parses a TCX track into a compact route: totals, bounds and an evenly thinned list of points. */
export function parseTcxRoute(xml, maxPoints = 150) {
  const pts = [];
  for (const m of xml.matchAll(/<Trackpoint>([\s\S]*?)<\/Trackpoint>/g)) {
    const t = m[1];
    const g = (tag) => t.match(new RegExp(`<${tag}>([^<]+)</${tag}>`))?.[1];
    const lat = parseFloat(g("LatitudeDegrees"));
    const lon = parseFloat(g("LongitudeDegrees"));
    if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
    const alt = parseFloat(g("AltitudeMeters"));
    const dist = parseFloat(g("DistanceMeters"));
    pts.push({ time: localTime(g("Time")), lat: round(lat, 5), lon: round(lon, 5), alt_m: Number.isNaN(alt) ? undefined : round(alt, 0), dist_km: Number.isNaN(dist) ? undefined : round(dist / 1000, 2) });
  }
  if (!pts.length) return { points: 0 };
  let gain = 0;
  for (let i = 1; i < pts.length; i++) if (pts[i].alt_m !== undefined && pts[i - 1].alt_m !== undefined && pts[i].alt_m > pts[i - 1].alt_m) gain += pts[i].alt_m - pts[i - 1].alt_m;
  const lats = pts.map((p) => p.lat), lons = pts.map((p) => p.lon);
  const step = Math.max(1, Math.ceil(pts.length / maxPoints));
  const thin = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  return {
    points: pts.length,
    start: pts[0],
    end: pts[pts.length - 1],
    distance_km: pts[pts.length - 1].dist_km,
    elevation_gain_m: pts.some((p) => p.alt_m !== undefined) ? round(gain, 0) : undefined,
    bounds: { south: Math.min(...lats), west: Math.min(...lons), north: Math.max(...lats), east: Math.max(...lons) },
    track: thin,
  };
}

export const dailyDate = (p) => civilToString(p?.date);
export { num, round };
