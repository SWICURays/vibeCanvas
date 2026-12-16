import { create } from "fontkit";
import { installCanvasFontCatalog, installCanvasFontFace, selectCanvasFontFace, canvasFontCssFamily, type CanvasFontFace, type CanvasFontEngine } from "../domain/fonts.js";
import { projectScene } from "../domain/components.js";
import type { DocumentView } from "../shared/types.js";

const active = new Set<string>();
const pending = new Map<string, Promise<void>>();

async function boundedFontLoad<T>(work: (signal: AbortSignal) => Promise<T>, timeoutMs = 12_000): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([work(controller.signal), new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Font loading timed out. Retry to open the canvas with matching text metrics."));
      }, timeoutMs);
    })]);
  } finally { clearTimeout(timer!); controller.abort(); }
}

async function prepareFace(face: CanvasFontFace, signal: AbortSignal) {
  const response = await fetch(`/api/fonts/${face.id}`, { signal });
  if (!response.ok) throw new Error(`The ${face.family} font is unavailable. Restart Vibe Canvas to refresh installed fonts.`);
  const expected = response.headers.get("X-Canvas-Font-Sha256");
  if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error("The font response has no valid fingerprint.");
  const bytes = await response.arrayBuffer();
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (digest !== expected) throw new Error(`The ${face.family} font changed during loading. Retry to use the current runtime.`);
  const engine = create(new Uint8Array(bytes)) as CanvasFontEngine;
  const browserFace = new FontFace(canvasFontCssFamily(face), bytes, { weight: face.minWeight === face.maxWeight ? String(face.weight) : `${face.minWeight} ${face.maxWeight}`, display: "block" });
  await browserFace.load();
  return { face, engine, browserFace };
}

function activate(loaded: Awaited<ReturnType<typeof prepareFace>>) {
  document.fonts.add(loaded.browserFace);
  installCanvasFontFace(loaded.face.id, loaded.engine);
  active.add(loaded.face.id);
}

async function ensureFace(face: CanvasFontFace) {
  if (active.has(face.id)) return;
  let loading = pending.get(face.id);
  if (!loading) {
    loading = boundedFontLoad((signal) => prepareFace(face, signal)).then(activate).finally(() => pending.delete(face.id));
    pending.set(face.id, loading);
  }
  await loading;
}

/** Read, SSE refresh, undo and acknowledged mutations all activate fonts before projection. */
export async function ensureDocumentFonts(view: DocumentView): Promise<void> {
  const faces = new Map<string, CanvasFontFace>();
  for (const node of Object.values(projectScene(view.scene).scene.nodes)) {
    const face = selectCanvasFontFace(node.style.fontFamily ?? "DejaVu Sans", node.style.fontWeight);
    if (face) faces.set(face.id, face);
  }
  await Promise.all([...faces.values()].map(ensureFace));
}

/** Catalogue first; each document's faces activate before its first projection. */
export async function loadCanvasFonts(timeoutMs = 12_000): Promise<void> {
  const faces = await boundedFontLoad(async (signal) => {
    const response = await fetch("/api/fonts", { signal });
    if (!response.ok) throw new Error("The canvas font registry could not be loaded.");
    const manifest: unknown = await response.json();
    if (!manifest || typeof manifest !== "object" || !("faces" in manifest) || !Array.isArray(manifest.faces) || manifest.faces.length > 10_000) throw new Error("The canvas font registry is invalid.");
    const catalog = manifest.faces.map((entry: unknown) => {
      if (!entry || typeof entry !== "object") throw new Error("The canvas font registry contains an invalid face.");
      const face = entry as CanvasFontFace;
      if (typeof face.id !== "string" || !/^[a-f0-9]{64}-\d{1,4}$/.test(face.id) || typeof face.family !== "string" || !face.family.trim() || face.family.length > 120 || ![face.weight, face.minWeight, face.maxWeight].every((w) => Number.isFinite(w) && w >= 1 && w <= 1000) || face.minWeight > face.weight || face.weight > face.maxWeight) throw new Error("The canvas font registry contains an invalid face.");
      return face;
    });
    if (new Set(catalog.map((face) => face.id)).size !== catalog.length) throw new Error("The canvas font registry contains duplicate faces.");
    const bundled = await Promise.all([400, 700].flatMap((weight) => ["DejaVu Sans", "DejaVu Serif"].map((family) => document.fonts.load(`${weight} 16px "${family}"`))));
    if (bundled.some((faces) => faces.length === 0)) throw new Error("Bundled canvas fonts are missing. Rebuild or reinstall Vibe Canvas before retrying.");
    return catalog;
  }, timeoutMs);
  active.clear();
  installCanvasFontCatalog(faces);
}
