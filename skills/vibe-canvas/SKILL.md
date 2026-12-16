---
name: vibe-canvas
description: Create or revise editable visuals in Vibe Canvas, including exact-baseline alternatives, diagrams, and figure composition. Not ordinary image/PDF reading, app implementation, or scientific plotting.
---

# Vibe Canvas

Use semantic scene operations and leave the document ready for direct human
editing. Web and native craft own implementation; scientific analysis and figure
skills own values and plot generation. Canvas owns composition and human editing.

## Choose The Relevant Mode

- **New work surface within an existing project:** read
  [pages.md](references/pages.md) for project/page discovery and lifecycle.
- **Current design plus bounded changes:** read
  [baseline-delta.md](references/baseline-delta.md) first. Exact-baseline mode
  takes precedence over reconstruction, ideation, and generic alternatives.
- **Scene creation, structural edits or typography:** read
  [scene-editing.md](references/scene-editing.md) for layout, hierarchy, component
  variants, constraints, fonts, and duplication.
- **SVG artwork, image/PDF audit or reconstruction:** read
  [captures.md](references/captures.md) for direct vectors and persisted evidence.
- **“Where I marked” or a review rectangle:** read
  [marks.md](references/marks.md) before interpreting or editing that area.
- **Review-before-apply proposals, checkpoints, imports, or library reuse:** read
  [reusable-work.md](references/reusable-work.md). Direct edit requests already
  authorize coherent edits; a proposal awaiting acceptance is a different state.
- **Scientific figure composition or refresh:** read
  [scientific-figures.md](references/scientific-figures.md).
- **Flowcharts, graphs, or connectors:** read
  [diagrams.md](references/diagrams.md).

## Shared Write And Evidence Boundaries

Use `list_projects` to resolve the intended project and page, then `open_page`
to read its scene/revision. Pass both `projectId` and `pageId` to every page tool,
including render, query, focus, review marks, undo and proposals. Never infer a
write target from whichever page the human currently displays. The old
`documentId` identifies a page and remains an alias only for single-page projects.

Pass the page revision as `expectedRevision` to every scene write. Project
membership/order uses its separate `expectedProjectRevision`. A failed
or stale write must be re-read and recomputed. Never retry with a guessed revision.

Use `query_scene` for bounded subtree/search inspection. It omits asset payloads;
page with the returned revision, and re-read if that revision has changed. Use
`view_capture_source` for source evidence and `render_canvas` for the current
composed scene. These are different observations.

Inspect the result with `render_canvas` and use `focus_canvas` to bring the human
to the affected nodes in the desktop app. A browser editor remains available at
the returned localhost URL. Preserve exact capture evidence and editable deltas;
never replace a requested editable result with a newly rendered opaque surrogate.

Treat the mockup as a design artifact, not implementation authority for the real app. Confirm production behavior, accessibility, platform conventions, and data contracts in the owning application.

## Local Service

The macOS Vibe Canvas app owns the local engine. Closing its window keeps MCP
running; quitting the app stops it. Open the installed app before attempting to
start a development server, and never start a second engine on its port. Runtime
data lives outside the application bundle. If the app is unavailable, report the
missing local dependency; do not substitute a different visual artifact owner.

When Vibe Canvas is named, never substitute `visualize`, ImageGen, a standalone HTML artifact, Figma, or another canvas because the local MCP dependency is unavailable. Start or repair the declared local service when that is within scope; otherwise report the exact missing dependency and stop without manufacturing an alternative elsewhere.
