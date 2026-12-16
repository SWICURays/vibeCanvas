import type {
  Connector,
  ConnectorEndpoint,
  MagnetId,
  Rect,
  Scene,
  ScenePoint,
} from "../shared/types.js";
import { descendantIds, nodeRect } from "./scene.js";

export type RouteStatus = "ok" | "degraded";

export interface ConnectorRoute {
  connectorId: string;
  points: ScenePoint[];
  bounds: Rect;
  status: RouteStatus;
}

export interface RouteOptions {
  clearance?: number;
}

const DIRECTION: Record<MagnetId, ScenePoint> = {
  north: { x: 0, y: -1 },
  east: { x: 1, y: 0 },
  south: { x: 0, y: 1 },
  west: { x: -1, y: 0 },
};

/** Shared visibility for canonical and instance-projected drawing scopes. */
export function connectorIsVisible(scene: Scene, connector: Connector): boolean {
  const visible = (id: string | null): boolean => {
    let node = id ? scene.nodes[id] : undefined;
    while (node) {
      if (node.hidden) return false;
      node = node.parentId ? scene.nodes[node.parentId] : undefined;
    }
    return true;
  };
  return visible(connector.scopeId) &&
    (connector.start.kind !== "magnet" || visible(connector.start.nodeId)) &&
    (connector.end.kind !== "magnet" || visible(connector.end.nodeId));
}

export function magnetPoint(
  scene: Scene,
  nodeId: string,
  magnet: MagnetId,
): ScenePoint & { direction: ScenePoint } {
  const rect = nodeRect(scene, nodeId);
  const direction = DIRECTION[magnet];
  return {
    x:
      magnet === "west"
        ? rect.x
        : magnet === "east"
          ? rect.x + rect.width
          : rect.x + rect.width / 2,
    y:
      magnet === "north"
        ? rect.y
        : magnet === "south"
          ? rect.y + rect.height
          : rect.y + rect.height / 2,
    direction,
  };
}

export function connectorScopeForNode(
  scene: Scene,
  nodeId: string,
): string | null {
  let current = scene.nodes[nodeId];
  if (!current) throw new Error(`Node ${nodeId} does not exist`);
  while (current.parentId) {
    const parent = scene.nodes[current.parentId];
    if (!parent) throw new Error(`Node ${current.id} has no valid parent`);
    if (parent.layout.mode === "free") return parent.id;
    current = parent;
  }
  return null;
}

export function scopeOrigin(scene: Scene, scopeId: string | null): ScenePoint {
  if (!scopeId) return { x: 0, y: 0 };
  const rect = nodeRect(scene, scopeId);
  return { x: rect.x, y: rect.y };
}

export function pointInScope(
  scene: Scene,
  scopeId: string | null,
  point: ScenePoint,
): ScenePoint {
  const origin = scopeOrigin(scene, scopeId);
  return { x: point.x - origin.x, y: point.y - origin.y };
}

export function endpointWorldPoint(
  scene: Scene,
  scopeId: string | null,
  endpoint: ConnectorEndpoint,
): ScenePoint & { direction?: ScenePoint; nodeId?: string } {
  if (endpoint.kind === "magnet") {
    const point = magnetPoint(scene, endpoint.nodeId, endpoint.magnet);
    return { ...point, nodeId: endpoint.nodeId };
  }
  const origin = scopeOrigin(scene, scopeId);
  return { x: origin.x + endpoint.x, y: origin.y + endpoint.y };
}

export function routeConnector(
  scene: Scene,
  connector: Connector,
  options: RouteOptions = {},
): ConnectorRoute {
  const clearance = options.clearance ?? 14;
  const start = endpointWorldPoint(scene, connector.scopeId, connector.start);
  const end = endpointWorldPoint(scene, connector.scopeId, connector.end);
  const startPortal = start.direction
    ? add(start, multiply(start.direction, clearance))
    : { x: start.x, y: start.y };
  const endPortal = end.direction
    ? add(end, multiply(end.direction, clearance))
    : { x: end.x, y: end.y };
  const endpointNodes = new Set(
    [start.nodeId, end.nodeId].filter((id): id is string => Boolean(id)),
  );
  const obstacles = scopeObstacleIds(scene, connector.scopeId)
    .filter((id) => {
      const descendants = new Set(descendantIds(scene, id));
      return ![...endpointNodes].some((nodeId) => descendants.has(nodeId));
    })
    .map((id) => expand(nodeRect(scene, id), clearance))
    .sort(
      (a, b) =>
        a.x - b.x ||
        a.y - b.y ||
        a.width - b.width ||
        a.height - b.height,
    );

  const path = findManhattanPath(startPortal, endPortal, obstacles, clearance);
  const status: RouteStatus = path ? "ok" : "degraded";
  const middle =
    path ??
    fallbackPath(
      startPortal,
      endPortal,
      start.direction,
      obstacles,
      clearance,
    );
  const points = simplify([
    { x: start.x, y: start.y },
    startPortal,
    ...middle,
    endPortal,
    { x: end.x, y: end.y },
  ]);
  return {
    connectorId: connector.id,
    points,
    bounds: routeBounds(points),
    status,
  };
}

export function connectorLabelPoint(
  route: ConnectorRoute,
  position: number,
  offset: number,
): ScenePoint {
  const segments = route.points.slice(1).map((point, index) => {
    const start = route.points[index];
    return {
      start,
      end: point,
      length: Math.abs(point.x - start.x) + Math.abs(point.y - start.y),
    };
  });
  const total = segments.reduce((sum, segment) => sum + segment.length, 0);
  if (!total) return route.points[0] ?? { x: 0, y: 0 };
  let remaining = Math.max(0, Math.min(1, position)) * total;
  const segment =
    segments.find((candidate) => {
      if (remaining <= candidate.length) return true;
      remaining -= candidate.length;
      return false;
    }) ?? segments.at(-1)!;
  const ratio = segment.length ? remaining / segment.length : 0;
  const x = segment.start.x + (segment.end.x - segment.start.x) * ratio;
  const y = segment.start.y + (segment.end.y - segment.start.y) * ratio;
  const horizontal = segment.start.y === segment.end.y;
  const direction =
    horizontal
      ? Math.sign(segment.end.x - segment.start.x) || 1
      : Math.sign(segment.end.y - segment.start.y) || 1;
  return horizontal
    ? { x, y: y + offset * direction }
    : { x: x - offset * direction, y };
}

export function connectorNodeIds(connector: Connector): string[] {
  return [
    connector.start.kind === "magnet" ? connector.start.nodeId : undefined,
    connector.end.kind === "magnet" ? connector.end.nodeId : undefined,
  ].filter((id): id is string => Boolean(id));
}

function scopeObstacleIds(scene: Scene, scopeId: string | null) {
  const ids = scopeId ? scene.nodes[scopeId]?.children ?? [] : scene.rootIds;
  return ids.filter((id) => {
    const node = scene.nodes[id];
    return node && !node.hidden;
  });
}

function findManhattanPath(
  start: ScenePoint,
  end: ScenePoint,
  obstacles: Rect[],
  bendPenalty: number,
): ScenePoint[] | null {
  if (insideAny(start, obstacles) || insideAny(end, obstacles)) return null;
  const xs = uniqueSorted([
    start.x,
    end.x,
    ...obstacles.flatMap((rect) => [rect.x, rect.x + rect.width]),
  ]);
  const ys = uniqueSorted([
    start.y,
    end.y,
    ...obstacles.flatMap((rect) => [rect.y, rect.y + rect.height]),
  ]);
  const startX = xs.indexOf(start.x);
  const startY = ys.indexOf(start.y);
  const endX = xs.indexOf(end.x);
  const endY = ys.indexOf(end.y);
  const queue = new MinQueue();
  const distance = new Map<string, number>();
  const previous = new Map<string, string>();
  const startKey = stateKey(startX, startY, "none");
  distance.set(startKey, 0);
  queue.push({ key: startKey, cost: 0 });
  let finalKey: string | undefined;

  while (queue.size) {
    const current = queue.pop()!;
    if (current.cost !== distance.get(current.key)) continue;
    const state = parseState(current.key);
    if (state.x === endX && state.y === endY) {
      finalKey = current.key;
      break;
    }
    const neighbors = [
      { x: state.x + 1, y: state.y, direction: "h" as const },
      { x: state.x, y: state.y + 1, direction: "v" as const },
      { x: state.x - 1, y: state.y, direction: "h" as const },
      { x: state.x, y: state.y - 1, direction: "v" as const },
    ];
    for (const neighbor of neighbors) {
      if (
        neighbor.x < 0 ||
        neighbor.x >= xs.length ||
        neighbor.y < 0 ||
        neighbor.y >= ys.length
      ) {
        continue;
      }
      const from = { x: xs[state.x], y: ys[state.y] };
      const to = { x: xs[neighbor.x], y: ys[neighbor.y] };
      if (
        insideAny(to, obstacles) ||
        !segmentIsClear(from, to, obstacles)
      ) {
        continue;
      }
      const step = Math.abs(to.x - from.x) + Math.abs(to.y - from.y);
      const bend =
        state.direction !== "none" && state.direction !== neighbor.direction
          ? bendPenalty
          : 0;
      const nextCost = current.cost + step + bend;
      const nextKey = stateKey(neighbor.x, neighbor.y, neighbor.direction);
      const known = distance.get(nextKey);
      if (
        known === undefined ||
        nextCost < known ||
        (nextCost === known && current.key < (previous.get(nextKey) ?? ""))
      ) {
        distance.set(nextKey, nextCost);
        previous.set(nextKey, current.key);
        queue.push({ key: nextKey, cost: nextCost });
      }
    }
  }
  if (!finalKey) return null;
  const points: ScenePoint[] = [];
  let key: string | undefined = finalKey;
  while (key) {
    const state = parseState(key);
    points.unshift({ x: xs[state.x], y: ys[state.y] });
    key = previous.get(key);
  }
  return points;
}

function fallbackPath(
  start: ScenePoint,
  end: ScenePoint,
  direction?: ScenePoint,
  obstacles: Rect[] = [],
  clearance = 14,
): ScenePoint[] {
  if (start.y === end.y) {
    const y =
      Math.min(start.y, ...obstacles.map((rect) => rect.y)) - clearance;
    return [
      start,
      { x: start.x, y },
      { x: end.x, y },
      end,
    ];
  }
  if (start.x === end.x) {
    const x =
      Math.min(start.x, ...obstacles.map((rect) => rect.x)) - clearance;
    return [
      start,
      { x, y: start.y },
      { x, y: end.y },
      end,
    ];
  }
  if (direction?.y) {
    const middle = (start.y + end.y) / 2;
    return [
      start,
      { x: start.x, y: middle },
      { x: end.x, y: middle },
      end,
    ];
  }
  const middle = (start.x + end.x) / 2;
  return [
    start,
    { x: middle, y: start.y },
    { x: middle, y: end.y },
    end,
  ];
}

function routeBounds(points: ScenePoint[]): Rect {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    x,
    y,
    width: Math.max(0, Math.max(...xs) - x),
    height: Math.max(0, Math.max(...ys) - y),
  };
}

function simplify(points: ScenePoint[]): ScenePoint[] {
  const deduped = points.filter(
    (point, index) =>
      index === 0 ||
      point.x !== points[index - 1].x ||
      point.y !== points[index - 1].y,
  );
  return deduped.filter((point, index) => {
    if (index === 0 || index === deduped.length - 1) return true;
    const before = deduped[index - 1];
    const after = deduped[index + 1];
    return !(
      (before.x === point.x && point.x === after.x) ||
      (before.y === point.y && point.y === after.y)
    );
  });
}

function segmentIsClear(a: ScenePoint, b: ScenePoint, obstacles: Rect[]) {
  return obstacles.every((rect) => {
    if (a.y === b.y) {
      if (a.y <= rect.y || a.y >= rect.y + rect.height) return true;
      const left = Math.min(a.x, b.x);
      const right = Math.max(a.x, b.x);
      return right <= rect.x || left >= rect.x + rect.width;
    }
    if (a.x <= rect.x || a.x >= rect.x + rect.width) return true;
    const top = Math.min(a.y, b.y);
    const bottom = Math.max(a.y, b.y);
    return bottom <= rect.y || top >= rect.y + rect.height;
  });
}

function insideAny(point: ScenePoint, obstacles: Rect[]) {
  return obstacles.some(
    (rect) =>
      point.x > rect.x &&
      point.x < rect.x + rect.width &&
      point.y > rect.y &&
      point.y < rect.y + rect.height,
  );
}

function expand(rect: Rect, amount: number): Rect {
  return {
    x: rect.x - amount,
    y: rect.y - amount,
    width: rect.width + amount * 2,
    height: rect.height + amount * 2,
  };
}

function add(a: ScenePoint, b: ScenePoint): ScenePoint {
  return { x: a.x + b.x, y: a.y + b.y };
}

function multiply(point: ScenePoint, scalar: number): ScenePoint {
  return { x: point.x * scalar, y: point.y * scalar };
}

function uniqueSorted(values: number[]) {
  return [...new Set(values)].sort((a, b) => a - b);
}

type Direction = "h" | "v" | "none";

function stateKey(x: number, y: number, direction: Direction) {
  return `${x},${y},${direction}`;
}

function parseState(key: string): {
  x: number;
  y: number;
  direction: Direction;
} {
  const [x, y, direction] = key.split(",");
  return { x: Number(x), y: Number(y), direction: direction as Direction };
}

class MinQueue {
  private values: Array<{ key: string; cost: number }> = [];

  get size() {
    return this.values.length;
  }

  push(value: { key: string; cost: number }) {
    this.values.push(value);
    let index = this.values.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (!this.less(index, parent)) break;
      [this.values[index], this.values[parent]] = [
        this.values[parent],
        this.values[index],
      ];
      index = parent;
    }
  }

  pop() {
    const first = this.values[0];
    const last = this.values.pop();
    if (!this.values.length) return first;
    this.values[0] = last!;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;
      if (left < this.values.length && this.less(left, smallest)) smallest = left;
      if (right < this.values.length && this.less(right, smallest)) {
        smallest = right;
      }
      if (smallest === index) break;
      [this.values[index], this.values[smallest]] = [
        this.values[smallest],
        this.values[index],
      ];
      index = smallest;
    }
    return first;
  }

  private less(a: number, b: number) {
    return (
      this.values[a].cost < this.values[b].cost ||
      (this.values[a].cost === this.values[b].cost &&
        this.values[a].key < this.values[b].key)
    );
  }
}
