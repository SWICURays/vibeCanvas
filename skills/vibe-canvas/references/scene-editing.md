## General workflow

- Work in one `apply_operations` batch per coherent intent. Prefer `Stack`, `Component`, and `Instance` nodes over unnecessary absolute coordinates.
- Preserve explicit web and iOS variants. Share tokens and component families, but never assume their layouts should match.
- Re-read the scene after structural changes and use undo if the result breaks hierarchy or intent.

Keep platform, component family, variant, parent, and child order explicit. Use permanent `Group` nodes only for geometric blocks; never persist selection state.

## Interaction and schema-v5 guidance

- `style.fontFamily` accepts bundled `DejaVu Sans` (scientific default), `DejaVu
  Serif`, `system-serif`/`system-rounded` aliases, and installed normal-style
  families such as `Avenir Next`. Call `list_fonts` to discover actual local
  families and weights; use the exact family name rather than a font file path.
  Fonts installed after startup require an app restart. Inspect resolved/fallback metadata;
  do not claim native-platform pixel identity or silently substitute a typeface.
- Use `reparent_nodes` for an ordered block. Free targets preserve materialized world geometry; stack targets own computed placement and order.
- Free children may set horizontal `left`, `center`, `right`, `left-right`, or `scale` and vertical `top`, `center`, `bottom`, `top-bottom`, or `scale` constraints. Stack children use fixed/hug/fill instead.
- Use `define_component_property` for family-wide text, boolean visibility, or instance-swap definitions. Bind every active variant. Use `set_instance_property` to set or clear an override; compatible overrides survive variant switches.
- Instances are opaque projections. Edit a source component to propagate unoverridden source changes; do not mutate projected descendants or simulate detachment.
- For MCP-side duplication, read the complete selected subtree and component dependency closure, remap all internal references once, and create it in one `apply_operations` batch. The editor's copy/cut/paste buttons own the versioned system-clipboard format.
