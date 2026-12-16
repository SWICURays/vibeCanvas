import { EventEmitter } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import type { Express, Response } from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import sharp from "sharp";
import { z } from "zod/v3";
import { descendantIds, nodeRect } from "../domain/scene.js";
import {
  connectorIsVisible,
  connectorLabelPoint,
  routeConnector,
} from "../domain/connectors.js";
import { measureCanvasText } from "../domain/text.js";
import {
  makeNode,
  type CanvasDocument,
  type ConnectorEndpoint,
  type Rect,
} from "../shared/types.js";
import { prepareExportSvg, renderFrameSvg } from "./export.js";
import type { DocumentStore } from "./store.js";
import { registerCanvasMarkRoutes, registerCanvasMarkTools } from "./canvas-marks.js";

const id = z.string().min(1).max(160);
const renderInput = z
  .object({
    documentId: id,
    frameId: id.optional(),
    nodeIds: z.array(id).min(1).max(100).optional(),
    maxSize: z.number().int().min(128).max(4096).default(1600),
  })
  .strict();
const queryInput = z
  .object({
    documentId: id,
    rootId: id.optional(),
    query: z.string().max(500).optional(),
    depth: z.number().int().min(0).max(12).default(2),
    limit: z.number().int().min(1).max(200).default(100),
    offset: z.number().int().min(0).max(100000).default(0),
    expectedRevision: z.number().int().positive().optional(),
  })
  .strict();
export interface FocusState {
  /** Stable for this focus owner's lifetime; a new runtime may reset sequence. */
  runtimeId: string;
  documentId: string;
  nodeIds: string[];
  actor: "ui" | "mcp";
  sequence: number;
}
const focuses = new WeakMap<
  DocumentStore,
  { runtimeId: string; latest: FocusState | null; events: EventEmitter }
>();
function focusOwner(store: DocumentStore) {
  let state = focuses.get(store);
  if (!state) {
    state = { runtimeId: randomUUID(), latest: null, events: new EventEmitter() };
    state.events.setMaxListeners(100);
    focuses.set(store, state);
  }
  return state;
}

export function subscribeCanvasFocusChanges(store: DocumentStore, listener: (state: FocusState) => void): () => void {
  const owner = focusOwner(store);
  owner.events.on("focus", listener);
  return () => { owner.events.off("focus", listener); };
}

export async function setCanvasFocus(
  store: DocumentStore,
  documentId: string,
  nodeIds: string[],
  actor: FocusState["actor"],
): Promise<FocusState> {
  const document = await store.readView(documentId);
  if (nodeIds.some((nodeId) => !document.scene.nodes[nodeId]))
    throw new Error("Focus contains a missing node");
  const owner = focusOwner(store);
  const state: FocusState = {
    runtimeId: owner.runtimeId,
    documentId,
    nodeIds: [...new Set(nodeIds)],
    actor,
    sequence: (owner.latest?.sequence ?? 0) + 1,
  };
  owner.latest = state;
  owner.events.emit("focus", state);
  return state;
}

/** A disposable render root changes no persisted geometry or identity. */
export function selectionRenderDocument(
  document: CanvasDocument,
  nodeIds?: string[],
  viewport?: Rect,
): { document: CanvasDocument; frameId: string; bounds: Rect } {
  const scene = structuredClone(document.scene);
  const requested = [...new Set(nodeIds ?? scene.rootIds)];
  for (const nodeId of requested)
    if (!scene.nodes[nodeId])
      throw new Error(`Missing selected node ${nodeId}`);
  const roots = requested.filter(
    (nodeId) =>
      !requested.some(
        (parent) =>
          parent !== nodeId && descendantIds(scene, parent).includes(nodeId),
      ),
  );
  const rectangles = roots.map((nodeId) => nodeRect(scene, nodeId));
  const included = new Set(
    roots.flatMap((root) => [root, ...descendantIds(scene, root)]),
  );
  const outerEdges = Object.values(scene.connectors).filter(
    (edge) =>
      !(edge.scopeId && included.has(edge.scopeId)) &&
      connectorIsVisible(scene, edge) &&
      (nodeIds === undefined ||
        [edge.start, edge.end].every(
          (end) => end.kind === "magnet" && included.has(end.nodeId),
        )),
  );
  const renderBounds = [...rectangles];
  for (const edge of outerEdges) {
    const route = routeConnector(scene, edge);
    const padding = Math.max(16, edge.stroke.width * 5);
    renderBounds.push({
      x: route.bounds.x - padding,
      y: route.bounds.y - padding,
      width: route.bounds.width + padding * 2,
      height: route.bounds.height + padding * 2,
    });
    if (edge.label.text) {
      const label = connectorLabelPoint(
        route,
        edge.label.position,
        edge.label.offset,
      );
      const width = measureCanvasText(edge.label.text, 12, 700);
      renderBounds.push({
        x: label.x - width / 2 - 2,
        y: label.y - 16,
        width: width + 4,
        height: 20,
      });
    }
  }
  if (!renderBounds.length && !viewport) throw new Error("There is nothing to render");
  const x = viewport?.x ?? Math.min(...renderBounds.map((r) => r.x));
  const y = viewport?.y ?? Math.min(...renderBounds.map((r) => r.y));
  const bounds = viewport ?? {
    x,
    y,
    width: Math.max(...renderBounds.map((r) => r.x + r.width)) - x,
    height: Math.max(...renderBounds.map((r) => r.y + r.height)) - y,
  };
  const frameId = `render-${crypto.randomUUID()}`;
  const retainedEdges = new Set(outerEdges.map((edge) => edge.id));
  const point = (
    endpoint: ConnectorEndpoint,
    scopeId: string | null,
  ): ConnectorEndpoint => {
    if (endpoint.kind === "magnet") return endpoint;
    const origin = scopeId ? nodeRect(document.scene, scopeId) : { x: 0, y: 0 };
    return {
      kind: "point",
      x: origin.x + endpoint.x - x,
      y: origin.y + endpoint.y - y,
    };
  };
  for (const connector of Object.values(scene.connectors)) {
    if (connector.scopeId && included.has(connector.scopeId)) continue;
    if (retainedEdges.has(connector.id)) {
      connector.start = point(connector.start, connector.scopeId);
      connector.end = point(connector.end, connector.scopeId);
      connector.scopeId = frameId;
    } else delete scene.connectors[connector.id];
  }
  roots.forEach((nodeId, index) => {
    const node = scene.nodes[nodeId];
    const rect = rectangles[index];
    Object.assign(node, {
      parentId: frameId,
      x: rect.x - x,
      y: rect.y - y,
      width: rect.width,
      height: rect.height,
    });
    node.layout = { ...node.layout, sizingX: "fixed", sizingY: "fixed" };
  });
  scene.nodes[frameId] = makeNode({
    id: frameId,
    name: "Selection preview",
    type: "Frame",
    width: bounds.width,
    height: bounds.height,
    children: roots,
    style: { fill: "#ffffff" },
    layout: { clip: true },
  });
  scene.rootIds = [frameId];
  return { document: { ...document, scene }, frameId, bounds };
}

export async function renderInspection(
  document: CanvasDocument,
  input: { frameId?: string; nodeIds?: string[]; rect?: Rect; maxSize?: number },
) {
  if ([input.frameId, input.nodeIds, input.rect].filter(Boolean).length > 1)
    throw new Error("Choose a frame or a selection, not both");
  const selected = input.frameId
    ? {
        document,
        frameId: input.frameId,
        bounds: nodeRect(document.scene, input.frameId),
      }
    : selectionRenderDocument(document, input.nodeIds, input.rect);
  const frame = selected.document.scene.nodes[selected.frameId];
  if (frame.type !== "Frame")
    throw new Error("The requested frame is not a Frame");
  const size = input.maxSize ?? 1600;
  const scale = Math.min(
    1,
    size / Math.max(selected.bounds.width, selected.bounds.height),
  );
  const width = Math.max(1, Math.round(selected.bounds.width * scale));
  const height = Math.max(1, Math.round(selected.bounds.height * scale));
  let svg = await prepareExportSvg(
    renderFrameSvg(
      selected.document,
      frame,
      (selected.bounds.width * 25.4) / 96,
      (selected.bounds.height * 25.4) / 96,
    ),
  );
  svg = svg.replace(
    /width="[^"]+mm" height="[^"]+mm"/,
    `width="${width}" height="${height}"`,
  );
  const png = await sharp(Buffer.from(svg), { limitInputPixels: 20_000_000 })
    .png()
    .toBuffer();
  if (png.length > 8 * 1024 * 1024)
    throw new Error("Rendered image exceeds 8 MB; request a smaller maxSize");
  return {
    png,
    documentId: document.id,
    revision: document.revision,
    bounds: selected.bounds,
    width,
    height,
    sha256: createHash("sha256").update(png).digest("hex"),
  };
}

export async function queryScene(
  store: DocumentStore,
  input: z.infer<typeof queryInput>,
) {
  const document = await store.readView(input.documentId);
  if (input.expectedRevision && input.expectedRevision !== document.revision)
    throw new Error(
      "Revision conflict: rerun the bounded query against the current document",
    );
  const roots = input.rootId ? [input.rootId] : document.scene.rootIds;
  const matches: Array<{
    id: string;
    name: string;
    type: string;
    parentId: string | null;
    children: string[];
    childCount: number;
    bounds: Rect;
    text?: string;
    review?: unknown;
  }> = [];
  const visit = (nodeId: string, depth: number) => {
    const node = document.scene.nodes[nodeId];
    if (!node) throw new Error(`Missing query root ${nodeId}`);
    if (
      !input.query ||
      `${node.name}\n${node.content.text ?? ""}`
        .toLowerCase()
        .includes(input.query.toLowerCase())
    )
      matches.push({
        id: node.id,
        name: node.name,
        type: node.type,
        parentId: node.parentId,
        children: node.children.slice(0, 200),
        childCount: node.children.length,
        bounds: nodeRect(document.scene, node.id),
        text: node.content.text?.slice(0, 1000),
        review: node.review,
      });
    if (depth < input.depth)
      node.children.forEach((child) => visit(child, depth + 1));
  };
  roots.forEach((root) => visit(root, 0));
  const nodes = matches.slice(input.offset, input.offset + input.limit);
  return {
    documentId: document.id,
    revision: document.revision,
    nodes,
    totalAtRequestedDepth: matches.length,
    nextOffset:
      input.offset + nodes.length < matches.length
        ? input.offset + nodes.length
        : null,
    assetPayloads: "omitted",
  };
}

const output = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});
export function registerInspectionTools(
  server: McpServer,
  store: DocumentStore,
) {
  registerCanvasMarkTools(server, store);
  server.registerTool(
    "render_canvas",
    {
      description:
        "Render the current canonical frame or selected nodes as a bounded PNG using the shared export projection. Does not mutate the document.",
      inputSchema: renderInput,
      annotations: { readOnlyHint: true },
    },
    async ({ documentId, ...input }) => {
      const result = await renderInspection(
        await store.read(documentId),
        input,
      );
      const { png, ...metadata } = result;
      return {
        content: [
          { type: "text", text: JSON.stringify(metadata) },
          {
            type: "image",
            mimeType: "image/png",
            data: png.toString("base64"),
          },
        ],
      };
    },
  );
  server.registerTool(
    "query_scene",
    {
      description:
        "Read a bounded canonical subtree/search with IDs, bounds and short text; paginate with the returned revision. No asset bytes.",
      inputSchema: queryInput,
      annotations: { readOnlyHint: true },
    },
    async (input) => output(await queryScene(store, input)),
  );
  server.registerTool(
    "focus_canvas",
    {
      description:
        "Request shared visual focus on existing nodes. Users can disable following agent focus. Does not edit scene content.",
      inputSchema: z
        .object({ documentId: id, nodeIds: z.array(id).max(100) })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async ({ documentId, nodeIds }) =>
      output(await setCanvasFocus(store, documentId, nodeIds, "mcp")),
  );
}

export function registerInspectionRoutes(
  app: Express,
  store: DocumentStore,
): () => void {
  const closeMarks = registerCanvasMarkRoutes(app, store);
  const streams = new Set<Response>();
  const owner = focusOwner(store);
  app.get("/api/documents/:id/render", async (request, response, next) => {
    try {
      const input = renderInput.parse({
        documentId: request.params.id,
        frameId: request.query.frameId,
        nodeIds:
          typeof request.query.nodeIds === "string"
            ? request.query.nodeIds.split(",")
            : undefined,
        maxSize:
          request.query.maxSize === undefined
            ? undefined
            : Number(request.query.maxSize),
      });
      let document = await store.read(input.documentId);
      if (request.query.proposalId && request.query.checkpointId)
        throw new Error("Choose one preview identity");
      if (request.query.proposalId) {
        const proposalId = id.parse(request.query.proposalId);
        const phase = z.enum(["before", "after"]).parse(request.query.phase);
        const preview = await store.previewProposal(
          input.documentId,
          proposalId,
        );
        document = {
          ...document,
          scene: preview[phase].scene,
          revision: preview[phase].revision,
        };
      } else if (request.query.checkpointId) {
        const preview = await store.previewCheckpoint(
          input.documentId,
          id.parse(request.query.checkpointId),
        );
        document = {
          ...document,
          scene: preview.document.scene,
          revision: preview.document.revision,
        };
      }
      const result = await renderInspection(document, input);
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Canvas-Revision", String(result.revision));
      response.type("png").send(result.png);
    } catch (error) {
      next(error);
    }
  });
  app.get("/api/focus", (request, response) =>
    response.json(
      !request.query.documentId ||
        owner.latest?.documentId === request.query.documentId
        ? owner.latest
        : null,
    ),
  );
  app.post("/api/focus", async (request, response, next) => {
    try {
      const input = z
        .object({
          documentId: id,
          nodeIds: z.array(id).max(100),
          actor: z.literal("ui"),
        })
        .strict()
        .parse(request.body);
      response.json(
        await setCanvasFocus(store, input.documentId, input.nodeIds, "ui"),
      );
    } catch (error) {
      next(error);
    }
  });
  app.get("/api/focus/events", (request, response) => {
    response.setHeader("Content-Type", "text/event-stream");
    response.setHeader("Cache-Control", "no-cache");
    response.flushHeaders();
    streams.add(response);
    const write = (state: FocusState) => {
      if (
        !request.query.documentId ||
        request.query.documentId === state.documentId
      )
        response.write(`event: focus\ndata: ${JSON.stringify(state)}\n\n`);
    };
    owner.events.on("focus", write);
    // Reconnect observes the latest focus, including requests made with no window open.
    if (owner.latest) write(owner.latest);
    const timer = setInterval(() => response.write(": keepalive\n\n"), 15000);
    response.on("close", () => {
      clearInterval(timer);
      owner.events.off("focus", write);
      streams.delete(response);
    });
  });
  return () => {
    closeMarks();
    for (const stream of streams) stream.end();
    streams.clear();
  };
}
