import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it } from "vitest";
import { makeNode } from "../shared/types.js";
import type { LibrarySnapshot } from "../shared/workspace.js";
import { createHttpApp, stopServer } from "./http.js";
import { DocumentStore } from "./store.js";

// Regression guard for the shared HTTP/MCP library boundary. Retire when scene
// references no longer cross this boundary, not when identifier spelling changes.
it("preserves canonical scene identifiers across graph templates and tokens without relaxing storage identities", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "canvas-scene-identifiers-"));
  const store = new DocumentStore(directory);
  await store.init(false);
  const runtime = await createHttpApp(store);
  const server = createServer(runtime.app);
  const client = new Client({ name: "scene-identifier-proof", version: "1" });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener");
    const origin = `http://127.0.0.1:${address.port}`;
    const request = (route: string, body: unknown, method = "POST") => fetch(`${origin}${route}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
    let document = await store.create("Graph template owner");
    const imported = await request(`/api/documents/${document.id}/workbench`, { expectedRevision: document.revision, action: { kind: "import-graph", frameId: "graph", format: "mermaid", source: 'flowchart TB\nA["Input"]\nB{"Ready"}\nA --> B' } });
    expect(imported.status).toBe(200);
    document = await store.read(document.id);
    expect(document.scene.nodes["graph:A"].content.text).toBe("Input");
    expect(document.scene.connectors["graph:edge-1"].start).toMatchObject({ nodeId: "graph:A" });
    document = await store.apply(document.id, [{ kind: "create", node: makeNode({ id: "target:lane", name: "Target lane", type: "Frame", width: 1000, height: 700 }) }]);
    const selection = { documentId: document.id, expectedRevision: document.revision, selectedIds: ["graph:A", "graph:B"], selectedConnectorIds: ["graph:edge-1"] };
    const saved = await request("/api/library", { kind: "template", name: "Imported graph fragment", expectedLibraryRevision: 0, ...selection });
    expect(saved.status).toBe(201);
    let library = await saved.json() as LibrarySnapshot;
    const template = library.items[0];
    const updated = await client.callTool({ name: "change_library_item", arguments: { action: "update", itemId: template.id, changes: { expectedLibraryRevision: library.revision, ...selection } } });
    expect(updated.isError).not.toBe(true);
    library = await store.listLibrary();
    expect(library.items[0].version).toBe(2);
    const inserted = await request(`/api/documents/${document.id}/library/${template.id}/instantiate`, { expectedRevision: document.revision, parentId: "target:lane", x: 20, y: 30 });
    expect(inserted.status).toBe(200);
    const copied = await inserted.json() as { selectedIds: string[]; selectedConnectorIds: string[] };
    document = await store.read(document.id);
    expect(copied.selectedIds).toHaveLength(2);
    for (const nodeId of copied.selectedIds) expect(document.scene.nodes[nodeId].parentId).toBe("target:lane");
    expect(copied.selectedConnectorIds).toHaveLength(1);
    const connector = document.scene.connectors[copied.selectedConnectorIds[0]];
    expect(connector.scopeId).toBe("target:lane");
    expect(connector.start.kind === "magnet" && copied.selectedIds.includes(connector.start.nodeId)).toBe(true);
    const tokenSaved = await client.callTool({ name: "save_library_item", arguments: { item: { kind: "token", name: "Graph accent", style: { fill: "#42aabb" }, expectedLibraryRevision: library.revision } } });
    expect(tokenSaved.isError).not.toBe(true);
    library = await store.listLibrary();
    const token = library.items.find((item) => item.kind === "token")!;
    const tokenApplied = await client.callTool({ name: "apply_library_item", arguments: { documentId: document.id, itemId: token.id, expectedRevision: document.revision, selectedIds: ["graph:A"] } });
    expect(tokenApplied.isError).not.toBe(true);
    document = await store.read(document.id);
    expect(document.scene.nodes["graph:A"].style.fill).toBe("#42aabb");
    library = await store.listLibrary();

    // Invalid scene references still reject at ingress, and document/library
    // identifiers remain storage-safe. Every rejected request must be inert.
    const valid = { kind: "template", name: "Rejected copy", expectedLibraryRevision: library.revision, ...selection, expectedRevision: document.revision };
    for (const invalid of [{ selectedIds: [""] }, { selectedIds: ["x".repeat(161)] }, { selectedIds: [42] }, { selectedConnectorIds: [""] }, { documentId: "../outside" }]) {
      expect((await request("/api/library", { ...valid, ...invalid })).status).toBe(400);
    }
    expect((await request(`/api/library/${template.id}`, { expectedLibraryRevision: library.revision, ...selection, expectedRevision: document.revision, selectedConnectorIds: [""] }, "PATCH")).status).toBe(400);
    expect((await request(`/api/documents/${document.id}/library/${template.id}/instantiate`, { expectedRevision: document.revision, parentId: "" })).status).toBe(400);
    expect((await request(`/api/documents/${document.id}/library/library:invalid/instantiate`, { expectedRevision: document.revision })).status).toBe(400);
    const rejectedMcp = await client.callTool({ name: "apply_library_item", arguments: { documentId: document.id, itemId: token.id, expectedRevision: document.revision, selectedIds: [""] } });
    expect(rejectedMcp.isError).toBe(true);
    expect(await store.listLibrary()).toEqual(library);
    expect(await store.read(document.id)).toEqual(document);
  } finally {
    await client.close();
    await runtime.close();
    await stopServer(server);
    await rm(directory, { recursive: true, force: true });
  }
});
