import { describe, expect, it } from "vitest";
import { makeNode } from "../shared/types.js";
import { applySceneOperations, duplicateOperations, emptyScene, nodeRect } from "./scene.js";
import { composeManuscriptOperations, manuscriptPreflight } from "./manuscript.js";
import { graphExportText, graphImportOperations, parseGraphText } from "./graph-interchange.js";
import { equationOperations, tableOperations } from "./scientific.js";
import { equationSvg, validateEquation } from "./equations.js";
import { processGeometry, processNodeOperations, swimlaneOperations } from "./process.js";
import { layoutNodeText, measureCanvasText } from "./text.js";

describe("editable workspace recipes", () => {
  it("composes A/B/C at physical manuscript width without mutating inputs", () => {
    const scene = applySceneOperations(emptyScene(), ["a", "b", "c"].map((id) => ({ kind: "create" as const, node: makeNode({ id, name: id, type: "Image", width: 200, height: 100, content: { src: "data:image/png;base64,iVBORw0KGgo=" } }) })));
    const before = JSON.stringify(scene);
    const composed = applySceneOperations(scene, composeManuscriptOperations(scene, { frameId: "paper", panelIds: ["a", "b", "c"], widthMm: 180, columns: 2 }));
    expect(composed.nodes.paper.width * 25.4 / 96).toBeCloseTo(180);
    expect(["A", "B", "C"].map((label) => composed.nodes[`paper-panel-${label}-label`].content.text)).toEqual(["A", "B", "C"]);
    expect(nodeRect(composed, "b").x).toBeGreaterThan(nodeRect(composed, "a").x);
    expect(nodeRect(composed, "c").y).toBeGreaterThan(nodeRect(composed, "a").y);
    expect(composed.nodes.a.content).toEqual(scene.nodes.a.content);
    const preflight = manuscriptPreflight(composed, "paper", 180);
    expect(preflight.ok).toBe(true);
    expect(preflight.issues.filter((issue) => issue.code === "missing-semantics")).toHaveLength(3);
    const overflow = applySceneOperations(composed, [{ kind: "move", ids: ["c"], dx: 1000, dy: 0 }]);
    expect(manuscriptPreflight(overflow, "paper", 180).issues.some((issue) => issue.code === "overflow")).toBe(true);
    expect(manuscriptPreflight(composed, "paper", 100).ok).toBe(false);
    const narrow = applySceneOperations(scene, composeManuscriptOperations(scene, { frameId: "column", panelIds: ["a"], widthMm: 85, columns: 1 }));
    expect(narrow.nodes.column.width * 25.4 / 96).toBeCloseTo(85);
    expect(() => composeManuscriptOperations(composed, { frameId: "nested", panelIds: ["paper"], widthMm: 180, columns: 1 })).toThrow("figure or image panels");
    expect(JSON.stringify(scene)).toBe(before);
  });

  it("imports editable graph topology and roundtrips live edits in both supported formats", () => {
    const source = 'flowchart LR\nA(["Start"])\nB{"Correct?"}\nC[("Data")]\nD["Revise"]\nA --> B\nB -->|yes| C\nB -->|no| D\nD --> B';
    const imported = applySceneOperations(emptyScene(), graphImportOperations(emptyScene(), { frameId: "flow", source, format: "mermaid" }));
    expect(imported.nodes.flow.content.diagramSource).toEqual({ format: "mermaid", source });
    expect(Object.keys(imported.connectors)).toHaveLength(4);
    expect(imported.nodes["flow:B"].style.symbol).toBe("decision");
    const changed = applySceneOperations(imported, [{ kind: "update", id: "flow:D", patch: { content: { text: "Review again" } } }]);
    for (const format of ["mermaid", "dot"] as const) {
      const exported = graphExportText(changed, "flow", format, "LR");
      const parsed = parseGraphText(exported, format);
      expect(parsed.nodes.find((node) => node.id === "D")!.label).toBe("Review again");
      expect(parsed.edges).toEqual(parseGraphText(source, "mermaid").edges);
      expect(parsed.nodes.map((node) => node.symbol)).toEqual(["terminator", "decision", "datastore", "process"]);
    }
    expect(imported.nodes["flow:D"].content.text).toBe("Revise");
  });

  it("rejects unsupported graph semantics instead of silently dropping them", () => {
    for (const source of ['flowchart LR\nA["a"] --> B["b"] --> C["c"]', 'flowchart LR\nA["a"]\nclick A "file:///tmp/data"', 'flowchart LR\nsubgraph S\nA["a"]\nend', 'flowchart LR\nA["<script>"]']) expect(() => parseGraphText(source, "mermaid")).toThrow();
    for (const source of ['digraph { A [URL="file:///tmp/a"]; }', 'digraph { A [shape=hexagon]; }', 'digraph { A -> B -> C; }', 'digraph { subgraph S { A; } }']) expect(() => parseGraphText(source, "dot")).toThrow();
    const imported = applySceneOperations(emptyScene(), graphImportOperations(emptyScene(), { frameId: "f", source: "digraph { A; B; A -> B; }", format: "dot" }));
    const free = applySceneOperations(imported, [{ kind: "reconnectConnector", id: "f:edge-1", endpoint: "end", value: { kind: "point", x: 1, y: 2 } }]);
    expect(() => graphExportText(free, "f", "dot")).toThrow("cannot be represented");
    const syntaxLabel = applySceneOperations(imported, [{ kind: "update", id: "f:A", patch: { content: { text: "a --> b" } } }]);
    expect(() => graphExportText(syntaxLabel, "f", "mermaid")).toThrow("arrow syntax");
  });

  it("builds editable swimlanes and source-independent process shapes", () => {
    const scene = applySceneOperations(emptyScene(), swimlaneOperations({ id: "lanes", lanes: ["Patient", "Researcher"] }));
    expect(scene.nodes.lanes.children).toHaveLength(2);
    expect(scene.nodes["lanes-lane-2"].content.text).toBe("Researcher");
    expect(scene.nodes["lanes-lane-2"].y).toBe(220);
    expect(processGeometry("decision", 100, 60).outline).toBe("M 50 0 L 100 30 L 50 60 L 0 30 Z");
    expect(processGeometry("datastore", 100, 60).details).toHaveLength(1);
    expect(processGeometry("swimlane", 100, 200).details).toEqual(["M 0 36 H 100"]);
    const decision = processNodeOperations({ id: "long", symbol: "decision", text: "Is the documented result consistent with the original observation?" })[0];
    if (decision.kind !== "create") throw new Error("Expected process node");
    const node = makeNode(decision.node);
    const text = layoutNodeText(node, node.width, node.height);
    expect(text.lines.length).toBeGreaterThan(2);
    expect(text.lines[0].y - text.fontSize).toBeGreaterThan(node.height / 4);
    expect(text.lines.at(-1)!.y).toBeLessThan(node.height * 3 / 4);
    const lane = { ...scene.nodes["lanes-lane-1"], width: 200, content: { text: "A long but still fully editable swimlane header" } };
    const header = layoutNodeText(lane, lane.width, lane.height);
    expect(header.lines.at(-1)!.y).toBeLessThan(header.headerHeight!);
    expect(processGeometry("swimlane", lane.width, lane.height, header.headerHeight).details).toEqual([`M 0 ${header.headerHeight} H 200`]);
  });

  it("renders bounded Greek sub/superscript equations and editable tables", () => {
    const expression = "\\alpha_i^2 + \\frac{\\beta}{n}";
    const visual = equationSvg(expression);
    expect(visual.svg).toContain("<path");
    expect(visual.svg).not.toContain("<text");
    expect(equationSvg(expression)).toEqual(visual);
    const scene = applySceneOperations(emptyScene(), [...equationOperations({ id: "eq", expression }), ...tableOperations({ id: "table", rows: [["Quantity", "Value"], ["α", "0.25"], ["β₂", "3.0"]] })]);
    expect(scene.nodes.eq.content.equation).toBe(expression);
    const edited = applySceneOperations(scene, [{ kind: "update", id: "table-row-3-cell-2", patch: { content: { text: "4.0" } } }]);
    expect(edited.nodes["table-row-3-cell-2"].content.text).toBe("4.0");
    const longer = applySceneOperations(scene, [{ kind: "update", id: "table-row-2-cell-1", patch: { content: { text: "Much longer text which now wraps across several table cell lines" } } }]);
    expect(nodeRect(longer, "table-row-3").y).toBeGreaterThan(nodeRect(scene, "table-row-3").y);
    expect(measureCanvasText("αβγ", 20, 400)).toBeGreaterThan(20);
    expect(measureCanvasText("ααα", 20, 400)).not.toBe(measureCanvasText("ιιι", 20, 400));
    for (const bad of ["\\require{html}", "\\href{file:///etc/passwd}{x}", "\\def\\x{a}\\x", "<img>", "{".repeat(13) + "x" + "}".repeat(13)]) expect(() => validateEquation(bad)).toThrow();
    expect(() => equationSvg("\\frac{1}")).toThrow();
    expect(() => equationSvg("漢")).toThrow("outside the bundled vector math subset");
    expect(() => applySceneOperations(scene, [{ kind: "update", id: "eq", patch: { content: { text: "conflicting truth" } } }])).toThrow("both text and equation");
    expect(() => tableOperations({ id: "bad", rows: [["a", "b"], ["c"]] })).toThrow("equal-length");
  });

  it("remaps copied review targets only inside the copied closure and retains orphans", () => {
    const scene = applySceneOperations(emptyScene(), [
      { kind: "create", node: makeNode({ id: "frame", name: "Frame", type: "Frame" }) },
      { kind: "create", parentId: "frame", node: makeNode({ id: "target", name: "Target", type: "Shape" }) },
      { kind: "create", parentId: "frame", node: makeNode({ id: "comment", name: "Comment", type: "Text", review: { kind: "comment", status: "open", targetNodeId: "target" }, content: { text: "Check this" } }) },
    ]);
    const duplicated = applySceneOperations(scene, duplicateOperations(scene, ["frame"]));
    const copiedTarget = Object.values(duplicated.nodes).find((node) => node.name === "Target copy")!;
    const copiedComment = Object.values(duplicated.nodes).find((node) => node.name === "Comment copy")!;
    expect(copiedComment.review?.targetNodeId).toBe(copiedTarget.id);
    const orphan = applySceneOperations(duplicated, [{ kind: "delete", ids: [copiedTarget.id] }]);
    expect(orphan.nodes[copiedComment.id].review?.targetNodeId).toBe(copiedTarget.id);
  });
});
