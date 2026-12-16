import { describe, expect, it } from "vitest";
import { createDemoDocument } from "../domain/demo.js";
import { applySceneOperations, emptyScene } from "../domain/scene.js";
import {
  SCENE_SCHEMA_VERSION,
  makeConnector,
  makeNode,
  type CanvasDocument,
  type CaptureSource,
  type FigureSource,
} from "../shared/types.js";
import {
  createClipboardPayload,
  createPastePlan,
  parseClipboardPayload,
  serializeClipboardPayload,
  validateClipboardPayload,
} from "./clipboard.js";

describe("AgentCanvas clipboard", () => {
  it("carries and collision-free remaps capture evidence across documents", () => {
    const source = emptyDocument("capture-source");
    const capture = captureSource("capture-one");
    source.scene = applySceneOperations(source.scene, [
      { kind: "upsertCaptureSource", source: capture },
      {
        kind: "create",
        node: makeNode({
          id: "reference",
          name: "Reference",
          type: "Image",
          captureSourceId: capture.id,
          captureRole: "reference",
        }),
      },
    ]);
    const payload = createClipboardPayload(source, ["reference"]);
    expect(payload.captureSources[capture.id]).toEqual(capture);

    const target = emptyDocument("capture-target");
    const plan = createPastePlan(target, payload, [], 24, deterministicIds());
    const pasted = applySceneOperations(target.scene, plan.operations);
    const node = pasted.nodes[plan.selectedIds[0]];
    expect(node.captureSourceId).not.toBe(capture.id);
    expect(pasted.captureSources[node.captureSourceId!]).toMatchObject({
      name: "Captured sketch",
    });
  });

  it("carries and collision-free remaps a bound figure source across documents", () => {
    const source = emptyDocument("source");
    const figure = figureSource("plot-source");
    source.scene = applySceneOperations(source.scene, [
      { kind: "upsertFigureSource", source: figure },
      {
        kind: "create",
        node: makeNode({
          id: "plot-node",
          name: "Panel A",
          type: "Image",
          figureSourceId: figure.id,
        }),
      },
    ]);
    const payload = createClipboardPayload(source, ["plot-node"]);
    expect(payload.figureSources["plot-source"]).toEqual(figure);

    const target = emptyDocument("target");
    const plan = createPastePlan(
      target,
      payload,
      [],
      24,
      deterministicIds(),
    );
    const pasted = applySceneOperations(target.scene, plan.operations);
    const node = pasted.nodes[plan.selectedIds[0]];
    expect(node.figureSourceId).not.toBe("plot-source");
    expect(pasted.figureSources[node.figureSourceId!]).toMatchObject({
      name: "Panel source",
      language: "r",
    });
  });

  it("captures a selected subtree and its component dependency closure", () => {
    const document = createDemoDocument();
    const payload = createClipboardPayload(document, ["web-button-instance"]);

    expect(payload.rootIds).toEqual(["web-button-instance"]);
    expect(payload.nodes["component-button-web"]).toBeDefined();
    expect(payload.nodes["component-button-ios"]).toBeDefined();
    expect(payload.componentFamilies["family-primary-button"]).toBeDefined();
    expect(parseClipboardPayload(serializeClipboardPayload(payload))).toEqual(
      payload,
    );
  });

  it("pastes within a document by remapping the selection and reusing dependencies", () => {
    const document = createDemoDocument();
    const payload = createClipboardPayload(document, ["web-button-instance"]);
    const ids = deterministicIds();
    const plan = createPastePlan(document, payload, ["web-frame"], 24, ids);

    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0]).toMatchObject({
      kind: "create",
      node: {
        id: "pasted-1",
        componentFamily: "family-primary-button",
        componentSourceId: "component-button-web",
      },
      parentId: "web-frame",
    });
    const scene = applySceneOperations(document.scene, plan.operations);
    expect(scene.nodes["pasted-1"].x).toBe(
      document.scene.nodes["web-button-instance"].x + 24,
    );
  });

  it("imports and consistently remaps component dependencies across documents", () => {
    const source = createDemoDocument();
    source.id = "source";
    const target = emptyDocument("target");
    const payload = createClipboardPayload(source, ["web-button-instance"]);
    const plan = createPastePlan(target, payload, [], 24, deterministicIds());
    const scene = applySceneOperations(target.scene, plan.operations);
    const instance = scene.nodes[plan.selectedIds[0]];
    const family = scene.componentFamilies[instance.componentFamily!];

    expect(instance.componentSourceId).not.toBe("component-button-web");
    expect(family.id).not.toBe("family-primary-button");
    expect(family.variants).toContain(instance.componentSourceId);
    expect(family.properties.label.bindings[instance.componentSourceId!]).toEqual({
      nodeId: instance.componentSourceId,
    });
  });

  it("rejects unsupported, malformed, and reference-incomplete payloads", () => {
    const document = createDemoDocument();
    const payload = createClipboardPayload(document, ["web-button-instance"]);
    expect(() =>
      validateClipboardPayload({ ...payload, version: 99 }),
    ).toThrow();
    expect(() => parseClipboardPayload("<script>alert(1)</script>")).toThrow(
      "valid JSON",
    );

    const incomplete = structuredClone(payload);
    delete incomplete.nodes["component-button-web"];
    expect(() => validateClipboardPayload(incomplete)).toThrow(
      "missing node component-button-web",
    );
  });

  it("copies only complete internal graph edges and remaps both endpoints", () => {
    const document = emptyDocument("graph");
    document.scene = applySceneOperations(document.scene, [
      {
        kind: "create",
        node: makeNode({
          id: "frame",
          name: "Graph",
          type: "Frame",
          width: 600,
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
          y: 60,
        }),
      },
      {
        kind: "create",
        parentId: "frame",
        node: makeNode({
          id: "b",
          name: "B",
          type: "Shape",
          x: 260,
          y: 60,
        }),
      },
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
    ]);
    const partial = createClipboardPayload(document, ["a"]);
    expect(partial.connectors).toEqual({});

    const payload = createClipboardPayload(document, ["a", "b"]);
    expect(Object.keys(payload.connectors)).toEqual(["edge"]);
    const plan = createPastePlan(
      document,
      payload,
      ["frame"],
      24,
      deterministicIds(),
    );
    const pasted = applySceneOperations(document.scene, plan.operations);
    const connector = pasted.connectors["pasted-3"];
    expect(connector).toMatchObject({
      scopeId: "frame",
      start: { kind: "magnet", nodeId: "pasted-1" },
      end: { kind: "magnet", nodeId: "pasted-2" },
    });
  });
});

function figureSource(id: string): FigureSource {
  return {
    id,
    name: "Panel source",
    language: "r",
    sourcePath: "/analysis/plot.R",
    sourceHash: "a".repeat(64),
    inputFiles: [],
    runtime: { name: "R", version: "4.5.1", packages: { ggplot2: "4.0.0" } },
    semantics: {
      question: "Example question",
      authority: "Source script",
      population: "Example population",
      quantity: "Estimate",
      units: "a.u.",
      groups: "Condition",
      uncertainty: "95% confidence interval",
      transformations: "none",
      exclusions: "none",
      target: "manuscript figure",
    },
    render: {
      mediaType: "image/svg+xml",
      svg: "<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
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
    name: "Captured sketch",
    original: {
      mediaType: "image/png",
      dataBase64: "iVBORw==",
      sha256: "c".repeat(64),
      byteLength: 4,
    },
    width: 640,
    height: 480,
    importedAt: "2026-07-27T19:00:00.000Z",
  };
}

function deterministicIds() {
  let next = 0;
  return () => `pasted-${++next}`;
}

function emptyDocument(id: string): CanvasDocument {
  const now = "2026-07-26T00:00:00.000Z";
  return {
    schemaVersion: SCENE_SCHEMA_VERSION,
    id,
    name: id,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    scene: emptyScene(),
    undo: [],
    redo: [],
  };
}
