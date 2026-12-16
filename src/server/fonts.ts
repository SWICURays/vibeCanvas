import { readFileSync, readdirSync, statSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import type { Express } from "express";
import { CANVAS_FONT_FAMILY, installCanvasFontCatalog, setCanvasFontLoader, localCanvasFont, resolveCanvasFont, type CanvasFontEngine, type CanvasFontFace } from "../domain/fonts.js";
import { standaloneFont } from "./font-collection.js";

const require = createRequire(import.meta.url);
interface InstalledFont extends CanvasFontEngine {
  familyName: string;
  subfamilyName: string;
  italicAngle: number;
  getName(key: string): string | null;
  directory: { tables: Record<string, unknown> };
  "OS/2"?: { usWeightClass: number; fsSelection: { italic: boolean; oblique: boolean } };
}
const fontkit = require("fontkit") as { create(bytes: Uint8Array): InstalledFont | { fonts: InstalledFont[] } };
const systemFiles = new Map<string, { file: string; index: number; sourceHash: string; face: CanvasFontFace }>();
const loadedFiles = new Map<string, { bytes: Buffer; sha256: string; engine: CanvasFontEngine }>();
const bundledFonts = new Map<string, CanvasFontEngine>();
let initialized = false;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Standard installed-font roots only. No MCP/user-supplied filesystem paths. */
export function initializeCanvasFonts(): void {
  if (initialized) return;
  const roots = process.platform === "darwin" ? [path.join(homedir(), "Library/Fonts"), "/Library/Fonts", "/System/Library/Fonts"] : [];
  const visited = new Set<string>();
  const scan = (directory: string, depth = 0) => {
    if (depth > 8 || visited.size >= 4096) return;
    let entries;
    try { entries = readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { scan(file, depth + 1); continue; }
      if (!entry.isFile() || !/\.(ttf|otf|ttc|otc)$/i.test(file)) continue;
      try {
        const canonical = realpathSync(file);
        if (visited.has(canonical) || visited.size >= 4096 || statSync(canonical).size > 32 * 1024 * 1024) continue;
        visited.add(canonical);
        const bytes = readFileSync(canonical);
        const sourceHash = digest(bytes);
        const parsed = fontkit.create(bytes);
        const fonts = "fonts" in parsed ? parsed.fonts : [parsed];
        fonts.forEach((font, index) => {
          try {
            const family = path.basename(canonical) === "NewYork.ttf" ? "New York" : path.basename(canonical) === "SFNSRounded.ttf" ? "SF Rounded" : (font.getName("preferredFamily") || font.familyName)?.trim();
            const subfamily = font.getName("preferredSubfamily") || font.subfamilyName || "";
            if (family === "DejaVu Sans" || family === "DejaVu Serif") return;
            // Scene styles have weight, not italic: do not silently select an italic face.
            if (!family || family.startsWith(".") || family.length > 120 || font.italicAngle !== 0 || font["OS/2"]?.fsSelection.italic || font["OS/2"]?.fsSelection.oblique || /italic|oblique/i.test(subfamily)) return;
            if (!font.directory.tables.glyf && !font.directory.tables["CFF "] && !font.directory.tables.CFF2) return;
            const axis = font.variationAxes.wght;
            const weight = axis?.default ?? font["OS/2"]?.usWeightClass ?? 400;
            const minWeight = axis?.min ?? weight, maxWeight = axis?.max ?? weight;
            if (![weight, minWeight, maxWeight].every((value) => Number.isFinite(value) && value >= 1 && value <= 1000) || minWeight > weight || weight > maxWeight) return;
            const id = `${sourceHash}-${index}`;
            if (!systemFiles.has(id)) systemFiles.set(id, { file: canonical, index, sourceHash, face: { id, family, weight, minWeight, maxWeight } });
          } catch { /* An unsupported face cannot poison the rest of the installed catalogue. */ }
        });
      } catch { /* Unsupported installed fonts retain explicit requested-family fallback. */ }
    }
  };
  roots.forEach((root) => scan(root));
  installCanvasFontCatalog([...systemFiles.values()].map((entry) => entry.face));
  setCanvasFontLoader((id) => readFontFace(id)?.engine);
  initialized = true;
}

function readFontFace(id: string) {
  const entry = systemFiles.get(id);
  if (!entry) return undefined;
  const cached = loadedFiles.get(id);
  if (cached) return cached;
  try {
    const source = readFileSync(entry.file);
    if (digest(source) !== entry.sourceHash) return undefined;
    const bytes = standaloneFont(source, entry.index);
    const engine = fontkit.create(bytes);
    if ("fonts" in engine) return undefined;
    engine.glyphForCodePoint(0x00e5).path.toSVG();
    const loaded = { bytes, sha256: digest(bytes), engine };
    if (loadedFiles.size >= 32) loadedFiles.delete(loadedFiles.keys().next().value!);
    loadedFiles.set(id, loaded);
    return loaded;
  } catch { return undefined; }
}

export function canvasFontManifest() {
  initializeCanvasFonts();
  return { faces: [...systemFiles.values()].map((entry) => entry.face) };
}

export function registerFontRoutes(app: Express): void {
  initializeCanvasFonts();
  app.get("/api/fonts", (_request, response) => {
    response.set("Cache-Control", "no-store").json(canvasFontManifest());
  });
  app.get("/api/fonts/:id", (request, response) => {
    const file = readFontFace(request.params.id);
    if (!file) { response.status(404).json({ error: "Installed font face is unavailable; restart Vibe Canvas to refresh installed fonts" }); return; }
    response.set({ "Content-Type": "font/otf", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Canvas-Font-Sha256": file.sha256 }).send(file.bytes);
  });
}

export function exportCanvasFont(request = CANVAS_FONT_FAMILY, weight = 400, size = 16): CanvasFontEngine {
  initializeCanvasFonts();
  const local = localCanvasFont(request, weight, size);
  if (local) return local;
  const resolved = resolveCanvasFont(request, weight, size);
  const name = `${resolved.resolvedFamily === "DejaVu Serif" ? "DejaVuSerif" : "DejaVuSans"}${resolved.fontWeight >= 600 ? "-Bold" : ""}.ttf`;
  let font = bundledFonts.get(name);
  if (!font) {
    font = fontkit.create(readFileSync(require.resolve(`dejavu-fonts-ttf/ttf/${name}`))) as InstalledFont;
    bundledFonts.set(name, font);
  }
  return font;
}

/** PDF's searchable text layer uses bundled Unicode fonts; visible glyphs stay exact vectors. */
export function searchableCanvasFontPath(serif: boolean, bold: boolean): string {
  return require.resolve(`dejavu-fonts-ttf/ttf/DejaVu${serif ? "Serif" : "Sans"}${bold ? "-Bold" : ""}.ttf`);
}

initializeCanvasFonts();
