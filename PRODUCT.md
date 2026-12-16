# Vibe Canvas

## Register

product

## Product family

Vibe Canvas belongs to the same local-first personal-tool family as Vibe Relay.
Relay keeps independent Codex and Claude Code sessions within reach; Canvas is
the shared visual workspace where a person and an agent shape durable artifacts.
Vibe is a family of narrow tools, not a suite orchestrator. Canvas does not add
document ownership or image-processing responsibilities to Relay.

## Users and purpose

Researchers, engineers, and collaborators using AI agents (Claude Code, Codex,
Cursor, etc.), MATLAB, or R to capture, audit, compare, and refine structured
mockups, diagrams, and scientific figures.
The primary job is to turn a brief, source render, photographed sketch, PDF page
or existing surface into an editable artifact, then work on the same document
with an agent without handing control to a remote design tool.

The macOS app is the primary entry point for people who should not need a
checkout, terminal or system Node installation to use Canvas. The localhost MCP
endpoint and development-service alternative preserve direct agent and adapter
access to the same document engine.

Success means semantic agent changes appear in the open canvas, human edits use
the same durable transaction owner, and evidence/provenance remains distinct
from editable interpretation. A plausible-looking new rendering is not an
acceptable substitute for an explicitly frozen current build.

## Delivered capability boundaries

- **Local workspace:** project home, ordered pages, create/rename/duplicate/archive/restore,
  search, native open/save, diagnostics, portable files and local backups.
  Closing a window keeps MCP running; quitting explicitly stops it.
  Pages retain independent scene history and remembered viewports. Project files
  preserve every page; MCP targets explicit project/page identities rather than
  following whichever surface the operator has open. Existing documents become
  first pages without lost history. Cross-page reuse is explicit copying.
- **Human–agent review:** rendered MCP inspection, bounded scene queries,
  optional agent focus, proposal preview/accept/reject, named checkpoints and
  alternatives. Failed or stale actions must not masquerade as saved work.
- **Evidence capture:** file/paste/drop images, selected PDF pages, and explicit
  crop/rotation/perspective derivatives with the original retained. Captures
  remain evidence; agents produce editable interpretations and mark uncertainty.
- **Research composition:** stable MATLAB/R figures, declared provenance,
  selected-file hash checks, refresh comparisons/proposals, image-panel
  manuscript composition, physical widths and export preflight.
- **Editable diagrams:** connectors, magnets, orthogonal routing, labels,
  arrowheads, reconnect, graph layout, process symbols, datastores and swimlanes.
  Mermaid/DOT supports a declared semantic subset, not universal conversion.
- **Reusable visual structure:** variants and typed component properties,
  independent frozen templates and explicitly applied versioned style tokens.
- **Scientific notation and navigation:** Greek/supported sub/superscript text,
  bounded vector equations, simple editable tables, search, command palette,
  minimap, fit-to-selection and persistent comment/uncertainty markers.

Portable documents are bounded to 128 MiB and import into a new identity.
Manuscript composition accepts image panels only at 85/180 mm; it does not
rewrite plot internals or scale arbitrary frame/component hierarchies.
Equations use an allowlisted TeX subset, not an executable typesetting system.
Scientific source checks compare explicitly chosen files; they neither rerun
analysis nor prove its scientific validity.

## Brand personality

Precise, quiet, direct. The work and canvas dominate; application chrome recedes.
Status says what happened, what is current and what the operator can do next.

## Anti-references and non-goals

- Marketing pages and generic SaaS dashboards inside the editor.
- Decorative “AI” styling or theatrical automation.
- A full Figma clone, a hand-drawn vector suite, boolean drawing or prototype
  timelines.
- Claims that one platform layout renders faithfully everywhere.
- Automatic image-to-scene inference without an agent's explicit interpretation.
- Arbitrary MATLAB/R/TeX execution, a spreadsheet engine, hosted accounts,
  payments, remote libraries or WAN collaboration.
- Treating a local app bundle as proof of notarization or App Store distribution.

## Design principles

1. Keep the scene authoritative and selection/comparison/focus temporary.
2. Make stacks, groups, components, platform variants and source bindings legible.
3. Favor direct manipulation with explicit feedback over hidden modal state.
4. Preserve web and iOS differences while sharing deliberate families and tokens.
5. Let artifacts carry visual weight; make chrome compact, calm and task-shaped.
6. Preserve original evidence and source-owned scientific meaning through every
   alternative, copy, checkpoint and export.
7. Keep consequential actions revision-aware and recovery truthful.

## Accessibility and inclusion

The target remains WCAG AA contrast and interaction states, visible keyboard
focus, keyboard access to core editing, clear labels for icon controls and
reduced-motion support. Native controls and text entry own their keys before
global canvas shortcuts. This is a product target, not an accessibility
certification claim.
