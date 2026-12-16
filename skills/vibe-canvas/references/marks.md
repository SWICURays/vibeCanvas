## Pointing to an area

When the user says “where I marked” or refers to a red review rectangle, call
`read_canvas_context` before interpreting or editing. Use explicit document/mark
IDs from a copied reference when supplied; otherwise the tool selects the latest
human mark. An empty result is not permission to guess from selection or focus.
Read the returned image and its captured revision alongside the current node
context. If `stale` is true, the image is historical evidence, not the current
canvas; re-read the live scene before computing a requested edit.

To point back, use `set_canvas_mark` with the current `expectedVersion` and
`expectedDocumentRevision`. It creates a blue agent rectangle without replacing
the red human reference. Marks are persisted review sidecars, not scene nodes:
they do not affect undo, SVG/PDF or portable document export. Clearing is explicit
through `clear_canvas_mark`; do not clear the user's reference as incidental
cleanup. A mark identifies an area, not authorization for an otherwise unrequested
scene change.
