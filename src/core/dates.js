// Civil-date helpers (YYYY-MM-DD strings, no time zone surprises).

let TIME_ZONE = "Europe/Warsaw";
let localFormatter;
/** Time zone used for "today" and for displaying local times (IANA name). */
export function setTimeZone(tz) {
  if (tz) {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }); // throws on an invalid zone
    if (TIME_ZONE !== tz) localFormatter = undefined;
    TIME_ZONE = tz;
  }
}
export const getTimeZone = () => TIME_ZONE;

const DAY = 86_400_000;
const parse = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const fmt = (ms) => new Date(ms).toISOString().slice(0, 10);

export const addDays = (d, n) => fmt(parse(d) + n * DAY);
export const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / DAY);

export function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(new Date());
}

export const toCivilDate = (d) => ({ date: { year: +d.slice(0, 4), month: +d.slice(5, 7), day: +d.slice(8, 10) } });

/** {year,month,day} or CivilDateTime -> "YYYY-MM-DD[ HH:MM]" */
export function civilToString(c) {
  if (!c) return undefined;
  const d = c.date ?? c;
  if (d.year === undefined) return undefined;
  const ds = `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
  const t = c.time;
  if (!t || c.date === undefined) return ds;
  return `${ds} ${String(t.hours ?? 0).padStart(2, "0")}:${String(t.minutes ?? 0).padStart(2, "0")}`;
}

/** RFC 3339 instant -> local "YYYY-MM-DD HH:MM" in TIME_ZONE */
export function localTime(iso) {
  if (!iso) return undefined;
  localFormatter ||= new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const p = Object.fromEntries(localFormatter.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** Validates and normalises a tool's date range; defaults to the last 7 days. */
export function resolveRange(start, end, { defaultDays = 7, maxDays = 366 } = {}) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  for (const date of [start, end]) {
    if (!date) continue; // clients may send "" for an optional date
    if (!re.test(date)) throw new Error("Dates must be in YYYY-MM-DD format.");
    // Date.UTC normalises impossible dates, so check that the date round-trips.
    if (fmt(parse(date)) !== date) throw new Error(`Expected a valid calendar date, got ${date}.`);
  }
  const e = end || today();
  const s = start || addDays(e, -(defaultDays - 1));
  if (daysBetween(s, e) < 0) throw new Error("start_date must not be after end_date.");
  if (daysBetween(s, e) + 1 > maxDays) throw new Error(`The range can be at most ${maxDays} days.`);
  return [s, e];
}

/** Local midnight of a civil date as an RFC 3339 instant (with the zone's offset). */
export function localMidnightIso(d) {
  const midnightAt = (instant) => {
    const tzName = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, timeZoneName: "longOffset" })
      .formatToParts(instant).find((p) => p.type === "timeZoneName").value; // e.g. "GMT+01:00"
    return `${d}T00:00:00${tzName === "GMT" ? "+00:00" : tzName.replace("GMT", "")}`;
  };
  // Noon's offset gets within an hour of midnight; look again there in case the clocks change that day.
  return midnightAt(new Date(midnightAt(new Date(parse(d) + 12 * 3600_000))));
}
