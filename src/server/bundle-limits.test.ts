import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, expect, it, vi } from "vitest";

// Exercise the actual transport/store/assets owner at its boundary without a
// 128 MiB fixture. Only the byte ceiling changes; persistence/validation are real.
vi.mock("../shared/workspace.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../shared/workspace.js")>(),
  MAX_CANVAS_BUNDLE_BYTES: 4096,
}));
import { MAX_CANVAS_BUNDLE_BYTES, type CanvasBundle } from "../shared/workspace.js";
import { DocumentStore } from "./store.js";
import { createHttpApp, stopServer } from "./http.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const action of cleanup.splice(0).reverse()) await action(); });

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "canvas-bundle-limit-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const store = new DocumentStore(directory); await store.init(false);
  const runtime = await createHttpApp(store);
  const server: Server = createServer(runtime.app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(async () => { await runtime.close(); await stopServer(server); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  const origin = `http://127.0.0.1:${address.port}`;
  const request = (route: string, body?: unknown) => fetch(`${origin}${route}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { directory, store, request };
}

it("refuses oversized export/import/backup before publication or metadata change", async () => {
  const { store, directory, request } = await fixture();
  const created = await store.create("Oversized metadata control");
  const document = await store.apply(created.id, [{ kind: "create", node: { id: "text", name: "Long copy", type: "Text", content: { text: "x".repeat(MAX_CANVAS_BUNDLE_BYTES) } } }]);
  const before = await readFile(path.join(directory, `${document.id}.json`));
  const files = await readdir(directory);
  const base = `/api/documents/${document.id}`;
  for (const response of [await request(`${base}/bundle`), await request(`${base}/backup`, { expectedRevision: document.revision })]) {
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("portable size limit");
  }
  expect(await store.listBackups(document.id)).toEqual([]);
  expect(await readdir(directory)).toEqual(files);
  expect(await readFile(path.join(directory, `${document.id}.json`))).toEqual(before);

  const bundle: CanvasBundle = { format: "vibe-canvas", version: 1, document: JSON.parse(before.toString()), assets: {} };
  await expect(store.importBundle(bundle)).rejects.toThrow("portable size limit");
  expect(await store.list()).toHaveLength(1);
  expect(await readFile(path.join(directory, `${document.id}.json`))).toEqual(before);
});

it("reopens exact-limit files through the HTTP envelope and blocks one byte over", async () => {
  const { store, request } = await fixture();
  const created = await store.create("Exact limit control");
  const document = await store.apply(created.id, [{ kind: "create", node: { id: "text", name: "Copy", type: "Text", content: { text: "" } } }]);
  const bundle = await store.exportBundle(document.id);
  const packed = bundle.document as typeof document;
  const available = MAX_CANVAS_BUNDLE_BYTES - Buffer.byteLength(JSON.stringify(bundle));
  expect(available).toBeGreaterThan(0);
  packed.scene.nodes.text.content.text = "x".repeat(available);
  expect(Buffer.byteLength(JSON.stringify(bundle))).toBe(MAX_CANVAS_BUNDLE_BYTES);
  const imported = await request("/api/documents/import", { bundle });
  expect(imported.status).toBe(201);
  const importedId = (await imported.json()).document.id;
  expect((await store.read(importedId)).scene.nodes.text.content.text).toBe("x".repeat(available));
  // This request is below the HTTP envelope ceiling: rejection comes from the
  // same portable-content bound used by export/backup, not body-parser.
  packed.scene.nodes.text.content.text += "x";
  const rejected = await request("/api/documents/import", { bundle });
  expect(rejected.status).toBe(400);
  expect((await rejected.json()).error).toContain("portable size limit");
  expect(await store.list()).toHaveLength(2);
});
