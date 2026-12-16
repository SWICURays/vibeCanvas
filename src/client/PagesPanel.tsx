import { Archive, ArrowDown, ArrowUp, Copy, FilePlus2, MoreHorizontal, Save } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ProjectSummary } from "../shared/projects.js";
import { projectApi } from "./project-api.js";
import "./pages.css";

export function PagesPanel({ project, pageId, error: catalogError, onRefresh, onOpen }: {
  project?: ProjectSummary; pageId: string; error: string | null; onRefresh: () => Promise<void>; onOpen: (pageId: string) => void;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [showArchived, setShowArchived] = useState(false), [actions, setActions] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null), [name, setName] = useState("");
  const current = useRef({ projectId: project?.id, pageId });
  current.current = { projectId: project?.id, pageId };
  useEffect(() => { setActions(null); setRenaming(null); setShowArchived(false); setError(""); }, [project?.id]);
  const run = async (operation: () => Promise<ProjectSummary>, openResult?: (result: ProjectSummary) => string | undefined) => {
    const basis = { ...current.current }; setBusy(true); setError("");
    try {
      const result = await operation(); await onRefresh();
      if (current.current.projectId === basis.projectId && current.current.pageId === basis.pageId) {
        const next = openResult?.(result); if (next) onOpen(next);
        setRenaming(null); setActions(null);
      }
    } catch (cause) { if (current.current.projectId === basis.projectId) setError(cause instanceof Error ? cause.message : "Page action failed"); await onRefresh(); }
    finally { setBusy(false); }
  };
  if (!project) return <section className="pages-panel"><p role={catalogError ? "alert" : "status"}>{catalogError ?? "Loading pages…"}</p>{catalogError && <button onClick={() => void onRefresh()}>Retry pages</button>}</section>;
  const archived = project.pages.filter(page => page.archivedAt);
  const pages = project.pages.filter(page => showArchived || !page.archivedAt);
  const reorder = (id: string, delta: number) => {
    const ids = [...project.pageIds], index = ids.indexOf(id);
    [ids[index], ids[index + delta]] = [ids[index + delta], ids[index]];
    return projectApi.change(project.id, "reorder", project.revision, undefined, ids);
  };
  return <section className="pages-panel" aria-label="Project pages">
    <header className="pages-heading"><strong>Pages <span>{project.pages.filter(page => !page.archivedAt).length}</span></strong>
      <button aria-label="New page in this project" title="New blank page" disabled={busy || Boolean(project.archivedAt)} onClick={() => void run(
        () => projectApi.createPage(project.id, `Page ${project.pageIds.length + 1}`, project.revision),
        result => result.pageIds.at(-1),
      )}><FilePlus2 size={15} /></button>
    </header>
    {(error || catalogError) && <div className="pages-error" role="alert">{error || catalogError}<button onClick={() => void onRefresh()}>Refresh pages</button></div>}
    {project.archivedAt && <p className="pages-note">Archived project · restore it from Project Home.</p>}
    <div className="pages-list">
      {pages.map(page => <div className={`page-entry ${page.id === pageId ? "active" : ""}`} key={page.id}>
        <div className="page-row">
          <button className="page-select" aria-current={page.id === pageId ? "page" : undefined} onClick={() => onOpen(page.id)} title={page.name}>
            <span className="page-indicator" aria-hidden="true" /><span>{page.name}</span>{page.archivedAt && <Archive size={12} />}
          </button>
          <button className="page-more" aria-label={`Actions for ${page.name}`} aria-expanded={actions === page.id} disabled={busy} onClick={() => setActions(actions === page.id ? null : page.id)}><MoreHorizontal size={14} /></button>
        </div>
        {actions === page.id && <div className="page-actions">
          {renaming === page.id ? <form onSubmit={event => { event.preventDefault(); void run(() => projectApi.changePage(project.id, page.id, "rename", page.revision, name)); }}>
            <input aria-label="Page name" autoFocus value={name} maxLength={120} onChange={event => setName(event.target.value)} disabled={busy} />
            <button aria-label="Save page name" disabled={busy || !name.trim()}><Save size={14} /></button>
          </form> : <button disabled={busy || Boolean(project.archivedAt) || Boolean(page.archivedAt)} onClick={() => { setName(page.name); setRenaming(page.id); }}>Rename</button>}
          <button disabled={busy || Boolean(project.archivedAt)} onClick={() => void run(() => projectApi.createPage(project.id, `${page.name.slice(0, 115)} copy`, project.revision, page.id), result => result.pageIds.at(-1))}><Copy size={12} /> Duplicate</button>
          <div className="page-order">
            <button aria-label={`Move ${page.name} up`} disabled={busy || Boolean(project.archivedAt) || project.pageIds[0] === page.id} onClick={() => void run(() => reorder(page.id, -1))}><ArrowUp size={13} /></button>
            <button aria-label={`Move ${page.name} down`} disabled={busy || Boolean(project.archivedAt) || project.pageIds.at(-1) === page.id} onClick={() => void run(() => reorder(page.id, 1))}><ArrowDown size={13} /></button>
          </div>
          <button disabled={busy || Boolean(project.archivedAt) || (!page.archivedAt && project.pages.filter(item => !item.archivedAt).length <= 1)} onClick={() => void run(
            () => projectApi.changePage(project.id, page.id, page.archivedAt ? "restore" : "archive", page.revision),
            result => page.id === pageId && !page.archivedAt ? result.pages.find(item => !item.archivedAt)?.id : undefined,
          )}><Archive size={12} /> {page.archivedAt ? "Restore" : "Archive"}</button>
        </div>}
      </div>)}
    </div>
    {!!archived.length && <button className="pages-archive-toggle" onClick={() => setShowArchived(!showArchived)}>{showArchived ? "Hide" : "Show"} archived pages ({archived.length})</button>}
    <p className="pages-note" role="status">{busy ? "Updating pages…" : "New page, same project."}</p>
  </section>;
}
