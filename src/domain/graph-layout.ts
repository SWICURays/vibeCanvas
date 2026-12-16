import type { Rect, Scene, SceneOperation } from "../shared/types.js";
import { connectorNodeIds } from "./connectors.js";
import { descendantIds } from "./scene.js";

export type GraphOrientation = "left-to-right" | "top-to-bottom";

export interface GraphLayoutOptions {
  orientation: GraphOrientation;
  layerSpacing?: number;
  siblingSpacing?: number;
}

export function planGraphLayout(
  scene: Scene,
  requestedIds: string[],
  options: GraphLayoutOptions,
): SceneOperation[] {
  const order = sceneOrder(scene);
  const ids = [...new Set(requestedIds)]
    .filter((id) => scene.nodes[id])
    .sort((a, b) => compareIds(order, a, b));
  if (!ids.length) throw new Error("Auto-layout needs at least one node");
  const parentId = scene.nodes[ids[0]].parentId;
  if (!ids.every((id) => scene.nodes[id].parentId === parentId)) {
    throw new Error("Auto-layout nodes must share one drawing scope");
  }
  const parent = parentId ? scene.nodes[parentId] : undefined;
  if (parent && parent.layout.mode !== "free") {
    throw new Error("Auto-layout requires a free-layout scope");
  }

  const selected = new Set(ids);
  const ownerForEndpoint = (nodeId: string) =>
    ids.find((id) => descendantIds(scene, id).includes(nodeId));
  const edges = Object.values(scene.connectors)
    .flatMap((connector) => {
      const [startId, endId] = connectorNodeIds(connector);
      const start = startId ? ownerForEndpoint(startId) : undefined;
      const end = endId ? ownerForEndpoint(endId) : undefined;
      return start && end && start !== end && selected.has(start) && selected.has(end)
        ? [{ start, end, connectorId: connector.id }]
        : [];
    })
    .sort(
      (a, b) =>
        compareIds(order, a.start, b.start) ||
        compareIds(order, a.end, b.end) ||
        a.connectorId.localeCompare(b.connectorId),
    );
  const components = stronglyConnectedComponents(ids, edges, order);
  const componentByNode = new Map<string, number>();
  components.forEach((component, index) =>
    component.forEach((id) => componentByNode.set(id, index)),
  );
  const outgoing = new Map<number, Set<number>>(
    components.map((_, index) => [index, new Set()]),
  );
  const incoming = new Map<number, Set<number>>(
    components.map((_, index) => [index, new Set()]),
  );
  edges.forEach(({ start, end }) => {
    const from = componentByNode.get(start)!;
    const to = componentByNode.get(end)!;
    if (from === to) return;
    outgoing.get(from)!.add(to);
    incoming.get(to)!.add(from);
  });
  const componentKey = (index: number) => components[index][0];
  const ready = components
    .map((_, index) => index)
    .filter((index) => !incoming.get(index)!.size)
    .sort((a, b) => compareIds(order, componentKey(a), componentKey(b)));
  const rank = new Map<number, number>(
    components.map((_, index) => [index, 0]),
  );
  while (ready.length) {
    const current = ready.shift()!;
    [...outgoing.get(current)!]
      .sort((a, b) => compareIds(order, componentKey(a), componentKey(b)))
      .forEach((next) => {
        rank.set(next, Math.max(rank.get(next)!, rank.get(current)! + 1));
        incoming.get(next)!.delete(current);
        if (!incoming.get(next)!.size) {
          ready.push(next);
          ready.sort((a, b) =>
            compareIds(order, componentKey(a), componentKey(b)),
          );
        }
      });
  }

  const layerSpacing = options.layerSpacing ?? 96;
  const siblingSpacing = options.siblingSpacing ?? 48;
  const horizontal = options.orientation === "left-to-right";
  const baseMain = Math.min(
    ...ids.map((id) => (horizontal ? scene.nodes[id].x : scene.nodes[id].y)),
  );
  const baseCross = Math.min(
    ...ids.map((id) => (horizontal ? scene.nodes[id].y : scene.nodes[id].x)),
  );
  const rankNodes = new Map<number, string[]>();
  components.forEach((component, index) => {
    const value = rank.get(index)!;
    rankNodes.set(value, [
      ...(rankNodes.get(value) ?? []),
      ...component,
    ]);
  });
  rankNodes.forEach((nodes) =>
    nodes.sort((a, b) => compareIds(order, a, b)),
  );
  const ranks = [...rankNodes.keys()].sort((a, b) => a - b);
  const mainPositions = new Map<number, number>();
  let mainCursor = baseMain;
  ranks.forEach((value) => {
    mainPositions.set(value, mainCursor);
    const maxSize = Math.max(
      ...rankNodes
        .get(value)!
        .map((id) =>
          horizontal ? scene.nodes[id].width : scene.nodes[id].height,
        ),
    );
    mainCursor += maxSize + layerSpacing;
  });
  const lockedRects = ids
    .filter((id) => scene.nodes[id].locked)
    .map((id) => ({
      x: scene.nodes[id].x,
      y: scene.nodes[id].y,
      width: scene.nodes[id].width,
      height: scene.nodes[id].height,
    }));
  const operations: SceneOperation[] = [];
  ranks.forEach((value) => {
    let crossCursor = baseCross;
    rankNodes.get(value)!.forEach((id) => {
      const node = scene.nodes[id];
      if (node.locked) return;
      let target = horizontal
        ? { x: mainPositions.get(value)!, y: crossCursor }
        : { x: crossCursor, y: mainPositions.get(value)! };
      let rect: Rect = { ...target, width: node.width, height: node.height };
      while (lockedRects.some((locked) => intersects(rect, locked))) {
        crossCursor +=
          (horizontal ? node.height : node.width) + siblingSpacing;
        target = horizontal
          ? { x: target.x, y: crossCursor }
          : { x: crossCursor, y: target.y };
        rect = { ...target, width: node.width, height: node.height };
      }
      const dx = target.x - node.x;
      const dy = target.y - node.y;
      if (dx || dy) operations.push({ kind: "move", ids: [id], dx, dy });
      crossCursor +=
        (horizontal ? node.height : node.width) + siblingSpacing;
    });
  });
  return operations;
}

export function connectedComponentNodeIds(
  scene: Scene,
  connectorId: string,
): string[] {
  const seed = scene.connectors[connectorId];
  if (!seed) throw new Error(`Connector ${connectorId} does not exist`);
  const visited = new Set(connectorNodeIds(seed));
  let changed = true;
  while (changed) {
    changed = false;
    Object.values(scene.connectors).forEach((connector) => {
      const ids = connectorNodeIds(connector);
      if (ids.some((id) => visited.has(id))) {
        ids.forEach((id) => {
          if (!visited.has(id)) {
            visited.add(id);
            changed = true;
          }
        });
      }
    });
  }
  return [...visited];
}

function stronglyConnectedComponents(
  ids: string[],
  edges: Array<{ start: string; end: string }>,
  order: Map<string, number>,
) {
  const adjacency = new Map<string, string[]>(
    ids.map((id) => [id, []]),
  );
  edges.forEach(({ start, end }) => adjacency.get(start)!.push(end));
  adjacency.forEach((values) =>
    values.sort((a, b) => compareIds(order, a, b)),
  );
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const output: string[][] = [];

  const visit = (id: string) => {
    indices.set(id, nextIndex);
    low.set(id, nextIndex);
    nextIndex += 1;
    stack.push(id);
    onStack.add(id);
    adjacency.get(id)!.forEach((next) => {
      if (!indices.has(next)) {
        visit(next);
        low.set(id, Math.min(low.get(id)!, low.get(next)!));
      } else if (onStack.has(next)) {
        low.set(id, Math.min(low.get(id)!, indices.get(next)!));
      }
    });
    if (low.get(id) !== indices.get(id)) return;
    const component: string[] = [];
    let current: string;
    do {
      current = stack.pop()!;
      onStack.delete(current);
      component.push(current);
    } while (current !== id);
    component.sort((a, b) => compareIds(order, a, b));
    output.push(component);
  };
  ids.forEach((id) => {
    if (!indices.has(id)) visit(id);
  });
  return output.sort((a, b) => compareIds(order, a[0], b[0]));
}

function sceneOrder(scene: Scene) {
  const order = new Map<string, number>();
  let index = 0;
  const visit = (id: string) => {
    order.set(id, index++);
    scene.nodes[id]?.children.forEach(visit);
  };
  scene.rootIds.forEach(visit);
  return order;
}

function compareIds(order: Map<string, number>, a: string, b: string) {
  return (
    (order.get(a) ?? Number.MAX_SAFE_INTEGER) -
      (order.get(b) ?? Number.MAX_SAFE_INTEGER) ||
    a.localeCompare(b)
  );
}

function intersects(a: Rect, b: Rect) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}
