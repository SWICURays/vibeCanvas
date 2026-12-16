import { z } from "zod/v3";
import { validateClipboardPayload, createPastePlan } from "../domain/clipboard.js";
import type { DocumentView, SceneOperation } from "../shared/types.js";
import type { LibraryApplyRequest, LibraryItem } from "../shared/workspace.js";
import { styleSchema } from "./validation.js";

const identity = { id: z.string().regex(/^[a-zA-Z0-9_-]+$/), name: z.string().trim().min(1).max(120), version: z.number().int().positive(), updatedAt: z.string().datetime() };
export const tokenStyleSchema = styleSchema.partial().strict().refine((style) => Object.keys(style).length > 0, "Choose at least one style property");
export const libraryItemSchema = z.discriminatedUnion("kind", [
  z.object({ ...identity, kind: z.literal("template"), payload: z.unknown().transform(validateClipboardPayload) }).strict(),
  z.object({ ...identity, kind: z.literal("token"), style: tokenStyleSchema }).strict(),
]);
export const librarySchema = z.object({ revision: z.number().int().nonnegative(), items: z.record(libraryItemSchema)
  .refine((items) => Object.keys(items).length <= 200, "At most 200 library items; remove an old item first")
  .refine((items) => Object.entries(items).every(([id, item]) => id === item.id), "Library item identity mismatch"),
}).strict();

export function libraryPlan(document: DocumentView, item: LibraryItem, input: LibraryApplyRequest): { operations: SceneOperation[]; selectedIds: string[]; selectedConnectorIds: string[] } {
  if (item.kind === "token") {
    const ids = [...new Set(input.selectedIds ?? [])];
    if (!ids.length || ids.length > 500) throw new Error("Select between one and 500 nodes for a style token");
    return { selectedIds: ids, selectedConnectorIds: [], operations: ids.map((id) => {
      const node = document.scene.nodes[id];
      if (!node || node.locked) throw new Error(`Node ${id} is missing or locked`);
      return { kind: "update", id, patch: { style: item.style, libraryBindings: { ...node.libraryBindings, [item.id]: item.version } } };
    }) };
  }
  if (input.parentId) {
    const parent = document.scene.nodes[input.parentId];
    if (!parent || parent.locked || !["Frame", "Stack", "Group", "Component"].includes(parent.type)) throw new Error("Template parent is missing, locked or not a container");
  }
  // A library template is a frozen independent definition, even in its source document.
  const payload = { ...item.payload, sourceDocumentId: `library:${item.id}:${item.version}` };
  const plan = createPastePlan(document, payload, input.parentId ? [input.parentId] : [], 0);
  const roots = new Set(plan.selectedIds);
  const rootNodes = plan.operations.flatMap((operation) => operation.kind === "create" && roots.has(operation.node.id) ? [operation.node] : []);
  const minX = rootNodes.length ? Math.min(...rootNodes.map((node) => node.x ?? 0)) : 0;
  const minY = rootNodes.length ? Math.min(...rootNodes.map((node) => node.y ?? 0)) : 0;
  const dx = (input.x ?? 80) - minX, dy = (input.y ?? 80) - minY;
  const operations: SceneOperation[] = plan.operations.map((operation) => {
    if (operation.kind === "create") return { ...operation, node: { ...operation.node,
      ...(roots.has(operation.node.id) ? { x: (operation.node.x ?? 0) + dx, y: (operation.node.y ?? 0) + dy } : {}),
      libraryBindings: { ...operation.node.libraryBindings, [item.id]: item.version },
    } };
    if (operation.kind === "createConnector" && operation.connector.scopeId === plan.targetParentId) {
      const shift = (endpoint: typeof operation.connector.start) => endpoint.kind === "point" ? { ...endpoint, x: endpoint.x + dx, y: endpoint.y + dy } : endpoint;
      return { ...operation, connector: { ...operation.connector, start: shift(operation.connector.start), end: shift(operation.connector.end) } };
    }
    return operation;
  });
  return { operations, selectedIds: plan.selectedIds, selectedConnectorIds: plan.selectedConnectorIds };
}
