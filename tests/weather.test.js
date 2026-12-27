import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settle } from "node:timers/promises";
import { createWeather } from "../server/weather.js";

const minute = 60000;
const midnight = Date.parse("2026-12-27T00:00:00+09:00");
function model(time = midnight) {
  return {
    current: {
      time: time / 1000,
      temperature_2m: -2.8,
      apparent_temperature: -7.1,
      weather_code: 71,
      is_day: 0,
    },
    daily: {
      time: [time / 1000],
      temperature_2m_max: [1.2],
      temperature_2m_min: [-5.2],
      sunrise: [time / 1000 + 27000],
      sunset: [time / 1000 + 63000],
    },
  };
}
const ok = (value) => ({ ok: true, json: async () => value });

test("one non-blocking Gangnam request, no device context, rounded fields and ten-minute cache", async () => {
  let now = midnight,
    finish;
  const calls = [];
  const read = createWeather(
    (url, options) => {
      calls.push({ url, options });
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    () => now,
  );
  for (let i = 0; i < 10; i++) assert.deepEqual(read(), { status: "loading" });
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(
    url.origin + url.pathname,
    "https://api.open-meteo.com/v1/forecast",
  );
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    latitude: "37.5173",
    longitude: "127.0475",
    timezone: "Asia/Seoul",
    current: "temperature_2m,apparent_temperature,weather_code,is_day,relative_humidity_2m,wind_speed_10m",
    hourly: "temperature_2m,weather_code,precipitation_probability",
    wind_speed_unit: "ms",
    daily: "temperature_2m_max,temperature_2m_min,sunrise,sunset",
    timeformat: "unixtime",
    forecast_days: "2",
  });
  assert.deepEqual(Object.keys(calls[0].options).sort(), [
    "credentials",
    "redirect",
    "signal",
  ]);
  assert.equal(calls[0].options.credentials, "omit");
  assert.equal(calls[0].options.redirect, "error");
  finish(ok(model()));
  await settle();
  now += 9 * minute;
  assert.deepEqual(read(), {
    status: "current",
    at: midnight,
    degrees: -3,
    feels: -7,
    high: 1,
    low: -5,
    code: 71,
    day: false,
    sunrise: midnight + 27000000,
    sunset: midnight + 63000000,
  });
  assert.equal(calls.length, 1);
  now += minute;
  read();
  assert.equal(calls.length, 2);
  finish(ok(model(now)));
  await settle();
  assert.equal(read().at, now);
});

function hourlyWeather() {
  const data = model();
  Object.assign(data.current, { relative_humidity_2m: 0, wind_speed_10m: 2.45 });
  data.hourly = {
    time: Array.from({length:48}, (_,i) => midnight / 1000 + i * 3600),
    temperature_2m: Array.from({length:48}, (_,i) => i - 10),
    weather_code: Array(48).fill(0),
    precipitation_probability: Array(48).fill(0),
  };
  return data;
}

test("KST two-day forecast groups 06/12/18 by timestamp with ranges, peak chance and showers", async () => {
  const data = hourlyWeather(), h = data.hourly;
  h.weather_code[11] = 80;
  h.precipitation_probability[6] = 70;
  h.precipitation_probability[11] = 40;
  h.weather_code[12] = 1;
  h.weather_code[47] = 95;
  const read = createWeather(async () => ok(data), () => midnight);
  read();
  await settle();
  const w = read();
  assert.equal(w.humidity, 0);
  assert.equal(w.wind, 2.5);
  assert.equal(w.forecast.length, 2);
  assert.deepEqual(w.forecast[0], {at:midnight, periods:[
    {low:-4,high:1,code:80,rain:70}, {low:2,high:7,code:0,rain:0}, {low:8,high:13,code:0,rain:0}
  ]});
  assert.equal(w.forecast[1].at, midnight + 86400000);
  assert.deepEqual(w.forecast[1].periods[2], {low:32,high:37,code:95,rain:0});
});

test("missing hours and invalid optional details never turn into a false zero or a different day", async () => {
  const data = hourlyWeather(), h = data.hourly;
  Object.assign(data.current, { relative_humidity_2m: null, wind_speed_10m: -1 });
  h.time[7] = h.time[6];
  h.temperature_2m[13] = null;
  h.precipitation_probability[18] = 110;
  h.weather_code[31] = null;
  h.time.length = 43;
  const read = createWeather(async () => ok(data), () => midnight);
  read();
  await settle();
  const w = read();
  assert.equal(w.status, "current");
  assert.equal(w.humidity, undefined);
  assert.equal(w.wind, undefined);
  assert.deepEqual(w.forecast[0].periods, [null,null,{low:8,high:13,code:0}]);
  assert.deepEqual(w.forecast[1].periods, [null,{low:26,high:31,code:0,rain:0},null]);
});

test("failed refresh retains a marked reading, backs off and expires at one hour", async () => {
  let now = midnight,
    calls = 0;
  const read = createWeather(
    async () => {
      calls++;
      if (calls === 1 || calls === 5) return ok(model(now));
      if (calls === 2) return { ok: false };
      throw new Error("offline");
    },
    () => now,
  );
  read();
  await settle();
  now += 10 * minute;
  read();
  await settle();
  assert.equal(read().status, "stale");
  assert.equal(calls, 2);
  now += minute;
  assert.equal(read().at, midnight);
  await settle();
  assert.equal(calls, 3);
  now = midnight + 60 * minute;
  assert.deepEqual(read(), { status: "unavailable" });
  await settle();
  now += minute;
  read();
  await settle();
  assert.equal(read().status, "current");
});

test("KST midnight triggers refresh, daily values from another day are not mixed in", async () => {
  let now = midnight - minute;
  const read = createWeather(
    async () => {
      const data = model(now);
      data.daily.time = [(midnight - 86400000) / 1000];
      return ok(data);
    },
    () => now,
  );
  read();
  await settle();
  assert.equal(read().high, 1);
  now = midnight;
  assert.equal(read().status, "stale");
  await settle();
  assert.equal(read().at, now);
  assert.equal(read().high, undefined);
  assert.equal(read().sunrise, undefined);
});

test("invalid temperature, time or weather code cannot appear as a valid reading", async () => {
  for (const invalid of [
    { temperature_2m: null },
    { weather_code: 100 },
    { is_day: 2 },
    { time: midnight / 1000 - 1900 },
    { time: midnight / 1000 + 360 },
  ]) {
    const data = model();
    Object.assign(data.current, invalid);
    const read = createWeather(
      async () => ok(data),
      () => midnight,
    );
    read();
    await settle();
    assert.deepEqual(read(), { status: "unavailable" });
  }
});
