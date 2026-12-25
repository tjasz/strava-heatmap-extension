import { resetCredentials, expireCredentials } from './credentials.js';
import { getDocUrl, isDevelopment } from '../extension.js';
import { getLayerPresets } from './layers.js';
import { openLogin, openLogout } from './tabs.js';
import { showNotification } from './notifications.js';
import { getLayerIds, getLayerName, PERSONAL_FILTER_DEFAULTS, validPersonalDateRange } from '../clients/common/layers.js';

function isGeotab(page) {
  return page?.hostname === 'tjasz.github.io' &&
    (page.pathname === '/geotab' || page.pathname.startsWith('/geotab/'));
}

function isBrouter(page) {
  return page?.hostname === 'brouter.de' &&
    (page.pathname === '/brouter-web' || page.pathname.startsWith('/brouter-web/'));
}

// Share just the map view. Editor URLs can also contain selections or GPX files.
function stravaMapUrl(tabUrl) {
  const base = 'https://www.strava.com/maps/global-heatmap';
  if (!tabUrl) return base;
  const page = new URL(tabUrl);
  const { hostname, hash } = page;
  const osm = hostname === 'www.openstreetmap.org';
  const caltopo = hostname === 'caltopo.com' || hostname === 'www.caltopo.com';
  const geotab = isGeotab(page);
  const brouter = isBrouter(page);
  if (!osm && !caltopo && !geotab && !brouter && hostname !== 'gpx.studio' && hostname !== 'dev.gpx.studio') return base;
  const params = new URLSearchParams(geotab ? page.search : hash.slice(1));
  const view = caltopo || geotab
    ? `${params.get('z') ?? ''}/${params.get('ll')?.replace(',', '/') ?? ''}`
    : osm || brouter ? params.get('map') : hash.slice(1);
  const fields = view?.split('/');
  if (!fields || fields.length < 3 || fields.slice(0, 3).some((field) => !field.trim()))
    return base;
  const [zoom, lat, lon] = fields.map(Number);
  if (![zoom, lat, lon].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return base;
  // Leaflet-based maps and OSM use a 256 px world; Strava uses 512 px.
  const scale = Math.max(0, Math.min(22, zoom - (osm || caltopo || geotab || brouter ? 1 : 0)));
  return `${base}#${scale}/${lat}/${lon}`;
}

const sportGroups = {
  all: 'All',
  run: 'RunLike',
  ride: 'RideLike',
  water: 'WaterLike',
  winter: 'WinterLike',
};

async function openStrava(tab) {
  let base = stravaMapUrl(tab?.url);
  const page = tab?.url && new URL(tab.url);
  const caltopo = ['caltopo.com', 'www.caltopo.com'].includes(page?.hostname);
  const brouter = isBrouter(page);
  let ids = [];
  let opacities = {};
  let overlayOpacity;
  if (page?.hostname === 'www.openstreetmap.org') {
    ids = new URLSearchParams(page.hash.slice(1)).get('overlays')?.split(',') ?? [];
  }
  if (isGeotab(page)) {
    ids = page.searchParams.get('o')?.split(',') ?? [];
  }
  if (tab?.id != null && (caltopo || brouter ||
      ['www.openstreetmap.org', 'gpx.studio', 'dev.gpx.studio'].includes(page?.hostname))) {
    try {
      const state = await browser.tabs.sendMessage(tab.id, {
        type: caltopo || brouter ? 'stravaMapState' : 'visibleHeatmaps',
      });
      const selected = caltopo ? state?.ids : brouter ? undefined : state;
      if (Array.isArray(selected)) ids = selected;
      if (caltopo) opacities = state?.opacities ?? {};
      if (brouter) overlayOpacity = state?.opacity;
      if (caltopo && state?.view) {
        const { zoom, lat, lon } = state.view;
        if ([zoom, lat, lon].every(Number.isFinite) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
          base = `${base.split('#')[0]}#${Math.max(0, Math.min(22, zoom))}/${lat}/${lon}`;
        } else {
          console.warn('[StravaHeatmapExt] Invalid CalTopo map view; using the URL location.');
        }
      }
    } catch (error) {
      console.warn('[StravaHeatmapExt] Could not read the map state; using the URL and default opacity.', error);
    }
  }
  const presets = await getLayerPresets();
  const layerIds = getLayerIds(presets);
  // BRouter stores overlay labels, including invisible sorting prefixes, not IDs.
  const names = isBrouter(page)
    ? (new URLSearchParams(page.hash.slice(1)).get('map')?.split('/')[3]?.split(',') ?? [])
      .map((name) => name.replace(/^\u{E0020}+/u, ''))
    : [];
  const layers = presets.flatMap((layer, index) => {
    const id = layerIds[index];
    if (!ids.includes(id) && !names.includes(getLayerName(layer.activity, layer.period))) return [];
    let opacity = (caltopo ? opacities[id] : overlayOpacity) ?? 1;
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
      console.warn('[StravaHeatmapExt] Invalid shared heatmap opacity; using full opacity.', id, opacity);
      opacity = 1;
    }
    return [{ ...layer, opacity }];
  });
  if (!layers.length) return browser.tabs.create({ url: base });

  const groups = new Map();
  for (const layer of layers) {
    const group = groups.get(layer.activity) ?? [];
    if (group.some((other) => (other.period ?? 'global') === (layer.period ?? 'global'))) {
      await showNotification({
        message: 'Cannot open duplicate sport and heatmap types. Remove duplicate layers in the extension settings.',
        autoClose: false,
      });
      return;
    }
    group.push(layer);
    groups.set(layer.activity, group);
  }

  const personalLayers = layers.filter(({ period }) => period === 'personal');
  if (personalLayers.some(({ personalFilters }) =>
    personalFilters?.filterByDate && !validPersonalDateRange(personalFilters))) {
    await showNotification({
      message: 'Cannot open Personal heatmaps with an invalid date range. Check Activity Filters in the extension settings.',
      autoClose: false,
    });
    return;
  }
  if (personalLayers.some(({ personalFilters }) =>
    personalFilters?.include_everyone === false || personalFilters?.include_followers_only === false)) {
    await showNotification({
      message: 'Strava cannot exclude Everyone or Followers Only activities. They will remain included; other Personal filters are copied.',
      autoClose: false,
    });
  }

  // Strava supports one sport per map; weekly heatmaps have a fixed palette.
  for (const [index, [activity, group]] of [...groups].entries()) {
    const url = new URL(base);
    url.pathname = `/maps/${group.map(({ period = 'global' }) => `${period}-heatmap`).join('/')}`;
    url.searchParams.set('sport', sportGroups[activity] ?? activity.replace(/^sport_/, ''));
    for (const { color, period = 'global', personalFilters, opacity } of group) {
      const palette = color.replace(/_dark$/, '');
      if (period !== 'weekly' && palette !== 'bluered' && palette !== 'grayscale') {
        url.searchParams.set(period === 'personal' ? 'pColor' : 'gColor', palette);
      }
      if (period === 'personal') {
        const filters = { ...PERSONAL_FILTER_DEFAULTS, ...personalFilters };
        // Strava's inclusion flag is the inverse of our exclusion flag.
        url.searchParams.set('pHidden', String(!filters.respect_privacy_zones));
        url.searchParams.set('pPrivate', String(filters.include_only_me));
        url.searchParams.set('pCommutes', String(filters.include_commutes));
        url.searchParams.set('pDate', filters.filterByDate
          ? `${filters.filter_start}_${filters.filter_end}` : 'ALL_TIME');
      }
      url.searchParams.set(`${{ global: 'g', weekly: 'w', personal: 'p' }[period]}Opacity`, String(Math.round(opacity * 100)));
    }
    url.hash = `${url.hash.slice(1)}?stravaHeatmap=1`;
    await browser.tabs.create({ url: url.href, active: index === 0 });
  }
}

const CONTEXT_MENU_ITEMS = [
  {
    id: 'openStrava',
    title: 'Open in Strava',
    action: openStrava,
  },
  {
    id: 'about',
    title: `About this Extension`,
    action: () => browser.tabs.create({ url: `src/about/index.html` }),
  },
  {
    id: 'help',
    title: 'Help',
    action: () => browser.tabs.create({ url: getDocUrl('README.md') }),
  },
  {
    id: 'separator1',
    title: null,
  },
  {
    id: 'account',
    title: 'Log in to Strava',
    titleAuth: 'Sign out from Strava',
    action: async (tab) => {
      const { credentials } = await browser.storage.local.get('credentials');
      return credentials ? openLogout() : openLogin(tab.id);
    },
  },
  {
    id: 'resetCookies',
    title: 'Reset Heatmap Login',
    action: () => resetCredentials(),
    requiresAuth: true,
  },
  ...(isDevelopment()
    ? [
        {
          id: 'expireCookies',
          title: '🤖 Expire Strava Cookies',
          action: () => expireCredentials(),
          requiresAuth: true,
        },
      ]
    : []),
];

// onStartup and onInstalled (reason chrome_update) can fire together: rebuild
// the menu one run at a time, or both runs create the items after removeAll (#50).
let menuBuilt = Promise.resolve();

export function createContextMenu() {
  if (!browser.contextMenus) {
    console.debug('[StravaHeatmapExt] Context menus are unavailable on this browser.');
    return Promise.resolve();
  }
  menuBuilt = menuBuilt.then(buildContextMenu);
  return menuBuilt;
}

async function buildContextMenu() {
  try {
    // Clear existing menu
    await browser.contextMenus.removeAll();

    // Create submenus dynamically. create() returns the id, not a promise:
    // its callback reports when the item exists, or the error.
    const menuPromises = CONTEXT_MENU_ITEMS.map(({ id, title }) => {
      return new Promise((resolve, reject) => {
        browser.contextMenus.create(
          {
            id,
            title: title || undefined,
            type: title ? 'normal' : 'separator',
            contexts: ['action'],
          },
          () => {
            const error = browser.runtime.lastError;
            if (error) reject(new Error(error.message));
            else resolve();
          }
        );
      });
    });

    // Wait for all context menus to be created
    await Promise.all(menuPromises);
  } catch (error) {
    console.error('Error creating context menu:', error);
  }
}

export async function updateContextMenuAuth(authenticated) {
  if (!browser.contextMenus) return;

  // Update menu items based on authentication status
  for (const item of CONTEXT_MENU_ITEMS) {
    if (item.requiresAuth) {
      await browser.contextMenus.update(item.id, {
        enabled: authenticated,
      });
    }
    if (item.titleAuth) {
      await browser.contextMenus.update(item.id, {
        title: authenticated ? item.titleAuth : item.title,
      });
    }
  }
}

export async function onContextMenuClicked(info, tab) {
  const clickedItem = CONTEXT_MENU_ITEMS.find(({ id }) => id === info.menuItemId);

  if (clickedItem?.action) {
    await clickedItem.action(tab);
  } else {
    console.warn(`Unknown or invalid context menu item clicked: ${info.menuItemId}`);
  }
}
