import { useRef, useState } from "react";
import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  Copy,
  FilePlus2,
  FolderOpen,
  LayoutGrid,
  Search,
} from "lucide-react";
import type { ProjectSummary } from "../shared/projects.js";
import { MAX_CANVAS_BUNDLE_BYTES } from "../shared/workspace.js";
import { projectApi } from "./project-api.js";
import { workspaceApi } from "./workspace-api.js";
import "./workspace.css";

export function ProjectHome({
  onOpen,
  onBack,
  projects: documents,
  onRefresh: load,
  catalogError,
  loading,
}: {
  onOpen: (id: string) => void;
  onBack?: () => void;
  projects: ProjectSummary[];
  onRefresh: () => Promise<void>;
  catalogError: string | null;
  loading: boolean;
}) {
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [rename, setRename] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  const visible = documents.filter(
    (doc) =>
      Boolean(doc.archivedAt) === archived &&
      doc.name.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <main className="document-home">
      <header className="home-header">
        <div className="wordmark">
          <span className="mark" aria-hidden="true">
            <i />
            <b />
          </span>
          Vibe Canvas
        </div>
        <span className="home-local">LOCAL WORKSPACE</span>
        {onBack && (
          <button onClick={onBack}>
            <ArrowLeft size={15} /> Back to canvas
          </button>
        )}
      </header>
      <nav className="home-navigation" aria-label="Project library">
        <p>WORKSPACE</p>
        <button
          className={!archived ? "active" : ""}
          onClick={() => setArchived(false)}
        >
          <LayoutGrid size={17} /> Projects{" "}
          <span>{documents.filter((d) => !d.archivedAt).length}</span>
        </button>
        <button
          className={archived ? "active" : ""}
          onClick={() => setArchived(true)}
        >
          <Archive size={17} /> Archive{" "}
          <span>{documents.filter((d) => d.archivedAt).length}</span>
        </button>
        <div className="home-note">
          Your files. Your machine.
          <br />
          Several pages. One project.
        </div>
      </nav>
      <section className="home-content">
        <div className="home-heading">
          <div>
            <p className="eyebrow">MAKE SOMETHING CLEAR</p>
            <h1>{archived ? "The archive" : "Your projects"}</h1>
            <p>Sketch, compose and think with your agent.</p>
          </div>
          <button onClick={() => input.current?.click()} disabled={busy}>
            <FolderOpen size={17} /> Open project file
          </button>
          <input
            ref={input}
            type="file"
            accept=".vibecanvas,application/json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file)
                void run(async () => {
                  if (file.size > MAX_CANVAS_BUNDLE_BYTES)
                    throw new Error("Canvas file exceeds 128 MB");
                  const result = await workspaceApi.importBundle(
                    JSON.parse(await file.text()),
                  );
                  onOpen(result.document.id);
                });
            }}
          />
        </div>
        {(error || catalogError) && (
          <div className="workspace-error" role="alert">
            {error || catalogError}
            <button onClick={() => void load()}>Retry</button>
          </div>
        )}
        <div className="home-controls">
          <label className="workspace-search">
            <Search size={16} />
            <input
              aria-label="Search projects"
              placeholder="Find a project…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          {!archived && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  const next = await projectApi.create(
                    name.trim() || "Untitled project",
                  );
                  setName("");
                  onOpen(next.pageIds[0]);
                });
              }}
            >
              <input
                aria-label="New project name"
                placeholder="Name your next project"
                value={name}
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
              />
              <button className="primary-action" disabled={busy}>
                <FilePlus2 size={16} /> New project
              </button>
            </form>
          )}
        </div>
        {loading && <p role="status">Loading projects…</p>}
        {!loading && !catalogError && !visible.length && (
          <div className="workspace-empty">
            <LayoutGrid size={30} />
            <h2>
              {search
                ? "No matching projects"
                : archived
                  ? "Nothing archived"
                  : "Room for your next idea"}
            </h2>
            <p>
              {search
                ? "Try another name."
                : archived
                  ? "Archived projects remain recoverable here."
                  : "Create a project or open a portable Canvas file."}
            </p>
          </div>
        )}
        <div className="document-grid">
          {visible.map((doc) => (
            <article key={doc.id} className="document-card">
              <button
                className="document-preview"
                onClick={() => onOpen(doc.pages.find(page => !page.archivedAt)?.id ?? doc.pageIds[0])}
                aria-label={`Open ${doc.name}`}
              >
                <img
                  src={`/api/documents/${doc.pages.find(page => !page.archivedAt)?.id ?? doc.pageIds[0]}/render?maxSize=600&revision=${doc.pages.find(page => !page.archivedAt)?.revision ?? doc.pages[0].revision}`}
                  alt=""
                  loading="lazy"
                  onError={(event) => {
                    event.currentTarget.style.visibility = "hidden";
                  }}
                />
                <span>
                  <ArrowUpRight size={19} />
                </span>
              </button>
              <div className="document-card-body">
                {renaming === doc.id ? (
                  <form
                    className="rename-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void run(async () => {
                        await projectApi.change(
                          doc.id,
                          "rename",
                          doc.revision,
                          rename,
                        );
                        setRenaming(null);
                      });
                    }}
                  >
                    <input
                      aria-label="Rename project"
                      value={rename}
                      autoFocus
                      maxLength={120}
                      onChange={(event) => setRename(event.target.value)}
                    />
                    <button disabled={busy || !rename.trim()}>Save</button>
                    <button type="button" onClick={() => setRenaming(null)}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <button
                    className="document-title"
                    onClick={() => onOpen(doc.pages.find(page => !page.archivedAt)?.id ?? doc.pageIds[0])}
                  >
                    {doc.name}
                  </button>
                )}
                <p>
                  {doc.pages.filter(page => !page.archivedAt).length} {doc.pages.filter(page => !page.archivedAt).length === 1 ? "page" : "pages"} <span>·</span>{" "}
                  {new Date(doc.updatedAt).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                  })}
                </p>
                <div className="document-card-actions">
                  <button
                    disabled={busy}
                    onClick={() => {
                      setRenaming(doc.id);
                      setRename(doc.name);
                    }}
                  >
                    Rename
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const result = await projectApi.duplicate(doc);
                        onOpen(result.document.id);
                      })
                    }
                  >
                    <Copy size={13} /> Duplicate
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await projectApi.change(
                          doc.id,
                          archived ? "restore" : "archive",
                          doc.revision,
                        );
                      })
                    }
                  >
                    <Archive size={13} /> {archived ? "Restore" : "Archive"}
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
