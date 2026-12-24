import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ACTIVITY_OPTIONS, COLOR_OPTIONS, normalizeGradientStops,
  PERSONAL_FILTER_DEFAULTS, validPersonalDateRange,
  CHANNEL_NAMES, getLayerConfigs, parseLayerPresets,
} from '../src/clients/common/layers.js';
import {
  formatLayerPresets, validateLayerPresets, validateCustomGradients, resolveGradientLayers,
  getGradientOrder,
} from '../src/background/layers.js';
import { PALETTES } from '../src/clients/common/palettes.js';
import Sortable from '../lib/sortablejs@1.15.0.esm.min.js';
import { createBrowser, FakeDocument, setGlobals, settle } from './fakes.mjs';

const runtime = { getManifest: () => ({ version: '0.16.1.1' }) };

test('settings module parses with its real import declarations', () => {
  execFileSync(process.execPath, [
    '--check', fileURLToPath(new URL('../src/popups/settings.js', import.meta.url)),
  ]);
});

function element(tagName) {
  const node = {
    tagName, children: [], className: '', dataset: {}, disabled: false,
    appendChild(child) { child.parentElement = this; this.children.push(child); },
    append(...children) { children.forEach((child) => this.appendChild(child)); },
    prepend(child) { child.parentElement = this; this.children.unshift(child); },
    remove() {
      this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    },
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, callback) { this[`on${name}`] = callback; },
    focus() { this.focused = true; },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0];
    },
    querySelectorAll(selector) {
      const matches = (child) => selector.startsWith('.')
        ? child.className.split(' ').includes(selector.slice(1))
        : child.tagName === selector;
      return this.children.flatMap((child) => [
        ...(matches(child) ? [child] : []), ...child.querySelectorAll(selector),
      ]);
    },
    get innerHTML() { return ''; },
    set innerHTML(value) { assert.equal(value, ''); this.children = []; },
  };
  if (tagName === 'canvas') {
    node.getContext = () => ({
      createImageData(width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; },
      putImageData(image) { node.image = image; },
    });
  }
  if (tagName === 'dialog') {
    node.showModal = () => { node.open = true; };
    node.close = () => { node.open = false; node.onclose(); };
  }
  node.classList = {
    add(name) { this.toggle(name, true); },
    toggle(name, enabled) {
      const classes = new Set(node.className.split(' ').filter(Boolean));
      if (enabled) classes.add(name);
      else classes.delete(name);
      node.className = [...classes].join(' ');
    },
  };
  if (tagName === 'select') {
    Object.defineProperty(node, 'options', {
      get: () => node.children.flatMap((child) => child.tagName === 'optgroup' ? child.children : [child]),
    });
    Object.defineProperty(node, 'value', {
      get: () => (node.options.find((option) => option.selected) ?? node.options[0])?.value ?? '',
      set: (value) => {
        const selected = node.options.find((option) => option.value === value);
        node.options.forEach((option) => { option.selected = option === selected; });
      },
    });
  }
  return node;
}

test('personal controls edit flags and dates and restore their values on rerender', async () => {
  const source = (await readFile(new URL('../src/popups/settings.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?from ['"][^'"]+['"];?/gm, '');
  let item;
  const list = element('ul');
  const context = vm.createContext({
    document: {
      createElement: element,
      getElementById: (id) => id === 'layer-list' ? list : element('h1'),
      addEventListener() {},
      querySelectorAll: () => list.children,
    },
    getExtensionName: () => 'Strava Heatmap',
    browser: { runtime },
    ACTIVITY_OPTIONS, COLOR_OPTIONS, PALETTES, getGradientOrder, normalizeGradientStops,
    PERSONAL_FILTER_DEFAULTS, validPersonalDateRange,
  });
  vm.runInContext(source, context);
  context.updateApplyButton = () => { item = list.children[0]; };
  await context.renderLayers([{ activity: 'all', color: 'blue', period: 'personal' }]);
  const input = (key) => item.querySelector(`.personal-${key}`);
  assert.equal(item.querySelector('.personal-options').tagName, 'details');
  assert.equal(item.querySelector('.personal-options').parentElement,
    item.querySelector('.layer-main'));
  assert.equal(item.querySelector('summary').textContent, 'Activity Filters');
  assert.equal(Boolean(item.querySelector('.personal-options').open), false);
  assert.equal(item.querySelector('.personal-options').querySelectorAll('input').length, 8);
  item.querySelector('.personal-options').open = true;
  assert.equal(item.querySelectorAll('input').filter((node) => node.type === 'checkbox').length, 6);
  for (const [key, value] of Object.entries(PERSONAL_FILTER_DEFAULTS)) {
    assert.equal(input(key).checked, value);
    input(key).checked = !value;
    input(key).onchange();
    assert.equal(input(key).checked, !value);
    assert.equal(item.querySelector('.personal-options').open, true);
  }
  assert.equal(input('filter_start').disabled, true);
  assert.equal(item.querySelector('.personal-dates').hidden, true);
  input('filterByDate').checked = true;
  input('filterByDate').onchange();
  assert.equal(item.querySelector('.personal-dates').hidden, false);
  assert.equal(input('filter_start').disabled, false);
  assert.equal(input('filter_end').required, true);
  assert.ok(item.querySelector('.personal-date-error'));
  for (const [key, value] of [['filter_start', '2026-11-01'], ['filter_end', '2026-11-30']]) {
    input(key).value = value;
    input(key).onchange();
    assert.equal(input(key).value, value);
  }
  assert.equal(item.querySelector('.personal-date-error'), undefined);
  assert.equal(validateLayerPresets(context.getCurrentLayers()), true);
  input('filterByDate').checked = false;
  input('filterByDate').onchange();
  assert.equal(item.querySelector('.personal-dates').hidden, true);
  assert.equal(input('filter_start').disabled, true);
  assert.equal(input('filter_start').value, '2026-11-01');
  for (const period of ['weekly', 'global']) {
    item.querySelector('.layer-period').value = period;
    item.querySelector('.layer-period').onchange();
    assert.equal(item.querySelector('.personal-controls'), undefined);
    assert.equal(context.getCurrentLayers()[0].personalFilters, undefined);
  }
});

test('palette popup shows exact light/dark previews and supports selection and dismissal', async () => {
  const source = (await readFile(new URL('../src/popups/settings.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?from ['"][^'"]+['"];?/gm, '');
  const context = vm.createContext({
    document: {
      createElement: element,
      getElementById: () => element('h1'),
      addEventListener() {},
    },
    getExtensionName: () => 'Strava Heatmap',
    browser: { runtime },
    COLOR_OPTIONS, PALETTES, getGradientOrder, normalizeGradientStops,
  });
  vm.runInContext(source, context);
  vm.runInContext(`gradients = [{
    id: 'custom-test', name: 'Trail', emoji: 'T',
    gradientStops: [{ color: '#123456', opacity: 0.2 }, { color: '#abcdef', opacity: 1 }],
  }];`, context);
  let changes = 0;
  const picker = context.createColorPicker('blue_dark', () => { changes++; });
  const select = picker.querySelector('.layer-color');
  const trigger = picker.querySelector('.color-button');
  assert.equal(select.hidden, true);
  assert.equal(trigger.textContent, 'Blue (Dark)');
  assert.equal(trigger['aria-haspopup'], 'dialog');
  const swatch = trigger.querySelector('.swatch');
  assert.equal(swatch.tagName, 'canvas');
  assert.equal(Buffer.from(swatch.image.data.slice(0, 1024)).toString('hex'),
    PALETTES.blue_dark);
  trigger.onclick();
  const dialog = picker.querySelector('dialog');
  assert.equal(dialog.open, true);
  assert.equal(trigger['aria-expanded'], 'true');
  const light = dialog.querySelector('.palette-light').querySelectorAll('.palette-option');
  const dark = dialog.querySelector('.palette-dark').querySelectorAll('.palette-option');
  assert.deepEqual(light.map((button) => button.dataset.id),
    [...COLOR_OPTIONS.filter(([id]) => id in PALETTES && !id.endsWith('_dark')).map(([id]) => id),
      'custom-test']);
  assert.deepEqual(dark.map((button) => button.dataset.id),
    COLOR_OPTIONS.filter(([id]) => id.endsWith('_dark')).map(([id]) => id));
  assert.equal(dark.find((button) => button.dataset.id === 'blue_dark').focused, true);
  for (const button of [...light, ...dark]) {
    const preview = button.querySelector('canvas');
    assert.equal(preview.width, 256);
    assert.equal(preview.height, 10);
    assert.equal(button['aria-pressed'], String(button.dataset.id === 'blue_dark'));
    if (button.dataset.id in PALETTES) {
      for (let row = 0; row < 10; row++) {
        assert.equal(Buffer.from(preview.image.data.slice(row * 1024, (row + 1) * 1024))
          .toString('hex'), PALETTES[button.dataset.id]);
      }
    } else {
      assert.deepEqual([...preview.image.data.slice(0, 4)], [18, 52, 86, 51]);
    }
  }
  let prevented = false;
  light[0].onkeydown({ key: 'ArrowRight', preventDefault() { prevented = true; } });
  assert.equal(dark[0].focused, true);
  assert.equal(prevented, true);
  dark[0].onkeydown({ key: 'End', preventDefault() {} });
  assert.equal(dark.at(-1).focused, true);
  await dark[0].onclick();
  assert.equal(select.value, dark[0].dataset.id);
  assert.equal(changes, 1);
  assert.equal(picker.querySelector('dialog'), undefined);
  assert.equal(trigger['aria-expanded'], 'false');
  trigger.onclick();
  picker.querySelector('dialog').querySelector('.palette-close').onclick();
  assert.equal(changes, 1, 'dismissal does not change the selection');
  assert.equal(trigger.focused, true);
  trigger.onclick();
  picker.querySelector('dialog').onkeydown({ key: 'Escape', preventDefault() {} });
  assert.equal(picker.querySelector('dialog'), undefined);
  assert.equal(changes, 1, 'Escape dismisses without selecting');
  trigger.onclick();
  await picker.querySelector('dialog').querySelector('.palette-light')
    .querySelectorAll('.palette-option').at(-1).onclick();
  assert.equal(select.value, 'custom-test');
  assert.equal(changes, 2, 'custom gradients remain selectable');

  const custom = context.createColorPicker(select.value, () => {}).querySelector('.color-button');
  assert.equal(custom.textContent, 'Trail');
  const customSwatch = custom.querySelector('.swatch');
  assert.deepEqual([...customSwatch.image.data.slice(0, 4)], [18, 52, 86, 51]);
  assert.deepEqual([...customSwatch.image.data.slice(1020, 1024)], [171, 205, 239, 255]);

  const empty = context.createColorPicker(undefined, () => {});
  assert.ok(empty.querySelector('.color-button').className.includes('invalid'));
  assert.equal(empty.querySelector('.swatch'), undefined);
  assert.equal(empty.querySelector('.layer-color').value, '');
});

test('activity selects restore the first occurrence and preserve duplicate choices', async () => {
  const source = (await readFile(new URL('../src/popups/settings.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?from ['"][^'"]+['"];?/gm, '');
  const context = vm.createContext({
    document: {
      createElement: element,
      getElementById: () => element('h1'),
      addEventListener() {},
    },
    getExtensionName: () => 'Strava Heatmap',
    browser: { runtime },
    ACTIVITY_OPTIONS,
  });
  vm.runInContext(source, context);

  for (const activity of ['all', 'run', 'ride', 'water', 'winter', 'sport_Hike']) {
    const select = context.createActivitySelect(activity);
    const matches = select.options.filter((option) => option.value === activity);
    assert.equal(select.value, activity);
    assert.deepEqual(select.options.filter((option) => option.selected), [matches[0]]);
    assert.equal(select.className.includes('invalid'), false);
    if (['run', 'ride', 'water', 'winter'].includes(activity)) {
      assert.equal(matches.length, 2);
      assert.ok(select.children[1].children.includes(matches[0]), 'restore Top Categories');
    }
  }

  const empty = context.createActivitySelect(undefined);
  assert.equal(empty.value, '');
  assert.equal(empty.options[0].selected, true);
  assert.equal(empty.options[0].disabled, true);
  assert.equal(empty.className.includes('invalid'), true);
});

test('custom gradient tabs are hidden by default and require an explicit opt-in', async () => {
  const html = await readFile(new URL('../src/popups/settings.html', import.meta.url), 'utf8');
  assert.match(html, /<div id="settings-tabs"[^>]* hidden>/, 'hide tabs before settings load');
  assert.match(html, /<div id="gradients-panel"[^>]* hidden>/);
  const source = (await readFile(new URL('../src/popups/settings.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?from ['"][^'"]+['"];?/gm, '');
  for (const stored of [undefined, false, true]) {
    const ids = new Map();
    const writes = [];
    let onReady;
    const context = vm.createContext({
      document: {
        createElement: element,
        getElementById(id) {
          if (!ids.has(id)) ids.set(id, element('div'));
          return ids.get(id);
        },
        addEventListener(name, callback) { onReady = callback; },
        querySelectorAll: () => [],
      },
      browser: { runtime, storage: { local: {
        async get(key) {
          if (key === 'credentials') return {};
          assert.equal(key, 'customgradients');
          return stored === undefined ? {} : { customgradients: stored };
        },
        async set(value) { writes.push(structuredClone(value)); },
      } } },
      Sortable: { create() {} },
      window: { addEventListener() {} },
      getExtensionName: () => 'Strava Heatmap',
      getGradientSettings: async () => ({ layers: [], gradients: [], gradientOrder: [] }),
      getGradientOrder, formatLayerPresets, validateLayerPresets, validateCustomGradients,
      ACTIVITY_OPTIONS, COLOR_OPTIONS, PALETTES, normalizeGradientStops,
      console,
    });
    vm.runInContext(source, context);
    await onReady();
    assert.equal(ids.get('settings-tabs').hidden, stored !== true);
    assert.equal(ids.get('layers-panel').hidden, false, 'layers remain available');
    assert.equal(ids.get('gradients-panel').hidden, true);
    assert.deepEqual(writes, stored === undefined ? [{ customgradients: false }] : []);
    if (stored === true) {
      ids.get('gradients-tab').onclick();
      assert.equal(ids.get('gradients-panel').hidden, false);
      assert.equal(ids.get('layers-panel').hidden, true);
    }
  }
});

test('settings preserve weekly types through editing, adding, sorting, applying and resetting', async () => {
  const ids = Object.fromEntries([
    'layer-list', 'settings-title', 'add-layer', 'apply-settings',
    'close-settings', 'reset-settings', 'gradient-list', 'add-gradient',
    'reset-gradients',
    'layers-tab', 'gradients-tab', 'layers-panel', 'gradients-panel', 'settings-error',
    'settings-tabs',
    'version', 'login-status', 'sign-out', 'help',
  ].map((id) => [id, element(id === 'layer-list' ? 'ul' : 'button')]));
  const list = ids['layer-list'];
  let onReady;
  let sorting;
  let paletteSorting;
  const gradientSorting = new WeakMap();
  let closed = false;
  let beforeUnload;
  let confirmLeave = false;
  let confirmations = 0;
  let failSave = false;
  let gradients = [];
  let gradientOrder = getGradientOrder([]);
  let nextGradient = 0;
  let presets = [
    { activity: 'run', color: 'orange' },
    { activity: 'run', color: 'blue', period: 'weekly' },
  ];
  const document = {
    createElement: element,
    getElementById: (id) => ids[id],
    addEventListener: (name, callback) => {
      assert.equal(name, 'DOMContentLoaded');
      onReady = callback;
    },
    querySelectorAll: (selector) => {
      if (selector === '#gradient-list .gradient-remove') {
        return ids['gradient-list'].querySelectorAll('.gradient-remove');
      }
      assert.equal(selector, '#layer-list .layer');
      return list.children;
    },
  };
  const source = (await readFile(new URL('../src/popups/settings.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?from ['"][^'"]+['"];?/gm, '');
  vm.runInNewContext(source, {
    document,
    window: {
      addEventListener(name, callback) {
        assert.equal(name, 'beforeunload');
        beforeUnload = callback;
      },
      removeEventListener(name, callback) {
        assert.equal(name, 'beforeunload');
        assert.equal(callback, beforeUnload);
        beforeUnload = undefined;
      },
      confirm(message) {
        assert.match(message, /unsaved changes.*sure.*leave/i);
        confirmations++;
        return confirmLeave;
      },
      close() {
        assertWarnsOnUnload(false);
        closed = true;
      },
    },
    Sortable: { create(node, options) {
      if (node === list) sorting = options;
      else if (node === ids['gradient-list']) paletteSorting = options;
      else {
        assert.equal(node.className, 'gradient-controls');
        gradientSorting.set(node, options);
      }
    } },
    ACTIVITY_OPTIONS, COLOR_OPTIONS, PALETTES, normalizeGradientStops,
    formatLayerPresets, validateLayerPresets, validateCustomGradients, resolveGradientLayers,
    getGradientOrder,
    crypto: { randomUUID: () => `custom-${++nextGradient}` },
    console: { error() {} },
    browser: { runtime, storage: { local: {
      get: async () => ({ customgradients: true, credentials: 'test-credentials' }),
    } } },
    getExtensionName: () => 'Strava Heatmap',
    getGradientSettings: async () => structuredClone({ layers: presets, gradients, gradientOrder }),
    setGradientSettings: async (value, palettes, order) => {
      if (failSave) throw new Error('Save failed');
      presets = structuredClone(value);
      gradients = structuredClone(palettes);
      gradientOrder = structuredClone(order);
    },
    DEFAULT_LAYER_PRESETS: [{ activity: 'all', color: 'orange' }],
  });
  function assertWarnsOnUnload(expected) {
    const event = { preventDefault() { this.prevented = true; } };
    beforeUnload?.(event);
    assert.equal(event.prevented === true, expected);
    assert.equal(event.returnValue, expected ? '' : undefined);
  }
  await onReady();
  assert.equal(ids['settings-title'].textContent, 'Strava Heatmap');
  assert.equal(ids.version.textContent, 'v0.16.1.1');
  assert.equal(ids['login-status'].textContent, 'Logged in to Strava');
  assert.ok(ids['login-status'].className.includes('logged-in'));
  assert.equal(ids['sign-out'].hidden, false);
  assert.equal(ids['add-layer'].disabled, false);
  assertWarnsOnUnload(false);
  ids['close-settings'].onclick();
  assert.equal(closed, true, 'unchanged settings close without confirmation');
  assert.equal(confirmations, 0);
  closed = false;
  await onReady();
  const select = (index, kind) => list.children[index].querySelector(`.layer-${kind}`);
  assert.equal(select(0, 'period').value, 'global');
  assert.equal(select(1, 'period').value, 'weekly');
  assert.equal(ids['apply-settings'].disabled, true, 'old global presets must not look changed');
  assert.equal(select(0, 'period').options.find((o) => o.value === 'weekly').disabled, false);
  assert.equal(select(1, 'period').options.find((o) => o.value === 'global').disabled, false);
  assert.equal(select(0, 'activity').value, select(1, 'activity').value);
  assert.deepEqual(select(0, 'color').options.map((o) => o.value),
    select(1, 'color').options.map((o) => o.value));

  await ids['add-layer'].onclick();
  assertWarnsOnUnload(true);
  ids['close-settings'].onclick();
  assert.equal(closed, false, 'canceling keeps incomplete edits open');
  assert.equal(confirmations, 1);
  assert.equal(list.children.length, 3);
  await list.children[2].querySelector('.layer-remove').onclick();
  assertWarnsOnUnload(false);
  await ids['add-layer'].onclick();
  select(2, 'period').value = 'weekly';
  await select(2, 'period').onchange();
  assert.equal(ids['apply-settings'].disabled, true, 'type changes must not validate missing sport/color');
  assert.equal(select(2, 'activity').options.find((o) => o.value === 'run').disabled, false);
  select(2, 'activity').value = 'run';
  await select(2, 'activity').onchange();
  assert.equal(ids['apply-settings'].disabled, true);
  select(2, 'color').value = 'purple';
  await select(2, 'color').onchange();
  assert.equal(ids['apply-settings'].disabled, false);

  list.children.reverse();
  await sorting.onEnd();
  assert.equal(select(0, 'activity').value, 'run');
  assert.equal(select(0, 'period').value, 'weekly');
  assert.equal(select(2, 'period').value, 'global');
  failSave = true;
  await ids['apply-settings'].onclick();
  assert.equal(closed, false, 'failed saves leave settings open');
  assert.equal(ids['settings-error'].textContent, 'Save failed');
  assertWarnsOnUnload(true);
  failSave = false;
  await ids['apply-settings'].onclick();
  assert.equal(formatLayerPresets(presets), 'run:purple:weekly;run:blue:weekly;run:orange');
  assert.equal(closed, true);
  assertWarnsOnUnload(false);

  select(2, 'period').value = 'weekly';
  await select(2, 'period').onchange();
  assert.equal(ids['apply-settings'].disabled, false);
  await ids['apply-settings'].onclick();
  assert.equal(formatLayerPresets(presets), 'run:purple:weekly;run:blue:weekly;run:orange:weekly');

  await list.children[0].querySelector('.layer-remove').onclick();
  assert.equal(list.children.length, 2);
  assert.equal(select(0, 'period').value, 'weekly');
  await ids['reset-settings'].onclick();
  assert.equal(list.children.length, 1);
  assert.equal(select(0, 'period').value, 'global');
  assert.equal(ids['apply-settings'].disabled, false, 'reset stays unsaved until Apply');
  assert.equal(presets.length, 3, 'reset must not overwrite saved layers');
  await ids['apply-settings'].onclick();

  assert.ok(!select(0, 'color').options.some((option) => option.value === 'grayscale'));
  await ids['gradients-tab'].onclick();
  assert.equal(ids['layers-panel'].hidden, true);
  assert.equal(ids['gradients-panel'].hidden, false);
  assert.equal(ids['gradients-tab']['aria-selected'], 'true');
  ids['gradients-tab'].onkeydown({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(ids['layers-tab'].focused, true);
  assert.equal(ids['layers-panel'].hidden, false);
  const gradientList = ids['gradient-list'];
  assert.equal(gradientList.children.length, Object.keys(PALETTES).length);
  const builtinColors = COLOR_OPTIONS.filter(([id]) => id in PALETTES);
  for (const [index, [id]] of builtinColors.entries()) {
    const item = gradientList.children[index];
    assert.equal(item.querySelector('.gradient-edit'), undefined);
    assert.equal(item.querySelector('.gradient-remove'), undefined);
    assert.equal(item.querySelector('.gradient-label').textContent, builtinColors[index][1]);
    const preview = item.querySelector('canvas');
    assert.equal(preview.width, 256);
    assert.equal(preview.height, 10);
    assert.equal(Buffer.from(preview.image.data.slice(0, 1024)).toString('hex'), PALETTES[id]);
  }

  await ids['add-gradient'].onclick();
  const customItem = (index = 0) => gradientList.children[Object.keys(PALETTES).length + index];
  assert.equal(customItem().querySelector('canvas').width, 256);
  assert.equal(customItem().querySelector('canvas').height, 10);
  const name = customItem().querySelector('.gradient-name');
  assert.equal(name['aria-description'], 'Maximum 20 characters');
  name.value = 'a'.repeat(20);
  await name.oninput();
  assert.equal(name.value, 'a'.repeat(20));
  name.value += 'b';
  await name.oninput();
  assert.equal(name.value, 'a'.repeat(20), 'names cannot exceed 20 characters');
  name.value = 'e\u0301'.repeat(21);
  await name.oninput();
  assert.equal(name.value, 'e\u0301'.repeat(20), 'names do not split combining characters');
  name.value = 'a'.repeat(21);
  await name.oninput({ isComposing: true });
  assert.equal(name.value, 'a'.repeat(21), 'active composition is not interrupted');
  await name.oncompositionend();
  assert.equal(name.value, 'a'.repeat(20), 'the limit is applied when composition finishes');
  name.value = 'Trail: colors; 🌲';
  await name.oninput();
  assert.equal(customItem().querySelector('.gradient-emoji'), undefined);
  assert.equal(select(0, 'color').options.find((option) => option.value === 'custom-1').textContent,
    'Trail: colors; 🌲');
  const stops = (index) => customItem(index).querySelectorAll('.gradient-stop');
  const input = (index, stop, kind) => stops(index)[stop].querySelector(`.gradient-stop-${kind}`);
  assert.equal(stops(0).length, 2);
  assert.equal(stops(0)[0].querySelector('.gradient-stop-remove').disabled, true);
  input(0, 0, 'color').value = '#123456';
  await input(0, 0, 'color').onchange();
  assert.deepEqual([...customItem().querySelector('canvas').image.data.slice(0, 4)],
    [18, 52, 86, 255]);
  input(0, 0, 'opacity').value = '20';
  input(0, 0, 'opacity').oninput();
  assert.equal(stops(0)[0].querySelector('output').value, '20%');
  await input(0, 0, 'opacity').onchange();
  assert.deepEqual([...customItem().querySelector('canvas').image.data.slice(0, 4)],
    [18, 52, 86, 51]);
  await stops(0)[0].querySelector('.gradient-stop-add').onclick();
  assert.equal(stops(0).length, 3);
  assert.equal(input(0, 1, 'color').value, '#899aab');
  assert.equal(input(0, 1, 'opacity').value, '60');
  const controls = customItem().querySelector('.gradient-controls');
  controls.children.reverse();
  await gradientSorting.get(controls).onEnd();
  assert.equal(input(0, 0, 'color').value, '#ffffff');
  assert.deepEqual([...customItem().querySelector('canvas').image.data.slice(0, 4)],
    [255, 255, 255, 255]);
  await stops(0)[1].querySelector('.gradient-stop-remove').onclick();
  assert.equal(stops(0).length, 2);

  await customItem().querySelector('.gradient-done').onclick();
  assert.equal(stops(0).length, 0);
  assert.equal(customItem().querySelector('.gradient-label').textContent, 'Trail: colors; 🌲');
  assert.ok(customItem().className.split(' ').includes('gradient-summary'));
  const customPreview = customItem().querySelector('canvas');
  assert.deepEqual([...customPreview.image.data.slice(0, 4)], [255, 255, 255, 255]);
  assert.deepEqual([...customPreview.image.data.slice(1020, 1024)], [18, 52, 86, 51]);
  select(0, 'color').value = 'custom-1';
  await select(0, 'color').onchange();
  assert.equal(list.children[0].querySelector('.gradient-controls'), undefined);
  await ids['add-layer'].onclick();
  select(1, 'period').value = 'weekly';
  await select(1, 'period').onchange();
  select(1, 'activity').value = 'all';
  await select(1, 'activity').onchange();
  select(1, 'color').value = 'custom-1';
  await select(1, 'color').onchange();
  await customItem().querySelector('.gradient-edit').onclick();
  assert.ok(!customItem().className.split(' ').includes('gradient-summary'));
  assert.equal(customItem().querySelector('canvas').width, 256);
  assert.equal(customItem().querySelector('canvas').height, 10);
  input(0, 0, 'color').value = '#abcdef';
  await input(0, 0, 'color').onchange();
  input(0, 1, 'opacity').value = '50';
  await input(0, 1, 'opacity').onchange();
  list.children.reverse();
  await sorting.onEnd();
  assert.equal(select(0, 'period').value, 'weekly');
  await ids['apply-settings'].onclick();
  assert.equal(presets[0].gradientId, 'custom-1');
  assert.deepEqual(presets[0].gradientStops, presets[1].gradientStops);
  assert.equal(presets[0].gradientStops[0].color, '#abcdef');
  assert.equal(Object.hasOwn(presets[0], 'gradientEmoji'), false);
  assert.equal(Object.hasOwn(gradients[0], 'emoji'), false);
  assert.equal(gradients[0].name, 'Trail: colors; 🌲');
  await onReady();
  assert.equal(ids['apply-settings'].disabled, true, 'saved gradients and periods must reload unchanged');
  assert.equal(select(0, 'color').value, 'custom-1');
  assert.equal(select(1, 'color').value, 'custom-1');
  assert.equal(input(0, 1, 'opacity').value, '50');
  select(1, 'period').value = 'weekly';
  await select(1, 'period').onchange();
  assert.equal(ids['apply-settings'].disabled, false);
  await ids['apply-settings'].onclick();
  assert.ok(presets.every((preset) => preset.period === 'weekly'));
  await onReady();
  assert.equal(ids['apply-settings'].disabled, true);
  assert.equal(input(0, 0, 'color').value, '#abcdef');
  const emptyName = customItem().querySelector('.gradient-name');
  emptyName.value = ' ';
  await emptyName.oninput();
  assert.equal(ids['apply-settings'].disabled, true, 'unnamed gradients cannot be saved');
  assertWarnsOnUnload(true);
  emptyName.value = 'Renamed';
  await emptyName.oninput();
  assert.equal(ids['apply-settings'].disabled, false);
  await customItem().querySelector('.gradient-done').onclick();
  assert.equal(customItem().querySelector('.gradient-label').textContent, 'Renamed');
  await ids['apply-settings'].onclick();
  await ids['reset-settings'].onclick();
  assert.equal(gradients.length, 1, 'resetting layers preserves custom palettes');
  assert.equal(select(0, 'color').value, 'orange');
  assert.equal(ids['apply-settings'].disabled, false);
  await ids['apply-settings'].onclick();

  await ids['add-gradient'].onclick();
  assertWarnsOnUnload(true);
  await ids['apply-settings'].onclick();
  assert.equal(gradients.length, 2, 'unused custom palettes are saved');
  await onReady();
  assert.equal(ids['apply-settings'].disabled, true);

  await customItem(1).querySelector('.gradient-done').onclick();
  const remove = () => customItem().querySelector('.gradient-remove');
  assert.equal(remove().textContent, '🗑️');
  assert.equal(remove()['aria-label'], 'Delete Renamed');
  assert.equal(remove().disabled, false);
  assert.deepEqual(customItem().querySelector('.gradient-actions').children.map((button) => button.className),
    ['gradient-edit', 'gradient-remove']);
  select(0, 'color').value = 'custom-1';
  await select(0, 'color').onchange();
  assert.equal(remove().disabled, true, 'a gradient in use cannot be deleted');
  assert.match(remove().title, /Choose another color/);
  await ids['add-layer'].onclick();
  select(1, 'activity').value = 'run';
  select(1, 'period').value = 'weekly';
  select(1, 'color').value = 'custom-1';
  await select(1, 'color').onchange();
  select(0, 'color').value = 'orange';
  await select(0, 'color').onchange();
  assert.equal(remove().disabled, true, 'every referencing layer must switch colors');
  select(1, 'color').value = 'custom-2';
  await select(1, 'color').onchange();
  assert.equal(remove().disabled, false);
  await ids['apply-settings'].onclick();
  await onReady();
  assert.equal(ids['apply-settings'].disabled, true);
  await remove().onclick();
  assert.equal(gradientList.children.length, Object.keys(PALETTES).length + 1);
  assert.equal(customItem().dataset.id, 'custom-2', 'deletion preserves other custom gradients');
  assert.equal(customItem().querySelector('.gradient-remove').disabled, true);
  assert.ok(list.children.every((item) =>
    !item.querySelector('.layer-color').options.some((option) => option.value === 'custom-1')));
  assert.equal(select(0, 'color').value, 'orange');
  assert.equal(select(1, 'color').value, 'custom-2');
  assert.equal(select(1, 'period').value, 'weekly');
  assert.equal(ids['apply-settings'].disabled, false, 'deleting an unused gradient enables Apply');
  assert.equal(gradients.length, 2, 'deletion is not persisted before Apply');
  await ids['apply-settings'].onclick();
  assert.equal(gradients.length, 1);
  assert.equal(gradients[0].id, 'custom-2');
  await onReady();
  assert.equal(gradientList.children.length, Object.keys(PALETTES).length + 1);
  assert.equal(customItem().dataset.id, 'custom-2');
  assert.equal(select(1, 'color').value, 'custom-2');
  assert.equal(ids['apply-settings'].disabled, true, 'deleted gradients stay deleted after reload');
  select(1, 'color').value = 'blue';
  await select(1, 'color').onchange();
  await customItem().querySelector('.gradient-remove').onclick();
  await ids['apply-settings'].onclick();
  await onReady();
  assert.equal(gradients.length, 0, 'the last custom gradient can be deleted');
  assert.equal(gradientList.children.length, Object.keys(PALETTES).length);

  const defaultOrder = getGradientOrder([]);
  const displayedOrder = () => gradientList.children.map((item) => item.dataset.id);
  assert.equal(paletteSorting.handle, '.gradient-reorder-handle');
  assert.equal(paletteSorting.draggable, '.gradient');
  assert.ok(gradientList.children.every((item) => item.querySelector('.gradient-reorder-handle')));
  gradientList.children.reverse();
  await paletteSorting.onEnd();
  assert.deepEqual(displayedOrder(), [...defaultOrder].reverse());
  assert.deepEqual(select(0, 'color').options.slice(1).map((option) => option.value), displayedOrder());
  assert.equal(select(0, 'color').value, 'orange', 'sorting preserves selected colors');
  assert.equal(ids['apply-settings'].disabled, false);
  await ids['apply-settings'].onclick();
  await onReady();
  assert.deepEqual(displayedOrder(), [...defaultOrder].reverse(), 'preset order persists');
  assert.equal(ids['apply-settings'].disabled, true);

  await ids['add-gradient'].onclick();
  const added = gradientList.children.find((item) => item.dataset.id === 'custom-3');
  await added.querySelector('.gradient-done').onclick();
  gradientList.children.reverse();
  await paletteSorting.onEnd();
  assert.equal(displayedOrder()[0], 'custom-3', 'custom and preset gradients can be interleaved');
  select(0, 'color').value = 'custom-3';
  await select(0, 'color').onchange();
  assert.equal(ids['reset-gradients'].disabled, true);
  select(1, 'color').value = 'custom-3';
  await select(1, 'color').onchange();
  select(0, 'color').value = 'orange';
  await select(0, 'color').onchange();
  assert.equal(ids['reset-gradients'].disabled, true, 'reset checks every referencing layer');
  await ids['apply-settings'].onclick();
  await onReady();
  assert.equal(displayedOrder()[0], 'custom-3', 'mixed order persists');
  select(1, 'color').value = 'blue';
  await select(1, 'color').onchange();
  assert.equal(ids['reset-gradients'].disabled, false);
  const currentPeriods = [select(0, 'period').value, select(1, 'period').value];
  await ids['reset-gradients'].onclick();
  assert.equal(gradients.length, 0, 'reset deletes custom gradients immediately');
  assert.deepEqual(displayedOrder(), defaultOrder);
  assert.deepEqual(gradientOrder, defaultOrder, 'reset persists the preset order immediately');
  assert.deepEqual(presets.map(({ color }) => color), ['orange', 'blue']);
  assert.deepEqual(presets.map(({ period }) => period), currentPeriods);
  assert.equal(ids['apply-settings'].disabled, true);
  await onReady();
  assert.deepEqual(displayedOrder(), defaultOrder);
  assert.equal(gradients.length, 0);
  gradientList.children.reverse();
  await paletteSorting.onEnd();
  assertWarnsOnUnload(true);
  await ids['reset-gradients'].onclick();
  assert.deepEqual(displayedOrder(), defaultOrder, 'reset also works without custom gradients');
  assert.equal(ids['apply-settings'].disabled, true);
  assertWarnsOnUnload(false);
  await ids['add-layer'].onclick();
  closed = false;
  confirmLeave = true;
  ids['close-settings'].onclick();
  assert.equal(confirmations, 2);
  assert.equal(closed, true, 'confirming discards edits without a second unload warning');
  assert.equal(beforeUnload, undefined);
});

// The settings popup's layer editor (src/popups/settings.js), on a fake DOM
// and `browser`. Run with `npm test`.

const STORED = 'all:orange;ride:purple;run:sunset';
let imports = 0;

// settings.html, with settings.js loaded fresh and the page loaded
async function openPopup(t, { storage = { layers: STORED }, version = '1.2.3' } = {}) {
  const document = new FakeDocument();
  document.body.appendChild(
    document.build([
      'div',
      {},
      ['span', { id: 'settings-title' }],
      ['span', { id: 'version' }],
      ['span', { id: 'login-status' }],
      ['button', { id: 'sign-out', hidden: true }],
      ['button', { id: 'help', dataset: { guide: 'README.md' } }],
      ['button', { id: 'close-settings' }],
      ['button', { id: 'reset-settings' }],
      ['ul', { id: 'layer-list' }],
      ['button', { id: 'add-layer', disabled: true }],
      ['button', { id: 'apply-settings', disabled: true }],
      ['div', { id: 'settings-tabs', hidden: true }],
      ['button', { id: 'layers-tab' }],
      ['button', { id: 'gradients-tab' }],
      ['div', { id: 'layers-panel' }],
      ['div', { id: 'gradients-panel', hidden: true }],
      ['ul', { id: 'gradient-list' }],
      ['button', { id: 'add-gradient', disabled: true }],
      ['button', { id: 'reset-gradients' }],
      ['div', { id: 'settings-error', hidden: true }],
    ])
  );
  const browser = createBrowser({ storage, version });
  const window = {
    innerHeight: 600,
    closed: false,
    close: () => (window.closed = true),
    addEventListener() {},
    removeEventListener() {},
  };
  setGlobals(t, { document, browser, window, navigator: { userAgent: 'node' } });
  t.mock.method(Sortable, 'create', () => {});

  await import(`../src/popups/settings.js?test=${imports++}`);
  await Promise.all(document.dispatch('DOMContentLoaded'));
  await settle();

  const $ = (id) => document.getElementById(id);
  assert.equal($('settings-error').hidden, true, $('settings-error').textContent);
  const items = () => $('layer-list').children;
  const click = async (element) => {
    await element.click();
    await settle();
  };
  return { document, browser, window, $, items, click };
}

// "activity:color" of each row, as it would be saved
const rows = (items) =>
  items().map((li) => `${li.querySelector('.activity').value}:${li.querySelector('.layer-color').value}`);

async function setActivity(li, value) {
  const select = li.querySelector('.activity');
  select.value = value;
  await select.onchange();
  await settle();
}

async function pickColor(li, label) {
  const picker = li.querySelector('.palette-picker');
  await picker.querySelector('.color-button').click();
  const option = picker.querySelectorAll('.palette-option')
    .find((o) => o.querySelector('span').textContent === label);
  assert.ok(option, `Palette "${label}" is available`);
  await option.click();
  await settle();
}

test('RGB layer settings edit channels independently and persist through Apply and reopening', async (t) => {
  const popup = await openPopup(t);
  let item = popup.items()[0];
  item.querySelector('.layer-period').value = 'channels';
  await item.querySelector('.layer-period').onchange();
  item = popup.items()[0];
  assert.equal(item.querySelector('.palette-picker'), null);
  assert.equal(popup.$('apply-settings').disabled, true);
  assert.equal(item.querySelectorAll('.channel-row').length, 3);
  const row = (key) => popup.items()[0].querySelectorAll('.channel-row')
    .find((node) => node.dataset.channel === key);
  for (const [key, activity, period] of [
    ['red', 'run', 'global'], ['green', 'sport_Run', 'weekly'],
  ]) {
    row(key).querySelector('.activity').value = activity;
    await row(key).querySelector('.activity').onchange();
    assert.equal(row(key).querySelector('.layer-period').disabled, false);
    row(key).querySelector('.layer-period').value = period;
    await row(key).querySelector('.layer-period').onchange();
  }
  assert.equal(row('blue').querySelector('.layer-period').disabled, true);
  assert.equal(popup.$('apply-settings').disabled, false);
  await popup.click(popup.$('apply-settings'));
  const stored = await popup.browser.storage.local.get('layers');
  assert.deepEqual(parseLayerPresets(stored.layers)[0], {
    type: 'channels',
    channels: {
      red: { activity: 'run', period: 'global' },
      green: { activity: 'sport_Run', period: 'weekly' },
      blue: null,
    },
  });
  const reopened = await openPopup(t, { storage: stored });
  assert.equal(reopened.items()[0].querySelector('.layer-period').value, 'channels');
  const channelRows = reopened.items()[0].querySelectorAll('.channel-row');
  assert.equal(channelRows[0].querySelector('.activity').value, 'run');
  assert.equal(channelRows[1].querySelector('.activity').value, 'sport_Run');
  assert.equal(channelRows[1].querySelector('.layer-period').value, 'weekly');
  assert.equal(reopened.$('apply-settings').disabled, true);
});

test('RGB layer validation, serialization, and availability preserve independent periods', () => {
  const layer = {
    type: 'channels',
    channels: {
      red: { activity: 'run', period: 'global' },
      green: { activity: 'sport_Run', period: 'weekly' },
      blue: { activity: 'sport_Hike', period: 'personal', personalFilters: {
        filterByDate: true, filter_start: '2026-12-01', filter_end: '2026-12-24',
      } },
    },
  };
  assert.equal(validateLayerPresets([layer]), true);
  assert.deepEqual(parseLayerPresets(formatLayerPresets([layer])), [layer]);
  for (const channels of [
    {}, { red: null }, { red: { activity: 'bad', period: 'global' } },
    { red: { activity: 'run', period: 'bad' } },
    { red: { activity: 'run', period: 'personal', personalFilters: { filterByDate: true } } },
  ]) assert.equal(validateLayerPresets([{ type: 'channels', channels }]), false);
  assert.deepEqual(getLayerConfigs([layer], false, 'test'), []);
  assert.deepEqual(getLayerConfigs([layer], true, 'test'), []);
  const configs = getLayerConfigs([layer, layer], true, 'test', true, true, '12345');
  assert.equal(configs[0].personal, true);
  assert.deepEqual(configs[0].zoomExtent, [0, 14]);
  assert.notEqual(configs[0].id, configs[1].id);
  const templates = JSON.parse(decodeURIComponent(new URL(configs[0].template).hash.slice(17)));
  assert.match(templates[0], /globalheat\/run\/grayscale/);
  assert.match(templates[1], /weeklyheat\/.*sport_types=sport_Run/);
  assert.match(templates[2], /filter_start=2026-12-01&filter_end=2026-12-24/);
  const [fallback] = getLayerConfigs([{
    type: 'channels', channels: { red: { activity: 'run', period: 'global' } },
  }], false, 'test');
  assert.match(fallback.template, /heatmap-fallback\.png/);
  assert.equal(new URL(fallback.template).hash, '');
});

test('the popup shows the stored layers, the version and the login status', async (t) => {
  const { $, items } = await openPopup(t, { version: '0.17.0' });
  assert.equal($('settings-title').textContent, 'Strava Heatmap');
  assert.equal($('version').textContent, 'v0.17.0');
  assert.deepEqual(rows(items), ['all:orange', 'ride:purple', 'run:sunset']);
  assert.equal($('login-status').textContent, 'Not logged in to Strava');
  assert.equal($('login-status').classList.contains('logged-in'), false);
  assert.equal($('sign-out').hidden, true);
  assert.equal($('apply-settings').disabled, true, 'nothing changed yet');
  assert.equal($('add-layer').disabled, false);
});

test('each layer offers all activities, including those used by other layers', async (t) => {
  const { items } = await openPopup(t);
  const disabled = (li) =>
    li.querySelectorAll('option').filter((o) => o.disabled && o.value).map((o) => o.value);
  assert.deepEqual(disabled(items()[0]), []);

  await setActivity(items()[1], 'sport_MountainBikeRide');
  assert.deepEqual(disabled(items()[0]), []);
  await setActivity(items()[0], 'sport_MountainBikeRide');
  assert.deepEqual(rows(items), [
    'sport_MountainBikeRide:orange', 'sport_MountainBikeRide:purple', 'run:sunset',
  ]);
  assert.equal(items()[0].querySelector('.activity').classList.contains('invalid'), false);
});

test('logged in, Sign out opens the Strava logout and closes the popup', async (t) => {
  const { $, browser, window, click } = await openPopup(t, {
    storage: { layers: STORED, credentials: 'cookies' },
  });
  assert.equal($('login-status').textContent, 'Logged in to Strava');
  assert.equal($('login-status').classList.contains('logged-in'), true);
  assert.equal($('sign-out').hidden, false);

  await click($('sign-out'));
  assert.deepEqual(browser.tabs.created, [{ url: 'https://www.strava.com/logout?ext=true' }]);
  assert.equal(window.closed, true);
});

test('Help opens the README of this version and closes the popup', async (t) => {
  const { $, browser, window, click } = await openPopup(t, { version: '0.17.0' });
  await click($('help'));
  assert.deepEqual(browser.tabs.created, [
    { url: 'https://github.com/tjasz/strava-heatmap-extension/blob/v0.17.0/README.md' },
  ]);
  assert.equal(window.closed, true);
});

test('a new layer starts with no activity or color, and Apply waits for both', async (t) => {
  const { $, items, click, browser, window } = await openPopup(t);
  await click($('add-layer'));
  const added = items()[3];
  assert.equal(added.querySelector('.activity').value, '');
  assert.equal(added.querySelector('.activity').classList.contains('invalid'), true);
  assert.equal(added.querySelector('.layer-color').value, '');
  assert.match(added.querySelector('.color-button').textContent, /Pick a Color/);
  assert.equal($('apply-settings').disabled, true);

  await setActivity(items()[3], 'sport_Hike');
  assert.equal($('apply-settings').disabled, true, 'still no color');

  await pickColor(items()[3], 'Pink');
  assert.equal($('apply-settings').disabled, false);

  await click($('apply-settings'));
  assert.equal(browser.storage.data.layers, `${STORED};sport_Hike:pink`);
  assert.equal(window.closed, true);
});

test('a popup has at most 8 layers', async (t) => {
  const { $, items, click } = await openPopup(t);
  for (let i = 0; i < 5; i++) await click($('add-layer'));
  assert.equal(items().length, 8);
  assert.equal($('add-layer').disabled, true);
});

test('removing layers, down to the last one', async (t) => {
  const { $, items, click, browser } = await openPopup(t);
  await click(items()[1].querySelector('.layer-remove'));
  assert.deepEqual(rows(items), ['all:orange', 'run:sunset']);
  assert.equal($('apply-settings').disabled, false);

  await click(items()[1].querySelector('.layer-remove'));
  assert.equal(items()[0].querySelector('.layer-remove').disabled, true, 'the last layer stays');

  await click($('apply-settings'));
  assert.equal(browser.storage.data.layers, 'all:orange');
});

test('Reset to Defaults is only saved with Apply changes', async (t) => {
  const { $, items, click, browser, window } = await openPopup(t);
  await click($('reset-settings'));
  assert.deepEqual(rows(items), [
    'all:orange',
    'ride:purple',
    'run:sunset',
    'water:blue',
    'winter:highcontrast',
  ]);
  assert.equal(browser.storage.data.layers, STORED);
  assert.equal(window.closed, false);

  await click($('apply-settings'));
  assert.equal(
    browser.storage.data.layers,
    'all:orange;ride:purple;run:sunset;water:blue;winter:highcontrast'
  );
});

test('moving a layer with the arrow keys keeps the focus on its handle', async (t) => {
  const { $, items, document } = await openPopup(t);
  const handle = items()[2].querySelector('.drag-handle');
  handle.focus();
  handle.onkeydown({ key: 'ArrowUp', preventDefault() {} });
  await settle();
  assert.deepEqual(rows(items), ['all:orange', 'run:sunset', 'ride:purple']);
  // Not assert.equal: printing elements would take the whole page
  assert.ok(document.activeElement === items()[1].querySelector('.drag-handle'), 'focus on the moved handle');
  assert.equal($('apply-settings').disabled, false);

  document.activeElement.onkeydown({ key: 'ArrowDown', preventDefault() {} });
  await settle();
  assert.deepEqual(rows(items), ['all:orange', 'ride:purple', 'run:sunset']);
  // Not assert.equal: printing elements would take the whole page
  assert.ok(document.activeElement === items()[2].querySelector('.drag-handle'), 'focus on the moved handle');
  assert.equal($('apply-settings').disabled, true, 'back to the stored order');
});

test('changing a color enables Apply, changing it back disables it', async (t) => {
  const { $, items } = await openPopup(t);
  await pickColor(items()[0], 'Blue');
  assert.equal($('apply-settings').disabled, false);
  await pickColor(items()[0], 'Orange');
  assert.equal($('apply-settings').disabled, true);
});
