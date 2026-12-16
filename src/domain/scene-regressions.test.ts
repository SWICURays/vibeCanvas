import { describe, expect, it } from "vitest";
import { makeConnector, makeNode, type SceneOperation } from "../shared/types.js";
import { applySceneOperations, duplicateOperations, emptyScene, nodeRect } from "./scene.js";
import { projectScene } from "./components.js";
import { layoutNodeText, measureCanvasText } from "./text.js";
import { connectorIsVisible } from "./connectors.js";

const create = (id: string, type: "Component" | "Instance" | "Text" | "Frame" | "Stack" | "Shape", extra = {}, parentId: string | null = null): SceneOperation => ({
  kind: "create", node: makeNode({ id, name: id, type, ...extra }), parentId,
});
const family: SceneOperation = { kind: "upsertComponentFamily", family: { id: "f", name: "Family", variants: ["a", "leaf"], properties: {} } };
const componentScene = () => applySceneOperations(emptyScene(), [
  family,
  create("a", "Component", { componentFamily: "f" }),
  create("leaf", "Component", { componentFamily: "f" }),
  create("label", "Text", { content: { text: "Leaf label" } }, "leaf"),
  create("nested", "Instance", { componentFamily: "f", componentSourceId: "leaf" }, "a"),
  create("outer", "Instance", { componentFamily: "f", componentSourceId: "a" }),
]);

describe("audited scene invariants", () => {
  it("rejects direct, indirect, and property-induced expansion cycles atomically", () => {
    const scene = componentScene();
    expect(projectScene(scene).scene.nodes).toBeDefined();
    expect(() => applySceneOperations(scene, [{ kind: "update", id: "nested", patch: { componentSourceId: "a" } }])).toThrow("Component expansion cycle");
    expect(() => applySceneOperations(scene, [create("back", "Instance", { componentFamily: "f", componentSourceId: "a" }, "leaf")])).toThrow("Component expansion cycle");
    const swapped = applySceneOperations(scene, [
      { kind: "upsertComponentFamily", family: { id: "wrapper", name: "Wrapper", variants: ["a"], properties: {} } },
      { kind: "upsertComponentFamily", family: { id: "f", name: "Leaf", variants: ["leaf", "loop"], properties: {} } },
      { kind: "update", id: "a", patch: { componentFamily: "wrapper" } },
      { kind: "update", id: "outer", patch: { componentFamily: "wrapper" } },
      create("loop", "Component", { componentFamily: "f" }),
      create("back", "Instance", { componentFamily: "wrapper", componentSourceId: "a" }, "loop"),
      { kind: "upsertComponentProperty", familyId: "wrapper", property: {
        id: "swap", name: "Swap", type: "instance-swap", defaultValue: "leaf", allowedFamilyId: "f",
        bindings: { a: { nodeId: "nested" } },
      } },
    ]);
    expect(() => applySceneOperations(swapped, [
      { kind: "setInstanceProperty", id: "outer", propertyId: "swap", value: "loop" },
    ])).toThrow("Component expansion cycle");
    expect(scene.nodes.nested.componentSourceId).toBe("leaf");
  });

  it("propagates assigned fill dimensions through alternating nested stacks", () => {
    const scene = applySceneOperations(emptyScene(), [
      create("outer", "Stack", { width: 500, height: 300, layout: { mode: "horizontal", padding: 10 } }),
      create("inner", "Stack", { width: 120, height: 80, layout: { mode: "vertical", sizingX: "fill", sizingY: "fill", padding: 20 } }, "outer"),
      create("fill", "Shape", { layout: { sizingX: "fill", sizingY: "fill" } }, "inner"),
    ]);
    expect(nodeRect(scene, "inner")).toEqual({ x: 10, y: 10, width: 480, height: 280 });
    expect(nodeRect(scene, "fill")).toEqual({ x: 30, y: 30, width: 440, height: 240 });
  });

  it("resolves nested overrides, assigned instance layout, and scoped connectors without changing canonical state", () => {
    const scene = applySceneOperations(componentScene(), [
      { kind: "upsertComponentFamily", family: { id: "wrapper", name: "Wrapper", variants: ["a"], properties: {} } },
      { kind: "upsertComponentFamily", family: { id: "f", name: "Leaf", variants: ["leaf"], properties: {
        copy: { id: "copy", name: "Copy", type: "text", defaultValue: "Default", bindings: { leaf: { nodeId: "label" } } },
      } } },
      { kind: "update", id: "a", patch: { componentFamily: "wrapper", layout: { mode: "vertical" } } },
      { kind: "update", id: "outer", patch: { componentFamily: "wrapper", width: 420 } },
      { kind: "update", id: "nested", patch: { layout: { sizingX: "fill" }, instanceOverrides: { copy: "Nested override" } } },
      { kind: "createConnector", connector: makeConnector({ id: "leaf-edge", name: "Leaf edge", scopeId: "leaf", start: { kind: "point", x: 1, y: 2 }, end: { kind: "point", x: 40, y: 40 } }) },
    ]);
    const before = JSON.stringify(scene);
    const projection = projectScene(scene);
    const nested = projection.scene.nodes[projection.scene.nodes.outer.children[0]];
    const label = projection.scene.nodes[nested.children[0]];
    expect(label.content.text).toBe("Nested override");
    expect(projection.ownerIds[label.id]).toBe("outer");
    expect(nodeRect(projection.scene, nested.id).width).toBe(420);
    expect(Object.values(projection.scene.connectors).some((edge) => edge.scopeId === nested.id)).toBe(true);
    expect(JSON.stringify(scene)).toBe(before);
  });

  it("duplicates a component variant and registers its copied property bindings", () => {
    const scene = applySceneOperations(emptyScene(), [
      { kind: "upsertComponentFamily", family: { id: "text", name: "Text", variants: ["variant"], properties: {
        copy: { id: "copy", name: "Copy", type: "text", defaultValue: "Default", bindings: { variant: { nodeId: "label" } } },
      } } },
      create("variant", "Component", { componentFamily: "text" }),
      create("label", "Text", { content: { text: "Default" } }, "variant"),
    ]);
    const copied = applySceneOperations(scene, duplicateOperations(scene, ["variant"]));
    const variant = Object.values(copied.nodes).find((node) => node.name === "variant copy")!;
    expect(copied.componentFamilies.text.variants).toContain(variant.id);
    expect(copied.componentFamilies.text.properties.copy.bindings[variant.id].nodeId).toBe(variant.children[0]);
  });

  it("wraps text through one deterministic canvas/export layout without losing words", () => {
    const node = makeNode({ id: "text", name: "Text", type: "Text", width: 100, content: { text: "Longer copy must wrap inside the box.\nA new paragraph." }, style: { fontSize: 16 } });
    const layout = layoutNodeText(node, node.width, 200);
    expect(layout.lines.length).toBeGreaterThan(2);
    expect(layout.lines.map((line) => line.text).join(" ")).toBe("Longer copy must wrap inside the box. A new paragraph.");
    expect(layout.lines.every((line) => measureCanvasText(line.text, layout.fontSize, layout.fontWeight) <= 100)).toBe(true);
    expect(layout.lines[1].y - layout.lines[0].y).toBeCloseTo(layout.lineHeight);
  });

  it("keeps generated copies inside persistent name and family limits", () => {
    const name = "A".repeat(240);
    const scene = applySceneOperations(emptyScene(), [
      create("frame", "Frame", { name }),
      { kind: "createConnector", connector: makeConnector({ id: "edge", name, scopeId: "frame", start: { kind: "point", x: 1, y: 2 }, end: { kind: "point", x: 20, y: 30 } }) },
    ]);
    const copied = applySceneOperations(scene, duplicateOperations(scene, ["frame"]));
    expect(Object.values(copied.nodes).every((node) => node.name.length <= 240)).toBe(true);
    expect(Object.values(copied.connectors).every((edge) => edge.name.length <= 240)).toBe(true);
    const variants = Array.from({ length: 100 }, (_, index) => `variant-${index}`);
    const fullFamily = applySceneOperations(emptyScene(), [
      { kind: "upsertComponentFamily", family: { id: "full", name: "Full", variants, properties: {} } },
      ...variants.map((id) => create(id, "Component", { componentFamily: "full" })),
    ]);
    expect(() => duplicateOperations(fullFamily, [variants[0]])).toThrow("exceed 100 variants");
    expect(fullFamily.componentFamilies.full.variants).toHaveLength(100);
  });

  it("duplicates nested geometry once and retains internal magnet and free-point edges", () => {
    const scene = applySceneOperations(emptyScene(), [
      create("frame", "Frame", { x: 100, y: 100, width: 500, height: 400 }),
      create("a", "Shape", { x: 30, y: 40 }, "frame"),
      create("b", "Shape", { x: 250, y: 200 }, "frame"),
      { kind: "createConnector", connector: makeConnector({ id: "edge", name: "edge", scopeId: "frame", start: { kind: "magnet", nodeId: "a", magnet: "east" }, end: { kind: "magnet", nodeId: "b", magnet: "west" } }) },
      { kind: "createConnector", connector: makeConnector({ id: "free", name: "free", scopeId: "frame", start: { kind: "point", x: 10, y: 20 }, end: { kind: "point", x: 40, y: 70 } }) },
    ]);
    const duplicated = applySceneOperations(scene, duplicateOperations(scene, ["frame", "a"]));
    const frame = Object.values(duplicated.nodes).find((node) => node.name === "frame copy")!;
    const child = duplicated.nodes[frame.children[0]];
    expect(nodeRect(duplicated, child.id)).toMatchObject({ x: 146, y: 156 });
    const edges = Object.values(duplicated.connectors).filter((edge) => edge.scopeId === frame.id);
    expect(edges).toHaveLength(2);
    expect(edges.find((edge) => edge.name === "free copy")!.start).toEqual({ kind: "point", x: 10, y: 20 });
    const removed = applySceneOperations(duplicated, [{ kind: "delete", ids: [frame.id] }]);
    expect(Object.keys(removed.connectors).sort()).toEqual(["edge", "free"]);
  });

  it("hides connectors with their scopes or endpoints without deleting the graph", () => {
    const edge = makeConnector({ id: "edge", name: "Edge", scopeId: "frame", start: { kind: "magnet", nodeId: "node", magnet: "east" }, end: { kind: "point", x: 300, y: 200 } });
    const scene = applySceneOperations(emptyScene(), [create("frame", "Frame"), create("node", "Shape", {}, "frame"), { kind: "createConnector", connector: edge }]);
    expect(connectorIsVisible(scene, edge)).toBe(true);
    const hidden = applySceneOperations(scene, [{ kind: "update", id: "frame", patch: { hidden: true } }]);
    expect(connectorIsVisible(hidden, edge)).toBe(false);
    const endpointHidden = applySceneOperations(scene, [{ kind: "update", id: "node", patch: { hidden: true } }]);
    expect(connectorIsVisible(endpointHidden, edge)).toBe(false);
    expect(endpointHidden.connectors.edge).toEqual(edge);
  });
});
