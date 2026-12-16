import { DOMParser } from "@xmldom/xmldom";
import { assertPassiveSvg } from "./passive-svg.js";

function intrinsicDimensions(svg: string) {
  assertPassiveSvg(svg);
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement!;
  const length = (attribute: string) => {
    const value = root.getAttribute(attribute)?.trim();
    if (!value || value === "auto" || value.endsWith("%")) return undefined;
    const match = /^([+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(px|pt|pc|in|cm|mm|q)?$/i.exec(value);
    if (!match) throw new Error("SVG intrinsic dimensions must use absolute CSS lengths or a viewBox");
    const factors: Record<string, number> = { px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6 };
    const parsed = Number(match[1]) * factors[(match[2] ?? "px").toLowerCase()];
    if (!Number.isFinite(parsed) || parsed <= 0) throw new Error("SVG intrinsic dimensions are invalid");
    return parsed;
  };
  let width = length("width"), height = length("height");
  const viewBoxValue = root.getAttribute("viewBox")?.trim();
  const viewBox = viewBoxValue ? viewBoxValue.split(/[\s,]+/).map(Number) : undefined;
  if (viewBox && (viewBox.length !== 4 || viewBox.some(value => !Number.isFinite(value)) || viewBox[2] <= 0 || viewBox[3] <= 0)) throw new Error("SVG viewBox is invalid");
  if (width === undefined && height !== undefined && viewBox) width = height * viewBox[2] / viewBox[3];
  if (height === undefined && width !== undefined && viewBox) height = width * viewBox[3] / viewBox[2];
  return { width, height, viewBox };
}

/** CSS pixels for a vector source; a viewBox-only source uses its own units. */
export function svgIntrinsicSize(svg: string): { width: number; height: number } {
  const { width, height, viewBox } = intrinsicDimensions(svg);
  if (width !== undefined && height !== undefined) return { width, height };
  if (viewBox) return { width: viewBox[2], height: viewBox[3] };
  throw new Error("SVG needs explicit width and height, or a viewBox");
}

export function assertSvgDimensions(svg: string, width: number, height: number): void {
  // Sharp's density knob also scales unitless px. Check passive root CSS sizes
  // directly, reserving Sharp for complete decoding rather than size authority.
  const intrinsic = intrinsicDimensions(svg);
  if (intrinsic.width !== undefined && intrinsic.height !== undefined) {
    // Browser naturalWidth/naturalHeight expose integer CSS pixels.
    if (Math.abs(width - intrinsic.width) >= 1 || Math.abs(height - intrinsic.height) >= 1) throw new Error(`SVG dimensions disagree: declared ${width}×${height}, intrinsic ${intrinsic.width}×${intrinsic.height}`);
  } else if (intrinsic.viewBox) {
    const box = intrinsic.viewBox;
    if (Math.abs(width * box[3] - height * box[2]) > box[2] + box[3]) throw new Error("SVG dimensions disagree with its intrinsic aspect ratio");
  } else throw new Error("SVG needs explicit width and height, or a viewBox");
}

/** Decode supplied SVG data only. This never fetches a URL or opens a path. */
export function svgFromDataUrl(value: string): string | undefined {
  if (!/^data:image\/svg\+xml(?:[;,]|$)/i.test(value)) return undefined;
  const match = /^data:image\/svg\+xml(?:;charset=utf-8)?(;base64)?,([\s\S]*)$/i.exec(value);
  if (!match) throw new Error("SVG data URL must use UTF-8 text or canonical base64");
  if (match[1]) {
    const bytes = Buffer.from(match[2], "base64");
    if (!match[2] || bytes.toString("base64") !== match[2]) throw new Error("SVG data URL is not canonical base64");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  try { return decodeURIComponent(match[2]); }
  catch { throw new Error("SVG data URL contains malformed UTF-8 text"); }
}
