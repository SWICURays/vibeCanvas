import { describe, expect, it } from "vitest";
import {
  applySceneOperations,
  emptyScene,
  nodeRect,
} from "../domain/scene.js";
import {
  SCENE_SCHEMA_VERSION,
  makeNode,
  type CanvasDocument,
} from "../shared/types.js";
import {
  isDragGesture,
  planTextGrowth,
  reorderedSiblingOrder,
  resizeBounds,
  resizeOperations,
  resolveCanvasDrop,
  resolveLayerDrop,
  translatePreviewScene,
} from "./editor-geometry.js";

describe("editor input gestures", () => {
  it("moves a stack child's preview without moving its siblings or canonical layout", () => {
    const scene = emptyScene();
    scene.nodes.stack = makeNode({ id: "stack", name: "Stack", type: "Stack", x: 100, y: 80, width: 400, height: 160, children: ["a", "b"], layout: { mode: "horizontal", gap: 12, padding: 20 } });
    for (const id of ["a", "b"]) scene.nodes[id] = makeNode({ id, name: id, type: "Shape", parentId: "stack", width: 100, height: 60 });
    scene.rootIds = ["stack"];
    const first = nodeRect(scene, "a");
    const second = nodeRect(scene, "b");
    const preview = translatePreviewScene(scene, ["a"], { x: 50, y: 30 });
    expect(nodeRect(preview, "a")).toEqual({ ...first, x: first.x + 50, y: first.y + 30 });
    expect(nodeRect(preview, "b")).toEqual(second);
    expect(nodeRect(scene, "a")).toEqual(first);
    expect(scene.nodes.stack.layout.mode).toBe("horizontal");
  });

  it("does not turn clicks or pointer jitter into drag transactions", () => {
    expect(
      isDragGesture({ x: 100, y: 100 }, { x: 100, y: 100 }, 1),
    ).toBe(false);
    expect(
      isDragGesture({ x: 100, y: 100 }, { x: 102, y: 101 }, 1),
    ).toBe(false);
    expect(
      isDragGesture({ x: 100, y: 100 }, { x: 104, y: 100 }, 1),
    ).toBe(true);
  });

  it("keeps the drag threshold visually stable across zoom levels", () => {
    expect(
      isDragGesture({ x: 0, y: 0 }, { x: 4, y: 0 }, 0.5),
    ).toBe(false);
    expect(
      isDragGesture({ x: 0, y: 0 }, { x: 6, y: 0 }, 0.5),
    ).toBe(true);
  });

  it("recognizes a stack drop that preserves the existing order as a no-op", () => {
    const siblings = ["a", "b", "c"];
    expect(reorderedSiblingOrder(siblings, ["a"], 0)).toEqual(siblings);
    expect(reorderedSiblingOrder(siblings, ["a", "b"], 1)).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  it("resizes from every edge while keeping the opposite edge anchored", () => {
    const bounds = { x: 100, y: 80, width: 200, height: 100 };
    expect(
      resizeBounds(bounds, { x: 100, y: 80 }, { x: 80, y: 60 }, "nw"),
    ).toEqual({ x: 80, y: 60, width: 220, height: 120 });
    expect(
      resizeBounds(bounds, { x: 300, y: 130 }, { x: 340, y: 130 }, "e"),
    ).toEqual({ x: 100, y: 80, width: 240, height: 100 });
  });

  it("supports aspect-locked and center-origin resize modifiers", () => {
    const bounds = { x: 100, y: 80, width: 200, height: 100 };
    expect(
      resizeBounds(
        bounds,
        { x: 300, y: 180 },
        { x: 340, y: 180 },
        "se",
        true,
      ),
    ).toEqual({ x: 100, y: 80, width: 240, height: 120 });
    expect(
      resizeBounds(
        bounds,
        { x: 300, y: 130 },
        { x: 320, y: 130 },
        "e",
        false,
        true,
      ),
    ).toEqual({ x: 80, y: 80, width: 240, height: 100 });
  });

  it("maps a multi-selection through the resized selection bounds", () => {
    const operations = resizeOperations(
      { x: 10, y: 20, width: 200, height: 100 },
      { x: 0, y: 10, width: 400, height: 200 },
      [
        {
          id: "a",
          local: { x: 10, y: 20, width: 50, height: 40 },
          world: { x: 10, y: 20, width: 50, height: 40 },
        },
        {
          id: "b",
          local: { x: 160, y: 80, width: 50, height: 40 },
          world: { x: 160, y: 80, width: 50, height: 40 },
        },
      ],
    );
    expect(operations).toEqual([
      { kind: "resize", id: "a", x: 0, y: 10, width: 100, height: 80 },
      { kind: "resize", id: "b", x: 300, y: 130, width: 100, height: 80 },
    ]);
  });

  it("resolves the deepest valid canvas container and stack insertion", () => {
    const document = buildDocument();
    expect(resolveCanvasDrop(document, ["loose"], { x: 150, y: 150 })).toMatchObject({
      parentId: "inner",
      kind: "inside",
    });
    expect(resolveCanvasDrop(document, ["loose"], { x: 430, y: 145 })).toMatchObject({
      parentId: "stack",
      index: 1,
      kind: "before",
    });
  });

  it("rejects layer drops into the dragged subtree", () => {
    const document = buildDocument();
    expect(resolveLayerDrop(document, ["frame"], "inner", "inside")).toBeNull();
    expect(resolveLayerDrop(document, ["loose"], "inner", "inside")).toMatchObject({
      parentId: "inner",
      kind: "inside",
    });
  });

  it("grows edited copy and pushes only unlocked boxes below its free-layout column", () => {
    const document = buildDocument();
    document.scene = applySceneOperations(document.scene, [
      {
        kind: "create",
        node: makeNode({
          id: "copy",
          name: "Copy",
          type: "Shape",
          x: 600,
          y: 100,
          width: 160,
          height: 48,
          content: { text: "Short" },
        }),
      },
      {
        kind: "create",
        node: makeNode({
          id: "below",
          name: "Below",
          type: "Shape",
          x: 620,
          y: 180,
          width: 120,
          height: 48,
        }),
      },
      {
        kind: "create",
        node: makeNode({
          id: "aside",
          name: "Aside",
          type: "Shape",
          x: 800,
          y: 180,
          width: 120,
          height: 48,
        }),
      },
      {
        kind: "create",
        node: makeNode({
          id: "locked-below",
          name: "Locked below",
          type: "Shape",
          x: 620,
          y: 260,
          width: 120,
          height: 48,
          locked: true,
        }),
      },
    ]);
    const plan = planTextGrowth(document, "copy", 108);
    expect(plan).toMatchObject({
      height: 108,
      delta: 60,
      shiftedIds: ["below"],
    });
    const next = applySceneOperations(document.scene, plan.operations);
    expect(next.nodes.copy.height).toBe(108);
    expect(next.nodes.below.y).toBe(240);
    expect(next.nodes.aside.y).toBe(180);
    expect(next.nodes["locked-below"].y).toBe(260);
  });

  it("previews downstream vertical-stack reflow without persisting sibling moves", () => {
    const document = buildDocument();
    const before = nodeRect(document.scene, "stack-b");
    const plan = planTextGrowth(document, "stack-a", 90);
    expect(plan.shiftedIds).toEqual(["stack-b"]);
    expect(plan.operations).toEqual([
      { kind: "resize", id: "stack-a", width: 100, height: 90 },
    ]);
    const next = applySceneOperations(document.scene, plan.operations);
    expect(nodeRect(next, "stack-b").y).toBe(before.y + 40);
    expect(planTextGrowth(document, "stack-a", 20).operations).toEqual([]);
  });
});

function buildDocument(): CanvasDocument {
  const scene = applySceneOperations(emptyScene(), [
    {
      kind: "create",
      node: makeNode({
        id: "frame",
        name: "Frame",
        type: "Frame",
        x: 100,
        y: 100,
        width: 240,
        height: 240,
      }),
    },
    {
      kind: "create",
      parentId: "frame",
      node: makeNode({
        id: "inner",
        name: "Inner",
        type: "Frame",
        x: 20,
        y: 20,
        width: 120,
        height: 120,
      }),
    },
    {
      kind: "create",
      node: makeNode({
        id: "stack",
        name: "Stack",
        type: "Stack",
        x: 380,
        y: 100,
        width: 120,
        height: 220,
        layout: { mode: "vertical", padding: 10, gap: 10 },
      }),
    },
    {
      kind: "create",
      parentId: "stack",
      node: makeNode({
        id: "stack-a",
        name: "A",
        type: "Shape",
        width: 100,
        height: 50,
      }),
    },
    {
      kind: "create",
      parentId: "stack",
      node: makeNode({
        id: "stack-b",
        name: "B",
        type: "Shape",
        width: 100,
        height: 50,
      }),
    },
    {
      kind: "create",
      node: makeNode({
        id: "loose",
        name: "Loose",
        type: "Shape",
        x: 10,
        y: 10,
        width: 20,
        height: 20,
      }),
    },
  ]);
  const now = "2026-07-26T00:00:00.000Z";
  return {
    schemaVersion: SCENE_SCHEMA_VERSION,
    id: "test",
    name: "Test",
    revision: 0,
    createdAt: now,
    updatedAt: now,
    scene,
    undo: [],
    redo: [],
  };
}
