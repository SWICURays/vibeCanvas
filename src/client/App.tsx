import { Home, Redo2, Save, Search, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CanvasSurface } from "./CanvasSurface.js";
import { useEditorSession } from "./editor-session.js";
import { ICON_SIZE, ToolButton } from "./editor-ui.js";
import { InspectorPanel } from "./InspectorPanel.js";
import { LayersPanel } from "./LayersPanel.js";
import { ProjectHome } from "./ProjectHome.js";
import { ReviewPanel } from "./ReviewPanel.js";
import { SourceWorkbench } from "./SourceWorkbench.js";
import { DiagnosticsPanel } from "./DiagnosticsPanel.js";
import { ComposePanel } from "./ComposePanel.js";
import { LibraryPanel } from "./LibraryPanel.js";
import { CaptureWorkbench } from "./CaptureWorkbench.js";
import { NavigationPanel } from "./NavigationPanel.js";
import { PagesPanel } from "./PagesPanel.js";
import { useProjectCatalog } from "./project-session.js";
import { savePortableDocument } from "./workspace-api.js";

export function App() {
  const session = useEditorSession();
  const catalog = useProjectCatalog();
  const [home, setHome] = useState(
    () => !new URLSearchParams(location.search).has("document"),
  );
  const [panel, setPanel] = useState<
    "inspector" | "review" | "sources" | "diagnostics" | "compose" | "library"
  >("inspector");
  const [commandError, setCommandError] = useState("");
  const activeSession = useRef(session);
  activeSession.current = session;
  const open = (id: string) => {
    setHome(false);
    if (activeSession.current.document?.id !== id)
      void activeSession.current.loadDocument(id);
  };
  useEffect(() => {
    const command = (name: string) => {
      const current = activeSession.current;
      if (name === "home" || name === "new-document") setHome(true);
      else if (name === "undo") void current.history("undo");
      else if (name === "redo") void current.history("redo");
      else if (name === "save-bundle" && current.document)
        void savePortableDocument(current.document).catch((cause) =>
          setCommandError(cause.message),
        );
      else if (name === "diagnostics") {
        setHome(false);
        setPanel("diagnostics");
      } else
        window.dispatchEvent(
          new CustomEvent("vibe-canvas-command", { detail: name }),
        );
    };
    const cleanupCommand = window.vibeDesktop?.onCommand(command);
    const cleanupDocument = window.vibeDesktop?.onDocument(open);
    const opened = (event: Event) =>
      open((event as CustomEvent<string>).detail);
    window.addEventListener("vibe-canvas-open", opened);
    return () => {
      cleanupCommand?.();
      cleanupDocument?.();
      window.removeEventListener("vibe-canvas-open", opened);
    };
  }, []);
  const { document, selected, selectedConnectors, status, zoom } =
    session;
  const project = catalog.projects.find(item => item.pageIds.includes(document?.id ?? ""));

  if (home || (!document && !session.loading && !session.error))
    return (
      <ProjectHome
        onOpen={open}
        onBack={document ? () => setHome(false) : undefined}
        projects={catalog.projects}
        onRefresh={catalog.refresh}
        catalogError={catalog.error}
        loading={catalog.loading}
      />
    );

  if (!document) {
    return (
      <main className="loading">
        <div className="loading-mark" />
        {session.error ? (
          <div role="alert">
            <p>{session.error}</p>
            <button onClick={() => void session.retry()}>Try again</button>
          </div>
        ) : session.loading ? (
          "Loading Vibe Canvas…"
        ) : (
          "No document is open."
        )}
      </main>
    );
  }

  const first = selected[0] ? document.scene.nodes[selected[0]] : null;

  return (
    <main
      className={`app-shell ${panel !== "inspector" ? "workspace-open" : ""}`}
    >
      <header className="topbar">
        <ToolButton label="Project home" onClick={() => setHome(true)}>
          <Home size={16} />
        </ToolButton>
        <div className="wordmark">
          <span className="mark" aria-hidden="true">
            <i />
            <b />
          </span>
          Vibe Canvas
        </div>
        <div className="topbar-separator" />
        <select
          aria-label="Current project"
          value={project?.id ?? ""}
          onChange={(event) => {
            const next = catalog.projects.find(item => item.id === event.target.value);
            if (next) void session.loadDocument(next.pages.find(page => !page.archivedAt)?.id ?? next.pageIds[0]);
          }}
        >
          {!project && <option value="">Loading project…</option>}
          {catalog.projects.filter(item => !item.archivedAt || item.id === project?.id).map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <span className="current-page-name" title={document.name}>{document.name}</span>
        <span
          className="save-state"
          role="status"
          title={session.error ?? undefined}
        >
          <Save size={13} />
          {status}
        </span>
        {session.error && (
          <button className="retry-action" onClick={() => void session.retry()}>
            Reconnect
          </button>
        )}
        <div className="topbar-actions">
          <nav className="workspace-tabs" aria-label="Workspace panels">
            <button
              className={panel === "inspector" ? "active" : ""}
              onClick={() => setPanel("inspector")}
            >
              Design
            </button>
            <button
              className={panel === "review" ? "active" : ""}
              onClick={() => setPanel("review")}
            >
              Review
              {Object.values(document.proposals ?? {}).filter(
                (p) => p.status === "pending",
              ).length
                ? " •"
                : ""}
            </button>
            <button
              className={panel === "sources" ? "active" : ""}
              onClick={() => setPanel("sources")}
            >
              Sources
            </button>
            <button
              className={panel === "compose" ? "active" : ""}
              onClick={() => setPanel("compose")}
            >
              Compose
            </button>
            <button
              className={panel === "library" ? "active" : ""}
              onClick={() => setPanel("library")}
            >
              Library
            </button>
          </nav>
          <ToolButton
            label="Find layers and commands"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent("vibe-canvas-command", { detail: "search" }),
              )
            }
          >
            <Search size={15} />
          </ToolButton>
          <ToolButton
            label="Undo"
            disabled={!document.undo.length}
            onClick={() => void session.history("undo")}
          >
            <Undo2 size={ICON_SIZE} />
          </ToolButton>
          <ToolButton
            label="Redo"
            disabled={!document.redo.length}
            onClick={() => void session.history("redo")}
          >
            <Redo2 size={ICON_SIZE} />
          </ToolButton>
          <span className="zoom-readout">{Math.round(zoom * 100)}%</span>
        </div>
      </header>

      <aside className="project-sidebar">
      <PagesPanel project={project} pageId={document.id} error={catalog.error} onRefresh={catalog.refresh} onOpen={open} />
      <LayersPanel
        document={document}
        selected={selected}
        selectedConnectors={selectedConnectors}
        onSelect={session.selectLayer}
        onSelectConnector={session.selectConnector}
        onGroup={() => void session.groupSelection()}
        onUngroup={() => void session.ungroupSelection()}
        onDuplicate={() => void session.duplicateSelection()}
        onDelete={() => void session.deleteSelection()}
        onReparent={(ids, targetId, position) =>
          void session.reparentLayers(ids, targetId, position)
        }
        onCopy={() => void session.copySelection()}
        onCut={() => void session.cutSelection()}
        onPaste={() => void session.pasteClipboard()}
      />
      </aside>

      <CanvasSurface session={session} />
      <CaptureWorkbench session={session} />
      <NavigationPanel session={session} />

      {panel === "review" ? (
        <ReviewPanel key={document.id} session={session} onOpen={open} />
      ) : panel === "sources" ? (
        <SourceWorkbench
          key={document.id}
          session={session}
          onReview={() => setPanel("review")}
        />
      ) : panel === "compose" ? (
        <ComposePanel key={document.id} session={session} />
      ) : panel === "library" ? (
        <LibraryPanel key={document.id} session={session} />
      ) : panel === "diagnostics" ? (
        <DiagnosticsPanel />
      ) : (
        <InspectorPanel
          document={document}
          selected={selected}
          selectedConnectors={selectedConnectors}
          apply={session.apply}
          onConnectSelected={() => void session.connectSelectedNodes()}
          onAutoLayout={(orientation) => void session.autoLayout(orientation)}
          onCreateComponentFamily={() => void session.createComponentFamily()}
          onInstantiateComponent={() =>
            void session.instantiateSelectedComponent()
          }
          onReorderLayer={(direction) => void session.reorderLayer(direction)}
          onExportFigure={session.exportFigure}
          captureComparison={session.captureComparison}
          onStartCaptureComparison={session.startCaptureComparison}
          onStopCaptureComparison={session.stopCaptureComparison}
          onCaptureComparisonOpacity={session.setCaptureComparisonOpacity}
        />
      )}

      <footer className="statusbar">
        <span>
          {selected.length
            ? `${selected.length} selected`
            : selectedConnectors.length
              ? `${selectedConnectors.length} connector selected`
              : "Nothing selected"}
        </span>
        <span>
          {first
            ? `${first.platform} · ${first.type}`
            : selectedConnectors[0]
              ? `Connector · ${document.scene.connectors[selectedConnectors[0]]?.routing ?? "orthogonal"}`
              : `Scene schema v${document.schemaVersion}`}
        </span>
        <span>
          {commandError ||
            (project?.archivedAt
              ? "Archived project · restore it from Project Home to edit"
              : document.archivedAt
              ? "Archived page · restore it in Pages to edit"
              : "⌘K commands · ⌘C/X/V structured clipboard · ⇧ arrows nudge 10")}
        </span>
        <button
          className="connection-status"
          onClick={() => setPanel("diagnostics")}
        >
          {session.connection === "connected"
            ? "Local engine connected"
            : "Reconnecting…"}
        </button>
      </footer>
    </main>
  );
}
