import { useEffect, useState } from "react";
import { Component, Palette, RefreshCw } from "lucide-react";
import type { DocumentView } from "../shared/types.js";
import type {
  LibraryApplyRequest,
  LibrarySaveRequest,
  LibrarySnapshot,
  LibrarySummary,
  LibraryUpdateRequest,
} from "../shared/workspace.js";
import type { EditorSession } from "./editor-session.js";
import { request } from "./api.js";
import { subscribeWorkspaceEvents } from "./workspace-events.js";

export function LibraryPanel({ session }: { session: EditorSession }) {
  const document = session.document!;
  const [library, setLibrary] = useState<LibrarySnapshot>({
    revision: 0,
    items: [],
  });
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"template" | "token">("template");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const selected = document.scene.nodes[session.selected[0]];
  const load = async () =>
    setLibrary(await request<LibrarySnapshot>("/api/library"));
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
  useEffect(() => {
    void run(load);
    const refresh = () => {
      void load().catch((cause) => setError(cause.message));
    };
    const offLibrary = subscribeWorkspaceEvents("library", refresh);
    const offReady = subscribeWorkspaceEvents("ready", refresh);
    return () => { offLibrary(); offReady(); };
  }, [document.id]);
  const apply = async (item: LibrarySummary) => {
    const result = await session.runDocumentCommand(
      item.kind === "token" ? "Apply style token" : "Insert library template",
      async (current) => {
        const input: LibraryApplyRequest = {
          expectedRevision: current.revision,
          ...(item.kind === "token"
            ? { selectedIds: session.selected }
            : {
                parentId:
                  selected &&
                  ["Frame", "Group", "Stack"].includes(selected.type)
                    ? selected.id
                    : null,
                x: 40,
                y: 60,
              }),
        };
        const next = await request<{
          document: DocumentView;
          selectedIds: string[];
          selectedConnectorIds: string[];
        }>(`/api/documents/${current.id}/library/${item.id}/instantiate`, {
          method: "POST",
          body: JSON.stringify(input),
        });
        return { document: next.document, value: next };
      },
    );
    if (result)
      result.selectedIds.forEach((id, index) =>
        session.selectLayer(id, index > 0),
      );
  };
  return (
    <aside className="workspace-panel">
      <h2>Reusable library</h2>
      <p>
        Components, diagram fragments and style tokens across canvases. Copies
        carry their version; updates are always explicit.
      </p>
      {error && (
        <div role="alert" className="workspace-error">
          {error}
          <button onClick={() => void run(load)}>Refresh</button>
        </div>
      )}
      <h3>Save from selection</h3>
      <label>
        Kind
        <select
          value={kind}
          onChange={(event) => setKind(event.target.value as typeof kind)}
        >
          <option value="template">Template · nodes and dependencies</option>
          <option value="token">Style token · first selected node</option>
        </select>
      </label>
      <label>
        Name
        <input
          value={name}
          placeholder={
            kind === "template" ? "A reusable panel…" : "A figure style…"
          }
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <button
        className="primary-action"
        disabled={busy || session.isSaving || !selected || !name.trim()}
        onClick={() =>
          void run(async () => {
            const input: LibrarySaveRequest =
              kind === "token"
                ? {
                    kind,
                    name,
                    expectedLibraryRevision: library.revision,
                    style: selected.style,
                  }
                : {
                    kind,
                    name,
                    expectedLibraryRevision: library.revision,
                    documentId: document.id,
                    expectedRevision: document.revision,
                    selectedIds: session.selected,
                    selectedConnectorIds: session.selectedConnectors,
                  };
            setLibrary(
              await request("/api/library", {
                method: "POST",
                body: JSON.stringify(input),
              }),
            );
            setName("");
          })
        }
      >
        Save {kind}
      </button>
      <h3>
        Library · {library.items.length} items{" "}
        <button
          className="library-refresh"
          aria-label="Refresh library"
          onClick={() => void run(load)}
        >
          <RefreshCw size={12} />
        </button>
      </h3>
      {!library.items.length && (
        <p>Select an object or group and save your first reusable item.</p>
      )}
      {library.items.map((item) => (
        <section className="workspace-item" key={item.id}>
          <strong>
            {item.kind === "template" ? (
              <Component size={13} />
            ) : (
              <Palette size={13} />
            )}{" "}
            {item.name}
          </strong>
          <small>
            {item.kind} · version {item.version} · {item.usages.length}{" "}
            placements
          </small>
          <div className="workspace-row">
            <button
              disabled={
                busy ||
                session.isSaving ||
                (item.kind === "token" && !session.selected.length)
              }
              onClick={() => void run(() => apply(item))}
            >
              {item.kind === "token" ? "Apply to selection" : "Insert copy"}
            </button>
            <button
              disabled={busy || session.isSaving || !selected}
              onClick={() =>
                void run(async () => {
                  const input: LibraryUpdateRequest =
                    item.kind === "token"
                      ? {
                          expectedLibraryRevision: library.revision,
                          style: selected.style,
                        }
                      : {
                          expectedLibraryRevision: library.revision,
                          documentId: document.id,
                          expectedRevision: document.revision,
                          selectedIds: session.selected,
                          selectedConnectorIds: session.selectedConnectors,
                        };
                  setLibrary(
                    await request(`/api/library/${item.id}`, {
                      method: "PATCH",
                      body: JSON.stringify(input),
                    }),
                  );
                })
              }
            >
              New version from selection
            </button>
          </div>
          {item.usages.length > 0 && (
            <details>
              <summary>
                {
                  item.usages.filter((usage) => usage.version !== item.version)
                    .length
                }{" "}
                placements use older versions
              </summary>
              {item.usages.slice(0, 30).map((usage) => (
                <p key={`${usage.documentId}-${usage.nodeId}`}>
                  {usage.documentName} · {usage.nodeName} · v{usage.version}
                </p>
              ))}
              {item.usages.length > 30 && (
                <p>{item.usages.length - 30} more placements</p>
              )}
              <p>
                Updating this definition does not change existing canvases.
                Select objects and apply the current token, or insert a new
                template copy.
              </p>
            </details>
          )}
          <div className="workspace-row">
            {deleteId === item.id ? (
              <>
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      setLibrary(
                        await request(`/api/library/${item.id}`, {
                          method: "DELETE",
                          body: JSON.stringify({
                            expectedLibraryRevision: library.revision,
                          }),
                        }),
                      );
                      setDeleteId(null);
                    })
                  }
                >
                  Delete definition · keep copies
                </button>
                <button onClick={() => setDeleteId(null)}>Cancel</button>
              </>
            ) : (
              <button onClick={() => setDeleteId(item.id)}>
                Remove definition…
              </button>
            )}
          </div>
        </section>
      ))}
    </aside>
  );
}
