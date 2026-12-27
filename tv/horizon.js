// Local artwork and the Seoul wall clock are independent of the viewing-time clock.
var Horizon = (function () {
  "use strict";
  function el(id) {
    return document.getElementById(id);
  }
  var body = document.body,
    wall = el("panorama"),
    minute = 60000;
  var sample,
    rendered,
    app = "",
    city = "",
    wanted = "",
    pending,
    idle,
    retire;

  function seoul(ms) {
    return new Date(ms + 9 * 3600000);
  }
  function hhmm(date) {
    return (
      ("0" + date.getUTCHours()).slice(-2) +
      ":" +
      ("0" + date.getUTCMinutes()).slice(-2)
    );
  }
  function temperature(n) {
    return String(n).replace("-", "−") + "°";
  }
  function forecast(w, day) {
    var code = w.code;
    if (code >= 95) return ["rain", "CloudLightning", "뇌우"];
    if (code >= 85 || (code >= 71 && code <= 77))
      return ["snow", "CloudSnow", "눈"];
    if (code >= 80) return ["rain", "CloudRain", "소나기"];
    if (code >= 61) return ["rain", "CloudRain", "비"];
    if (code >= 51) return ["rain", "CloudDrizzle", "이슬비"];
    if (code >= 45) return ["cloud", "CloudFog", "안개"];
    if (code === 3) return ["cloud", "Cloudy", "흐림"];
    if (code === 2)
      return ["cloud", day ? "CloudSun" : "CloudMoon", "구름 많음"];
    return ["", day ? "Sun" : "MoonStar", code === 1 ? "대체로 맑음" : "맑음"];
  }

  // Keep the last decoded frame until the requested one is ready. A late image
  // from a previous remote keypress must never replace the current selection.
  function paint(key) {
    if (wanted === key) return;
    wanted = key;
    if (pending) pending.onload = pending.onerror = null;
    pending = null;
    if (key === body.getAttribute("data-scene")) return;
    var frame = new Image();
    pending = frame;
    frame.alt = "";
    frame.className = "scene-" + key;
    frame.onload = function () {
      if (pending !== frame) return;
      pending = null;
      clearTimeout(retire);
      while (wall.childNodes.length > 1) wall.removeChild(wall.firstChild);
      wall.appendChild(frame);
      body.setAttribute("data-scene", key);
      retire = setTimeout(function () {
        if (wall.firstChild !== frame) wall.removeChild(wall.firstChild);
      }, 440);
    };
    frame.onerror = function () {
      if (pending !== frame) return;
      pending = null;
      // Never pair another app's artwork with this title if an asset is missing.
      if (key !== city) paint(city);
      else {
        clearTimeout(retire);
        wall.textContent = "";
        body.removeAttribute("data-scene");
      }
    };
    frame.src = "scenes/" + key + ".png";
  }
  function select(key) {
    clearTimeout(idle);
    app = key || "";
    body.setAttribute("data-theme", app || "ambient");
    if (app)
      idle = setTimeout(function () {
        select("");
      }, 45000);
    paint(app || city);
  }
  function numeric(n) {
    return typeof n === "number" && isFinite(n);
  }
  function cell(p, position, active) {
    var cls = ' class="forecast-cell' + (active ? ' current-block' : '') + '"';
    if (!p || !numeric(p.low) || !numeric(p.high) || p.high < p.low || !numeric(p.code))
      return '<div' + cls + '><span class="no-data">정보 없음</span></div>';
    var sky = forecast(p, position < 2);
    var chance = numeric(p.rain) && p.rain >= 0 && p.rain <= 100 ? p.rain + "%" : "—";
    return '<div' + cls + '><div class="period-icon ' + sky[1] + '">' + tvIcons[sky[1]] +
      '<span>' + sky[2] + '</span></div><div class="period-data"><b>' +
      (p.low === p.high ? temperature(p.high) : temperature(p.low) + ' ~ ' + temperature(p.high)) +
      '</b><span aria-label="최대 강수확률">' + (tvIcons.Droplet || "") + chance + '</span></div></div>';
  }
  function outlookMarkup(w, now) {
    if (!w || !Array.isArray(w.forecast)) return "";
    var clock = seoul(now), hour = clock.getUTCHours();
    var midnight = Date.UTC(clock.getUTCFullYear(),clock.getUTCMonth(),clock.getUTCDate()) - 9*3600000;
    var rows = "";
    for (var i = 0; i < 2; i++) {
      var at = midnight + i*86400000, item = null;
      for (var j = 0; j < w.forecast.length; j++) {
        var entry = w.forecast[j];
        if (entry && entry.at === at && Array.isArray(entry.periods)) item = entry;
      }
      if (!item) continue;
      var d = seoul(at);
      rows += '<div class="forecast-row"><div class="forecast-day"><b>' + (i ? "내일" : "오늘") +
        '</b><small>' + (d.getUTCMonth()+1) + '.' + d.getUTCDate() + ' ' +
        "일월화수목금토".charAt(d.getUTCDay()) + '</small></div>';
      for (var n = 0; n < 3; n++)
        rows += cell(item.periods[n],n,!i && hour >= (n+1)*6 && hour < (n+2)*6);
      rows += '</div>';
    }
    return rows ? '<div class="outlook"><div class="forecast-head"><b>최대 강수확률</b>' +
      '<span>오전 <small>06–12</small></span><span>오후 <small>12–18</small></span>' +
      '<span>밤 <small>18–24</small></span></div>' + rows + '</div>' : "";
  }
  function renderWeather(w, day, today, stale, now) {
    var status = sample && sample.status;
    var outlook = w ? forecast(w, day) : ["", "CloudOff", ""];
    var icon = tvIcons[outlook[1]];
    var loading = status === "loading" && !sample.at;
    var details = "",
      credit = "",
      label = "";
    if (w) {
      label = outlook[2];
      if (typeof w.feels === "number")
        details += "체감 " + temperature(w.feels);
      if (today && typeof w.high === "number" && typeof w.low === "number")
        details +=
          '<span aria-label="최고">' +
          tvIcons.ArrowUp +
          temperature(w.high) +
          '</span><span aria-label="최저">' +
          tvIcons.ArrowDown +
          temperature(w.low) +
          "</span>";
      credit =
        (stale ? "이전 정보 · " : "") +
        hhmm(seoul(w.at)) +
        " 기준 · Open-Meteo";
    } else {
      details = loading ? "날씨 확인 중" : "날씨 정보 없음";
    }
    var reading = w ? temperature(w.degrees) : "";
    var extra = "";
    if (w && numeric(w.humidity)) extra += '<span>' + (tvIcons.Droplet || "") + '습도 ' + w.humidity + '%</span>';
    if (w && numeric(w.wind)) extra += '<span>' + (tvIcons.Wind || "") + '바람 ' + w.wind + ' m/s</span>';
    var solar = "";
    if (today && numeric(w.sunrise) && numeric(w.sunset))
      solar = '<span>' + (tvIcons.Sunrise || "") + '일출 ' + hhmm(seoul(w.sunrise)) + '</span><span>' +
        (tvIcons.Sunset || "") + '일몰 ' + hhmm(seoul(w.sunset)) + '</span>';
    var panel = outlookMarkup(w, now);
    el("outlook").innerHTML = panel;
    el("weather").innerHTML =
      '<div class="reading ' +
      outlook[1] + (w && w.degrees <= -10 ? " below-ten" : "") +
      '">' +
      icon +
      reading +
      '<div class="location"><b>' +
      tvIcons.MapPin +
      "강남구</b>" +
      label +
      "</div></div>" +
      '<div class="details">' +
      details +
      "</div>" +
      (extra ? '<div class="conditions">' + extra + '</div>' : "") +
      (solar ? '<div class="conditions solar">' + solar + '</div>' : "") +
      "<small>" +
      credit +
      "</small>";
    el("summary").innerHTML = w
      ? icon + (stale ? "이전 " : "") + "강남구 " + reading
      : "";
    return outlook[0];
  }
  function update(weather) {
    if (arguments.length) sample = weather;
    var now = Date.now(),
      d = seoul(now),
      hour = d.getUTCHours();
    var key = Math.floor(now / minute) + JSON.stringify(sample || {});
    if (key === rendered) return;
    rendered = key;
    var date =
      d.getUTCMonth() +
      1 +
      "월 " +
      d.getUTCDate() +
      "일 " +
      "일월화수목금토".charAt(d.getUTCDay()) +
      "요일";
    el("date").textContent = el("homeDate").textContent = date;
    el("now").textContent = el("homeTime").textContent = hhmm(d);
    var w =
      sample &&
      (sample.status === "current" || sample.status === "stale") &&
      now - sample.at < 60 * minute &&
      sample.at <= now + 5 * minute &&
      typeof sample.degrees === "number" &&
      typeof sample.code === "number"
        ? sample
        : null;
    var today = w && d.getUTCDate() === seoul(w.at).getUTCDate();
    var stale =
      w && (!today || w.status === "stale" || now - w.at > 30 * minute);
    var solar = today && w.sunrise && w.sunset;
    var day = solar
      ? now >= w.sunrise && now < w.sunset
      : w
        ? w.day
        : hour >= 7 && hour < 18;
    var twilight = solar
      ? Math.min(Math.abs(now - w.sunrise), Math.abs(now - w.sunset)) <
        35 * minute
      : !w && (hour === 6 || hour === 18);
    var sky = renderWeather(w, day, today, stale, now);
    city = sky || (twilight ? "twilight" : day ? "day" : "night");
    body.setAttribute("data-dark-sky", sky && !day ? "yes" : "no");
    if (!app && body.className === "home") paint(city);
  }
  function tick() {
    update();
    setTimeout(tick, minute - (Date.now() % minute) + 50);
  }
  tick();
  return {
    update: update,
    select: select,
    back: function () {
      if (!app) return false;
      select("");
      return true;
    },
  };
})();
