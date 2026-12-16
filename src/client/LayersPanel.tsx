import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Component,
  Copy,
  Frame,
  Group,
  Layers3,
  Square,
  Scissors,
  Trash2,
  Type,
  Ungroup,
  Workflow,
} from "lucide-react";
import { type DragEvent, useState } from "react";
import type { DocumentView, SceneNode } from "../shared/types.js";
import {
  resolveLayerDrop,
  topLevelIds,
} from "./editor-geometry.js";
import { ICON_SIZE, PanelHeader, ToolButton } from "./editor-ui.js";

export function LayersPanel({
  document,
  selected,
  selectedConnectors,
  onSelect,
  onSelectConnector,
  onGroup,
  onUngroup,
  onDuplicate,
  onDelete,
  onReparent,
  onCopy,
  onCut,
  onPaste,
}: {
  document: DocumentView;
  selected: string[];
  selectedConnectors: string[];
  onSelect: (id: string, additive: boolean) => void;
  onSelectConnector: (id: string, additive: boolean) => void;
  onGroup: () => void;
  onUngroup: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onReparent: (
    ids: string[],
    targetId: string,
    position: "before" | "inside" | "after",
  ) => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
}) {
  const selectedSet = new Set(selected);
  const [tab, setTab] = useState<"layers" | "sources">("layers");
  const [dragged, setDragged] = useState<string[]>([]);
  const [drop, setDrop] = useState<{
    targetId: string;
    position: "before" | "inside" | "after";
  } | null>(null);
  return (
    <aside className="layers-panel panel">
      <PanelHeader
        title="Scene"
        detail={
          tab === "layers"
            ? `${Object.keys(document.scene.nodes).length} · ${Object.keys(document.scene.connectors).length} links`
            : `${Object.keys(document.scene.figureSources).length + Object.keys(document.scene.captureSources).length} sources`
        }
      />
      <div className="panel-tabs" role="tablist" aria-label="Scene browser">
        <button
          role="tab"
          aria-selected={tab === "layers"}
          className={tab === "layers" ? "active" : ""}
          onClick={() => setTab("layers")}
        >
          Layers
        </button>
        <button
          role="tab"
          aria-selected={tab === "sources"}
          className={tab === "sources" ? "active" : ""}
          onClick={() => setTab("sources")}
        >
          Sources
        </button>
      </div>
      {tab === "layers" ? (
      <div className="layer-tree" role="tree" aria-label="Scene layers">
        {document.scene.rootIds.map((id) => (
          <LayerRow
            key={id}
            id={id}
            depth={0}
            document={document}
            selected={selectedSet}
            onSelect={onSelect}
            dragged={dragged}
            drop={drop}
            onDragStart={(id, event) => {
              const ids = selectedSet.has(id)
                ? topLevelIds(document, selected)
                : [id];
              if (!selectedSet.has(id)) onSelect(id, false);
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", ids.join(","));
              setDragged(ids);
            }}
            onDragOver={(targetId, position) => {
              if (
                dragged.length &&
                resolveLayerDrop(document, dragged, targetId, position)
              ) {
                setDrop({ targetId, position });
              } else {
                setDrop(null);
              }
            }}
            onDrop={() => {
              if (drop && dragged.length) {
                onReparent(dragged, drop.targetId, drop.position);
              }
              setDragged([]);
              setDrop(null);
            }}
            onDragEnd={() => {
              setDragged([]);
              setDrop(null);
            }}
          />
        ))}
        {Object.keys(document.scene.connectors).length > 0 && (
          <div className="connector-layer-section" role="group" aria-label="Connectors">
            <div className="layer-section-title">Connectors</div>
            {Object.values(document.scene.connectors).map((connector) => (
              <div
                key={connector.id}
                role="treeitem"
                tabIndex={0}
                aria-selected={selectedConnectors.includes(connector.id)}
                className={`layer-row connector-layer-row ${
                  selectedConnectors.includes(connector.id) ? "selected" : ""
                }`}
                onClick={(event) =>
                  onSelectConnector(connector.id, event.shiftKey)
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelectConnector(connector.id, event.shiftKey);
                  }
                }}
              >
                <span className="connector-layer-gutter" />
                <Workflow size={12} />
                <span>{connector.name}</span>
                <em>{connector.label.text || "link"}</em>
              </div>
            ))}
          </div>
        )}
      </div>
      ) : (
        <div className="source-list" role="list" aria-label="Document sources">
          {!!Object.keys(document.scene.figureSources).length && (
            <div className="layer-section-title">Scientific renders</div>
          )}
          {Object.values(document.scene.figureSources).map((source) => {
            const bindings = Object.values(document.scene.nodes).filter(
              (node) => node.figureSourceId === source.id,
            );
            return (
              <button
                key={source.id}
                className={
                  bindings.some((node) => selectedSet.has(node.id))
                    ? "source-row selected"
                    : "source-row"
                }
                disabled={!bindings.length}
                onClick={(event) => onSelect(bindings[0].id, event.shiftKey)}
              >
                <span className={`source-language language-${source.language}`}>
                  {source.language === "matlab" ? "MAT" : "R"}
                </span>
                <span className="source-row-copy">
                  <strong>{source.name}</strong>
                  <small title={source.sourcePath}>{source.sourcePath}</small>
                </span>
                <em>{bindings.length}</em>
              </button>
            );
          })}
          {!!Object.keys(document.scene.captureSources).length && (
            <div className="layer-section-title">Captured evidence</div>
          )}
          {Object.values(document.scene.captureSources).map((source) => {
            const bindings = Object.values(document.scene.nodes).filter(
              (node) => node.captureSourceId === source.id,
            );
            return (
              <button
                key={source.id}
                className={
                  bindings.some((node) => selectedSet.has(node.id))
                    ? "source-row selected"
                    : "source-row"
                }
                disabled={!bindings.length}
                onClick={(event) => onSelect(bindings[0].id, event.shiftKey)}
              >
                <span className="source-language language-capture">
                  {source.original.mediaType === "application/pdf" ? "PDF" : "IMG"}
                </span>
                <span className="source-row-copy">
                  <strong>{source.name}</strong>
                  <small title={source.original.sha256}>
                    {source.width} × {source.height} · {source.original.sha256.slice(0, 8)}
                  </small>
                </span>
                <em>{bindings.length}</em>
              </button>
            );
          })}
          {!Object.keys(document.scene.figureSources).length &&
            !Object.keys(document.scene.captureSources).length && (
            <div className="empty-source-list">
              Capture an image or PDF, or push a MATLAB/R figure, to keep its source here.
            </div>
          )}
        </div>
      )}
      {tab === "layers" && (
      <div className="panel-footer">
        <ToolButton label="Group selection" onClick={onGroup}>
          <Group size={ICON_SIZE} />
        </ToolButton>
        <ToolButton label="Ungroup selection" onClick={onUngroup}>
          <Ungroup size={ICON_SIZE} />
        </ToolButton>
        <ToolButton label="Duplicate selection" onClick={onDuplicate}>
          <Copy size={ICON_SIZE} />
        </ToolButton>
        <ToolButton label="Copy selection" onClick={onCopy}>
          <ClipboardCopy size={ICON_SIZE} />
        </ToolButton>
        <ToolButton label="Cut selection" onClick={onCut}>
          <Scissors size={ICON_SIZE} />
        </ToolButton>
        <ToolButton label="Paste structured content" onClick={onPaste}>
          <ClipboardPaste size={ICON_SIZE} />
        </ToolButton>
        <ToolButton label="Delete selection" tone="danger" onClick={onDelete}>
          <Trash2 size={ICON_SIZE} />
        </ToolButton>
      </div>
      )}
    </aside>
  );
}

function LayerRow({
  id,
  depth,
  document,
  selected,
  onSelect,
  dragged,
  drop,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  id: string;
  depth: number;
  document: DocumentView;
  selected: Set<string>;
  onSelect: (id: string, additive: boolean) => void;
  dragged: string[];
  drop: {
    targetId: string;
    position: "before" | "inside" | "after";
  } | null;
  onDragStart: (id: string, event: DragEvent<HTMLDivElement>) => void;
  onDragOver: (
    targetId: string,
    position: "before" | "inside" | "after",
  ) => void;
  onDrop: () => void;
  onDragEnd: () => void;
}) {
  const node = document.scene.nodes[id];
  const [open, setOpen] = useState(depth < 2);
  return (
    <>
      <div
        role="treeitem"
        tabIndex={0}
        draggable={!node.locked}
        aria-selected={selected.has(id)}
        className={`layer-row ${selected.has(id) ? "selected" : ""} ${
          dragged.includes(id) ? "dragging" : ""
        } ${
          drop?.targetId === id ? `layer-drop-${drop.position}` : ""
        }`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={(event) => onSelect(id, event.shiftKey)}
        onDragStart={(event) => onDragStart(id, event)}
        onDragOver={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          const ratio = (event.clientY - rect.top) / rect.height;
          const container =
            node.type === "Frame" ||
            node.type === "Stack" ||
            node.type === "Group" ||
            node.type === "Component";
          const position =
            ratio < 0.28
              ? "before"
              : ratio > 0.72 || !container
                ? "after"
                : "inside";
          onDragOver(id, position);
        }}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onDrop();
        }}
        onDragEnd={onDragEnd}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect(id, event.shiftKey);
          }
        }}
      >
        <button
          aria-label={open ? "Collapse layer" : "Expand layer"}
          className="disclosure"
          disabled={!node.children.length}
          onClick={(event) => {
            event.stopPropagation();
            setOpen((value) => !value);
          }}
        >
          {node.children.length ? (
            open ? (
              <ChevronDown size={12} />
            ) : (
              <ChevronRight size={12} />
            )
          ) : null}
        </button>
        <LayerIcon type={node.type} />
        <span>{node.name}</span>
        <em>{node.platform === "shared" ? "" : node.platform}</em>
      </div>
      {open &&
        node.children.map((child) => (
          <LayerRow
            key={child}
            id={child}
            depth={depth + 1}
            document={document}
            selected={selected}
            onSelect={onSelect}
            dragged={dragged}
            drop={drop}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
            onDrop={onDrop}
            onDragEnd={onDragEnd}
          />
        ))}
    </>
  );
}

function LayerIcon({ type }: { type: SceneNode["type"] }) {
  if (type === "Text") return <Type size={12} />;
  if (type === "Component" || type === "Instance") {
    return <Component size={12} />;
  }
  if (type === "Stack") return <Layers3 size={12} />;
  if (type === "Group") return <Group size={12} />;
  if (type === "Frame") return <Frame size={12} />;
  return <Square size={12} />;
}
