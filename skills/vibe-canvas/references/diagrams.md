## Diagram guidance

- `apply_workbench` creates process/decision/start-end/data-store symbols,
  swimlanes and supported Mermaid/DOT graphs as editable scene nodes. Use
  `export_graph_text` for live graph serialization. The declared subset carries
  directed topology, labels and supported shapes, not arbitrary styling or
  layout; unsupported semantics reject rather than disappearing silently.

- Use `connect_nodes` for the common magnet-to-magnet edge. Choose explicit north, east, south, or west magnets and give meaningful branch labels.
- Use `update_connector` for label text/position, line style, and independent start/end arrowheads. Use `reconnect_connector` to preserve connector identity while changing one endpoint.
- Treat connector routes as projections. Read `get_scene` with `includeRoutes: true` when auditing route points or degraded status; never persist those points through node operations.
- Use `auto_layout_graph` for one deterministic, undoable left-to-right or top-to-bottom arrangement. Pass the complete intended node set and the current revision.
- Keep every connector inside one free-layout scope. For cross-scope journeys, make the boundary explicit with separate nodes or frames instead of fabricating a dangling edge.
- A selected graph copied in the editor carries only connectors whose attached endpoints are wholly inside the copied node closure.
