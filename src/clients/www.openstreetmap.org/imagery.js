import { getLayerConfigs, getSwatch } from '../common/layers.js';
import {
  restoreOverlays,
  bindOverlaysShortcuts,
  getDefaultOverlaysHash,
} from './overlays.js';

// Keep the configured order, including overlays currently unchecked in iD.
export let configuredHeatmaps = [];

export async function applyImagery(context, layerPresets, authenticated, version, athleteId) {
  const stravaConfigs = getLayerConfigs(
    layerPresets,
    authenticated,
    version,
    false,
    false,
    athleteId
  );
  const background = context.background();
  const imagery = await background.ensureLoaded();

  // remember layer selection
  const defaultOverlaysHash = getDefaultOverlaysHash();

  // toggle off all layers
  background
    .overlayLayerSources()
    .forEach((layer) => background.toggleOverlayLayer(layer));

  // remove all strava heatmap layers from background sources array
  imagery.backgrounds = imagery.backgrounds.filter(
    (b) => !b.id.startsWith('strava-heatmap-')
  );

  // re-add configured strava heatmap layers
  configuredHeatmaps = stravaConfigs.map((config, index) => {
    const source = iD.rendererBackgroundSource({
      ...config,
      overlay: true,
      terms_url:
        'https://wiki.openstreetmap.org/wiki/Strava#Data_Permission_-_Allowed_for_tracing!',
    });
    preserveGradientFragment(source, config.template);
    // iD's source constructor drops unknown fields; preserve Slide's native zoom limit.
    source.personal = config.personal;
    source.maxZoom = config.zoomExtent[1];
    // show the color as a swatch, and mark the name for the overlay list to gray
    // it out when hidden (index.css)
    source.stravaSwatch = getSwatch(layerPresets[index].color);
    const label = source.label;
    source.label = () => {
      const append = label();
      return Object.assign(
        (selection) => {
          selection
            .classed('strava-heatmap-label', true)
            .append('span')
            .attr('class', 'strava-heatmap-swatch')
            .style('background-image', source.stravaSwatch);
          return append(selection);
        },
        append
      );
    };
    return source;
  });
  imagery.backgrounds.push(...configuredHeatmaps);

  // update background sources
  await background.init();

  // rebuild UI
  if (!context.history().hasRestorableChanges()) {
    await context.ui().restart();
    // restart() clears keybindings and kicks off an async re-render without
    // awaiting it; wait for it to finish so our re-bind below isn't racing it
    await context.ui().ensureLoaded();
  }

  // re-toggle selected overlays
  restoreOverlays(background, defaultOverlaysHash);

  // ensure overlay shortcuts are re-binded
  bindOverlaysShortcuts(context);

  console.log(
    `[StravaHeatmapExt] Updated iD imagery with Strava layer configs`,
    stravaConfigs
  );
}

function preserveGradientFragment(source, template) {
  const fragmentIndex = template.indexOf('#strava-gradient=');
  if (fragmentIndex === -1) return;

  const gradientFragment = template.slice(fragmentIndex);
  const getTileUrl = source.url;
  source.url = function (coord) {
    const url = getTileUrl.call(this, coord);
    return url && !url.includes('#strava-gradient=')
      ? `${url}${gradientFragment}`
      : url;
  };
}
