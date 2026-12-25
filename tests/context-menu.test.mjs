// The icon's context menu (src/background/context-menu.js), on a fake
// `browser`. Run with `npm test`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createBrowser, setGlobals } from './fakes.mjs';
import { formatLayerPresets } from '../src/background/layers.js';

let imports = 0;

// A fresh module for each test: the menu items depend on the manifest's name
async function setup(t, options) {
  const browser = createBrowser(options);
  setGlobals(t, { browser });
  const menu = await import(`../src/background/context-menu.js?test=${imports++}`);
  const errors = [];
  // Only the menu's errors: Node may log its own warnings meanwhile
  t.mock.method(console, 'error', (message, error) => {
    if (message === 'Error creating context menu:') errors.push(error.message);
  });
  return { browser, menu, errors };
}

const visibleItems = (browser) =>
  browser.contextMenus.items.map(({ id, title, type }) => (type === 'separator' ? '---' : `${id}: ${title}`));

test('the icon menu has About, Help, then the Strava account items', async (t) => {
  const { browser, menu, errors } = await setup(t);
  await menu.createContextMenu();
  assert.deepEqual(visibleItems(browser), [
    'openStrava: Open in Strava',
    'about: About this Extension',
    'help: Help',
    '---',
    'account: Log in to Strava',
    'resetCookies: Reset Heatmap Login',
  ]);
  assert.ok(browser.contextMenus.items.every(({ contexts }) => contexts.join() === 'action'));
  assert.deepEqual(errors, []);
});

test('a development build adds Expire Strava Cookies', async (t) => {
  const { browser, menu } = await setup(t, { name: 'Strava Heatmap [DEV]' });
  await menu.createContextMenu();
  assert.equal(visibleItems(browser).at(-1), 'expireCookies: 🤖 Expire Strava Cookies');
});

test('building the menu twice at once creates no duplicate items (#50)', async (t) => {
  const { browser, menu, errors } = await setup(t);
  // onStartup and onInstalled (Chrome update) fire together
  await Promise.all([menu.createContextMenu(), menu.createContextMenu()]);
  assert.deepEqual(errors, []);
  assert.equal(browser.contextMenus.items.length, 6);

  await menu.createContextMenu();
  assert.deepEqual(errors, []);
  assert.equal(browser.contextMenus.items.length, 6);
});

test('the account items follow the login status', async (t) => {
  const { browser, menu } = await setup(t);
  await menu.createContextMenu();
  const item = (id) => browser.contextMenus.items.find((i) => i.id === id);

  await menu.updateContextMenuAuth(true);
  assert.equal(item('account').title, 'Sign out from Strava');
  assert.equal(item('resetCookies').enabled, true);

  await menu.updateContextMenuAuth(false);
  assert.equal(item('account').title, 'Log in to Strava');
  assert.equal(item('resetCookies').enabled, false);
});

test('browsers without context menus (e.g. Firefox Android) can initialize and update authentication', async (t) => {
  const { browser, menu, errors } = await setup(t);
  delete browser.contextMenus;
  await menu.createContextMenu();
  await menu.updateContextMenuAuth(true);
  await menu.updateContextMenuAuth(false);
  assert.deepEqual(errors, []);
  await menu.onContextMenuClicked({ menuItemId: 'account' }, { id: 7 });
  assert.equal(browser.tabs.created[0].url, 'https://www.strava.com/dashboard');
});

test('credential requests finish updating the popup without context menus', async (t) => {
  const { browser } = await setup(t);
  const { requestCredentials } = await import('../src/background/credentials.js');
  delete browser.contextMenus;
  browser.cookies = { get: async () => null };
  browser.storage.local.remove = async (key) => { delete browser.storage.data[key]; };
  browser.declarativeNetRequest = { updateDynamicRules: async () => {} };
  let popup;
  browser.action = {
    setTitle: async () => {}, setIcon: async () => {},
    setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {},
    setPopup: async (value) => {
      await new Promise((resolve) => setImmediate(resolve));
      popup = value.popup;
    },
  };
  for (const authenticated of [false, true]) {
    browser.storage.data.credentials = authenticated ? 'test-cookies' : null;
    popup = undefined;
    assert.equal(await requestCredentials(true), authenticated);
    assert.equal(popup, authenticated ? 'src/popups/settings.html' : '');
  }
});

test('About and Help open their pages, Help for this version', async (t) => {
  const { browser, menu } = await setup(t, { version: '0.17.0' });
  await menu.onContextMenuClicked({ menuItemId: 'about' }, { id: 7 });
  await menu.onContextMenuClicked({ menuItemId: 'help' }, { id: 7 });
  assert.deepEqual(browser.tabs.created, [
    { url: 'src/about/index.html' },
    { url: 'https://github.com/tjasz/strava-heatmap-extension/blob/v0.17.0/README.md' },
  ]);
});

test('logged out, the account item opens the Strava login and returns to the tab', async (t) => {
  const { browser, menu } = await setup(t);
  await menu.onContextMenuClicked({ menuItemId: 'account' }, { id: 7 });
  assert.equal(browser.storage.data.redirect, '/maps/global-heatmap?tabId=7');
  assert.deepEqual(browser.tabs.created, [{ url: 'https://www.strava.com/dashboard', active: true }]);
  assert.equal(browser.notifications.shown.length, 1);
});

test('logged in, the account item opens the Strava logout', async (t) => {
  const { browser, menu } = await setup(t, { storage: { credentials: 'cookies' } });
  await menu.onContextMenuClicked({ menuItemId: 'account' }, { id: 7 });
  assert.deepEqual(browser.tabs.created, [{ url: 'https://www.strava.com/logout?ext=true' }]);
  assert.equal(browser.storage.data.redirect, undefined);
});

test('an unknown item is ignored with a warning', async (t) => {
  const { browser, menu } = await setup(t);
  const warnings = t.mock.method(console, 'warn', () => {});
  await menu.onContextMenuClicked({ menuItemId: 'nothing' }, { id: 7 });
  assert.equal(warnings.mock.callCount(), 1);
  assert.deepEqual(browser.tabs.created, []);
});

test('Open in Strava shares only the map view and matches the editor scale', async (t) => {
  const { browser, menu } = await setup(t);
  const base = 'https://www.strava.com/maps/global-heatmap';
  for (const [url, hash] of [
    ['https://www.openstreetmap.org/edit?way=123#map=18/-12.3/104.5&overlays=x', '#17/-12.3/104.5'],
    ['https://gpx.studio/app?state=private#12.5/51/-4', '#12.5/51/-4'],
    ['https://dev.gpx.studio/fr/app#10/0/0', '#10/0/0'],
    ['https://caltopo.com/map.html#ll=40.62488,-111.67324&z=11&b=mbt', '#10/40.62488/-111.67324'],
    ['https://www.caltopo.com/map.html#ll=0,0&z=1', '#0/0/0'],
    ['https://caltopo.com/m/example', ''],
    ['https://caltopo.com/map.html#ll=40,-111&z=', ''],
    ['https://caltopo.com/map.html#ll=40,&z=11', ''],
    ['https://caltopo.com/map.html#ll=91,-111&z=11', ''],
    ['https://gpx.studio/app#10//0', ''],
    ['https://www.openstreetmap.org/edit#map=10/91/0', ''],
    ['https://example.org/#10/30/40', ''],
    [undefined, ''],
  ]) {
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, { url });
    assert.deepEqual(browser.tabs.created.at(-1), { url: base + hash });
  }
});

test('Open in Strava keeps selected iD activities and palettes in preset order', async (t) => {
  const { browser, menu } = await setup(t, {
    storage: { layers: 'ride:purple;run:sunset;sport_Hike:highcontrast' },
  });
  const url = 'https://www.openstreetmap.org/edit#map=17/41/-74&overlays=strava-heatmap-sport_Hike%2Cother%2Cstrava-heatmap-ride';
  await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, { url });
  const base = 'https://www.strava.com/maps/global-heatmap';
  assert.deepEqual(browser.tabs.created, [
    { url: base + '?sport=RideLike&gColor=purple&gOpacity=100#16/41/-74?stravaHeatmap=1', active: true },
    { url: base + '?sport=Hike&gColor=highcontrast&gOpacity=100#16/41/-74?stravaHeatmap=1', active: false },
  ]);
});

test('Open in Strava uses the current gpx.studio tab and falls back for Blue-Red', async (t) => {
  const { browser, menu } = await setup(t, {
    storage: { layers: 'all:orange;run:bluered' },
  });
  browser.tabs.sendMessage = async (id, message) => {
    assert.equal(id, 8);
    assert.equal(message.type, 'visibleHeatmaps');
    return ['strava-heatmap-run'];
  };
  await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
    id: 8, url: 'https://gpx.studio/app#14/1/2',
  });
  assert.deepEqual(browser.tabs.created, [
    { url: 'https://www.strava.com/maps/global-heatmap?sport=RunLike&gOpacity=100#14/1/2?stravaHeatmap=1', active: true },
  ]);
});

test('Geotab shares query coordinates and selected heatmaps without messaging the tab', async (t) => {
  const { browser, menu } = await setup(t, {
    storage: { layers: formatLayerPresets([
      { activity: 'all', color: 'orange' },
      { activity: 'winter', color: 'blue_dark', period: 'personal' },
      { activity: 'water', color: 'purple', period: 'personal' },
      { activity: 'all', color: 'grayscale', period: 'personal',
        personalFilters: { respect_privacy_zones: true, include_only_me: false, include_commutes: true } },
      { activity: 'ride', color: 'sunset' },
      { activity: 'run', color: 'orange', period: 'weekly' },
    ]) },
  });
  browser.tabs.sendMessage = async () => assert.fail('Geotab state comes from its URL');
  await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
    id: 8,
    url: 'https://tjasz.github.io/geotab/?z=12&ll=47.25535%2C-122.39853&b=mblight&o=relief%2Cstrava-heatmap-winter-personal%2Cstrava-heatmap-water-personal%2Cstrava-heatmap-all-personal%2Cstrava-heatmap-ride',
  });
  const urls = browser.tabs.created.map(({ url }) => new URL(url));
  assert.deepEqual(urls.map((url) => [url.pathname, url.searchParams.get('sport')]), [
    ['/maps/personal-heatmap', 'WinterLike'],
    ['/maps/personal-heatmap', 'WaterLike'],
    ['/maps/personal-heatmap', 'All'],
    ['/maps/global-heatmap', 'RideLike'],
  ]);
  for (const url of urls) {
    assert.equal(url.hash, '#11/47.25535/-122.39853?stravaHeatmap=1');
    for (const key of ['z', 'll', 'b', 'o']) assert.equal(url.searchParams.has(key), false);
  }
  assert.equal(urls[0].searchParams.get('pColor'), 'blue');
  assert.equal(urls[0].searchParams.get('pOpacity'), '100');
  assert.equal(urls[2].searchParams.has('pColor'), false);
  assert.equal(urls[2].searchParams.get('pHidden'), 'false');
  assert.equal(urls[2].searchParams.get('pPrivate'), 'false');
  assert.equal(urls[2].searchParams.get('pCommutes'), 'true');
  assert.equal(urls[2].searchParams.get('pDate'), 'ALL_TIME');
  assert.deepEqual(browser.tabs.created.map(({ active }) => active), [true, false, false, false]);
});

test('BRouter shares its encoded overlay label and map view without route data or tab messaging', async (t) => {
  const { browser, menu } = await setup(t, { storage: { layers: 'all:orange;ride:purple' } });
  browser.tabs.sendMessage = async (id, message) => {
    assert.equal(id, 8);
    assert.equal(message.type, 'stravaMapState');
    return { opacity: 1 };
  };
  await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
    id: 8,
    url: 'https://brouter.de/brouter-web/#map=11/40.6989/-111.8317/standard,%F3%A0%80%A0Strava%20Heatmap%20All%20Sports&profile=shortest&lonlats=1,2;3,4&slide=0&slide-layer=strava-heatmap-ride',
  });
  assert.deepEqual(browser.tabs.created, [
    { url: 'https://www.strava.com/maps/global-heatmap?sport=All&gColor=orange&gOpacity=100#10/40.6989/-111.8317?stravaHeatmap=1', active: true },
  ]);
});

test('BRouter matches Global, Weekly and Personal labels and copies supported filters', async (t) => {
  const { browser, menu } = await setup(t, {
    storage: { layers: formatLayerPresets([
      { activity: 'ride', color: 'purple' },
      { activity: 'all', color: 'blue_dark', period: 'personal', personalFilters: {
        respect_privacy_zones: true, include_only_me: false, include_commutes: true,
        filterByDate: true, filter_start: '2026-01-01', filter_end: '2026-12-24',
      } },
      { activity: 'run', color: 'orange', period: 'weekly' },
      { activity: 'all', color: 'sunset' },
    ]) },
  });
  const labels = ['standard', '\u{E0020}\u{E0020}Strava Heatmap All Sports (Personal)',
    '\u{E0020}\u{E0020}\u{E0020}Strava Heatmap All Foot Sports (Weekly)',
    '\u{E0020}Strava Heatmap All Cycle Sports'];
  await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
    url: `https://brouter.de/brouter-web/#map=12/1/2/${encodeURIComponent(labels.join(','))}&profile=shortest`,
  });
  const urls = browser.tabs.created.map(({ url }) => new URL(url));
  assert.deepEqual(urls.map((url) => [url.pathname, url.searchParams.get('sport')]), [
    ['/maps/global-heatmap', 'RideLike'],
    ['/maps/personal-heatmap', 'All'],
    ['/maps/weekly-heatmap', 'RunLike'],
  ]);
  assert.ok(urls.every((url) => url.hash === '#11/1/2?stravaHeatmap=1'));
  assert.equal(urls[1].searchParams.get('pColor'), 'blue');
  assert.equal(urls[1].searchParams.get('pHidden'), 'false');
  assert.equal(urls[1].searchParams.get('pPrivate'), 'false');
  assert.equal(urls[1].searchParams.get('pCommutes'), 'true');
  assert.equal(urls[1].searchParams.get('pDate'), '2026-01-01_2026-12-24');
  assert.equal(urls[2].searchParams.has('gColor'), false);
  assert.deepEqual(browser.tabs.created.map(({ active }) => active), [true, false, false]);
});

test('BRouter handles missing overlays and invalid views without interpreting other sites', async (t) => {
  const { browser, menu } = await setup(t, { storage: { layers: 'all:orange' } });
  for (const [url, hash] of [
    ['https://brouter.de/brouter-web/#map=11/40/-111/standard,unknown', '#10/40/-111'],
    ['https://brouter.de/brouter-web/#map=11/40/-111', '#10/40/-111'],
    ['https://brouter.de/brouter-web/#map=11/91/-111/standard', ''],
    ['https://brouter.de/brouter-web/#map=11//-111/standard', ''],
    ['https://brouter.de/brouter-web/#map=abc/40/-111/standard', ''],
    ['https://brouter.de/other/#map=11/40/-111/Strava%20Heatmap%20All%20Sports', ''],
    ['https://example.org/brouter-web/#map=11/40/-111/Strava%20Heatmap%20All%20Sports', ''],
  ]) {
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, { url });
    assert.deepEqual(browser.tabs.created.at(-1), {
      url: `https://www.strava.com/maps/global-heatmap${hash}`,
    });
  }
});

test('CalTopo groups Global, Weekly and Personal by sport and preserves independent opacities', async (t) => {
  const { browser, menu } = await setup(t, {
    storage: { layers: 'all:orange;all:purple:weekly;all:blue:personal;ride:sunset:personal' },
  });
  const opacities = {
    'strava-heatmap-all': 0.42,
    'strava-heatmap-all-weekly': 0.07,
    'strava-heatmap-all-personal': 0,
    'strava-heatmap-ride-personal': 1,
  };
  browser.tabs.sendMessage = async () => ({ ids: Object.keys(opacities), opacities });
  await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
    id: 8, url: 'https://caltopo.com/m/example',
  });
  assert.equal(browser.tabs.created.length, 2);
  const [all, ride] = browser.tabs.created.map(({ url }) => new URL(url));
  assert.equal(all.pathname, '/maps/global-heatmap/weekly-heatmap/personal-heatmap');
  assert.equal(all.searchParams.get('sport'), 'All');
  assert.deepEqual(['g', 'w', 'p'].map((prefix) => all.searchParams.get(`${prefix}Opacity`)), ['42', '7', '0']);
  assert.equal(all.searchParams.get('gColor'), 'orange');
  assert.equal(all.searchParams.get('pColor'), 'blue');
  assert.equal(all.searchParams.get('pPrivate'), 'true');
  assert.equal(ride.pathname, '/maps/personal-heatmap');
  assert.equal(ride.searchParams.get('sport'), 'RideLike');
  assert.equal(ride.searchParams.get('pOpacity'), '100');
  assert.deepEqual(browser.tabs.created.map(({ active }) => active), [true, false]);
});

test('legacy duplicate sport/type selections report an error rather than discarding settings', async (t) => {
  const { browser, menu } = await setup(t, { storage: { layers: 'all:orange;all:blue' } });
  browser.tabs.sendMessage = async () => ({ ids: ['strava-heatmap-all', 'strava-heatmap-all-2'] });
  await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, { id: 8, url: 'https://caltopo.com/m/example' });
  assert.deepEqual(browser.tabs.created, []);
  assert.match(browser.notifications.shown[0].message, /Remove duplicate layers/);
});

test('BRouter copies live collective opacity to every selected period, including zero', async (t) => {
  const { browser, menu } = await setup(t, {
    storage: { layers: 'ride:purple;all:blue:personal;run:orange:weekly' },
  });
  let opacity;
  browser.tabs.sendMessage = async () => ({ opacity });
  for (opacity of [0.35, 0, 1]) {
    browser.tabs.created.length = 0;
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
      id: 8,
      url: 'https://brouter.de/brouter-web/#map=11/40/-111/standard,Strava%20Heatmap%20All%20Cycle%20Sports,Strava%20Heatmap%20All%20Sports%20(Personal),Strava%20Heatmap%20All%20Foot%20Sports%20(Weekly)',
    });
    assert.equal(browser.tabs.created.length, 3);
    for (const [index, prefix] of ['g', 'p', 'w'].entries()) {
      assert.equal(new URL(browser.tabs.created[index].url).searchParams.get(`${prefix}Opacity`),
        String(opacity * 100));
    }
  }
});

test('invalid shared opacities warn and fall back to full opacity', async (t) => {
  const { browser, menu } = await setup(t, { storage: { layers: 'run:orange' } });
  const warnings = t.mock.method(console, 'warn', () => {});
  for (const opacity of [-1, 2, '35', NaN]) {
    browser.tabs.sendMessage = async () => ({
      ids: ['strava-heatmap-run'], opacities: { 'strava-heatmap-run': opacity },
    });
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
      id: 8, url: 'https://caltopo.com/m/example',
    });
    assert.equal(new URL(browser.tabs.created.at(-1).url).searchParams.get('gOpacity'), '100');
  }
  assert.equal(warnings.mock.callCount(), 4);
  assert.ok(warnings.mock.calls.every(({ arguments: args }) => /Invalid shared heatmap opacity/.test(args[0])));
});

test('Geotab matches repeated and Weekly layers even when query coordinates are invalid', async (t) => {
  const { browser, menu } = await setup(t, {
    storage: { layers: 'run:purple:weekly;all:orange:personal;all:blue:personal' },
  });
  for (const query of ['z=12&ll=91,0', 'z=&ll=1,2', 'z=12&ll=1,', 'z=abc&ll=1,2']) {
    browser.tabs.created.length = 0;
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
      url: `https://tjasz.github.io/geotab/?${query}&o=strava-heatmap-all-personal-2,strava-heatmap-run-weekly`,
    });
    assert.deepEqual(browser.tabs.created, [
      { url: 'https://www.strava.com/maps/weekly-heatmap?sport=RunLike&wOpacity=100#?stravaHeatmap=1', active: true },
      { url: 'https://www.strava.com/maps/personal-heatmap?sport=All&pColor=blue&pHidden=true&pPrivate=true&pCommutes=false&pDate=ALL_TIME&pOpacity=100#?stravaHeatmap=1', active: false },
    ]);
  }
});

test('Geotab shares only its view without matching overlays and does not recognize other sites', async (t) => {
  const { browser, menu } = await setup(t, { storage: { layers: 'all:orange' } });
  for (const [url, hash] of [
    ['https://tjasz.github.io/geotab/?z=12&ll=47.25535,-122.39853&o=relief,unknown', '#11/47.25535/-122.39853'],
    ['https://tjasz.github.io/geotab/?z=0&ll=0,0', '#0/0/0'],
    ['https://tjasz.github.io/geotab/?z=30&ll=1,2', '#22/1/2'],
    ['https://tjasz.github.io/other/?z=12&ll=1,2&o=strava-heatmap-all', ''],
    ['https://example.github.io/geotab/?z=12&ll=1,2&o=strava-heatmap-all', ''],
  ]) {
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, { url });
    assert.deepEqual(browser.tabs.created.at(-1), {
      url: `https://www.strava.com/maps/global-heatmap${hash}`,
    });
  }
});

test('CalTopo shares the live view and exact enabled sport/period combinations on saved maps', async (t) => {
  const { browser, menu } = await setup(t, {
    storage: { layers: 'run:orange;run:purple:weekly;sport_Hike:blue_dark:personal;ride:sunset' },
  });
  browser.tabs.sendMessage = async (id, message) => {
    assert.equal(id, 8);
    assert.equal(message.type, 'stravaMapState');
    return {
      view: { zoom: 12.5, lat: 40.62488, lon: -111.67324 },
      ids: ['strava-heatmap-sport_Hike-personal', 'strava-heatmap-run-weekly'],
    };
  };
  for (const url of [
    'https://caltopo.com/m/example',
    'https://www.caltopo.com/map.html#ll=1,2&z=5&b=mbt',
  ]) {
    browser.tabs.created.length = 0;
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, { id: 8, url });
    assert.equal(browser.tabs.created.length, 2, 'do not also open global Run or disabled Ride');
    const [weekly, personal] = browser.tabs.created.map(({ url }) => new URL(url));
    assert.equal(weekly.pathname, '/maps/weekly-heatmap');
    assert.equal(weekly.searchParams.get('sport'), 'RunLike');
    assert.equal(weekly.searchParams.get('wOpacity'), '100');
    assert.equal(weekly.searchParams.has('gColor'), false, 'weekly has no selectable palette');
    assert.equal(personal.pathname, '/maps/personal-heatmap');
    assert.equal(personal.searchParams.get('sport'), 'Hike');
    assert.equal(personal.searchParams.get('pColor'), 'blue');
    assert.equal(personal.searchParams.get('pOpacity'), '100');
    for (const opened of [weekly, personal]) {
      assert.equal(opened.hash, '#12.5/40.62488/-111.67324?stravaHeatmap=1');
      assert.equal(opened.href.includes('example'), false, 'do not share the saved map ID');
    }
    assert.deepEqual(browser.tabs.created.map(({ active }) => active), [true, false]);
  }
});

test('CalTopo selects the exact repeated Personal layer rather than falling back to Global', async (t) => {
  const { browser, menu } = await setup(t, {
    storage: { layers: formatLayerPresets([
      { activity: 'all', color: 'purple', period: 'personal' },
      { activity: 'all', color: 'orange', period: 'global' },
      { activity: 'all', color: 'blue', period: 'personal', personalFilters: { include_only_me: false } },
    ]) },
  });
  browser.tabs.sendMessage = async () => ({ ids: ['strava-heatmap-all-personal-2'] });
  await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
    id: 8, url: 'https://caltopo.com/m/example',
  });
  assert.equal(browser.tabs.created.length, 1);
  const url = new URL(browser.tabs.created[0].url);
  assert.equal(url.pathname, '/maps/personal-heatmap');
  assert.equal(url.searchParams.get('sport'), 'All');
  assert.equal(url.searchParams.get('pColor'), 'blue');
  assert.equal(url.searchParams.get('pPrivate'), 'false');
});

test('CalTopo with no enabled layers opens just the current view', async (t) => {
  const { browser, menu } = await setup(t, { storage: { layers: 'run:orange' } });
  browser.tabs.sendMessage = async () => ({ view: { zoom: 10, lat: 40, lon: -111 }, ids: [] });
  await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
    id: 8, url: 'https://caltopo.com/m/example',
  });
  assert.deepEqual(browser.tabs.created, [
    { url: 'https://www.strava.com/maps/global-heatmap#10/40/-111' },
  ]);
});

test('Personal links copy hidden-area inclusion with the inverse of respect privacy zones', async (t) => {
  const { browser, menu } = await setup(t);
  browser.tabs.sendMessage = async () => ({
    ids: ['strava-heatmap-run', 'strava-heatmap-run-personal', 'strava-heatmap-run-weekly'],
  });
  for (const respectPrivacyZones of [undefined, false, true]) {
    const filters = respectPrivacyZones === undefined ? ''
      : `:personal=${encodeURIComponent(JSON.stringify({ respect_privacy_zones: respectPrivacyZones }))}`;
    browser.storage.data.layers = `run:orange;run:blue:personal${filters};run:purple:weekly`;
    browser.tabs.created.length = 0;
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
      id: 8, url: 'https://caltopo.com/m/example',
    });
    assert.equal(browser.tabs.created.length, 1);
    const [combined] = browser.tabs.created.map(({ url }) => new URL(url));
    assert.equal(combined.pathname, '/maps/global-heatmap/personal-heatmap/weekly-heatmap');
    assert.equal(combined.searchParams.get('pHidden'), String(respectPrivacyZones !== true),
      `respect_privacy_zones=${respectPrivacyZones}`);
  }
});

test('Personal links copy native activity and date filters, including defaults and disabled dates', async (t) => {
  const { browser, menu } = await setup(t);
  browser.tabs.sendMessage = async () => ({ ids: ['strava-heatmap-run-personal'] });
  for (const [personalFilters, expected] of [
    [undefined, { pPrivate: 'true', pCommutes: 'false', pDate: 'ALL_TIME' }],
    [{
      include_only_me: false, include_commutes: true,
      filterByDate: true, filter_start: '2026-11-01', filter_end: '2026-11-30',
    }, { pPrivate: 'false', pCommutes: 'true', pDate: '2026-11-01_2026-11-30' }],
    [{
      include_only_me: true, include_commutes: false,
      filterByDate: false, filter_start: '2026-11-01', filter_end: '2026-11-30',
    }, { pPrivate: 'true', pCommutes: 'false', pDate: 'ALL_TIME' }],
  ]) {
    browser.storage.data.layers = formatLayerPresets([
      { activity: 'run', color: 'blue', period: 'personal', personalFilters },
    ]);
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
      id: 8, url: 'https://caltopo.com/m/example',
    });
    const url = new URL(browser.tabs.created.at(-1).url);
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(url.searchParams.get(key), value, key);
    }
  }
  assert.equal(browser.notifications.shown.length, 0);
});

test('unsupported Personal exclusions warn once per action and only for selected layers', async (t) => {
  const { browser, menu } = await setup(t);
  browser.tabs.sendMessage = async () => ({
    ids: ['strava-heatmap-run-personal', 'strava-heatmap-ride-personal'],
  });
  for (const personalFilters of [
    {}, { include_everyone: false }, { include_followers_only: false },
    { include_everyone: false, include_followers_only: false },
  ]) {
    browser.storage.data.layers = formatLayerPresets([
      ...['run', 'ride'].map((activity) => ({
        activity, color: 'blue', period: 'personal', personalFilters,
      })),
      { activity: 'all', color: 'orange', period: 'personal',
        personalFilters: { include_everyone: false, include_followers_only: false } },
    ]);
    browser.tabs.created.length = 0;
    browser.notifications.shown.length = 0;
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
      id: 8, url: 'https://caltopo.com/m/example',
    });
    assert.equal(browser.tabs.created.length, 2, 'still open selected heatmaps');
    const expectedWarnings = Object.keys(personalFilters).length ? 1 : 0;
    assert.equal(browser.notifications.shown.length, expectedWarnings);
    if (expectedWarnings) {
      assert.match(browser.notifications.shown[0].message, /Everyone or Followers Only/);
      assert.match(browser.notifications.shown[0].message, /will remain included/);
    }
  }
});

test('invalid active Personal date ranges are reported without opening broader heatmaps', async (t) => {
  const { browser, menu } = await setup(t);
  browser.tabs.sendMessage = async () => ({ ids: ['strava-heatmap-run-personal'] });
  for (const dates of [
    { filter_start: '2026-11-01' },
    { filter_start: '2026-11-30', filter_end: '2026-11-01' },
  ]) {
    browser.storage.data.layers = formatLayerPresets([{
      activity: 'run', color: 'blue', period: 'personal',
      personalFilters: { ...dates, filterByDate: true },
    }]);
    browser.notifications.shown.length = 0;
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
      id: 8, url: 'https://caltopo.com/m/example',
    });
    assert.equal(browser.tabs.created.length, 0);
    assert.equal(browser.notifications.shown.length, 1);
    assert.match(browser.notifications.shown[0].message, /invalid date range/);
  }
});

test('CalTopo falls back to URL coordinates if the page bridge is unavailable or invalid', async (t) => {
  const { browser, menu } = await setup(t);
  const warnings = t.mock.method(console, 'warn', () => {});
  for (const response of ['unavailable', null, { ids: [], view: { zoom: 10, lat: 91, lon: 0 } }]) {
    browser.tabs.sendMessage = async () => {
      if (response === 'unavailable') throw new Error('No content script');
      return response;
    };
    await menu.onContextMenuClicked({ menuItemId: 'openStrava' }, {
      id: 8, url: 'https://caltopo.com/map.html#ll=40,-111&z=11',
    });
    assert.equal(browser.tabs.created.at(-1).url,
      'https://www.strava.com/maps/global-heatmap#10/40/-111');
  }
  assert.equal(warnings.mock.callCount(), 2);
});
