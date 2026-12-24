(function () {
  const url = new URL(window.location.href);
  // Strava can replay query parameters from its server-rendered router state.
  const marker = '?stravaHeatmap=1';
  if (!url.hash.endsWith(marker)) return;
  const period = url.pathname.match(/^\/maps\/(global|weekly|personal)-heatmap\/?$/)?.[1];
  if (!period || !url.searchParams.get('sport')) return;

  url.hash = url.hash.slice(1, -marker.length);
  window.history.replaceState(window.history.state, '', url.href);

  const prefix = { global: 'g', weekly: 'w', personal: 'p' }[period];
  const fields = ['sport', `${prefix}Opacity`];
  if (period !== 'weekly') fields.push(`${prefix}Color`);
  if (period === 'personal') fields.push('pHidden', 'pPrivate', 'pCommutes', 'pDate');

  const storage = window.localStorage;
  const getItem = Storage.prototype.getItem;

  // Strava's enabled heatmaps come from saved preferences, not URL flags.
  // Override only this tab's first read, not shared storage across opening tabs.
  Storage.prototype.getItem = function (key) {
    if (this !== storage || key !== 'maps.savedParams') return getItem.call(this, key);
    Storage.prototype.getItem = getItem;
    const raw = getItem.call(this, key);
    let saved = {};
    if (raw !== null) {
      try {
        saved = JSON.parse(raw);
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
          throw new Error('Expected saved map preferences to be an object.');
        }
      } catch (error) {
        console.warn('[StravaHeatmapExt] Invalid saved Strava map preferences; applying the requested heatmap.', error);
        saved = {};
      }
    }

    for (const field of fields) {
      if (url.searchParams.has(field)) saved[field] = url.searchParams.get(field);
      else delete saved[field];
    }
    for (const [type, field] of Object.entries({
      global: 'gEnabled', weekly: 'wEnabled', personal: 'pEnabled', night: 'nEnabled',
    })) {
      saved[field] = String(type === period);
    }
    return JSON.stringify(saved);
  };
})();
