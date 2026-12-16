## Scientific figure guidance

- Keep MATLAB or R as the authority for values, transformations, exclusions,
  groups, and uncertainty. Vibe Canvas composes renders and annotations; it
  does not run analysis.
- Use `import_figure_bundle` for a new stable source and optional first bound
  image. Use `update_figure_source` for rerenders; preserve the source ID so
  every bound node keeps its identity, parent and geometry.
- Use `propose_figure_refresh` when a new source render needs before/after review.
  A local-file hash check proves only whether the selected declared files match
  the imported provenance. It does not validate the analysis or rerun it.
- `apply_workbench` provides manuscript composition from Image panels, editable
  tables and bounded TeX equations. The analysis still owns every displayed
  value. Use `inspect_manuscript` before exporting a journal-width composition.
- Supply every declared semantic field. Use the literal string `unknown` when
  the source has not established a fact; never infer missing scientific
  meaning from the visual.
- Use `list_figure_sources` to inspect bounded provenance without retrieving
  the SVG payload.
- Export an explicit frame with `export_figure` and a physical width in
  millimetres. Treat the SVG, PDF and provenance paths returned by the server as
  one export receipt.
- Never embed scripts, foreign objects, remote resources, executable URLs,
  credentials or arbitrary code in a figure bundle. A rejected or stale bundle
  must leave the current render unchanged.
