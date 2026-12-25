import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { createBrowser, setGlobals } from './fakes.mjs';
import { formatLayerPresets } from '../src/background/layers.js';

const source = await readFile(new URL('../src/content/strava-map-state.js', import.meta.url), 'utf8');

function startup(url, saved) {
  class Storage {
    constructor() {
      this.data = new Map();
    }
    getItem(key) {
      return this.data.get(key) ?? null;
    }
    setItem(key, value) {
      this.data.set(key, value);
    }
  }
  const localStorage = new Storage();
  const sessionStorage = new Storage();
  if (saved !== undefined) localStorage.setItem('maps.savedParams', saved);
  const getItem = Storage.prototype.getItem;
  const warnings = [];
  const window = {
    location: { href: url },
    localStorage,
    history: {
      state: { existing: true },
      replaceState(state, title, href) {
        assert.deepEqual(state, { existing: true });
        window.location.href = href;
      },
    },
  };
  vm.runInNewContext(source, {
    window, Storage, URL,
    console: { warn: (...args) => warnings.push(args) },
  });
  return { window, Storage, localStorage, sessionStorage, getItem, warnings };
}

test('CalTopo All Sports Personal overrides a previous iD selection on Strava\'s first preference read', async (t) => {
  const browser = createBrowser({
    storage: { layers: formatLayerPresets([{
      activity: 'all', color: 'blue', period: 'personal',
      personalFilters: {
        include_only_me: false, include_commutes: true, respect_privacy_zones: true,
        filterByDate: true, filter_start: '2026-11-01', filter_end: '2026-11-30',
      },
    }]) },
  });
  setGlobals(t, { browser });
  browser.tabs.sendMessage = async () => ({
    ids: ['strava-heatmap-all-personal'], opacities: { 'strava-heatmap-all-personal': 0.35 },
  });
  const { onContextMenuClicked } = await import('../src/background/context-menu.js');
  await onContextMenuClicked({ menuItemId: 'openStrava' }, {
    id: 8, url: 'https://caltopo.com/m/example',
  });
  const previous = {
    sport: 'RunLike', gEnabled: 'true', wEnabled: 'true', nEnabled: 'true', pEnabled: 'false',
    gOpacity: '0', wOpacity: '100', pOpacity: '0',
    pHidden: 'true', pPrivate: 'true', pCommutes: 'false', pDate: 'ALL_TIME',
    style: 'standard', labels: 'false', terrain: 'true',
  };
  const f = startup(browser.tabs.created[0].url, JSON.stringify(previous));

  const savedParams = JSON.parse(f.localStorage.getItem('maps.savedParams'));
  assert.deepEqual(savedParams, {
    ...previous, sport: 'All', gEnabled: 'false', wEnabled: 'false', nEnabled: 'false', pEnabled: 'true',
    pColor: 'blue', pOpacity: '35', pHidden: 'false', pPrivate: 'false',
    pCommutes: 'true', pDate: '2026-11-01_2026-11-30',
  });
  assert.equal(new URL(f.window.location.href).hash, '');
  const reload = startup(f.window.location.href, JSON.stringify(previous));
  assert.equal(reload.Storage.prototype.getItem, reload.getItem, 'a reload must not replay the handoff');
  assert.equal(f.Storage.prototype.getItem, f.getItem, 'restore the native method immediately');
  assert.deepEqual(JSON.parse(f.localStorage.getItem('maps.savedParams')), previous,
    'do not write shared preferences; Strava persists its own initialized state');
});

test('simultaneously opened heatmaps have independent one-shot startup state', () => {
  const saved = JSON.stringify({ sport: 'WaterLike', pColor: 'purple', style: 'dark' });
  const global = startup('https://www.strava.com/maps/global-heatmap?sport=RideLike&gOpacity=0#12/1/2?stravaHeatmap=1', saved);
  const weekly = startup('https://www.strava.com/maps/weekly-heatmap?sport=RunLike&wOpacity=35#13/3/4?stravaHeatmap=1', saved);
  const shared = global.localStorage.data;
  weekly.localStorage.data = shared;
  const first = JSON.parse(global.localStorage.getItem('maps.savedParams'));
  // Another tab can persist a different selection before this tab initializes.
  global.localStorage.setItem('maps.savedParams', JSON.stringify(first));
  const second = JSON.parse(weekly.localStorage.getItem('maps.savedParams'));
  assert.equal(first.sport, 'RideLike');
  assert.equal(first.gEnabled, 'true');
  assert.equal(first.gOpacity, '0');
  assert.equal(first.pEnabled, 'false');
  assert.equal(first.wEnabled, 'false');
  assert.equal(first.style, 'dark');
  assert.equal(second.sport, 'RunLike');
  assert.equal(second.gEnabled, 'false');
  assert.equal(second.wEnabled, 'true');
  assert.equal(second.wOpacity, '35');
  assert.equal(second.pEnabled, 'false');
  assert.equal(second.pColor, 'purple', 'preserve unrelated heatmap settings');
  assert.equal(second.style, 'dark');
  assert.equal(new URL(global.window.location.href).hash, '#12/1/2');
  assert.equal(new URL(weekly.window.location.href).hash, '#13/3/4');
});

test('same-sport periods initialize together with individual opacity, palettes and Personal filters', async (t) => {
  const browser = createBrowser({ storage: { layers: formatLayerPresets([
    { activity: 'all', color: 'orange' },
    { activity: 'all', color: 'purple', period: 'weekly' },
    { activity: 'all', color: 'blue', period: 'personal',
      personalFilters: { include_only_me: false, include_commutes: true, respect_privacy_zones: true } },
  ]) } });
  setGlobals(t, { browser });
  const { onContextMenuClicked } = await import('../src/background/context-menu.js');
  const types = ['global', 'weekly', 'personal'];
  const ids = ['strava-heatmap-all', 'strava-heatmap-all-weekly', 'strava-heatmap-all-personal'];
  const opacities = Object.fromEntries(ids.map((id, index) => [id, [0.42, 0, 0.35][index]]));
  for (const selected of [types, ['global', 'weekly'], ['global', 'personal'], ['weekly', 'personal']]) {
    browser.tabs.created.length = 0;
    browser.tabs.sendMessage = async () => ({
      ids: ids.filter((_, index) => selected.includes(types[index])), opacities,
    });
    await onContextMenuClicked({ menuItemId: 'openStrava' }, { id: 8, url: 'https://caltopo.com/m/example' });
    assert.equal(browser.tabs.created.length, 1);
    const f = startup(browser.tabs.created[0].url, '{"sport":"RunLike","nEnabled":"true","style":"dark","gColor":"purple","pColor":"pink"}');
    const state = JSON.parse(f.localStorage.getItem('maps.savedParams'));
    assert.equal(state.sport, 'All');
    assert.equal(state.style, 'dark');
    assert.equal(state.nEnabled, 'false');
    for (const [index, prefix] of ['g', 'w', 'p'].entries()) {
      assert.equal(state[`${prefix}Enabled`], String(selected.includes(types[index])));
      if (selected.includes(types[index])) assert.equal(state[`${prefix}Opacity`], ['42', '0', '35'][index]);
    }
    if (selected.includes('global')) assert.equal(state.gColor, 'orange');
    if (selected.includes('personal')) {
      assert.equal(state.pColor, 'blue');
      assert.equal(state.pPrivate, 'false');
      assert.equal(state.pHidden, 'false');
      assert.equal(state.pCommutes, 'true');
    }
    assert.equal(f.Storage.prototype.getItem, f.getItem);
    assert.equal(new URL(f.window.location.href).hash, '');
  }
});

test('ordinary Strava visits and unrelated storage reads are unchanged', () => {
  const saved = '{"sport":"RunLike","pEnabled":"true"}';
  for (const url of [
    'https://www.strava.com/maps/personal-heatmap?sport=All',
    'https://www.strava.com/maps/routes?sport=All#?stravaHeatmap=1',
    'https://www.strava.com/maps/personal-heatmap#?stravaHeatmap=1',
  ]) {
    const f = startup(url, saved);
    assert.equal(f.Storage.prototype.getItem, f.getItem);
    assert.equal(f.window.location.href, url);
    assert.equal(f.localStorage.getItem('maps.savedParams'), saved);
  }
  const f = startup('https://www.strava.com/maps/personal-heatmap?sport=All&pOpacity=100#?stravaHeatmap=1', saved);
  const readMapState = f.Storage.prototype.getItem;
  f.localStorage.setItem('other', 'unchanged');
  f.sessionStorage.setItem('maps.savedParams', saved);
  assert.equal(f.localStorage.getItem('other'), 'unchanged');
  assert.equal(f.sessionStorage.getItem('maps.savedParams'), saved);
  assert.equal(f.Storage.prototype.getItem, readMapState, 'wait for the actual map preference read');
  assert.equal(JSON.parse(f.localStorage.getItem('maps.savedParams')).sport, 'All');
});

test('missing or invalid saved preferences still apply the request and unsupported palettes reset to default', () => {
  for (const saved of [undefined, '{invalid', 'null', '[]', '"invalid"', '{"gColor":"purple","style":"dark"}']) {
    const f = startup('https://www.strava.com/maps/global-heatmap?sport=All&gOpacity=100#?stravaHeatmap=1', saved);
    const state = JSON.parse(f.localStorage.getItem('maps.savedParams'));
    assert.equal(state.sport, 'All');
    assert.equal(state.gEnabled, 'true');
    assert.equal(state.gOpacity, '100');
    assert.equal('gColor' in state, false, 'let Strava choose its default rather than an old palette');
    const invalid = saved !== undefined && saved !== '{"gColor":"purple","style":"dark"}';
    assert.equal(f.warnings.length, invalid ? 1 : 0);
    assert.equal(f.Storage.prototype.getItem, f.getItem);
  }
});
