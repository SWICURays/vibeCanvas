import { makeNode, type NodeStyle, type SceneOperation } from "../shared/types.js";
import { layoutNodeText } from "./text.js";

export type ProcessSymbol = NonNullable<NodeStyle["symbol"]>;

/** Geometry shared by canvas and export; all coordinates stay node-local. */
export function processGeometry(symbol: ProcessSymbol, width: number, height: number, headerHeight = 36): { outline: string; details: string[] } {
  const w = width, h = height;
  const rectangle = `M 0 0 H ${w} V ${h} H 0 Z`;
  if (symbol === "decision") return { outline: `M ${w / 2} 0 L ${w} ${h / 2} L ${w / 2} ${h} L 0 ${h / 2} Z`, details: [] };
  if (symbol === "terminator") {
    const r = Math.min(w / 2, h / 2);
    return { outline: `M ${r} 0 H ${w - r} A ${r} ${r} 0 0 1 ${w} ${r} V ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} H ${r} A ${r} ${r} 0 0 1 0 ${h - r} V ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`, details: [] };
  }
  if (symbol === "datastore") {
    const r = Math.min(14, h / 5);
    return { outline: `M 0 ${r} A ${w / 2} ${r} 0 0 1 ${w} ${r} V ${h - r} A ${w / 2} ${r} 0 0 1 0 ${h - r} Z`, details: [`M 0 ${r} A ${w / 2} ${r} 0 0 0 ${w} ${r}`] };
  }
  return { outline: rectangle, details: symbol === "swimlane" ? [`M 0 ${Math.min(headerHeight, h)} H ${w}`] : [] };
}

export function processNodeOperations(input: { id: string; symbol: Exclude<ProcessSymbol, "swimlane">; text: string; parentId?: string | null; x?: number; y?: number }): SceneOperation[] {
  if (!["process", "decision", "terminator", "datastore"].includes(input.symbol)) throw new Error("Unknown process symbol");
  const node = makeNode({ id: input.id, name: input.text.slice(0, 240) || input.symbol, type: "Shape", x: input.x ?? 0, y: input.y ?? 0, width: input.symbol === "decision" ? 180 : 160, height: input.symbol === "decision" ? 110 : 72, content: { text: input.text }, style: { symbol: input.symbol, fill: "#1b2838", borderColor: "#8aa4b8", borderWidth: 1.5, color: "#edf3f8", textAlign: "center" } });
  const text = layoutNodeText(node, node.width, node.height);
  const textHeight = text.lines.length * text.lineHeight;
  node.height = Math.max(node.height, input.symbol === "decision" ? textHeight * 2 + 12 : input.symbol === "datastore" ? textHeight + 42 : textHeight + 24);
  return [{ kind: "create", parentId: input.parentId, node }];
}

export function swimlaneOperations(input: { id: string; lanes: string[]; width?: number; laneHeight?: number }): SceneOperation[] {
  if (!input.lanes.length || input.lanes.length > 12 || input.lanes.some((name) => !name.trim() || name.length > 240)) throw new Error("Use one to twelve named lanes");
  const width = input.width ?? 900, laneHeight = input.laneHeight ?? 220;
  if (!Number.isFinite(width) || width < 160 || width > 10_000 || !Number.isFinite(laneHeight) || laneHeight < 100 || laneHeight > 2_000) throw new Error("Invalid swimlane dimensions");
  return [
    { kind: "create", node: makeNode({ id: input.id, name: "Swimlanes", type: "Frame", width, height: input.lanes.length * laneHeight }) },
    ...input.lanes.map((name, index): SceneOperation => ({ kind: "create", parentId: input.id, node: makeNode({ id: `${input.id}-lane-${index + 1}`, name, type: "Frame", y: index * laneHeight, width, height: laneHeight, content: { text: name }, style: { symbol: "swimlane", fill: index % 2 ? "#162331" : "#192737", color: "#edf3f8", borderColor: "#667d91", borderWidth: 1, fontWeight: 700 } }) })),
  ];
}
