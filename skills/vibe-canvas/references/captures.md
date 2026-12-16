## Capture guidance

- Use `import_capture_source` for PNG, JPEG, WebP, passive SVG, or a PDF with
  an explicitly selected page's raster preview. Retain page number and count.
  Give every immutable evidence item a new
  source ID; never overwrite an existing capture identity.
- Use `view_capture_source` before auditing or reconstructing. It returns the
  persisted visual projection through MCP; SVG is a bounded PNG inspection
  preview with unchanged vector source, and PDF uses its retained passive preview.
- For supplied or generated SVG artwork, use `create_svg` with plain passive,
  self-contained SVG and an intrinsic size or `viewBox`. Do not convert it to PNG
  just to place it in Canvas. Position/size are editable and SVG/PDF exports retain
  vectors; individual paths are not decomposed into scene objects. Use semantic
  scene nodes instead when the user needs individual shapes or labels editable.
- Bind the source `Image` as `reference`, the structured critique container as
  `audit`, and the editable reconstruction container as `alternative`. Bind
  any doubtful reading to the same source as `uncertainty`.
- In baseline-delta mode, retain the exact immutable capture as the unchanged
  alternative base and add only the requested editable delta above it.
- For general reconstruction, build audit and alternative content through
  ordinary `apply_operations` batches. Keep inferred text, boxes, arrows,
  grouping, and reading order editable; never bake a newly rendered
  reconstruction into a second opaque image. Place the exact reference, structured
  audit, and editable alternative beside each other for comparison.
- Treat the visual as evidence, not factual authority. Mark ambiguity instead
  of inventing obscured words, arrow direction, hidden content, or precise
  geometry.
- Crop, rotation and perspective correction are explicit preview derivations.
  Retain the exact original bytes and hash with the transform record; do not
  present corrected or inferred pixels as the original evidence.
- Open the editor for direct source-overlay comparison after a coherent
  alternative exists. Overlay opacity is review state, not scene content.
