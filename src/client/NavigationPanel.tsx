import { useEffect, useRef, useState } from "react";
import { Command, Map, Maximize, MessageSquare, Search, X } from "lucide-react";
import { nodeRect, selectionBounds } from "../domain/scene.js";
import { connectorIsVisible, routeConnector } from "../domain/connectors.js";
import type { DocumentView } from "../shared/types.js";
import { flatten } from "./editor-geometry.js";
import type { EditorSession } from "./editor-session.js";
import "./navigation-panel.css";

export function searchableNodes(
  document: DocumentView,
  query: string,
  reviewOnly = false,
) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return flatten(document).filter(
    (node) =>
      (!reviewOnly || node.review) &&
      words.every((word) =>
        `${node.name} ${node.content.text ?? ""} ${node.type}`
          .toLocaleLowerCase()
          .includes(word),
      ),
  );
}

export function NavigationPanel({ session }: { session: EditorSession }) {
  const [query, setQuery] = useState("");
  const [reviewOnly, setReviewOnly] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [text, setText] = useState("");
  const [kind, setKind] = useState<"comment" | "uncertainty">("comment");
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const document = session.document;
  useEffect(() => {
    if (session.navigationOpen) input.current?.focus();
  }, [session.navigationOpen]);
  useEffect(() => {
    setEditing(null);
    setText("");
    setQuery("");
  }, [document?.id]);
  if (!document) return null;
  const matches = searchableNodes(document, query, reviewOnly);
  const reviews = Object.values(document.scene.nodes).filter(
    (node) => node.review?.status === "open",
  );
  const submitReview = async () => {
    setBusy(true);
    try {
      const saved = editing
        ? await session.apply((current) => {
            const node = current.scene.nodes[editing];
            if (!node?.review)
              throw new Error("This review marker no longer exists");
            return [
              {
                kind: "update",
                id: editing,
                patch: {
                  content: { text: text.trim() },
                  review: { ...node.review, kind },
                },
              },
            ];
          }, "Edit review comment")
        : await session.addReview(kind, text);
      if (saved) {
        setText("");
        setEditing(null);
        setReviewOnly(true);
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="navigation-tools" aria-label="Navigation tools">
        <button
          type="button"
          aria-label="Search layers and text"
          aria-pressed={session.navigationOpen}
          onClick={() => session.setNavigationOpen(!session.navigationOpen)}
        >
          <Search size={16} />
        </button>
        <button
          type="button"
          aria-label="Command palette"
          onClick={() => session.setCommandPaletteOpen(true)}
        >
          <Command size={16} />
        </button>
        <button type="button" aria-label="Fit all" onClick={session.fitAll}>
          <Maximize size={16} />
        </button>
        <button
          type="button"
          aria-label="Fit selection"
          disabled={
            !session.selected.length && !session.selectedConnectors.length
          }
          onClick={session.fitSelection}
        >
          Fit selection
        </button>
        <button
          type="button"
          aria-label="Show minimap"
          aria-pressed={showMap}
          onClick={() => setShowMap(!showMap)}
        >
          <Map size={16} />
        </button>
        <button
          type="button"
          aria-label="Review comments"
          onClick={() => {
            setReviewOnly(true);
            session.setNavigationOpen(true);
          }}
        >
          <MessageSquare size={16} />
          {reviews.length > 0 && <span>{reviews.length}</span>}
        </button>
      </div>
      {session.navigationOpen && (
        <section className="navigation-panel" aria-label="Find and review">
          <header>
            <strong>Find & review</strong>
            <button
              type="button"
              aria-label="Close search"
              onClick={() => session.setNavigationOpen(false)}
            >
              <X size={16} />
            </button>
          </header>
          <label className="navigation-search">
            <Search size={16} />
            <input
              ref={input}
              aria-label="Search layers or text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Layer name or text…"
              onKeyDown={(event) => {
                if (event.key === "Escape") session.setNavigationOpen(false);
              }}
            />
          </label>
          <div className="navigation-filter">
            <button
              type="button"
              aria-pressed={!reviewOnly}
              onClick={() => setReviewOnly(false)}
            >
              All layers
            </button>
            <button
              type="button"
              aria-pressed={reviewOnly}
              onClick={() => setReviewOnly(true)}
            >
              Review
            </button>
            <span>{matches.length} found</span>
          </div>
          <label className="agent-focus-option">
            <input
              type="checkbox"
              checked={session.followAgentFocus}
              onChange={(event) =>
                session.setFollowAgentFocus(event.target.checked)
              }
            />
            Follow explicit agent focus
          </label>
          {session.focusError && (
            <p className="agent-focus-error" role="status">
              {session.focusError}
            </p>
          )}
          <div className="navigation-results">
            {!matches.length && (
              <p>
                {query
                  ? "No matching layers or text."
                  : "Add a review comment or uncertainty marker below."}
              </p>
            )}
            {matches.map((node) => (
              <div
                className={`navigation-result ${session.selected.includes(node.id) ? "selected" : ""}`}
                key={node.id}
              >
                <button
                  type="button"
                  onClick={() => session.revealNode(node.id)}
                >
                  <strong>{node.name}</strong>
                  <span>{node.content.text || node.type}</span>
                  {node.review && (
                    <small>
                      {node.review.kind} · {node.review.status}
                      {node.review.targetNodeId &&
                      !document.scene.nodes[node.review.targetNodeId]
                        ? " · target removed"
                        : ""}
                    </small>
                  )}
                  {node.hidden && <small>Hidden layer</small>}
                </button>
                {node.review && (
                  <div className="review-actions">
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(node.id);
                        setKind(node.review!.kind);
                        setText(node.content.text ?? "");
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={session.isSaving}
                      onClick={() =>
                        void session.apply(
                          (current) => {
                            const marker = current.scene.nodes[node.id];
                            if (!marker?.review)
                              throw new Error(
                                "This review marker no longer exists",
                              );
                            return [
                              {
                                kind: "update",
                                id: node.id,
                                patch: {
                                  review: {
                                    ...marker.review,
                                    status:
                                      marker.review.status === "open"
                                        ? "resolved"
                                        : "open",
                                  },
                                },
                              },
                            ];
                          },
                          node.review!.status === "open"
                            ? "Resolve review"
                            : "Reopen review",
                        )
                      }
                    >
                      {node.review.status === "open" ? "Resolve" : "Reopen"}
                    </button>
                    <button
                      type="button"
                      disabled={session.isSaving}
                      onClick={() =>
                        void session.apply(
                          [{ kind: "delete", ids: [node.id] }],
                          "Delete review",
                        )
                      }
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
          <form
            className="review-compose"
            onSubmit={(event) => {
              event.preventDefault();
              void submitReview();
            }}
          >
            <label>
              {editing ? "Edit marker" : "Add to review"}
              <select
                aria-label="Review marker kind"
                value={kind}
                onChange={(event) => setKind(event.target.value as typeof kind)}
              >
                <option value="comment">Comment</option>
                <option value="uncertainty">Uncertainty</option>
              </select>
            </label>
            <textarea
              aria-label="Review comment"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="What needs a closer look?"
              rows={3}
              maxLength={5000}
              required
            />
            <small>
              {editing
                ? "Editing an existing marker."
                : session.selected.length === 1
                  ? `Linked to ${document.scene.nodes[session.selected[0]]?.name}.`
                  : "Placed as an independent canvas marker."}
            </small>
            <div>
              {editing && (
                <button
                  type="button"
                  onClick={() => {
                    setEditing(null);
                    setText("");
                  }}
                >
                  Cancel edit
                </button>
              )}
              <button type="submit" disabled={!text.trim() || busy}>
                {busy ? "Saving…" : editing ? "Save comment" : "Add marker"}
              </button>
            </div>
          </form>
        </section>
      )}
      {showMap && <Minimap session={session} />}
      {session.commandPaletteOpen && <CommandPalette session={session} />}
    </>
  );
}

function Minimap({ session }: { session: EditorSession }) {
  const document = session.document!;
  const nodes = flatten(document).filter((node) => {
    let current: typeof node | undefined = node;
    while (current) {
      if (current.hidden) return false;
      current = current.parentId
        ? document.scene.nodes[current.parentId]
        : undefined;
    }
    return true;
  });
  const nodeBounds = selectionBounds(
    document.scene,
    nodes.map((node) => node.id),
  );
  const routes = Object.values(document.scene.connectors)
    .filter((connector) => connectorIsVisible(document.scene, connector))
    .map((connector) => routeConnector(document.scene, connector));
  const rects = [
    ...(nodeBounds ? [nodeBounds] : []),
    ...routes.map((route) => route.bounds),
  ];
  const left = Math.min(...rects.map((rect) => rect.x)),
    top = Math.min(...rects.map((rect) => rect.y));
  const bounds = rects.length
    ? {
        x: left,
        y: top,
        width: Math.max(...rects.map((rect) => rect.x + rect.width)) - left,
        height: Math.max(...rects.map((rect) => rect.y + rect.height)) - top,
      }
    : null;
  if (!bounds)
    return <aside className="canvas-minimap">No canvas content yet.</aside>;
  const width = Math.max(bounds.width + 80, (bounds.height + 80) * 1.5);
  const height = width / 1.5;
  const padded = {
    x: bounds.x + bounds.width / 2 - width / 2,
    y: bounds.y + bounds.height / 2 - height / 2,
    width,
    height,
  };
  const rect = session.canvasRef.current?.getBoundingClientRect();
  const viewport = {
    x: -session.pan.x / session.zoom,
    y: -session.pan.y / session.zoom,
    width: (rect?.width || 800) / session.zoom,
    height: (rect?.height || 600) / session.zoom,
  };
  return (
    <aside className="canvas-minimap" aria-label="Canvas minimap">
      <svg
        viewBox={`${padded.x} ${padded.y} ${padded.width} ${padded.height}`}
        preserveAspectRatio="none"
        role="button"
        tabIndex={0}
        aria-label="Navigate canvas minimap"
        onPointerDown={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          session.centerView({
            x:
              padded.x +
              ((event.clientX - box.left) / box.width) * padded.width,
            y:
              padded.y +
              ((event.clientY - box.top) / box.height) * padded.height,
          });
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            session.fitAll();
          }
          const direction = {
            ArrowLeft: [-1, 0],
            ArrowRight: [1, 0],
            ArrowUp: [0, -1],
            ArrowDown: [0, 1],
          }[event.key];
          if (direction) {
            event.preventDefault();
            session.centerView({
              x:
                viewport.x +
                viewport.width / 2 +
                (direction[0] * viewport.width) / 4,
              y:
                viewport.y +
                viewport.height / 2 +
                (direction[1] * viewport.height) / 4,
            });
          }
        }}
      >
        {routes.map((route, index) => (
          <polyline
            key={index}
            points={route.points
              .map((point) => `${point.x},${point.y}`)
              .join(" ")}
            className="minimap-edge"
          />
        ))}
        {nodes.map((node) => {
          const rect = nodeRect(document.scene, node.id);
          return (
            <rect
              key={node.id}
              {...rect}
              className={session.selected.includes(node.id) ? "selected" : ""}
            />
          );
        })}
        <rect {...viewport} className="minimap-viewport" />
      </svg>
      <small>Click to navigate · Enter to fit all</small>
    </aside>
  );
}

function CommandPalette({ session }: { session: EditorSession }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const commands = [
    { name: "Fit all", shortcut: "⇧1", run: session.fitAll },
    {
      name: "Fit selection",
      shortcut: "⇧2",
      run: session.fitSelection,
      disabled: !session.selected.length && !session.selectedConnectors.length,
    },
    {
      name: "Search layers and text",
      shortcut: "⌘F",
      run: () => session.setNavigationOpen(true),
    },
    { name: "Create frame", run: () => void session.createNode("Frame") },
    { name: "Create shape", run: () => void session.createNode("Shape") },
    { name: "Create text", run: () => void session.createNode("Text") },
    {
      name: "Group selection",
      run: () => void session.groupSelection(),
      disabled: !session.selected.length,
    },
    {
      name: "Duplicate selection",
      shortcut: "⌘D",
      run: () => void session.duplicateSelection(),
      disabled: !session.selected.length,
    },
    {
      name: "Connect selected nodes",
      run: () => void session.connectSelectedNodes(),
      disabled: session.selected.length !== 2,
    },
    {
      name: "Arrange graph left to right",
      run: () => void session.autoLayout("left-to-right"),
      disabled: !session.selected.length && !session.selectedConnectors.length,
    },
    {
      name: "Adjust selected capture",
      run: session.editSelectedCapture,
      disabled:
        !session.document?.scene.nodes[session.selected[0]]?.captureSourceId,
    },
    {
      name: "Undo",
      shortcut: "⌘Z",
      run: () => void session.history("undo"),
      disabled: !session.document?.undo.length,
    },
    {
      name: "Redo",
      shortcut: "⇧⌘Z",
      run: () => void session.history("redo"),
      disabled: !session.document?.redo.length,
    },
  ].filter((command) =>
    command.name.toLowerCase().includes(query.toLowerCase()),
  );
  const run = (index: number) => {
    const command = commands[index];
    if (!command || command.disabled) return;
    session.setCommandPaletteOpen(false);
    command.run();
  };
  return (
    <dialog
      ref={ref}
      className="command-palette"
      aria-labelledby="command-palette-title"
      onCancel={() => session.setCommandPaletteOpen(false)}
    >
      <header>
        <h2 id="command-palette-title">Commands</h2>
        <button
          type="button"
          aria-label="Close commands"
          onClick={() => session.setCommandPaletteOpen(false)}
        >
          <X size={16} />
        </button>
      </header>
      <input
        aria-label="Search commands"
        autoFocus
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
        }}
        placeholder="What do you want to do?"
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((index) => Math.min(commands.length - 1, index + 1));
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index) => Math.max(0, index - 1));
          }
          if (event.key === "Enter") {
            event.preventDefault();
            run(active);
          }
        }}
      />
      <div className="command-results">
        {commands.map((command, index) => (
          <button
            key={command.name}
            type="button"
            className={index === active ? "active" : ""}
            disabled={command.disabled}
            onClick={() => run(index)}
          >
            <span>{command.name}</span>
            <kbd>{command.shortcut}</kbd>
          </button>
        ))}
        {!commands.length && <p>No matching commands.</p>}
      </div>
    </dialog>
  );
}
