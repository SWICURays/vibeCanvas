import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, open, readFile, readdir, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Express, Response } from "express";
import { z } from "zod/v3";
import { nodeRect } from "../domain/scene.js";
import { resolveCanvasFont } from "../domain/fonts.js";
import {
  CANVAS_MARK_MAX_COORDINATE,
  CANVAS_MARK_MAX_EXTENT,
  CANVAS_MARK_MAX_NODES,
  CANVAS_MARK_MAX_SIZE,
  type CanvasMark,
  type CanvasMarkState,
  type ClearCanvasMarkRequest,
  type SetCanvasMarkRequest,
} from "../shared/canvas-marks.js";
import type { Rect, Scene } from "../shared/types.js";
import { renderInspection } from "./inspection.js";
import type { DocumentStore } from "./store.js";

const documentIdSchema = z.string().min(1).max(160).regex(/^[a-zA-Z0-9_-]+$/);
const idSchema = z.string().min(1).max(160);
const revisionSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const versionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_SIDECAR_BYTES = 24 * 1024 * 1024;
const rectSchema = z.object({
  x: z.number().finite().min(-CANVAS_MARK_MAX_COORDINATE).max(CANVAS_MARK_MAX_COORDINATE),
  y: z.number().finite().min(-CANVAS_MARK_MAX_COORDINATE).max(CANVAS_MARK_MAX_COORDINATE),
  width: z.number().finite().positive().max(CANVAS_MARK_MAX_EXTENT),
  height: z.number().finite().positive().max(CANVAS_MARK_MAX_EXTENT),
}).strict();
const setSchema = z.object({
  expectedVersion: versionSchema,
  expectedDocumentRevision: revisionSchema,
  rect: rectSchema,
}).strict();
const clearSchema = z.object({ expectedVersion: versionSchema, markId: idSchema }).strict();
const contextSchema = z.object({
  documentId: documentIdSchema.optional(),
  markId: idSchema.optional(),
  includeImage: z.boolean().default(true),
}).strict();
const storedMarkSchema = z.object({
  id: idSchema,
  actor: z.enum(["ui", "mcp"]),
  documentId: documentIdSchema,
  documentRevision: revisionSchema,
  rect: rectSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  nodeIds: z.array(idSchema).max(CANVAS_MARK_MAX_NODES),
  imageSha256: z.string().regex(/^[a-f0-9]{64}$/),
  image: z.object({
    dataBase64: z.string().min(12).max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4),
    width: z.number().int().positive().max(CANVAS_MARK_MAX_SIZE),
    height: z.number().int().positive().max(CANVAS_MARK_MAX_SIZE),
    nodeCount: z.number().int().nonnegative(),
  }).strict(),
}).strict();
const sidecarSchema = z.object({
  schemaVersion: z.literal(1),
  documentId: documentIdSchema,
  version: versionSchema,
  marks: z.array(storedMarkSchema).max(2),
}).strict();
type StoredMark = z.infer<typeof storedMarkSchema>;
type Sidecar = z.infer<typeof sidecarSchema>;

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function metadata({ image: _image, ...mark }: StoredMark): CanvasMark {
  return mark;
}

function intersection(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** Canonical IDs, including containers, whose visible bounds meet the region. */
function intersectingNodes(scene: Scene, rect: Rect) {
  const matches = [];
  for (const node of Object.values(scene.nodes)) {
    if (node.hidden) continue;
    const bounds = nodeRect(scene, node.id);
    let visibleBounds: Rect | null = intersection(bounds, rect);
    let parent = node.parentId ? scene.nodes[node.parentId] : undefined;
    while (visibleBounds && parent) {
      if (parent.hidden) visibleBounds = null;
      else if (parent.layout.clip) visibleBounds = intersection(visibleBounds, nodeRect(scene, parent.id));
      parent = parent.parentId ? scene.nodes[parent.parentId] : undefined;
    }
    if (visibleBounds) matches.push({
      id: node.id, name: node.name, type: node.type, parentId: node.parentId,
      bounds, ...(node.content.text ? {
        text: node.content.text.slice(0, 1000),
        font: resolveCanvasFont(node.style.fontFamily, node.style.fontWeight, node.style.fontSize),
      } : {}),
    });
  }
  return matches;
}

/** Owns only review sidecars. Document reads always cross DocumentStore. */
export class CanvasMarks {
  readonly events = new EventEmitter();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly directory: string;

  constructor(private readonly store: DocumentStore) {
    this.directory = path.join(store.directory, "review-marks");
    this.events.setMaxListeners(100);
  }

  private serialize<T>(documentId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(documentId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(action);
    this.queues.set(documentId, current);
    const cleanup = () => { if (this.queues.get(documentId) === current) this.queues.delete(documentId); };
    void current.then(cleanup, cleanup);
    return current;
  }

  private file(documentId: string): string {
    return path.join(this.directory, `${documentIdSchema.parse(documentId)}.json`);
  }

  private async load(documentId: string): Promise<Sidecar> {
    const file = this.file(documentId);
    let serialized: string;
    try {
      if ((await stat(file)).size > MAX_SIDECAR_BYTES) throw new Error("Canvas mark sidecar exceeds 24 MB");
      serialized = await readFile(file, "utf8");
    } catch (error) {
      if (isMissing(error)) return { schemaVersion: 1, documentId, version: 0, marks: [] };
      throw error;
    }
    const sidecar = sidecarSchema.parse(JSON.parse(serialized));
    if (sidecar.documentId !== documentId || new Set(sidecar.marks.map((mark) => mark.actor)).size !== sidecar.marks.length)
      throw new Error("Canvas mark sidecar identity mismatch");
    for (const mark of sidecar.marks) {
      const bytes = Buffer.from(mark.image.dataBase64, "base64");
      if (mark.documentId !== documentId || bytes.length > MAX_IMAGE_BYTES
        || bytes.toString("base64") !== mark.image.dataBase64
        || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        || createHash("sha256").update(bytes).digest("hex") !== mark.imageSha256)
        throw new Error("Canvas mark capture integrity mismatch");
    }
    return sidecar;
  }

  private async save(sidecar: Sidecar): Promise<void> {
    const serialized = JSON.stringify(sidecar);
    if (Buffer.byteLength(serialized) > MAX_SIDECAR_BYTES) throw new Error("Canvas mark sidecar exceeds 24 MB");
    await mkdir(this.directory, { recursive: true });
    const target = this.file(sidecar.documentId);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, "wx");
      try { await handle.writeFile(serialized, "utf8"); await handle.sync(); }
      finally { await handle.close(); }
      await rename(temporary, target);
    } finally { await unlink(temporary).catch(() => undefined); }
  }

  private async state(sidecar: Sidecar): Promise<CanvasMarkState> {
    const document = await this.store.readView(sidecar.documentId);
    return { documentId: document.id, documentRevision: document.revision, version: sidecar.version, marks: sidecar.marks.map(metadata) };
  }

  read(documentId: string): Promise<CanvasMarkState> {
    documentIdSchema.parse(documentId);
    return this.serialize(documentId, async () => this.state(await this.load(documentId)));
  }

  set(documentId: string, input: SetCanvasMarkRequest, actor: CanvasMark["actor"]): Promise<CanvasMarkState> {
    documentIdSchema.parse(documentId);
    const checked = setSchema.parse(input);
    z.enum(["ui", "mcp"]).parse(actor);
    return this.serialize(documentId, async () => {
      const sidecar = await this.load(documentId);
      if (sidecar.version !== checked.expectedVersion) throw new Error("Revision conflict: canvas mark version changed; reload marks");
      if (sidecar.version === Number.MAX_SAFE_INTEGER) throw new Error("Canvas mark version limit reached");
      const document = await this.store.read(documentId);
      if (document.revision !== checked.expectedDocumentRevision) throw new Error("Revision conflict: canvas changed; draw the mark against the current document");
      const nodes = intersectingNodes(document.scene, checked.rect);
      const rendered = await renderInspection(document, { rect: checked.rect, maxSize: CANVAS_MARK_MAX_SIZE });
      // The capture remains the exact immutable snapshot. Reject a document that
      // changed during rendering; an edit after this check simply makes it stale.
      if ((await this.store.readView(documentId)).revision !== checked.expectedDocumentRevision)
        throw new Error("Revision conflict: canvas changed while capturing the mark; retry");
      const now = new Date().toISOString();
      const mark: StoredMark = {
        id: randomUUID(), actor, documentId, documentRevision: document.revision,
        rect: checked.rect, createdAt: now, updatedAt: now,
        nodeIds: nodes.slice(0, CANVAS_MARK_MAX_NODES).map((node) => node.id),
        imageSha256: rendered.sha256,
        image: { dataBase64: rendered.png.toString("base64"), width: rendered.width, height: rendered.height, nodeCount: nodes.length },
      };
      const next: Sidecar = { ...sidecar, version: sidecar.version + 1, marks: [...sidecar.marks.filter((entry) => entry.actor !== actor), mark] };
      await this.save(next);
      const state = await this.state(next);
      this.events.emit("mark", state);
      return state;
    });
  }

  clear(documentId: string, input: ClearCanvasMarkRequest): Promise<CanvasMarkState> {
    documentIdSchema.parse(documentId);
    const checked = clearSchema.parse(input);
    return this.serialize(documentId, async () => {
      const sidecar = await this.load(documentId);
      if (sidecar.version !== checked.expectedVersion) throw new Error("Revision conflict: canvas mark version changed; reload marks");
      if (sidecar.version === Number.MAX_SAFE_INTEGER) throw new Error("Canvas mark version limit reached");
      if (!sidecar.marks.some((mark) => mark.id === checked.markId)) throw new Error("Revision conflict: the requested canvas mark no longer exists");
      await this.store.readView(documentId);
      const next = { ...sidecar, version: sidecar.version + 1, marks: sidecar.marks.filter((mark) => mark.id !== checked.markId) };
      await this.save(next);
      const state = await this.state(next);
      this.events.emit("mark", state);
      return state;
    });
  }

  async context(input: { documentId?: string; markId?: string; includeImage?: boolean } = {}) {
    const checked = contextSchema.parse(input);
    let selectedDocumentId = checked.documentId;
    if (!selectedDocumentId) {
      const files = await readdir(this.directory).catch((error: unknown) => {
        if (isMissing(error)) return [];
        throw error;
      });
      let latest: CanvasMark | undefined;
      for (const file of files.filter((entry) => /^[a-zA-Z0-9_-]+\.json$/.test(entry))) {
        const documentId = file.slice(0, -5);
        const sidecar = await this.serialize(documentId, () => this.load(documentId));
        const candidate = sidecar.marks.find((mark) => checked.markId ? mark.id === checked.markId : mark.actor === "ui");
        if (candidate && (!latest || candidate.updatedAt > latest.updatedAt || candidate.updatedAt === latest.updatedAt && candidate.id > latest.id)) latest = metadata(candidate);
      }
      selectedDocumentId = latest?.documentId;
    }
    if (!selectedDocumentId) return {
      documentId: null, currentDocumentRevision: null, version: null, mark: null, stale: false,
      nodes: [], totalIntersectingNodes: 0, nodeContextTruncated: false, missingCapturedNodeIds: [], image: null,
      emptyReason: checked.markId ? "The requested canvas mark is no longer present." : "No human canvas mark is present. Ask the user to mark a region in Canvas.",
    };
    return this.serialize(selectedDocumentId, async () => {
      const sidecar = await this.load(selectedDocumentId);
      const document = await this.store.readView(selectedDocumentId);
      const mark = sidecar.marks.find((entry) => checked.markId ? entry.id === checked.markId : entry.actor === "ui");
      const nodes = mark ? intersectingNodes(document.scene, mark.rect) : [];
      return {
        documentId: document.id, currentDocumentRevision: document.revision, version: sidecar.version,
        mark: mark ? metadata(mark) : null,
        stale: Boolean(mark && mark.documentRevision !== document.revision),
        nodes: nodes.slice(0, CANVAS_MARK_MAX_NODES), totalIntersectingNodes: nodes.length,
        nodeContextTruncated: nodes.length > CANVAS_MARK_MAX_NODES,
        missingCapturedNodeIds: mark?.nodeIds.filter((id) => !document.scene.nodes[id]) ?? [],
        image: mark ? { mimeType: "image/png", width: mark.image.width, height: mark.image.height, sha256: mark.imageSha256, documentRevision: mark.documentRevision, capturedNodeCount: mark.image.nodeCount } : null,
        ...(!mark ? { emptyReason: checked.markId ? "The requested canvas mark is no longer present." : "This document has no human canvas mark." } : {}),
        ...(mark && checked.includeImage ? { png: Buffer.from(mark.image.dataBase64, "base64") } : {}),
      };
    });
  }
}

const owners = new WeakMap<DocumentStore, CanvasMarks>();
export function canvasMarks(store: DocumentStore): CanvasMarks {
  let owner = owners.get(store);
  if (!owner) { owner = new CanvasMarks(store); owners.set(store, owner); }
  return owner;
}

export function subscribeCanvasMarkChanges(store: DocumentStore, listener: (state: CanvasMarkState) => void): () => void {
  const owner = canvasMarks(store);
  owner.events.on("mark", listener);
  return () => { owner.events.off("mark", listener); };
}

export function registerCanvasMarkTools(server: McpServer, store: DocumentStore): void {
  const owner = canvasMarks(store);
  server.registerTool("read_canvas_context", {
    description: "Read the exact captured PNG and revision of a human-marked region, with bounded current node context and explicit stale status. No arguments selects the latest human mark, never an agent reply or ephemeral selection. Use a markId to target either actor's mark. Does not edit the document.",
    inputSchema: contextSchema,
    annotations: { readOnlyHint: true },
  }, async (input) => {
    const result = await owner.context(input);
    const { png, ...data } = { png: undefined as Buffer | undefined, ...result };
    return {
      structuredContent: data,
      content: [
        { type: "text" as const, text: JSON.stringify(data) },
        ...(png ? [{ type: "image" as const, mimeType: "image/png", data: png.toString("base64") }] : []),
      ],
    };
  });
  server.registerTool("set_canvas_mark", {
    description: "Point back with one blue agent mark in canvas world coordinates, capturing current pixels without changing scene content or undo. Replaces only the previous agent mark; the human reference remains. Supply current mark version and document revision.",
    inputSchema: setSchema.extend({ documentId: documentIdSchema }),
    annotations: { destructiveHint: false },
  }, async ({ documentId, ...input }) => {
    const state = await owner.set(documentId, input, "mcp");
    return { structuredContent: { ...state }, content: [{ type: "text", text: JSON.stringify(state) }] };
  });
  server.registerTool("clear_canvas_mark", {
    description: "Clear the exact identified review mark using mark-version CAS. Does not edit scene content or undo and does not clear any other mark.",
    inputSchema: clearSchema.extend({ documentId: documentIdSchema }),
    annotations: { destructiveHint: true },
  }, async ({ documentId, ...input }) => {
    const state = await owner.clear(documentId, input);
    return { structuredContent: { ...state }, content: [{ type: "text", text: JSON.stringify(state) }] };
  });
}

export function registerCanvasMarkRoutes(app: Express, store: DocumentStore): () => void {
  const owner = canvasMarks(store);
  const streams = new Set<Response>();
  app.get("/api/documents/:id/marks", async (request, response, next) => {
    try { response.setHeader("Cache-Control", "no-store"); response.json(await owner.read(request.params.id)); }
    catch (error) { next(error); }
  });
  app.put("/api/documents/:id/marks", async (request, response, next) => {
    try { response.json(await owner.set(request.params.id, setSchema.parse(request.body), "ui")); }
    catch (error) { next(error); }
  });
  app.delete("/api/documents/:id/marks", async (request, response, next) => {
    try { response.json(await owner.clear(request.params.id, clearSchema.parse(request.body))); }
    catch (error) { next(error); }
  });
  app.get("/api/marks/events", (request, response, next) => {
    try {
      const documentId = documentIdSchema.optional().parse(request.query.documentId);
      response.setHeader("Content-Type", "text/event-stream");
      response.setHeader("Cache-Control", "no-cache");
      response.flushHeaders();
      streams.add(response);
      const write = (state: CanvasMarkState) => {
        if (!documentId || state.documentId === documentId)
          response.write(`event: mark\ndata: ${JSON.stringify(state)}\n\n`);
      };
      owner.events.on("mark", write);
      // Consumers refresh GET on ready, including reconnects and process restart.
      response.write("event: ready\ndata: {}\n\n");
      const timer = setInterval(() => response.write(": keepalive\n\n"), 15_000);
      timer.unref();
      response.on("close", () => {
        clearInterval(timer); owner.events.off("mark", write); streams.delete(response);
      });
    } catch (error) { next(error); }
  });
  return () => { for (const response of streams) response.end(); streams.clear(); };
}
