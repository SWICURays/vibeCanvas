import type { Express, Request, Response, NextFunction } from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { documentView, type DocumentStore } from "./store.js";
import { newSceneNodeSchema, sceneOperationSchema } from "./validation.js";
import { tokenStyleSchema } from "./library.js";

const storageId = z.string().regex(/^[a-zA-Z0-9_-]+$/).max(160);
// Scene references share the node owner contract, not filesystem identifier rules.
const sceneId = newSceneNodeSchema.shape.id;
const revision = z.number().int().positive();
const name = z.string().trim().min(1).max(120);
const lifecycle = z.object({ action: z.enum(["rename", "duplicate", "archive", "restore"]), name: name.optional(), expectedRevision: revision }).strict();
const proposalCreate = z.object({ name, expectedRevision: revision, operations: z.array(sceneOperationSchema).min(1).max(500) }).strict();
const proposalDecision = z.object({ decision: z.enum(["accept", "reject", "delete"]), expectedRevision: revision }).strict();
const checkpointCreate = z.object({ name, expectedRevision: revision }).strict();
const checkpointAction = z.object({ action: z.enum(["restore", "duplicate", "delete"]), expectedRevision: revision, name: name.optional() }).strict();
const importRequest = z.object({ bundle: z.unknown(), name: name.optional() }).strict();
const libraryRevision = z.number().int().nonnegative();
const librarySave = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("template"), name, expectedLibraryRevision: libraryRevision, documentId: storageId, expectedRevision: revision, selectedIds: z.array(sceneId).max(500), selectedConnectorIds: z.array(sceneId).max(500).optional() }).strict(),
  z.object({ kind: z.literal("token"), name, expectedLibraryRevision: libraryRevision, style: tokenStyleSchema }).strict(),
]);
const libraryUpdate = z.object({ expectedLibraryRevision: libraryRevision, name: name.optional(), style: tokenStyleSchema.optional(), documentId: storageId.optional(), expectedRevision: revision.optional(), selectedIds: z.array(sceneId).max(500).optional(), selectedConnectorIds: z.array(sceneId).max(500).optional() }).strict();
const libraryApply = z.object({ expectedRevision: revision, selectedIds: z.array(sceneId).max(500).optional(), parentId: sceneId.nullable().optional(), x: z.number().finite().optional(), y: z.number().finite().optional() }).strict();
const output = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> });

export function registerWorkspaceRoutes(app: Express, store: DocumentStore): void {
  const route = (run: (request: Request, response: Response) => Promise<void>) => (request: Request, response: Response, next: NextFunction) => { void run(request, response).catch(next); };
  app.get("/api/library", route(async (_request, response) => { response.json(await store.listLibrary()); }));
  app.post("/api/library", route(async (request, response) => { response.status(201).json(await store.saveLibraryItem(librarySave.parse(request.body))); }));
  app.patch("/api/library/:itemId", route(async (request, response) => { response.json(await store.updateLibraryItem(storageId.parse(request.params.itemId), libraryUpdate.parse(request.body))); }));
  app.delete("/api/library/:itemId", route(async (request, response) => { const input = z.object({ expectedLibraryRevision: libraryRevision }).strict().parse(request.body); response.json(await store.deleteLibraryItem(storageId.parse(request.params.itemId), input.expectedLibraryRevision)); }));
  app.post("/api/documents/:id/library/:itemId/instantiate", route(async (request, response) => {
    const result = await store.applyLibraryItem(storageId.parse(request.params.id), storageId.parse(request.params.itemId), libraryApply.parse(request.body)); response.json({ ...result, document: documentView(result.document) });
  }));
  app.post("/api/documents/import", route(async (request, response) => {
    const input = importRequest.parse(request.body);
    response.status(201).json({ document: documentView(await store.importBundle(input.bundle, input.name)) });
  }));
  app.post("/api/documents/:id/lifecycle", route(async (request, response) => {
    response.json({ document: documentView(await store.lifecycle(storageId.parse(request.params.id), lifecycle.parse(request.body))) });
  }));
  app.get("/api/documents/:id/bundle", route(async (request, response) => {
    const documentId = storageId.parse(request.params.id);
    response.setHeader("Content-Disposition", `attachment; filename="${documentId}.vibecanvas"`);
    response.json(await store.exportBundle(documentId));
  }));
  app.post("/api/documents/:id/backup", route(async (request, response) => {
    const input = z.object({ expectedRevision: revision }).strict().parse(request.body);
    response.status(201).json({ backup: await store.createBackup(storageId.parse(request.params.id), input.expectedRevision) });
  }));
  app.get("/api/documents/:id/backups", route(async (request, response) => { response.json({ backups: await store.listBackups(storageId.parse(request.params.id)) }); }));
  app.post("/api/documents/backups/:backupId/restore", route(async (request, response) => {
    const input = z.object({ name: name.optional() }).strict().parse(request.body ?? {});
    response.status(201).json({ document: documentView(await store.restoreBackup(storageId.parse(request.params.backupId), input.name)) });
  }));
  app.get("/api/documents/:id/proposals", route(async (request, response) => {
    const document = await store.readView(storageId.parse(request.params.id)); response.json({ documentId: document.id, revision: document.revision, proposals: Object.values(document.proposals ?? {}) });
  }));
  app.post("/api/documents/:id/proposals", route(async (request, response) => {
    const input = proposalCreate.parse(request.body);
    const result = await store.createProposal(storageId.parse(request.params.id), input.name, input.operations, input.expectedRevision, "ui");
    response.status(201).json({ document: documentView(result.document), proposal: result.proposal });
  }));
  app.get("/api/documents/:id/proposals/:proposalId", route(async (request, response) => { response.json(await store.previewProposal(storageId.parse(request.params.id), storageId.parse(request.params.proposalId))); }));
  app.post("/api/documents/:id/proposals/:proposalId/decision", route(async (request, response) => {
    const input = proposalDecision.parse(request.body);
    response.json({ document: documentView(await store.decideProposal(storageId.parse(request.params.id), storageId.parse(request.params.proposalId), input.decision, input.expectedRevision, "ui")) });
  }));
  app.get("/api/documents/:id/checkpoints", route(async (request, response) => {
    const document = await store.readView(storageId.parse(request.params.id)); response.json({ documentId: document.id, revision: document.revision, checkpoints: Object.values(document.checkpoints ?? {}) });
  }));
  app.post("/api/documents/:id/checkpoints", route(async (request, response) => {
    const input = checkpointCreate.parse(request.body);
    const result = await store.createCheckpoint(storageId.parse(request.params.id), input.name, input.expectedRevision);
    response.status(201).json({ document: documentView(result.document), checkpoint: result.checkpoint });
  }));
  app.get("/api/documents/:id/checkpoints/:checkpointId", route(async (request, response) => { response.json(await store.previewCheckpoint(storageId.parse(request.params.id), storageId.parse(request.params.checkpointId))); }));
  app.post("/api/documents/:id/checkpoints/:checkpointId/action", route(async (request, response) => {
    const input = checkpointAction.parse(request.body);
    response.json({ document: documentView(await store.checkpointAction(storageId.parse(request.params.id), storageId.parse(request.params.checkpointId), input.action, input.expectedRevision, input.name)) });
  }));
}

export function registerWorkspaceTools(server: McpServer, store: DocumentStore): void {
  server.registerTool("list_library", { description: "List reusable frozen templates and style tokens, their versions and current copy usage without image payloads.", inputSchema: z.object({}).strict(), annotations: { readOnlyHint: true } }, async () => output(await store.listLibrary()));
  server.registerTool("save_library_item", { description: "Save a selected node/connector dependency closure as a reusable template, or save an explicit style token. Does not change source documents.", inputSchema: z.object({ item: librarySave }).strict(), annotations: { destructiveHint: false } }, async ({ item }) => output(await store.saveLibraryItem(item)));
  server.registerTool("change_library_item", { description: "Update a library item to the next version or delete its definition. Existing copies are not changed; usage versions show affected documents.", inputSchema: z.object({ action: z.enum(["update", "delete"]), itemId: storageId, changes: libraryUpdate }).strict(), annotations: { destructiveHint: false } }, async ({ action, itemId, changes }) => output(action === "delete" ? await store.deleteLibraryItem(itemId, changes.expectedLibraryRevision) : await store.updateLibraryItem(itemId, changes)));
  server.registerTool("apply_library_item", { description: "Insert a self-contained template with remapped identities, or explicitly apply a style token to selected nodes; one revision and undo step.", inputSchema: libraryApply.extend({ documentId: storageId, itemId: storageId }), annotations: { destructiveHint: false } }, async ({ documentId, itemId, ...input }) => {
    const result = await store.applyLibraryItem(documentId, itemId, input, "mcp"); return output({ documentId, revision: result.document.revision, selectedIds: result.selectedIds, selectedConnectorIds: result.selectedConnectorIds });
  });
  server.registerTool("document_lifecycle", { description: "Rename, duplicate, archive or restore a document. Archive is recoverable; duplicates receive a new identity.", inputSchema: lifecycle.extend({ documentId: storageId }), annotations: { destructiveHint: false } }, async ({ documentId, ...input }) => {
    const document = await store.lifecycle(documentId, input, "mcp"); return output({ document: { ...documentView(document), scene: undefined } });
  });
  server.registerTool("export_document_bundle", { description: "Export only the explicitly chosen PAGE with its history, checkpoints, proposals and each asset once. Use export_project_bundle or native Save for all pages in the project.", inputSchema: z.object({ documentId: storageId }).strict(), annotations: { readOnlyHint: true } }, async ({ documentId }) => output(await store.exportBundle(documentId)));
  server.registerTool("import_document_bundle", { description: "Validate and import a portable page or multi-page project bundle as NEW identities, preserving all included history. Never overwrites existing work. Use list_projects to discover the imported hierarchy.", inputSchema: importRequest, annotations: { destructiveHint: false } }, async ({ bundle, name }) => {
    const document = await store.importBundle(bundle, name); return output({ documentId: document.id, revision: document.revision });
  });
  server.registerTool("document_backup", { description: "Create/list local portable backups or restore a backup into a new document. Backups survive document edits and preserve hashes.", inputSchema: z.object({ action: z.enum(["create", "list", "restore"]), documentId: storageId.optional(), backupId: storageId.optional(), expectedRevision: revision.optional(), name: name.optional() }).strict(), annotations: { destructiveHint: false } }, async (input) => {
    if (input.action === "restore") { const document = await store.restoreBackup(storageId.parse(input.backupId), input.name); return output({ documentId: document.id, revision: document.revision }); }
    if (input.action === "list") return output({ backups: await store.listBackups(storageId.parse(input.documentId)) });
    return output({ backup: await store.createBackup(storageId.parse(input.documentId), revision.parse(input.expectedRevision)) });
  });
  server.registerTool("create_proposal", { description: "Freeze a validated alternative and semantic diff without changing the live scene. Acceptance is a separate revision-guarded operation.", inputSchema: proposalCreate.extend({ documentId: storageId }), annotations: { destructiveHint: false } }, async ({ documentId, name, operations, expectedRevision }) => {
    const result = await store.createProposal(documentId, name, operations, expectedRevision); return output({ documentId, revision: result.document.revision, proposal: result.proposal });
  });
  server.registerTool("review_proposal", { description: "List/get proposal metadata and exact semantic changes, or accept/reject/delete a proposal. Acceptance fails on stale scene content, never rebases silently.", inputSchema: z.object({ action: z.enum(["list", "get", "accept", "reject", "delete"]), documentId: storageId, proposalId: storageId.optional(), expectedRevision: revision.optional() }).strict(), annotations: { destructiveHint: false } }, async (input) => {
    if (input.action === "list") { const document = await store.readView(input.documentId); return output({ revision: document.revision, proposals: Object.values(document.proposals ?? {}) }); }
    if (input.action === "get") { const preview = await store.previewProposal(input.documentId, storageId.parse(input.proposalId)); return output({ proposal: preview.proposal, diff: preview.diff, previewUrl: `/api/documents/${input.documentId}/proposals/${input.proposalId}` }); }
    const document = await store.decideProposal(input.documentId, storageId.parse(input.proposalId), input.action, revision.parse(input.expectedRevision)); return output({ documentId: document.id, revision: document.revision, proposals: documentView(document).proposals });
  });
  server.registerTool("document_checkpoint", { description: "Create/list/compare named scene checkpoints; restore as one undoable change, duplicate as a new alternative, or delete the checkpoint.", inputSchema: z.object({ action: z.enum(["create", "list", "get", "restore", "duplicate", "delete"]), documentId: storageId, checkpointId: storageId.optional(), expectedRevision: revision.optional(), name: name.optional() }).strict(), annotations: { destructiveHint: false } }, async (input) => {
    if (input.action === "list") { const document = await store.readView(input.documentId); return output({ revision: document.revision, checkpoints: Object.values(document.checkpoints ?? {}) }); }
    if (input.action === "get") { const preview = await store.previewCheckpoint(input.documentId, storageId.parse(input.checkpointId)); return output({ checkpoint: preview.checkpoint, diff: preview.diff, previewUrl: `/api/documents/${input.documentId}/checkpoints/${input.checkpointId}` }); }
    if (input.action === "create") { const result = await store.createCheckpoint(input.documentId, name.parse(input.name), revision.parse(input.expectedRevision), "mcp"); return output({ documentId: input.documentId, revision: result.document.revision, checkpoint: result.checkpoint }); }
    const document = await store.checkpointAction(input.documentId, storageId.parse(input.checkpointId), input.action, revision.parse(input.expectedRevision), input.name, "mcp"); return output({ documentId: document.id, revision: document.revision, checkpoints: documentView(document).checkpoints });
  });
}
