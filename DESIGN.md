# Vibe Canvas visual system

## Direction

Part of the vibeSuite **Arbete** family (alongside vibeMail and vibeRefs):
calm forest-green and mint accents over tinted neutral surfaces in both dark
and light modes. The artboard or artifact stays visually dominant while green
selection and handles leave blue figure elements uncontested. Structure should
be familiar before it is distinctive.

The desktop app and browser development surface share the same React visual
workspace. Native menus and dialogs provide local file and application
lifecycle affordances; they do not introduce a second editor design.

## Tokens

### Dark mode (default)
- Canvas: `#171D1F`
- Sidebar / list: `#111719`
- Surface: `#1C2326`
- Hover surface: `#26302F`
- Selected row: `#203029`
- Divider: `#303B3F`
- Text: `#F3F6F4`
- Accent (Mint): `#8FD0B3` (9.0:1 on dark surface `#1C2326`; text on accent button: `#112D20`, 8.34:1)

### Light mode (`prefers-color-scheme: light`)
- Canvas: `#EEF2EF`
- Sidebar / list: `#F5F7F5`
- Surface: `#FFFFFF`
- Hover surface: `#E8EEEA`
- Selected row: `#E4F0E9`
- Divider: `#D4DED7`
- Text: `#18211F`
- Accent (Forest green): `#236448` (text on accent button: `#FFFFFF`, 7.03:1)

### Shared status
- Success: `#57C28C` (dark) / `#1F7A4E` (light)
- Warning: `#E3AB45` (dark) / `#A36A00` (light)
- Danger: `#E26D77` (dark) / `#B8333F` (light)

Chrome uses a system sans stack and fixed product-UI sizes. Reserve primary for
selection, focus and principal actions. Use spacing on a 4px base and 1px borders
for panel and state boundaries.

Scene-owned text is a separate artifact concern: bundled **DejaVu Sans** and
shared deterministic metrics preserve scientific glyphs and wrapping across
canvas, inspection and export. Vector equations use the same local paths in
each projection. Do not substitute chrome fonts for scientific artifact text.

## Workspace structure

Project Home is an artifact catalogue: project identity, page count, visual preview,
search and explicit lifecycle controls. It is not a marketing dashboard.

The editor retains the layer/canvas/Inspector structure and compact toolbar.
The project selector sits in the top bar; the page list sits above Layers.
Page actions expand inline, with a persistent new-page control. Lower-right zoom
includes fit-whole-page. Each page retains its own viewport; a page switch never
retargets an in-flight agent edit.
Design, Review, Sources, Compose and Library are task-specific workspaces over
the same document. Search, fit, minimap, command palette and review markers
support navigation without creating a second document hierarchy.

Review shows proposal/checkpoint identity and before/after meaning beside
explicit actions. Sources shows declared provenance and source-check results.
Compose groups manuscript, process-diagram and scientific-notation controls.
Library presents definitions, versions and copy usage; changing a definition
does not imply that existing copies were updated.

At constrained desktop sizes, task panels scroll within their owned region.
Keep labels, primary controls, errors and recovery reachable instead of
shrinking the canvas text or hiding a required workflow.

## Interaction and state

- Selection, handles, marquee, snapping and guides use the family accent
  (mint `#8FD0B3` in dark mode, forest green `#236448` in light mode) paired
  with a contrasting green casing (`#194D37` in dark mode, `#A6DFC5` in light
  mode) so selection edges stay legible across white pages, dark backgrounds
  and green or blue figure elements while leaving human red and agent blue
  review marks visually distinct.
- Drag/resize previews move nodes and attached connectors together; persistence
  occurs at the semantic transaction boundary.
- Native selects, buttons, text inputs and editable copy own their keyboard
  events before global canvas shortcuts. Hand/Space pan works over content.
- Longer text uses the shared wrapping/layout model; growth and downstream
  reflow remain visible and undoable.
- Pending, failed and saved states are different. A refresh cannot erase an
  unsuccessful action by relabelling it Saved.
- Delayed responses retain their document/source identity. A result from a
  previous selection must not be presented as evidence about the current one.
- Agent-requested focus is optional. Selection, viewport and source-overlay
  comparison are temporary and are not scene mutations.
- Comment and uncertainty markers are editable scene content with explicit
  open/resolved status; an absent target remains legible as an orphaned reference.

## Evidence and composition

Original capture, selected PDF page and derived transform are distinct
identities. The capture workbench previews crop, rotation or perspective before
a derived source is committed. Audit/alternative overlays never mutate the
original and are excluded from export.

Scientific composition uses white frames, deliberate physical size and editable
letter labels around source-owned image panels. Decision text sits inside its
diamond, datastore labels clear the cap, and swimlane labels stay in the header.
Tables are ordinary editable text/layout. Avoid decorative marks that could be
mistaken for data, analysis output or source evidence.

SVG/PDF export and agent inspection share the rendered scene projection; there
is no separate “export look”. Imported scientific SVG remains source-owned.
Preflight warnings communicate concrete size, overflow, type or metadata issues,
not a blanket promise of manuscript or scientific readiness.

## Family identity

Vibe Canvas uses a forest-green (`#236448`) rounded plate with a warm-white
(`#F7F8F4`) canvas frame and a mint (`#8FD0B3`) editable node as its mark, with
a heavier optical stroke weight at 32 px and below. It does not reuse Vibe
Relay's desktop/phone glyph or fixed teal point.
