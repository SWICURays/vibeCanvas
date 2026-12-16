import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { makeNode, type CaptureImport } from "../shared/types.js";
import { captureSourceFromImport } from "./captures.js";
import { DocumentStore } from "./store.js";
import { createHttpApp, stopServer, type HttpRuntime } from "./http.js";
import { assertPassiveSvg, embeddedRasterImage } from "./passive-svg.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const action of cleanup.splice(0).reverse()) await action(); });

async function candidate() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "canvas-runtime-boundary-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const store = new DocumentStore(directory);
  await store.init(false);
  return { store, directory };
}

async function serve(store: DocumentStore) {
  const runtime: HttpRuntime = await createHttpApp(store);
  const server: Server = createServer(runtime.app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(async () => { await runtime.close(); await stopServer(server); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  return `http://127.0.0.1:${address.port}`;
}

async function realisticCapture(): Promise<CaptureImport> {
  const raw = Buffer.alloc(384 * 384 * 3);
  let seed = 7123;
  for (let i = 0; i < raw.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; raw[i] = seed >>> 24; }
  const image = await sharp(raw, { raw: { width: 384, height: 384, channels: 3 } }).png().toBuffer();
  expect(image.length).toBeGreaterThan(100_000);
  return { id: "large-capture", name: "Normal camera crop", width: 384, height: 384,
    original: { mediaType: "image/png", dataBase64: image.toString("base64") } };
}

describe("runtime boundary regressions (contract-lived)", () => {
  it("imports realistic bytes over HTTP and MCP, rejects bad content before mutation, and returns bounded current reads", async () => {
    const { store } = await candidate();
    const document = await store.create("Large image owner");
    const origin = await serve(store);
    const source = await realisticCapture();
    const post = (route: string, body: unknown) => fetch(`${origin}${route}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const imported = await post(`/api/documents/${document.id}/capture-sources/import`, { source, expectedRevision: 1 });
    expect(imported.status).toBe(201);
    const view = (await imported.json()).document;
    expect(view.revision).toBe(2);
    expect(view.undo[0]).not.toHaveProperty("scene");
    expect(view.scene.captureSources[source.id].original.dataBase64).toBe(source.original.dataBase64);
    const bad = await post(`/api/documents/${document.id}/capture-sources/import`, {
      source: { ...source, id: "false-size", width: 9000 }, expectedRevision: 2,
    });
    expect(bad.status).toBe(400);
    expect((await store.read(document.id)).revision).toBe(2);

    const client = new Client({ name: "runtime-boundary", version: "1" });
    cleanup.push(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
    const mcpImport = await client.callTool({ name: "import_capture_source", arguments: {
      documentId: document.id, expectedRevision: 2, source: { ...source, id: "second-placement" },
    } });
    expect(mcpImport.isError).not.toBe(true);
    const opened = await client.callTool({ name: "open_document", arguments: { documentId: document.id } });
    expect(JSON.stringify(opened).length).toBeLessThan(12_000);
    expect(JSON.stringify(opened)).not.toContain(source.original.dataBase64);
    const visual = await client.callTool({ name: "view_capture_source", arguments: { documentId: document.id, sourceId: source.id } });
    expect(visual.content).toContainEqual(expect.objectContaining({ type: "image", data: source.original.dataBase64 }));
    const oversized = await post(`/api/documents`, { name: "No mutation", padding: "x".repeat(25 * 1024 * 1024) });
    expect(oversized.status).toBe(413);
    expect((await store.list()).length).toBe(1);
  });

  // Real fsync-backed history and migration exercise correctness, not a five-second latency budget.
  it("stores one immutable blob across history and restarts, normalizes direct operation metadata and migrates inline history", async () => {
    const { store, directory } = await candidate();
    const document = await store.create("History scale");
    const source = await captureSourceFromImport(await realisticCapture());
    const submitted = { ...source, original: { ...source.original, byteLength: 1 } };
    let changed = await store.apply(document.id, [
      { kind: "upsertCaptureSource", source: submitted },
      { kind: "create", node: makeNode({ id: "box", name: "Box", type: "Shape" }) },
    ]);
    expect(changed.scene.captureSources[source.id].original.byteLength).toBe(source.original.byteLength);
    for (let i = 0; i < 30; i++) changed = await store.apply(document.id, [{ kind: "move", ids: ["box"], dx: 1, dy: 0 }]);
    const files = await readdir(path.join(directory, "assets"));
    expect(files).toEqual([source.original.sha256]);
    expect((await stat(path.join(directory, `${document.id}.json`))).size).toBeLessThan(100_000);
    expect((await stat(path.join(directory, "assets", files[0]))).size).toBe(source.original.byteLength);
    const restarted = new DocumentStore(directory);
    const view = await restarted.readView(document.id);
    expect(JSON.stringify(view).length).toBeLessThan(source.original.dataBase64.length + 20_000);
    expect(view.undo).toHaveLength(31);
    expect(view.undo[0]).not.toHaveProperty("scene");
    const undone = await restarted.history(document.id, "undo", view.revision);
    expect(undone.scene.nodes.box.x).toBe(29);
    expect(undone.scene.captureSources[source.id].original.dataBase64).toBe(source.original.dataBase64);
    const redone = await restarted.history(document.id, "redo", undone.revision);
    expect(redone.scene.nodes.box.x).toBe(30);

    // Existing schema-five inline documents retain their entire historical state.
    const inline = { ...redone, id: "inline-legacy" };
    await writeFile(path.join(directory, "inline-legacy.json"), JSON.stringify(inline));
    expect(await restarted.read("inline-legacy")).toEqual(inline);
    const migrated = JSON.parse(await readFile(path.join(directory, "inline-legacy.json"), "utf8"));
    expect(migrated._assetStorage).toBe(1);
    expect(migrated.undo.at(-1).scene.captureSources[source.id].original.dataBase64).toEqual({ assetSha256: source.original.sha256, encoding: "base64" });
    const bytes = await readFile(path.join(directory, "assets", source.original.sha256));
    await writeFile(path.join(directory, "assets", source.original.sha256), bytes.subarray(0, 20));
    await expect(new DocumentStore(directory).read(document.id)).rejects.toThrow("integrity check failed");
    // Summary reads do not open image blobs; corruption is surfaced when opening content.
    expect(await restarted.list()).toHaveLength(2);
  }, 15_000);

  it("permits local SVG fragments and embedded raster, but never filesystem, network or entity-encoded resources", async () => {
    const image = (await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toBuffer()).toString("base64");
    const valid = `<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><image href="data:image/png;base64,${image}"/></svg>`;
    expect(() => assertPassiveSvg(valid)).not.toThrow();
    expect(embeddedRasterImage(`data:image/png;base64,${image}`).toString("base64")).toBe(image);
    const reference = await readFile(new URL("../../public/kannstoperi-reference.svg", import.meta.url));
    const importedReference = await captureSourceFromImport({ id: "real-reference", name: "Kannstöperi", width: 660, height: 888,
      original: { mediaType: "image/svg+xml", dataBase64: reference.toString("base64") },
    });
    expect(importedReference.original.byteLength).toBe(reference.length);
    for (const href of ["/private/owned-fixture.png", "relative.png", "file:///tmp/fixture.png", "https://example.test/image.png", "&#47;tmp&#47;fixture.png", "data:image/svg+xml;base64,PHN2Zy8+"]) {
      expect(() => assertPassiveSvg(`<svg><image href="${href}"/></svg>`)).toThrow();
      expect(() => embeddedRasterImage(href)).toThrow();
      await expect(captureSourceFromImport({ id: "hostile", name: "Must reject", width: 1, height: 1,
        original: { mediaType: "image/svg+xml", dataBase64: Buffer.from(`<svg><image href="${href}"/></svg>`).toString("base64") },
      })).rejects.toThrow();
    }
    for (const svg of ['<svg><rect></svg>', '<svg><animate attributeName="href" to="file:///tmp/a"/></svg>', '<svg><style>rect { fill: url(relative.png) }</style></svg>', '<svg><rect style="fill:u\\72l(file:///tmp/a)"/></svg>']) {
      expect(() => assertPassiveSvg(svg)).toThrow();
    }
  });
});
