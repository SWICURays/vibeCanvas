## Proposals, checkpoints and reusable work

- For a proposed alternative that the user wants to review before applying,
  create a proposal rather than changing the current scene. Inspect its semantic
  diff and before/after preview; accept only when the user requests acceptance.
  A stale proposal must be recomputed, not silently rebased.
- Direct implementation requests still authorize coherent direct operation
  batches. Do not insert an approval round into every small requested edit.
- Save named checkpoints before explicitly requested exploratory branches.
  Restore is undoable; duplicating a checkpoint creates a separate canvas.
- Native/project Save carries all pages, their history and immutable assets.
  `export_document_bundle` is an explicit single-page export; read
  [pages.md](pages.md) for project lifecycle and page-scoped operations.
  Import and backup restore create new identities; never overwrite an unrelated
  document merely because its name matches.
- Library templates carry their dependency closure. Style tokens and templates
  are versioned copies, not hidden live bindings. Inspect affected usages and
  apply a new version explicitly; updating a definition does not update copies.
