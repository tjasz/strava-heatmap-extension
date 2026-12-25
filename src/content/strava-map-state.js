(function () {
  const url = new URL(window.location.href);
  // Strava can replay query parameters from its server-rendered router state.
  const marker = '?stravaHeatmap=1';
  if (!url.hash.endsWith(marker)) return;
  if (!/^\/maps\/(?:global|weekly|personal)-heatmap(?:\/(?:global|weekly|personal)-heatmap)*\/?$/.test(url.pathname) ||
      !url.searchParams.get('sport')) return;
  const periods = url.pathname.split('/').slice(2).filter(Boolean)
    .map((part) => part.replace('-heatmap', ''));

  url.hash = url.hash.slice(1, -marker.length);
  window.history.replaceState(window.history.state, '', url.href);

  const fields = ['sport'];
  for (const period of periods) {
    const prefix = { global: 'g', weekly: 'w', personal: 'p' }[period];
    fields.push(`${prefix}Opacity`);
    if (period !== 'weekly') fields.push(`${prefix}Color`);
    if (period === 'personal') fields.push('pHidden', 'pPrivate', 'pCommutes', 'pDate');
  }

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
      saved[field] = String(periods.includes(type));
    }
    return JSON.stringify(saved);
  };
})();
