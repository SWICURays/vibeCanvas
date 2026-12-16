import type { Server } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CreateMcpExpressAppOptions } from "@modelcontextprotocol/sdk/server/express.js";
import { hostHeaderValidation, localhostHostValidation } from "@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js";
import express from "express";
import { ZodError } from "zod/v3";
import {
  SCENE_SCHEMA_VERSION,
  makeNode,
  type DocumentChange,
  type SceneOperation,
} from "../shared/types.js";
import { exportFigureFrame } from "./export.js";
import {
  captureSourceFromImport,
  captureSourceSummary,
} from "./captures.js";
import { figureSourceFromBundle, figureSourceSummary } from "./figures.js";
import { createAgentCanvasMcpServer } from "./mcp.js";
import { registerWorkspaceRoutes } from "./workspace-api.js";
import { registerInspectionRoutes, subscribeCanvasFocusChanges } from "./inspection.js";
import { subscribeCanvasMarkChanges } from "./canvas-marks.js";
import { registerFontRoutes } from "./fonts.js";
import { registerProjectRoutes } from "./project-api.js";
import { registerWorkbenchRoutes } from "./workbench.js";
import { documentView, type DocumentStore } from "./store.js";
import { MAX_CANVAS_BUNDLE_BYTES } from "../shared/workspace.js";
import {
  createDocumentSchema,
  captureImportRequestSchema,
  figureExportRequestSchema,
  figureImportRequestSchema,
  historyRequestSchema,
  operationBatchSchema,
} from "./validation.js";

export interface HttpRuntime {
  app: express.Express;
  close: () => Promise<void>;
}

export async function createHttpApp(
  store: DocumentStore,
  options: CreateMcpExpressAppOptions = { host: "127.0.0.1" },
): Promise<HttpRuntime> {
  const app = express();
  app.disable("x-powered-by");
  if (options.allowedHosts) app.use(hostHeaderValidation(options.allowedHosts));
  else if (["127.0.0.1", "localhost", "::1"].includes(options.host ?? "127.0.0.1")) app.use(localhostHostValidation());
  const ordinaryJson = express.json({ limit: "24mb" });
  // Strict {bundle,name?} envelope needs room outside the portable file limit.
  // The store checks the complete serialized bundle before opening its assets.
  const bundleJson = express.json({ limit: MAX_CANVAS_BUNDLE_BYTES + 1024 });
  app.use((request, response, next) => {
    const parser = request.method === "POST" && request.path === "/api/documents/import" ? bundleJson : ordinaryJson;
    parser(request, response, next);
  });
  registerWorkspaceRoutes(app, store);
  registerProjectRoutes(app, store);
  registerFontRoutes(app);
  const closeInspection = registerInspectionRoutes(app, store);
  registerWorkbenchRoutes(app, store);

  const activeMcpServers = new Set<ReturnType<typeof createAgentCanvasMcpServer>>();
  const eventStreams = new Set<express.Response>();

  app.all("/mcp", async (request, response, next) => {
    const mcpServer = createAgentCanvasMcpServer(store);
    const mcpTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    activeMcpServers.add(mcpServer);
    const close = () => {
      activeMcpServers.delete(mcpServer);
      void mcpServer.close().catch(() => undefined);
    };
    response.once("close", close);
    try {
      await mcpServer.connect(mcpTransport);
      await mcpTransport.handleRequest(request, response, request.body);
    } catch (error) {
      close();
      next(error);
    }
  });

  app.get("/api/health", (_request, response) => {
    response.json({
      ok: true,
      service: "agent-canvas",
      schemaVersion: SCENE_SCHEMA_VERSION,
      documentOwner: "server",
      mcp: "/mcp",
      buildId: process.env.VIBE_CANVAS_BUILD_ID ?? "dev",
      runtime: process.env.VIBE_CANVAS_DESKTOP === "1" ? "desktop" : "standalone",
    });
  });

  app.get("/api/documents", async (request, response, next) => {
    try {
      response.json(await store.list(request.query.includeArchived === "true"));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/documents", async (request, response, next) => {
    try {
      const { name } = createDocumentSchema.parse(request.body);
      response.status(201).json(documentView(await store.create(name)));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/documents/:id", async (request, response, next) => {
    try {
      response.json(await store.readView(request.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/documents/:id/operations", async (request, response, next) => {
    try {
      const batch = operationBatchSchema.parse(request.body);
      response.json(
        documentView(await store.apply(
          request.params.id,
          batch.operations,
          batch.label,
          batch.expectedRevision,
          "ui",
        )),
      );
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/documents/:id/history", async (request, response, next) => {
    try {
      const { direction, expectedRevision } = historyRequestSchema.parse(request.body);
      response.json(
        documentView(await store.history(
          request.params.id,
          direction,
          expectedRevision,
          "ui",
        )),
      );
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/documents/:id/figure-sources", async (request, response, next) => {
    try {
      const document = await store.readView(request.params.id);
      response.json({
        documentId: document.id,
        revision: document.revision,
        sources: Object.values(document.scene.figureSources).map(
          figureSourceSummary,
        ),
      });
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/documents/:id/figure-sources/import",
    async (request, response, next) => {
      try {
        const input = figureImportRequestSchema.parse(request.body);
        const source = figureSourceFromBundle(input.bundle);
        const current = await store.readView(request.params.id);
        const exists = Boolean(current.scene.figureSources[source.id]);
        const operations: SceneOperation[] = [
          { kind: "upsertFigureSource" as const, source },
        ];
        let nodeId: string | undefined;
        if (!exists && input.node) {
          nodeId = input.node.id;
          operations.push({
            kind: "create" as const,
            parentId: input.node.parentId,
            node: makeNode({
              id: input.node.id,
              name: input.node.name,
              type: "Image",
              x: input.node.x,
              y: input.node.y,
              width: input.node.width,
              height: input.node.height,
              figureSourceId: source.id,
              content: { alt: source.name },
            }),
          });
        }
        const document = await store.apply(
          request.params.id,
          operations,
          exists ? `Update figure source ${source.name}` : `Import figure source ${source.name}`,
          input.expectedRevision,
          "system",
        );
        response.json({
          document: documentView(document),
          source: figureSourceSummary(source),
          created: !exists,
          nodeId,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  app.get("/api/documents/:id/capture-sources", async (request, response, next) => {
    try {
      const document = await store.readView(request.params.id);
      response.json({
        documentId: document.id,
        revision: document.revision,
        sources: Object.values(document.scene.captureSources).map(
          captureSourceSummary,
        ),
      });
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/documents/:id/capture-sources/import",
    async (request, response, next) => {
      try {
        const input = captureImportRequestSchema.parse(request.body);
        const source = await captureSourceFromImport(input.source);
        const current = await store.readView(request.params.id);
        if (current.scene.captureSources[source.id]) {
          throw new Error(
            `Capture source ${source.id} already exists; capture sources are immutable`,
          );
        }
        const operations: SceneOperation[] = [
          { kind: "upsertCaptureSource", source },
        ];
        let nodeId: string | undefined;
        if (input.node) {
          nodeId = input.node.id;
          operations.push({
            kind: "create",
            parentId: input.node.parentId,
            node: makeNode({
              ...input.node,
              type: "Image",
              captureSourceId: source.id,
              captureRole: "reference",
              content: { alt: source.name },
            }),
          });
        }
        const document = await store.apply(
          request.params.id,
          operations,
          `Import capture ${source.name}`,
          input.expectedRevision,
          "ui",
        );
        response.status(201).json({
          document: documentView(document),
          source: captureSourceSummary(source),
          nodeId,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post("/api/documents/:id/exports", async (request, response, next) => {
    try {
      const input = figureExportRequestSchema.parse(request.body);
      const document = await store.read(request.params.id);
      response.json(
        await exportFigureFrame(document, input.frameId, input.widthMm),
      );
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/events", (request, response) => {
    response.setHeader("Content-Type", "text/event-stream");
    response.setHeader("Cache-Control", "no-cache, no-transform");
    response.setHeader("Connection", "keep-alive");
    response.flushHeaders();
    eventStreams.add(response);
    const documentId =
      typeof request.query.document === "string"
        ? request.query.document
        : undefined;
    const onChange = (change: DocumentChange) => {
      if (!documentId || change.id === documentId) {
        response.write(`event: document\ndata: ${JSON.stringify(change)}\n\n`);
      }
    };
    const heartbeat = setInterval(() => response.write(": keepalive\n\n"), 15_000);
    store.on("change", onChange);
    const onLibrary = (change: { revision: number }) => response.write(`event: library\ndata: ${JSON.stringify(change)}\n\n`);
    store.on("library", onLibrary);
    const onProject = (change: { id: string; revision: number }) => response.write(`event: project\ndata: ${JSON.stringify(change)}\n\n`);
    store.on("project", onProject);
    const unsubscribeFocus = subscribeCanvasFocusChanges(store, (focus) => {
      if (!documentId || focus.documentId === documentId)
        response.write(`event: focus\ndata: ${JSON.stringify(focus)}\n\n`);
    });
    const unsubscribeMark = subscribeCanvasMarkChanges(store, (marks) => {
      if (!documentId || marks.documentId === documentId)
        response.write(`event: mark\ndata: ${JSON.stringify(marks)}\n\n`);
    });
    response.write("event: ready\ndata: {}\n\n");
    request.on("close", () => {
      clearInterval(heartbeat);
      store.off("change", onChange);
      store.off("library", onLibrary);
      store.off("project", onProject);
      unsubscribeFocus();
      unsubscribeMark();
      eventStreams.delete(response);
    });
  });

  app.use(
    (
      error: Error,
      _request: express.Request,
      response: express.Response,
      _next: express.NextFunction,
    ) => {
      const message =
        error instanceof ZodError
          ? error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
          : error.message;
      const status = "type" in error && error.type === "entity.too.large" ? 413 : message.includes("Revision conflict")
        ? 409
        : "code" in error && error.code === "ENOENT"
          ? 404
          : 400;
      response.status(status).json({ error: message });
    },
  );

  return {
    app,
    close: async () => {
      closeInspection();
      for (const response of eventStreams) response.end();
      eventStreams.clear();
      await Promise.all(
        [...activeMcpServers].map((server) => server.close().catch(() => undefined)),
      );
      activeMcpServers.clear();
    },
  };
}

export function stopServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
