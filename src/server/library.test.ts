import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, expect, it } from "vitest";
import { makeNode } from "../shared/types.js";
import type { LibrarySnapshot } from "../shared/workspace.js";
import { captureSourceFromImport } from "./captures.js";
import { DocumentStore } from "./store.js";
import { createHttpApp, stopServer } from "./http.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const action of cleanup.splice(0).reverse()) await action(); });

it("reuses frozen template dependencies and explicit versioned tokens through HTTP/MCP with undo-safe provenance", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "canvas-library-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const store = new DocumentStore(directory); await store.init(false);
  const runtime = await createHttpApp(store); const server = createServer(runtime.app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(async () => { await runtime.close(); await stopServer(server); });
  const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing listener");
  const origin = `http://127.0.0.1:${address.port}`;
  const request = (route: string, body?: unknown, method = "POST") => fetch(`${origin}${route}`, body === undefined ? {} : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const client = new Client({ name: "library-proof", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`))); cleanup.push(() => client.close());
  let sourceDocument = await store.create("Template author");
  const png = (await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer()).toString("base64");
  const capture = await captureSourceFromImport({ id: "evidence", name: "Retained source", width: 2, height: 2, original: { mediaType: "image/png", dataBase64: png } });
  sourceDocument = await store.apply(sourceDocument.id, [
    { kind: "upsertCaptureSource", source: capture },
    { kind: "create", node: makeNode({ id: "master", name: "Card master", type: "Component", componentFamily: "family", componentVariant: "base" }) },
    { kind: "create", parentId: "master", node: makeNode({ id: "copy", name: "Copy", type: "Text", content: { text: "Frozen definition" } }) },
    { kind: "create", parentId: "master", node: makeNode({ id: "image", name: "Image", type: "Image", captureSourceId: capture.id, captureRole: "reference" }) },
    { kind: "upsertComponentFamily", family: { id: "family", name: "Cards", variants: ["master"], properties: {} } },
    { kind: "create", node: makeNode({ id: "instance", name: "Card", type: "Instance", componentSourceId: "master", componentFamily: "family", x: 300, y: 100 }) },
    { kind: "create", node: makeNode({ id: "note", name: "Review", type: "Text", content: { text: "Check card" }, review: { kind: "comment", status: "open", targetNodeId: "instance" } }) },
  ]);
  const saved = await request("/api/library", { kind: "template", name: "Research card", documentId: sourceDocument.id, expectedRevision: sourceDocument.revision, selectedIds: ["instance", "note"], expectedLibraryRevision: 0 });
  expect(saved.status).toBe(201);
  let library = await saved.json() as LibrarySnapshot;
  const template = library.items[0];
  expect(template.kind).toBe("template"); expect(template).not.toHaveProperty("payload");
  sourceDocument = await store.apply(sourceDocument.id, [{ kind: "update", id: "copy", patch: { content: { text: "Source changed after saving" } } }]);
  const applied = await request(`/api/documents/${sourceDocument.id}/library/${template.id}/instantiate`, { expectedRevision: sourceDocument.revision, x: 500, y: 250 });
  expect(applied.status).toBe(200);
  const result = await applied.json();
  sourceDocument = await store.read(sourceDocument.id);
  const instanceId = result.selectedIds.find((id: string) => sourceDocument.scene.nodes[id].type === "Instance");
  const noteId = result.selectedIds.find((id: string) => sourceDocument.scene.nodes[id].review);
  const instance = sourceDocument.scene.nodes[instanceId];
  expect(instance.componentSourceId).not.toBe("master");
  const master = sourceDocument.scene.nodes[instance.componentSourceId!];
  expect(master.children.some((id) => sourceDocument.scene.nodes[id].content.text === "Frozen definition")).toBe(true);
  expect(sourceDocument.scene.nodes[noteId].review?.targetNodeId).toBe(instanceId);
  expect(instance.libraryBindings?.[template.id]).toBe(1);
  expect(await readdir(path.join(directory, "assets"))).toEqual([capture.original.sha256]);
  const packedLibrary = JSON.parse(await readFile(path.join(directory, "workspace", "library.json"), "utf8"));
  expect(packedLibrary.items[template.id].payload.captureSources.evidence.original.dataBase64).toEqual({ assetSha256: capture.original.sha256, encoding: "base64" });
  const tokenResult = await client.callTool({ name: "save_library_item", arguments: { item: { kind: "token", name: "Accent", style: { fill: "#00aaff", radius: 8 }, expectedLibraryRevision: library.revision } } });
  expect(tokenResult.isError).not.toBe(true); library = tokenResult.structuredContent as unknown as LibrarySnapshot;
  const token = library.items.find((item) => item.kind === "token")!;
  const tokenApplied = await client.callTool({ name: "apply_library_item", arguments: { documentId: sourceDocument.id, itemId: token.id, expectedRevision: sourceDocument.revision, selectedIds: [instanceId] } });
  expect(tokenApplied.isError).not.toBe(true);
  sourceDocument = await store.read(sourceDocument.id);
  expect(sourceDocument.scene.nodes[instanceId].style.fill).toBe("#00aaff");
  const changedToken = await request(`/api/library/${token.id}`, { expectedLibraryRevision: library.revision, style: { fill: "#ff6600", radius: 12 } }, "PATCH");
  expect(changedToken.status).toBe(200); library = await changedToken.json();
  expect(library.items.find((item) => item.id === token.id)?.version).toBe(2);
  expect(library.items.find((item) => item.id === token.id)?.usages[0].version).toBe(1);
  expect((await store.read(sourceDocument.id)).scene.nodes[instanceId].style.fill).toBe("#00aaff");
  const conflict = await request(`/api/library/${token.id}`, { expectedLibraryRevision: 0, name: "Lost update" }, "PATCH");
  expect(conflict.status).toBe(409);
  const refreshed = await store.applyLibraryItem(sourceDocument.id, token.id, { expectedRevision: sourceDocument.revision, selectedIds: [instanceId] });
  expect(refreshed.document.scene.nodes[instanceId].style.fill).toBe("#ff6600");
  expect(refreshed.document.scene.nodes[instanceId].libraryBindings?.[token.id]).toBe(2);
  sourceDocument = await store.history(sourceDocument.id, "undo", refreshed.document.revision);
  expect(sourceDocument.scene.nodes[instanceId].style.fill).toBe("#00aaff"); expect(sourceDocument.scene.nodes[instanceId].libraryBindings?.[token.id]).toBe(1);
  const restarted = new DocumentStore(directory);
  expect((await restarted.listLibrary()).revision).toBe(library.revision);
  const destination = await restarted.create("Different document");
  const inserted = await restarted.applyLibraryItem(destination.id, template.id, { expectedRevision: 1, x: 30, y: 40 });
  expect(inserted.document.scene.captureSources).not.toHaveProperty("evidence");
  expect(Object.values(inserted.document.scene.captureSources)[0].original.dataBase64).toBe(png);
  const deleted = await request(`/api/library/${template.id}`, { expectedLibraryRevision: library.revision }, "DELETE");
  expect(deleted.status).toBe(200);
  expect((await restarted.read(destination.id)).scene).toEqual(inserted.document.scene);
  await expect(restarted.applyLibraryItem(destination.id, template.id, { expectedRevision: inserted.document.revision })).rejects.toThrow("does not exist");
  const afterDelete = (await deleted.json()) as LibrarySnapshot;
  expect((await request("/api/library", { kind: "token", name: "Empty", style: {}, expectedLibraryRevision: afterDelete.revision })).status).toBe(400);
  expect((await restarted.listLibrary()).revision).toBe(afterDelete.revision);
});
