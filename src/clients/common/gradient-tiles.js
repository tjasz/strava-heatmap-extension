import { PALETTES } from './palettes.js';
import { createWeeklyTileLoader, isWeeklyTile } from './weekly-tiles.js';

const PALETTE_RAMPS = Object.fromEntries(
  Object.entries(PALETTES).map(([name, ramp]) => [
    name,
    ramp.match(/.{8}/g).map(hexToRgba),
  ])
);

const GRADIENT_HASH_PATTERN =
  /(?:^|&)strava-gradient=([0-9a-f]{6}(?:[0-9a-f]{2})?(?:-[0-9a-f]{6}(?:[0-9a-f]{2})?)+)(?:&|$)/i;

function getGradient(url) {
  if (typeof url !== 'string') return null;

  const hashIndex = url.indexOf('#');
  if (hashIndex === -1) return null;

  const match = url.slice(hashIndex + 1).match(GRADIENT_HASH_PATTERN);
  if (!match) return null;

  return match[1].split('-').map(hexToRgba);
}

function hexToRgba(hex) {
  const rgba = [0, 2, 4].map((offset) =>
    Number.parseInt(hex.slice(offset, offset + 2), 16)
  );
  rgba.push(hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) : 255);
  return rgba;
}

function getColorRamp(url, recolorPalettes) {
  if (
    typeof url !== 'string' ||
    !/^https:\/\/(?:content-[a-c]\.strava\.com\/(?:identified\/globalheat|weeklyheat)\/|personal-heatmaps-external\.strava\.com\/tiles\/)/.test(url)
  ) return null;

  const channelMatch = new URL(url).hash.match(/(?:^#|&)strava-channels=([^&]+)/);
  if (channelMatch) {
    const channels = JSON.parse(decodeURIComponent(channelMatch[1]));
    if (!Array.isArray(channels) || channels.length !== 3 ||
        !channels.some((source) => source !== null) ||
        channels.some((source) => source !== null && (
          typeof source !== 'string' ||
          !/^https:\/\/(?:content-[a-c]\.strava\.com\/(?:identified\/globalheat|weeklyheat)\/|personal-heatmaps-external\.strava\.com\/tiles\/)/.test(source)
        ))) throw new Error('Invalid RGB channel tile sources.');
    return { channels };
  }
  const gradient = getGradient(url);
  if (gradient) return { stops: gradient, palette: false };
  if (!recolorPalettes) return null;

  const color = new URL(url).searchParams.get('heatmap-color');
  return Object.hasOwn(PALETTE_RAMPS, color)
    ? { stops: PALETTE_RAMPS[color], palette: true }
    : null;
}

// Named palettes are 256-entry ramps indexed directly by the red channel, so a
// flat lookup table avoids per-pixel interpolation.
const paletteTables = new WeakMap();
function getPaletteTable(stops) {
  let table = paletteTables.get(stops);
  if (!table) {
    table = new Uint8ClampedArray(256 * 4);
    stops.forEach((stop, index) => table.set(stop, index * 4));
    paletteTables.set(stops, table);
  }
  return table;
}

// Recoloured tiles are kept so panning back or re-zooming does not repeat the
// decode/recolour/encode work.
const RECOLOR_CACHE_LIMIT = 400;
const recolorCache = new Map();
function getCachedTile(key) {
  const blob = recolorCache.get(key);
  if (blob) {
    recolorCache.delete(key);
    recolorCache.set(key, blob);
  }
  return blob;
}
function cacheTile(key, blob) {
  recolorCache.set(key, blob);
  if (recolorCache.size > RECOLOR_CACHE_LIMIT) {
    recolorCache.delete(recolorCache.keys().next().value);
  }
}

async function recolorBlob(blob, { stops: gradient, palette }) {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Could not create a canvas context.');

    context.drawImage(bitmap, 0, 0);
    const imageData = context.getImageData(0, 0, bitmap.width, bitmap.height);
    const { data } = imageData;

    if (palette && gradient.length === 256) {
      const table = getPaletteTable(gradient);
      for (let offset = 0; offset < data.length; offset += 4) {
        const entry = data[offset] * 4;
        data[offset] = table[entry];
        data[offset + 1] = table[entry + 1];
        data[offset + 2] = table[entry + 2];
        data[offset + 3] = table[entry + 3];
      }
    } else for (let offset = 0; offset < data.length; offset += 4) {
      // Named palettes match the SVG filters: red indexes both color and alpha.
      const intensity = palette
        ? data[offset] / 255
        : (data[offset] + data[offset + 1] + data[offset + 2]) / (3 * 255);
      const scaledIntensity = intensity * (gradient.length - 1);
      const stopIndex = Math.min(
        Math.floor(scaledIntensity),
        gradient.length - 2
      );
      const segmentIntensity = scaledIntensity - stopIndex;
      const start = gradient[stopIndex];
      const end = gradient[stopIndex + 1];
      data[offset] = interpolate(start[0], end[0], segmentIntensity);
      data[offset + 1] = interpolate(start[1], end[1], segmentIntensity);
      data[offset + 2] = interpolate(start[2], end[2], segmentIntensity);
      data[offset + 3] = Math.round(
        (palette ? 1 : data[offset + 3] / 255) *
          interpolate(start[3], end[3], segmentIntensity)
      );
    }

    context.putImageData(imageData, 0, 0);
    return await new Promise((resolve, reject) => {
      canvas.toBlob(
        (result) =>
          result ? resolve(result) : reject(new Error('Could not encode tile PNG.')),
        'image/png'
      );
    });
  } finally {
    bitmap.close();
  }
}

function interpolate(start, end, intensity) {
  return Math.round(start + (end - start) * intensity);
}

async function mixChannelBlob(url, channels, fetchTile, options) {
  const coordinates = new URL(url).pathname.match(/\/(\d+)\/(\d+)\/(\d+)(?:@2x)?(?:\.png)?$/);
  if (!coordinates) throw new Error('Invalid RGB channel tile coordinates.');
  const requests = new Map();
  const blobs = await Promise.all(channels.map((template) => {
    if (template === null) return null;
    const source = template.replace('{z}', coordinates[1])
      .replace('{x}', coordinates[2]).replace('{y}', coordinates[3]);
    if (!requests.has(source)) {
      requests.set(source, (async () => {
        const response = await fetchTile(source, options);
        if (!response.ok) throw new Error(`Channel tile request failed with status ${response.status}.`);
        return response.blob();
      })());
    }
    return requests.get(source);
  }));
  const bitmaps = [];
  try {
    for (const blob of blobs) {
      bitmaps.push(blob?.size ? await createImageBitmap(blob) : null);
    }
    const first = bitmaps.find(Boolean);
    const canvas = document.createElement('canvas');
    canvas.width = first?.width ?? 512;
    canvas.height = first?.height ?? 512;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Could not create a canvas context.');
    const pixels = bitmaps.map((bitmap) => {
      if (!bitmap) return null;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    });
    const image = context.createImageData(canvas.width, canvas.height);
    const intensityOnly = new URL(url).searchParams.get('strava-intensity') === '1';
    for (let offset = 0; offset < image.data.length; offset += 4) {
      let strongest = 0;
      pixels.forEach((data, channel) => {
        const intensity = data && data[offset + 3] !== 0 ? data[offset] : 0;
        image.data[offset + channel] = intensity;
        strongest = Math.max(strongest, intensity);
      });
      if (intensityOnly) {
        image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = strongest;
      }
      image.data[offset + 3] = intensityOnly ? 255 : Math.round(Math.min(255, strongest * 8));
    }
    context.putImageData(image, 0, 0);
    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not encode tile PNG.')), 'image/png');
    });
  } finally {
    bitmaps.forEach((bitmap) => bitmap?.close());
  }
}

function installFetchInterceptor(nativeFetch, getColors) {
  window.fetch = async function (...args) {
    const input = args[0];
    const url =
      typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
    const gradient = getColors(url);
    if (!gradient) return nativeFetch(...args);

    if (gradient.channels) {
      let blob = getCachedTile(url);
      if (!blob) {
        const options = input instanceof Request
          ? { signal: input.signal, credentials: input.credentials, headers: input.headers, ...args[1] }
          : args[1];
        blob = await mixChannelBlob(url, gradient.channels, nativeFetch, options);
        cacheTile(url, blob);
      }
      return new Response(blob, { headers: { 'content-type': 'image/png' } });
    }
    const response = await nativeFetch(...args);
    if (!response.ok) return response;

    const blob = await response.blob();
    // No data here: an empty body can't be decoded, so hand back what Strava sent.
    // 204/205 must not carry a body, even an empty one.
    if (blob.size === 0) {
      return new Response(response.status === 204 || response.status === 205 ? null : blob, response);
    }
    const recolored = await recolorBlob(blob, gradient);
    const headers = new Headers(response.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');
    headers.set('content-type', 'image/png');

    return new Response(recolored, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

function installImageInterceptor(nativeFetch, getColors) {
  const imageStates = new WeakMap();
  const sourceDescriptor = Object.getOwnPropertyDescriptor(
    HTMLImageElement.prototype,
    'src'
  );
  const transparentTile =
    'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';

  function cancelPendingImage(image, source) {
    const state = imageStates.get(image);
    if (!state || (state.outputSource !== undefined && state.outputSource === source)) return;

    state.controller.abort();
    state.cleanupOutput?.();
    if (state.outputSource?.startsWith('blob:')) URL.revokeObjectURL(state.outputSource);
    image.style.visibility = state.visibility;
    imageStates.delete(image);
  }

  async function processImage(image, source) {
    if (source === null && imageStates.has(image)) return;

    const weekly = isWeeklyTile(source);
    const gradient = weekly ? getColorRamp(source, true) : getColors(source);
    if (!gradient && !weekly) {
      cancelPendingImage(image, source);
      return;
    }
    const previousState = imageStates.get(image);
    if (previousState?.source === source) return;
    cancelPendingImage(image, source);

    const state = {
      source,
      visibility: previousState?.visibility ?? image.style.visibility,
      outputSource: undefined,
      failed: false,
      controller: new AbortController(),
    };
    imageStates.set(image, state);
    image.style.visibility = 'hidden';

    try {
      let recolored = gradient ? getCachedTile(source) : undefined;
      if (!recolored) {
        if (gradient?.channels) {
          recolored = await mixChannelBlob(source, gradient.channels, nativeFetch, {
            signal: state.controller.signal,
          });
          cacheTile(source, recolored);
        } else {
          const response = await nativeFetch(source, { signal: state.controller.signal });
          if (!response.ok) {
            throw new Error(`Tile request failed with status ${response.status}.`);
          }
          const blob = await response.blob();
          if (gradient && blob.size === 0) {
            // Strava has no data here: show nothing instead of failing to decode.
            if (imageStates.get(image) !== state) return;
            image.style.visibility = state.visibility;
            imageStates.delete(image);
            sourceDescriptor.set.call(image, transparentTile);
            return;
          }
          recolored = gradient ? await recolorBlob(blob, gradient) : blob;
          if (gradient) cacheTile(source, recolored);
        }
      }
      if (imageStates.get(image) !== state) return;

      const objectUrl = URL.createObjectURL(recolored);
      state.outputSource = objectUrl;
      const onLoad = () => {
        state.cleanupOutput();
        if (imageStates.get(image) === state) {
          image.style.visibility = state.visibility;
          imageStates.delete(image);
        }
      };
      const onError = () => {
        state.cleanupOutput();
        if (imageStates.get(image) !== state) return;
        state.failed = true;
        state.outputSource = transparentTile;
        sourceDescriptor.set.call(image, transparentTile);
        console.warn('[StravaHeatmapExt] Could not decode heatmap tile.');
      };
      state.cleanupOutput = () => {
        image.removeEventListener('load', onLoad);
        if (weekly || gradient?.channels) image.removeEventListener('error', onError);
        URL.revokeObjectURL(objectUrl);
        state.outputSource = undefined;
        state.cleanupOutput = undefined;
      };
      image.addEventListener('load', onLoad, { once: true });
      if (weekly || gradient?.channels) image.addEventListener('error', onError, { once: true });
      sourceDescriptor.set.call(image, objectUrl);
    } catch (error) {
      if (state.controller.signal.aborted) return;
      if (imageStates.get(image) === state) {
        state.failed = true;
        if (weekly || gradient?.channels) {
          state.outputSource = transparentTile;
          sourceDescriptor.set.call(image, transparentTile);
        } else {
          image.style.visibility = state.visibility;
          sourceDescriptor.set.call(image, source);
        }
      }
      console.error('[StravaHeatmapExt] Failed to load heatmap tile.', error);
    }
  }

  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    ...sourceDescriptor,
    set(value) {
      const source = String(value);
      if (getColors(source) || isWeeklyTile(source)) {
        const state = imageStates.get(this);
        if (state?.source === source && state.failed && !isWeeklyTile(source)) {
          if (getColors(source)?.channels) return;
          sourceDescriptor.set.call(this, value);
          return;
        }
        processImage(this, source);
      } else {
        cancelPendingImage(this, source);
        sourceDescriptor.set.call(this, value);
      }
    },
  });

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        if (record.target instanceof HTMLImageElement) {
          const source = record.target.getAttribute('src');
          const state = imageStates.get(record.target);
          if (source === null) {
            cancelPendingImage(record.target);
          } else if (state?.source !== source || !state.failed) {
            processImage(record.target, source);
          }
        }
        continue;
      }
      for (const node of record.removedNodes ?? []) {
        if (!(node instanceof Element) || node.isConnected) continue;
        if (node instanceof HTMLImageElement) cancelPendingImage(node);
        else if (node.firstElementChild) {
          node.querySelectorAll('img').forEach((image) => cancelPendingImage(image));
        }
      }
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node instanceof HTMLImageElement) {
          processImage(node, node.getAttribute('src'));
        } else if (node.firstElementChild) {
          node
            .querySelectorAll('img')
            .forEach((image) => processImage(image, image.getAttribute('src')));
        }
      }
    }
  });

  observer.observe(document.documentElement, {
    attributeFilter: ['src'],
    attributes: true,
    childList: true,
    subtree: true,
  });
  document
    .querySelectorAll('img')
    .forEach((image) => processImage(image, image.getAttribute('src')));
}

export function installGradientTileRecoloring({ recolorPalettes = false } = {}) {
  if (window.__stravaGradientTileRecoloringInstalled) return;
  window.__stravaGradientTileRecoloringInstalled = true;

  const nativeFetch = window.fetch.bind(window);
  const fetchTile = createWeeklyTileLoader(nativeFetch);
  // 'images' recolours palette tiles shown as <img> only; fetch() callers
  // (snap, map sheets) still receive the original grayscale intensity tiles.
  // Mapbox GL (CalTopo 3D) loads tiles through fetch() and opts in with this marker.
  const getFetchColors = (url) =>
    getColorRamp(url, recolorPalettes === true || /[?&]recolor-fetch=1(?:&|#|$)/.test(url));
  const getImageColors = (url) => getColorRamp(url, Boolean(recolorPalettes));
  installFetchInterceptor(fetchTile, getFetchColors);
  installImageInterceptor(fetchTile, getImageColors);
}
