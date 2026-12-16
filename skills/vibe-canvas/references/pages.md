# Projects and pages

A project contains ordered independent work surfaces, not screens packed farther
apart on one infinite surface. Each page may still hold several frames/variants.
Pages have stable identities and separate scene revisions, undo/redo, proposals,
checkpoints, capture sources, review marks and focus. Project metadata has its own
revision. Existing documents appear as their original first page with history intact.

- Discover with `list_projects`, match the requested project and page, and call
  `open_page`. Use returned identities, never a name as an identity or an invented ID.
- “New surface in VibeMail” means `create_page` in that existing project, not
  `create_document`, a new project, clearing the old scene or moving everything
  out of view. Use `expectedProjectRevision`; re-read after a conflict. The returned
  ordered page list identifies the new page. Use `create_project` for genuinely
  separate work.
- Supply both `projectId` and `pageId` to all subsequent scene, image, render,
  query, focus, undo, proposal, checkpoint and mark tools. A copied legacy review
  reference's `documentId` is its pageId: resolve its containing project from the
  catalogue. Switching the visible page is not retargeting an in-flight edit.
- Duplicate within a project using `create_page` with `duplicatePageId`. Rename,
  archive or restore through `page_lifecycle`; reorder/rename/archive the project
  through `project_lifecycle`. Archiving is recoverable; keep an active page unless
  archiving the project itself. These actions do not clear page history.
- Node/component/source IDs are page-local. Copy across pages with the existing
  clipboard dependency closure or frozen library templates/tokens. These are
  independent copies; do not claim cross-page live component binding. Library
  tools with a nested source `documentId` require that field to equal pageId and
  also take projectId/pageId at the top level for explicit scope.
- `export_project_bundle` or native Save carries every page and its history;
  `export_document_bundle` exports only the explicitly chosen page. Import creates
  new identities, never overwrites a matching project name. Marks and workspace
  library definitions are separate from portable files.

Inspect and focus the page you changed. If the runtime does not advertise these
tools, report that the installed engine needs updating; do not simulate pages
with unrelated documents or a different artifact owner.
