import assert from 'node:assert/strict';
import test from 'node:test';
import { installGradientTileRecoloring } from '../src/clients/common/gradient-tiles.js';
import { getLayerConfigs } from '../src/clients/common/layers.js';
import { PALETTES } from '../src/clients/common/palettes.js';

function setup(t, pixels, recolorPalettes = true, fetchTile) {
  const replace = (target, key, value) => {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(target, key, previous);
      else delete target[key];
    });
  };
  const requests = [];
  const blobs = [];
  const revoked = [];
  let observer;
  let closed = 0;
  const nativeFetch = async (...args) => {
    requests.push(args);
    if (fetchTile) return fetchTile(...args);
    return new Response(new Blob(['original']), {
      headers: { 'content-length': '8', 'content-encoding': 'gzip' },
    });
  };
  class Image {
    constructor() {
      this.style = { visibility: 'visible' };
      this.listeners = [];
      this.loaded = new Promise((resolve) => { this.resolveLoad = resolve; });
    }
    get src() { return this.source; }
    set src(value) {
      this.source = value;
      for (const { type, listener } of [...this.listeners]) {
        if (type === 'load') listener();
      }
      this.resolveLoad();
    }
    getAttribute() { return this.source ?? null; }
    addEventListener(type, listener) {
      this.listeners.push({ type, listener });
    }
    removeEventListener(type, listener) {
      this.listeners = this.listeners.filter((entry) => entry.type !== type || entry.listener !== listener);
    }
  }
  const messages = [];
  replace(globalThis, 'window', {
    fetch: nativeFetch, location: { origin: 'https://caltopo.com' },
    postMessage: (message) => messages.push(message),
  });
  replace(globalThis, 'HTMLImageElement', Image);
  replace(globalThis, 'Element', Image);
  replace(globalThis, 'MutationObserver', class {
    constructor(callback) { observer = callback; }
    observe() {}
  });
  replace(globalThis, 'createImageBitmap', async (blob) => {
    const data = typeof pixels === 'function' ? await pixels(blob) : pixels;
    return { data, width: data.length / 4, height: 1, close() { closed++; } };
  });
  replace(globalThis, 'document', {
    documentElement: {},
    querySelectorAll: () => [],
    createElement(name) {
      assert.equal(name, 'canvas');
      let output;
      let current;
      return {
        getContext: () => ({
          clearRect() {},
          drawImage(bitmap) { current = bitmap; },
          getImageData: () => ({ data: new Uint8ClampedArray(current.data) }),
          createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
          putImageData(image) { output = image.data; },
        }),
        toBlob(callback) { callback(new Blob([output], { type: 'image/png' })); },
      };
    },
  });
  replace(URL, 'createObjectURL', (blob) => {
    blobs.push(blob);
    return `blob:tile-${blobs.length}`;
  });
  replace(URL, 'revokeObjectURL', (url) => revoked.push(url));
  installGradientTileRecoloring({ recolorPalettes });
  return {
    requests, blobs, revoked, messages, Image,
    notify: (records) => observer(records),
    closed: () => closed,
  };
}

let tileSequence = 0;
const tile = (color, period = 'global', authenticated = true) => getLayerConfigs(
  [{ activity: 'ride', color, period }], authenticated, 'test', true, false, '12345'
)[0].template.replace('{z}', '12').replace('{x}', '1').replace('{y}', '2') +
  `&test-tile=${++tileSequence}`;
const bytes = async (blob) => [...new Uint8Array(await blob.arrayBuffer())];

const channelTile = (channels) => getLayerConfigs(
  [{ type: 'channels', channels }], true, 'test', true, false, '12345'
)[0].template.replace('{z}', '12').replace('{x}', '1').replace('{y}', '2') +
  `&test-tile=${++tileSequence}`;

test('RGB channels preserve source intensity and reach full opacity at 1/8 intensity', async (t) => {
  for (const mode of [false, true, 'images']) {
    await t.test(String(mode), async (t) => {
      const red = Array.from({ length: 256 }, (_, intensity) => [intensity, 17, 43, 128]).flat();
      const green = Array.from({ length: 256 }, (_, intensity) => [255 - intensity, 0, 0, intensity === 255 ? 0 : 255]).flat();
      const state = setup(t, bytes, mode, async (input) => {
        const url = typeof input === 'string' ? input : input.url;
        return new Response(new Blob([new Uint8Array(url.includes('/globalheat/run/') ? red : green)]));
      });
      const url = channelTile({
        red: { activity: 'run', period: 'global' },
        green: { activity: 'sport_Run', period: 'weekly' },
        blue: null,
      });
      const response = await window.fetch(new Request(url));
      const expected = Array.from({ length: 256 }, (_, intensity) => [
        intensity, 255 - intensity, 0, Math.min(255, Math.max(intensity, 255 - intensity) * 8),
      ]).flat();
      assert.deepEqual(await bytes(await response.blob()), expected);
      assert.equal(response.headers.get('content-type'), 'image/png');
      assert.equal(state.requests.length, 2);
      const sources = state.requests.map(([input]) => typeof input === 'string' ? input : input.url);
      assert.match(sources[0], /globalheat\/run\/grayscale\/12\/1\/2\.png/);
      assert.match(sources[1], /weeklyheat\/12\/1\/2\?sport_types=sport_Run/);
      assert.ok(sources.every((source) => !source.includes('#')));
      const image = new state.Image();
      image.src = url;
      await image.loaded;
      assert.deepEqual(await bytes(state.blobs[0]), expected);
      assert.equal(state.requests.length, 2, 'image reuses the composed tile');
      assert.equal(image.style.visibility, 'visible');
      assert.equal(state.closed(), 2);
    });
  }
  await t.test('single channel ramp and transparent source pixels', async (t) => {
    const state = setup(t, bytes, false, async () => new Response(new Blob([
      new Uint8Array([0, 0, 0, 255, 1, 0, 0, 255, 16, 0, 0, 255, 31, 0, 0, 255,
        32, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 0]),
    ])));
    const response = await window.fetch(channelTile({
      blue: { activity: 'sport_Run', period: 'personal' },
    }));
    assert.deepEqual(await bytes(await response.blob()), [
      0, 0, 0, 0, 0, 0, 1, 8, 0, 0, 16, 128, 0, 0, 31, 248,
      0, 0, 32, 255, 0, 0, 255, 255, 0, 0, 0, 0,
    ]);
    assert.match(state.requests[0][0], /tiles\/12345\/grayscale\/12\/1\/2@2x\.png/);
  });
});

test('RGB overlap is yellow, shared sources download once, and snapping gets strongest intensity', async (t) => {
  const state = setup(t, bytes, false, async () => new Response(new Blob([
    new Uint8Array([255, 255, 255, 255, 16, 16, 16, 255]),
  ])));
  const source = { activity: 'run', period: 'global' };
  const url = channelTile({ red: source, green: source });
  assert.deepEqual(await bytes(await (await window.fetch(url)).blob()), [
    255, 255, 0, 255, 16, 16, 0, 128,
  ]);
  assert.equal(state.requests.length, 1);
  const raw = new URL(url);
  raw.searchParams.set('strava-intensity', '1');
  assert.deepEqual(await bytes(await (await window.fetch(raw)).blob()), [
    255, 255, 255, 255, 16, 16, 16, 255,
  ]);
});

test('empty RGB sources are transparent and failures never return a partial composite', async (t) => {
  await t.test('empty source', async (t) => {
    setup(t, bytes, false, async () => new Response(null, { status: 204 }));
    const data = await bytes(await (await window.fetch(channelTile({
      red: { activity: 'run', period: 'global' },
    }))).blob());
    assert.ok(data.length > 0);
    assert.ok(data.every((value) => value === 0));
  });
  await t.test('failed source', async (t) => {
    const state = setup(t, bytes, false, async () => new Response(null, { status: 403 }));
    const url = channelTile({ red: { activity: 'run', period: 'global' } });
    await assert.rejects(window.fetch(url), /Channel tile request failed with status 403/);
    const image = new state.Image();
    image.src = url;
    await image.loaded;
    assert.match(image.src, /^data:image\/gif/);
    const count = state.requests.length;
    image.src = url;
    assert.equal(state.requests.length, count);
    assert.match(image.src, /^data:image\/gif/);
  });
});

test('fetch recoloring matches every RGBA entry of every preset for all periods', async (t) => {
  const pixels = Array.from({ length: 256 }, (_, red) => [red, 17, 43, 128]).flat();
  const state = setup(t, pixels);
  for (const [color, ramp] of Object.entries(PALETTES)) {
    for (const period of ['global', 'weekly', 'personal']) {
      const url = tile(color, period);
      const response = await window.fetch(new Request(url));
      assert.deepEqual(
        await bytes(await response.blob()),
        ramp.match(/../g).map((hex) => Number.parseInt(hex, 16)),
        `${color} ${period}`
      );
      assert.equal(response.headers.get('content-type'), 'image/png');
      assert.equal(response.headers.get('content-length'), null);
      assert.equal(response.headers.get('content-encoding'), null);
      assert.equal(state.requests.at(-1)[0].url, url);
    }
  }
  assert.equal(state.closed(), Object.keys(PALETTES).length * 3);
});

test('custom gradients retain interpolation and source alpha with either installation mode', async (t) => {
  for (const recolorPalettes of [false, true]) {
    await t.test(String(recolorPalettes), async (t) => {
      setup(t, [0, 0, 0, 128, 255, 255, 255, 128], recolorPalettes);
      const url = `${tile('pink')}#strava-gradient=12345600-abcdef80`;
      const response = await window.fetch(url);
      assert.deepEqual(await bytes(await response.blob()), [
        0x12, 0x34, 0x56, 0, 0xab, 0xcd, 0xef, 64,
      ]);
    });
  }
});

test('fallback fetches keep their original colors for every palette and installation mode', async (t) => {
  for (const recolorPalettes of [false, true, 'images']) {
    await t.test(String(recolorPalettes), async (t) => {
      const state = setup(t, [128, 128, 128, 255], recolorPalettes);
      for (const color of Object.keys(PALETTES)) {
        for (const period of ['global', 'weekly']) {
          const url = tile(color, period, false);
          assert.match(url, /\/heatmap-fallback\.png\?/);
          assert.equal(new URL(url).searchParams.get('heatmap-color'), null);
          const response = await window.fetch(new Request(url));
          assert.equal(await response.text(), 'original', `${color} ${period}`);
        }
      }
      assert.equal(state.closed(), 0);
    });
  }
});

test('custom gradients do not add recoloring metadata to logged-out fallback tiles', async (t) => {
  for (const recolorPalettes of [false, true, 'images']) {
    await t.test(String(recolorPalettes), async (t) => {
      const state = setup(t, [0, 0, 0, 255, 255, 255, 255, 255], recolorPalettes);
      for (const period of ['global', 'weekly']) {
        for (const legacy of [false, true]) {
          const [config] = getLayerConfigs([{
            activity: 'ride', color: 'grayscale', period,
            gradientStops: [
              { color: '#123456', opacity: 0 },
              { color: '#abcdef', opacity: 0.5 },
            ],
          }], false, 'test', true, legacy);
          assert.match(config.template, /\/heatmap-fallback\.png\?/);
          assert.equal(new URL(config.template).hash, '');
          assert.deepEqual(config.zoomExtent, [0, 20]);
          const response = await window.fetch(config.template);
          assert.equal(await response.text(), 'original');
        }
      }
      assert.equal(state.closed(), 0);
    });
  }
});

test('fallback image sources and attribute mutations bypass recoloring even with color metadata', async (t) => {
  for (const recolorPalettes of [false, true, 'images']) {
    await t.test(String(recolorPalettes), async (t) => {
      const state = setup(t, [128, 128, 128, 255], recolorPalettes);
      for (const mutation of [false, true]) {
        const requestCount = state.requests.length;
        const image = new state.Image();
        const url = `${tile('pink', 'global', false)}&heatmap-color=pink&recolor-fetch=1#strava-gradient=12345600-abcdef80`;
        if (mutation) {
          image.source = url;
          state.notify([{ type: 'attributes', target: image }]);
        } else {
          image.src = url;
        }
        assert.equal(image.style.visibility, 'visible');
        assert.equal(image.src, url);
        assert.equal(state.requests.length, requestCount);
        assert.equal(await (await window.fetch(url)).text(), 'original');
      }
      assert.equal(state.blobs.length, 0);
      assert.equal(state.closed(), 0);
    });
  }
});

test('CSS clients leave named Strava palettes untouched; unrelated and fallback URLs bypass recoloring', async (t) => {
  for (const recolorPalettes of [false, true]) {
    await t.test(String(recolorPalettes), async (t) => {
      const state = setup(t, [128, 128, 128, 255], recolorPalettes);
      const urls = [
        'https://example.com/weeklyheat/1/2/3?heatmap-color=pink',
        'https://raw.githubusercontent.com/example/fallback.png',
        'https://raw.githubusercontent.com/tjasz/strava-heatmap-extension/refs/tags/vtest/assets/heatmap-fallback.png?heatmap-color=pink',
        tile('unknown'),
        tile('unknown', 'global', false),
      ];
      if (!recolorPalettes) urls.push(tile('pink'));
      for (const url of urls) {
        assert.equal(await (await window.fetch(url)).text(), 'original');
      }
      assert.equal(state.closed(), 0);
    });
  }
});

test('fetch passes empty tiles through undecoded, with or without a body-less status', async (t) => {
  for (const status of [200, 204]) {
    await t.test(`status ${status}`, async (t) => {
      const state = setup(t, [128, 128, 128, 255], false, async () => new Response(
        status === 204 ? null : new Blob([]), { status },
      ));
      const response = await window.fetch(`${tile('pink')}&recolor-fetch=1`);
      assert.equal(response.status, status);
      assert.equal((await response.blob()).size, 0);
      assert.equal(state.closed(), 0);
    });
  }
});

test('recolor-fetch marker opts palette tiles into fetch recoloring on image-only clients', async (t) => {
  setup(t, [128, 128, 128, 255], false);
  assert.equal(await (await window.fetch(tile('pink'))).text(), 'original');
  const marked = await (await window.fetch(`${tile('pink')}&recolor-fetch=1`)).blob();
  assert.notEqual(await marked.text(), 'original');
});

test('image src and attribute mutations recolor presets and restore visibility', async (t) => {
  const state = setup(t, [128, 17, 43, 128], 'images');
  for (const mutation of [false, true]) {
    const image = new state.Image();
    const url = tile('pink', mutation ? 'weekly' : 'global');
    if (mutation) {
      image.source = url;
      state.notify([{ type: 'attributes', target: image }]);
    } else {
      image.src = url;
    }
    assert.equal(image.style.visibility, 'hidden');
    await image.loaded;
    assert.equal(image.style.visibility, 'visible');
    assert.equal(image.src, `blob:tile-${state.blobs.length}`);
    assert.deepEqual(
      await bytes(state.blobs.at(-1)),
      PALETTES.pink.slice(128 * 8, 129 * 8).match(/../g).map((hex) => parseInt(hex, 16))
    );
    assert.equal(state.revoked.at(-1), image.src);
  }
});

test('weekly CSS palette images are recolored after their source becomes a blob URL', async (t) => {
  const state = setup(t, [128, 17, 43, 128], false);
  const image = new state.Image();
  image.src = tile('pink', 'weekly');
  await image.loaded;
  assert.equal(image.style.visibility, 'visible');
  assert.deepEqual(await bytes(state.blobs[0]),
    PALETTES.pink.slice(128 * 8, 129 * 8).match(/../g).map((hex) => parseInt(hex, 16)));
});

test('weekly image failures stay hidden and load a transparent placeholder, without retrying auth or 404', async (t) => {
  for (const status of [401, 403, 404]) {
    await t.test(String(status), async (t) => {
      const state = setup(t, [], false, async () => new Response('failed', { status }));
      const image = new state.Image();
      image.src = tile('pink', 'weekly');
      await image.loaded;
      assert.equal(image.style.visibility, 'hidden');
      assert.match(image.src, /^data:image\/gif/);
      assert.equal(state.requests.length, 1);
      assert.deepEqual(state.messages, status === 404 ? [] :
        [{ type: 'stravaHeatmapTileError', status }]);
      image.src = 'https://example.com/image.png';
      assert.equal(image.style.visibility, 'visible');
    });
  }
});

test('discarding one weekly image leaves a shared download alive until all consumers cancel', async (t) => {
  let signal;
  const state = setup(t, [], false, async (_input, options) => {
    signal = options.signal;
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const images = [new state.Image(), new state.Image()];
  const url = tile('pink', 'weekly');
  for (const image of images) image.src = url;
  assert.equal(state.requests.length, 1);
  images[0].isConnected = false;
  images[0].querySelectorAll = () => [];
  state.notify([{ removedNodes: [images[0]], addedNodes: [] }]);
  assert.equal(signal.aborted, false);
  images[1].src = 'https://example.com/replacement.png';
  assert.equal(signal.aborted, true);
  await new Promise(setImmediate);
  assert.equal(state.blobs.length, 0);
});

test('a replaced weekly image never receives a stale download', async (t) => {
  let resolve;
  const state = setup(t, [], false, () => new Promise((done) => { resolve = done; }));
  const image = new state.Image();
  image.src = tile('pink', 'weekly');
  image.src = 'https://example.com/replacement.png';
  resolve(new Response('tile'));
  await new Promise(setImmediate);
  assert.equal(image.src, 'https://example.com/replacement.png');
  assert.equal(image.style.visibility, 'visible');
  assert.equal(state.blobs.length, 0);
});

test('removing the src attribute cancels a pending weekly tile', async (t) => {
  let signal;
  const state = setup(t, [], false, async (_input, options) => {
    signal = options.signal;
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const image = new state.Image();
  image.src = tile('pink', 'weekly');
  state.notify([{ type: 'attributes', target: image }]);
  assert.equal(signal.aborted, true);
  await new Promise(setImmediate);
});
