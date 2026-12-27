// Shared ES5 logic for the installed TV app, its browser preview and the parent dashboard.
var Services = (function () {
  'use strict';
  var names = { youtube: 'YouTube', netflix: '넷플릭스', coupang: '쿠팡플레이', plex: 'Plex' };
  var c2Id = 'com.private.onair.c2', c2Label = '48C2 테스트';
  // On the monitor a localized title alone is never permission to control an app.
  function c2Kind(id) {
    if (typeof id !== 'string') return '';
    if (/^(youtube\.leanback(\.v4)?|com\.webos\.app\.youtube)$/.test(id)) return 'youtube';
    if (/^(netflix|netflix\.app|com\.netflix\.app|com\.webos\.app\.netflix)$/.test(id)) return 'netflix';
    if (/^(com\.coupang\.)?coupang[.-]?play$|^com\.coupang\.play$/.test(id)) return 'coupang';
    if (/^(plex|com\.plexapp\.plex|com\.plexapp\.webos|com\.plex\.webos)$/.test(id)) return 'plex';
    return '';
  }
  function kind(item, youtubeId) {
    if (!item || !item.id) return '';
    var id = String(item.id).toLowerCase(),
      rawName = String(item.name || ''),
      title = rawName.toLowerCase().replace(/[\s.-]/g, '');
    if (
      item.id === youtubeId ||
      /^(youtube\.leanback(\.v4)?|com\.webos\.app\.youtube)$/.test(id) ||
      /^(youtube|유튜브)$/.test(title)
    )
      return 'youtube';
    if (/^(netflix|넷플릭스)$/.test(title) || /(^|\.)netflix(\.app)?$/.test(id)) return 'netflix';
    if (
      /^(coupangplay|쿠팡플레이)$/.test(title) ||
      /(^|\.)coupang[.-]?play(\.|$)/.test(id) ||
      id === 'demo.coupang'
    )
      return 'coupang';
    if (
      /^(plex|플렉스)$/.test(title) ||
      /^plex[: ]/i.test(rawName) ||
      /^(plex|demo\.plex|com\.plexapp\.[\w.-]+|com\.plex\.[\w.-]+)$/.test(id)
    )
      return 'plex';
    return '';
  }
  function isProtectedId(id) {
    if (!id) return false;
    var low = String(id).toLowerCase();
    return (
      low === 'com.webos.app.home' ||
      low === 'com.palmdts.devmode' || low === 'com.webos.app.devmode' ||
      low === 'com.private.onair' ||
      low === c2Id ||
      /^com\.webos\.app\.(hdmi|externalinput)/.test(low) ||
      /^hdmi/.test(low) ||
      /^com\.(webos|palm)\.app\.(settings|notification|connection|softwareupdate|firstuse|screensaver)/.test(
        low
      )
    );
  }
  function targetOf(item, youtubeId) {
    if (!item) return '';
    if (typeof item === 'string') {
      if (item === 'nas' || item === 'youtube' || item === 'netflix' || item === 'coupang' || item === 'plex')
        return item;
      if (item.indexOf('app:') === 0 || item.indexOf('web:') === 0) return item;
      return '';
    }
    if (item.url) return 'web:' + item.url;
    if (item.id === 'nas') return 'nas';
    if (isProtectedId(item.id)) return '';
    var k = kind(item, youtubeId);
    if (k) return k;
    return item.id ? 'app:' + item.id : '';
  }
  function labelOf(key, fallback) {
    if (names[key]) return names[key];
    if (key === 'nas') return 'My Video';
    return fallback || key || '앱';
  }
  function rows(apps, favorites, youtubeId) {
    var main = [],
      more = [],
      seen = {};
    function add(item) {
      if (!item || item.id === 'com.private.onair') return;
      var key = kind(item, youtubeId);
      if (!key) more.push(item);
      else if (!seen[key]) {
        seen[key] = true;
        main.push({ key: key, name: names[key], id: item.id });
      }
    }
    (favorites || []).forEach(function (f) {
      add(
        (apps || []).filter(function (a) {
          return a.id === f.id;
        })[0]
      );
    });
    Object.keys(names).forEach(function (key) {
      if (seen[key]) return;
      var item = (apps || []).filter(function (a) {
        return kind(a, youtubeId) === key;
      })[0];
      if (item) add(item);
      else main.push({ key: key, name: names[key], id: '' });
    });
    return { main: main, more: more };
  }
  return { kind: kind, rows: rows, isProtectedId: isProtectedId, targetOf: targetOf, labelOf: labelOf,
    c2Id: c2Id, c2Label: c2Label, c2Kind: c2Kind };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Services;
