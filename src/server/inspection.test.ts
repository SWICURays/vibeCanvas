import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, expect, it } from "vitest";
import sharp from "sharp";
import { makeConnector } from "../shared/types.js";
import { DocumentStore } from "./store.js";
import { queryScene, renderInspection, selectionRenderDocument, setCanvasFocus } from "./inspection.js";

const directories: string[] = [];
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });
async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "canvas-inspection-")); directories.push(directory);
  const store = new DocumentStore(directory); await store.init(false);
  const document = await store.create("Inspection control");
  const current = await store.apply(document.id, [
    { kind: "create", node: { id: "frame", name: "Frame", type: "Frame", x: 100, y: 200, width: 800, height: 400, style: { fill: "#ff0000" } } },
    { kind: "create", parentId: "frame", node: { id: "text", name: "Control text", type: "Text", x: 25, y: 35, width: 200, height: 40, content: { text: "Actual shared rendering" } } },
    { kind: "create", node: { id: "other", name: "Other", type: "Shape", x: 1200, y: 20 } },
  ], "Prepare render control", 1);
  return { store, current };
}
it("renders a bounded real PNG through canonical export without persisting temporary render roots", async () => {
  const { store, current } = await fixture();
  const rendered = await renderInspection(current, { frameId: "frame", maxSize: 400 });
  expect(rendered.width).toBe(400); expect(rendered.height).toBe(200);
  const decoded = await sharp(rendered.png).raw().toBuffer({ resolveWithObject: true });
  expect(decoded.info.width).toBe(400); expect([...decoded.data.subarray(0, 3)]).toEqual([255, 0, 0]);
  expect((await store.read(current.id)).revision).toBe(current.revision);
  expect(Object.keys((await store.read(current.id)).scene.nodes)).toEqual(["frame", "text", "other"]);
});
it("uses world coordinates and deduplicates nested selections", async () => {
  const { current } = await fixture();
  const selected = selectionRenderDocument(current, ["text"]);
  expect(selected.bounds).toEqual({ x: 125, y: 235, width: 200, height: 40 });
  expect(selected.document.scene.nodes.text.x).toBe(0);
  const nested = selectionRenderDocument(current, ["frame", "text"]);
  expect(nested.document.scene.nodes[nested.frameId].children).toEqual(["frame"]);
  expect(current.scene.nodes.text.parentId).toBe("frame");
});
it("bounds subtree reads, reports pagination revision and rejects stale paging", async () => {
  const { store, current } = await fixture();
  const result = await queryScene(store, { documentId: current.id, depth: 3, limit: 1, offset: 0 });
  expect(result.nodes).toHaveLength(1); expect(result.nextOffset).toBe(1);
  const text = await queryScene(store, { documentId: current.id, query: "actual", depth: 3, limit: 10, offset: 0 });
  expect(text.nodes.map((node) => node.id)).toEqual(["text"]);
  await expect(queryScene(store, { documentId: current.id, depth: 0, limit: 1, offset: 0, expectedRevision: 1 })).rejects.toThrow("Revision conflict");
});
it("shared focus validates IDs and never creates document revisions", async () => {
  const { store, current } = await fixture();
  const first = await setCanvasFocus(store, current.id, ["text", "text"], "mcp");
  const second = await setCanvasFocus(store, current.id, ["frame"], "ui");
  expect(first.nodeIds).toEqual(["text"]); expect(second.sequence).toBe(first.sequence + 1);
  expect(first.runtimeId).toMatch(/^[0-9a-f-]{36}$/);
  expect(second.runtimeId).toBe(first.runtimeId);
  await expect(setCanvasFocus(store, current.id, ["missing"], "mcp")).rejects.toThrow("missing node");
  expect((await store.read(current.id)).revision).toBe(current.revision);
  const restarted = new DocumentStore(store.directory);
  const afterRestart = await setCanvasFocus(restarted, current.id, ["text"], "mcp");
  expect(afterRestart.runtimeId).not.toBe(first.runtimeId);
  expect(afterRestart.sequence).toBe(1);
  expect(await restarted.read(current.id)).toEqual(await store.read(current.id));
});
it("rejects contradictory render targets and passive-resource violations", async () => {
  const { current } = await fixture();
  await expect(renderInspection(current, { frameId: "frame", nodeIds: ["text"] })).rejects.toThrow("not both");
  await expect(renderInspection(current, { frameId: "text" })).rejects.toThrow("not a Frame");
  current.scene.nodes.text.type = "Image"; current.scene.nodes.text.content = { src: "file:///etc/passwd" };
  await expect(renderInspection(current, { frameId: "frame" })).rejects.toThrow();
});
it("renders free and mixed root edges with their full bounds, including connector-only canvases", async () => {
  const { current } = await fixture();
  current.scene.connectors.free = makeConnector({ id: "free", name: "Free", scopeId: null, start: { kind: "point", x: -300, y: -100 }, end: { kind: "point", x: -100, y: -100 }, stroke: { color: "#00ff00", width: 4, dash: "solid" } });
  current.scene.connectors.mixed = makeConnector({ id: "mixed", name: "Mixed", scopeId: null, start: { kind: "magnet", nodeId: "other", magnet: "east" }, end: { kind: "point", x: 1800, y: 800 } });
  const selection = selectionRenderDocument(current);
  expect(Object.keys(selection.document.scene.connectors)).toEqual(["free", "mixed"]);
  expect(selection.bounds.x).toBeLessThan(-300);
  expect(selection.bounds.x + selection.bounds.width).toBeGreaterThan(1800);
  expect(Object.keys(selectionRenderDocument(current, ["other"]).document.scene.connectors)).toEqual([]);
  current.scene.nodes = {}; current.scene.rootIds = []; delete current.scene.connectors.mixed;
  const rendered = await renderInspection(current, {});
  const pixels = await sharp(rendered.png).removeAlpha().raw().toBuffer();
  expect(Array.from({ length: pixels.length / 3 }, (_, index) => [...pixels.subarray(index * 3, index * 3 + 3)]).some(([r, g, b]) => r < 50 && g > 200 && b < 50)).toBe(true);
});
it("renders the fixed application-owned reference asset but never arbitrary local resources", async () => {
  const { current } = await fixture();
  current.scene.nodes.text.type = "Image";
  current.scene.nodes.text.content = { src: "/kannstoperi-reference.svg" };
  expect((await renderInspection(current, { frameId: "frame" })).png.length).toBeGreaterThan(1000);
  current.scene.nodes.text.content = { src: "/unknown-reference.svg" };
  await expect(renderInspection(current, { frameId: "frame" })).rejects.toThrow();
});
it("uses the identical canonical text pixels for a world-region crop and frame inspection", async () => {
  const { current } = await fixture();
  const full = await renderInspection(current, { frameId: "frame" });
  const region = await renderInspection(current, { rect: { x: 125, y: 235, width: 200, height: 40 } });
  const expected = await sharp(full.png).extract({ left: 25, top: 35, width: 200, height: 40 }).raw().toBuffer();
  expect(await sharp(region.png).raw().toBuffer()).toEqual(expected);
  expect(region.bounds).toEqual({ x: 125, y: 235, width: 200, height: 40 });
});
