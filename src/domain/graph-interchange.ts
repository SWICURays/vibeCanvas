import { makeConnector, makeNode, type Scene, type SceneOperation } from "../shared/types.js";
import { applySceneOperations } from "./scene.js";
import { planGraphLayout } from "./graph-layout.js";
import { processNodeOperations, type ProcessSymbol } from "./process.js";

export type GraphFormat = "mermaid" | "dot";
type Symbol = Exclude<ProcessSymbol, "swimlane">;
export interface SemanticGraph {
  direction: "TB" | "LR";
  nodes: { id: string; label: string; symbol: Symbol }[];
  edges: { from: string; to: string; label: string }[];
}
const idPattern = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const reservedIds = new Set(["node", "edge", "graph", "subgraph", "end"]);
const safeLabel = (value: string) => {
  if (value.length > 1000 || /[\r\n<>|`";\\\u0000-\u001f]/.test(value)) throw new Error("Graph labels must be single-line plain text without markup, quotes, pipes, semicolons, backslashes or arrow syntax");
  return value;
};

/** Semantic subset only: labelled directed edges and four process symbols. */
export function parseGraphText(source: string, format: GraphFormat): SemanticGraph {
  if (!source.trim() || source.length > 100_000) throw new Error("Graph source must contain one to 100000 characters");
  const graph = format === "mermaid" ? parseMermaid(source) : format === "dot" ? parseDot(source) : (() => { throw new Error("Use Mermaid or DOT"); })();
  if (!graph.nodes.length || graph.nodes.length > 200 || graph.edges.length > 500) throw new Error("Supported graphs have one to 200 nodes and at most 500 edges");
  return graph;
}

function graphBuilder() {
  const nodes = new Map<string, SemanticGraph["nodes"][number]>();
  const declared = new Set<string>();
  return {
    nodes,
    node(id: string, label?: string, symbol: Symbol = "process") {
      if (!idPattern.test(id)) throw new Error(`Unsupported graph identifier ${id}`);
      if (reservedIds.has(id)) throw new Error(`Reserved graph identifier ${id} is unsupported`);
      if (label !== undefined) {
        if (declared.has(id)) throw new Error(`Duplicate graph node declaration ${id}`);
        declared.add(id);
        nodes.set(id, { id, label: safeLabel(label), symbol });
      } else if (!nodes.has(id)) nodes.set(id, { id, label: id, symbol });
    },
  };
}

function parseMermaid(source: string): SemanticGraph {
  const lines = source.split(/\r?\n|;/).map((line) => line.trim()).filter((line) => line && !line.startsWith("%%"));
  const header = /^(?:flowchart|graph) (TB|TD|LR)$/.exec(lines.shift() ?? "");
  if (!header) throw new Error("Supported Mermaid begins with flowchart TB or LR");
  const builder = graphBuilder();
  const edges: SemanticGraph["edges"] = [];
  const node = (input: string) => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)(.*)$/.exec(input.trim());
    if (!match) throw new Error(`Unsupported Mermaid node: ${input}`);
    const [, id, body] = match;
    if (!body) { builder.node(id); return id; }
    const patterns: [RegExp, Symbol][] = [[/^\[\("([^"]*)"\)\]$/, "datastore"], [/^\(\["([^"]*)"\]\)$/, "terminator"], [/^\{"([^"]*)"\}$/, "decision"], [/^\["([^"]*)"\]$/, "process"], [/^\{([^{}]+)\}$/, "decision"], [/^\[([^\[\]]+)\]$/, "process"]];
    const found = patterns.map(([pattern, symbol]) => ({ match: pattern.exec(body), symbol })).find((value) => value.match);
    if (!found) throw new Error(`Unsupported Mermaid node shape: ${input}`);
    builder.node(id, found.match![1], found.symbol);
    return id;
  };
  for (const line of lines) {
    const segments = line.split("-->");
    if (segments.length === 1) { node(line); continue; }
    if (segments.length !== 2) throw new Error("Mermaid edge chains and custom arrows are unsupported");
    let target = segments[1].trim(), label = "";
    if (target.startsWith("|")) {
      const match = /^\|([^|]*)\|\s*(.*)$/.exec(target);
      if (!match) throw new Error("Malformed Mermaid edge label");
      label = safeLabel(match[1]); target = match[2];
    }
    edges.push({ from: node(segments[0]), to: node(target), label });
  }
  return { direction: header[1] === "LR" ? "LR" : "TB", nodes: [...builder.nodes.values()], edges };
}

function parseDot(source: string): SemanticGraph {
  const tokens: { value: string; quoted: boolean }[] = [];
  for (let index = 0; index < source.length;) {
    const rest = source.slice(index);
    const space = /^\s+/.exec(rest); if (space) { index += space[0].length; continue; }
    const comment = /^\/\/[^\r\n]*/.exec(rest); if (comment) { index += comment[0].length; continue; }
    const quoted = /^"(?:[^"\\]|\\["\\])*"/.exec(rest);
    if (quoted) { tokens.push({ value: JSON.parse(quoted[0]), quoted: true }); index += quoted[0].length; continue; }
    const token = /^(?:->|[{}\[\]=,;]|[A-Za-z_][A-Za-z0-9_]*)/.exec(rest);
    if (!token) throw new Error(`Unsupported DOT syntax near ${rest.slice(0, 30)}`);
    tokens.push({ value: token[0], quoted: false }); index += token[0].length;
  }
  let index = 0;
  const peek = () => tokens[index]?.value;
  const take = () => { const token = tokens[index++]; if (!token) throw new Error("Unexpected end of DOT source"); return token; };
  const expect = (value: string) => { if (take().value !== value) throw new Error(`Expected ${value} in DOT`); };
  expect("digraph"); if (peek() !== "{") { const name = take(); if (!idPattern.test(name.value)) throw new Error("Unsupported graph name"); } expect("{");
  const builder = graphBuilder();
  const graph: SemanticGraph = { direction: "TB", nodes: [], edges: [] };
  const attributes = (allowed: string[]) => {
    const result: Record<string, string> = {};
    if (peek() !== "[") return result;
    take();
    while (peek() !== "]") {
      const key = take().value;
      if (!allowed.includes(key) || key in result) throw new Error(`Unsupported or repeated DOT attribute ${key}`);
      expect("="); result[key] = take().value;
      if (peek() === ",") take(); else if (peek() !== "]") throw new Error("Separate DOT attributes with commas");
    }
    take(); return result;
  };
  while (peek() && peek() !== "}") {
    if (peek() === ";") { take(); continue; }
    const id = take().value;
    if (id === "rankdir" && peek() === "=") {
      take(); const direction = take().value;
      if (direction !== "TB" && direction !== "LR") throw new Error("Supported DOT rankdir is TB or LR");
      graph.direction = direction;
    } else if (peek() === "->") {
      take(); const to = take().value;
      builder.node(id); builder.node(to);
      const attrs = attributes(["label"]);
      graph.edges.push({ from: id, to, label: safeLabel(attrs.label ?? "") });
    } else {
      const attrs = attributes(["label", "shape"]);
      const shapes: Record<string, Symbol> = { box: "process", diamond: "decision", oval: "terminator", cylinder: "datastore" };
      if (attrs.shape && !shapes[attrs.shape]) throw new Error(`Unsupported DOT shape ${attrs.shape}`);
      builder.node(id, Object.keys(attrs).length ? attrs.label ?? id : undefined, shapes[attrs.shape] ?? "process");
    }
    if (peek() === ";") take(); else if (peek() !== "}") throw new Error("DOT subset requires semicolon-separated statements");
  }
  expect("}"); if (index !== tokens.length) throw new Error("Unexpected trailing DOT content");
  graph.nodes = [...builder.nodes.values()];
  return graph;
}

export function graphImportOperations(scene: Scene, input: { frameId: string; source: string; format: GraphFormat }): SceneOperation[] {
  if (!input.frameId || input.frameId.length > 80 || scene.nodes[input.frameId]) throw new Error("Choose a new graph frame id of at most 80 characters");
  const graph = parseGraphText(input.source, input.format);
  const id = (local: string) => `${input.frameId}:${local}`;
  const operations: SceneOperation[] = [{ kind: "create", node: makeNode({ id: input.frameId, name: `${input.format === "dot" ? "DOT" : "Mermaid"} diagram`, type: "Frame", width: 1000, height: 700, content: { diagramSource: { format: input.format, source: input.source } }, style: { fill: "#101923" } }) }];
  graph.nodes.forEach((node) => {
    if (scene.nodes[id(node.id)]) throw new Error(`Graph node ${id(node.id)} already exists`);
    operations.push(...processNodeOperations({ id: id(node.id), parentId: input.frameId, symbol: node.symbol, text: node.label, x: 40, y: 40 }));
  });
  graph.edges.forEach((edge, index) => {
    const edgeId = `${input.frameId}:edge-${index + 1}`;
    if (scene.connectors[edgeId]) throw new Error(`Graph edge ${edgeId} already exists`);
    operations.push({ kind: "createConnector", connector: makeConnector({ id: edgeId, name: edge.label || `${edge.from} → ${edge.to}`, scopeId: input.frameId, start: { kind: "magnet", nodeId: id(edge.from), magnet: graph.direction === "LR" ? "east" : "south" }, end: { kind: "magnet", nodeId: id(edge.to), magnet: graph.direction === "LR" ? "west" : "north" }, label: { text: edge.label, position: 0.5, offset: -10 }, endArrow: "open-arrow" }) });
  });
  const draft = applySceneOperations(scene, operations);
  operations.push(...planGraphLayout(draft, graph.nodes.map((node) => id(node.id)), { orientation: graph.direction === "LR" ? "left-to-right" : "top-to-bottom" }));
  const arranged = applySceneOperations(scene, operations);
  const right = Math.max(...graph.nodes.map((node) => arranged.nodes[id(node.id)].x + arranged.nodes[id(node.id)].width));
  const bottom = Math.max(...graph.nodes.map((node) => arranged.nodes[id(node.id)].y + arranged.nodes[id(node.id)].height));
  operations.push({ kind: "resize", id: input.frameId, width: right + 40, height: bottom + 40 });
  return operations;
}

/** Exports live editable topology and labels, not stale imported source or styling. */
export function graphExportText(scene: Scene, frameId: string, format: GraphFormat, direction: "TB" | "LR" = "TB"): string {
  if (direction !== "TB" && direction !== "LR") throw new Error("Graph direction must be TB or LR");
  const frame = scene.nodes[frameId];
  if (!frame || frame.type !== "Frame") throw new Error("Graph export needs a frame");
  const nodes = frame.children.map((id) => scene.nodes[id]);
  if (!nodes.length || nodes.some((node) => node.type !== "Shape" || node.children.length || node.hidden || node.style.symbol === "swimlane" || node.content.equation)) throw new Error("Graph export supports visible process Shape nodes directly inside one frame");
  const ids = new Map(nodes.map((node, index) => {
    const original = node.id.startsWith(`${frameId}:`) ? node.id.slice(frameId.length + 1) : "";
    return [node.id, idPattern.test(original) && !reservedIds.has(original) ? original : `node_${index + 1}`];
  }));
  if (new Set(ids.values()).size !== ids.size) throw new Error("Graph identifiers collide; rename before exporting");
  const graph: SemanticGraph = { direction, nodes: nodes.map((node) => ({ id: ids.get(node.id)!, label: safeLabel(node.content.text ?? node.name), symbol: node.style.symbol as Symbol ?? "process" })), edges: [] };
  for (const edge of Object.values(scene.connectors)) {
    const related = edge.scopeId === frameId || (edge.start.kind === "magnet" && ids.has(edge.start.nodeId)) || (edge.end.kind === "magnet" && ids.has(edge.end.nodeId));
    if (!related) continue;
    if (edge.scopeId !== frameId || edge.start.kind !== "magnet" || edge.end.kind !== "magnet" || !ids.has(edge.start.nodeId) || !ids.has(edge.end.nodeId) || edge.startArrow !== "none" || !["open-arrow", "filled-arrow"].includes(edge.endArrow) || edge.stroke.dash !== "solid") throw new Error(`Connector ${edge.id} cannot be represented by the supported graph subset`);
    graph.edges.push({ from: ids.get(edge.start.nodeId)!, to: ids.get(edge.end.nodeId)!, label: safeLabel(edge.label.text) });
  }
  if (format === "dot") {
    const shapes = { process: "box", decision: "diamond", terminator: "oval", datastore: "cylinder" };
    return `digraph Canvas {\n  rankdir=${direction};\n${graph.nodes.map((node) => `  ${node.id} [label=${JSON.stringify(node.label)},shape=${shapes[node.symbol]}];`).join("\n")}\n${graph.edges.map((edge) => `  ${edge.from} -> ${edge.to}${edge.label ? ` [label=${JSON.stringify(edge.label)}]` : ""};`).join("\n")}\n}`;
  }
  if (format !== "mermaid") throw new Error("Use Mermaid or DOT");
  const shape = (node: SemanticGraph["nodes"][number]) => {
    const label = `"${node.label}"`;
    return node.symbol === "decision" ? `{${label}}` : node.symbol === "terminator" ? `([${label}])` : node.symbol === "datastore" ? `[(${label})]` : `[${label}]`;
  };
  return `flowchart ${direction}\n${graph.nodes.map((node) => `  ${node.id}${shape(node)}`).join("\n")}\n${graph.edges.map((edge) => `  ${edge.from} -->${edge.label ? `|${edge.label}|` : ""} ${edge.to}`).join("\n")}`;
}
