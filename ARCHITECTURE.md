# Vibe Canvas architecture and ownership

Vibe Canvas has one authoritative mutation path. The React editor, desktop
bridge, HTTP clients and MCP tools use the same revision-guarded
`DocumentStore`. No renderer or plugin owns a parallel scene or persistence
mechanism. Vibe Relay owns no Canvas scene, command, storage or export authority.

## Desktop runtime

The Electron main process starts the bundled Node engine in a utility process,
waits for its build/runtime health identity, and opens the local React client
in a sandboxed, context-isolated window without Node integration. A narrow
preload bridge exposes native menus, chosen-file dialogs, portable-file
save/open and explicit source-hash checks. Imported source paths are metadata,
not ambient filesystem permission.

The app is single-instance. Closing the last window leaves the engine and
menu-bar entry running; explicit quit terminates the owned service. Engine
failure is reported with a restart path. A service already occupying the
configured port is not adopted as the app's engine.

The default desktop root is
`~/Library/Application Support/Vibe Canvas/`:

- `documents/`: canonical document files, `assets/`, `backups/` and the
  `workspace/` library catalogue.
- `exports/`: immutable SVG/PDF/provenance artifact sets.
- `logs/`: desktop/engine diagnostics.

Application code lives in the packaged bundle; writable data does not.
Build metadata records the source commit and dirty-state flag. Artifact
metadata is separate from an installation or notarization receipt.

## Runtime owners

| Surface | Owner | Responsibility |
| --- | --- | --- |
| Desktop lifecycle | `desktop/main.ts`, `desktop/preload.ts` | Bundled engine, window/menu/tray lifecycle, trusted native bridge |
| Build/install | `scripts/build-desktop.mjs`, `package-desktop.mjs`, `package-dmg.mjs`, `install-desktop.mjs` | Bundling, DMG packaging, artifact identity and explicit guarded local installation/migration |
| Scene/workspace contracts | `src/shared/types.ts`, `workspace.ts` | Serialized nodes/operations, read views, proposals, checkpoints, bundles and libraries |
| Scene domain | `src/domain/scene.ts` | Atomic operation application, geometry, inherited layout and invariants |
| Shared projection | `src/domain/components.ts`, `text.ts`, `connectors.ts` | Resolved instances, deterministic text layout, scoped edge geometry and visibility |
| Font snapshot | `src/domain/fonts.ts`, `src/server/fonts.ts`, `font-collection.ts`, `src/client/fonts.ts` | Runtime-owned installed-font catalogue, shared family/weight/optical-size resolution, complete collection-face extraction, lazy verified client activation and explicit fallback |
| Review rectangles | `src/shared/canvas-marks.ts`, `src/server/canvas-marks.ts`, `src/client/canvas-marks.ts`, `CanvasMarks.tsx` | Independent persisted review version, immutable marked image, HTTP/MCP lifecycle and ephemeral pointer preview |
| Domain recipes | `src/domain/process.ts`, `graph-layout.ts`, `graph-interchange.ts`, `manuscript.ts`, `scientific.ts`, `equations.ts` | Editable process/science composition, bounded graph interchange and math |
| Clipboard/selection | `src/domain/clipboard.ts`, `selection.ts` | Shared dependency closure, identity remapping and paste plans |
| Browser clipboard | `src/client/clipboard.ts` | System clipboard I/O and explicit session-local fallback |
| Source projection | `src/domain/figures.ts` | Stable figure/capture source-to-image projection |
| Capture preparation | `src/client/capture-import.ts`, `CaptureWorkbench.tsx` | File/paste/drop decoding, selected PDF page, explicit derived raster transforms |
| Migration | `src/domain/migration.ts` | Validated one-way legacy readers into the canonical writer version |
| Representative content | `src/domain/demo.ts` | Deterministic Kannstöperi, Relay and diagram seed |
| Persistence | `src/server/store.ts` | Document/workspace lifecycle, writer serialization, history, atomic files and events |
| Projects | `src/server/projects.ts`, `project-api.ts` | Stable ordered page membership, project metadata, explicit MCP scope, portable multi-page files |
| Asset storage | `src/server/assets.ts` | Content-addressed blobs, packed history, bounded portable serialization |
| Ingress validation | `src/server/validation.ts`, `passive-svg.ts`, `captures.ts`, `figures.ts` | Complete contract validation, decoded evidence verification and closed SVG resource boundary |
| Export/inspection | `src/server/export.ts`, `inspection.ts` | Shared resolved SVG/PDF/PNG output, immutable receipts, bounded query and ephemeral focus |
| Workspace adapters | `src/server/workspace-api.ts`, `workbench.ts`, `library.ts`, `workspace.ts` | HTTP/MCP lifecycle, proposals/diffs, checkpoints, recipes and versioned template/token plans |
| MCP/HTTP runtime | `src/server/mcp.ts`, `http.ts`, `index.ts` | Semantic tools, owned parser limits, loopback API/SSE, UI serving and shutdown |
| Document session | `src/client/document-session.ts` | Current-document read projection, serialized intents, revision-aware writes, reconnect and honest failure state |
| Live transport | `src/client/workspace-events.ts` | One ref-counted visible-window SSE connection for document, focus, mark and library events |
| Editor session/commands | `src/client/editor-session.ts`, `editor-commands.ts`, `editor-geometry.ts` | Ephemeral selection, keyboard/pointer ownership and semantic commands |
| Editor/workspace surfaces | `src/client/App.tsx`, `CanvasSurface.tsx`, panels | Reachable document, design, review, sources, composition, library and navigation controls |
| MATLAB/R adapters | `adapters/matlab/`, `adapters/r/` | Existing scientific render and declared provenance to one neutral figure bundle |
| Development service | `scripts/local-service.mjs` | Explicit checkout-bound launchd alternative, not desktop persistence ownership |

## Authoritative lifecycle and read projections

### Projects and page identity

`src/server/projects.ts` owns ordered project membership and metadata in
`documents/projects/<projectId>.json` (version 1). `DocumentStore` remains the
only scene/history writer: a page is a stable existing document identity, not a
new scene implementation. New page files live in `documents/pages/<pageId>.json`;
legacy root document files stay in place. Catalogue adoption is a read projection
to a single-page project; first structural/project changes persist its manifest
without rewriting original scene or history. Each page keeps independent undo,
redo, proposals, checkpoints, review sidecars and source bindings.

Project metadata has a separate revision from page scene revisions. Project/page
writes lock project before page, so archive/order/membership changes serialize
with scene edits and concurrent page archives cannot remove the last active page.
Readonly document paths keep the existing page owner. A new page is staged in the
page directory and becomes discoverable only when its manifest commits. Failed
allocation removes only the uncommitted page. IDs are not inferred from names.

`project-api.ts` exposes lifecycle and portable-project HTTP/MCP paths. One MCP
registration gate scopes all existing page tools, including nested library
sources, to projectId/pageId. Mismatched identities and ambiguous legacy targets
in multi-page projects reject before invoking the semantic handler. Legacy
single-page documentId and global readonly mark discovery remain supported;
reading/focusing a page never establishes a mutable global write target. Portable
bundle payloads are not decorated with transport target metadata.

`ProjectHome`, `PagesPanel` and the project catalogue hook own navigation. The
existing document/editor session edits one page; queued edits retain its identity
across human page changes. Page-creation responses do not steal a newer human
navigation. Pan/zoom is a disposable local per-page preference, not scene state.
Lower-right fit-whole-page and navigation fit-all share one geometry owner.

Portable project envelopes contain ordered page bundles and one shared asset
table, including each page's full history/checkpoints/proposals. All pages/assets
validate before allocation; import creates new identities. Native Save exports
this whole-project envelope. Legacy page-only export/backup/adapters remain
supported for their existing consumers; retirement requires an explicit protocol
change. Project and legacy envelopes share the 128 MiB complete-file limit.
Cross-page reuse is explicit clipboard/template/token copying, not live components.

Document scene writes supply an expected revision. The store checks that
revision inside its serialized writer, validates the complete resulting
document, writes an exclusive temporary file, syncs and atomically replaces
the canonical file. Only then does it publish a change event. A coherent
scene batch is one undo step; undo/redo cross the same owner. Metadata lifecycle
actions use explicit revision-guarded methods rather than invented scene edits.

The client queues document intentions, protects active-document identity and
refreshes after deferred SSE events or reconnection. A failed write remains a
failure until explicitly handled; refreshing persisted state is not evidence
that the failed intent was saved. Pointer, selection, source overlay and
follow-agent-focus state are not persistent scene truth.

Ephemeral focus observations carry the focus owner's runtime UUID and monotonic
sequence. Reconnect reads the latest global focus, including from Project Home,
but an already observed identity is not replayed over later human navigation.
A new runtime identity permits sequence reset after server restart. Read
generations and document/selection intent guards reject superseded observations.

Review rectangles live in `documents/review-marks/<documentId>.json`, with one
human and one agent mark and an independent serialized compare-and-swap version.
Each capture checks the document revision before and after rendering and persists
the immutable bounded PNG, hash, world rectangle and captured node IDs. Later
scene changes make it explicitly stale; current bounded node context does not
rewrite the historical image. Clear retains a version tombstone. These sidecars
are excluded from document undo, duplication, portable bundles and figure export.

One `/api/events` stream multiplexes workspace changes per visible window. Hidden
windows release it; returning windows catch up. A visible session also probes
catalogue revisions every 15 seconds without replacing pending edits. Requests
have a 15-second deadline; write timeouts report an uncertain outcome, not an
assumption that the mutation failed. Background reads do not erase write errors.

Immutable assets are stored by content hash once and referenced from document,
history, checkpoints, proposals and library payloads. HTTP/MCP document views
omit historical scene bodies; summary and bounded query paths do not inflate
every image in every snapshot. Portable serialization carries each referenced
asset once and checks the complete UTF-8 output size before publication.

Project Home owns create/read/rename/duplicate/archive/restore presentation.
Archive is recoverable. Portable imports and backup restores create new
identities. The legacy portable `.vibecanvas` version-1 page envelope contains one document,
its history/checkpoints/proposals and assets, not the whole workspace catalogue.
Its maximum serialized size is 128 MiB. Ordinary JSON requests have a 24 MiB
parser limit; the file-import endpoint has a dedicated bounded envelope.

A proposal stores its base scene hash, proposed scene and semantic diff without
changing the live scene. Acceptance rejects stale scene content instead of
silently rebasing; reject/delete are explicit lifecycle operations. Named
checkpoints support comparison, undoable restoration and duplication into a new
document. Backups persist separately from document edits.

The workspace library has its own revision guard. Templates freeze the shared
clipboard dependency closure; tokens store explicit style fields. Definitions
can be saved, updated or deleted. Updating a definition does not mutate existing
copies. Applying a version is an ordinary document transaction with version
bindings; usage is an owned read projection. Scene reference IDs use the scene
schema, separately from storage-safe document/library IDs.

## Canonical scene and scientific ownership

There is one schema-version-5 writer. Legacy v1–v4 documents/history are migrated
and validated before replacement; unsupported versions, identity mismatches or
failed migrations leave original files unchanged. The packed asset envelope is
a storage concern, not a second editable scene format.

Free-layout parent resize applies constraints recursively. Stack children use
fixed/hug/fill sizing with effective allocated dimensions propagated through
nested layout. Shared text metrics determine wrapping and hug geometry;
editing longer text can grow its container and move affected content below it
in one transaction.

Component families own typed definitions and explicit variants. Instances stay
opaque canonical objects; projection resolves their source subtree and typed
overrides. Both the parent tree and component expansion graph are validated for
cycles before persistence.

Connectors live outside the node tree. Canonical state owns magnets or
scope-relative free endpoints, labels, strokes and independent arrowheads.
Routes are derived, including nested scopes and transient node geometry.
Duplicate/paste preserves internal edge/dependency closure with remapped IDs;
delete removes incident and scope-owned edges, including free-point edges.
Graph layout changes canonical node positions in one undoable batch.

Process/decision/terminator/datastore/swimlane symbols are style semantics over
ordinary editable nodes. Mermaid/DOT adapters accept an explicit directed graph
subset and reject unsupported semantics. Roundtrip scope is supported labels,
shapes and topology, not exact imported geometry or styling. Original graph text
is provenance; exporting uses the current scene.

Figure sources retain stable IDs, rendered SVG, hashes, input files, runtime and
declared semantics. Bound image geometry survives source replacement. Direct
adapter import and staged refresh proposals use the same validation and store
owner. MATLAB/R alone owns calculations. Source checks hash operator-selected
files; metadata paths do not authorize file reads or execution.

Manuscript recipes arrange selected Image panels at 85/180 mm, in up to three
columns, using ordinary wrapper frames and editable letter labels. General
frame/component scaling and source-plot axis alignment are outside this recipe.
Preflight reports size/overflow/typography/missing-semantics issues, not
statistical correctness. Tables remain editable text/layout nodes. Scientific
text uses bundled DejaVu Sans metrics/fonts; equations use bounded allowlisted
TeX converted to deterministic local vector paths with no macros or I/O.

Optional `style.fontFamily` adds bundled DejaVu Serif, semantic system aliases and
installed families; the absent field preserves the bundled scientific default.
The macOS runtime snapshots normal-style outline faces from standard user,
machine and system font directories (bounded depth/file size/count, no caller
paths). `list_fonts` exposes bounded family/weight discovery, never host paths.
Opaque source-hash/face IDs identify a runtime snapshot. Lazy reads reject changed
source bytes; TTC/OTC faces are rebuilt as complete standalone sfnt files with
correct offsets/checksums, retaining cmap and layout tables. The browser verifies
the delivered SHA-256, activates the matching FontFace/metric engine together,
and prepares document fonts at the HTTP response boundary before consumers see
document or preview state. Static faces follow CSS normal-style weight matching;
variable weight/optical size and the same metric engines are shared with export.
Unavailable or unknown requests retain their identity and report bundled fallback.
Restart refreshes discovery; there is no font download, caller-path API or automatic
cross-machine redistribution. Italic scene styles are not yet represented.
Proprietary OS font files are not packaged or embedded. Visible export glyphs
are vectors, with bundled Unicode fonts only in the searchable PDF text layer.

## Evidence and output boundaries

Capture originals retain verified bytes, actual media/dimensions, hash and
source identity. PDF page selection supplies a bounded raster preview with its
page number while retaining the original PDF. Crop, rotation and perspective
are explicit derived sources with transform provenance; they do not replace
original evidence. Reference/audit/alternative/uncertainty bindings are
scene-level semantics, and bound source deletion is prevented.

Raster validation decodes content rather than trusting signatures or supplied
dimensions. SVG is structurally parsed and limited to passive self-contained
content. The PDF image resolver accepts embedded raster data only, not local
paths, network resources or recursive SVG. WebP is normalized for the shared
export path. Source checks and image transforms do not execute source programs.

`create_svg` and SVG data URLs use the capture-source owner in one atomic
source+Image operation. `src/server/svg.ts` owns intrinsic size and data decoding;
the shared passive-SVG validator rejects active/external content. Image geometry
is editable, source-owned paths are not scene objects. Vector export consumes
the original SVG unless an explicit derived transform requires its preview;
MCP image inspection rasterizes SVG only for host-compatible viewing evidence.

Canvas, inspected PNGs and SVG/PDF export consume the same resolved instance,
text, symbol, equation and scoped-connector projection. Canvas-owned text gets
portable glyph paths while retaining text metadata/searchable PDF text.
Source-owned figures remain source-owned renderings. Each export publishes a
unique immutable artifact set with document/frame/revision/physical-size
provenance; same-named frames and repeated exports do not overwrite receipts.

System clipboard input is untrusted. The shared versioned payload validator
checks selected subtrees, component/figure/capture dependencies, review bindings
and internal connectors before remapping IDs and producing a single paste batch.
A failed system clipboard write does not authorize destructive cut.

## Configuration, development and verification

- Desktop: `desktop:dev`, `desktop:build`, `desktop:package`, `desktop:dmg`,
  `desktop:install` and `desktop:smoke` own their distinct lifecycle stages.
- `VIBE_CANVAS_USER_DATA` and `VIBE_CANVAS_PORT` permit isolated desktop
  candidates. Desktop supplies explicit engine data/export/client paths.
- Standalone: `npm run dev`; `npm run build` then `npm start`; optional
  checkout-bound `service:install/status/uninstall`.
- Standalone configuration uses `AGENT_CANVAS_DATA_DIR`,
  `AGENT_CANVAS_EXPORT_DIR`, `AGENT_CANVAS_CLIENT_DIR`,
  `AGENT_CANVAS_ORIGIN` and `PORT`. Default checkout state is ignored
  `.agent-canvas/`; it is not the desktop data directory.
- `.mcp.json` targets the local service at port 4173. The service is not a
  hosted, authenticated multi-user or WAN endpoint.
- `dist/`, `release/`, `node_modules/`, coverage and test outputs are
  generated artifacts. Tests own isolated directories/services, never existing
  user documents.
- Verification, dependency audit and desktop packaging run locally. Real
  app/import/MCP/export/restart evidence and artifact acceptance are verified
  per release candidate, not inferred from unit counts alone.

## Deterministic skeleton

`scripts/bootstrap.mjs` copies the declared skeleton into an explicit separate
target. It rejects source/target overlap, symbolic links, unexpected entries and
conflicting files; an identical replay is a no-op. `verify:bootstrap` exercises
that isolated target's own verification and repeatability, then removes its
temporary state. Bootstrap reproduces this project; it installs no repository
governance or global configuration.
