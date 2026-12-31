# Map Studio

Since 0.1.0. Related: [datasets](datasets.md), [App Builder](app-builder.md) (renders saved maps with the same code), [OGC and QGIS](ogc-qgis.md).

## Purpose

An editor for maps (`map` assets) similar to ArcGIS Map Viewer: it composes layers, styles them, and edits hosted data on the map.

## How it works

- **Route**: `/apps/map-studio`.
- **Lazy loading**: the MapLibre GL engine and the editor (about 590 KB gzip) download only on map routes.
- **Layer properties** (`components/layer-panel/`), one tab each:
  - *Filter*;
  - *Style*: single, category, color ramp or size ramp, and [clusters or a heat map](#clusters-and-heat-maps) for points;
  - templated *Pop-ups*;
  - *Labels*;
  - *Fields*: alias, format, order;
  - *Expressions*: computed fields;
  - *Source*: the layer name, its type, a link to the asset details page, and *Editable in Field* (`fieldEditable`, off by default). The switch works only for hosted datasets that are not imported, and only narrows: the server still decides who may write.
- **Layout**: on a wide screen the map fills the window and the panels float over it (`styles/map-layout.css`). `lib/mapInsets.ts` says how much of the map the open panels cover; it places the panels and pads the camera, so *zoom to* and the saved centre refer to the free part of the map.
- **Toolbar on the map** (`MapControls`): zoom, scale, home, compass, GPS, 3D and full screen. The scale is 1:n for a pixel of 0.28 mm, as in OGC services. On a phone it leaves out the zoom level and the scale. Home goes back to the view (centre, zoom, tilt, rotation) the map was last saved with; a map that was never saved has the default view.
- **Unsaved work** is kept only while the page is open, not in the browser's storage. Leaving with changes asks first: by the menu, a link, the browser's back and forward buttons, signing out, and closing or reloading the tab (`lib/useLeaveGuard.ts`). `main.tsx` imports that file, because it has to hear the back button before the router does. Closing and reloading show the dialog of the browser, because no other is possible there; the rest shows ours. App Builder and Form Builder do the same.
- **Map tools** (`MapTools`): bookmarks, basemap, screenshot, [print](#printing) and measuring are in the top bar, beside *Deploy to Field* and *Save*. On a phone they are one button with a menu.
- **Panels and menu**: a menu button beside the Map Studio icon opens the portal links, theme and sign out. On a phone the layers panel and the properties panel are bottom sheets of the same height, opened from two buttons at the bottom centre (`MapDock`) and closed with X. Only one panel is open at a time. On a wide screen the layers panel (left) and the properties (right: the settings bar and its panel) start open, together from 1100px. Each closes with X and leaves a button in its corner of the map to open it again; without a layer there are no properties to open. The X at the top of the settings bar closes the bar and its panel; the X in the panel closes only the panel. The button in the corner opens the bar without a panel.
- **Catalogue tab** (left sidebar): lists the assets the user can see that a map can draw (vector datasets, hosted rasters, external services and tile services), with a search box and a type filter. Everything on a map comes from here; Map Studio has no import of its own. Add data first from *Catalogue → Create asset*.
- **Attribute table**: opens from a layer, at the bottom between the panels. It can be resized, or collapsed to its header.
- **Basemap**: one of `services/basemaps.ts`, or *Automatic (theme)*, saved as `basemapId: "auto"`: light or dark with the theme of whoever opens the map. New maps start with it. Field always takes the light one, because a downloaded area belongs to one basemap.
- **Layer sources**: hosted datasets (GeoJSON or tiles), [hosted rasters](raster.md) (COG), WMS/WFS/WMTS through the [OGC proxy](ogc-qgis.md), external tiles, and inline GeoJSON.
- **Layer panel** (`Sidebar.tsx`): a layer is one row until it is unfolded, which is not saved. Dragging sorts the layers (`lib/useDragSort.ts`, with pointer events, because HTML drag and drop does not work with a finger): by the row with a mouse, by the grip with a finger. The arrow keys on the grip and the buttons of an unfolded layer do the same.
- **Rendering**: `lib/mapSync.ts` (`syncLayersToMap`) draws a normalized layer list (`lib/mapProject.ts`). App Builder's linked Map widget uses the same functions, so a linked map looks identical.
- **Edit panel** (`components/edit-panel/`, right bar):
  - create features from templates, one per style category;
  - draw on the map and fill in an attribute form built from the dataset schema (alias, required, choice list, range, defaults);
  - click a feature to change its attributes or geometry, or to delete it.

  *Snap to features* in this panel is on by default and remembered per device. See [Snapping](#snapping).

  Hosted datasets are saved per feature through the versioned sync API. Policies apply, and other people's changes are not overwritten. Imported datasets and tables have no edit tools.
- **Saving**: the map configuration (layers, basemap, view) is stored in the asset's `config`, together with the app version. Opening a map restores its view.
- **Deploy to Field** (button beside *Save*): creates a [Field collection](sync-field.md#field-collections) of the saved map, with a [form](forms.md) for each editable dataset that has one. Unsaved changes have to be saved first, because Field opens the saved map.

### Snapping

`lib/snapping.ts`, shared by the Edit panel and [Field](sync-field.md).

- A point that is drawn or dragged snaps to the features of **every visible layer**, not only the layer being edited: the nearest vertex within 12 px wins, else the nearest point on an edge.
- The map tells which features are near; the coordinates come from the layer's data, not from what is drawn. Vector tile layers have no such copy, so there the drawn shape is used.
- The feature being edited does not snap to its own old shape. In Field a line can snap to its own other points, so it can end where it began.
- Marks on the map: the outline of the target, a ring at the snap (filled for a vertex, open for an edge), and a dot on every point of the shape that is on a snap.
- The drawing library (Geoman) rounds to 7 decimals and only snaps to the shape it is editing. `Snapper.exact` puts the full coordinates back, and `useMap.ts` replaces the library's snapping, its pointer while a point is dragged, and its missing touch support.

### Clusters and heat maps

*Style → Points close together*, for layers of points (`lib/density.ts`, drawn by `lib/mapSync.ts`). The setting is saved in the map with the layer, as `density`. MapLibre does the grouping in the browser, on the features the filter leaves.

- **Clusters**: a circle in the color of the layer with the number of points in it. The distance to group is in pixels on the screen. A click zooms to where the cluster comes apart; from zoom 17 on every point is on its own.
- **Heat map**: colors from sparse to dense. A number field can be the weight of a point; empty, zero and negative values do not count. From zoom 15 to 16 it fades into the points, which can be clicked from there on.
- The heat map is scaled at each zoom so that its densest spot reaches the last color (`heatScale`). So its colors compare places on one map at one zoom, not two maps, and they are no number of points per area.
- Labels and pop-ups belong to single points. The colors of categories do too: a cluster has the base color of the layer.
- The Edit panel and GeoHub Field show every point, because there one has to be picked.

### Printing

*Cetak peta* (Print map) among the map tools makes one sheet, A4 or A3, as PDF or PNG (`src/print/`, `components/PrintDialog.tsx`).

- The sheet has a title and subtitle, the map, and if wanted the legend of the visible layers, the scale with a bar, and a north arrow. The date and the credits of the map data are always on it. Its symbols are as transparent as on the map. A layer that goes on in the next column of the legend has its name there again, and a legend with more rows than fit ends with how many are missing.
- The map is drawn again, off screen, at 200 dpi: it is not the screen enlarged. Lines and symbols have the size on paper they have on screen (a CSS pixel is 1/96 inch).
- The scale is fixed (1:500 to 1:1,000,000), or fits what is visible between the panels, rounded up to two digits. Dragging the map in the preview, or the arrow keys on it, places it on the sheet. The scale holds at the centre of the map when the PDF is printed at 100%. The scale on the toolbar is another one: it counts 0.28 mm per pixel, for the screen.
- A tilted map is printed flat, because it has no scale; a turned one keeps its rotation. The automatic basemap is the light one.
- Layers are drawn as they are in the editor, saved or not. Selections, measurements and pop-ups are left out.

### Buildings and terrain in 3D

`lib/scene3d.ts` and `lib/mapSync.ts`; the settings are saved in the map with the layer, as `extrusion` and `terrain`. Turning either on tilts a map that is seen from above.

- **Buildings** (*Style → Height (3D)*, polygon layers): the height comes from a number field, in metres or in floors of a given height, or is the same for all. Empty, zero and negative values take *Height when empty*. The colors of the style stay; *Fill opacity* does not apply to walls, the opacity of the layer does.
- **Terrain** (*Style → 3D terrain*, a single-band [raster](raster.md) that is not 8-bit): the values are read as metres. A map has one ground, the topmost visible layer that asks for it. The slopes are shaded, and the colors of the raster can be left out so that the basemap or an orthophoto covers the ground.
- **Exaggeration** applies to the ground and to the buildings on it, so that a building does not drown in its slope.
- **Sunlight** comes from one direction (north-west unless set, in degrees clockwise from north) for the shaded slopes and for the buildings on the terrain. It is set by turning a sun around a hill, in steps of 5°, or by typing the degrees (`SunDial.tsx`). It belongs to the map, so it stays put when the view turns. Only the direction can be set: MapLibre's shading has no height of the sun, and buildings cast no shadows.
- **Heights count from the lowest point of the DEM**, because the ground outside the DEM is at 0. Pixels without data and pixels beyond the edge are put at that lowest point (`geohub-dem` in `lib/cog.ts`): the COG protocol makes them transparent, which MapLibre would read as 10,000 m below.
- **Clicks**: MapLibre looks for raised features as if the ground were flat, and misses them on a terrain. `lib/pick3d.ts` tests the walls and roofs where they are drawn.
- Apps, embedded maps and public maps show both. [Field](sync-field.md) and [printing](#printing) stay flat: a tap has to hit the ground, and a tilted sheet has no scale.

## Decisions

- **3D stays in MapLibre**, with no second engine such as Cesium: the same layers, styles, pop-ups and access rules apply. [3D models](models.md) are drawn into the same map with three.js.

- **The browser draws the sheet, on a canvas.** Its preview and its file come from the same code, the paper size and scale are exact, and the server does nothing. Printing the page through the browser would keep text searchable, but its margins and scaling differ per browser. A renderer on the server would need a browser container.
- **The PDF is written by hand** (`print/pdf.ts`): one page with one image, so no library is needed.

- **Per-feature saves through sync,** not a whole-layer replace, so concurrent editors and Field users do not overwrite each other.

## Limits

- A printed sheet has one layout and one page. The text in the PDF is part of the image, so it cannot be searched or copied.
- Tables (datasets without geometry) cannot be layers.
- No map editing from App Builder.
- Clusters and heat maps need the features in the browser, so layers drawn from vector tiles do not have them.
- A building has a flat roof and stands on the ground at its middle, so on a steep slope its uphill side is partly covered. File import drops the Z of a geometry, so heights come from a field.
- Terrain shows relief, not elevations: the map does not tell the height of a point. The edge of a DEM shows as a step where the ground there is above its lowest point. An area on two sheets, as DEMNAS has them, needs them merged into one raster first.
- The API sends coordinates with 7 decimals (about 1 cm), so a snap is not more exact than that.

## Code

- `apps/web/src/pages/MapStudioRoute.tsx`, `apps/web/src/app/`, `apps/web/src/components/layer-panel/`, `apps/web/src/components/edit-panel/`, `apps/web/src/components/MapControls.tsx`, `apps/web/src/components/MapTools.tsx`, `apps/web/src/components/DeployFieldDialog.tsx`, `apps/web/src/components/PrintDialog.tsx`, `apps/web/src/print/`
- `apps/web/src/lib/snapping.ts`, `apps/web/src/lib/mapSync.ts`, `apps/web/src/lib/density.ts`, `apps/web/src/lib/scene3d.ts`, `apps/web/src/lib/pick3d.ts`, `apps/web/src/lib/mapProject.ts`, `apps/web/src/lib/layerView.ts`, `apps/web/src/lib/mapInsets.ts`
