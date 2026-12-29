import { formatSleep, dailyDate, clean, payload, num, round } from "./format.js";

// Google sets mainSleep on the principal sleep session and omits it for naps.
export const isMainNight = (night) => night.main_sleep === true && typeof night.asleep_min === "number";

export function createHealthQueries(client) {
  const byDate = (a, b) => (a.date < b.date ? -1 : 1);

  async function sleepData(start, end, timeline = false) {
    const points = await client.listPoints("sleep", "sleep", start, end, { pageSize: 25 });
    return points.map((point) => formatSleep(point, { timeline })).sort((a, b) => (a.end < b.end ? -1 : 1));
  }

  async function hrvData(start, end) {
    const points = await client.listPoints("daily-heart-rate-variability", "daily", start, end);
    return points.map((point) => {
      const value = payload(point, "dailyHeartRateVariability");
      return {
        date: dailyDate(value),
        rmssd_ms: round(num(value.averageHeartRateVariabilityMilliseconds), 1),
        deep_sleep_rmssd_ms: round(num(value.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds), 1),
        non_rem_hr_bpm: num(value.nonRemHeartRateBeatsPerMinute),
        entropy: round(num(value.entropy), 2),
      };
    }).sort(byDate);
  }

  async function rhrData(start, end) {
    const points = await client.listPoints("daily-resting-heart-rate", "daily", start, end);
    return points.map((point) => {
      const value = payload(point, "dailyRestingHeartRate");
      return { date: dailyDate(value), resting_hr_bpm: num(value.beatsPerMinute), method: value.dailyRestingHeartRateMetadata?.calculationMethod };
    }).sort(byDate);
  }

  async function spo2Data(start, end) {
    const points = await client.listPoints("daily-oxygen-saturation", "daily", start, end);
    return points.map((point) => {
      const value = payload(point, "dailyOxygenSaturation");
      return {
        date: dailyDate(value),
        spo2_avg_pct: round(num(value.averagePercentage), 1),
        spo2_low_pct: round(num(value.lowerBoundPercentage), 1),
        spo2_high_pct: round(num(value.upperBoundPercentage), 1),
      };
    }).sort(byDate);
  }

  async function breathingData(start, end) {
    const points = await client.listPoints("daily-respiratory-rate", "daily", start, end);
    return points.map((point) => clean(payload(point, "dailyRespiratoryRate"))).sort(byDate);
  }

  return { sleepData, hrvData, rhrData, spo2Data, breathingData };
}
