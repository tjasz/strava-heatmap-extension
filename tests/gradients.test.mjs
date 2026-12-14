import test from 'node:test';
import assert from 'node:assert/strict';
import { getLayerConfigs, parseLayerPresets } from '../src/clients/common/layers.js';
import {
  getGradientSettings, setGradientSettings, formatLayerPresets,
  validateCustomGradients, resolveGradientLayers, resetLayerPresets,
  requestLayerPresets,
  getGradientOrder,
} from '../src/background/layers.js';

const gradient = {
  id: 'custom-test',
  name: 'Forest: mist; 🌲',
  gradientStops: [
    { color: '#123456', opacity: 0 },
    { color: '#abcdef', opacity: 0.5 },
    { color: '#ffffff', opacity: 1 },
  ],
};

test('named gradients round-trip safely and update every referencing layer', async (t) => {
  const previous = globalThis.browser;
  const state = {};
  globalThis.browser = { storage: { local: {
    get: async () => structuredClone(state),
    set: async (value) => Object.assign(state, structuredClone(value)),
  } } };
  t.after(() => { globalThis.browser = previous; });
  const layers = ['global', 'weekly'].map((period) => ({
    activity: 'run', color: 'grayscale', gradientId: gradient.id,
    gradientStops: gradient.gradientStops, period,
    gradientName: gradient.name,
  }));
  await setGradientSettings(layers, [gradient]);
  const loaded = await getGradientSettings();
  assert.equal(formatLayerPresets(loaded.layers), formatLayerPresets(layers));
  assert.deepEqual(loaded.gradients, [gradient]);
  assert.deepEqual(parseLayerPresets(state.layers), loaded.layers);
  for (const legacy of [false, true]) {
    for (const config of getLayerConfigs(loaded.layers, true, 'test', false, legacy)) {
      assert.equal(config.emoji, undefined);
      assert.ok(config.name.endsWith(`Strava Heatmap All Foot Sports${config.id.endsWith('-weekly') ? ' (Weekly)' : ''}`));
      assert.ok(!config.name.includes('🌲'));
      assert.equal(config.gradientName, gradient.name);
      assert.ok(config.template.endsWith('#strava-gradient=12345600-abcdef80-ffffffff'));
    }
  }
  const changed = { ...gradient, name: 'Renamed gradient', gradientStops: gradient.gradientStops.slice(0, 2) };
  await setGradientSettings(loaded.layers, [changed]);
  assert.ok(parseLayerPresets(state.layers).every((layer) =>
    !Object.hasOwn(layer, 'gradientEmoji') && layer.gradientName === changed.name && layer.gradientStops.length === 2));
  delete state.layers;
  await resetLayerPresets();
  assert.deepEqual(state.gradients, [changed]);
  assert.equal((await getGradientSettings()).layers.length, 5);
});

test('client layer requests resolve names for already saved gradients without name metadata', async (t) => {
  const previous = globalThis.browser;
  const layers = [{ activity: 'run', color: 'grayscale', gradientId: gradient.id,
    gradientStops: gradient.gradientStops }];
  const state = { layers: formatLayerPresets(layers), gradients: [gradient] };
  globalThis.browser = { storage: { local: {
    get: async () => structuredClone(state),
    set: async () => assert.fail('named gradients do not need migration'),
  } } };
  t.after(() => { globalThis.browser = previous; });
  const loaded = parseLayerPresets(await requestLayerPresets());
  assert.equal(loaded[0].gradientName, gradient.name);
  assert.equal(getLayerConfigs(loaded, true, 'test')[0].gradientName, gradient.name);
});

test('old per-layer gradients migrate without losing independent stops or periods', async (t) => {
  const previous = globalThis.browser;
  const state = {
    layers: 'run:grayscale:#123456:#abcdef:0:0.5;run:grayscale:weekly:#ffffff,1|#000000,0.2',
  };
  let writes = 0;
  globalThis.browser = { storage: { local: {
    get: async () => structuredClone(state),
    set: async (value) => { writes++; Object.assign(state, structuredClone(value)); },
  } } };
  t.after(() => { globalThis.browser = previous; });
  const loaded = await getGradientSettings();
  assert.equal(loaded.gradients.length, 2);
  assert.ok(loaded.gradients.every((value) => !Object.hasOwn(value, 'emoji')));
  assert.notEqual(loaded.gradients[0].id, loaded.gradients[1].id);
  assert.deepEqual(loaded.gradients[0].gradientStops, gradient.gradientStops.slice(0, 2));
  assert.equal(loaded.layers[1].period, 'weekly');
  assert.deepEqual(loaded.layers[1].gradientStops, [
    { color: '#ffffff', opacity: 1 }, { color: '#000000', opacity: 0.2 },
  ]);
  assert.deepEqual(await getGradientSettings(), loaded);
  assert.equal(writes, 1, 'migration is persistent and idempotent');
});

test('legacy emoji fields are removed persistently without changing saved gradients or references', async (t) => {
  const previous = globalThis.browser;
  const legacyGradient = { ...gradient, emoji: '🌲' };
  const layers = [undefined, 'weekly', 'personal'].map((period) => ({
    activity: 'run', color: 'grayscale', ...(period === undefined ? {} : { period }),
    gradientId: gradient.id, gradientName: gradient.name,
    gradientStops: gradient.gradientStops,
  }));
  const legacyMetadata = encodeURIComponent(JSON.stringify({
    gradientId: gradient.id, gradientName: gradient.name, gradientEmoji: '🌲',
  }));
  const state = {
    layers: layers.map((layer) =>
      `${formatLayerPresets([layer]).split(':gradient=')[0]}:gradient=${legacyMetadata}`
    ).join(';'),
    gradients: [legacyGradient],
    gradientOrder: [gradient.id, ...getGradientOrder([]).toReversed()],
  };
  const order = [...state.gradientOrder];
  let writes = 0;
  globalThis.browser = { storage: { local: {
    get: async () => structuredClone(state),
    set: async (value) => { writes++; Object.assign(state, structuredClone(value)); },
  } } };
  t.after(() => { globalThis.browser = previous; });
  const loaded = await getGradientSettings();
  assert.deepEqual(loaded, { layers, gradients: [gradient], gradientOrder: order });
  assert.deepEqual(state.gradients, [gradient]);
  assert.deepEqual(parseLayerPresets(state.layers), layers);
  assert.deepEqual(await getGradientSettings(), loaded);
  assert.equal(writes, 1, 'emoji migration is persistent and idempotent');

  await setGradientSettings(layers.map((layer) => ({ ...layer, gradientEmoji: '🎨' })),
    [legacyGradient], order);
  assert.deepEqual(state.gradients, [gradient], 'saving legacy definitions drops emoji fields');
  assert.deepEqual(parseLayerPresets(state.layers), layers);
});

test('invalid gradients and missing references fail explicitly', async () => {
  assert.equal(validateCustomGradients([gradient]), true);
  assert.equal(validateCustomGradients([{ ...gradient, emoji: '🌲' }]), true);
  for (const invalid of [
    { ...gradient, name: ' ' },
    { ...gradient, gradientStops: [gradient.gradientStops[0]] },
    { ...gradient, gradientStops: [{ color: '#bad', opacity: 2 }, gradient.gradientStops[0]] },
  ]) assert.equal(validateCustomGradients([invalid]), false);
  assert.equal(validateCustomGradients([gradient, gradient]), false);
  assert.throws(() => resolveGradientLayers([
    { activity: 'all', color: 'grayscale', gradientId: 'missing' },
  ], [gradient]), /Unknown gradient/);
  await assert.rejects(setGradientSettings([], [{ ...gradient, name: '' }]), /Invalid/);
});

test('gradient order defaults, persists mixed ordering, and resets atomically', async (t) => {
  const previous = globalThis.browser;
  const state = { layers: 'run:orange:weekly', gradients: [gradient] };
  globalThis.browser = { storage: { local: {
    get: async () => structuredClone(state),
    set: async (value) => Object.assign(state, structuredClone(value)),
  } } };
  t.after(() => { globalThis.browser = previous; });
  const defaults = getGradientOrder([]);
  const loaded = await getGradientSettings();
  assert.deepEqual(loaded.gradientOrder, [...defaults, gradient.id]);
  const order = [gradient.id, ...defaults.toReversed()];
  await setGradientSettings(loaded.layers, loaded.gradients, order);
  assert.deepEqual((await getGradientSettings()).gradientOrder, order);
  assert.deepEqual(getGradientOrder([], order), defaults.toReversed(), 'deleted IDs are removed');
  assert.deepEqual(getGradientOrder([gradient], defaults.slice(1)),
    [...defaults.slice(1), defaults[0], gradient.id], 'new gradients and presets are appended');
  await setGradientSettings(loaded.layers, [], defaults);
  const reset = await getGradientSettings();
  assert.deepEqual(reset.gradients, []);
  assert.deepEqual(reset.gradientOrder, defaults);
  assert.deepEqual(reset.layers, loaded.layers);
  for (const invalid of [null, 'orange', ['orange', 'orange'], [1]]) {
    await assert.rejects(setGradientSettings(loaded.layers, [], invalid), /Invalid gradient order/);
  }
  assert.deepEqual((await getGradientSettings()).gradientOrder, defaults, 'invalid order cannot corrupt storage');
});
