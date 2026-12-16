import { mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod/v3";
import type { CanvasDocument, OperationSource } from "../shared/types.js";
import type { CanvasProject, PageTarget, ProjectBundle, ProjectSummary } from "../shared/projects.js";
import { serializeCanvasBundle } from "./assets.js";
import type { DocumentStore } from "./store.js";

export const projectIdSchema = z.string().regex(/^[a-zA-Z0-9_-]+$/).max(160);
export const projectNameSchema = z.string().trim().min(1).max(120);
const revision = z.number().int().positive();
const projectSchema = z.object({ format: z.literal("vibe-canvas-project"), version: z.literal(1), id: projectIdSchema,
  name: projectNameSchema, revision, createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
  pageIds: z.array(projectIdSchema).min(1).max(500), archivedAt: z.string().datetime().optional(),
}).strict().refine(project => new Set(project.pageIds).size === project.pageIds.length, "Duplicate page identity");
const bundleSchema = z.object({ format: z.literal("vibe-canvas-project"), version: z.literal(1), project: projectSchema,
  pages: z.array(z.unknown()).min(1).max(500), assets: z.record(z.string()),
}).strict();

/** Owns project membership/order; DocumentStore remains the only scene writer. */
export class ProjectStore {
  private readonly queues = new Map<string, Promise<unknown>>();
  constructor(private readonly store: DocumentStore, private readonly directory = path.join(store.directory, "projects")) {}

  private file(id: string) { return path.join(this.directory, `${projectIdSchema.parse(id)}.json`); }
  private async serialized<T>(id: string, run: () => Promise<T>): Promise<T> {
    const task = (this.queues.get(id) ?? Promise.resolve()).catch(() => undefined).then(run);
    this.queues.set(id, task);
    try { return await task; } finally { if (this.queues.get(id) === task) this.queues.delete(id); }
  }
  async withPageWrite<T>(pageId: string, run: () => Promise<T>, explicitProjectId?: string): Promise<T> {
    const manifest = (await this.manifests()).find(project => project.pageIds.includes(pageId));
    const projectId = manifest?.id ?? pageId;
    if (explicitProjectId && explicitProjectId !== projectId) throw new Error("Page is outside this project");
    return this.serialized(projectId, run);
  }
  async adoptPageProject(projectId: string, pageId: string): Promise<void> {
    const project = await this.read(projectId);
    if (!project.pageIds.includes(pageId)) throw new Error("Page is outside this project");
    if (!(await this.manifests()).some(project => project.id === projectId)) await this.save(this.manifest(project));
  }
  async manifests(): Promise<CanvasProject[]> {
    const files = await readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return [] as string[];
    });
    const projects = await Promise.all(files.filter(file => file.endsWith(".json")).map(async file => {
      const project = projectSchema.parse(JSON.parse(await readFile(path.join(this.directory, file), "utf8")));
      if (`${project.id}.json` !== file) throw new Error("Project identity mismatch");
      return project;
    }));
    const members = projects.flatMap(project => project.pageIds);
    if (new Set(members).size !== members.length) throw new Error("A page belongs to more than one project");
    return projects;
  }
  async list(includeArchived = false): Promise<ProjectSummary[]> {
    const manifests = await this.manifests();
    const documents = await this.store.pageSummaries(manifests.flatMap(project => project.pageIds));
    const byId = new Map(documents.map(document => [document.id, document]));
    const covered = new Set(manifests.flatMap(project => project.pageIds));
    const legacy: CanvasProject[] = documents.filter(document => !covered.has(document.id)).map(document => ({
      format: "vibe-canvas-project", version: 1, id: document.id, name: document.name, revision: 1,
      createdAt: document.updatedAt, updatedAt: document.updatedAt, pageIds: [document.id],
      ...(document.archivedAt ? { archivedAt: document.archivedAt } : {}),
    }));
    return [...manifests, ...legacy].filter(project => includeArchived || !project.archivedAt).map(project => {
      const pages = project.pageIds.map(id => {
        const page = byId.get(id);
        if (!page) throw new Error(`Project ${project.id} is missing page ${id}`);
        return page;
      });
      return { ...project, pages, updatedAt: pages.reduce((latest, page) => page.updatedAt > latest ? page.updatedAt : latest, project.updatedAt) };
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async read(id: string): Promise<ProjectSummary> {
    projectIdSchema.parse(id);
    const project = (await this.list(true)).find(project => project.id === id);
    if (!project) throw new Error(`Project ${id} does not exist`);
    return project;
  }
  async resolvePage(pageId: string): Promise<ProjectSummary> {
    projectIdSchema.parse(pageId);
    const project = (await this.list(true)).find(project => project.pageIds.includes(pageId));
    if (!project) throw new Error(`Page ${pageId} does not belong to a project`);
    return project;
  }
  async target(input: { projectId?: string; pageId?: string; documentId?: string }): Promise<PageTarget> {
    const pageId = input.pageId ?? input.documentId;
    if (!pageId) throw new Error("Specify projectId and pageId; list_projects discovers pages");
    if (input.pageId && input.documentId && input.pageId !== input.documentId) throw new Error("Conflicting pageId and documentId");
    const project = await this.resolvePage(pageId);
    if (input.projectId && input.projectId !== project.id) throw new Error("Page does not belong to the specified project");
    if (project.pageIds.length > 1 && (!input.projectId || !input.pageId)) throw new Error("This project has multiple pages. Specify both projectId and pageId explicitly; never infer the active canvas");
    return { projectId: project.id, pageId };
  }
  async assertWritable(pageId: string): Promise<void> {
    const manifest = (await this.manifests()).find(project => project.pageIds.includes(pageId));
    if (manifest?.archivedAt) throw new Error("Project is archived; restore it before editing");
  }
  async assertCanArchive(pageId: string): Promise<void> {
    const manifest = (await this.manifests()).find(project => project.pageIds.includes(pageId));
    if (!manifest) return; // Legacy single-document archive remains a project archive.
    const project = await this.read(manifest.id);
    if (project.pages.filter(page => !page.archivedAt).length <= 1) throw new Error("Keep at least one active page; archive the project instead");
  }
  private check(project: CanvasProject, expected: number, writable = true) {
    if (project.revision !== expected) throw new Error(`Revision conflict: expected project ${expected}, found ${project.revision}`);
    if (writable && project.archivedAt) throw new Error("Project is archived; restore it before editing");
  }
  private async save(project: CanvasProject): Promise<void> {
    projectSchema.parse(project);
    await mkdir(this.directory, { recursive: true });
    const target = this.file(project.id), temporary = `${target}.${crypto.randomUUID()}.tmp`;
    const handle = await open(temporary, "wx");
    try {
      await handle.writeFile(JSON.stringify(project)); await handle.sync(); await handle.close(); await rename(temporary, target);
    } catch (error) { await handle.close().catch(() => undefined); await unlink(temporary).catch(() => undefined); throw error; }
    const directory = await open(this.directory, "r").catch(() => undefined);
    if (directory) { await directory.sync().catch(() => undefined); await directory.close().catch(() => undefined); }
    this.store.emit("project", { id: project.id, revision: project.revision });
  }
  private manifest({ pages: _pages, ...project }: ProjectSummary): CanvasProject { return project; }
  async create(name: string): Promise<ProjectSummary> {
    const now = new Date().toISOString(), id = crypto.randomUUID();
    const page = await this.store.stagePage("Page 1");
    try { await this.save({ format: "vibe-canvas-project", version: 1, id, name: projectNameSchema.parse(name), revision: 1,
      createdAt: now, updatedAt: now, pageIds: [page.id] }); }
    catch (error) { await this.store.discardStagedPage(page.id); throw error; }
    return this.read(id);
  }
  async createPage(projectId: string, name: string, expectedProjectRevision: number, duplicatePageId?: string): Promise<ProjectSummary> {
    return this.serialized(projectId, async () => {
      const project = await this.read(projectId); this.check(project, expectedProjectRevision);
      if (project.pageIds.length >= 500) throw new Error("Project page limit reached");
      if (duplicatePageId && !project.pageIds.includes(duplicatePageId)) throw new Error("Source page is outside this project");
      const original = duplicatePageId ? await this.store.read(duplicatePageId) : undefined;
      if (original) delete original.archivedAt;
      const page = await this.store.stagePage(projectNameSchema.parse(name), original);
      try { await this.save({ ...this.manifest(project), revision: project.revision + 1, updatedAt: new Date().toISOString(), pageIds: [...project.pageIds, page.id] }); }
      catch (error) { await this.store.discardStagedPage(page.id); throw error; }
      return this.read(projectId);
    });
  }
  async change(projectId: string, input: { action: "rename" | "archive" | "restore" | "reorder"; expectedProjectRevision: number; name?: string; pageIds?: string[] }): Promise<ProjectSummary> {
    return this.serialized(projectId, async () => {
      const current = await this.read(projectId); this.check(current, input.expectedProjectRevision, input.action !== "restore");
      const project = this.manifest(current);
      if (input.action === "restore" && current.archivedAt && !(await this.manifests()).some(project => project.id === projectId)) {
        const page = current.pages[0];
        await this.store.restoreLegacyPage(page.id, page.revision);
      }
      if (input.action === "rename") project.name = projectNameSchema.parse(input.name);
      else if (input.action === "archive") project.archivedAt = new Date().toISOString();
      else if (input.action === "restore") delete project.archivedAt;
      else {
        const ids = z.array(projectIdSchema).parse(input.pageIds);
        if (ids.length !== project.pageIds.length || new Set(ids).size !== ids.length || ids.some(id => !project.pageIds.includes(id))) throw new Error("Reorder must contain every project page exactly once");
        project.pageIds = ids;
      }
      project.revision++; project.updatedAt = new Date().toISOString(); await this.save(project);
      return this.read(projectId);
    });
  }
  async changePage(projectId: string, pageId: string, input: { action: "rename" | "archive" | "restore"; expectedRevision: number; name?: string }, source: OperationSource = "ui"): Promise<ProjectSummary> {
      const current = await this.read(projectId);
      if (!current.pageIds.includes(pageId)) throw new Error("Page is outside this project");
      if (current.archivedAt) throw new Error("Project is archived; restore it before editing");
      if (input.action === "rename") projectNameSchema.parse(input.name);
      if (input.action === "archive" && current.pages.filter(page => !page.archivedAt).length <= 1) throw new Error("Keep at least one active page; archive the project instead");
      await this.store.lifecycle(pageId, input, source, projectId);
      return this.read(projectId);
  }
  async bundle(projectId: string): Promise<ProjectBundle> {
    return this.serialized(projectId, async () => {
      const project = await this.read(projectId);
      const pages = await Promise.all(project.pageIds.map(id => this.store.exportBundle(id)));
      const after = await this.read(projectId);
      if (after.revision !== project.revision || pages.some((bundle, index) => (bundle.document as CanvasDocument).revision !== after.pages[index]?.revision)) throw new Error("Project changed during export; retry against current pages");
      const assets = Object.assign({}, ...pages.map(page => page.assets)) as Record<string, string>;
      if (Object.keys(assets).length > 1_000) throw new Error("Project has too many assets for a portable bundle");
      const bundle: ProjectBundle = { format: "vibe-canvas-project", version: 1, project: this.manifest(project),
        pages: pages.map(page => ({ ...page, assets: {} })), assets };
      serializeCanvasBundle(bundle); return bundle;
    });
  }
  async import(value: unknown, name?: string): Promise<ProjectSummary> {
    serializeCanvasBundle(value);
    const bundle = bundleSchema.parse(value);
    if (bundle.pages.length !== bundle.project.pageIds.length) throw new Error("Project bundle page count mismatch");
    // Validate every page and all historical assets before creating any page.
    const originals = await Promise.all(bundle.pages.map(page => {
      if (!page || typeof page !== "object" || Array.isArray(page)) throw new Error("Invalid project page bundle");
      if (!('assets' in page) || !page.assets || typeof page.assets !== "object" || Object.keys(page.assets).length) throw new Error("Project page assets must use the shared project asset table");
      return this.store.validateBundle({ ...page, assets: bundle.assets });
    }));
    if (originals.some((page, index) => page.id !== bundle.project.pageIds[index])) throw new Error("Project bundle page identity/order mismatch");
    if (!bundle.project.archivedAt && originals.every(page => page.archivedAt)) throw new Error("An active project needs an active page");
    const pages: CanvasDocument[] = [];
    const now = new Date().toISOString(), id = crypto.randomUUID();
    const importedName = projectNameSchema.parse(name ?? bundle.project.name);
    try {
      for (const original of originals) pages.push(await this.store.stagePage(original.name, original));
      await this.save({ ...bundle.project, id, name: importedName, revision: 1,
        createdAt: now, updatedAt: now, pageIds: pages.map(page => page.id) });
    } catch (error) { for (const page of pages) await this.store.discardStagedPage(page.id); throw error; }
    return this.read(id);
  }
}
