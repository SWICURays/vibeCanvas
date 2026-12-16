import { FONT_METRIC_RANGES, SCIENTIFIC_BOLD, SCIENTIFIC_REGULAR, SERIF_BOLD, SERIF_REGULAR } from "./font-metrics.js";

export const CANVAS_FONT_FAMILY = "DejaVu Sans";
export const CANVAS_FONT_CHOICES = [
  { id: "DejaVu Sans", label: "DejaVu Sans · scientific default" },
  { id: "DejaVu Serif", label: "DejaVu Serif · bundled" },
  { id: "system-serif", label: "System serif · New York on macOS" },
  { id: "system-rounded", label: "System rounded · SF Rounded on macOS" },
] as const;

export interface CanvasFontFace {
  id: string;
  family: string;
  weight: number;
  minWeight: number;
  maxWeight: number;
}
/** Minimal fontkit contract, shared by the browser and the local runtime. */
export interface CanvasFontEngine {
  unitsPerEm: number;
  variationAxes: Record<string, { min: number; max: number; default: number }>;
  getVariation(axes: Record<string, number>): CanvasFontEngine;
  glyphForCodePoint(code: number): { advanceWidth: number; path: { toSVG(): string } };
  layout(text: string, features: Record<string, boolean>): {
    glyphs: { path: { toSVG(): string } }[];
    positions: { xAdvance: number; xOffset: number; yOffset: number }[];
  };
}

export interface FontResolution {
  requestedFamily: string;
  resolvedFamily: string;
  fontFamily: string;
  fontWeight: number;
  fontVariationSettings: string;
  fallbackReason?: string;
}

let catalog: CanvasFontFace[] = [];
const families = new Map<string, CanvasFontFace[]>();
const selections = new Map<string, CanvasFontFace | undefined>();
const localFonts = new Map<string, CanvasFontEngine>();
const variations = new Map<string, CanvasFontEngine>();
let loadFace: ((id: string) => CanvasFontEngine | undefined) | undefined;

/** The runtime owns discovery. Documents retain family requests, never host paths. */
export function installCanvasFontCatalog(faces: CanvasFontFace[]): void {
  catalog = faces;
  families.clear();
  selections.clear();
  for (const face of faces) {
    const key = face.family.toLowerCase();
    const entries = families.get(key) ?? [];
    entries.push(face);
    families.set(key, entries);
  }
  localFonts.clear();
  variations.clear();
}

export function installCanvasFontFace(id: string, font: CanvasFontEngine): void {
  localFonts.set(id, font);
  variations.clear();
}

/** Only the server supplies a synchronous loader; browsers activate verified faces first. */
export function setCanvasFontLoader(loader: (id: string) => CanvasFontEngine | undefined): void {
  loadFace = loader;
}

export function canvasFontChoices(): { id: string; label: string }[] {
  return [...CANVAS_FONT_CHOICES, ...[...new Set(catalog.map((face) => face.family))]
    .filter((family) => family !== "New York" && family !== "SF Rounded" && !CANVAS_FONT_CHOICES.some((choice) => choice.id === family))
    .sort((a, b) => a.localeCompare(b)).map((family) => ({ id: family, label: family }))];
}

/** CSS normal-style weight matching, including 400→500 before 300. */
export function selectCanvasFontFace(request: string, weight = 400): CanvasFontFace | undefined {
  // Bundled scientific defaults remain bundled even if a same-named OS font exists.
  if (request === CANVAS_FONT_FAMILY || request === "DejaVu Serif") return undefined;
  const family = request === "system-serif" ? "New York" : request === "system-rounded" ? "SF Rounded" : request;
  const key = `${family.toLowerCase()}:${weight}`;
  if (selections.has(key)) return selections.get(key);
  const score = (face: CanvasFontFace) => {
    if (weight >= face.minWeight && weight <= face.maxWeight) return 0;
    const w = Math.max(face.minWeight, Math.min(face.maxWeight, weight));
    if (weight >= 400 && weight <= 500) return w >= weight && w <= 500 ? w - weight : w < weight ? 1000 + weight - w : 2000 + w - weight;
    return weight < 400 ? w <= weight ? weight - w : 1000 + w - weight : w >= weight ? w - weight : 1000 + weight - w;
  };
  const selected = [...(families.get(family.toLowerCase()) ?? [])].sort((a, b) => score(a) - score(b))[0];
  if (selections.size >= 128) selections.delete(selections.keys().next().value!);
  selections.set(key, selected);
  return selected;
}

export function canvasFontCssFamily(face: CanvasFontFace): string { return `CanvasFont-${face.id}`; }

function selectedFont(request: string, weight: number) {
  const face = selectCanvasFontFace(request, weight);
  if (!face) return undefined;
  let font = localFonts.get(face.id);
  if (!font && loadFace) {
    font = loadFace(face.id);
    if (font) installCanvasFontFace(face.id, font);
  }
  return font ? { face, font } : undefined;
}

export function resolveCanvasFont(request = CANVAS_FONT_FAMILY, weight = 400, size = 16): FontResolution {
  const id = request === "New York" ? "system-serif" : request === "SF Rounded" ? "system-rounded" : request;
  const local = selectedFont(request, weight);
  if (local) {
    const clamp = (axis: string, value: number) => Math.max(local.font.variationAxes[axis].min, Math.min(local.font.variationAxes[axis].max, value));
    const fontWeight = local.font.variationAxes.wght ? clamp("wght", weight) : local.face.weight;
    const axes = local.font.variationAxes.wght ? [`"wght" ${fontWeight}`] : [];
    if (local.font.variationAxes.opsz) axes.push(`"opsz" ${clamp("opsz", size)}`);
    return { requestedFamily: request, resolvedFamily: local.face.family, fontFamily: canvasFontCssFamily(local.face), fontWeight, fontVariationSettings: axes.join(", ") || "normal" };
  }
  const resolvedFamily = id === "DejaVu Serif" || id === "system-serif" ? "DejaVu Serif" : CANVAS_FONT_FAMILY;
  const fallbackReason = id === resolvedFamily ? undefined
    : id === "system-serif" ? "New York is unavailable on this runtime; using bundled DejaVu Serif. This is an approximation, not the Apple system serif."
    : id === "system-rounded" ? "SF Rounded is unavailable on this runtime; using bundled DejaVu Sans. The fallback is not rounded."
    : `“${request}” is not in the supported font registry; using bundled DejaVu Sans.`;
  return { requestedFamily: request, resolvedFamily, fontFamily: resolvedFamily, fontWeight: weight >= 600 ? 700 : 400, fontVariationSettings: "normal", fallbackReason };
}

/** Same optical-size/weight instance supplies measurement and exported glyphs. */
export function localCanvasFont(request: string | undefined, weight: number, size: number): CanvasFontEngine | undefined {
  const resolution = resolveCanvasFont(request, weight, size);
  const selected = selectedFont(request ?? CANVAS_FONT_FAMILY, weight);
  if (!selected) return undefined;
  const key = `${selected.face.id}:${resolution.fontVariationSettings}`;
  let font = variations.get(key);
  if (!font) {
    const source = selected.font;
    const axes: Record<string, number> = source.variationAxes.wght ? { wght: resolution.fontWeight } : {};
    if (source.variationAxes.opsz) axes.opsz = Math.max(source.variationAxes.opsz.min, Math.min(source.variationAxes.opsz.max, size));
    font = Object.keys(axes).length ? source.getVariation(axes) : source;
    // Bounded by recently used style instances, not document lifetime/zoom history.
    if (variations.size >= 128) variations.delete(variations.keys().next().value!);
    variations.set(key, font);
  }
  return font;
}

export function canvasCharacterAdvance(character: string, weight: number, size: number, request?: string): number {
  if (character === "\t") return canvasCharacterAdvance(" ", weight, size, request) * 4;
  const local = localCanvasFont(request, weight, size);
  const code = character.codePointAt(0)!;
  if (local) return local.glyphForCodePoint(code).advanceWidth / local.unitsPerEm * size;
  const resolved = resolveCanvasFont(request, weight, size);
  const metrics = resolved.resolvedFamily === "DejaVu Serif"
    ? resolved.fontWeight === 700 ? SERIF_BOLD : SERIF_REGULAR
    : resolved.fontWeight === 700 ? SCIENTIFIC_BOLD : SCIENTIFIC_REGULAR;
  let offset = 0;
  for (const [first, last] of FONT_METRIC_RANGES) {
    if (code >= first && code <= last) return metrics[offset + code - first] / 1000 * size;
    offset += last - first + 1;
  }
  return (/\p{Mark}/u.test(character) ? 0 : code > 0x2e80 ? 1000 : 600) / 1000 * size;
}
