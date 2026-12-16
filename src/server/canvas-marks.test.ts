import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import type { CanvasMarkState } from "../shared/canvas-marks.js";
import { canvasMarks, CanvasMarks } from "./canvas-marks.js";
import { createHttpApp, stopServer } from "./http.js";
import { prepareExportSvg, renderFrameSvg } from "./export.js";
import { DocumentStore } from "./store.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "canvas-marks-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new DocumentStore(directory); await store.init(false);
  const created = await store.create("Graphical dialogue control");
  const document = await store.apply(created.id, [
    { kind: "create", node: { id: "frame", name: "Red frame", type: "Frame", x: 100, y: 200, width: 400, height: 300, style: { fill: "#ff0000", radius: 0 } } },
    { kind: "create", parentId: "frame", node: { id: "blue", name: "Blue inset", type: "Shape", x: 30, y: 30, width: 40, height: 40, style: { fill: "#0000ff", radius: 0 } } },
    { kind: "create", parentId: "frame", node: { id: "text", name: "Text", type: "Text", x: 200, y: 100, width: 180, height: 35, content: { text: "Canonical marked text" } } },
    { kind: "create", node: { id: "outside", name: "Outside", type: "Shape", x: 1000, y: 1000, width: 10, height: 10 } },
  ], "Prepare controls", created.revision);
  const owner = canvasMarks(store);
  return { directory, store, document, owner };
}

async function httpFixture() {
  const value = await fixture();
  const runtime = await createHttpApp(value.store);
  const server = createServer(runtime.app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test address");
  const url = `http://127.0.0.1:${address.port}`;
  const client = new Client({ name: "graphical-dialogue-proof", version: "1.0.0" });
  cleanups.push(async () => { await runtime.close(); await stopServer(server); });
  cleanups.push(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
  const request = (route: string, method = "GET", body?: unknown) => fetch(`${url}${route}`, {
    method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { ...value, url, client, request };
}

const rect = { x: 110, y: 210, width: 120, height: 100 };

// Permanent effect-level contract: real HTTP mark -> real MCP image -> point-back
// and stale-read chain. Retire only if the graphical review capability is removed.
it("captures exact world pixels via HTTP, supplies the immutable MCP reference and preserves source/export/undo", async () => {
  const { store, document, directory, client, request } = await httpFixture();
  const route = `/api/documents/${document.id}/marks`;
  const sourceBefore = await readFile(path.join(directory, `${document.id}.json`));
  const exportBefore = await prepareExportSvg(renderFrameSvg(document, document.scene.nodes.frame, 100, 75));
  const bundleBefore = await store.exportBundle(document.id);
  expect(await (await request(route)).json()).toEqual({ documentId: document.id, documentRevision: document.revision, version: 0, marks: [] });
  const response = await request(route, "PUT", { expectedVersion: 0, expectedDocumentRevision: document.revision, rect });
  expect(response.status).toBe(200);
  const state = await response.json() as CanvasMarkState;
  expect(state).toMatchObject({ version: 1, documentRevision: document.revision });
  expect(state.marks).toHaveLength(1);
  expect(state.marks[0]).toMatchObject({ actor: "ui", rect, documentRevision: document.revision, nodeIds: ["frame", "blue"] });
  expect(JSON.stringify(state)).not.toContain("dataBase64");
  const read = await client.callTool({ name: "read_canvas_context", arguments: {} });
  expect(read.isError).not.toBe(true);
  expect(read.structuredContent).toMatchObject({ documentId: document.id, version: 1, stale: false, mark: state.marks[0], image: { width: 120, height: 100, documentRevision: document.revision } });
  const captured = (read.content as Array<{ type: string; data?: string }>).find((item) => item.type === "image")!.data!;
  const bytes = Buffer.from(captured, "base64");
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(state.marks[0].imageSha256);
  const pixels = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  expect(pixels.info).toMatchObject({ width: 120, height: 100 });
  const pixel = (x: number, y: number) => [...pixels.data.subarray((y * 120 + x) * 3, (y * 120 + x) * 3 + 3)];
  expect(pixel(1, 1)).toEqual([255, 0, 0]);
  expect(pixel(30, 30)).toEqual([0, 0, 255]);
  expect(pixel(100, 90)).toEqual([255, 0, 0]);

  const pointBack = await client.callTool({ name: "set_canvas_mark", arguments: {
    documentId: document.id, expectedVersion: 1, expectedDocumentRevision: document.revision,
    rect: { x: 130, y: 230, width: 40, height: 40 },
  } });
  expect(pointBack.isError).not.toBe(true);
  const paired = pointBack.structuredContent as unknown as CanvasMarkState;
  expect(paired.marks).toHaveLength(2);
  expect(paired.marks.find((mark) => mark.actor === "ui")).toEqual(state.marks[0]);
  const humanAgain = await client.callTool({ name: "read_canvas_context", arguments: {} });
  expect(humanAgain.structuredContent).toMatchObject({ mark: { id: state.marks[0].id, actor: "ui" } });
  expect((humanAgain.content as Array<{ type: string; data?: string }>).find((item) => item.type === "image")!.data).toBe(captured);
  expect(await readFile(path.join(directory, `${document.id}.json`))).toEqual(sourceBefore);
  const unchanged = await store.read(document.id);
  expect(unchanged).toEqual(document);
  expect(await prepareExportSvg(renderFrameSvg(unchanged, unchanged.scene.nodes.frame, 100, 75))).toBe(exportBefore);
  expect(await store.exportBundle(document.id)).toEqual(bundleBefore);
  expect((await readdir(directory)).sort()).toEqual([`${document.id}.json`, "index", "review-marks"].sort());

  const edited = await store.apply(document.id, [{ kind: "delete", ids: ["blue"] }], "Remove marked node", document.revision);
  const stale = await client.callTool({ name: "read_canvas_context", arguments: {} });
  expect(stale.structuredContent).toMatchObject({ currentDocumentRevision: edited.revision, stale: true, mark: { documentRevision: document.revision }, missingCapturedNodeIds: ["blue"] });
  expect((stale.content as Array<{ type: string; data?: string }>).find((item) => item.type === "image")!.data).toBe(captured);
  const sidecarBeforeRejection = await readFile(path.join(directory, "review-marks", `${document.id}.json`));
  expect((await request(route, "PUT", { expectedVersion: 2, expectedDocumentRevision: document.revision, rect })).status).toBe(409);
  expect(await readFile(path.join(directory, "review-marks", `${document.id}.json`))).toEqual(sidecarBeforeRejection);
  const clearReply = await client.callTool({ name: "clear_canvas_mark", arguments: {
    documentId: document.id, expectedVersion: 2, markId: paired.marks.find((mark) => mark.actor === "mcp")!.id,
  } });
  expect(clearReply.isError).not.toBe(true);
  expect(clearReply.structuredContent).toMatchObject({ version: 3, documentRevision: edited.revision, marks: [state.marks[0]] });
  expect(await (await request(route, "DELETE", { expectedVersion: 3, markId: state.marks[0].id })).json()).toMatchObject({ version: 4, marks: [] });
  const empty = await client.callTool({ name: "read_canvas_context", arguments: {} });
  expect(empty.structuredContent).toMatchObject({ mark: null, image: null, nodes: [] });
  expect((empty.content as Array<{ type: string }>).some((item) => item.type === "image")).toBe(false);
});

// Permanent lifecycle/seam evidence: isolation, CAS, replacement, clear tombstone,
// and restart are not inferred from a successful initial render.
it("isolates documents and actors, replaces exactly one mark, and preserves clear-version tombstones across restart", async () => {
  const { owner, store, document, directory } = await fixture();
  const other = await store.create("Second document");
  const first = await owner.set(document.id, { expectedVersion: 0, expectedDocumentRevision: document.revision, rect }, "ui");
  const second = await owner.set(other.id, { expectedVersion: 0, expectedDocumentRevision: other.revision, rect: { x: -10, y: -20, width: 5, height: 6 } }, "ui");
  expect((await owner.context()).documentId).toBe(other.id);
  const agent = await owner.set(document.id, { expectedVersion: 1, expectedDocumentRevision: document.revision, rect }, "mcp");
  expect((await owner.context()).documentId).toBe(other.id);
  expect((await owner.context({ documentId: document.id })).mark?.id).toBe(first.marks[0].id);
  const replaced = await owner.set(document.id, { expectedVersion: 2, expectedDocumentRevision: document.revision, rect: { ...rect, width: 50 } }, "ui");
  expect(replaced.version).toBe(3); expect(replaced.marks).toHaveLength(2);
  expect(replaced.marks.find((mark) => mark.actor === "mcp")).toEqual(agent.marks.find((mark) => mark.actor === "mcp"));
  expect(replaced.marks.some((mark) => mark.id === first.marks[0].id)).toBe(false);
  await expect(owner.clear(document.id, { expectedVersion: 3, markId: second.marks[0].id })).rejects.toThrow("Revision conflict");
  await expect(owner.clear(document.id, { expectedVersion: 2, markId: replaced.marks[0].id })).rejects.toThrow("Revision conflict");
  await expect(owner.clear(document.id, { expectedVersion: 3, markId: first.marks[0].id })).rejects.toThrow("Revision conflict");
  expect(await owner.read(other.id)).toEqual(second);
  expect(await owner.read(document.id)).toEqual(replaced);

  const restartedStore = new DocumentStore(directory); await restartedStore.init(false);
  const restarted = new CanvasMarks(restartedStore);
  expect(await restarted.read(document.id)).toEqual(replaced);
  const explicitAgent = await restarted.context({ markId: agent.marks.find((mark) => mark.actor === "mcp")!.id });
  expect(explicitAgent.mark?.actor).toBe("mcp"); expect("png" in explicitAgent).toBe(true);
  const noImage = await restarted.context({ documentId: document.id, includeImage: false });
  expect("png" in noImage).toBe(false);
  let cleared = await restarted.clear(document.id, { expectedVersion: 3, markId: replaced.marks[0].id });
  cleared = await restarted.clear(document.id, { expectedVersion: 4, markId: cleared.marks[0].id });
  expect(cleared).toMatchObject({ version: 5, marks: [] });
  const afterRestart = new CanvasMarks(new DocumentStore(directory));
  expect(await afterRestart.read(document.id)).toEqual(cleared);
  expect(await afterRestart.context({ documentId: document.id })).toMatchObject({ mark: null, version: 5, image: null, nodes: [] });
  expect((await afterRestart.context()).mark?.id).toBe(second.marks[0].id);
  await expect(afterRestart.set(document.id, { expectedVersion: 0, expectedDocumentRevision: document.revision, rect }, "ui")).rejects.toThrow("Revision conflict");
});

it("serializes concurrent mark CAS, rejects invalid inputs without writes, and detects a scene edit during capture", async () => {
  const { owner, store, document, directory } = await fixture();
  expect(await owner.context()).toMatchObject({ documentId: null, mark: null, image: null, nodes: [] });
  for (const invalid of [{ ...rect, width: 0 }, { ...rect, x: Infinity }, { ...rect, height: 100_001 }])
    expect(() => owner.set(document.id, { expectedVersion: 0, expectedDocumentRevision: document.revision, rect: invalid }, "ui")).toThrow();
  expect((await readdir(directory)).includes("review-marks")).toBe(false);
  const read = store.read.bind(store);
  vi.spyOn(store, "read").mockImplementationOnce(async (id) => {
    const snapshot = await read(id);
    await store.apply(id, [{ kind: "update", id: "frame", patch: { name: "Changed during snapshot" } }], "Concurrent scene edit", snapshot.revision);
    return snapshot;
  });
  await expect(owner.set(document.id, { expectedVersion: 0, expectedDocumentRevision: document.revision, rect }, "ui")).rejects.toThrow("while capturing");
  expect(await owner.read(document.id)).toMatchObject({ version: 0, marks: [] });
  expect((await readdir(directory)).includes("review-marks")).toBe(false);
  const current = await store.read(document.id);
  const outcomes = await Promise.allSettled([
    owner.set(document.id, { expectedVersion: 0, expectedDocumentRevision: current.revision, rect }, "ui"),
    owner.set(document.id, { expectedVersion: 0, expectedDocumentRevision: current.revision, rect }, "mcp"),
  ]);
  expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(await owner.read(document.id)).toMatchObject({ version: 1, marks: [expect.anything()] });
  expect((await readdir(path.join(directory, "review-marks")))).toEqual([`${document.id}.json`]);
});

it("streams ready and exact metadata events and closes its subscription when the reader disconnects", async () => {
  const { owner, document, url, request } = await httpFixture();
  const abort = new AbortController();
  cleanups.push(async () => { abort.abort(); });
  const response = await fetch(`${url}/api/marks/events?documentId=${document.id}`, { signal: abort.signal });
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: ready");
  expect(owner.events.listenerCount("mark")).toBe(1);
  const state = await (await request(`/api/documents/${document.id}/marks`, "PUT", { expectedVersion: 0, expectedDocumentRevision: document.revision, rect })).json() as CanvasMarkState;
  const event = new TextDecoder().decode((await reader.read()).value);
  expect(event).toContain(`event: mark\ndata: ${JSON.stringify(state)}`);
  expect(event).not.toContain("dataBase64");
  await reader.cancel(); abort.abort();
  await vi.waitFor(() => expect(owner.events.listenerCount("mark")).toBe(0));
});

it("bounds capture dimensions and canonical node context without silently claiming complete node coverage", async () => {
  const { owner, store, document } = await fixture();
  const populated = await store.apply(document.id, Array.from({ length: 205 }, (_, index) => ({
    kind: "create" as const, parentId: "frame", node: { id: `detail-${index}`, name: `Detail ${index}`, type: "Shape" as const, x: 12, y: 12, width: 2, height: 2 },
  })), "Context limit control", document.revision);
  const largeRect = { x: 100, y: 200, width: 10_000, height: 5_000 };
  const state = await owner.set(document.id, { expectedVersion: 0, expectedDocumentRevision: populated.revision, rect: largeRect }, "ui");
  expect(state.marks[0].nodeIds).toHaveLength(200);
  const context = await owner.context({ documentId: document.id, includeImage: false });
  expect(context.nodes).toHaveLength(200);
  expect(context).toMatchObject({ totalIntersectingNodes: 209, nodeContextTruncated: true, image: { width: 1600, height: 800, capturedNodeCount: 209 } });
  expect("png" in context).toBe(false);
});
