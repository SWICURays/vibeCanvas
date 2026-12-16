import { describe, expect, it } from "vitest";
import {
  makeConnector,
  makeNode,
  type SceneOperation,
} from "../shared/types.js";
import {
  connectorLabelPoint,
  magnetPoint,
  routeConnector,
} from "./connectors.js";
import { planGraphLayout } from "./graph-layout.js";
import {
  applySceneOperations,
  emptyScene,
  nodeRect,
} from "./scene.js";

function build(operations: SceneOperation[]) {
  return applySceneOperations(emptyScene(), operations);
}

describe("semantic connectors", () => {
  it("creates, updates, reconnects, and cascades node deletion atomically", () => {
    const scene = diagramScene();
    const created = applySceneOperations(scene, [
      {
        kind: "createConnector",
        connector: makeConnector({
          id: "edge",
          name: "A to B",
          scopeId: "frame",
          start: { kind: "magnet", nodeId: "a", magnet: "east" },
          end: { kind: "magnet", nodeId: "b", magnet: "west" },
        }),
      },
      {
        kind: "updateConnector",
        id: "edge",
        patch: {
          label: { text: "Continue" },
          endArrow: "filled-arrow",
        },
      },
      {
        kind: "reconnectConnector",
        id: "edge",
        endpoint: "end",
        value: { kind: "point", x: 520, y: 220 },
      },
    ]);
    expect(created.connectors.edge).toMatchObject({
      label: { text: "Continue" },
      endArrow: "filled-arrow",
      end: { kind: "point", x: 520, y: 220 },
    });

    const deleted = applySceneOperations(created, [
      { kind: "delete", ids: ["a"] },
    ]);
    expect(deleted.connectors.edge).toBeUndefined();
  });

  it("rejects cross-scope and locked endpoint mutations without leaking state", () => {
    const scene = diagramScene();
    scene.nodes.b.locked = true;
    expect(() =>
      applySceneOperations(scene, [
        {
          kind: "createConnector",
          connector: makeConnector({
            id: "locked-edge",
            name: "Locked",
            scopeId: "frame",
            start: { kind: "magnet", nodeId: "a", magnet: "east" },
            end: { kind: "magnet", nodeId: "b", magnet: "west" },
          }),
        },
      ]),
    ).toThrow("Locked node b");
    expect(scene.connectors).toEqual({});

    expect(() =>
      applySceneOperations(diagramScene(), [
        {
          kind: "createConnector",
          connector: makeConnector({
            id: "cross-edge",
            name: "Cross scope",
            scopeId: "other-frame",
            start: { kind: "magnet", nodeId: "a", magnet: "east" },
            end: { kind: "magnet", nodeId: "b", magnet: "west" },
          }),
        },
      ]),
    ).toThrow("crosses its drawing scope");
  });

  it("routes deterministically around obstacles and projects labels", () => {
    const scene = diagramScene();
    const connector = makeConnector({
      id: "edge",
      name: "A to B",
      scopeId: "frame",
      start: { kind: "magnet", nodeId: "a", magnet: "east" },
      end: { kind: "magnet", nodeId: "b", magnet: "west" },
      label: { text: "Review", position: 0.5, offset: -12 },
    });
    const route = routeConnector(scene, connector);
    expect(route.status).toBe("ok");
    expect(route.points).toEqual(routeConnector(scene, connector).points);
    expect(route.points.every((point, index, points) => {
      if (!index) return true;
      return point.x === points[index - 1].x || point.y === points[index - 1].y;
    })).toBe(true);
    const obstacle = nodeRect(scene, "obstacle");
    expect(
      route.points.some(
        (point) =>
          point.x > obstacle.x &&
          point.x < obstacle.x + obstacle.width &&
          point.y > obstacle.y &&
          point.y < obstacle.y + obstacle.height,
      ),
    ).toBe(false);
    expect(connectorLabelPoint(route, 0.5, -12)).toEqual(
      connectorLabelPoint(routeConnector(scene, connector), 0.5, -12),
    );
  });

  it("returns an explicit deterministic degraded dogleg when a portal is blocked", () => {
    const scene = diagramScene();
    const blocker = makeNode({
      id: "portal-blocker",
      name: "Portal blocker",
      type: "Shape",
      x: 144,
      y: 112,
      width: 40,
      height: 56,
    });
    scene.nodes[blocker.id] = blocker;
    blocker.parentId = "frame";
    scene.nodes.frame.children.push(blocker.id);
    const connector = makeConnector({
      id: "edge",
      name: "Blocked",
      scopeId: "frame",
      start: { kind: "magnet", nodeId: "a", magnet: "east" },
      end: { kind: "magnet", nodeId: "b", magnet: "west" },
    });
    const route = routeConnector(scene, connector);
    expect(route.status).toBe("degraded");
    expect(route.points).toEqual(routeConnector(scene, connector).points);
    expect(route.points.length).toBeGreaterThanOrEqual(4);
  });

  it("keeps four stable magnets attached to node geometry", () => {
    const scene = diagramScene();
    expect(magnetPoint(scene, "a", "north")).toMatchObject({ x: 100, y: 100 });
    expect(magnetPoint(scene, "a", "east")).toMatchObject({ x: 160, y: 130 });
    const moved = applySceneOperations(scene, [
      { kind: "move", ids: ["a"], dx: 40, dy: 20 },
      { kind: "resize", id: "a", width: 160, height: 80 },
    ]);
    expect(magnetPoint(moved, "a", "east")).toMatchObject({
      x: 240,
      y: 160,
    });
  });
});

describe("graph auto-layout", () => {
  it("lays out a DAG and disconnected node deterministically in both orientations", () => {
    const scene = connectedLayoutScene();
    const ids = ["a", "b", "c", "d"];
    const leftToRight = planGraphLayout(scene, ids, {
      orientation: "left-to-right",
      layerSpacing: 80,
      siblingSpacing: 30,
    });
    expect(leftToRight).toEqual(
      planGraphLayout(scene, ids, {
        orientation: "left-to-right",
        layerSpacing: 80,
        siblingSpacing: 30,
      }),
    );
    const horizontal = applySceneOperations(scene, leftToRight);
    expect(horizontal.nodes.b.x).toBeGreaterThan(horizontal.nodes.a.x);
    expect(horizontal.nodes.c.x).toBeGreaterThan(horizontal.nodes.b.x);

    const vertical = applySceneOperations(
      scene,
      planGraphLayout(scene, ids, { orientation: "top-to-bottom" }),
    );
    expect(vertical.nodes.b.y).toBeGreaterThan(vertical.nodes.a.y);
    expect(vertical.nodes.c.y).toBeGreaterThan(vertical.nodes.b.y);
  });

  it("handles cycles, parallel edges, locked anchors, and stacks as atomic nodes", () => {
    let scene = connectedLayoutScene();
    scene = applySceneOperations(scene, [
      {
        kind: "createConnector",
        connector: makeConnector({
          id: "cycle",
          name: "Cycle",
          scopeId: "frame",
          start: { kind: "magnet", nodeId: "c", magnet: "west" },
          end: { kind: "magnet", nodeId: "a", magnet: "east" },
        }),
      },
      {
        kind: "createConnector",
        connector: makeConnector({
          id: "parallel",
          name: "Parallel",
          scopeId: "frame",
          start: { kind: "magnet", nodeId: "a", magnet: "east" },
          end: { kind: "magnet", nodeId: "b", magnet: "west" },
        }),
      },
    ]);
    scene.nodes.d.locked = true;
    const lockedBefore = { x: scene.nodes.d.x, y: scene.nodes.d.y };
    const stackChildBefore = {
      x: scene.nodes["stack-child"].x,
      y: scene.nodes["stack-child"].y,
    };
    const laidOut = applySceneOperations(
      scene,
      planGraphLayout(scene, ["a", "b", "c", "d", "stack"], {
        orientation: "left-to-right",
      }),
    );
    expect(laidOut.nodes.d).toMatchObject(lockedBefore);
    expect(laidOut.nodes["stack-child"]).toMatchObject(stackChildBefore);
    expect(laidOut.nodes.a.x).toBe(laidOut.nodes.b.x);
    expect(laidOut.nodes.b.x).toBe(laidOut.nodes.c.x);
  });
});

function diagramScene() {
  return build([
    {
      kind: "create",
      node: makeNode({
        id: "frame",
        name: "Diagram",
        type: "Frame",
        width: 700,
        height: 400,
      }),
    },
    {
      kind: "create",
      parentId: "frame",
      node: makeNode({
        id: "a",
        name: "A",
        type: "Shape",
        x: 40,
        y: 100,
        width: 120,
        height: 60,
      }),
    },
    {
      kind: "create",
      parentId: "frame",
      node: makeNode({
        id: "obstacle",
        name: "Obstacle",
        type: "Shape",
        x: 260,
        y: 70,
        width: 120,
        height: 120,
      }),
    },
    {
      kind: "create",
      parentId: "frame",
      node: makeNode({
        id: "b",
        name: "B",
        type: "Shape",
        x: 500,
        y: 100,
        width: 120,
        height: 60,
      }),
    },
    {
      kind: "create",
      node: makeNode({
        id: "other-frame",
        name: "Other",
        type: "Frame",
        x: 800,
        width: 300,
        height: 300,
      }),
    },
  ]);
}

function connectedLayoutScene() {
  return build([
    {
      kind: "create",
      node: makeNode({
        id: "frame",
        name: "Layout",
        type: "Frame",
        width: 900,
        height: 600,
      }),
    },
    ...[
      ["a", 300, 200],
      ["b", 80, 80],
      ["c", 500, 320],
      ["d", 680, 40],
    ].map(
      ([id, x, y]): SceneOperation => ({
        kind: "create",
        parentId: "frame",
        node: makeNode({
          id: String(id),
          name: String(id),
          type: "Shape",
          x: Number(x),
          y: Number(y),
          width: 100,
          height: 60,
        }),
      }),
    ),
    {
      kind: "create",
      parentId: "frame",
      node: makeNode({
        id: "stack",
        name: "Atomic stack",
        type: "Stack",
        x: 520,
        y: 440,
        width: 180,
        height: 100,
        layout: { mode: "vertical" },
      }),
    },
    {
      kind: "create",
      parentId: "stack",
      node: makeNode({
        id: "stack-child",
        name: "Stack child",
        type: "Shape",
        x: 17,
        y: 19,
        width: 80,
        height: 30,
      }),
    },
    ...[
      ["ab", "a", "b"],
      ["bc", "b", "c"],
    ].map(
      ([id, start, end]): SceneOperation => ({
        kind: "createConnector",
        connector: makeConnector({
          id,
          name: id,
          scopeId: "frame",
          start: { kind: "magnet", nodeId: start, magnet: "east" },
          end: { kind: "magnet", nodeId: end, magnet: "west" },
        }),
      }),
    ),
  ]);
}
