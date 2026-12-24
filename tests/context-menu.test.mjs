// The icon's context menu (src/background/context-menu.js), on a fake
// `browser`. Run with `npm test`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createBrowser, setGlobals } from './fakes.mjs';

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
    { url: base + '?sport=RideLike&gColor=purple#16/41/-74', active: true },
    { url: base + '?sport=Hike&gColor=highcontrast#16/41/-74', active: false },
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
    { url: 'https://www.strava.com/maps/global-heatmap?sport=RunLike#14/1/2', active: true },
  ]);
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
    assert.equal(weekly.searchParams.get('gOpacity'), '0');
    assert.equal(weekly.searchParams.has('gColor'), false, 'weekly has no selectable palette');
    assert.equal(personal.pathname, '/maps/personal-heatmap');
    assert.equal(personal.searchParams.get('sport'), 'Hike');
    assert.equal(personal.searchParams.get('pColor'), 'blue');
    assert.equal(personal.searchParams.get('gOpacity'), '0');
    for (const opened of [weekly, personal]) {
      assert.equal(opened.hash, '#12.5/40.62488/-111.67324');
      assert.equal(opened.href.includes('example'), false, 'do not share the saved map ID');
    }
    assert.deepEqual(browser.tabs.created.map(({ active }) => active), [true, false]);
  }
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
    const [global, personal, weekly] = browser.tabs.created.map(({ url }) => new URL(url));
    assert.equal(personal.searchParams.get('pHidden'), String(respectPrivacyZones !== true),
      `respect_privacy_zones=${respectPrivacyZones}`);
    assert.equal(global.searchParams.has('pHidden'), false);
    assert.equal(weekly.searchParams.has('pHidden'), false);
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
