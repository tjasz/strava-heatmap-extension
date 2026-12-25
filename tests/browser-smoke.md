# 0.17.1 browser checks

Run in Chrome and Firefox after `npm test`. Use two activities with distinct colors. Discard test edits without uploading.

Before testing a packaged build, rebuild it with `npm run build` (add
`-- --caltopo-only` for the CalTopo-only package). In Firefox's
`about:debugging#/runtime/this-firefox`, verify **Location** points to the new zip
with the version from [manifest.json](../manifest.json). **Reload** reloads that
archive, not the working tree; use **Load Temporary Add-on...** to select the new
zip when its filename changes. Reload the editor tabs after updating the extension.

In Chrome, **Reload** on `chrome://extensions` does not refresh extension scripts
in already-open editor tabs. Reload the CalTopo tab itself, reselect the desired
heatmap layers, then test Open in Strava. A stale tab can otherwise open Global
with Strava's previously saved layers instead of the selected Personal layer.

- [ ] In iD, change a palette, apply and reload. Check the selected activity and swatch. Zoom out and back in. Compare disabled colors and tooltips in light and dark mode.
- [ ] On a clear trail, draw (4), continue from an endpoint (Shift + A), then switch activity and drag a point. Check the line follows the original activity and one undo restores it.
- [ ] Slide (Shift + S) a [junction](https://www.openstreetmap.org/edit?way=154920791) or [switchback](https://www.openstreetmap.org/edit?way=438832711). Check for doubling back, review any warnings and undo.
- [ ] From iD and gpx.studio, use Open in Strava. Check the actual tabs, map position, zoom, activities and colors. Blue-Red uses Strava's default.
- [ ] From Geotab, select multiple Global, Weekly and Personal overlays, then use Open in Strava. Check that the URL's `ll`, `z` and `o` determine the view and selected layers; each tab uses its sport/type and supported Personal filters. Non-heatmap overlays must not open extra tabs.
- [ ] From BRouter, select Global, Weekly and Personal overlays and use Open in Strava. Check the `map` fragment's position, scale and heatmap labels, including invisible label prefixes. Each matching preset opens with its sport/type and supported Personal filters; route points, profile and Slide data are not copied.
- [ ] In CalTopo, set different opacity percentages on enabled Global, Weekly and Personal layers, including a repeated sport and 0%. Open in Strava and check each tab's opacity matches its own slider in 2D and 3D. In BRouter, change overlay transparency and check every opened heatmap uses the same current value; repeat at 0% and 100%.
- [ ] From CalTopo, use Open in Strava on both an unsaved map and a saved `/m/` map after panning and zooming. Check the live position, scale and enabled activities/types (Global, Weekly, Personal), including when the same sport has multiple types. Check 2D and 3D; Weekly uses Strava's fixed palette.
- [ ] First open Foot Sports with Global and Weekly enabled in Strava. Then open CalTopo's All Sports (Personal) through Open in Strava. Check All Sports and only Personal are enabled at the requested opacity, while unrelated map preferences remain unchanged. Enable All Sports Global, Weekly and Personal together: exactly one tab must open with all three types and independent opacities/colors/Personal filters. A different sport must open in a separate tab. Ordinary Strava visits must still use Strava's normal saved preferences.
- [ ] In layer settings, verify sport/type choices used by other rows are disabled and become available after changing or removing those rows. The same sport in another type remains available. Existing duplicate pairs must be marked invalid and cannot be applied until corrected.
- [ ] With a Personal layer, use Open in Strava with Respect privacy zones both on and off. Strava's Include Areas Hidden to Others should be off when Respect privacy zones is on, and on when it is off (the default).
- [ ] With a Personal layer, vary Only Me and commutes, set a custom date range, then disable date filtering with dates still saved. Open in Strava and check all settings, including the switch back to All Time.
- [ ] Exclude Everyone or Followers Only activities on an enabled Personal layer. Open in Strava and check that one notification warns those activities remain included, while supported filters are copied.
