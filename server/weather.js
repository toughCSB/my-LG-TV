// One shared request for the public Gangnam-gu Office grid point. Never send TV or account data.
const url = new URL("https://api.open-meteo.com/v1/forecast");
url.search = new URLSearchParams({
  latitude: "37.5173",
  longitude: "127.0475",
  current: "temperature_2m,apparent_temperature,weather_code,is_day,relative_humidity_2m,wind_speed_10m",
  hourly: "temperature_2m,weather_code,precipitation_probability",
  wind_speed_unit: "ms",
  daily: "temperature_2m_max,temperature_2m_min,sunrise,sunset",
  timezone: "Asia/Seoul",
  forecast_days: "2",
  timeformat: "unixtime",
});
const minute = 60000;
const kstDay = (ms) => Math.floor((ms + 9 * 3600000) / 86400000);
const degrees = (n) => Number.isFinite(n) && n >= -90 && n <= 70;

const percent = (n) => Number.isFinite(n) && n >= 0 && n <= 100;
const hour = 3600000;

// A shower must not disappear behind five clear hours. For dry periods use
// the most frequent condition. The percentage is the peak hourly probability.
function period(h, index, start) {
  const temperatures = [], chances = [], counts = new Map();
  for (let n = 0; n < 6; n++) {
    const i = index + n;
    if (h.time[i] * 1000 !== start + n * hour) return null;
    const temp = h.temperature_2m?.[i], code = h.weather_code?.[i];
    if (!degrees(temp) || !Number.isInteger(code) || code < 0 || code > 99) return null;
    temperatures.push(temp);
    counts.set(code, (counts.get(code) || 0) + 1);
    const chance = h.precipitation_probability?.[i];
    if (percent(chance)) chances.push(chance);
  }
  const priority = (code) => code >= 95 ? 3 : code >= 51 ? 2 : code >= 45 ? 1 : 0;
  const [code] = [...counts.keys()].sort((a, b) =>
    priority(b) - priority(a) || counts.get(b) - counts.get(a) || b - a);
  const result = { code, low: Math.round(Math.min(...temperatures)), high: Math.round(Math.max(...temperatures)) };
  if (chances.length === 6) result.rain = Math.round(Math.max(...chances));
  return result;
}

function forecast(h, at) {
  if (!Array.isArray(h?.time)) return [];
  const midnight = kstDay(at) * 86400000 - 9 * hour;
  return [midnight, midnight + 86400000].map((date) => ({
    at: date,
    periods: [6, 12, 18].map((offset) => {
      const start = date + offset * hour;
      const index = h.time.indexOf(start / 1000);
      return index < 0 ? null : period(h, index, start);
    }),
  })).filter((day) => day.periods.some(Boolean));
}

function normalize({ current: c, daily: d, hourly: h }, now) {
  const at = c?.time * 1000;
  if (
    !Number.isFinite(at) ||
    at > now + 5 * minute ||
    now - at > 30 * minute ||
    !degrees(c.temperature_2m) ||
    !Number.isInteger(c.weather_code) ||
    c.weather_code < 0 ||
    c.weather_code > 99 ||
    ![0, 1].includes(c.is_day)
  )
    throw new Error("Invalid current weather");
  const weather = {
    at,
    degrees: Math.round(c.temperature_2m),
    code: c.weather_code,
    day: c.is_day === 1,
  };
  if (degrees(c.apparent_temperature))
    weather.feels = Math.round(c.apparent_temperature);
  if (percent(c.relative_humidity_2m)) weather.humidity = Math.round(c.relative_humidity_2m);
  if (Number.isFinite(c.wind_speed_10m) && c.wind_speed_10m >= 0 && c.wind_speed_10m <= 120)
    weather.wind = Math.round(c.wind_speed_10m * 10) / 10;
  const days = forecast(h, at);
  if (days.length) weather.forecast = days;
  if (kstDay(d?.time?.[0] * 1000) === kstDay(at)) {
    const low = d.temperature_2m_min?.[0],
      high = d.temperature_2m_max?.[0];
    if (degrees(low) && degrees(high) && low <= high) {
      weather.low = Math.round(low);
      weather.high = Math.round(high);
    }
    const sunrise = d.sunrise?.[0] * 1000,
      sunset = d.sunset?.[0] * 1000;
    if (
      kstDay(sunrise) === kstDay(at) &&
      kstDay(sunset) === kstDay(at) &&
      sunrise < sunset
    ) {
      weather.sunrise = sunrise;
      weather.sunset = sunset;
    }
  }
  return weather;
}

// Refresh on demand in the background. State polling and approval never await the provider.
export function createWeather(request = fetch, now = Date.now) {
  let sample,
    failed = false,
    loading = false,
    next = 0;
  async function refresh() {
    loading = true;
    try {
      const response = await request(url.href, {
        signal: AbortSignal.timeout(5000),
        redirect: "error",
        credentials: "omit",
      });
      if (!response.ok) throw new Error("Weather unavailable");
      sample = normalize(await response.json(), now());
      failed = false;
    } catch {
      failed = true;
    } finally {
      const t = now();
      const midnight = (kstDay(t) + 1) * 86400000 - 9 * 3600000;
      next = Math.min(midnight, t + (failed ? 1 : 10) * minute);
      loading = false;
    }
  }
  return function read() {
    const t = now();
    if (!loading && t >= next) void refresh();
    if (!sample || t - sample.at >= 60 * minute || sample.at > t + 5 * minute)
      return { status: failed ? "unavailable" : "loading" };
    const stale =
      failed || t - sample.at > 30 * minute || kstDay(t) !== kstDay(sample.at);
    return { ...sample, status: stale ? "stale" : "current" };
  };
}
