import { useState } from "react";
import { Columns3, FileOutput, Shapes, Sigma } from "lucide-react";
import type { WorkbenchAction } from "../server/workbench.js";
import { manuscriptPreflight } from "../domain/manuscript.js";
import { graphExportText } from "../domain/graph-interchange.js";
import type { DocumentView, FigureExportReceipt } from "../shared/types.js";
import type { EditorSession } from "./editor-session.js";
import { request } from "./api.js";

export function ComposePanel({ session }: { session: EditorSession }) {
  const document = session.document!;
  const [mode, setMode] = useState("manuscript");
  const [width, setWidth] = useState<85 | 180>(180);
  const [columns, setColumns] = useState<1 | 2 | 3>(2);
  const [symbol, setSymbol] = useState<
    "process" | "decision" | "terminator" | "datastore"
  >("process");
  const [label, setLabel] = useState("New step");
  const [lanes, setLanes] = useState("Researcher\nAgent\nReview");
  const [format, setFormat] = useState<"mermaid" | "dot">("mermaid");
  const [graph, setGraph] = useState(
    'flowchart TB\nstart(["Capture"]) --> review{"Ready?"}\nreview -->|Yes| done(["Done"])\nreview -->|No| edit["Revise"]\nedit --> review',
  );
  const [expression, setExpression] = useState(
    "\\alpha + \\beta = \\frac{1}{2}",
  );
  const [table, setTable] = useState(
    "Group\tN\tEstimate\nA\t20\t0.42\nB\t24\t0.57",
  );
  const [error, setError] = useState("");
  const [exported, setExported] = useState<FigureExportReceipt | null>(null);
  const [preflight, setPreflight] = useState<ReturnType<
    typeof manuscriptPreflight
  > | null>(null);
  const frame =
    document.scene.nodes[session.selected[0]]?.type === "Frame"
      ? document.scene.nodes[session.selected[0]]
      : undefined;
  const parentId = frame?.id ?? null;
  const run = async (action: () => Promise<void> | void) => {
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const apply = async (action: WorkbenchAction) => {
    const result = await session.runDocumentCommand(
      action.kind,
      async (current) => {
        const response = await request<{ document: DocumentView }>(
          `/api/documents/${current.id}/workbench`,
          {
            method: "POST",
            body: JSON.stringify({
              action,
              expectedRevision: current.revision,
            }),
          },
        );
        return { document: response.document, value: true };
      },
    );
    if (result) {
      session.selectLayer(
        "frameId" in action ? action.frameId : action.id,
        false,
      );
      setPreflight(null);
    }
  };
  return (
    <aside className="workspace-panel">
      <h2>Compose</h2>
      <p>Precise figures, editable diagrams and scientific notation.</p>
      <label>
        Workspace tool
        <select value={mode} onChange={(event) => setMode(event.target.value)}>
          <option value="manuscript">Manuscript figure</option>
          <option value="diagram">Process diagram</option>
          <option value="science">Equation & table</option>
        </select>
      </label>
      {(error || session.error) && (
        <div className="workspace-error" role="alert">
          {error || session.error}
        </div>
      )}
      {mode === "manuscript" && (
        <>
          <h3>
            <Columns3 size={14} /> Panels A, B, C…
          </h3>
          <p>
            Select figure or image panels in reading order. Source identities
            and analysis stay intact; images move into a new labelled frame.
            General frames and component layouts are not scaled by this tool.
          </p>
          <label>
            Journal width
            <select
              value={width}
              onChange={(event) =>
                setWidth(Number(event.target.value) as 85 | 180)
              }
            >
              <option value={85}>85 mm · single column</option>
              <option value={180}>180 mm · full width</option>
            </select>
          </label>
          <label>
            Panel columns
            <select
              value={columns}
              onChange={(event) =>
                setColumns(Number(event.target.value) as 1 | 2 | 3)
              }
            >
              {[1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <button
            className="primary-action"
            disabled={
              !session.selected.length ||
              session.selected.some(
                (id) => document.scene.nodes[id]?.type !== "Image",
              ) ||
              session.isSaving
            }
            onClick={() =>
              void run(() =>
                apply({
                  kind: "compose-manuscript",
                  frameId: `manuscript-${crypto.randomUUID()}`,
                  panelIds: session.selected,
                  widthMm: width,
                  columns,
                }),
              )
            }
          >
            Compose {session.selected.length || "selected"} panels
          </button>
          <h3>
            <FileOutput size={14} /> Export preflight
          </h3>
          <p>
            {frame
              ? `Selected frame: ${frame.name}`
              : "Select a frame to inspect and export."}
          </p>
          <div className="workspace-row">
            <button
              disabled={!frame}
              onClick={() =>
                void run(() => {
                  setPreflight(
                    manuscriptPreflight(document.scene, frame!.id, width),
                  );
                })
              }
            >
              Check figure
            </button>
            <button
              disabled={!frame || session.isSaving}
              onClick={() =>
                void run(async () => {
                  const check = manuscriptPreflight(
                    document.scene,
                    frame!.id,
                    width,
                  );
                  setPreflight(check);
                  if (!check.ok)
                    throw new Error(
                      "Resolve the preflight errors before exporting from the manuscript workbench.",
                    );
                  setExported(await session.exportFigure(frame!.id, width));
                })
              }
            >
              Export SVG + PDF
            </button>
          </div>
          {preflight && (
            <section className="workspace-item">
              <strong>
                {preflight.ok
                  ? "No blocking preflight errors"
                  : "Figure needs attention"}
              </strong>
              <p>
                {preflight.widthMm} × {preflight.heightMm.toFixed(1)} mm
              </p>
              {preflight.issues.map((issue, index) => (
                <p key={index}>
                  <strong>{issue.severity}</strong> · {issue.message}
                </p>
              ))}
            </section>
          )}
          {exported && (
            <section className="workspace-item">
              <strong>Exported with provenance</strong>
              <p className="source-path">{exported.pdfPath}</p>
              <p className="source-path">{exported.svgPath}</p>
            </section>
          )}
        </>
      )}
      {mode === "diagram" && (
        <>
          <h3>
            <Shapes size={14} /> Process symbols
          </h3>
          <label>
            Symbol
            <select
              value={symbol}
              onChange={(event) =>
                setSymbol(event.target.value as typeof symbol)
              }
            >
              <option value="process">Process</option>
              <option value="decision">Decision</option>
              <option value="terminator">Start / end</option>
              <option value="datastore">Data store</option>
            </select>
          </label>
          <label>
            Label
            <input
              value={label}
              maxLength={2000}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          <button
            disabled={session.isSaving}
            onClick={() =>
              void run(() =>
                apply({
                  kind: "process-symbol",
                  id: `symbol-${crypto.randomUUID()}`,
                  symbol,
                  text: label,
                  parentId,
                  x: 40,
                  y: 60,
                }),
              )
            }
          >
            Insert symbol
          </button>
          <h3>Swimlanes</h3>
          <label>
            One lane per line
            <textarea
              value={lanes}
              onChange={(event) => setLanes(event.target.value)}
            />
          </label>
          <button
            disabled={session.isSaving}
            onClick={() =>
              void run(() =>
                apply({
                  kind: "swimlanes",
                  id: `lanes-${crypto.randomUUID()}`,
                  lanes: lanes.split("\n").filter((line) => line.trim()),
                }),
              )
            }
          >
            Create swimlanes
          </button>
          <h3>Mermaid / DOT</h3>
          <p>
            Directed nodes and labelled edges, plus process, decision, start/end
            and data-store shapes. Unsupported semantics are rejected. Styling
            and positions are not interchanged.
          </p>
          <label>
            Format
            <select
              value={format}
              onChange={(event) =>
                setFormat(event.target.value as typeof format)
              }
            >
              <option value="mermaid">Mermaid flowchart</option>
              <option value="dot">Graphviz DOT</option>
            </select>
          </label>
          <label>
            Graph source
            <textarea
              value={graph}
              maxLength={100000}
              onChange={(event) => setGraph(event.target.value)}
            />
          </label>
          <div className="workspace-row">
            <button
              disabled={session.isSaving}
              onClick={() =>
                void run(() =>
                  apply({
                    kind: "import-graph",
                    frameId: `graph-${crypto.randomUUID()}`,
                    source: graph,
                    format,
                  }),
                )
              }
            >
              Import as editable graph
            </button>
            <button
              disabled={!frame}
              onClick={() =>
                void run(() => {
                  setGraph(graphExportText(document.scene, frame!.id, format));
                })
              }
            >
              Read selected graph
            </button>
            <button
              onClick={() =>
                void run(async () => {
                  await navigator.clipboard.writeText(graph);
                })
              }
            >
              Copy text
            </button>
          </div>
        </>
      )}
      {mode === "science" && (
        <>
          <h3>
            <Sigma size={14} /> Equation
          </h3>
          <p>
            Data-only TeX: Greek letters, fractions, roots, sums, subscripts and
            superscripts. No macros or executable commands.
          </p>
          <label>
            Expression
            <textarea
              value={expression}
              maxLength={2000}
              onChange={(event) => setExpression(event.target.value)}
            />
          </label>
          <button
            disabled={session.isSaving}
            onClick={() =>
              void run(() =>
                apply({
                  kind: "equation",
                  id: `equation-${crypto.randomUUID()}`,
                  expression,
                  parentId,
                }),
              )
            }
          >
            Insert editable equation
          </button>
          <h3>Simple table</h3>
          <p>
            Paste tab-separated cells. Every cell remains an editable text
            layer; Canvas does not calculate or infer values.
          </p>
          <label>
            Rows and cells
            <textarea
              value={table}
              maxLength={100000}
              onChange={(event) => setTable(event.target.value)}
            />
          </label>
          <button
            disabled={session.isSaving}
            onClick={() =>
              void run(() =>
                apply({
                  kind: "table",
                  id: `table-${crypto.randomUUID()}`,
                  rows: table
                    .split("\n")
                    .filter((line) => line.length)
                    .map((line) => line.split("\t")),
                  header: true,
                  parentId,
                }),
              )
            }
          >
            Insert editable table
          </button>
        </>
      )}
    </aside>
  );
}
