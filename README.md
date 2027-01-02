<!-- SECTION 1: Header (logo, badges, title) -->
<p align="center">
  <img src="page_imgs/maplat.png" alt="MaplatEditor logo" width="200" />
</p>

<h1 align="center">MaplatEditor</h1>

<p align="center">
  <a href="https://github.com/code4history/MaplatEditor/actions/workflows/build.yml"><img src="https://github.com/code4history/MaplatEditor/actions/workflows/build.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
</p>

<!-- SECTION 2: Elevator Pitch -->
## About MaplatEditor

MaplatEditor is the desktop data-authoring tool for the
[Maplat](https://github.com/code4history/Maplat) historical map viewer. It
provides a GUI for registering maps, setting ground control points, generating
tiles, and assembling the app data consumed by the Maplat viewer libraries
(`@maplat/ui` / `@maplat/core`). MaplatEditor runs on Windows and macOS.

MaplatEditor is open-source under the Apache License 2.0 (from version 0.7.0).
The package is **not published to npm** (`private: true` in `package.json`);
binaries are distributed via GitHub Releases.

## Caution

> ⚠ **Map positions and the map data format version change.**

<!-- SECTION 3: Language switch link -->
**[Read this document in Japanese / 日本語で読む](README.ja.md)**

<!-- SECTION 4: Key Features -->
## Key Features

### Map and App Data Authoring

- Desktop application for authoring Maplat historical map data (Windows / macOS)
- GUI for map registration, ground control point (GCP) placement, and tile
  generation, with geocoder-assisted address search and one-click estimation
  of home position/zoom from GCPs or app sources
- Right-click a correspondence line to insert a midpoint GCP and split the
  line, restoring a workflow from the original editor
- On the GCP editing tab, Cut / Copy / Paste / Select All
  (Cmd/Ctrl+X / C / V / A) work on GCPs. Right-clicking a GCP marker offers
  "Cut GCP(s)" and "Copy GCP(s)"; right-clicking empty map area offers "Paste GCP(s)" and
  "Select All GCPs". The Edit menu's four items also work on GCPs (on text while a
  text field has the focus).
  Click a GCP to select it (it turns amber, and the selected numbers are shown
  at the top of the paper map); Select All selects every GCP of the layer being
  edited. Copy and Cut also carry the correspondence lines (with their bend
  points) whose both ends are selected; a line with only one end selected is
  not carried. Paste adds the GCPs to the end of the layer being edited, in the
  same map, another layer, or another map (another window too). If a GCP is
  already at the same place (on the paper or on the ground), the pasted ones
  are shifted diagonally on the paper map's screen so they do not overlap, and
  the geographic side is shifted by the same amount through the local scale
  around the original point (made from the nearest GCPs: affine from three
  non-collinear points, otherwise a similarity from two; if the GCPs lie on one
  line the map's differing horizontal and vertical scales are not captured, so
  the paper and geographic shifts may not match exactly). On a layer with 0 or
  1 GCP no local scale can be made, so the geographic side is shifted by the
  map view's current display scale (the notice says so). The notice says they
  were shifted; right after Cut they return to the original place. When the CRS of the target layer differs, coordinates are
  converted through longitude/latitude; GCPs that fall outside the target
  map's image, have out-of-range values, or cannot be converted are not pasted
  (the notice says how many). At most 500 GCPs can be pasted at once. Cut and
  Paste are one Undo step each. While a text field has focus, and while text
  on the screen is selected, Copy and Cut still act on text
- **Reference data** on the geographic map helps several maps of one area share
  exact GCP positions. The layers button at the bottom right of the right map
  adds read-only points, lines and areas: the GCPs and corresponding lines of
  another registered map or of the other layers of this map, POI sources, a
  GeoJSON file, or roads, railways, buildings, water and boundaries of the
  current view (up to 3 km a side) from Overture Maps, GSI Maps (Japan) or
  OpenStreetMap. They are drawn faintly under the GCPs; **Emphasize** makes them
  solid and labels the points. When a GCP or a bend point is moved on the
  geographic map it snaps to a point or line within 12 pixels (hold Shift, or
  turn **Snap** off, to place it freely), and right-clicking near one offers
  "Add GCP at the reference data position". A GCP snapped to a point gets
  exactly the same coordinates as the original. Nothing is downloaded until you
  ask for it. The reference data stays in the editor: it is not saved in the
  map or exported. A GCP that copies a position from a provider may need that
  provider's attribution; the editor offers to add it
- After the first GCP of a pair is placed on one map, the other map shows what
  to do next (right-click the same place and choose "Add GCP"); the hint goes
  away when the second one is placed or the pending one is cancelled
- When the error mode is Strict and the map cannot be made strict, the bottom
  band says why and where, for crossing triangles as well as collapsed ones:
  the reason with the fix, the count next to **Next error** (for example
  `3 / 13`), and the button moves both maps to the place (the two triangles whose
  edges cross, on the ground map and the paper map), highlights the current one
  and fits the view to it instead of a fixed zoom. Only the crossings on the
  geographic face are listed, because that is what the saved triangulation
  carries
- The dialogs for drawing a rectangular extent (usage extent, coverage, and
  so on) also accept the west, south, east, and north longitude/latitude
  typed directly; the rectangle follows the values, an invalid value shows
  the reason next to the fields, and a value outside the coverage is cropped
  to it (with a notice)
- In an app source, **Copy from coverage** explains why it is disabled (the
  base map has no coverage) in the ⓘ beside it
- The app editor's usage extent of a source can also be a polygon (3 to 256
  vertices) instead of a rectangle. In its dialog, switch between "Rectangle"
  and "Polygon", click to place vertices and click the first vertex to close
  the shape, drag a vertex to move it, drag an edge to add a vertex, and delete
  a vertex with Alt+click, the right-click menu, or the table below the map.
  The vertex table (longitude and latitude fields) also lets you build the
  shape with the keyboard alone. The dialog has its own undo and redo (one
  step in the app's history when confirmed). Crossing edges and zero-area
  shapes cannot be confirmed, and a shape cropped by the coverage shows a
  notice. While drawing, Esc cancels and Backspace removes the last vertex.
  Switching a polygon back to "Rectangle" replaces it with its bounding
  rectangle (Undo brings it back). The tile cache and the bulk download cover
  the bounding rectangle, even for a polygon, and fixing the extent in an older
  version of the Editor replaces a polygon with a rectangle. The source card
  shows a polygon as "Polygon (N vertices)" with its bounding rectangle,
  read-only; a malformed value is shown in red and left out of the export
- In the app editor's map-selection tab, a selected source's card folds to
  one line with its title, ID, role and the move/remove buttons (the ▸ opens
  and closes it; only the first card is open when the app is opened, a card
  you add is open, and "Expand all" / "Collapse all" are there too). The
  title is the app's own display label, otherwise the base map's title, so it
  does not turn into the ID when the app is reopened. When the tab is narrow
  (too narrow for a 280 px list beside the cards), the list to add from sits
  on top and the selected sources below it in one column, without being cut
  off sideways
- App editor covers base map and POI source selection, per-source settings
  (built-in / TMS / WMTS), a coverage drawing tool, and PWA/OGP metadata
  (icons, splash image, keywords, canonical URL)
- Creates data consumable by Maplat viewer libraries (`@maplat/ui` /
  `@maplat/core`); bundles OpenLayers and the Maplat core libraries so no
  separate install is needed

### Map Metadata

- Every map has a required **Title** — shown as the card name in resource
  lists and as the header on the map's edit screen — and an optional
  **Display label**, a short name shown in the viewer's map switcher. The
  15-character length limit these fields had in earlier versions has been
  removed; only Title being non-empty is still required
- The display label is written to the map's exported `map.json` as `label`

### Triangulation methods

- New maps use the new triangulation method from the start. Without an
  estimated CRS the geographic side is Web Mercator (EPSG:3857), and the
  outside of the map is transformed with a quadrilateral around the GCPs and
  many points along it
- CRS estimation can switch a map to another CRS, or to a setup without a TIN
  (CRS and world file only). It accepts up to 10,000 GCPs. The grid of the
  Japan City Plans (U.S. Army Map Service) is also a candidate
- The setup without a TIN is recommended only when the CRS and world file alone
  leave almost no error at the GCPs (roughly 5 pixels of the old map on average
  and 10 pixels at most). Maps with remaining local errors get a setup with a
  TIN
- Existing maps without an adopted CRS open as the legacy type (V2, which sets
  the outside from only the four corners of the image) and stay unchanged when
  saved as they are. So do copies of them and drafts from earlier versions. The
  first time you edit a GCP after opening such a map from the list, the editor
  asks once whether to switch to the new method. Switching applies to every
  legacy layer, including sub layers, keeps the GCPs and corresponding lines,
  and can be undone

### Viewpoint Conversion Mode and Home Position

- **Viewpoint conversion mode**, at the bottom of the **Edit GCP** tab on the
  map edit screen, chooses how the direction and scale are derived when switching maps.
  There is one value per map, and it applies to the main layer and every sub
  layer. It can be chosen even for maps without an estimated CRS
  - **Grid** (the default): uses the direction and scale of each location, so
    on a distorted map they change as you move
  - **Fixed for the whole map**: uses a single direction and scale for the
    whole map, so they do not change as you move. In both modes, the center
    position is derived from the map's coordinate transform
- In the CRS estimation panel, the mode that adopting would give for the whole
  map is shown next to each adopt button (**Adopt recommendation** and
  **Adopt this setup**), for exactly the setup that button adopts. It is
  independent of the **Visual comparison** buttons. It shows the direction and
  scale deviation by location, with the criterion: 95% of the map's locations
  within 1.0° and 3% gives "Fixed for the whole map"; otherwise "Grid". If
  another layer recommends Grid, the panel says the whole map becomes Grid.
  Adopting replaces the chosen value with this one
- Nothing is shown when the recommendation cannot be shown: if the setup's
  triangulation cannot be built, no line appears; if the calculation itself
  fails, the panel says "Grid" is used and shows no numbers
- The choice is written to `map.json` as `viewpointMode`. It is not written
  for a map that never had a value, and readers treat that as Grid
- Adopting a CRS (**Adopt recommendation** or **Adopt this setup**)
  **replaces the chosen value with the recommended one**. The recommendation
  looks at all layers — the adopted layer with its new setup, the others with
  their current setup — and is "Fixed for the whole map" only when every layer
  recommends it. If any layer recommends Grid, or cannot be evaluated (for
  example, too few control points, or its transform is still being rebuilt),
  the result is Grid. A change of value is shown in the adoption notice, one
  Undo restores the state before adoption, and you can choose again afterwards
- Setting and showing the **home position** now derive it from the main
  layer's coordinate transform and the chosen viewpoint conversion mode. This
  differs from the earlier calculation from five points on the screen, so on
  distorted maps a newly set home position, and the direction and scale when
  showing it, may differ from earlier versions. A saved home position does not
  change unless you set it again

### Importing GCPs from CSV

On the GCP editing tab, choose **CSV import** in the function selector and
press **Choose a CSV file…**. A confirmation screen opens before anything is
changed: it shows the detected encoding and delimiter, the column mapping, a
sample of the first rows, how many rows can be imported, and the rows that
cannot (with row numbers and reasons). Press **Import N GCPs** to import them.

- **Encoding**: UTF-8 (with or without BOM) and Shift_JIS (Windows-31J, the
  default of Excel's CSV) are detected automatically. UTF-16 and binary files
  are refused. If the detection is wrong, pick the other encoding in the
  **Encoding** list on the confirmation screen; the file is read again with it
  (an encoding that cannot read the file is refused with a message).
- **Delimiter**: comma or tab, detected from the first lines (changeable on the
  screen). Cells may be quoted with `"` (RFC 4180). A row with an unclosed
  quotation mark is skipped on its own, with the reason and its row number; the
  other rows are still read (in that case each line is read separately, so a
  quoted cell that spans lines cannot be read).
- **Header**: optional. The first row is treated as a header when it contains
  no number (changeable on the screen). Lines starting with `#` (for example
  QGIS's `#CRS: …`) are ignored.
- **Columns**: four are used, in any position; all other columns (name,
  enable, residual, …) are ignored.

  | Meaning | Recognised header names (case, spaces, `_`, `-` ignored) |
  |---|---|
  | image X | `pixel_x`, `x_pixel`, `pixelX`, `sourceX`, `src_x`, `image_x`, `px`, `col`, `column`, `pixel` (with `line`), `画像X`, `紙X`, `ピクセルX` |
  | image Y | the same with Y (`pixel_y`, `y_pixel`, `sourceY`, `py`, `row`, `line` next to `pixel`, `画像Y`, …) |
  | geographic X | `lng`, `lon`, `longitude`, `mapX`, `x_map`, `geoX`, `easting`, `経度` |
  | geographic Y | `lat`, `latitude`, `mapY`, `y_map`, `geoY`, `northing`, `緯度` |

  A bare `x`/`y` pair (also `X座標`/`Y座標`) is assigned to the image when the
  geographic columns are named, and to the geographic side when the image
  columns are named. When neither side has a name — for example just `x,y` and
  other columns — `x`/`y` go to the image, and the geographic columns are
  assigned from the left among the remaining columns (the screen says so). Columns
  that the header cannot decide — and every column when there is no header —
  are assigned from the left in the order image X, image Y, geographic X,
  geographic Y; the screen says so, and you can change each assignment. The
  same column cannot be used twice.
- **Geographic coordinates**: WGS84 longitude/latitude (default), spherical
  Mercator (EPSG:3857), or "Other (EPSG number or PROJ string)" (type
  `EPSG:6674` or a `+proj=…` string; the ⓘ next to it lists the usable
  numbers, built from the same table the import uses). They are converted to the
  CRS of the layer being edited. `EPSG:xxxx` (any case) can be typed as a name
  only for the numbers the Editor defines: 4326, 4269, 3857 (also 900913 and
  3785), 4612, 6668, and the Japanese plane rectangular systems I–XIX
  (EPSG:2443–2461 for JGD2000, 6669–6687 for JGD2011). Any other number is
  refused with "this number is not supported — write a PROJ string". A system
  that needs an external grid (`+nadgrids=` other than `@null`, `+geoidgrids=`)
  is refused too. For a longitude/latitude system (`+proj=longlat`, WGS84) the
  range is checked (±180° / ±90°); when longitude and latitude look swapped,
  the row says so.
- **Image Y sign**: QGIS's GCP file stores image Y as a negative number. When
  every image Y is 0 or below, the screen turns on "Flip the sign of image Y".
- **Bad rows never fail the import**: a row is skipped, with its row number and
  the reason, when it has too few columns, a used cell is not a number
  (`NaN`/`Infinity` included), the longitude/latitude is out of range (or looks
  swapped), the latitude is outside the spherical Mercator range (about
  ±85.05°), the coordinates cannot be converted, a quotation mark is not
  closed, or the image position is outside the image.
  The number imported and the skipped rows are shown before and after the
  import.
- **Existing GCPs**: add after them (default) or replace them (the layer's
  correspondence lines are removed too). The import is one Undo/Redo step.
- **Rows at the same position**: when a row sits at the same position as a
  current GCP (image position or geographic position within 2 screen pixels —
  the same test Paste uses to avoid stacking GCPs), the screen counts them and
  **Skip rows at the same position** is on by default, so importing the same CSV
  twice adds nothing. Rows that overlap each other inside the file are handled
  the same way: the first one is kept and the later ones are skipped. When you
  replace the current GCPs, only overlaps inside the file are counted. Turn the
  option off to import them anyway.
- **Reading the screen**: the sample table puts the four assigned columns on
  the left (so they are visible without scrolling sideways), marks every row
  that cannot be imported with a short reason under it, and adds examples of
  such rows from further down the file. **See reasons** next to the counts
  jumps to the full list of skipped rows.
- **After the import**: a one- or two-line notice says how many GCPs were
  imported (with their numbers) and how many rows were skipped; **View skipped
  rows** opens the list. Both maps move to the extent of the imported GCPs
  (Undo removes the GCPs; the view stays where it is).
- **Limits**: file size 5 MiB, 10,000 data rows and 64 columns (a GCP CSV has no
  use for more). A file over a limit is refused as a whole, never partly
  imported. The sample table shows the first 8 columns (plus any column you
  assigned) and says "and N more columns".

There is no CSV export for GCPs; to move GCPs between maps, use Copy/Paste on
the GCP editing tab.

### Importing from IIIF

- **Import from IIIF** on the map list takes the URL of an IIIF Manifest or
  `info.json`, lets you choose a canvas, and creates a new map in one of two
  ways: **Deliver from IIIF** or **Bibliographic data only from IIIF**. With
  **Deliver from IIIF**, the image is served from the IIIF image server and
  no tiles are generated. It is available only when, among other checks, the
  server uses https, allows CORS for `*`, and uses a supported IIIF version
  and tiling, the image is not too large, and the address is not blocked; otherwise the reason is shown. With
  **Bibliographic data only from IIIF**, you choose the image file yourself
  and tiles are generated as usual
- On the metadata tab of a map linked to a Manifest, you choose for each
  field whether it is copied from IIIF and whether the value comes from the
  Manifest or from the canvas, and press **Copy from IIIF**. When a value has
  more than one language, every language is put into the field, the same as
  on import. **Compare with IIIF
  again** fetches the Manifest again and lists the current value, the value
  copied earlier, and the new value, labelled "Unchanged", "Edited by hand",
  or "Changed in IIIF"; only the rows you select are overwritten, so hand
  edits stay unless you pick them. The Manifest's and the canvas's own
  bibliographic data are shown read-only. If copying fails — for example
  because the image service's size no longer matches the map — nothing in
  the map changes
- Maps delivered from IIIF are exported without tiles (both in app ZIPs and
  in single-map ZIPs); maps that only take their bibliographic data from
  IIIF export their tiles as usual
- Each map in an app has an **IIIF bibliographic table** setting that
  decides whether the viewer shows a table of all bibliographic fields
  (default: not shown)

### App Delivery Settings

- New apps default to PWA off, tile cache off, and Marker List UI on;
  existing and imported apps keep their previously saved values (a missing
  key falls back to the pre-1.0 defaults: PWA on, cache on, Marker List UI
  off). Tile cache can only be enabled while PWA is enabled — turning PWA
  off also turns the cache off
- When an app references a map, the only per-app override available is the
  map's **Display label**; all other map attributes come from the map itself
  (per-app settings such as **Exclude from offline viewing** below belong to
  the app, not to the map)
- Each map — and each built-in or TMS base map — in an app can be marked
  **Exclude from offline viewing**: its tiles are not kept on the device and
  are loaded from the provider every time, for providers that do not allow
  bulk downloads (such as the official OpenStreetMap tiles). The mark is
  exported as `noCache: true` on that source and can only be changed while
  PWA and tile cache are on
- Each app chooses the **MapLibre GL JS version** used for MapLibre base
  maps in the preview and in the exported app: **5** (5.6.2, the default)
  or **6** (6.16.0). Version 6 supports newer style features, but the
  browsers that open the exported app need import maps and WebGL 2 (older
  browsers such as Safari 16.3 do not show the map); switching to 6 asks
  for confirmation. The editor checks each MapLibre base map's style and
  shows the result under the Style URL in the base map editor; if an app on
  5 uses a base map that needs 6, a warning with a **Switch to version 6**
  button appears on the app screen and above the preview, and export asks
  before continuing. The check never changes the version by itself
- Each app can have an **About this map** text and related links. Visitors of
  the published app open it with the "About this map" button (from the viewer
  version that has it), and the same content is written into `index.html` as
  text that can be read without JavaScript (in the app's default language).
  An app with neither a body nor a link looks and exports the same as before
  - The Description field is the short introduction. The body is a subset of
    Markdown (`## ` heading, `### ` subheading, `- ` list, `[text](destination)`
    link, `![description](image)` image); HTML appears as the text you wrote.
    Buttons above the field insert the syntax, and an example is shown beside it
  - Images are chosen from the assets. Export packs them into `imgs/`, and
    importing the ZIP turns them back into asset references. Images at outside
    URLs cannot be used, because they would not show offline
  - A link may go to an `https:`, `http:`, `mailto:` or `tel:` URL or a relative
    one. The body and the link texts are kept per language; the number, order
    and destinations of the links are shared by all languages
  - In the exported app JSON it is `about` (`body`, `links`)

### POI Editor

- Add, move, and delete points of interest (POIs) directly on the map, edit
  multilingual name/description/HTML/address/URL/icon fields, and undo/redo
  changes (Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z or Y)
- Four content modes per POI — Standard, HTML, Web Page, and Link — plus
  inline image references (`maplat-asset:<uid>`) that resolve to uploaded
  assets. **Link** edits the viewer's `directgo`: clicking the POI jumps
  straight to an http/https URL or a relative path such as a
  `#!s:<mapID>/…` map position, optionally in a new tab (links do not open
  in the editor's preview). Links to a `#!s:` map position work only while
  the app's **State URL** setting is on. Outside Link mode, a `directgo`
  that holds only whitespace or `{ href: "" }` is kept as is but shown as a
  warning with the POI's ID
- An Assets tab manages shared images (search, rename, reference-checked
  delete) through the same icon/asset/URL picker used for icon and image
  fields
- A "Raw" toggle exposes the underlying GeoJSON for direct editing (each
  Apply is one undo step); sources over 1,000 features or 5 MB switch to
  read-only for performance
- Remote (registered) POI sources are read-only; a "copy locally" action
  creates an editable local copy
- Each managed POI source carries its own layer metadata — a Layer Icon and
  Layer Selected Icon, edited on the POI source's own screen — used as that
  source's default icon and selected-state icon
- **Pin animation** (`iconAnimation`) can be set per POI and per POI source
  (layer). Choose *Pulse*, *Ripple*, *Bounce*, or *Frame animation (image)* —
  each choice shows a small moving sample — and, only for the chosen type, the
  detail fields appear: when to move (always / only when selected), the ripple
  color, and for frame animation the frame width, height, count, frames per
  row, and speed. Frame animation needs an icon image; the editor proposes the
  frame size from the image size and, when the image does not match the frame
  layout, shows why and which frame size would fit. A POI's field also offers
  "Follow the layer" (the key is not written) and "No animation" (`false`,
  which cancels the layer's animation). Unknown or hand-written values are
  shown as "a value this editor cannot edit" and are saved untouched. The map
  in the editor shows the first frame of a frame-animation image instead of the
  whole sheet; the motion is shown in the field. The value reaches saving,
  the app/map export, and the preview; a per-reference override written by hand
  in a map or app (`{ poiUid, iconAnimation }`) is kept and exported. CSV cannot
  hold it, so the CSV export counts it in its list of dropped fields. See
  [docs/poi-icon-animation.md](docs/poi-icon-animation.md)
- Each POI source reference in a map or app can carry per-reference overrides
  — title, icon, selected icon, and a "hidden by default" flag. The flag hides
  that layer when the map/app is first opened (viewers can turn it back on)
  without modifying the POI source itself, so the same source can start
  visible in one app and hidden in another. These overrides share attribute
  names with the source's own layer metadata above but apply at a different
  level: the source's Layer Icon/Layer Selected Icon are its defaults, while
  a reference's icon/selected-icon override replaces them for that one
  map/app only
- A map or app's `pois` field accepts six historical forms defined by the
  Maplat viewer: a URL string, an inline FeatureCollection, an array of
  FeatureCollections, an array of legacy POI objects, an old layer-name-keyed
  dictionary, and a layer-ref wrapper (`{ layer, hide?, title?, icon?,
  selectedIcon? }`). The layer-ref wrapper — used by managed POI source
  references — is the current form; the URL string, inline FeatureCollection,
  FeatureCollection array, and legacy POI object array are legacy but still
  opened as read-only/convertible data by the editor (see below). The old
  layer-name-keyed dictionary is the one exception: **MaplatEditor does not
  support it at all** — the POI panel shows no entries and editing in that
  tab is disabled, though the original data is preserved unchanged rather
  than lost
- Legacy map/app-embedded POIs (inline `pois` entries) are preserved as-is:
  the POI data tab shows them read-only, grouped into panes per viewer
  layer, with item counts and badges distinguishing "Map-embedded POI" and
  "External URL reference" entries, and an explicit "Convert to GeoJSON"
  action — one per layer: a single-layer array converts as a whole, while
  in a multi-layer list each FeatureCollection card converts on its own —
  turns a layer into an editable POI source draft without touching the
  original data; while such embedded data remains, GeoJSON POI sources
  cannot be added to the same list (delete the embedded entries — with
  confirmation — or convert them first)

### Resource Management

- Five resource lists (Map / App / POI / Base Map / Asset) use infinite
  scroll and full-text search across all five types, plus filter area search
  for Map, POI, Base Map, and App
- Map, App, and POI source lists show diagnostic badges for strict map
  errors, missing map/base-map/POI/asset references, and unsupported app POI
  formats, using the same checks as save, preview, and export
- Base map and image asset editing use left-list/right-edit master-detail
  screens (replacing the previous modal editors), with the selected item
  reflected in the URL for direct links
- User-created base maps support optional, multilingual creation dates,
  target eras, owners/contributors, mappers, references, and descriptions
  in the collapsible "Source information (optional)" section. Saved values
  are included in exported settings files and shown in the viewer's information
  dialog. Unset fields are omitted; built-in base maps are not editable
- Every edit screen validates the slug (ID) automatically as you type — no
  separate "check availability" step — and renaming a map's slug now edits
  the same map in place instead of prompting to copy or move it
- Duplicate and delete (with a reference list) are available from a common
  list menu for every resource type; import is available from the Map and
  POI source lists

### Drafts and Data Safety

- Edits auto-save as local drafts every few seconds and are restored when
  you reopen a resource; uploaded map images are also kept in an
  app-managed draft area, so they survive OS restarts and temp-folder
  cleanup; if a save conflicts with a newer revision, a dialog lets you
  resolve it
- Map, App, POI, Base Map, and Asset all follow the same "not created until
  saved" flow — an abandoned new-resource draft is never written to the
  data folder, and shows up as a draft card in the list that you can resume
  or discard (discarding also releases the draft's image storage)
- Switching the data folder discards all unsaved drafts (draft cards and
  their staging tiles); already-saved data is not affected. Drafts are
  app-global and do not travel between data folders
- Deleting a map moves its original images to the operating system's Trash
  (via Electron's `shell.trashItem`) instead of deleting them immediately,
  so you can rescue them with the OS's standard "Put Back" operation
- MaplatEditor migrates the data folder to the current format automatically
  on first launch after an upgrade — legacy data import, thumbnail
  generation, and originals renaming — without deleting existing data; see
  [Prerequisites](#prerequisites) for details
- Importing a map image is subject to JPEG decode limits. By default, both
  "JPEG decode memory limit" and "JPEG resolution limit" on the Settings
  page are blank, meaning the required amount is determined automatically
  per image; entering a number instead sets an upper **cap** on that
  automatic value (values beyond what this app can handle are lowered
  automatically). An image whose automatic requirement exceeds the
  configured cap is detected before decoding, and the error tells you **how
  much is needed, what is currently configured, and what to set**. Very
  large images (over 100 MP) also show a confirmation dialog before import,
  since decoding takes a long time at that size (roughly 5 minutes at
  100 MP, over an hour at 400 MP). **Stop** in the progress window stops an
  import that has started and leaves nothing behind (the decoding itself
  cannot be interrupted midway, so the stop takes effect when it finishes).
  These are arithmetic thresholds that guard against decompression
  blow-ups; they **do not reserve actual memory**, so raising them will not
  help if the machine runs out of physical memory
- Only one instance of MaplatEditor runs at a time; launching a second
  instance brings the existing window to the front instead of opening a new
  one
- If the data folder's database cannot be opened, the resource lists show
  why — no permission, a read-only location (such as a disk image), a
  folder that cannot be found, or another error — together with how to fix
  it; the fix for a missing permission is worded separately for macOS,
  Windows, and Linux. A database that opens but cannot
  be written to is detected when it is opened, not at the first save

### Export and Import

File dialogs remember the last folder separately for imports, exports, and
image selection, including after restarting the app. Cancelling a dialog
leaves the remembered folder unchanged. If that folder is no longer
available, the dialog opens in Documents. The data storage folder picker
uses the currently configured storage folder when it is available, or
Documents otherwise.

- Apps export as a single ZIP (`{appID}.zip`), optionally including a
  static, PWA-ready build (manifest, icons, splash image); each map/base-map
  source is referenced by a `settingFile` (`maps/<slug>.json`) rather than
  embedded inline, and any base maps the app uses get their own
  `maps/<slug>.json` written into the export alongside the maps'
- POI sources are exported with **Export** on the POI source screen. A
  dialog lets you choose the format — GeoJSON, CSV, or JSON — and, for
  GeoJSON only, whether to include images (a ZIP when there are images to
  bundle). GeoJSON and ZIP keep every field and can be imported back as a
  new source. Image references are resolved automatically only from a ZIP;
  GeoJSON exported without images keeps the asset UUIDs as plain values.
  CSV (UTF-8 with
  BOM, for spreadsheets) keeps only the ID, name, description, address,
  image URL, and coordinates, and tells you which fields were left out;
  JSON is an array of POIs that keeps HTML, custom fields, and asset
  references
- **Import into this source…** reads a CSV or KML file into an existing POI
  source, either by **Append** (every row becomes a new POI; an ID already
  in use gets `-2`, `-3`, ...) or by **Overwrite** (POIs with the same ID
  are updated and the rest are added; empty cells change nothing, and POIs
  not in the file are kept). CSV may be UTF-8 or Shift_JIS; from KML, Point
  placemarks are read (KMZ is not supported). The dialog previews the first
  rows and lists rows that need attention, and one Undo reverts the whole
  import. CSV and KML can also be imported as a new source with **Import
  File** in the list
- Maps export as a ZIP containing the map definition, tiles, both standard
  and 512px thumbnails, and a `pois/` directory holding one `*.geojson` file
  per POI layer together with the images they reference — POI data always
  leaves the map definition as an external file, referenced through a
  layer-ref wrapper; importing such a ZIP restores those layers as managed
  POI sources. When the export cannot write (a folder that cannot be written
  to, a full disk, a destination in use), the dialog gives the same reason
  and next step as MBTiles, and a failed progress window shows no bar, only a
  warning mark and red text. Closing the save dialog without choosing a
  destination shows nothing and returns to the screen you were on
- A map's Web Mercator tiles also export as one **MBTiles** file (MBTiles
  1.3): in the map's **Export** dialog, choose the file format **MBTiles**.
  The file holds the tiles converted to Web Mercator (the ones made in the
  **Mercator Tiles** tab, kept as PNG) together with the metadata, so that
  file alone is enough to serve the map from a tile server. It does not hold
  the tiles of the original old-map image, which are in image coordinates and
  are not a Web Mercator tile set. One map's tile set becomes one file
  (`{slug}.mbtiles`); if a map has several tile sets, the dialog lets you pick
  one. If the map has no Mercator tiles yet, the dialog says so and offers a
  **Generate Mercator tiles** button. It closes the dialog, opens the
  **Mercator Tiles** tab and, when the control points are complete, starts
  generating right away; otherwise the tab says why it cannot. **Stop** in the
  progress window stops the generation without leaving partial tiles and
  without touching the tiles that already exist (a stop that arrives after the
  tiles are committed is not accepted, so the generated tiles stay). When it
  finishes, the window says how many tiles were generated and offers
  **Export to MBTiles** (it saves first, then opens the export dialog with
  MBTiles selected). The export button stays off until the tiles exist. In that tab the generate button is on whenever the control points
  are complete and either the map changed since the last generation or no tile
  set has tiles any more (for example after its base map was deleted); when it
  is off, the tab says which of the two reasons applies (control points
  incomplete / already generated and up to date). A tile set without an attribution cannot be exported: the
  attribution is built from the tile set's attribution and license (image
  and data) and is never left out
  - Which tiles go in: the tile set's `tilejson.json` (written last when the
    tiles are generated) decides. Only tiles within its `minzoom`–`maxzoom`
    and `bounds` are written; leftover tiles of an earlier generation outside
    that range (the generator does not clear the folder) are ignored. The
    generator writes every tile of the range, transparent ones included, so
    a missing tile inside the range means the set is damaged or incomplete:
    the export stops with the reason and asks you to generate the tiles again
    (when `tilejson.json` has no `bounds`, it stops only when a whole zoom
    level is missing). A broken tile (an empty file, or content that is not
    the declared image format — checked by its first bytes) also stops the
    export and names the tile
  - Contents: the `metadata` table has `name`, `format` (the real tile
    format), `bounds` (west,south,east,north — the extent of the tiles, a
    little wider than the edge of the map, as in `tilejson.json`), `center`,
    `minzoom`/`maxzoom` (as in `tilejson.json`), `attribution`, `description`
    (omitted when empty), `type` (`overlay`) and `version`; the `tiles` table
    has `zoom_level`/`tile_column`/`tile_row` with `tile_row` in TMS order (Y
    flipped: `tile_row = 2^z - 1 - y`), a unique index on those three
    columns, and the file carries `application_id` `MPBX`. Tile bytes are the
    same as the PNG files in the Mercator tile set
  - `attribution` is HTML by the specification, and readers put it on screen
    as it is. The source of the image and of the data (`attr`, `dataAttr`)
    is cleaned in the editor with the same narrow allow-list as the viewer's
    attribution (links only; `img`, `script`, `on…` attributes and
    `javascript:` links are dropped), the main process checks the result
    again and escapes everything as text if it is not in that narrow form;
    licenses and notes are always escaped as text. Licenses are written with
    the names used in the editor, and the data part is marked `Data:` so the
    image and the data can be told apart (`Source (License) / Data: Source
    (License)`)
  - The file is written under a working name next to the destination and
    replaces it only when it is complete, in transactions of a few hundred
    tiles. **Stop** in the progress dialog leaves nothing behind (an existing
    file of the same name is not touched). If replacing fails because the
    destination is in use (Windows), it is retried a few times and then
    reported; working files left by a crash (`.{name}.{random}.part`) are
    removed the next time the same name is exported. When the export fails,
    the dialog says why (a folder that cannot be written to, a full disk, a
    destination in use, damaged tiles) and, for anything else, shows the
    details
- If an imported map's ID collides with an existing one, the import no longer
  fails: the map is assigned the next free ID (`{ID}-2`, `{ID}-3`, ...). The
  existing map is never overwritten — the import adds a separate map. IDs are
  unique across maps, apps, POI sources, and image assets, so the same rule
  applies to every kind of import. **Import** in the map list has the same
  shape as in the app list: you choose the ZIP on the list (closing the file
  dialog shows nothing and leaves the list as it was; an app ZIP chosen by
  mistake is stopped before extraction with a message that points to the app
  list), and **Stop** in the progress window stops it (stopping or failing
  leaves no map, tiles, thumbnails, POI sources, or work folder behind, and
  you stay on the list). Only a successful import opens the new map's edit
  screen, and the result names the ID it was registered under; when the ID was
  reassigned it also names the original and the new ID (there is no
  "overwrite" choice for maps, unlike app ZIPs)
- Imported ZIPs (maps, apps, and POI packages) are read as a stream, never
  loaded whole: the central directory is read first (ZIP64 is supported),
  then each entry is decompressed one at a time straight to disk, so memory
  use does not grow with the size of the ZIP. The ZIP is checked before
  anything is extracted: a ZIP file over the size limit, too many entries,
  sizes that do not match the data, or an excessive total expansion are
  refused. While extracting, the bytes actually produced are counted and
  compared with the declared size (and the CRC-32), so an entry that
  decompresses to more than it declares, or to something else, stops the
  import and leaves nothing behind; the declared sizes are never trusted.
  Map and app ZIPs are bounded as a whole before extraction — a ZIP file of
  up to 20 GiB, up to 50,000 entries, up to the larger of 12 GiB and 5.5
  times the ZIP's size of declared expanded total (about 110 GiB for a
  20 GiB ZIP), no single entry of 4 GiB or more, and an expansion ratio of
  at most 80 (once the declared expanded total reaches 1 GiB). POI packages
  may be up to 2 GiB, hold up to 512 entries and 1 GiB in total after
  expansion. The bundled POI payload of a map ZIP (`pois/`
  and `imgs/`) has no total limit, but both routes share the per-image
  limit of 20 MiB (a POI document, `pois/*.geojson`, has its own limit of
  256 MiB) and the payload limit of 512 entries. A ZIP with extra bytes after
  its end record is treated as damaged. Also refused are
  ZIPs with entry names that cannot be stored on every OS (Windows
  reserved names,
  trailing dots or spaces, control characters, `<>:"|?*`, or names that
  differ only in letter case or Unicode normalization). Exports keep the
  letter case of names and number names that differ only in case
  (`foo-2`), so such an exported ZIP can still be imported back
  - **Disk space**: an import extracts into the work folder (the temporary
    folder in the settings) first, so it needs free space of about the
    expanded size. When the work folder and the library are on different
    volumes, placing the tiles copies them, so up to twice that is needed
    for a moment. Before extracting, the import compares the free space with
    the declared expanded size and, if it is not enough, stops with a message
    that shows the size needed and the free space; if the disk fills up
    during extraction it stops with the same message and everything written
    so far is removed
  - **Round trip** (exports are written as ZIP64 when needed, so a map
    export over 2 GiB works): a ZIP the export wrote can be imported back as
    long as it stays within the import limits above — at most 20 GiB, 50,000
    entries, and no single file of 4 GiB or more (the export refuses such a
    file). An export beyond these limits is still written but cannot be
    imported again; the import reports that the file is too large or has too
    many files
- **Import** on the app list reads a ZIP made by an app export (the fixed
  layout) and registers it as an app. Choosing a ZIP first inspects it and
  opens a confirmation (nothing is registered or extracted at this point):
  - It lists the app (`apps/<appID>.json`), the maps and base maps
    (`maps/<ID>.json`) and the POI documents (`pois/*.geojson`), and
    **resolves the references**: the maps, base maps and POIs the app uses
    are registered from the ZIP, and the app refers to the registered maps
    and base maps by uid. Built-in base maps (such as `osm`) use the ones on
    this computer. When the app and a map refer to the same POI document, it
    becomes one POI source
  - **When the same ID already exists** on this computer (the app, a map or
    a user base map), you choose on screen between **Import under a
    different ID** (the default; renamed to `{ID}-2` …), **Overwrite** (the
    uid and ID stay, only the contents are replaced by those in the ZIP) and
    **Use the one on this computer** (maps and base maps only; nothing new is
    created). The role of a base map (base or overlay) always comes from the
    `maptype` in the ZIP's `maps/<ID>.json`, also when you use the one on this
    computer. The POIs of a map for which you chose **Use the one on this
    computer** are not imported and are counted neither as documents nor as
    missing
  - **What an overwrite loses** is shown as text right below the row you set
    to overwrite (it cannot be undone): for a map, the existing original image
    and any tiles and thumbnails that are not in the ZIP; for a base map, the
    existing definition, thumbnail and Mercator tiles are replaced by those in
    the ZIP; for an app, the API keys, manifest settings, keywords and
    coverage return to their defaults, and the site URL and viewer settings
    are replaced by the values in the ZIP's `index.html`; the "About this map"
    text is replaced by the one in the ZIP (lost if the ZIP has none). After the commit,
    the old POI sources that were no longer referenced (those still referenced
    by another app or map are kept) are deleted; the old splash image stays,
    because a duplicated app may share it. When
    the import fails part-way, everything that was moved aside is put back and
    nothing is deleted
  - **Missing references** (in neither the ZIP nor this computer) — maps,
    base maps, POI documents, the splash image and the images of "About this
    map" — are listed by name before
    anything is imported, and you cannot continue until you select **Import
    with the missing references**. A missing map or base map stays as a
    reference by name, so adding that map or base map later reconnects it;
    a missing POI document is dropped (that POI is not connected). That
    section is above the list, right under the file name. The notice after
    the import is one success line plus plain lines (what was registered, and
    what was registered under another ID, overwritten, or taken from this
    computer, one line each); a warning mark is used only for what needs
    attention: the names of what was missing, POI documents that were left
    out, and viewer settings that fell back to the defaults
  - While importing, **Stop** under the progress bar stops it. Stopping puts
    back everything registered so far (maps, base maps, POI sources, images,
    files) and leaves nothing registered (the files of those images move to
    `assets/_trash/`, as when an asset is deleted). A stop that arrives after the commit
    (registering the app) is not accepted, so the imported result stays. A
    failure part-way puts everything back in the same way
  - An export has the Viewer's shape, so values that are not in the ZIP are
    not restored and take the editor defaults. **Restored**: whether PWA is on
    (the presence of `pwa/`); the home position, zoom, splash image, the
    "About this map" text and the start
    map (the app JSON); the viewer settings (overlay, hide markers, marker
    list, border, state URL, share, cache), the site URL and the MapLibre
    version (when 6), which are read back from the form the export writes
    into `index.html`. When they cannot be read (no `index.html`, or another
    shape) they take the defaults and the notice after the import says so.
    **Not restored**: API keys (Mapbox, Google), manifest settings, keywords,
    coverage, the preview port, and a base map's extent (`coverageLngLats`)
    and origin (`sourceMapUid`). An app without a base map is exported with
    overlay off, so its original overlay setting is unknown, and an app
    without a MapLibre base map does not get the MapLibre version written, so
    the version takes the default (5)
  - The same checks as a map ZIP (20 GiB, 50,000 files, expanded total,
    expansion ratio, `../`, absolute paths, symlinks, duplicate names and
    damaged ZIPs are refused; see the item above) run on every path in the
    ZIP before anything is extracted
- A map with unresolved ground-control-point errors cannot be previewed, but
  exporting the map itself still succeeds; an app that includes such a map,
  or that references a map missing from the database (e.g. deleted), is
  blocked from saving, previewing, and exporting until the issue is fixed

### Thumbnails and Localization

- 512px high-definition thumbnails for maps and base maps are
  generated automatically on upload, and backfilled for existing data on
  first launch after upgrading. A map thumbnail whose longer side is 512px
  or less is kept at its own size (never enlarged); base map
  thumbnails, and images chosen with **Replace 512px…**, are scaled to 512px
  on the longer side even when smaller. The backfill
  covers every existing map that has tiles — in any tile format, such as
  TIFF — but no 512px thumbnail; maps that already have one, including
  manually replaced ones, are left untouched
- Maps, base maps, and apps also keep a 52px icon alongside the 512px
  thumbnail; both can be replaced manually (**Replace 512px…** / **Replace
  52px…**) from the Thumbnail management panel, with **Also create 52px
  from 512px** checked by default so a single 512px replacement updates
  both. For base maps, **Generate from coverage** produces the 512px
  thumbnail and the 52px icon together from the same crop. Built-in base
  maps cannot have their thumbnails replaced or generated
- Map and base map thumbnail replacements support Undo and Redo. Save
  writes the changes to disk. You can undo a replacement after saving
  and save again to restore the previous image on disk
- UI available in 11 languages: English, Japanese, German, Korean,
  Vietnamese, Chinese (Simplified), Chinese (Traditional), French, Spanish,
  Thai, and Indonesian. The 9 languages beyond English/Japanese are machine
  translated and have not undergone human quality review
- Open-source (Apache 2.0 from version 0.7.0) — companion to the Maplat
  viewer ecosystem

### Settings and Application Menu

- The Settings screen has three tabs: **Basic settings**, **Base map
  settings** and **MCP server** (a former tab for original-map settings has
  been removed)
- The **MCP server** tab turns on an optional, read-only local server for MCP
  clients such as Claude Code (off by default). See
  [Connecting MCP clients](docs/mcp.md)
- Packaged (distributed) builds no longer show the **Development** menu in
  the application menu; it still appears when running from source or under
  E2E test automation
- The About window shows the copyright notice shared by the Maplat
  repositories (`Copyright 2019-2026 Kohei Otsuka, Code for History / Nayuta, Inc.`) and
  its version line is read from the running app rather than hard-coded

### Host Plugins

- Hosts that embed MaplatEditor (such as SaaS hosts) can register v1
  actions and sources, as well as v2 custom-element panels rendered in a
  separate-origin sandboxed `<iframe>` on the map editing screen, via
  `window.maplatEditor.plugins`. See
  [Plugin actions, sources and panels for Maplat Editor hosts](docs/plugin-registry.md)
- Existing v1 plugins continue to work as before
- The desktop edition has no plugin distribution feature. When no plugin is
  registered, the editor's appearance and behaviour are unchanged

<!-- SECTION 5: Quick Start -->
## Quick Start

<!-- release-pinned:start -->
> **Current release: `v1.4.0-rc.2`** — This block is the only place in
> this repository that carries a release version; everything outside it is
> written against the 1.0 release.

### Download

MaplatEditor is distributed as a desktop installer via GitHub Releases.

| Platform | Installer |
|---|---|
| Windows (x64) | [MaplatEditor-Windows-1.4.0-rc.2-x64-Setup.exe](https://github.com/code4history/MaplatEditor/releases/download/v1.4.0-rc.2/MaplatEditor-Windows-1.4.0-rc.2-x64-Setup.exe) |
| Windows (arm64) | [MaplatEditor-Windows-1.4.0-rc.2-arm64-Setup.exe](https://github.com/code4history/MaplatEditor/releases/download/v1.4.0-rc.2/MaplatEditor-Windows-1.4.0-rc.2-arm64-Setup.exe) |
| macOS (Apple Silicon) | [MaplatEditor-Mac-1.4.0-rc.2-arm64.dmg](https://github.com/code4history/MaplatEditor/releases/download/v1.4.0-rc.2/MaplatEditor-Mac-1.4.0-rc.2-arm64.dmg) |
| macOS (Intel) | [MaplatEditor-Mac-1.4.0-rc.2-x64.dmg](https://github.com/code4history/MaplatEditor/releases/download/v1.4.0-rc.2/MaplatEditor-Mac-1.4.0-rc.2-x64.dmg) |
| Linux (x86_64) | [MaplatEditor-Linux-1.4.0-rc.2-x86_64.AppImage](https://github.com/code4history/MaplatEditor/releases/download/v1.4.0-rc.2/MaplatEditor-Linux-1.4.0-rc.2-x86_64.AppImage) |
| Linux (arm64) | [MaplatEditor-Linux-1.4.0-rc.2-arm64.AppImage](https://github.com/code4history/MaplatEditor/releases/download/v1.4.0-rc.2/MaplatEditor-Linux-1.4.0-rc.2-arm64.AppImage) |

> Release notes and checksums are on the
> [v1.4.0-rc.2 release page](https://github.com/code4history/MaplatEditor/releases/tag/v1.4.0-rc.2).
<!-- release-pinned:end -->

### Screenshots

> Current-version screenshots of the MapList and MapEdit screens are in the
> [Wiki Gallery](https://github.com/code4history/MaplatEditor/wiki/Gallery),
> alongside the legacy Wiki tutorial images.
> The screenshots show the standard desktop edition with no host plugins
> registered.

### Development

#### Setup
Clone the repository and install dependencies.

```bash
git clone https://github.com/code4history/MaplatEditor.git
cd MaplatEditor
pnpm install
```

#### Development Server
Start the development server with hot reload.

```bash
pnpm dev
```

#### Build desktop installer

```bash
pnpm build         # Build the Vite app
pnpm dist          # Build desktop installer for the current OS
pnpm dist:mac      # macOS (universal)
pnpm dist:win      # Windows
pnpm dist:linux    # Linux
```

#### Smoke test scratch folders

Smoke tests (`scripts/*-smoke.mjs`) create their work folders under
`.tmp-smoke/` through `scripts/smoke-scratch.mjs` (`makeSmokeScratch()`).
Every folder is deleted automatically when the process exits — on success,
on exceptions, on `process.exit()`, and on SIGINT/SIGTERM.

- `KEEP_SMOKE_TMP=1` keeps the folders for debugging and prints their
  locations instead of deleting them.
- A hard kill (for example the 600-second timeout of
  `scripts/ci/run-smokes.mjs`) cannot run the cleanup. If leftovers pile
  up, `pnpm run smoke:clean` (or `node scripts/clean-smoke-tmp.mjs`)
  deletes everything inside `.tmp-smoke/` — only inside it.

### Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| Cmd/Ctrl+S | Save |
| Cmd/Ctrl+Z | Undo |
| Cmd/Ctrl+Shift+Z or Cmd/Ctrl+Y | Redo |
| Cmd/Ctrl+X / C / V | Cut / Copy / Paste (GCPs on the map editor's GCP tab; text elsewhere) |
| Cmd/Ctrl+A | Select All (all GCPs of the layer on the GCP tab; text elsewhere) |
| Esc | Close the open window (export choices, import confirmation, range dialog, and so on) wherever the focus is. With two windows stacked, only the front one closes. A progress window stays until the work is done |
| Tab / Shift+Tab | While a window is open, focus cycles inside it and never reaches the screen behind. Closing the window returns focus to the button that opened it |

The Map/App/POI editors and the POI-on-map editing pane share this set. While a window is open, the screen behind it does not respond to the keyboard or the mouse (buttons, fields, and the menu's Undo included).

<!-- SECTION 6: Prerequisites -->
## Prerequisites

> MaplatEditor is a desktop application built with Electron + Vite. There is
> no `engines` field in `package.json`; the versions below are the tested
> development environment.

- Node.js: v20 or v22 (LTS tested via GitHub Actions)
- pnpm: 12.x (required; the project uses pnpm, and CI is pinned to 12.x)

> **Note**: On first launch after upgrading, MaplatEditor automatically
> migrates the data folder to the current format (legacy data import,
> thumbnail generation, and originals renaming to UUID filenames). No
> existing map data is deleted, and each step resumes safely if
> interrupted; startup may take longer than usual on that first run.

<!-- Known Limitations: not one of the 11 template sections; added here as a
     MaplatEditor-specific note. -->
## Known Limitations

- Only one MaplatEditor runs per user data folder (the default for every
  normal launch). Starting it a second time does nothing except bring the
  already-running window to the front; files or URLs passed on the command
  line are not forwarded. A development run (`pnpm dev`) and an installed
  release use different user data folders, so they can run side by side.
  The lock does not protect a data folder shared by several computers
  through cloud sync.
- A map with unresolved ground-control-point errors cannot be previewed
  (exporting the map itself still works); an app that includes such a map,
  or that references a map missing from the database (e.g. deleted), cannot
  be saved, previewed, or exported until the issue is fixed.
- When a map is deleted, its original images go to the operating system's
  Trash; managing that Trash (restoring or emptying) is left to the OS and
  to you, like any other trashed file. Restoring a file from the Trash
  brings back the image file only — the map itself does not reappear in
  MaplatEditor.
- The 9 UI languages added beyond English/Japanese are machine translated
  and have not undergone human quality review.
- The interface currently renders in light mode only, even when the OS is
  set to dark mode.
- The viewer bundled with MaplatEditor (`@maplat/ui`), which is used for
  the preview and copied into exported apps, cannot yet draw maps delivered
  from IIIF. Such maps are not shown in the preview or in exported apps
  until the bundled viewer is a version that supports IIIF delivery.

<!-- SECTION 7 Peer Dependencies: omitted (OpenLayers is bundled as a regular dependency) -->

<!-- SECTION 8: Ecosystem / Related Repositories -->
## Ecosystem

MaplatEditor is part of the Maplat ecosystem by [Code for History](https://github.com/code4history).
See the full ecosystem map (8 repositories + product/corporate sites):

📖 **Ecosystem Map** — *(the diagram is currently kept in a private planning
repository; the Sister repositories table below is the public substitute)*

### Sister repositories

| Repository | License | npm | Role |
|---|---|---|---|
| [Maplat](https://github.com/code4history/Maplat) | Apache 2.0 | `@maplat/ui` | Main viewer |
| [MaplatCore](https://github.com/code4history/MaplatCore) | Apache 2.0 | `@maplat/core` | Core library |
| [MaplatTin](https://github.com/code4history/MaplatTin) | Apache 2.0 | `@maplat/tin` | TIN conversion |
| [MaplatTransform](https://github.com/code4history/MaplatTransform) | Apache 2.0 | `@maplat/transform` | Coordinate transform |
| [MaplatEditor](https://github.com/code4history/MaplatEditor) | Apache 2.0 | — | Data authoring tool (desktop) |
| [Chuci](https://github.com/code4history/Chuci) | MIT | `@c4h/chuci` | Multimedia swiper/viewer components |
| [Quyuan](https://github.com/code4history/Quyuan) | MIT | `@c4h/quyuan` | GeoJSON template extractor |
| [Weiwudi](https://github.com/code4history/Weiwudi) | MIT | `@c4h/weiwudi` | Tile cache Service Worker |

> MaplatEditor is the data authoring tool used to create the maps and POIs
> that the viewers above render. The Maplat ecosystem is end-to-end:
> author with MaplatEditor, serve with any of the viewer libraries.

<!-- SECTION 9: Nayuta links -->
## Links

| Audience | Link | Purpose |
|---|---|---|
| Project info / features / cases | <https://www.maplat.jp/en/> | Product site |
| Sponsor / business inquiry | <https://www.nayuta-inc.co.jp/en/> | Corporate site (Nayuta, Inc.) |

> Apache-licensed repositories (this one) link to both sites.
> MIT-licensed sister repos (Weiwudi / Quyuan / Chuci) carry no Nayuta link.

<!-- SECTION 10: License -->
## License

Apache License 2.0 — see [LICENSE](LICENSE).

```
Copyright 2019-2026 Kohei Otsuka, Code for History / Nayuta, Inc.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```
