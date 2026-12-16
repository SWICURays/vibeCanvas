import { describe, expect, it } from "vitest";
import {
  makeNode,
  type CaptureSource,
  type FigureSource,
  type SceneOperation,
} from "../shared/types.js";
import {
  projectComponentNode,
  projectInstanceRoot,
} from "./components.js";
import {
  alignOperations,
  applySceneOperations,
  emptyScene,
  nodeRect,
  selectionBounds,
  snapSelection,
} from "./scene.js";

function buildScene(operations: SceneOperation[]) {
  return applySceneOperations(emptyScene(), operations);
}

describe("scene operations", () => {
  it("binds immutable capture evidence to explicit editable roles", () => {
    const source = captureSource("capture");
    const scene = buildScene([
      { kind: "upsertCaptureSource", source },
      {
        kind: "create",
        node: makeNode({
          id: "reference",
          name: "Reference",
          type: "Image",
          captureSourceId: source.id,
          captureRole: "reference",
        }),
      },
      {
        kind: "create",
        node: makeNode({
          id: "alternative",
          name: "Alternative",
          type: "Frame",
          captureSourceId: source.id,
          captureRole: "alternative",
        }),
      },
    ]);
    expect(scene.nodes.alternative.captureRole).toBe("alternative");
    expect(() =>
      applySceneOperations(scene, [
        {
          kind: "upsertCaptureSource",
          source: { ...source, name: "Changed evidence" },
        },
      ]),
    ).toThrow("immutable");
    expect(() =>
      applySceneOperations(scene, [
        { kind: "deleteCaptureSource", id: source.id },
      ]),
    ).toThrow("still bound");

    const deleted = applySceneOperations(scene, [
      {
        kind: "update",
        id: "reference",
        patch: { captureSourceId: null, captureRole: null },
      },
      {
        kind: "update",
        id: "alternative",
        patch: { captureSourceId: null, captureRole: null },
      },
      { kind: "deleteCaptureSource", id: source.id },
    ]);
    expect(deleted.captureSources).toEqual({});
  });

  it("rejects capture bindings that conceal their semantics", () => {
    const source = captureSource("capture");
    expect(() =>
      buildScene([
        { kind: "upsertCaptureSource", source },
        {
          kind: "create",
          node: makeNode({
            id: "bad",
            name: "Bad reference",
            type: "Shape",
            captureSourceId: source.id,
            captureRole: "reference",
          }),
        },
      ]),
    ).toThrow("Only image nodes");
  });

  it("updates a bound figure source without replacing canvas geometry", () => {
    const source = figureSource("plot", "<svg><path d=\"M0 0L10 10\"/></svg>");
    const scene = buildScene([
      { kind: "upsertFigureSource", source },
      {
        kind: "create",
        node: makeNode({
          id: "panel",
          name: "Panel A",
          type: "Image",
          x: 20,
          y: 30,
          width: 320,
          height: 240,
          figureSourceId: source.id,
        }),
      },
    ]);
    const updated = applySceneOperations(scene, [
      {
        kind: "upsertFigureSource",
        source: {
          ...source,
          render: { ...source.render, svg: "<svg><circle r=\"4\"/></svg>" },
          updatedAt: "2026-07-27T20:00:00.000Z",
        },
      },
    ]);

    expect(updated.nodes.panel).toEqual(scene.nodes.panel);
    expect(updated.figureSources.plot.render.svg).toContain("circle");
    expect(() =>
      applySceneOperations(updated, [
        { kind: "deleteFigureSource", id: "plot" },
      ]),
    ).toThrow("still bound to panel");
    const deleted = applySceneOperations(updated, [
      { kind: "update", id: "panel", patch: { figureSourceId: null } },
      { kind: "deleteFigureSource", id: "plot" },
    ]);
    expect(deleted.nodes.panel.figureSourceId).toBeUndefined();
    expect(deleted.figureSources.plot).toBeUndefined();
  });

  it("rolls back the whole batch when a later operation is invalid", () => {
    const original = buildScene([
      {
        kind: "create",
        node: makeNode({ id: "one", name: "One", type: "Shape", x: 10 }),
      },
    ]);

    expect(() =>
      applySceneOperations(original, [
        { kind: "update", id: "one", patch: { name: "Changed" } },
        { kind: "delete", ids: ["missing"] },
      ]),
    ).toThrow("Node missing does not exist");
    expect(original.nodes.one.name).toBe("One");
  });

  it("computes a common bounding box across nested selections", () => {
    const scene = buildScene([
      {
        kind: "create",
        node: makeNode({
          id: "frame",
          name: "Frame",
          type: "Frame",
          x: 100,
          y: 80,
          width: 400,
          height: 300,
        }),
      },
      {
        kind: "create",
        parentId: "frame",
        node: makeNode({
          id: "a",
          name: "A",
          type: "Shape",
          x: 20,
          y: 30,
          width: 60,
          height: 40,
        }),
      },
      {
        kind: "create",
        parentId: "frame",
        node: makeNode({
          id: "b",
          name: "B",
          type: "Shape",
          x: 180,
          y: 120,
          width: 80,
          height: 70,
        }),
      },
    ]);

    expect(selectionBounds(scene, ["a", "b"])).toEqual({
      x: 120,
      y: 110,
      width: 240,
      height: 160,
    });
  });

  it("moves selected stack siblings as one ordered block", () => {
    const operations: SceneOperation[] = [
      {
        kind: "create",
        node: makeNode({
          id: "stack",
          name: "Stack",
          type: "Stack",
          layout: { mode: "vertical", gap: 8 },
        }),
      },
      ...["a", "b", "c", "d"].map(
        (id): SceneOperation => ({
          kind: "create",
          parentId: "stack",
          node: makeNode({ id, name: id.toUpperCase(), type: "Text" }),
        }),
      ),
    ];
    const scene = buildScene(operations);
    const reordered = applySceneOperations(scene, [
      { kind: "reorder", parentId: "stack", ids: ["c", "b"], index: 0 },
    ]);

    expect(reordered.nodes.stack.children).toEqual(["b", "c", "a", "d"]);
  });

  it("preserves world coordinates while reparenting", () => {
    const scene = buildScene([
      {
        kind: "create",
        node: makeNode({
          id: "left",
          name: "Left",
          type: "Frame",
          x: 100,
          y: 100,
          width: 200,
          height: 200,
        }),
      },
      {
        kind: "create",
        node: makeNode({
          id: "right",
          name: "Right",
          type: "Frame",
          x: 500,
          y: 200,
          width: 200,
          height: 200,
        }),
      },
      {
        kind: "create",
        parentId: "left",
        node: makeNode({
          id: "child",
          name: "Child",
          type: "Shape",
          x: 30,
          y: 40,
        }),
      },
    ]);
    const before = nodeRect(scene, "child");
    const moved = applySceneOperations(scene, [
      {
        kind: "reparent",
        ids: ["child"],
        parentId: "right",
        preservePosition: true,
      },
    ]);

    expect(nodeRect(moved, "child")).toEqual(before);
    expect(moved.nodes.child.parentId).toBe("right");
  });

  it("creates and dissolves a permanent geometric group without losing order", () => {
    const scene = buildScene(
      ["a", "b", "c"].map(
        (id, index): SceneOperation => ({
          kind: "create",
          node: makeNode({
            id,
            name: id.toUpperCase(),
            type: "Shape",
            x: index * 80,
            width: 60,
            height: 40,
          }),
        }),
      ),
    );
    const grouped = applySceneOperations(scene, [
      { kind: "group", ids: ["b", "a"], groupId: "group" },
    ]);
    expect(grouped.rootIds).toEqual(["group", "c"]);
    expect(grouped.nodes.group).toMatchObject({
      type: "Group",
      children: ["a", "b"],
      width: 140,
    });

    const ungrouped = applySceneOperations(grouped, [
      { kind: "ungroup", id: "group" },
    ]);
    expect(ungrouped.rootIds).toEqual(["a", "b", "c"]);
    expect(ungrouped.nodes.group).toBeUndefined();
    expect(nodeRect(ungrouped, "b").x).toBe(80);
  });

  it("aligns and distributes free selections through semantic move operations", () => {
    const scene = buildScene(
      [
        ["a", 0, 20],
        ["b", 90, 60],
        ["c", 240, 100],
      ].map(
        ([id, x, y]): SceneOperation => ({
          kind: "create",
          node: makeNode({
            id: String(id),
            name: String(id).toUpperCase(),
            type: "Shape",
            x: Number(x),
            y: Number(y),
            width: 40,
            height: 40,
          }),
        }),
      ),
    );

    const aligned = applySceneOperations(
      scene,
      alignOperations(scene, ["a", "b", "c"], "top"),
    );
    expect(["a", "b", "c"].map((id) => aligned.nodes[id].y)).toEqual([
      20, 20, 20,
    ]);

    const distributed = applySceneOperations(
      aligned,
      alignOperations(aligned, ["a", "b", "c"], "distribute-x"),
    );
    expect(["a", "b", "c"].map((id) => distributed.nodes[id].x)).toEqual([
      0, 120, 240,
    ]);
  });

  it("resolves hug, fill, gap, padding, and stretch in stacks", () => {
    const scene = buildScene([
      {
        kind: "create",
        node: makeNode({
          id: "stack",
          name: "Stack",
          type: "Stack",
          x: 10,
          y: 20,
          width: 300,
          height: 120,
          layout: {
            mode: "horizontal",
            padding: 10,
            gap: 10,
            align: "stretch",
          },
        }),
      },
      {
        kind: "create",
        parentId: "stack",
        node: makeNode({
          id: "fixed",
          name: "Fixed",
          type: "Shape",
          width: 80,
          height: 20,
        }),
      },
      {
        kind: "create",
        parentId: "stack",
        node: makeNode({
          id: "fill",
          name: "Fill",
          type: "Shape",
          width: 40,
          height: 20,
          layout: { sizingX: "fill" },
        }),
      },
    ]);

    expect(nodeRect(scene, "fixed")).toEqual({
      x: 20,
      y: 30,
      width: 80,
      height: 100,
    });
    expect(nodeRect(scene, "fill")).toEqual({
      x: 110,
      y: 30,
      width: 190,
      height: 100,
    });
  });

  it("switches an instance only within its component family", () => {
    const scene = buildScene([
      {
        kind: "upsertComponentFamily",
        family: {
          id: "button",
          name: "Button",
          variants: ["web", "ios"],
          properties: {},
        },
      },
      {
        kind: "create",
        node: makeNode({
          id: "web",
          name: "Web",
          type: "Component",
          componentFamily: "button",
          componentVariant: "web",
          platform: "web",
          width: 160,
          height: 44,
          style: { radius: 8 },
        }),
      },
      {
        kind: "create",
        node: makeNode({
          id: "ios",
          name: "iOS",
          type: "Component",
          componentFamily: "button",
          componentVariant: "ios",
          platform: "ios",
          width: 220,
          height: 52,
          style: { radius: 14 },
        }),
      },
      {
        kind: "create",
        node: makeNode({
          id: "instance",
          name: "Button instance",
          type: "Instance",
          componentFamily: "button",
          componentVariant: "web",
          componentSourceId: "web",
          platform: "web",
        }),
      },
    ]);
    const switched = applySceneOperations(scene, [
      { kind: "setInstanceVariant", id: "instance", componentId: "ios" },
    ]);

    expect(switched.nodes.instance).toMatchObject({
      componentSourceId: "ios",
      componentVariant: "ios",
      platform: "ios",
      width: 220,
      height: 52,
    });
  });

  it("snaps selection edges and centers to nearby geometry", () => {
    const scene = buildScene([
      {
        kind: "create",
        node: makeNode({
          id: "moving",
          name: "Moving",
          type: "Shape",
          x: 0,
          y: 0,
          width: 100,
          height: 60,
        }),
      },
      {
        kind: "create",
        node: makeNode({
          id: "target",
          name: "Target",
          type: "Shape",
          x: 208,
          y: 104,
          width: 100,
          height: 60,
        }),
      },
    ]);

    expect(snapSelection(scene, ["moving"], 105, 102, 6)).toEqual({
      dx: 108,
      dy: 104,
      guides: { x: 208, y: 104 },
    });
  });

  it("propagates free-layout constraints through nested parent resize", () => {
    const scene = buildScene([
      {
        kind: "create",
        node: makeNode({
          id: "frame",
          name: "Frame",
          type: "Frame",
          width: 200,
          height: 100,
        }),
      },
      {
        kind: "create",
        parentId: "frame",
        node: makeNode({
          id: "left-top",
          name: "Left top",
          type: "Shape",
          x: 20,
          y: 20,
          width: 24,
          height: 24,
          constraints: { horizontal: "left", vertical: "top" },
        }),
      },
      {
        kind: "create",
        parentId: "frame",
        node: makeNode({
          id: "right",
          name: "Right",
          type: "Shape",
          x: 160,
          y: 70,
          width: 30,
          height: 20,
          constraints: { horizontal: "right", vertical: "bottom" },
        }),
      },
      {
        kind: "create",
        parentId: "frame",
        node: makeNode({
          id: "stretch",
          name: "Stretch",
          type: "Frame",
          x: 10,
          y: 10,
          width: 180,
          height: 40,
          constraints: {
            horizontal: "left-right",
            vertical: "top-bottom",
          },
        }),
      },
      {
        kind: "create",
        parentId: "stretch",
        node: makeNode({
          id: "scale",
          name: "Scale",
          type: "Shape",
          x: 45,
          y: 10,
          width: 90,
          height: 20,
          constraints: { horizontal: "scale", vertical: "center" },
        }),
      },
      {
        kind: "create",
        parentId: "frame",
        node: makeNode({
          id: "locked",
          name: "Locked",
          type: "Shape",
          x: 80,
          y: 40,
          width: 20,
          height: 20,
          constraints: { horizontal: "center", vertical: "center" },
          locked: true,
        }),
      },
    ]);

    const resized = applySceneOperations(scene, [
      { kind: "resize", id: "frame", width: 300, height: 160 },
    ]);
    expect(resized.nodes["left-top"]).toMatchObject({ x: 20, y: 20 });
    expect(resized.nodes.right).toMatchObject({ x: 260, y: 130 });
    expect(resized.nodes.stretch).toMatchObject({
      x: 10,
      y: 10,
      width: 280,
      height: 100,
    });
    expect(resized.nodes.scale).toMatchObject({
      x: 70,
      y: 40,
      width: 140,
      height: 20,
    });
    expect(resized.nodes.locked).toMatchObject({ x: 80, y: 40 });
  });

  it("does not apply free constraints while a stack owns placement", () => {
    const scene = buildScene([
      {
        kind: "create",
        node: makeNode({
          id: "stack",
          name: "Stack",
          type: "Stack",
          width: 200,
          height: 100,
          layout: { mode: "horizontal", padding: 10 },
        }),
      },
      {
        kind: "create",
        parentId: "stack",
        node: makeNode({
          id: "child",
          name: "Child",
          type: "Shape",
          x: 31,
          y: 29,
          width: 40,
          height: 30,
          constraints: { horizontal: "scale", vertical: "bottom" },
        }),
      },
    ]);
    const resized = applySceneOperations(scene, [
      { kind: "resize", id: "stack", width: 400, height: 200 },
    ]);
    expect(resized.nodes.child).toMatchObject({
      x: 31,
      y: 29,
      width: 40,
      height: 30,
    });
  });

  it("rolls back non-finite and non-positive resize results", () => {
    const scene = buildScene([
      {
        kind: "create",
        node: makeNode({
          id: "shape",
          name: "Shape",
          type: "Shape",
          width: 100,
          height: 80,
        }),
      },
    ]);
    expect(() =>
      applySceneOperations(scene, [
        { kind: "resize", id: "shape", width: Number.NaN, height: 80 },
      ]),
    ).toThrow("must be finite");
    expect(() =>
      applySceneOperations(scene, [
        { kind: "resize", id: "shape", width: 0, height: 80 },
      ]),
    ).toThrow("Invalid size");
    expect(scene.nodes.shape).toMatchObject({ width: 100, height: 80 });
  });

  it("materializes stack geometry when reparenting into a free container", () => {
    const scene = buildScene([
      {
        kind: "create",
        node: makeNode({
          id: "stack",
          name: "Stack",
          type: "Stack",
          x: 50,
          y: 60,
          width: 300,
          height: 100,
          layout: { mode: "horizontal", padding: 10, align: "stretch" },
        }),
      },
      {
        kind: "create",
        parentId: "stack",
        node: makeNode({
          id: "fill",
          name: "Fill",
          type: "Shape",
          width: 20,
          height: 20,
          layout: { sizingX: "fill" },
        }),
      },
      {
        kind: "create",
        node: makeNode({
          id: "target",
          name: "Target",
          type: "Frame",
          x: 500,
          y: 100,
          width: 400,
          height: 300,
        }),
      },
    ]);
    const before = nodeRect(scene, "fill");
    const moved = applySceneOperations(scene, [
      {
        kind: "reparent",
        ids: ["fill"],
        parentId: "target",
        preservePosition: true,
      },
    ]);

    expect(nodeRect(moved, "fill")).toEqual(before);
    expect(moved.nodes.fill).toMatchObject({
      width: before.width,
      height: before.height,
      layout: { sizingX: "fixed", sizingY: "fixed" },
    });
  });

  it("applies a pointer delta after stack geometry is materialized", () => {
    const scene = buildScene([
      {
        kind: "create",
        node: makeNode({
          id: "stack",
          name: "Stack",
          type: "Stack",
          x: 50,
          y: 60,
          width: 300,
          height: 100,
          layout: { mode: "horizontal", padding: 10 },
        }),
      },
      {
        kind: "create",
        parentId: "stack",
        node: makeNode({
          id: "child",
          name: "Child",
          type: "Shape",
          width: 80,
          height: 40,
        }),
      },
      {
        kind: "create",
        node: makeNode({
          id: "target",
          name: "Target",
          type: "Frame",
          x: 500,
          y: 100,
          width: 400,
          height: 300,
        }),
      },
    ]);
    const before = nodeRect(scene, "child");
    const dropped = applySceneOperations(scene, [
      {
        kind: "reparent",
        ids: ["child"],
        parentId: "target",
        preservePosition: true,
      },
      { kind: "move", ids: ["child"], dx: 120, dy: 80 },
    ]);
    expect(nodeRect(dropped, "child")).toEqual({
      ...before,
      x: before.x + 120,
      y: before.y + 80,
    });
  });

  it("projects typed component properties across variants without mutating sources", () => {
    const scene = buildScene([
      {
        kind: "upsertComponentFamily",
        family: {
          id: "icon",
          name: "Icon",
          variants: ["icon-a", "icon-b"],
          properties: {},
        },
      },
      ...["icon-a", "icon-b"].map(
        (id): SceneOperation => ({
          kind: "create",
          node: makeNode({
            id,
            name: id,
            type: "Component",
            componentFamily: "icon",
            componentVariant: id,
            content: { text: id === "icon-a" ? "A" : "B" },
          }),
        }),
      ),
      {
        kind: "upsertComponentFamily",
        family: {
          id: "button",
          name: "Button",
          variants: ["button-web", "button-ios"],
          properties: {},
        },
      },
      ...["button-web", "button-ios"].flatMap(
        (variant): SceneOperation[] => [
          {
            kind: "create",
            node: makeNode({
              id: variant,
              name: variant,
              type: "Component",
              componentFamily: "button",
              componentVariant: variant,
              width: variant === "button-web" ? 180 : 220,
            }),
          },
          {
            kind: "create",
            parentId: variant,
            node: makeNode({
              id: `${variant}-label`,
              name: "Label",
              type: "Text",
              content: { text: "Default" },
            }),
          },
          {
            kind: "create",
            parentId: variant,
            node: makeNode({
              id: `${variant}-badge`,
              name: "Badge",
              type: "Shape",
              content: { text: "New" },
            }),
          },
          {
            kind: "create",
            parentId: variant,
            node: makeNode({
              id: `${variant}-icon`,
              name: "Icon",
              type: "Instance",
              componentFamily: "icon",
              componentVariant: "icon-a",
              componentSourceId: "icon-a",
            }),
          },
        ],
      ),
      {
        kind: "create",
        node: makeNode({
          id: "button-instance",
          name: "Button instance",
          type: "Instance",
          componentFamily: "button",
          componentVariant: "button-web",
          componentSourceId: "button-web",
          width: 180,
        }),
      },
      {
        kind: "upsertComponentProperty",
        familyId: "button",
        property: {
          id: "label",
          name: "Label",
          type: "text",
          defaultValue: "Default",
          bindings: {
            "button-web": { nodeId: "button-web-label" },
            "button-ios": { nodeId: "button-ios-label" },
          },
        },
      },
      {
        kind: "upsertComponentProperty",
        familyId: "button",
        property: {
          id: "badge",
          name: "Show badge",
          type: "boolean",
          defaultValue: true,
          bindings: {
            "button-web": { nodeId: "button-web-badge" },
            "button-ios": { nodeId: "button-ios-badge" },
          },
        },
      },
      {
        kind: "upsertComponentProperty",
        familyId: "button",
        property: {
          id: "icon",
          name: "Icon",
          type: "instance-swap",
          defaultValue: "icon-a",
          allowedFamilyId: "icon",
          bindings: {
            "button-web": { nodeId: "button-web-icon" },
            "button-ios": { nodeId: "button-ios-icon" },
          },
        },
      },
      {
        kind: "setInstanceProperty",
        id: "button-instance",
        propertyId: "label",
        value: "Continue",
      },
      {
        kind: "setInstanceProperty",
        id: "button-instance",
        propertyId: "badge",
        value: false,
      },
      {
        kind: "setInstanceProperty",
        id: "button-instance",
        propertyId: "icon",
        value: "icon-b",
      },
    ]);

    expect(
      projectComponentNode(scene, "button-instance", "button-web-label").content
        .text,
    ).toBe("Continue");
    expect(
      projectComponentNode(scene, "button-instance", "button-web-badge").hidden,
    ).toBe(true);
    expect(
      projectComponentNode(scene, "button-instance", "button-web-icon")
        .componentSourceId,
    ).toBe("icon-b");
    expect(scene.nodes["button-web-label"].content.text).toBe("Default");

    const switched = applySceneOperations(scene, [
      {
        kind: "setInstanceVariant",
        id: "button-instance",
        componentId: "button-ios",
      },
    ]);
    expect(projectInstanceRoot(switched, "button-instance").width).toBe(220);
    expect(
      projectComponentNode(switched, "button-instance", "button-ios-label")
        .content.text,
    ).toBe("Continue");
  });

  it("rejects stale component bindings and rolls back the whole batch", () => {
    const original = buildScene([
      {
        kind: "upsertComponentFamily",
        family: {
          id: "button",
          name: "Button",
          variants: ["button"],
          properties: {},
        },
      },
      {
        kind: "create",
        node: makeNode({
          id: "button",
          name: "Button",
          type: "Component",
          componentFamily: "button",
        }),
      },
    ]);

    expect(() =>
      applySceneOperations(original, [
        {
          kind: "upsertComponentProperty",
          familyId: "button",
          property: {
            id: "label",
            name: "Label",
            type: "text",
            defaultValue: "Continue",
            bindings: { button: { nodeId: "missing" } },
          },
        },
        { kind: "update", id: "button", patch: { name: "Leaked" } },
      ]),
    ).toThrow("Invalid text binding");
    expect(original.nodes.button.name).toBe("Button");
  });
});

function figureSource(id: string, svg: string): FigureSource {
  return {
    id,
    name: "Plot",
    language: "matlab",
    sourcePath: "/analysis/plot.m",
    sourceHash: "a".repeat(64),
    inputFiles: [],
    runtime: { name: "MATLAB", version: "R2025b", packages: {} },
    semantics: {
      question: "Example question",
      authority: "Source script",
      population: "Example population",
      quantity: "Response",
      units: "a.u.",
      groups: "Condition",
      uncertainty: "95% confidence interval",
      transformations: "none",
      exclusions: "none",
      target: "manuscript figure",
    },
    render: {
      mediaType: "image/svg+xml",
      svg,
      width: 320,
      height: 240,
      sha256: "b".repeat(64),
    },
    updatedAt: "2026-07-27T19:00:00.000Z",
  };
}

function captureSource(id: string): CaptureSource {
  return {
    id,
    name: "Capture",
    original: {
      mediaType: "image/png",
      dataBase64: "iVBORw==",
      sha256: "a".repeat(64),
      byteLength: 4,
    },
    width: 640,
    height: 480,
    importedAt: "2026-07-27T19:00:00.000Z",
  };
}
