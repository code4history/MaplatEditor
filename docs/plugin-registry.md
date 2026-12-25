# Plugin actions, sources and panels for Maplat Editor hosts

[日本語](plugin-registry.ja.md)

This page is for the makers of a host product that shows the Maplat Editor screen inside their
own product and wants to add its own **actions** (buttons in the map editing header and items in
the asset list row menu), **sources** (pickers offered in the asset picker, the IIIF import
dialog and the map image picker) and **panels** (custom-element panels rendered in a separate-origin
iframe on the map editing screen). A v1 plugin (actions and sources) is code the host trusts and
registers at run time in the same place as the screen; all existing v1 plugins continue to work as
before. A v2 panel renders its body from a host-managed dedicated origin inside a sandboxed iframe.

In production, panel delivery is used only by SaaS hosts that embed the editor; the desktop edition
has no plugin distribution feature. When no plugin is registered, nothing is offered and the
editor's appearance and behaviour are unchanged.

The exact types are in `src/plugins/contract.ts` — read that file rather than copying them from
here.

## The entry point

The registry is at `window.maplatEditor.plugins`. Call `installEditorPluginRegistry(options?)` at
the startup of the screen (where `window` exists), synchronously, before the first registration.
A host that provides panels passes `{ panels: PanelHost }` on the first successful call; once set,
the panel host is fixed for that window. Calling `installEditorPluginRegistry()` again with no
arguments or with the same `PanelHost` object returns the same registry, while passing a different
`PanelHost` throws. Calling it where there is no `window` throws a `ReferenceError`. When
`window.maplatEditor.plugins` already holds a value that other code put there, or
`window.maplatEditor` is a value that cannot hold the registry, the installer throws instead of
overwriting it (and does not leave a panel host configured). A host that does not install the
entry point sees the same behaviour as an empty registry: nothing is offered and nothing is
called.
The installer is exported from `src/plugins/install.ts`; when you load the editor's own startup
(`src/main.ts`), `installEditorPluginRegistry()` is already called first thing without `panels`,
so the desktop edition has no panel delivery.

## The four functions

The registry offers `register`, `subscribe`, `list` and `setEntitlementVerifier`.

- `register(manifest, impl)` registers one plugin and returns a function that removes that
  registration again.
- `subscribe(listener)` returns a function that removes the listener. Changes made in one
  synchronous step are announced with a single notice.
- `list()` returns the entries, as described in the next section.
- `setEntitlementVerifier(verifier)` sets the entitlement verifier (see below).

Besides these four, the registry has `host`, the port a running plugin calls back into. It holds
one function for now: `window.maplatEditor.plugins.host.reportProgress(invocationId, progress)`
(see Actions).

## Registration checks and states

At registration the manifest is checked: its shape (a JSON Schema subset), the manifest version,
the kind, the license text, the host version (`requires.host`), and that every declared action or
source has its implementation functions (a panel-only plugin may pass `{}` as `impl`). An id holds
one registration at a time: a second registration with the same id stays blocked until the first one
leaves. A declaration with a place the host does not know is skipped, not rejected. A manifest that
declares neither an entry file nor any contribution is refused.

For panels under `contributes.editor`, `panelVersion` controls how `panels` is read:

- When `panelVersion` is omitted, `panels` is ignored (preserving v1 behaviour).
- When `panelVersion` is a positive integer other than `1`, `panels` is ignored without rejecting
  the manifest (the entry remains visible in `list()` as unsupported for panels).
- When `panelVersion` is `1`, `panels` must be a non-empty array of valid
  `EditorPanelDeclaration` items (`id` unique within `panels`, `title`, `place`, `element` matching
  `/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/` and not a reserved name such as `maplat-app`, `maplat-ui`,
  `annotation-xml`, `color-profile`, `font-face`, `font-face-src`, `font-face-uri`,
  `font-face-format`, `font-face-name`, or `missing-glyph`, and optional `context` set to `"none"`
  or `"point-count"`). Validated non-empty `panels` count as an editor contribution.
- Any other `panelVersion` (not a positive integer) or an invalid `panels` value when
  `panelVersion` is `1` fails registration with `invalid-manifest`.

The `kind` must be `"editor"`; any other kind is refused. The host version is checked against
`requires.host["maplat-editor"]`, a semver range. When `requires.host` has no `maplat-editor`
key, there is no condition. A pre-release tag on the host version is left out of the comparison,
so a plugin written for `1.2.0` is accepted by a host at `1.2.0-rc.1`.

`list()` shows every registration with `key` (the table's own id for that registration; it
changes when the same id is registered again), `id`, `manifest`, `state`, and, for a blocked
registration, a `block` with a code — and, when the entitlement verifier refused, its verdict.

| `state` | meaning |
|---|---|
| `checking` | a registration that declares an entitlement is waiting for the verifier's answer and is not decided yet (right after it was registered, right after a verifier was set where there was none, or right after the earlier registration with the same id left and this blocked one moved up). The registration checks themselves are synchronous and never show this state, and a registration that is verified again keeps its previous state until the new answer arrives |
| `active` | usable |
| `blocked` | not usable; `block.code` says why |

The block codes are: a manifest that failed the checks, a host version that is not satisfied, a
duplicate id, an entitlement that was refused, and an entitlement that was declared while no
verifier is set.

## Answers are JSON values

What a plugin function answers (`canRun`, `run`, `list`, `pick`) must be made of JSON values
only: plain objects, arrays, strings, finite numbers, booleans and `null`, nested up to 16
levels. The host copies the answer before using it and drops **the whole answer** when it meets
anything else: a property whose value is `undefined`, a `Date`, a `Map`, a class instance, an
object with a symbol key, `NaN` or `Infinity`. Of an array only its elements are copied; extra
properties set on the array itself are left out. A dropped answer is handled like a call that failed. A `run`
that did its work is then shown as a failure and is not followed by a re-read, a `list` shows no
list, and a `canRun` hides the action for every target of that question. Leave a property out
instead of setting it to `undefined`.

## Actions

An action declares one or more places: `mapEdit.header` (a button in the map editing header),
`assetList.row` (an item in the asset list row menu), `mapList.row` (an item in the map list
row menu) and `appList.header` (a button in the toolbar of the app list, next to the new-item
button). `targets` holds `{ kind, uid }`: `kind` is `"map"` for `mapEdit.header` and `mapList.row`,
`"asset"` for `assetList.row` and `"appList"` for `appList.header`. `uid` is the id of the map or
asset of that header or row. For `appList.header` the targets are always the single fixed entry
`[{ kind: "appList", uid: "appList" }]`, in `canRun` and in `run`, whatever the number of apps, the
search or the range filter; the button also stays in place when the list is empty or failed to
load. The app list has no draft of its own, so the action is never disabled for unsaved changes.
In the map list, a row with unsaved changes (a draft) is shown but disabled, like the asset list.
When nothing is registered for a place, the host adds nothing there. The host follows this order:

1. **Ask.** For the targets on screen, call `canRun(targets)` once and show the action by the
   answers. There are three kinds of answer per target uid: `true` (runnable), `false` (hidden),
   and `{ disabled: <text> }` (shown, but disabled with that reason). The `canRun` question gives
   up after 30 seconds. A question that fails, times out or answers in another shape hides the
   action for every target of that question.
2. **Confirm.** When the declaration has `confirm`, show its `message` before running
   (`destructive: true` marks it as a warning). Without `confirm`, nothing is asked. When a
   registration is replaced while the confirmation is up, the host asks `canRun` again for the
   one target. When that answer is taken over by a newer question, the action does not run;
   the person presses it again.
3. **Run.** Call `run` with the invocation id, the targets and the locale. With `requireClean`
   not `false` (the default), the action is shown but disabled for a target with unsaved
   changes, with a reason asking to save first. This includes a tile URL that has been committed
   and is still waiting to land. `requireClean: false` is only for actions that do not re-read
   afterwards. Only `{ ok: true }` is a success; any other result is shown as a failure.
   Just before calling `run`, the host reads the current answers again; when the target has left
   the view and its answer is gone, the action does not run.
4. **Progress.** While the run is going, the plugin calls
   `window.maplatEditor.plugins.host.reportProgress(invocationId, { message, percent })` and the
   host shows the `message`; `percent` is optional. A call with an invocation id that is unknown
   or already finished is dropped silently. When neither progress nor an answer arrives for 120
   seconds, the progress dialog shows a **Close** button; pressing it finishes with an unknown
   result and drops what arrives later.
5. **Re-read.** After a successful run, the host re-reads the screen once, unless `refreshAfter`
   is `"none"` (the only value it can be set to; when omitted, the place decides). A failed run
   is not followed by a re-read. Pressing **Close** on a run that stopped answering is followed
   by the same re-read. The app list re-reads the apps it had loaded, keeping the search words and
   the range filter, so that newly imported apps show at once. Apps are sorted by slug, not by
   creation time, so a new app does not necessarily come first: the list keeps its scroll
   position, and scrolls to the first new app when it is within the loaded range. A re-read that
   fails is reported as a failure. After a **successful** run, when the map editing screen re-reads:
   - If that map has work in progress, the screen does not load the saved version and keeps the
     editing state. Work in progress means unsaved changes (including ones made by Undo during
     the wait), text typed into fields that do not commit until the field is left, a control
     point placed on one side only or a line being drawn, a marker being dragged or a line or
     frame being reshaped, and a save or a history restore still going.
   - Then it says that the action is complete but the view was not reloaded. When only a
     half-placed control point or line is left, the notice carries a second line naming the tab
     and saying that it can be saved once confirmed. When the person saves later, if the saved
     version has changed, they are asked which one to keep; the text says what each choice loses
     (choosing overwrite there discards what the action wrote to the saved version).
   - In the asset list, a row action shows the row title in the confirmation and in the notice
     (the confirm `message` itself does not need to name the target). After a re-read, the list
     keeps its scroll position and brings the pressed row back into view.
   - After pressing **Close** on a run whose answer never arrives, the same check is made, but
     the notice only says that the result could not be verified.

## Sources

A source declares exactly one place: `asset` (the asset picker), `iiifImport` (the IIIF import
dialog) or `mapImage` (the map image picker). It offers `list({ q?, cursor?, locale })` and
`pick(id, context)`.

- The `list` question gives up after 30 seconds. When several questions are in flight, the
  newest one wins and older answers are dropped. Every open of the picker builds a fresh list
  and a fresh key, and ends a pick that was still waiting. Answers that arrive after the picker
  was closed are dropped.
- A picker picks once: a second pick while one is waiting is dropped.
- `pick` of an `asset` and `iiifImport` source has no time limit and no **Close** button. The
  pick stays waiting until the plugin answers, the picker is closed or opened again, or the
  source is withdrawn, so a plugin must always answer or reject. (The `mapImage` place is
  described under Map image pick answers.)
- **The host does not limit the number or the size of list answers.** A plugin should keep them
  small by itself.
- A list item needs `id` (a non-empty string), `title`, `width`, `height` and `publishable`. The
  `title` of an item is one plain string, not a set of per-language strings; choose the language
  from the `locale` given to `list`. When any item lacks one of these or has the wrong type, the
  whole answer is dropped and that question shows no list.
- Keep titles short: up to 500 characters pass through (longer ones are cut with an ellipsis),
  and a long title breaks the tab it is shown in.

## Thumbnail URLs

A list item's `thumbnailUrl` is shown only when, resolved against the page URL, it is one of:

- an `https:` URL;
- a URL with the same scheme and host (port included) as the page, when the page is `http:` or
  `https:`;
- a raster `data:` URL (png, jpeg, gif or webp).

An SVG `data:` URL, a relative path on the desktop page (its page has no http(s) origin to
resolve against), and anything else show as no image.

## Map image pick answers

`pick` of a `mapImage` source answers either an error (`err` with a text) or a result with
`delivery`, `width`, `height` and optional `warnings`. The answer is shape-checked before it is
used. Of `delivery`, only its `type` and its `url` are written to the map (the url must be an
allowed `https:` address); `width` and `height` are used as the size of the image. `warnings` are
sentences for people. The host turns each one into one string for the current language, drops
repeated ones, and shows the first as a notice with the rest as its details, in the order of the
answer (there is no limit on their number; keep them short and few). `pick` has no
progress port. When no answer arrives, after 120 seconds the dialog shows **Close**, and pressing
it drops the answer. When the source is withdrawn while an answer is pending, the pick is
cancelled.

## Plugin texts

Plugin texts (titles, reasons, confirm messages, warnings, errors) are given either as one
string or as a set of per-language strings. The titles of list items are the exception: they are
plain strings (see Sources). The host turns each plugin text into one string for the current
language and shows that string **as plain text** — it is never interpreted as HTML. A text longer
than 500 characters is cut with an ellipsis.

## Entitlement verifier

A plugin that declares an `entitlement` is blocked while no verifier is set. The verifier's
`verify` answer is awaited for 30 seconds; with no answer by then, the entitlement counts as
refused with the code `unavailable`, the same as an answer the host cannot read. Replace the
verifier by setting the new one **directly, without passing `null` in between**: passing `null`
first closes an open picker and drops a waiting pick. When entitlements change, tell it through
the verifier's `subscribe` listener; the table then verifies again without closing the picker.
When a plugin with an entitlement is registered again, its actions stay hidden until the new
answers arrive, and its sources are withdrawn until the verification finishes — an open picker
closes then.
There is one verifier per window, and every plugin registered in that window shares it (a
verifier set later applies to all registrations). Set it in one place in the host's startup
code. The verifier decides only what the editor shows; authorization for reading and writing
data is also enforced by the host's services.

## Panels (v2)

A panel is a custom UI surface rendered on the map editing screen inside a host-managed frame.
Its body runs inside a sandboxed `<iframe>` loaded from a dedicated origin that differs from the
editor's own origin; it cannot touch the editor DOM, the plugin registry, or host IPC.

### Host setup and ledger (`PanelHost`)

To offer panels, a host passes `{ panels: PanelHost }` to `installEditorPluginRegistry` before any
registration (see `src/plugins/contract.ts` for `PanelHost`, `PanelRef`, and `PanelAsset`).

- `lookup(ref)`: Synchronously returns a frozen `PanelAsset` (`{ origin, buildId, element, allowPointCount }`)
  for `ref` (`{ pluginId, version, panelId }`, where `pluginId` is lower-cased via `foldPluginId`),
  or `null` when the panel is not in the host's ledger.
- `issue(ref, buildId)`: Issues a one-time URL and a `lease` for the verified fixed build.
- `revoke(lease)`: Revokes a lease when the panel closes or when an issued URL fails verification.
- `subscribe(onChange)`: Synchronously notifies the editor when the ledger or host connection
  changes. When switching connections, notify once with an empty ledger first so open panels close
  before re-populating.

### Dedicated origin, isolation and messaging

- **Origin rules**: The asset's `origin` must have a different normalized origin from the editor
  page. An `https:` editor page (SaaS) allows only an `https:` asset origin. Returned `issue` URLs
  must be absolute URLs matching the ledger's normalized `origin`, with no credentials and no `#`
  fragment; otherwise the editor does not load the URL and calls `revoke(lease)`.
- **Iframe isolation**: The editor creates the iframe with `sandbox="allow-scripts"` and
  `referrerPolicy="no-referrer"`, and appends a fresh 128-bit random `nonce` (32 lowercase hex
  characters) as the URL `#` fragment right before setting `src`. The body HTML should be served
  with strict CSP (such as `default-src 'none'`, hashed scripts/styles, and `frame-ancestors` set
  to the single allowed parent origin) and must reject redirects (3xx / `Location`).
- **Building the body**: The editor ships no built-in panel body; each plugin's body is served by the delivery origin.
  The `PanelHost`, `PanelRef` and `PanelAsset` types that a host implements can be imported from
  `src/plugins/install.ts`, the same module as `installEditorPluginRegistry`. A body calls `startPanelBody`
  from `src/plugins/panelBody.ts`, which includes the same value checks as the editor. A minimal example is
  `tests/fixtures/editor-panel/body.ts` with `pointGuide.ts`.

  ```ts
  import { startPanelBody } from "<Editor>/src/plugins/panelBody";
  startPanelBody({
    parentOrigin: "https://editor.example.com", // the single allowed parent origin, embedded at delivery
    element: "sample-point-guide",              // the same name as the declaration's element
    elementFactory: () => class extends HTMLElement {}, // not defined until start
  });
  ```
- **Port handshake and limits**: The panel body uses `startPanelSdk` (`src/plugins/panelSdk.ts`),
  which reads the fragment `nonce`, creates a `MessageChannel`, and posts
  `{ type: "hello", v: 1, nonce }` with one transferred `MessagePort` to the fixed `parentOrigin`.
  After the iframe loads once (a second `load` fails the session) and `hello` is verified
  (`event.source`, sandbox `"null"` origin, matching `nonce`, single port), all further messages go
  over the `MessagePort` as JSON strings of at most **4096** UTF-16 code units and **4096** UTF-8
  bytes:
  - Editor → panel: `start { element }`, `init { locale, theme, revision, context }`,
    `update { locale, theme, revision, context }`.
  - Panel → editor: `ready`, `mounted`, `close` (e.g. on `Escape`),
    `error { code: "definition" | "render" | "protocol" }`.
- **Display values**: `theme` is `"light"` (the SDK sets `--panel-background`, `--panel-foreground`,
  `--panel-accent`, and `--panel-muted` on the custom element). `revision` increases monotonically
  within a session generation; older revisions are ignored. `context` is `null` unless the
  declaration specifies `context: "point-count"` and the ledger sets `allowPointCount: true`, in
  which case `context` is `{ pointCount }` (confirmed GCP pairs in the active editing layer). The
  element implements `applyPanelDisplay({ lang, pointCount })`.

### Chooser, layout and lifecycle

- **Chooser entry**: `MapEdit.vue` shows a panel chooser button at the end of the map editing
  header only when at least one row is visible (an empty ledger hides the button completely).
  Entries with `state === "checking"`, `state === "blocked"` (including denied entitlements),
  unknown `panelVersion` or `place`, missing `PanelHost`, or `lookup` returning `null` are hidden
  from the chooser.
- **Disabled rows**: An `active` entry in the ledger whose `element` or `origin` is invalid is
  shown as disabled with an `invalid_asset` reason; one declaring `context: "point-count"` when
  `allowPointCount` is `false` is shown as disabled with a `point_count_denied` reason.
- **Layout**: When `.mapedit-body` `clientWidth` is **808px or wider**, the 320px panel sits on the
  right (leaving at least 480px for the map column plus an 8px gap). Below 808px, it sits below
  at up to **45%** of the container height (minimum 160px), keeping at least 160px per map in the
  GCP tab.
- **Lifecycle and failure mapping**: Opening a panel has a **30-second** timeout from selection
  until `mounted` arrives. Synchronous re-registration with the same contribution keeps an open
  panel running; reloading the map document or restoring a draft closes it; opening the CRS
  estimation panel closes it and hides the chooser while CRS is visible. Failures map to fixed
  frame messages (never raw exceptions):

| Failure code | Frame message key (`plugin_panel.*`) |
|---|---|
| `timeout` | `timeout` |
| `protocol`, `definition` | `protocol_error` |
| `issue`, `delivery`, `random`, `document`, `hello`, `render` | `failed` |

## Not in this version

- The export hooks (`exportHooks`) are contract types only; hosts in this version never call
  them.
- There is no save port.
- For v1 actions and sources, there is no cross-process relay: they run where the screen runs.
  **Register only code you trust.**
- The desktop edition has no panel distribution feature; panels are for SaaS hosts only.

## Minimal example

Paste this into the web inspector console of a running editor screen. It registers one action
and one source (place `asset`) and keeps the removing function at
`window.examplePluginUnregister`:

```js
window.examplePluginUnregister = window.maplatEditor.plugins.register(
  {
    manifestVersion: 1,
    id: "@example/host-guide",
    version: "1.0.0",
    name: "Host guide example",
    kind: "editor",
    license: "MIT",
    contributes: {
      editor: {
        actions: [{ id: "hello", title: "Hello", places: ["mapEdit.header"] }],
        sources: [{ id: "shelf", title: "Shelf", place: "asset" }],
      },
    },
  },
  {
    actions: {
      hello: {
        // Answer per target uid: true runs, false hides, { disabled: text } disables with a reason.
        canRun: async (targets) => Object.fromEntries(targets.map((target) => [target.uid, true])),
        run: async () => ({ ok: true }),
      },
    },
    sources: {
      shelf: {
        // Two items: a raster data URL thumbnail, and a relative path thumbnail.
        list: async () => ({
          items: [
            { id: "png", title: "PNG thumbnail", thumbnailUrl: "data:image/png;base64,iVBORw0KGgo=", width: 100, height: 100, publishable: true },
            { id: "path", title: "Path thumbnail", thumbnailUrl: "thumb/1.png", width: 100, height: 100, publishable: true },
          ],
        }),
        // A real source resolves the picked item to the uid of an existing asset.
        pick: async (id) => ({ uid: id }),
      },
    },
  },
);
```

`window.maplatEditor.plugins.list()` now shows `@example/host-guide` with the state `active`.
Remove it again:

```js
// Remove the plugin.
window.examplePluginUnregister();
```

`list()` no longer shows it.
