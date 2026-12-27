import assert from "node:assert/strict";

export async function testHome(page, url, setWeather) {
  const midnight = Date.parse("2026-12-27T00:00:00+09:00");
  const at = midnight + 6 * 3600000;
  const clear = {
    status: "current",
    at,
    degrees: -3,
    code: 0,
    day: false,
    feels: -6,
    low: -5,
    high: 2,
    sunrise: at + 3600000,
    sunset: at + 11 * 3600000,
  };
  const scene = async (key) => {
    await page
      .locator('body[data-scene="' + key + '"] #panorama img:last-child')
      .waitFor();
    assert.equal(
      await page.locator("#panorama img:last-child").getAttribute("src"),
      "scenes/" + key + ".png",
    );
  };
  const ops = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/")) ops.push(req.url().split("/").pop());
  });
  const forecast = [0, 1].map(i => ({
    at: midnight + i * 86400000,
    periods: [0, 1, 2].map(j => ({code: [1, 61, 71][j], low:-18, high:-11, rain:i ? 100 : 0})),
  }));
  setWeather({ ...clear, humidity: 100, wind: 10.3, forecast });
  await page.clock.install({ time: new Date(at) });
  await page.goto(url + "/tv/");
  await scene("night");
  assert.equal(await page.locator("#homeTime").innerText(), "06:00");
  assert.equal(await page.locator("#homeDate").innerText(), "12월 27일 일요일");
  assert.equal(await page.locator("#summary").isVisible(), false);
  assert.match(await page.locator("#weather").innerText(), /−3°/);
  assert.match(await page.locator("#weather").innerText(), /습도 100%/);
  assert.match(await page.locator("#weather").innerText(), /바람 10.3 m\/s/);
  assert.equal(await page.locator(".forecast-cell").count(), 6);
  assert.match(await page.locator(".forecast-row").last().innerText(), /내일[\s\S]*100%/);
  assert.match(await page.locator(".current-block").innerText(), /대체로 맑음/);
  assert.equal(await page.locator(".channel.coupang").getAttribute("aria-label"), "쿠팡플레이");
  assert.equal(await page.locator(".channel.coupang img").getAttribute("alt"), "쿠팡플레이");
  assert.equal(await page.locator(".channel.coupang img").getAttribute("src"), "art/coupang.webp");
  assert.ok(await page.locator(".period-data").evaluateAll(els=>els.every(el=>el.scrollWidth<=el.clientWidth+1)));
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollHeight),
    1080,
  );
  await page.clock.fastForward(26 * 60000);
  await scene("twilight");
  await page.clock.fastForward(72 * 60000);
  await scene("day");
  assert.match(await page.locator("#weather").innerText(), /날씨 정보 없음/);
  assert.equal(await page.locator(".forecast-cell").count(), 0);
  const current = { ...clear, day: true, at: at + 98 * 60000 };
  for (const [code, key] of [
    [3, "cloud"],
    [61, "rain"],
    [73, "snow"],
  ]) {
    setWeather({ ...current, code });
    await page.clock.fastForward(2600);
    await scene(key);
    assert.equal(
      await page.locator(".channel:focus").getAttribute("data-v"),
      "youtube",
    );
  }
  await page.locator(".channel.youtube").hover();
  await scene("youtube");
  for (const key of ["netflix", "coupang", "plex", "nas"]) {
    await page.keyboard.press("ArrowRight");
    await scene(key);
    assert.ok(await page.locator("#summary").isVisible());
  }
  setWeather({ ...current, code: 95, status: "stale" });
  await page.clock.fastForward(2600);
  await page.locator("#summary").filter({ hasText: /이전/ }).waitFor();
  await scene("nas");
  await page.keyboard.press("Escape");
  await scene("rain");
  assert.match(await page.locator("#weather").innerText(), /뇌우/);
  assert.equal(await page.locator(".forecast-cell").count(), 0);
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowLeft");
  await scene("youtube");
  await page.clock.fastForward(46000);
  await scene("rain");
  assert.equal(
    await page.locator(".channel:focus").getAttribute("data-v"),
    "youtube",
  );
  assert.deepEqual(
    ops.filter((op) => !["demo", "account", "state"].includes(op)),
    [],
  );
  await page.locator(".channel.youtube").click();
  await scene("youtube");
  assert.ok(!ops.includes('request'), 'a demo request is already pending');
  assert.equal(ops.includes("remote"), false);
  // A failed midnight refresh must never label yesterday's forecast as today.
  await page.evaluate((days) => {
    const now = Date.now;
    const midnight = days[1].at;
    Date.now = () => midnight + 60000;
    try {
      Horizon.update({ at: midnight - 60000, status:"stale", code:0, degrees:1, forecast:days });
    } finally { Date.now = now; }
  }, forecast);
  assert.equal(await page.locator(".forecast-row").count(), 1);
  assert.match(await page.locator(".forecast-row").innerText(), /오늘[\s\S]*12\.28[\s\S]*100%/);
  assert.equal(await page.locator(".current-block").count(), 0);
  await page.close();
  setWeather(undefined);
  console.log(
    "TV 서울 시각, 날씨 6종, 앱 배경 5종, 포커스 유지, 뒤로·자동 복귀 및 미승인 실행 0건 확인",
  );
}
