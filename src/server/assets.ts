import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import type { CanvasClipboardPayload, CanvasDocument, Scene } from "../shared/types.js";
import { MAX_CANVAS_BUNDLE_BYTES, type CanvasBundle } from "../shared/workspace.js";

interface AssetReference { assetSha256: string; encoding: "utf8" | "base64" }

/** One byte-level limit for publication, import and backup; metadata counts too. */
export function serializeCanvasBundle(bundle: unknown, maxBytes = MAX_CANVAS_BUNDLE_BYTES): string {
  const data = JSON.stringify(bundle);
  if (typeof data !== "string") throw new Error("Invalid Canvas bundle");
  if (Buffer.byteLength(data, "utf8") > maxBytes) throw new Error(`Canvas bundle exceeds the portable size limit (${maxBytes} bytes)`);
  return data;
}

/** Private disk representation only. HTTP, MCP and portable documents use domain records. */
export class DocumentAssets {
  private readonly known = new Set<string>();
  constructor(readonly directory: string) {}

  private file(hash: string): string {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid stored asset identity");
    return path.join(this.directory, hash);
  }

  private async save(value: string, encoding: AssetReference["encoding"], hash: string): Promise<AssetReference> {
    const target = this.file(hash);
    if (!this.known.has(hash)) {
      const bytes = Buffer.from(value, encoding);
      if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error("Stored asset hash mismatch");
      await mkdir(this.directory, { recursive: true });
      const existing = await readFile(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (existing) {
        if (!existing.equals(bytes)) throw new Error("Stored asset bytes do not match identity");
      } else {
        const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
        const handle = await open(temporary, "wx");
        try {
          await handle.writeFile(bytes);
          await handle.sync();
          await handle.close();
          await rename(temporary, target);
          const directory = await open(this.directory, "r");
          await directory.sync().catch(() => undefined);
          await directory.close();
        } catch (error) {
          await handle.close().catch(() => undefined);
          await unlink(temporary).catch(() => undefined);
          throw error;
        }
      }
      this.known.add(hash);
    }
    return { assetSha256: hash, encoding };
  }

  async pack(document: CanvasDocument): Promise<unknown> {
    return this.encode(document, (value, encoding, hash) => this.save(value, encoding, hash));
  }

  async packPayload(payload: CanvasClipboardPayload): Promise<unknown> {
    return this.encodeSources(payload, (value, encoding, hash) => this.save(value, encoding, hash));
  }

  async bundle(document: CanvasDocument): Promise<CanvasBundle> {
    const assets: Record<string, string> = {};
    const packed = await this.encode(document, async (value, encoding, hash) => {
      const bytes = Buffer.from(value, encoding);
      if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error("Bundle asset hash mismatch");
      assets[hash] = bytes.toString("base64");
      return { assetSha256: hash, encoding };
    });
    const bundle: CanvasBundle = { format: "vibe-canvas", version: 1, document: packed, assets };
    serializeCanvasBundle(bundle);
    return bundle;
  }

  private async encode(document: CanvasDocument, save: (value: string, encoding: AssetReference["encoding"], hash: string) => Promise<AssetReference>): Promise<unknown> {
    const scene = (value: Scene) => this.encodeSources(value, save);
    return { ...document, _assetStorage: 1, scene: await scene(document.scene),
      undo: await Promise.all(document.undo.map(async (entry) => ({ ...entry, scene: await scene(entry.scene) }))),
      redo: await Promise.all(document.redo.map(async (entry) => ({ ...entry, scene: await scene(entry.scene) }))),
      ...(document.checkpoints ? { checkpoints: Object.fromEntries(await Promise.all(Object.entries(document.checkpoints).map(async ([id, entry]) => [id, { ...entry, scene: await scene(entry.scene) }]))) } : {}),
      ...(document.proposals ? { proposals: Object.fromEntries(await Promise.all(Object.entries(document.proposals).map(async ([id, entry]) => [id, { ...entry, baseScene: await scene(entry.baseScene), proposedScene: await scene(entry.proposedScene) }]))) } : {}),
    };
  }

  private async encodeSources(value: Pick<Scene, "figureSources" | "captureSources">, save: (value: string, encoding: AssetReference["encoding"], hash: string) => Promise<AssetReference>): Promise<unknown> {
      const figureSources: Record<string, unknown> = {};
      for (const [id, source] of Object.entries(value.figureSources)) {
        figureSources[id] = { ...source, render: { ...source.render,
          svg: await save(source.render.svg, "utf8", source.render.sha256),
        } };
      }
      const captureSources: Record<string, unknown> = {};
      for (const [id, source] of Object.entries(value.captureSources)) {
        captureSources[id] = { ...source, original: { ...source.original,
          dataBase64: await save(source.original.dataBase64, "base64", source.original.sha256),
        }, ...(source.preview ? { preview: { ...source.preview,
          dataBase64: await save(source.preview.dataBase64, "base64", source.preview.sha256),
        } } : {}) };
      }
      return { ...value, figureSources, captureSources };
  }

  async unpack(raw: unknown, includeHistory = true, suppliedAssets?: Record<string, string>): Promise<unknown> {
    if (!raw || typeof raw !== "object" || !("_assetStorage" in raw)) return raw;
    if (raw._assetStorage !== 1) throw new Error("Unsupported document asset storage version");
    const cache = new Map<string, Promise<string>>();
    const visit = async (value: unknown): Promise<unknown> => {
      if (!value || typeof value !== "object") return value;
      if ("assetSha256" in value) {
        const reference = value as AssetReference;
        if (Object.keys(value).length !== 2 || !["base64", "utf8"].includes(reference.encoding)) {
          throw new Error("Invalid stored asset reference");
        }
        const key = `${reference.assetSha256}:${reference.encoding}`;
        if (!cache.has(key)) cache.set(key, (async () => {
          this.file(reference.assetSha256);
          if (suppliedAssets && !Object.hasOwn(suppliedAssets, reference.assetSha256)) throw new Error("Bundle is missing a referenced asset");
          const bytes = suppliedAssets ? Buffer.from(suppliedAssets[reference.assetSha256], "base64") : await readFile(this.file(reference.assetSha256));
          if (createHash("sha256").update(bytes).digest("hex") !== reference.assetSha256) {
            throw new Error("Stored asset integrity check failed");
          }
          if (!suppliedAssets) this.known.add(reference.assetSha256);
          return bytes.toString(reference.encoding);
        })());
        return cache.get(key)!;
      }
      if (Array.isArray(value)) return Promise.all(value.map(visit));
      return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await visit(item)])));
    };
    const { _assetStorage, ...document } = raw as Record<string, unknown>;
    if (includeHistory) return visit(document);
    const typed = document as unknown as CanvasDocument;
    return visit({ ...document, undo: [], redo: [],
      ...(typed.checkpoints ? { checkpoints: Object.fromEntries(Object.entries(typed.checkpoints).map(([id, { scene: _scene, ...entry }]) => [id, entry])) } : {}),
      ...(typed.proposals ? { proposals: Object.fromEntries(Object.entries(typed.proposals).map(([id, { baseScene: _base, proposedScene: _proposed, ...entry }]) => [id, entry])) } : {}),
    });
  }
}
