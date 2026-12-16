import type { Express, Request, Response, NextFunction } from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { documentView, type DocumentStore } from "./store.js";
import { projectIdSchema as id, projectNameSchema as name } from "./projects.js";
import { figureSourceSummary } from "./figures.js";
import { captureSourceSummary } from "./captures.js";

const revision = z.number().int().positive();
const createPage = z.object({ name, expectedProjectRevision: revision, duplicatePageId: id.optional() }).strict();
const projectChange = z.object({ action: z.enum(["rename", "archive", "restore", "reorder"]), expectedProjectRevision: revision,
  name: name.optional(), pageIds: z.array(id).min(1).max(500).optional(),
}).strict();
const pageChange = z.object({ action: z.enum(["rename", "archive", "restore"]), expectedRevision: revision, name: name.optional() }).strict();
const output = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> });

export function registerProjectRoutes(app: Express, store: DocumentStore) {
  const route = (run: (request: Request, response: Response) => Promise<void>) => (request: Request, response: Response, next: NextFunction) => { void run(request, response).catch(next); };
  app.get("/api/projects", route(async (request, response) => { response.json(await store.projects.list(request.query.includeArchived === "true")); }));
  app.post("/api/projects", route(async (request, response) => {
    const input = z.object({ name }).strict().parse(request.body);
    response.status(201).json(await store.projects.create(input.name));
  }));
  app.get("/api/projects/:id", route(async (request, response) => { response.json(await store.projects.read(id.parse(request.params.id))); }));
  app.post("/api/projects/:id/pages", route(async (request, response) => {
    const input = createPage.parse(request.body);
    response.status(201).json(await store.projects.createPage(id.parse(request.params.id), input.name, input.expectedProjectRevision, input.duplicatePageId));
  }));
  app.post("/api/projects/:id/lifecycle", route(async (request, response) => { response.json(await store.projects.change(id.parse(request.params.id), projectChange.parse(request.body))); }));
  app.post("/api/projects/:id/pages/:pageId/lifecycle", route(async (request, response) => {
    response.json(await store.projects.changePage(id.parse(request.params.id), id.parse(request.params.pageId), pageChange.parse(request.body)));
  }));
  app.get("/api/projects/:id/bundle", route(async (request, response) => {
    const projectId = id.parse(request.params.id);
    response.setHeader("Content-Disposition", `attachment; filename="${projectId}.vibecanvas"`);
    response.json(await store.projects.bundle(projectId));
  }));
  app.get("/api/documents/:id/project-bundle", route(async (request, response) => {
    const project = await store.projects.resolvePage(id.parse(request.params.id));
    response.setHeader("Content-Disposition", `attachment; filename="${project.id}.vibecanvas"`);
    response.json(await store.projects.bundle(project.id));
  }));
}

export function registerProjectTools(server: McpServer, store: DocumentStore) {
  server.registerTool("list_projects", { description: "List local projects and their ordered pages, stable projectId/pageId identities, page revisions and archive state. Legacy documents appear as single-page projects without rewriting their scenes or history.", inputSchema: z.object({ includeArchived: z.boolean().default(false) }).strict(), annotations: { readOnlyHint: true } }, async ({ includeArchived }) => output({ projects: await store.projects.list(includeArchived) }));
  server.registerTool("create_project", { description: "Create a local project with a blank first page and independent page history.", inputSchema: z.object({ name }).strict(), annotations: { destructiveHint: false } }, async ({ name }) => output({ project: await store.projects.create(name) }));
  server.registerTool("create_page", { description: "Add a blank named page within an existing project. Optionally duplicate a page from that same project, retaining its scene/history/checkpoints/proposals under a new page identity. Other pages are unchanged. Read the returned project to discover the new pageId.", inputSchema: createPage.extend({ projectId: id }), annotations: { destructiveHint: false } }, async ({ projectId, name, expectedProjectRevision, duplicatePageId }) => output({ project: await store.projects.createPage(projectId, name, expectedProjectRevision, duplicatePageId) }));
  server.registerTool("open_page", { description: "Read an explicitly identified page within a project. Returns current scene/revision and history metadata, not historical scene blobs. This does not select a global write target; use both identities in every subsequent page tool.", inputSchema: z.object({ projectId: id, pageId: id }).strict(), annotations: { readOnlyHint: true } }, async (input) => {
    const target = await store.projects.target(input);
    const document = await store.readView(target.pageId);
    const scene = { ...document.scene,
      figureSources: Object.fromEntries(Object.entries(document.scene.figureSources).map(([id, source]) => [id, figureSourceSummary(source)])),
      captureSources: Object.fromEntries(Object.entries(document.scene.captureSources).map(([id, source]) => [id, captureSourceSummary(source)])),
    };
    return output({ ...target, document: { ...document, scene }, editorUrl: `${process.env.AGENT_CANVAS_ORIGIN ?? "http://127.0.0.1:4173"}/?document=${encodeURIComponent(target.pageId)}` });
  });
  server.registerTool("project_lifecycle", { description: "Rename, recoverably archive/restore, or reorder every page in a project. Metadata uses expectedProjectRevision, separate from individual page revisions. Reordering cannot move pages between projects.", inputSchema: projectChange.extend({ projectId: id }), annotations: { destructiveHint: false } }, async ({ projectId, ...input }) => output({ project: await store.projects.change(projectId, input) }));
  server.registerTool("page_lifecycle", { description: "Rename, recoverably archive or restore a page within its project. Keep at least one active page. Page history/content is never deleted; duplicate via create_page with duplicatePageId.", inputSchema: pageChange.extend({ projectId: id, pageId: id }), annotations: { destructiveHint: false } }, async ({ projectId, pageId, ...input }) => output({ project: await store.projects.changePage(projectId, pageId, input, "mcp") }));
  server.registerTool("export_project_bundle", { description: "Export the whole project: ordered pages, each scene/undo/redo/checkpoints/proposals and verified assets. Review marks and workspace library definitions remain separate. File limit 128 MiB; prefer editor save for large projects.", inputSchema: z.object({ projectId: id }).strict(), annotations: { readOnlyHint: true } }, async ({ projectId }) => output(await store.projects.bundle(projectId)));
}

type ToolResult = { content: Array<{ type: string; text?: string; [key: string]: unknown }>; structuredContent?: Record<string, unknown>; [key: string]: unknown };
type Registration = (name: string, config: { inputSchema?: z.AnyZodObject; description?: string; [key: string]: unknown }, callback: (args: Record<string, unknown>, extra: unknown) => Promise<ToolResult>) => unknown;

/** One ingress gate covers all existing semantic page tools, including nested library sources. */
export function scopePageTools(server: McpServer, store: DocumentStore) {
  const register = server.registerTool.bind(server) as unknown as Registration;
  const scoped: Registration = (toolName, config, callback) => {
    const direct = config.inputSchema?.shape.documentId;
    const nested = toolName === "save_library_item" ? "item" : toolName === "change_library_item" ? "changes" : undefined;
    if (!direct && !nested) return register(toolName, config, callback);
    const inputSchema = config.inputSchema!.extend({ projectId: id.optional(), pageId: id.optional(), ...(direct ? { documentId: direct.optional() } : {}) });
    return register(toolName, { ...config, inputSchema,
      description: `${config.description ?? ""} Page scope: supply projectId and pageId for multi-page projects. documentId is a legacy alias only for single-page projects. UI navigation never determines the write target.`,
    }, async (args, extra) => {
      const payload = nested ? args[nested] as Record<string, unknown> : args;
      const documentId = payload?.documentId as string | undefined;
      // Token-only library updates and backup restore have no page target.
      if (!documentId && !args.pageId && (nested || direct?.isOptional())) return callback(args, extra);
      const target = await store.projects.target({ projectId: args.projectId as string | undefined, pageId: args.pageId as string | undefined, documentId });
      const { projectId: _project, pageId: _page, ...normalized } = args;
      if (nested) normalized[nested] = { ...payload, documentId: target.pageId };
      else normalized.documentId = target.pageId;
      const result = await callback(normalized, extra);
      if (!result.structuredContent || (!args.projectId && !args.pageId)
        || ["vibe-canvas", "vibe-canvas-project"].includes(String(result.structuredContent.format))) return result;
      const structuredContent = { ...result.structuredContent, target };
      return { ...result, structuredContent, content: result.content.map(item => item.type === "text" && item.text === JSON.stringify(result.structuredContent, null, 2)
        || item.type === "text" && item.text === JSON.stringify(result.structuredContent)
        ? { ...item, text: JSON.stringify(structuredContent, null, 2) } : item) };
    });
  };
  server.registerTool = scoped as unknown as typeof server.registerTool;
}
