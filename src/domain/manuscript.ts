import { makeNode, type Scene, type SceneOperation } from "../shared/types.js";
import { descendantIds, nodeRect } from "./scene.js";
import { projectScene } from "./components.js";
import { layoutNodeText } from "./text.js";

export interface ManuscriptComposition {
  frameId: string;
  panelIds: string[];
  widthMm: 85 | 180;
  columns: 1 | 2 | 3;
}

const PX_PER_MM = 96 / 25.4;

/** Reuses original visual nodes and source provenance in one ordinary transaction. */
export function composeManuscriptOperations(scene: Scene, input: ManuscriptComposition): SceneOperation[] {
  if (![85, 180].includes(input.widthMm) || ![1, 2, 3].includes(input.columns)) throw new Error("Use 85 or 180 mm and one to three columns");
  if (scene.nodes[input.frameId] || !input.frameId || input.frameId.length > 120) throw new Error("Choose a new frame id, at most 120 characters");
  const ids = [...new Set(input.panelIds)];
  if (!ids.length || ids.length > 26) throw new Error("Compose one to 26 panels");
  for (const id of ids) {
    const node = scene.nodes[id];
    if (!node || node.locked || node.hidden) throw new Error(`Panel ${id} is missing, hidden or locked`);
    if (node.type !== "Image") throw new Error("Select figure or image panels; general frame scaling is not part of manuscript composition");
    if (ids.some((other) => other !== id && descendantIds(scene, other).includes(id))) throw new Error("Choose non-nested panel roots");
  }
  const width = input.widthMm * PX_PER_MM;
  const margin = 3 * PX_PER_MM;
  const gap = 3 * PX_PER_MM;
  const columns = Math.min(input.columns, ids.length);
  const panelWidth = (width - margin * 2 - gap * (columns - 1)) / columns;
  const labelHeight = 18;
  const heights = ids.map((id) => {
    const rect = nodeRect(scene, id);
    return panelWidth * rect.height / rect.width;
  });
  const rowHeights: number[] = [];
  heights.forEach((height, index) => { const row = Math.floor(index / columns); rowHeights[row] = Math.max(rowHeights[row] ?? 0, height + labelHeight); });
  const height = margin * 2 + rowHeights.reduce((sum, value) => sum + value, 0) + gap * (rowHeights.length - 1);
  const operations: SceneOperation[] = [{ kind: "create", node: makeNode({ id: input.frameId, name: `Manuscript · ${input.widthMm} mm`, type: "Frame", width, height, style: { fill: "#ffffff" }, layout: { clip: false } }) }];
  ids.forEach((id, index) => {
    const label = String.fromCharCode(65 + index);
    const wrapperId = `${input.frameId}-panel-${label}`;
    const labelId = `${wrapperId}-label`;
    if (scene.nodes[wrapperId] || scene.nodes[labelId]) throw new Error(`Panel id ${wrapperId} already exists`);
    const row = Math.floor(index / columns);
    const y = margin + rowHeights.slice(0, row).reduce((sum, value) => sum + value + gap, 0);
    operations.push(
      { kind: "create", parentId: input.frameId, node: makeNode({ id: wrapperId, name: `Panel ${label}`, type: "Frame", x: margin + (index % columns) * (panelWidth + gap), y, width: panelWidth, height: heights[index] + labelHeight }) },
      { kind: "create", parentId: wrapperId, node: makeNode({ id: labelId, name: `Panel label ${label}`, type: "Text", width: panelWidth, height: labelHeight, content: { text: label }, style: { fontSize: 12, fontWeight: 700, color: "#17191d" } }) },
      { kind: "reparent", ids: [id], parentId: wrapperId, preservePosition: false },
      { kind: "update", id, patch: { x: 0, y: labelHeight, layout: { sizingX: "fixed", sizingY: "fixed" } } },
      { kind: "resize", id, width: panelWidth, height: heights[index] },
    );
  });
  return operations;
}

export interface PreflightIssue {
  code: "export-size" | "overflow" | "text-overflow" | "small-type" | "missing-semantics";
  severity: "error" | "warning";
  nodeId: string;
  message: string;
}

export function manuscriptPreflight(source: Scene, frameId: string, widthMm: number): { ok: boolean; widthMm: number; heightMm: number; issues: PreflightIssue[] } {
  const scene = projectScene(source).scene;
  const frame = scene.nodes[frameId];
  if (!frame || frame.type !== "Frame") throw new Error("Preflight needs a frame");
  const rect = nodeRect(scene, frameId);
  const heightMm = widthMm * rect.height / rect.width;
  const issues: PreflightIssue[] = [];
  if (![85, 180].includes(widthMm) || !Number.isFinite(heightMm) || heightMm > 297) issues.push({ code: "export-size", severity: "error", nodeId: frameId, message: "Use 85 or 180 mm width and a height no greater than 297 mm" });
  const visible = (id: string): boolean => { const node = scene.nodes[id]; return !node.hidden && (!node.parentId || visible(node.parentId)); };
  for (const id of descendantIds(scene, frameId).slice(1)) {
    if (!visible(id)) continue;
    const node = scene.nodes[id];
    const box = nodeRect(scene, id);
    if (box.x < rect.x - 0.01 || box.y < rect.y - 0.01 || box.x + box.width > rect.x + rect.width + 0.01 || box.y + box.height > rect.y + rect.height + 0.01) issues.push({ code: "overflow", severity: "error", nodeId: id, message: `${node.name} extends outside the export frame` });
    if (node.content.text) {
      const layout = layoutNodeText(node, box.width, box.height);
      if (layout.lines.some((line) => line.y > box.height + 0.01 || line.y - layout.fontSize < -0.01)) issues.push({ code: "text-overflow", severity: "error", nodeId: id, message: `${node.name} text exceeds its box` });
      if (node.style.fontSize * widthMm / rect.width * 72 / 25.4 < 6) issues.push({ code: "small-type", severity: "warning", nodeId: id, message: `${node.name} is smaller than 6 pt at export size` });
    }
    if (node.type === "Image") {
      const source = node.figureSourceId ? scene.figureSources[node.figureSourceId] : undefined;
      const missing = source ? Object.entries(source.semantics).filter(([, value]) => !value.trim()).map(([key]) => key) : ["source-owned figure semantics"];
      if (missing.length) issues.push({ code: "missing-semantics", severity: "warning", nodeId: id, message: `${node.name}: missing ${missing.join(", ")}` });
    }
  }
  return { ok: !issues.some((issue) => issue.severity === "error"), widthMm, heightMm, issues };
}
