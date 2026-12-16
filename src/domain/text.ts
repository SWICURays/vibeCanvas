import type { SceneNode } from "../shared/types.js";
import { canvasCharacterAdvance, resolveCanvasFont, type FontResolution } from "./fonts.js";

export { CANVAS_FONT_FAMILY } from "./fonts.js";

export function measureCanvasText(text: string, fontSize: number, fontWeight: number, fontFamily?: string): number {
  return Array.from(text.normalize("NFC")).reduce((width, character) => width + canvasCharacterAdvance(character, fontWeight, fontSize, fontFamily), 0);
}

export interface TextProjection extends FontResolution {
  fontSize: number;
  textAnchor: "start" | "middle" | "end";
  lineHeight: number;
  headerHeight?: number;
  lines: { text: string; x: number; y: number }[];
}

/** Shared line breaks and baseline positions for canvas SVG text and export. */
export function layoutNodeText(node: SceneNode, width: number, height: number): TextProjection {
  const fontSize = node.style.fontSize;
  const font = resolveCanvasFont(node.style.fontFamily, node.style.fontWeight, fontSize);
  const fontWeight = font.fontWeight;
  const border = node.style.borderWidth;
  const padding = (node.style.symbol === "decision" ? width / 4 : node.style.symbol === "swimlane" ? 12 : node.type === "Shape" ? 12 : node.type === "Component" || node.type === "Instance" ? 14 : 0) + border;
  const available = Math.max(1, width - padding * 2);
  const lines: string[] = [];
  for (const paragraph of (node.content.text ?? "").normalize("NFC").replaceAll("\t", "    ").split("\n")) {
    let line = "";
    for (const character of Array.from(paragraph)) {
      const candidate = line + character;
      if (line && measureCanvasText(candidate, fontSize, fontWeight, node.style.fontFamily) > available) {
        const space = line.lastIndexOf(" ");
        if (space > 0 && character !== " ") {
          lines.push(line.slice(0, space));
          line = line.slice(space + 1) + character;
        } else {
          lines.push(line.trimEnd());
          line = character === " " ? "" : character;
        }
      } else line = candidate;
    }
    lines.push(line);
  }
  const lineHeight = fontSize * 1.35;
  const headerHeight = node.style.symbol === "swimlane" ? Math.min(height, Math.max(36, lines.length * lineHeight + 16)) : undefined;
  const curve = node.style.symbol === "datastore" ? Math.min(14, height / 5) : 0;
  const top = headerHeight !== undefined ? (headerHeight - lines.length * lineHeight) / 2
    : curve ? 2 * curve + (height - 3 * curve - lines.length * lineHeight) / 2
    : node.type === "Text" || node.type === "Frame" ? border : (height - lines.length * lineHeight) / 2;
  const textAnchor = node.style.textAlign === "center" ? "middle" : node.style.textAlign === "right" ? "end" : "start";
  const x = textAnchor === "middle" ? width / 2 : textAnchor === "end" ? width - padding : padding;
  return {
    ...font, fontSize, textAnchor, lineHeight, headerHeight,
    lines: lines.map((text, index) => ({ text, x, y: top + fontSize + index * lineHeight })),
  };
}
