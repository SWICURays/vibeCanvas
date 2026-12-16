import type {
  DocumentView,
  Rect,
  Scene,
  SceneNode,
  SceneOperation,
} from "../shared/types.js";
import { descendantIds, nodeLocalRect, nodeRect } from "../domain/scene.js";
import { flatten, topLevelIds } from "../domain/selection.js";
export { flatten, topLevelIds } from "../domain/selection.js";
import {
  connectorScopeForNode,
  magnetPoint,
} from "../domain/connectors.js";
import {
  MAGNET_IDS,
  type ConnectorEndpoint,
} from "../shared/types.js";

export type Point = { x: number; y: number };
export type ResizeHandle = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

export interface DropTarget {
  parentId: string | null;
  index: number;
  kind: "inside" | "before" | "after" | "root";
  targetId?: string;
  indicator?: Rect;
}

export interface ResizeNodeSnapshot {
  id: string;
  local: Rect;
  world: Rect;
}

export interface TextGrowthPlan {
  height: number;
  delta: number;
  shiftedIds: string[];
  operations: SceneOperation[];
}

const CONTAINER_TYPES = new Set<SceneNode["type"]>([
  "Frame",
  "Stack",
  "Group",
  "Component",
]);

export function normalizedRect(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/** Ephemeral geometry only: materialize layout so even a stack child follows
 * the pointer, and let connectors consume exactly the same visible rectangles. */
export function translatePreviewScene(scene: Scene, ids: string[], delta: Point): Scene {
  if (!ids.length || (!delta.x && !delta.y)) return scene;
  const moved = new Set(ids);
  const nodes = Object.fromEntries(Object.values(scene.nodes).map((node) => {
    const rect = nodeLocalRect(scene, node.id);
    const offset = moved.has(node.id) ? delta : { x: 0, y: 0 };
    return [node.id, {
      ...node, ...rect, x: rect.x + offset.x, y: rect.y + offset.y,
      layout: { ...node.layout, mode: "free" as const },
    }];
  }));
  return { ...scene, nodes };
}

export function isDragGesture(start: Point, current: Point, zoom: number) {
  return Math.hypot(current.x - start.x, current.y - start.y) >= 3 / zoom;
}

export function reorderedSiblingOrder(
  siblings: string[],
  ids: string[],
  index: number,
) {
  const requested = new Set(ids);
  const block = siblings.filter((id) => requested.has(id));
  const remaining = siblings.filter((id) => !requested.has(id));
  const target = Math.max(0, Math.min(index, remaining.length));
  remaining.splice(target, 0, ...block);
  return remaining;
}

export function resizeBounds(
  bounds: Rect,
  start: Point,
  current: Point,
  handle: ResizeHandle,
  preserveAspect = false,
  fromCenter = false,
  minimum = 16,
): Rect {
  const horizontal = handle.includes("w") ? -1 : handle.includes("e") ? 1 : 0;
  const vertical = handle.includes("n") ? -1 : handle.includes("s") ? 1 : 0;
  const multiplier = fromCenter ? 2 : 1;
  const width = Math.max(
    minimum,
    bounds.width + horizontal * (current.x - start.x) * multiplier,
  );
  const height = Math.max(
    minimum,
    bounds.height + vertical * (current.y - start.y) * multiplier,
  );

  let nextWidth = horizontal ? width : bounds.width;
  let nextHeight = vertical ? height : bounds.height;
  if (preserveAspect) {
    const aspect = bounds.width / Math.max(bounds.height, 1);
    if (horizontal && vertical) {
      const widthScale = Math.abs(nextWidth / bounds.width - 1);
      const heightScale = Math.abs(nextHeight / bounds.height - 1);
      if (widthScale >= heightScale) {
        nextHeight = Math.max(minimum, nextWidth / aspect);
      } else {
        nextWidth = Math.max(minimum, nextHeight * aspect);
      }
    } else if (horizontal) {
      nextHeight = Math.max(minimum, nextWidth / aspect);
    } else if (vertical) {
      nextWidth = Math.max(minimum, nextHeight * aspect);
    }
  }

  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  const x =
    fromCenter || !horizontal
      ? centerX - nextWidth / 2
      : horizontal < 0
        ? bounds.x + bounds.width - nextWidth
        : bounds.x;
  const y =
    fromCenter || !vertical
      ? centerY - nextHeight / 2
      : vertical < 0
        ? bounds.y + bounds.height - nextHeight
        : bounds.y;

  return { x, y, width: nextWidth, height: nextHeight };
}

export function resizeOperations(
  bounds: Rect,
  next: Rect,
  nodes: ResizeNodeSnapshot[],
): SceneOperation[] {
  const scaleX = next.width / Math.max(bounds.width, 1);
  const scaleY = next.height / Math.max(bounds.height, 1);
  return nodes.map(({ id, local, world }) => {
    const nextWorldX = next.x + (world.x - bounds.x) * scaleX;
    const nextWorldY = next.y + (world.y - bounds.y) * scaleY;
    return {
      kind: "resize",
      id,
      x: local.x + nextWorldX - world.x,
      y: local.y + nextWorldY - world.y,
      width: Math.max(8, world.width * scaleX),
      height: Math.max(8, world.height * scaleY),
    };
  });
}

export function planTextGrowth(
  document: DocumentView,
  id: string,
  measuredHeight: number,
): TextGrowthPlan {
  const node = document.scene.nodes[id];
  if (!node) throw new Error(`Node ${id} does not exist`);
  if (node.locked) throw new Error(`Locked node ${id} cannot grow`);
  const height = Math.max(
    node.height,
    Number.isFinite(measuredHeight) ? Math.ceil(measuredHeight) : node.height,
  );
  const delta = height - node.height;
  if (!delta) return { height, delta, shiftedIds: [], operations: [] };

  const siblings = node.parentId
    ? document.scene.nodes[node.parentId].children
    : document.scene.rootIds;
  const parent = node.parentId
    ? document.scene.nodes[node.parentId]
    : undefined;
  let shiftedIds: string[] = [];
  if (parent?.layout.mode === "vertical") {
    const index = siblings.indexOf(id);
    shiftedIds = index < 0 ? [] : siblings.slice(index + 1);
  } else if (!parent || parent.layout.mode === "free") {
    const oldBottom = node.y + node.height;
    shiftedIds = siblings.filter((siblingId) => {
      if (siblingId === id) return false;
      const sibling = document.scene.nodes[siblingId];
      if (!sibling || sibling.locked || sibling.hidden) return false;
      const overlapsColumn =
        sibling.x < node.x + node.width && sibling.x + sibling.width > node.x;
      return overlapsColumn && sibling.y >= oldBottom - 0.5;
    });
  }

  const operations: SceneOperation[] = [
    {
      kind: "resize",
      id,
      width: node.width,
      height,
    },
  ];
  if (
    shiftedIds.length &&
    (!parent || parent.layout.mode === "free")
  ) {
    operations.push({ kind: "move", ids: shiftedIds, dx: 0, dy: delta });
  }
  return { height, delta, shiftedIds, operations };
}

export function resolveCanvasDrop(
  document: DocumentView,
  ids: string[],
  point: Point,
): DropTarget {
  const excluded = new Set(
    topLevelIds(document, ids).flatMap((id) => descendantIds(document.scene, id)),
  );
  const candidates = flatten(document)
    .filter(
      (node) =>
        CONTAINER_TYPES.has(node.type) &&
        !node.locked &&
        !node.hidden &&
        !excluded.has(node.id),
    )
    .filter((node) => containsPoint(nodeRect(document.scene, node.id), point))
    .sort((a, b) => {
      const depthDifference = nodeDepth(document, b.id) - nodeDepth(document, a.id);
      if (depthDifference) return depthDifference;
      const aRect = nodeRect(document.scene, a.id);
      const bRect = nodeRect(document.scene, b.id);
      return aRect.width * aRect.height - bRect.width * bRect.height;
    });
  const parent = candidates[0];
  if (!parent) {
    return {
      parentId: null,
      index: document.scene.rootIds.filter((id) => !ids.includes(id)).length,
      kind: "root",
    };
  }
  if (parent.layout.mode === "free") {
    return {
      parentId: parent.id,
      index: parent.children.filter((id) => !ids.includes(id)).length,
      kind: "inside",
      targetId: parent.id,
      indicator: nodeRect(document.scene, parent.id),
    };
  }

  const axis = parent.layout.mode === "horizontal" ? "x" : "y";
  const size = axis === "x" ? "width" : "height";
  const coordinate = axis === "x" ? point.x : point.y;
  const remaining = parent.children.filter((id) => !ids.includes(id));
  const insertion = remaining.findIndex((id) => {
    const rect = nodeRect(document.scene, id);
    return coordinate < rect[axis] + rect[size] / 2;
  });
  const index = insertion < 0 ? remaining.length : insertion;
  const parentRect = nodeRect(document.scene, parent.id);
  const adjacent = remaining[index] ?? remaining[index - 1];
  const adjacentRect = adjacent
    ? nodeRect(document.scene, adjacent)
    : parentRect;
  const before = index < remaining.length;
  const line =
    axis === "x"
      ? {
          x: before
            ? adjacentRect.x - parent.layout.gap / 2
            : adjacentRect.x + adjacentRect.width + parent.layout.gap / 2,
          y: parentRect.y + parent.layout.padding,
          width: 2,
          height: Math.max(8, parentRect.height - parent.layout.padding * 2),
        }
      : {
          x: parentRect.x + parent.layout.padding,
          y: before
            ? adjacentRect.y - parent.layout.gap / 2
            : adjacentRect.y + adjacentRect.height + parent.layout.gap / 2,
          width: Math.max(8, parentRect.width - parent.layout.padding * 2),
          height: 2,
        };
  return {
    parentId: parent.id,
    index,
    kind: before ? "before" : "after",
    targetId: parent.id,
    indicator: line,
  };
}

export function resolveLayerDrop(
  document: DocumentView,
  ids: string[],
  targetId: string,
  position: "before" | "inside" | "after",
): DropTarget | null {
  const target = document.scene.nodes[targetId];
  if (!target || target.locked || target.hidden) return null;
  const excluded = new Set(
    topLevelIds(document, ids).flatMap((id) => descendantIds(document.scene, id)),
  );
  if (excluded.has(targetId)) return null;
  if (position === "inside") {
    if (!CONTAINER_TYPES.has(target.type)) return null;
    return {
      parentId: target.id,
      index: target.children.filter((id) => !ids.includes(id)).length,
      kind: "inside",
      targetId,
    };
  }
  const siblings = target.parentId
    ? document.scene.nodes[target.parentId].children
    : document.scene.rootIds;
  const remaining = siblings.filter((id) => !ids.includes(id));
  const targetIndex = remaining.indexOf(targetId);
  if (targetIndex < 0) return null;
  return {
    parentId: target.parentId,
    index: targetIndex + (position === "after" ? 1 : 0),
    kind: position,
    targetId,
  };
}

export function resolveMagnetTarget(
  document: DocumentView,
  point: Point,
  scopeId: string | null,
  radius: number,
): ConnectorEndpoint | null {
  const candidates = flatten(document)
    .filter((node) => !node.locked && !node.hidden)
    .filter((node) => connectorScopeForNode(document.scene, node.id) === scopeId)
    .flatMap((node) =>
      MAGNET_IDS.map((magnet) => {
        const target = magnetPoint(document.scene, node.id, magnet);
        return {
          endpoint: {
            kind: "magnet" as const,
            nodeId: node.id,
            magnet,
          },
          distance: Math.hypot(target.x - point.x, target.y - point.y),
        };
      }),
    )
    .filter((candidate) => candidate.distance <= radius)
    .sort(
      (a, b) =>
        a.distance - b.distance ||
        a.endpoint.nodeId.localeCompare(b.endpoint.nodeId) ||
        a.endpoint.magnet.localeCompare(b.endpoint.magnet),
    );
  return candidates[0]?.endpoint ?? null;
}

function containsPoint(rect: Rect, point: Point) {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

function nodeDepth(document: DocumentView, id: string) {
  let depth = 0;
  let parentId = document.scene.nodes[id]?.parentId;
  while (parentId) {
    depth += 1;
    parentId = document.scene.nodes[parentId]?.parentId ?? null;
  }
  return depth;
}
