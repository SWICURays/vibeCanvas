import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import sharp from "sharp";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { createHttpApp, stopServer, type HttpRuntime } from "./http.js";
import { sha256 } from "./figures.js";
import { DocumentStore } from "./store.js";

let directory: string | undefined;
let server: Server | undefined;
let runtime: HttpRuntime | undefined;
let client: Client | undefined;

afterEach(async () => {
  await client?.close().catch(() => undefined);
  if (server) await stopServer(server).catch(() => undefined);
  await runtime?.close().catch(() => undefined);
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
  server = undefined;
  runtime = undefined;
  client = undefined;
  delete process.env.AGENT_CANVAS_EXPORT_DIR;
});

describe("MCP HTTP integration", () => {
  // Vector import/export and lifecycle through the public MCP owner. Retain
  // while agents can create SVG-backed nodes independently of the browser.
  it("renders plain SVG and SVG data URLs without losing vectors, including inspection, undo and restart", async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "vibe-canvas-vector-mcp-"));
    process.env.AGENT_CANVAS_EXPORT_DIR = path.join(directory, "exports");
    const store = new DocumentStore(path.join(directory, "documents"));
    await store.init(false);
    runtime = await createHttpApp(store);
    server = createServer(runtime.app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test address");
    client = new Client({ name: "vibe-canvas-vector-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp`)));
    const tools = (await client.listTools()).tools;
    expect(tools.find(tool => tool.name === "create_svg")!.inputSchema.required)
      .toEqual(expect.arrayContaining(["expectedRevision", "svg"]));
    const svgProperties = tools.find(tool => tool.name === "create_svg")!.inputSchema.properties!;
    expect(svgProperties).toMatchObject({ projectId: { type: "string" }, documentId: { type: "string" } });
    expect(svgProperties.pageId).toBeDefined(); // The SDK may reference the identical projectId string schema.
    expect(tools.find(tool => tool.name === "list_fonts")!.annotations?.readOnlyHint).toBe(true);
    const fontCatalogue = await client.callTool({ name: "list_fonts", arguments: { query: "DejaVu" } });
    expect(fontCatalogue.isError).not.toBe(true);
    expect(fontCatalogue.structuredContent).toMatchObject({ fonts: [
      { family: "DejaVu Sans", source: "bundled", weights: [400, 700] },
      { family: "DejaVu Serif", source: "bundled", weights: [400, 700] },
    ], total: 2, hasMore: false });
    const page = await client.callTool({ name: "list_fonts", arguments: { query: "DejaVu", limit: 1, offset: 1 } });
    expect(page.structuredContent).toMatchObject({ fonts: [{ family: "DejaVu Serif" }], total: 2, hasMore: false });
    if (process.platform === "darwin") {
      const avenir = await client.callTool({ name: "list_fonts", arguments: { query: "Avenir Next" } });
      expect(avenir.structuredContent).toMatchObject({ fonts: expect.arrayContaining([expect.objectContaining({ family: "Avenir Next", source: "installed", weights: [275, 400, 500, 600, 700, 900] })]) });
    }
    const created = (await client.callTool({ name: "create_document", arguments: { name: "SVG owner proof" } })).structuredContent as { document: { id: string; revision: number } };
    const documentId = created.document.id;
    const framed = await client.callTool({ name: "apply_operations", arguments: {
      documentId, expectedRevision: created.document.revision, label: "Vector frame",
      operations: [{ kind: "create", node: { id: "vector-frame", name: "Vector proof", type: "Frame", width: 360, height: 100 } }],
    } });
    let revision = (framed.structuredContent as { revision: number }).revision;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><defs><linearGradient id="paint"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs><path d="M0 0H120V80H0Z" fill="url(#paint)"/></svg>';
    const imported = await client.callTool({ name: "create_svg", arguments: {
      documentId, expectedRevision: revision, svg, name: "SVG proof", parentId: "vector-frame", width: 120,
    } });
    expect(imported.isError).not.toBe(true);
    const receipt = imported.structuredContent as { revision: number; nodeId: string; source: { id: string }; vectorSourcePreserved: boolean };
    revision = receipt.revision;
    expect(receipt.vectorSourcePreserved).toBe(true);
    const sourceId = receipt.source.id;
    let persisted = await store.read(documentId);
    expect(persisted.scene.nodes[receipt.nodeId]).toMatchObject({ type: "Image", width: 120, height: 80, captureSourceId: sourceId });
    expect(Buffer.from(persisted.scene.captureSources[sourceId].original.dataBase64, "base64").toString("utf8")).toBe(svg);
    const viewed = await client.callTool({ name: "view_capture_source", arguments: { documentId, sourceId } });
    expect(viewed.isError).not.toBe(true);
    const image = (viewed.content as { type: string; data?: string; mimeType?: string }[]).find(item => item.type === "image")!;
    expect(image.mimeType).toBe("image/png");
    expect(await sharp(Buffer.from(image.data!, "base64")).metadata()).toMatchObject({ format: "png", width: 120, height: 80 });
    expect(viewed.structuredContent).toMatchObject({ inspection: { rasterizedFrom: "image/svg+xml", sourceUnchanged: true } });
    expect((await store.read(documentId)).revision).toBe(revision);
    const undone = await client.callTool({ name: "undo", arguments: { documentId, expectedRevision: revision } });
    revision = (undone.structuredContent as { revision: number }).revision;
    persisted = await store.read(documentId);
    expect(persisted.scene.nodes[receipt.nodeId]).toBeUndefined();
    expect(persisted.scene.captureSources[sourceId]).toBeUndefined();
    const redone = await client.callTool({ name: "redo", arguments: { documentId, expectedRevision: revision } });
    revision = (redone.structuredContent as { revision: number }).revision;
    for (const [index, src] of [
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
      `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
    ].entries()) {
      const reference = await client.callTool({ name: "create_image_reference", arguments: {
        documentId, expectedRevision: revision, src, name: `SVG data URL ${index}`, parentId: "vector-frame", x: 120 * (index + 1), width: 120, height: 80,
      } });
      expect(reference.isError).not.toBe(true);
      revision = (reference.structuredContent as { revision: number }).revision;
      expect(reference.structuredContent).toMatchObject({ vectorSourcePreserved: true, source: { originalMediaType: "image/svg+xml" } });
    }
    for (const [name, input] of [
      ["create_svg", { svg: svg.replace("</svg>", "<script>alert(1)</script></svg>") }],
      ["create_svg", { svg: svg.replace("</svg>", '<image href="file:///tmp/secret.png"/></svg>') }],
      ["create_image_reference", { src: `data:image/svg+xml,${encodeURIComponent(svg.replace("</svg>", '<use href="https://example.com/asset.svg#mark"/></svg>'))}`, width: 120, height: 80 }],
      ["create_image_reference", { src: "data:image/svg+xml,%invalid", width: 120, height: 80 }],
    ] as const) {
      const rejected = await client.callTool({ name, arguments: { documentId, expectedRevision: revision, ...input } });
      expect(rejected.isError).toBe(true);
      expect((await store.read(documentId)).revision).toBe(revision);
    }
    const restarted = new DocumentStore(path.join(directory, "documents"));
    await restarted.init(false);
    persisted = await restarted.read(documentId);
    expect(Object.values(persisted.scene.captureSources)).toHaveLength(3);
    expect(Buffer.from(persisted.scene.captureSources[sourceId].original.dataBase64, "base64").toString("utf8")).toBe(svg);
    const exported = await client.callTool({ name: "export_figure", arguments: { documentId, frameId: "vector-frame", widthMm: 180 } });
    expect(exported.isError).not.toBe(true);
    const files = (exported.structuredContent as { export: { svgPath: string; pdfPath: string } }).export;
    const vector = await readFile(files.svgPath, "utf8");
    expect(vector.match(/<linearGradient\b/g)).toHaveLength(3);
    expect(vector.match(/d="M0 0H120V80H0Z"/g)).toHaveLength(3);
    expect(vector).not.toMatch(/<image\b|data:image\/png/);
    const pdf = (await readFile(files.pdfPath)).toString("latin1");
    expect(pdf.startsWith("%PDF-")).toBe(true);
    expect(pdf).not.toContain("/Subtype /Image");
  });

  // Catalogue regression through the real SDK. Retire only when the schema
  // owner/transport replaces this path with equivalent discovery + call checks.
  it("advertises typed, portable capture operations and enforces exact-four corners on every tool path", async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "agent-canvas-catalog-mcp-"));
    const store = new DocumentStore(path.join(directory, "documents"));
    await store.init(false);
    runtime = await createHttpApp(store);
    server = createServer(runtime.app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test address");
    client = new Client({ name: "agent-canvas-catalog-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp`)));

    const tools = (await client.listTools()).tools;
    const schemaFor = (name: string) => tools.find((tool) => tool.name === name)!.inputSchema;
    for (const name of ["apply_operations", "create_proposal", "import_capture_source"]) {
      const schema = schemaFor(name);
      expect(schema.required).toContain("expectedRevision");
      let exactFourFound = false;
      const inspect = (value: unknown) => {
        if (!value || typeof value !== "object") return;
        const object = value as Record<string, unknown>;
        // Keep homogeneous exact-length arrays portable as object-valued
        // items, without replacing the operation body with untyped JSON.
        expect(Array.isArray(object.items)).toBe(false);
        if (object.minItems === 4 && object.maxItems === 4) {
          exactFourFound = true;
          expect(object.items).toMatchObject({ type: "object", required: ["x", "y"], additionalProperties: false });
        }
        for (const nested of Object.values(object)) inspect(nested);
      };
      inspect(schema);
      expect(exactFourFound).toBe(true);
      if (name !== "import_capture_source") {
        const operations = schema.properties!.operations as { type: string; items: { anyOf: { properties: Record<string, unknown> }[] } };
        expect(operations.type).toBe("array");
        expect(operations.items.anyOf.length).toBeGreaterThan(10);
        expect(operations.items.anyOf[0].properties).toHaveProperty("node");
      }
    }
    expect(schemaFor("set_instance_property").required).toEqual(expect.arrayContaining(["instanceId", "propertyId", "expectedRevision"]));

    const created = (await client.callTool({ name: "create_document", arguments: { name: "Portable schema proof" } })).structuredContent as { document: { id: string; revision: number } };
    const documentId = created.document.id;
    const png = (await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer()).toString("base64");
    const corners = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    const source = {
      id: "portable-capture", name: "Perspective proof",
      original: { mediaType: "image/png", dataBase64: png },
      preview: { mediaType: "image/png", dataBase64: png, width: 1, height: 1 },
      width: 1, height: 1,
      derivation: { originalWidth: 1, originalHeight: 1, operations: [{ kind: "perspective", corners, width: 1, height: 1 }] },
    };
    for (const count of [3, 5]) {
      const invalid = structuredClone(source);
      invalid.derivation.operations[0].corners = count === 3 ? corners.slice(0, 3) : [...corners, corners[0]];
      const rejected = await client.callTool({ name: "import_capture_source", arguments: { documentId, expectedRevision: created.document.revision, source: invalid } });
      expect(rejected.isError).toBe(true);
      expect(JSON.stringify(rejected.content)).toContain("corners");
    }
    expect((await store.readView(documentId)).revision).toBe(created.document.revision);
    const imported = await client.callTool({ name: "import_capture_source", arguments: { documentId, expectedRevision: created.document.revision, source } });
    expect(imported.isError).not.toBe(true);
    const importedRevision = (imported.structuredContent as { revision: number }).revision;
    const persistedSource = (await store.read(documentId)).scene.captureSources[source.id];
    for (const name of ["apply_operations", "create_proposal"]) {
      for (const count of [3, 5]) {
        const invalid = structuredClone(persistedSource);
        invalid.id = `invalid-${count}`;
        const perspective = invalid.derivation!.operations[0];
        if (perspective.kind !== "perspective") throw new Error("Missing perspective fixture");
        const badSource = { ...invalid, derivation: { ...invalid.derivation, operations: [{ ...perspective, corners: count === 3 ? corners.slice(0, 3) : [...corners, corners[0]] }] } };
        const rejected = await client.callTool({ name, arguments: {
          documentId, expectedRevision: importedRevision, ...(name === "apply_operations" ? { label: "Invalid batch" } : { name: "Invalid proposal" }),
          operations: [{ kind: "create", node: { id: "must-not-exist", name: "Atomic negative", type: "Text" } }, { kind: "upsertCaptureSource", source: badSource }],
        } });
        expect(rejected.isError).toBe(true);
        expect(JSON.stringify(rejected.content)).toContain("corners");
      }
    }
    expect((await store.readView(documentId)).revision).toBe(importedRevision);
    expect((await store.read(documentId)).scene.nodes["must-not-exist"]).toBeUndefined();
    const committed = await client.callTool({ name: "apply_operations", arguments: {
      documentId, expectedRevision: importedRevision, label: "Valid atomic batch",
      operations: [{ kind: "create", node: { id: "editable", name: "Typed batch", type: "Text", content: { text: "Before" } } }, { kind: "update", id: "editable", patch: { content: { text: "After" } } }],
    } });
    expect(committed.isError).not.toBe(true);
    expect((await store.read(documentId)).scene.nodes.editable.content.text).toBe("After");
    expect((await store.readView(documentId)).revision).toBe(importedRevision + 1);
    const missingValue = await client.callTool({ name: "set_instance_property", arguments: { documentId, instanceId: "editable", propertyId: "label", expectedRevision: importedRevision + 1 } });
    expect(missingValue.isError).toBe(true);
    expect(JSON.stringify(missingValue.content)).toContain("Provide value or set clear to true");
  });

  it("delivers document, focus and mark changes over the same live workspace stream", async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "agent-canvas-events-mcp-"));
    const store = new DocumentStore(path.join(directory, "documents"));
    await store.init(false);
    runtime = await createHttpApp(store);
    server = createServer(runtime.app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test address");
    const origin = `http://127.0.0.1:${address.port}`;
    client = new Client({ name: "agent-canvas-events-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
    const created = (await client.callTool({ name: "create_document", arguments: { name: "Shared stream proof" } })).structuredContent as { document: { id: string; revision: number } };
    const documentId = created.document.id;
    const controller = new AbortController();
    const response = await fetch(`${origin}/api/events?document=${documentId}`, { signal: controller.signal });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    const nextEvent = async (name: string) => {
      while (true) {
        const boundary = buffered.indexOf("\n\n");
        if (boundary !== -1) {
          const event = buffered.slice(0, boundary);
          buffered = buffered.slice(boundary + 2);
          if (event.startsWith(`event: ${name}\n`)) return JSON.parse(event.split("\ndata: ")[1]);
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error(`Stream ended before ${name}`);
        buffered += decoder.decode(chunk.value, { stream: true });
      }
    };
    try {
      await nextEvent("ready");
      const edited = await client.callTool({ name: "apply_operations", arguments: {
        documentId, expectedRevision: created.document.revision, label: "SSE edit",
        operations: [{ kind: "create", node: { id: "visible", name: "Visible", type: "Text", x: 0, y: 0, width: 100, height: 40, content: { text: "Shared stream" } } }],
      } });
      expect(edited.isError).not.toBe(true);
      const revision = (edited.structuredContent as { revision: number }).revision;
      expect(await nextEvent("document")).toMatchObject({ id: documentId, revision });
      await client.callTool({ name: "focus_canvas", arguments: { documentId, nodeIds: ["visible"] } });
      expect(await nextEvent("focus")).toMatchObject({ documentId, nodeIds: ["visible"], actor: "mcp" });
      const marked = await client.callTool({ name: "set_canvas_mark", arguments: { documentId, expectedVersion: 0, expectedDocumentRevision: revision, rect: { x: 0, y: 0, width: 120, height: 60 } } });
      expect(marked.isError).not.toBe(true);
      expect(await nextEvent("mark")).toMatchObject({ documentId, version: 1, marks: [expect.objectContaining({ documentRevision: revision, actor: "mcp", nodeIds: ["visible"] })] });
      expect((await store.readView(documentId)).revision).toBe(revision);
    } finally {
      controller.abort();
      await reader.cancel().catch(() => undefined);
    }
  });

  it("persists capture evidence, returns exact MCP image content, and writes explicit roles", async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "agent-canvas-capture-mcp-"));
    const store = new DocumentStore(path.join(directory, "documents"));
    await store.init(false);
    runtime = await createHttpApp(store);
    server = createServer(runtime.app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test address");

    client = new Client({ name: "agent-canvas-capture-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${address.port}/mcp`),
      ),
    );
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "import_capture_source",
        "list_capture_sources",
        "view_capture_source",
      ]),
    );
    const created = (await client.callTool({
      name: "create_document",
      arguments: { name: "Capture proof" },
    })).structuredContent as { document: { id: string; revision: number } };
    const png = (await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer()).toString("base64");
    const imported = await client.callTool({
      name: "import_capture_source",
      arguments: {
        documentId: created.document.id,
        expectedRevision: created.document.revision,
        source: {
          id: "capture-proof",
          name: "Flow sketch",
          original: { mediaType: "image/png", dataBase64: png },
          width: 1,
          height: 1,
        },
        node: {
          id: "reference",
          name: "Source",
          parentId: null,
          x: 40,
          y: 40,
          width: 320,
          height: 240,
        },
      },
    });
    const importedRevision = (
      imported.structuredContent as { revision: number }
    ).revision;
    const stale = await client.callTool({
      name: "import_capture_source",
      arguments: {
        documentId: created.document.id,
        expectedRevision: created.document.revision,
        source: {
          id: "stale-capture",
          name: "Must not persist",
          original: { mediaType: "image/png", dataBase64: png },
          width: 1,
          height: 1,
        },
      },
    });
    expect(stale.isError).toBe(true);
    expect(
      (await store.read(created.document.id)).scene.captureSources[
        "stale-capture"
      ],
    ).toBeUndefined();
    const viewed = await client.callTool({
      name: "view_capture_source",
      arguments: {
        documentId: created.document.id,
        sourceId: "capture-proof",
      },
    });
    expect(viewed.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "image",
          data: png,
          mimeType: "image/png",
        }),
      ]),
    );

    const reconstructed = await client.callTool({
      name: "apply_operations",
      arguments: {
        documentId: created.document.id,
        expectedRevision: importedRevision,
        label: "Audit and reconstruct capture",
        operations: [
          {
            kind: "create",
            node: {
              id: "audit",
              name: "Audit",
              type: "Frame",
              x: 400,
              y: 40,
              width: 320,
              height: 240,
              captureSourceId: "capture-proof",
              captureRole: "audit",
            },
          },
          {
            kind: "create",
            node: {
              id: "alternative",
              name: "Editable alternative",
              type: "Frame",
              x: 760,
              y: 40,
              width: 320,
              height: 240,
              captureSourceId: "capture-proof",
              captureRole: "alternative",
            },
          },
          {
            kind: "create",
            parentId: "audit",
            node: {
              id: "uncertainty",
              name: "Uncertain reading",
              type: "Text",
              content: { text: "Ambiguous arrow direction" },
              captureSourceId: "capture-proof",
              captureRole: "uncertainty",
            },
          },
        ],
      },
    });
    const reconstructionRevision = (
      reconstructed.structuredContent as { revision: number }
    ).revision;
    const persisted = await store.read(created.document.id);
    expect(persisted.scene.nodes.alternative.captureRole).toBe("alternative");
    expect(persisted.scene.nodes.uncertainty.captureRole).toBe("uncertainty");

    await client.callTool({
      name: "undo",
      arguments: {
        documentId: created.document.id,
        expectedRevision: reconstructionRevision,
      },
    });
    expect((await store.read(created.document.id)).scene.nodes.audit).toBeUndefined();
    const restarted = new DocumentStore(path.join(directory, "documents"));
    expect(
      (await restarted.read(created.document.id)).scene.captureSources[
        "capture-proof"
      ].original.dataBase64,
    ).toBe(png);
  });

  it("imports, rerenders, undoes, and exports one stable figure source through MCP", async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "agent-canvas-figure-mcp-"));
    process.env.AGENT_CANVAS_EXPORT_DIR = path.join(directory, "exports");
    const store = new DocumentStore(path.join(directory, "documents"));
    await store.init(false);
    runtime = await createHttpApp(store);
    server = createServer(runtime.app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test address");

    client = new Client({ name: "agent-canvas-figure-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${address.port}/mcp`),
      ),
    );
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "import_figure_bundle",
        "update_figure_source",
        "list_figure_sources",
        "export_figure",
      ]),
    );

    const created = (await client.callTool({
      name: "create_document",
      arguments: { name: "Mixed runtime figure" },
    })).structuredContent as { document: { id: string; revision: number } };
    const frame = await client.callTool({
      name: "apply_operations",
      arguments: {
        documentId: created.document.id,
        expectedRevision: created.document.revision,
        label: "Create manuscript artboard",
        operations: [
          {
            kind: "create",
            node: {
              id: "figure-frame",
              name: "Figure 1",
              type: "Frame",
              width: 1000,
              height: 600,
              style: { fill: "#ffffff" },
            },
          },
        ],
      },
    });
    const frameRevision = (frame.structuredContent as { revision: number }).revision;
    const firstSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240"><rect width="400" height="240" fill="white"/><path d="M20 200L380 30" stroke="#3380e6"/></svg>';
    const imported = await client.callTool({
      name: "import_figure_bundle",
      arguments: {
        documentId: created.document.id,
        expectedRevision: frameRevision,
        bundle: figureBundle(firstSvg),
        node: {
          id: "panel-a",
          name: "Panel A",
          parentId: "figure-frame",
          x: 80,
          y: 100,
          width: 400,
          height: 240,
        },
      },
    });
    const importedRevision = (
      imported.structuredContent as { revision: number }
    ).revision;
    const before = await store.read(created.document.id);
    const geometry = {
      id: before.scene.nodes["panel-a"].id,
      parentId: before.scene.nodes["panel-a"].parentId,
      x: before.scene.nodes["panel-a"].x,
      y: before.scene.nodes["panel-a"].y,
      width: before.scene.nodes["panel-a"].width,
      height: before.scene.nodes["panel-a"].height,
    };

    const secondSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240"><rect width="400" height="240" fill="white"/><circle cx="200" cy="120" r="70" fill="#57c28c"/></svg>';
    const updated = await client.callTool({
      name: "update_figure_source",
      arguments: {
        documentId: created.document.id,
        expectedRevision: importedRevision,
        bundle: figureBundle(secondSvg),
      },
    });
    const updatedRevision = (
      updated.structuredContent as { revision: number }
    ).revision;
    const after = await store.read(created.document.id);
    expect(after.scene.nodes["panel-a"]).toMatchObject(geometry);
    expect(after.scene.figureSources["figure-source"].render.svg).toBe(secondSvg);

    const stale = await client.callTool({
      name: "update_figure_source",
      arguments: {
        documentId: created.document.id,
        expectedRevision: importedRevision,
        bundle: figureBundle(firstSvg),
      },
    });
    expect(stale.isError).toBe(true);
    expect(
      (await store.read(created.document.id)).scene.figureSources["figure-source"]
        .render.svg,
    ).toBe(secondSvg);

    const undone = await client.callTool({
      name: "undo",
      arguments: {
        documentId: created.document.id,
        expectedRevision: updatedRevision,
      },
    });
    const undoRevision = (undone.structuredContent as { revision: number }).revision;
    expect(
      (await store.read(created.document.id)).scene.figureSources["figure-source"]
        .render.svg,
    ).toBe(firstSvg);
    const redone = await client.callTool({
      name: "redo",
      arguments: {
        documentId: created.document.id,
        expectedRevision: undoRevision,
      },
    });
    const redoRevision = (redone.structuredContent as { revision: number }).revision;
    expect(
      (await store.read(created.document.id)).scene.figureSources["figure-source"]
        .render.svg,
    ).toBe(secondSvg);

    const listed = await client.callTool({
      name: "list_figure_sources",
      arguments: { documentId: created.document.id },
    });
    expect(listed.structuredContent).toMatchObject({
      revision: redoRevision,
      sources: [{ id: "figure-source", renderHash: sha256(secondSvg) }],
    });

    const exported = await client.callTool({
      name: "export_figure",
      arguments: {
        documentId: created.document.id,
        frameId: "figure-frame",
        widthMm: 180,
      },
    });
    const result = (exported.structuredContent as {
      export: { svgPath: string; pdfPath: string; provenancePath: string; heightMm: number };
    }).export;
    expect(result.heightMm).toBeCloseTo(108);
    expect((await readFile(result.svgPath, "utf8"))).toContain('width="180mm"');
    expect((await stat(result.pdfPath)).size).toBeGreaterThan(1_000);
    const provenance = JSON.parse(
      await readFile(result.provenancePath, "utf8"),
    );
    expect(provenance.sources[0]).toMatchObject({
      id: "figure-source",
      renderHash: sha256(secondSvg),
    });
    expect(provenance).toMatchObject({
      source: {
        application: "Vibe Canvas",
        documentId: created.document.id,
        frameId: "figure-frame",
      },
      input_files: [
        {
          path: "/analysis/panel_a.m",
          sha256: "a".repeat(64),
          role: "figure-source",
        },
      ],
      transformations: {
        sourceOwned: { "figure-source": "none" },
      },
      outputs: [
        { format: "svg", widthMm: 180 },
        { format: "pdf", widthMm: 180 },
      ],
    });
  });

  it("mutates the server-owned document and component model through real MCP calls", async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "agent-canvas-mcp-"));
    const store = new DocumentStore(directory);
    await store.init(false);
    runtime = await createHttpApp(store);
    server = createServer(runtime.app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test address");

    client = new Client({ name: "agent-canvas-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${address.port}/mcp`),
      ),
    );

    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toContain("apply_operations");
    expect(tools.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "reparent_nodes",
        "define_component_property",
        "set_instance_property",
        "connect_nodes",
        "update_connector",
        "reconnect_connector",
        "auto_layout_graph",
      ]),
    );

    const createResult = await client.callTool({
      name: "create_document",
      arguments: { name: "MCP proof" },
    });
    const created = createResult.structuredContent as {
      document: { id: string; revision: number };
    };

    const mutation = await client.callTool({
      name: "apply_operations",
      arguments: {
        documentId: created.document.id,
        expectedRevision: created.document.revision,
        label: "MCP creates editable text",
        operations: [
          {
            kind: "create",
            node: {
              id: "mcp-text",
              name: "MCP text",
              type: "Text",
              x: 120,
              y: 80,
              width: 240,
              height: 48,
              platform: "web",
              content: { text: "Changed through MCP" },
            },
          },
        ],
      },
    });
    expect(mutation.structuredContent).toMatchObject({
      documentId: created.document.id,
      revision: 2,
      operationCount: 1,
    });

    const persisted = await store.read(created.document.id);
    expect(persisted.scene.nodes["mcp-text"].content.text).toBe(
      "Changed through MCP",
    );

    const webVariant = await client.callTool({
      name: "create_component_variant",
      arguments: {
        documentId: created.document.id,
        expectedRevision: persisted.revision,
        familyId: "primary-button",
        familyName: "Primary button",
        platform: "web",
        name: "Primary button · Web",
        text: "Continue",
      },
    });
    const webVariantContent = webVariant.structuredContent as {
      revision: number;
      nodeId: string;
    };

    const iosVariant = await client.callTool({
      name: "create_component_variant",
      arguments: {
        documentId: created.document.id,
        expectedRevision: webVariantContent.revision,
        familyId: "primary-button",
        familyName: "Primary button",
        platform: "ios",
        name: "Primary button · iOS",
        text: "Continue",
      },
    });
    const iosVariantContent = iosVariant.structuredContent as {
      revision: number;
      nodeId: string;
    };

    const instance = await client.callTool({
      name: "instantiate_component",
      arguments: {
        documentId: created.document.id,
        expectedRevision: iosVariantContent.revision,
        componentId: webVariantContent.nodeId,
        x: 40,
        y: 40,
      },
    });
    const instanceContent = instance.structuredContent as {
      revision: number;
      nodeId: string;
    };

    const switched = await client.callTool({
      name: "switch_instance_variant",
      arguments: {
        documentId: created.document.id,
        expectedRevision: instanceContent.revision,
        instanceId: instanceContent.nodeId,
        componentId: iosVariantContent.nodeId,
      },
    });
    const switchedContent = switched.structuredContent as { revision: number };
    const componentScene = await store.read(created.document.id);
    expect(componentScene.scene.componentFamilies["primary-button"].variants).toEqual([
      webVariantContent.nodeId,
      iosVariantContent.nodeId,
    ]);
    expect(componentScene.scene.nodes[instanceContent.nodeId]).toMatchObject({
      componentSourceId: iosVariantContent.nodeId,
      componentVariant: "ios",
      platform: "ios",
    });

    const undoSwitch = await client.callTool({
      name: "undo",
      arguments: {
        documentId: created.document.id,
        expectedRevision: switchedContent.revision,
      },
    });
    expect(
      (await store.read(created.document.id)).scene.nodes[instanceContent.nodeId]
        .componentSourceId,
    ).toBe(webVariantContent.nodeId);
    const undoSwitchContent = undoSwitch.structuredContent as {
      revision: number;
    };

    const propertyResult = await client.callTool({
      name: "define_component_property",
      arguments: {
        documentId: created.document.id,
        expectedRevision: undoSwitchContent.revision,
        familyId: "primary-button",
        propertyId: "label",
        name: "Label",
        type: "text",
        defaultValue: "Continue",
        bindings: [
          {
            variantId: webVariantContent.nodeId,
            nodeId: webVariantContent.nodeId,
          },
          {
            variantId: iosVariantContent.nodeId,
            nodeId: iosVariantContent.nodeId,
          },
        ],
      },
    });
    const propertyContent = propertyResult.structuredContent as {
      revision: number;
    };
    const overrideResult = await client.callTool({
      name: "set_instance_property",
      arguments: {
        documentId: created.document.id,
        expectedRevision: propertyContent.revision,
        instanceId: instanceContent.nodeId,
        propertyId: "label",
        value: "Buy now",
      },
    });
    const overrideContent = overrideResult.structuredContent as {
      revision: number;
    };
    expect(
      (await store.read(created.document.id)).scene.nodes[instanceContent.nodeId]
        .instanceOverrides,
    ).toEqual({ label: "Buy now" });

    const frameResult = await client.callTool({
      name: "apply_operations",
      arguments: {
        documentId: created.document.id,
        expectedRevision: overrideContent.revision,
        label: "Create MCP target frame",
        operations: [
          {
            kind: "create",
            node: {
              id: "mcp-frame",
              name: "MCP frame",
              type: "Frame",
              x: 500,
              y: 100,
              width: 400,
              height: 300,
            },
          },
        ],
      },
    });
    const frameContent = frameResult.structuredContent as { revision: number };
    const reparentResult = await client.callTool({
      name: "reparent_nodes",
      arguments: {
        documentId: created.document.id,
        expectedRevision: frameContent.revision,
        ids: ["mcp-text"],
        parentId: "mcp-frame",
        index: 0,
      },
    });
    const reparentContent = reparentResult.structuredContent as {
      revision: number;
    };
    expect(
      (await store.read(created.document.id)).scene.nodes["mcp-text"].parentId,
    ).toBe("mcp-frame");

    const diagramNodes = await client.callTool({
      name: "apply_operations",
      arguments: {
        documentId: created.document.id,
        expectedRevision: reparentContent.revision,
        label: "Create graph peer",
        operations: [
          {
            kind: "create",
            parentId: "mcp-frame",
            node: {
              id: "mcp-peer",
              name: "MCP peer",
              type: "Shape",
              x: 220,
              y: 160,
              width: 120,
              height: 64,
              content: { text: "Peer" },
            },
          },
        ],
      },
    });
    const diagramNodesContent = diagramNodes.structuredContent as {
      revision: number;
    };
    const connected = await client.callTool({
      name: "connect_nodes",
      arguments: {
        documentId: created.document.id,
        expectedRevision: diagramNodesContent.revision,
        startNodeId: "mcp-text",
        endNodeId: "mcp-peer",
        label: "approved",
        endArrow: "filled-arrow",
      },
    });
    const connectedContent = connected.structuredContent as {
      revision: number;
      connectorId: string;
      route: { status: string; points: unknown[] };
    };
    expect(connectedContent.route.points.length).toBeGreaterThanOrEqual(2);

    const updatedConnector = await client.callTool({
      name: "update_connector",
      arguments: {
        documentId: created.document.id,
        expectedRevision: connectedContent.revision,
        connectorId: connectedContent.connectorId,
        patch: {
          label: { text: "reviewed", position: 0.4 },
          stroke: { dash: "dashed" },
        },
      },
    });
    const updatedConnectorContent = updatedConnector.structuredContent as {
      revision: number;
    };
    const reconnected = await client.callTool({
      name: "reconnect_connector",
      arguments: {
        documentId: created.document.id,
        expectedRevision: updatedConnectorContent.revision,
        connectorId: connectedContent.connectorId,
        endpoint: "end",
        value: {
          kind: "magnet",
          nodeId: "mcp-peer",
          magnet: "north",
        },
      },
    });
    const reconnectedContent = reconnected.structuredContent as {
      revision: number;
    };
    const beforeLayout = await store.read(created.document.id);
    const beforeLayoutPeer = {
      x: beforeLayout.scene.nodes["mcp-peer"].x,
      y: beforeLayout.scene.nodes["mcp-peer"].y,
    };
    const laidOut = await client.callTool({
      name: "auto_layout_graph",
      arguments: {
        documentId: created.document.id,
        expectedRevision: reconnectedContent.revision,
        nodeIds: ["mcp-text", "mcp-peer"],
        orientation: "left-to-right",
      },
    });
    const laidOutContent = laidOut.structuredContent as {
      revision: number;
      operationCount: number;
    };
    expect(laidOutContent.operationCount).toBeGreaterThan(0);

    const routedScene = await client.callTool({
      name: "get_scene",
      arguments: {
        documentId: created.document.id,
        includeRoutes: true,
      },
    });
    expect(routedScene.structuredContent).toMatchObject({
      revision: laidOutContent.revision,
      scene: {
        connectors: {
          [connectedContent.connectorId]: {
            label: { text: "reviewed", position: 0.4 },
            stroke: { dash: "dashed" },
            end: { kind: "magnet", magnet: "north" },
          },
        },
      },
      routes: {
        [connectedContent.connectorId]: {
          connectorId: connectedContent.connectorId,
        },
      },
    });

    const staleLayout = await client.callTool({
      name: "auto_layout_graph",
      arguments: {
        documentId: created.document.id,
        expectedRevision: reconnectedContent.revision,
        nodeIds: ["mcp-text", "mcp-peer"],
        orientation: "top-to-bottom",
      },
    });
    expect(staleLayout.isError).toBe(true);
    expect((await store.read(created.document.id)).revision).toBe(
      laidOutContent.revision,
    );

    const stale = await client.callTool({
      name: "set_instance_property",
      arguments: {
        documentId: created.document.id,
        expectedRevision: frameContent.revision,
        instanceId: instanceContent.nodeId,
        propertyId: "label",
        value: "Stale",
      },
    });
    expect(stale.isError).toBe(true);
    expect(
      (await store.read(created.document.id)).scene.nodes[instanceContent.nodeId]
        .instanceOverrides.label,
    ).toBe("Buy now");

    await client.callTool({
      name: "undo",
      arguments: {
        documentId: created.document.id,
        expectedRevision: laidOutContent.revision,
      },
    });
    expect(
      (await store.read(created.document.id)).scene.nodes["mcp-text"].parentId,
    ).toBe("mcp-frame");
    expect(
      (await store.read(created.document.id)).scene.nodes["mcp-peer"],
    ).toMatchObject(beforeLayoutPeer);
  });
});

function figureBundle(svg: string) {
  return {
    version: 1,
    source: {
      id: "figure-source",
      name: "Panel A source",
      language: "matlab",
      sourcePath: "/analysis/panel_a.m",
      sourceHash: "a".repeat(64),
      rerenderCommand: "vibe_canvas_export(gcf, metadata)",
      inputFiles: [],
      runtime: { name: "MATLAB", version: "R2025b", packages: {} },
      semantics: {
        question: "Does the response change?",
        authority: "panel_a.m",
        population: "Fixture",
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
        width: 400,
        height: 240,
        sha256: sha256(svg),
      },
    },
  };
}
