import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDemoDocument } from "../domain/demo.js";
import { migrateDocument } from "../domain/migration.js";
import { applySceneOperations, emptyScene, validateScene } from "../domain/scene.js";
import {
  SCENE_SCHEMA_VERSION,
  type CanvasDocument,
  type DocumentChange,
  type DocumentSnapshot,
  type DocumentSummary,
  type DocumentView,
  type OperationSource,
  type SceneOperation,
  type Scene,
  type CaptureSource,
} from "../shared/types.js";
import type { BackupSummary, CanvasBundle, CheckpointPreview, CheckpointSummary, DocumentLifecycleRequest, ProposalPreview, ProposalSummary, LibraryItem, LibrarySnapshot, LibrarySaveRequest, LibraryUpdateRequest, LibraryApplyRequest, LibraryUsage } from "../shared/workspace.js";
import { parseDocument, parseDocumentView } from "./validation.js";
import { assertFigureSource } from "./figures.js";
import { assertCaptureSource } from "./captures.js";
import { DocumentAssets, serializeCanvasBundle } from "./assets.js";
import { diffScenes, sceneHash } from "./workspace.js";
import { createClipboardPayload } from "../domain/clipboard.js";
import { libraryPlan, librarySchema, tokenStyleSchema } from "./library.js";
import { ProjectStore } from "./projects.js";

export function documentView(document: CanvasDocument): DocumentView {
  const hash = document.proposals ? sceneHash(document.scene) : undefined;
  return { ...document,
    undo: document.undo.map(({ scene: _scene, ...metadata }) => metadata),
    redo: document.redo.map(({ scene: _scene, ...metadata }) => metadata),
    ...(document.checkpoints ? { checkpoints: Object.fromEntries(Object.entries(document.checkpoints).map(([id, { scene: _scene, ...entry }]) => [id, entry])) } : {}),
    ...(document.proposals ? { proposals: Object.fromEntries(Object.entries(document.proposals).map(([id, { baseScene: _base, proposedScene: _proposed, ...entry }]) => [id, { ...entry, stale: entry.status === "pending" && entry.baseSceneHash !== hash }])) } : {}),
  };
}

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const DEFAULT_DATA_DIR =
  process.env.AGENT_CANVAS_DATA_DIR ??
  path.join(REPO_ROOT, ".agent-canvas", "documents");

export class DocumentStore extends EventEmitter {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly assets: DocumentAssets;
  readonly projects: ProjectStore;

  constructor(readonly directory = DEFAULT_DATA_DIR) {
    super();
    this.assets = new DocumentAssets(path.join(directory, "assets"));
    this.projects = new ProjectStore(this);
  }

  async init(seedDemo = true): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    if (seedDemo) {
      const docs = await this.list(true);
      if (!docs.length) await this.write(createDemoDocument());
    }
  }

  private file(id: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid document id");
    const legacy = path.join(this.directory, `${id}.json`);
    const page = path.join(this.directory, "pages", `${id}.json`);
    return existsSync(legacy) || !existsSync(page) ? legacy : page;
  }

  private serialize<T>(id: string, action: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(action);
    this.queues.set(id, current);
    const cleanup = () => {
      if (this.queues.get(id) === current) this.queues.delete(id);
    };
    void current.then(cleanup, cleanup);
    return current;
  }
  private serializePage<T>(id: string, action: () => Promise<T>, projectId?: string): Promise<T> {
    return this.projects.withPageWrite(id, () => this.serialize(id, action), projectId);
  }

  async list(includeArchived = false): Promise<DocumentSummary[]> {
    const projects = await this.projects.manifests();
    const summaries = await this.pageSummaries(projects.flatMap(project => project.pageIds));
    const archived = new Set(projects.filter(project => project.archivedAt).flatMap(project => project.pageIds));
    return summaries.filter(summary => includeArchived || (!summary.archivedAt && !archived.has(summary.id)));
  }

  /** Reads one declared membership snapshot plus standalone legacy documents. */
  async pageSummaries(memberIds: string[]): Promise<DocumentSummary[]> {
    const files = (await readdir(this.directory).catch(() => [] as string[])).filter(
      (file) => file.endsWith(".json"),
    );
    const ids = new Set([...files.map(file => file.slice(0, -5)), ...memberIds]);
    const summaries = await Promise.all([...ids].map(id => this.readSummary(id)));
    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private async readSummary(id: string): Promise<DocumentSummary> {
    const target = this.file(id);
    const before = await stat(target);
    const cached = await readFile(path.join(this.directory, "index", `${id}.json`), "utf8")
      .then((value) => JSON.parse(value)).catch(() => undefined);
    if (cached?.size === before.size && cached?.mtimeMs === before.mtimeMs && cached?.summary?.id === id
      && typeof cached.summary.name === "string" && Number.isInteger(cached.summary.revision)
      && typeof cached.summary.updatedAt === "string") return this.summary(cached.summary);
    // The index is disposable, never authoritative. A missing/stale entry is rebuilt
    // from the owning document without opening blobs or validating all old scenes.
    const raw = JSON.parse(await readFile(target, "utf8"));
    if (raw.id !== id || typeof raw.name !== "string" || !Number.isInteger(raw.revision) || typeof raw.updatedAt !== "string") {
      throw new Error(`Invalid document summary: ${id}`);
    }
    const summary = this.summary(raw);
    const after = await stat(target);
    if (before.size === after.size && before.mtimeMs === after.mtimeMs) await this.cacheSummary(summary, after).catch(() => undefined);
    return summary;
  }

  private summary({ id, name, revision, updatedAt, archivedAt }: DocumentSummary): DocumentSummary {
    return { id, name, revision, updatedAt, ...(archivedAt ? { archivedAt } : {}) };
  }

  private async cacheSummary(summary: DocumentSummary, version: { size: number; mtimeMs: number }): Promise<void> {
    const directory = path.join(this.directory, "index");
    await mkdir(directory, { recursive: true });
    const target = path.join(directory, `${summary.id}.json`);
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ summary, size: version.size, mtimeMs: version.mtimeMs }), { flag: "wx" });
      await rename(temporary, target);
    } finally { await unlink(temporary).catch(() => undefined); }
  }

  async read(id: string): Promise<CanvasDocument> {
    return this.serialize(id, () => this.readCurrent(id));
  }

  async readView(id: string): Promise<DocumentView> {
    return this.serialize(id, async () => {
      const raw = JSON.parse(await readFile(this.file(id), "utf8"));
      if (!raw._assetStorage) return documentView(await this.readCurrent(id));
      const document = parseDocumentView(await this.assets.unpack(raw, false));
      if (document.id !== id) throw new Error(`Document identity mismatch: opened ${id}, found ${document.id}`);
      validateScene(document.scene);
      const metadata = (entries: DocumentSnapshot[]) => entries.map(({ label, at, source }) => ({ label, at, source }));
      const hash = document.proposals ? sceneHash(document.scene) : undefined;
      return parseDocumentView({ ...document, undo: metadata(raw.undo), redo: metadata(raw.redo),
        ...(document.proposals ? { proposals: Object.fromEntries(Object.entries(document.proposals).map(([key, proposal]) => [key, { ...proposal, stale: proposal.status === "pending" && proposal.baseSceneHash !== hash }])) } : {}),
      });
    });
  }

  async create(name: string, id: string = crypto.randomUUID()): Promise<CanvasDocument> {
    return this.serialize(id, async () => {
      await this.assertNewIdentity(id);
      const now = new Date().toISOString();
      const document: CanvasDocument = {
        schemaVersion: SCENE_SCHEMA_VERSION,
        id,
        name: name.trim(),
        revision: 1,
        createdAt: now,
        updatedAt: now,
        scene: emptyScene(),
        undo: [],
        redo: [],
      };
      await this.write(document);
      this.publish({
        id: document.id,
        revision: document.revision,
        label: "Create document",
        source: "system",
      });
      return document;
    });
  }

  async apply(
    id: string,
    operations: SceneOperation[],
    label = "Edit",
    expectedRevision?: number,
    source: OperationSource = "system",
  ): Promise<CanvasDocument> {
    if (!operations.length) throw new Error("An atomic batch needs at least one operation");
    const checkedOperations = await this.checkedOperations(operations);
    return this.serializePage(id, async () => {
      const document = await this.readCurrent(id);
      await this.assertWritable(document);
      this.assertRevision(document, expectedRevision);
      this.replaceScene(document, applySceneOperations(document.scene, checkedOperations), label, source);
      return this.bumpWriteAndPublish(document, label, source);
    });
  }

  private async checkedOperations(operations: SceneOperation[]): Promise<SceneOperation[]> {
    return Promise.all(operations.map(async (operation): Promise<SceneOperation> => {
      if (operation.kind === "upsertFigureSource") {
        return { ...operation, source: assertFigureSource(operation.source) };
      }
      if (operation.kind === "upsertCaptureSource") {
        return { ...operation, source: await assertCaptureSource(operation.source) };
      }
      return operation;
    }));
  }

  private replaceScene(document: CanvasDocument, scene: Scene, label: string, source: OperationSource): void {
    validateScene(scene);
    document.undo = [...document.undo.slice(-99), { scene: document.scene, label: label.slice(0, 160), at: new Date().toISOString(), source }];
    document.scene = scene;
    document.redo = [];
  }

  async history(
    id: string,
    direction: "undo" | "redo",
    expectedRevision?: number,
    source: OperationSource = "system",
  ): Promise<CanvasDocument> {
    return this.serializePage(id, async () => {
      const document = await this.readCurrent(id);
      await this.assertWritable(document);
      this.assertRevision(document, expectedRevision);
      const from = direction === "undo" ? document.undo : document.redo;
      const to = direction === "undo" ? document.redo : document.undo;
      const snapshot = from.pop();
      if (!snapshot) return document;
      to.push({
        scene: structuredClone(document.scene),
        label: snapshot.label,
        at: new Date().toISOString(),
        source,
      });
      document.scene = snapshot.scene;
      return this.bumpWriteAndPublish(
        document,
        `${direction === "undo" ? "Undo" : "Redo"}: ${snapshot.label}`,
        source,
      );
    });
  }

  private assertRevision(document: Pick<CanvasDocument, "revision">, expectedRevision?: number): void {
    if (
      expectedRevision !== undefined &&
      document.revision !== expectedRevision
    ) {
      throw new Error(
        `Revision conflict: expected ${expectedRevision}, found ${document.revision}`,
      );
    }
  }

  private async assertWritable(document: CanvasDocument): Promise<void> {
    if (document.archivedAt) throw new Error("Document is archived; restore it before editing");
    await this.projects.assertWritable(document.id);
  }

  private async assertNewIdentity(id: string): Promise<void> {
    const existing = await stat(this.file(id)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (existing) throw new Error(`Document ${id} already exists`);
  }

  async lifecycle(id: string, input: DocumentLifecycleRequest, source: OperationSource = "ui", projectId?: string): Promise<CanvasDocument> {
    return this.serializePage(id, async () => {
      const document = await this.readCurrent(id);
      this.assertRevision(document, input.expectedRevision);
      if (projectId) await this.projects.adoptPageProject(projectId, id);
      if (input.action === "duplicate") return this.createFromDocument(document, input.name ?? `${document.name} copy`.slice(0, 120), false);
      if (input.action === "restore") {
        await this.projects.assertWritable(id);
        delete document.archivedAt;
      }
      else {
        await this.assertWritable(document);
        if (input.action === "archive") {
          await this.projects.assertCanArchive(id);
          document.archivedAt = new Date().toISOString();
        }
        else if (input.action === "rename") document.name = input.name?.trim() ?? "";
      }
      return this.bumpWriteAndPublish(document, `${input.action} document`, source);
    }, projectId);
  }

  /** The project owner holds its lock while adopting an archived legacy document. */
  async restoreLegacyPage(id: string, expectedRevision: number): Promise<void> {
    await this.serialize(id, async () => {
      const document = await this.readCurrent(id); this.assertRevision(document, expectedRevision);
      delete document.archivedAt;
      await this.bumpWriteAndPublish(document, "Restore legacy project page", "system");
    });
  }

  private async createFromDocument(original: CanvasDocument, name: string, preserveWorkspace: boolean): Promise<CanvasDocument> {
    const id = crypto.randomUUID();
    return this.serialize(id, async () => {
      await this.assertNewIdentity(id);
      const now = new Date().toISOString();
      const document: CanvasDocument = { ...original, id, name: name.trim(), revision: 1, createdAt: now, updatedAt: now };
      delete document.archivedAt;
      if (!preserveWorkspace) { document.undo = []; document.redo = []; delete document.checkpoints; delete document.proposals; }
      await this.write(document);
      this.publish({ id, revision: 1, label: "Create document from saved content", source: "system" });
      return document;
    });
  }

  async createCheckpoint(id: string, name: string, expectedRevision: number, source: OperationSource = "ui"): Promise<{ document: CanvasDocument; checkpoint: CheckpointSummary }> {
    return this.serializePage(id, async () => {
      const document = await this.readCurrent(id);
      await this.assertWritable(document); this.assertRevision(document, expectedRevision);
      const checkpoint = { id: crypto.randomUUID(), name: name.trim(), createdAt: new Date().toISOString(), sourceRevision: document.revision, scene: document.scene };
      document.checkpoints = { ...document.checkpoints, [checkpoint.id]: checkpoint };
      await this.bumpWriteAndPublish(document, `Checkpoint: ${name}`.slice(0, 160), source);
      const { scene: _scene, ...summary } = checkpoint;
      return { document, checkpoint: summary };
    });
  }

  async previewCheckpoint(id: string, checkpointId: string): Promise<CheckpointPreview> {
    const document = await this.read(id);
    const checkpoint = document.checkpoints?.[checkpointId];
    if (!checkpoint) throw new Error(`Checkpoint ${checkpointId} does not exist`);
    const { scene, ...summary } = checkpoint;
    return { checkpoint: summary, document: { ...documentView(document), scene }, diff: diffScenes(scene, document.scene) };
  }

  async checkpointAction(id: string, checkpointId: string, action: "restore" | "duplicate" | "delete", expectedRevision: number, name?: string, source: OperationSource = "ui"): Promise<CanvasDocument> {
    return this.serializePage(id, async () => {
      const document = await this.readCurrent(id);
      await this.assertWritable(document); this.assertRevision(document, expectedRevision);
      const checkpoint = document.checkpoints?.[checkpointId];
      if (!checkpoint) throw new Error(`Checkpoint ${checkpointId} does not exist`);
      if (action === "duplicate") return this.createFromDocument({ ...document, scene: checkpoint.scene }, name ?? `${document.name} · ${checkpoint.name}`.slice(0, 120), false);
      if (action === "delete") delete document.checkpoints![checkpointId];
      else this.replaceScene(document, checkpoint.scene, `Restore checkpoint: ${checkpoint.name}`, source);
      return this.bumpWriteAndPublish(document, `${action} checkpoint: ${checkpoint.name}`.slice(0, 160), source);
    });
  }

  async createProposal(id: string, name: string, operations: SceneOperation[], expectedRevision: number, source: OperationSource = "mcp"): Promise<{ document: CanvasDocument; proposal: ProposalSummary }> {
    if (!operations.length) throw new Error("A proposal needs at least one operation");
    const checked = await this.checkedOperations(operations);
    return this.serializePage(id, async () => {
      const document = await this.readCurrent(id);
      await this.assertWritable(document); this.assertRevision(document, expectedRevision);
      const proposedScene = applySceneOperations(document.scene, checked);
      const proposal = { id: crypto.randomUUID(), name: name.trim(), createdAt: new Date().toISOString(), baseRevision: document.revision, baseSceneHash: sceneHash(document.scene), status: "pending" as const,
        baseScene: document.scene, proposedScene, diff: diffScenes(document.scene, proposedScene),
      };
      document.proposals = { ...document.proposals, [proposal.id]: proposal };
      await this.bumpWriteAndPublish(document, `Propose: ${name}`.slice(0, 160), source);
      const { baseScene: _base, proposedScene: _candidate, ...summary } = proposal;
      return { document, proposal: { ...summary, stale: false } };
    });
  }

  async previewProposal(id: string, proposalId: string): Promise<ProposalPreview> {
    const document = await this.read(id);
    const proposal = document.proposals?.[proposalId];
    if (!proposal) throw new Error(`Proposal ${proposalId} does not exist`);
    const view = documentView(document);
    return { proposal: view.proposals![proposalId], before: { ...view, scene: proposal.baseScene }, after: { ...view, scene: proposal.proposedScene }, diff: proposal.diff };
  }

  async decideProposal(id: string, proposalId: string, decision: "accept" | "reject" | "delete", expectedRevision: number, source: OperationSource = "mcp"): Promise<CanvasDocument> {
    return this.serializePage(id, async () => {
      const document = await this.readCurrent(id);
      await this.assertWritable(document); this.assertRevision(document, expectedRevision);
      const proposal = document.proposals?.[proposalId];
      if (!proposal) throw new Error(`Proposal ${proposalId} does not exist`);
      if (decision === "delete") delete document.proposals![proposalId];
      else {
        if (proposal.status !== "pending") throw new Error("Proposal has already been decided");
        if (decision === "accept") {
          if (sceneHash(document.scene) !== proposal.baseSceneHash) throw new Error("Revision conflict: proposal is stale; create a new proposal against the current scene");
          this.replaceScene(document, proposal.proposedScene, `Accept proposal: ${proposal.name}`, source);
        }
        proposal.status = decision === "accept" ? "accepted" : "rejected";
        proposal.resolvedAt = new Date().toISOString();
      }
      return this.bumpWriteAndPublish(document, `${decision} proposal: ${proposal.name}`.slice(0, 160), source);
    });
  }

  async exportBundle(id: string): Promise<CanvasBundle> {
    return this.serialize(id, async () => this.assets.bundle(await this.readCurrent(id)));
  }

  async importBundle(value: unknown, name?: string): Promise<CanvasDocument> {
    if (value && typeof value === "object" && "format" in value && value.format === "vibe-canvas-project") {
      const project = await this.projects.import(value, name);
      return this.read(project.pageIds.find(id => !project.pages.find(page => page.id === id)?.archivedAt) ?? project.pageIds[0]);
    }
    const bundle = await this.validateBundle(value);
    return this.createFromDocument(bundle, name ?? bundle.name, true);
  }

  async validateBundle(value: unknown): Promise<CanvasDocument> {
    if (!value || typeof value !== "object") throw new Error("Invalid Canvas bundle");
    const bundle = value as CanvasBundle;
    if (bundle.format !== "vibe-canvas" || bundle.version !== 1 || !bundle.assets || typeof bundle.assets !== "object" || Array.isArray(bundle.assets)
      || Object.keys(bundle).some((key) => !["format", "version", "document", "assets"].includes(key))) throw new Error("Unsupported Canvas bundle format");
    serializeCanvasBundle(bundle);
    if (Object.keys(bundle.assets).length > 1_000) throw new Error("Bundle has too many assets");
    for (const [hash, encoded] of Object.entries(bundle.assets)) {
      if (!/^[a-f0-9]{64}$/.test(hash) || typeof encoded !== "string") throw new Error("Invalid bundle asset identity");
      const bytes = Buffer.from(encoded, "base64");
      if (bytes.toString("base64") !== encoded || createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error("Bundle asset integrity check failed");
    }
    const document = parseDocument(migrateDocument(await this.assets.unpack(bundle.document, true, bundle.assets)).value);
    const scenes = [document.scene, ...document.undo.map((entry) => entry.scene), ...document.redo.map((entry) => entry.scene),
      ...Object.values(document.checkpoints ?? {}).map((entry) => entry.scene), ...Object.values(document.proposals ?? {}).flatMap((entry) => [entry.baseScene, entry.proposedScene])];
    const checked = new Map<string, CaptureSource>();
    for (const scene of scenes) {
      validateScene(scene);
      for (const source of Object.values(scene.figureSources)) scene.figureSources[source.id] = assertFigureSource(source);
      for (const source of Object.values(scene.captureSources)) {
        const key = JSON.stringify(source);
        if (!checked.has(key)) checked.set(key, await assertCaptureSource(source));
        scene.captureSources[source.id] = structuredClone(checked.get(key)!);
      }
    }
    for (const proposal of Object.values(document.proposals ?? {})) {
      if (sceneHash(proposal.baseScene) !== proposal.baseSceneHash) throw new Error("Proposal baseline hash mismatch in bundle");
      proposal.diff = diffScenes(proposal.baseScene, proposal.proposedScene);
    }
    return document;
  }

  async createBackup(id: string, expectedRevision: number): Promise<BackupSummary> {
    return this.serialize(id, async () => {
      const document = await this.readCurrent(id);
      this.assertRevision(document, expectedRevision);
      // Refuse unopenable output before creating either a backup or its staging directory.
      const data = serializeCanvasBundle(await this.assets.bundle(document));
      const backupId = crypto.randomUUID();
      const root = path.join(this.directory, "backups");
      await mkdir(root, { recursive: true });
      const temporary = path.join(root, `${backupId}.tmp`);
      await mkdir(temporary);
      const summary: BackupSummary = { id: backupId, documentId: id, name: document.name, createdAt: new Date().toISOString(), revision: document.revision,
        byteLength: Buffer.byteLength(data), sha256: createHash("sha256").update(data).digest("hex") };
      try {
        await this.atomicFile(path.join(temporary, "document.vibecanvas"), data);
        await this.atomicFile(path.join(temporary, "summary.json"), JSON.stringify(summary));
        await rename(temporary, path.join(root, backupId));
        const rootHandle = await open(root, "r"); await rootHandle.sync().catch(() => undefined); await rootHandle.close();
      } catch (error) {
        for (const file of ["document.vibecanvas", "summary.json"]) await unlink(path.join(temporary, file)).catch(() => undefined);
        const { rmdir } = await import("node:fs/promises");
        await rmdir(temporary).catch(() => undefined);
        throw error;
      }
      return summary;
    });
  }

  async listBackups(id: string): Promise<BackupSummary[]> {
    this.file(id);
    const root = path.join(this.directory, "backups");
    const ids = (await readdir(root).catch(() => [] as string[])).filter((entry) => /^[a-zA-Z0-9_-]+$/.test(entry));
    const summaries = await Promise.all(ids.map(async (backupId) => JSON.parse(await readFile(path.join(root, backupId, "summary.json"), "utf8")) as BackupSummary));
    return summaries.filter((entry) => entry.documentId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async restoreBackup(backupId: string, name?: string): Promise<CanvasDocument> {
    if (!/^[a-zA-Z0-9_-]+$/.test(backupId)) throw new Error("Invalid backup id");
    const directory = path.join(this.directory, "backups", backupId);
    const summary = JSON.parse(await readFile(path.join(directory, "summary.json"), "utf8")) as BackupSummary;
    const data = await readFile(path.join(directory, "document.vibecanvas"), "utf8");
    if (createHash("sha256").update(data).digest("hex") !== summary.sha256) throw new Error("Backup integrity check failed");
    return this.importBundle(JSON.parse(data), name);
  }

  private async atomicFile(target: string, data: string): Promise<void> {
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    const handle = await open(temporary, "wx");
    try {
      await handle.writeFile(data, "utf8"); await handle.sync(); await handle.close(); await rename(temporary, target);
    } catch (error) { await handle.close().catch(() => undefined); await unlink(temporary).catch(() => undefined); throw error; }
    const directory = await open(path.dirname(target), "r").catch(() => undefined);
    if (directory) { await directory.sync().catch(() => undefined); await directory.close(); }
  }

  private async readLibrary(): Promise<{ revision: number; items: Record<string, LibraryItem> }> {
    const data = await readFile(path.join(this.directory, "workspace", "library.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (data === undefined) return { revision: 0, items: {} };
    return librarySchema.parse(await this.assets.unpack(JSON.parse(data))) as { revision: number; items: Record<string, LibraryItem> };
  }

  private async writeLibrary(value: { revision: number; items: Record<string, LibraryItem> }): Promise<void> {
    librarySchema.parse(value);
    const items = Object.fromEntries(await Promise.all(Object.entries(value.items).map(async ([id, item]) => [id, item.kind === "template" ? { ...item, payload: await this.assets.packPayload(item.payload) } : item])));
    const directory = path.join(this.directory, "workspace"); await mkdir(directory, { recursive: true });
    await this.atomicFile(path.join(directory, "library.json"), JSON.stringify({ _assetStorage: 1, revision: value.revision, items }));
    this.emit("library", { revision: value.revision });
  }

  private async librarySnapshot(value: { revision: number; items: Record<string, LibraryItem> }): Promise<LibrarySnapshot> {
    const usages = new Map<string, LibraryUsage[]>();
    // Owned read projection: listing use sites never inflates document image assets.
    for (const summary of await this.list(true)) {
      const document = JSON.parse(await readFile(this.file(summary.id), "utf8")) as CanvasDocument;
      for (const node of Object.values(document.scene.nodes)) for (const [itemId, version] of Object.entries(node.libraryBindings ?? {})) {
        const list = usages.get(itemId) ?? [];
        list.push({ documentId: document.id, documentName: document.name, nodeId: node.id, nodeName: node.name, version }); usages.set(itemId, list);
      }
    }
    return { revision: value.revision, items: Object.values(value.items).map((item) => item.kind === "template"
      ? { id: item.id, name: item.name, version: item.version, updatedAt: item.updatedAt, kind: item.kind, nodeCount: Object.keys(item.payload.nodes).length, usages: usages.get(item.id) ?? [] }
      : { ...item, usages: usages.get(item.id) ?? [] }).sort((a, b) => a.name.localeCompare(b.name)) };
  }

  async listLibrary(): Promise<LibrarySnapshot> {
    return this.serialize("$library", async () => this.librarySnapshot(await this.readLibrary()));
  }

  private assertLibraryRevision(actual: number, expected: number): void {
    if (actual !== expected) throw new Error(`Revision conflict: expected library ${expected}, found ${actual}`);
  }

  async saveLibraryItem(input: LibrarySaveRequest): Promise<LibrarySnapshot> {
    return this.serialize("$library", async () => {
      const library = await this.readLibrary(); this.assertLibraryRevision(library.revision, input.expectedLibraryRevision);
      const common = { id: crypto.randomUUID(), name: input.name.trim(), version: 1, updatedAt: new Date().toISOString() };
      let item: LibraryItem;
      if (input.kind === "template") {
        const document = await this.readView(input.documentId); this.assertRevision(document, input.expectedRevision);
        item = { ...common, kind: "template", payload: createClipboardPayload(document, input.selectedIds, input.selectedConnectorIds ?? []) };
      } else item = { ...common, kind: "token", style: tokenStyleSchema.parse(input.style) };
      library.items[item.id] = item; library.revision += 1;
      const result = await this.librarySnapshot(library); await this.writeLibrary(library); return result;
    });
  }

  async updateLibraryItem(itemId: string, input: LibraryUpdateRequest): Promise<LibrarySnapshot> {
    if (input.name === undefined && input.style === undefined && input.documentId === undefined) throw new Error("A library update needs a name, style or source selection");
    return this.serialize("$library", async () => {
      const library = await this.readLibrary(); this.assertLibraryRevision(library.revision, input.expectedLibraryRevision);
      const item = library.items[itemId]; if (!item) throw new Error(`Library item ${itemId} does not exist`);
      if (input.name !== undefined) item.name = input.name.trim();
      if (input.style !== undefined) {
        if (item.kind !== "token") throw new Error("Only a style token accepts style properties");
        item.style = tokenStyleSchema.parse(input.style);
      }
      if (input.documentId !== undefined) {
        if (item.kind !== "template" || input.expectedRevision === undefined || !input.selectedIds) throw new Error("Updating a template needs a source document, revision and selection");
        const document = await this.readView(input.documentId); this.assertRevision(document, input.expectedRevision);
        item.payload = createClipboardPayload(document, input.selectedIds, input.selectedConnectorIds ?? []);
      }
      item.version += 1; item.updatedAt = new Date().toISOString(); library.revision += 1;
      const result = await this.librarySnapshot(library); await this.writeLibrary(library); return result;
    });
  }

  async deleteLibraryItem(itemId: string, expectedLibraryRevision: number): Promise<LibrarySnapshot> {
    return this.serialize("$library", async () => {
      const library = await this.readLibrary(); this.assertLibraryRevision(library.revision, expectedLibraryRevision);
      if (!library.items[itemId]) throw new Error(`Library item ${itemId} does not exist`);
      delete library.items[itemId]; library.revision += 1;
      const result = await this.librarySnapshot(library); await this.writeLibrary(library); return result;
    });
  }

  async applyLibraryItem(id: string, itemId: string, input: LibraryApplyRequest, source: OperationSource = "ui"): Promise<{ document: CanvasDocument; selectedIds: string[]; selectedConnectorIds: string[] }> {
    const item = await this.serialize("$library", async () => (await this.readLibrary()).items[itemId]);
    if (!item) throw new Error(`Library item ${itemId} does not exist`);
    return this.serializePage(id, async () => {
      const document = await this.readCurrent(id); await this.assertWritable(document); this.assertRevision(document, input.expectedRevision);
      const plan = libraryPlan(documentView(document), item, input);
      const operations = await this.checkedOperations(plan.operations);
      this.replaceScene(document, applySceneOperations(document.scene, operations), `Apply library: ${item.name}`, source);
      await this.bumpWriteAndPublish(document, `Apply library: ${item.name}`.slice(0, 160), source);
      return { document, selectedIds: plan.selectedIds, selectedConnectorIds: plan.selectedConnectorIds };
    });
  }

  private async readCurrent(id: string): Promise<CanvasDocument> {
    const raw: unknown = JSON.parse(await readFile(this.file(id), "utf8"));
    const migration = migrateDocument(await this.assets.unpack(raw));
    const document = parseDocument(migration.value);
    if (document.id !== id) {
      throw new Error(
        `Document identity mismatch: opened ${id}, found ${document.id}`,
      );
    }
    validateScene(document.scene);
    if (migration.migrated || !(raw as Record<string, unknown>)._assetStorage) await this.write(document);
    return document;
  }

  private async bumpWriteAndPublish(
    document: CanvasDocument,
    label: string,
    source: OperationSource,
  ): Promise<CanvasDocument> {
    document.revision += 1;
    document.updatedAt = new Date().toISOString();
    await this.write(document);
    this.publish({
      id: document.id,
      revision: document.revision,
      label,
      source,
    });
    return document;
  }

  private publish(change: DocumentChange): void {
    this.emit("change", change);
  }

  /** Unlisted page until its project membership commits; failed allocation is removable. */
  async stagePage(name: string, original?: CanvasDocument): Promise<CanvasDocument> {
    const id = crypto.randomUUID(), now = new Date().toISOString();
    const document: CanvasDocument = original ? { ...structuredClone(original), id, name, revision: 1, createdAt: now, updatedAt: now }
      : { schemaVersion: SCENE_SCHEMA_VERSION, id, name, revision: 1, createdAt: now, updatedAt: now, scene: emptyScene(), undo: [], redo: [] };
    await this.assertNewIdentity(id);
    await this.write(document, path.join(this.directory, "pages", `${id}.json`));
    return document;
  }

  async discardStagedPage(id: string): Promise<void> {
    if ((await this.projects.manifests()).some(project => project.pageIds.includes(id))) throw new Error("Cannot discard a committed project page");
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid page id");
    await unlink(path.join(this.directory, "pages", `${id}.json`));
    await unlink(path.join(this.directory, "index", `${id}.json`)).catch(() => undefined);
  }

  private async write(document: CanvasDocument, target = this.file(document.id)): Promise<void> {
    parseDocument(document);
    validateScene(document.scene);
    await mkdir(path.dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const handle = await open(temporary, "wx");
    try {
      await handle.writeFile(`${JSON.stringify(await this.assets.pack(document))}\n`, "utf8");
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => undefined);
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    await handle.close();

    try {
      await rename(temporary, target);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }

    const directoryHandle = await open(this.directory, "r").catch(() => undefined);
    if (directoryHandle) {
      await directoryHandle.sync().catch(() => undefined);
      await directoryHandle.close();
    }
    // Cache failure cannot turn an already committed document into a reported failure.
    await stat(target).then((version) => this.cacheSummary(this.summary(document), version)).catch(() => undefined);
  }
}
