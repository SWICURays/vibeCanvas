import { makeNode, type SceneOperation } from "../shared/types.js";
import { equationSvg } from "./equations.js";

export function equationOperations(input: { id: string; expression: string; parentId?: string | null; fontSize?: number }): SceneOperation[] {
  const fontSize = input.fontSize ?? 20;
  const rendered = equationSvg(input.expression, fontSize);
  return [{ kind: "create", parentId: input.parentId, node: makeNode({ id: input.id, name: "Equation", type: "Text", width: rendered.width, height: rendered.height, content: { equation: input.expression }, style: { fontSize } }) }];
}

/** Table cells remain ordinary editable text, never a recalculated analysis. */
export function tableOperations(input: { id: string; rows: string[][]; header?: boolean; width?: number; parentId?: string | null }): SceneOperation[] {
  const columns = input.rows[0]?.length ?? 0;
  if (!input.rows.length || input.rows.length > 30 || !columns || columns > 12 || input.rows.some((row) => row.length !== columns || row.some((cell) => typeof cell !== "string" || cell.length > 2000))) throw new Error("Tables need one to 30 equal-length rows and one to twelve columns; each cell at most 2000 characters");
  const width = input.width ?? Math.max(320, columns * 120);
  if (!Number.isFinite(width) || width < columns * 40 || width > 5000) throw new Error("Invalid table width");
  const operations: SceneOperation[] = [{ kind: "create", parentId: input.parentId, node: makeNode({ id: input.id, name: "Scientific table", type: "Stack", width, height: input.rows.length * 32, layout: { mode: "vertical", gap: 0, sizingY: "hug" }, style: { fill: "#ffffff" } }) }];
  input.rows.forEach((cells, row) => {
    const rowId = `${input.id}-row-${row + 1}`;
    operations.push({ kind: "create", parentId: input.id, node: makeNode({ id: rowId, name: `Row ${row + 1}`, type: "Stack", width, height: 32, layout: { mode: "horizontal", gap: 0, sizingX: "fill", sizingY: "hug", padding: 4 }, style: { borderColor: "#aab5be", borderWidth: 0.5, fill: input.header !== false && row === 0 ? "#e8eef2" : "#ffffff" } }) });
    cells.forEach((text, column) => operations.push({ kind: "create", parentId: rowId, node: makeNode({ id: `${rowId}-cell-${column + 1}`, name: `Cell ${row + 1}, ${column + 1}`, type: "Text", width: (width - 8) / columns, height: 24, layout: { sizingY: "hug" }, content: { text }, style: { fontSize: 14, fontWeight: input.header !== false && row === 0 ? 700 : 400, color: "#17191d" } }) }));
  });
  return operations;
}
