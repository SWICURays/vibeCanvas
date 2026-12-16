import { open, mkdir, rename, unlink, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { readFileSync } from "node:fs";
import PDFDocument from "pdfkit";
import SVGtoPDF from "svg-to-pdfkit";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import sharp from "sharp";
import { connectorIsVisible, connectorLabelPoint, routeConnector } from "../domain/connectors.js";
import { descendantIds, nodeLocalRect, nodeRect } from "../domain/scene.js";
import type {
  CanvasDocument,
  Connector,
  FigureSource,
  FigureExportReceipt,
  SceneNode,
  ScenePoint,
} from "../shared/types.js";
import { captureDataUrl } from "../domain/figures.js";
import { projectScene } from "../domain/components.js";
import { CANVAS_FONT_FAMILY, layoutNodeText, measureCanvasText } from "../domain/text.js";
import { resolveCanvasFont } from "../domain/fonts.js";
import { processGeometry } from "../domain/process.js";
import { equationSvg } from "../domain/equations.js";
import { assertPassiveSvg, embeddedRasterImage } from "./passive-svg.js";
import { figureSourceSummary } from "./figures.js";
import { REPO_ROOT } from "./store.js";
import { exportCanvasFont, searchableCanvasFontPath } from "./fonts.js";
import { svgFromDataUrl, svgIntrinsicSize } from "./svg.js";

export const DEFAULT_EXPORT_ROOT = path.join(
  REPO_ROOT,
  ".agent-canvas",
  "exports",
);

export async function exportFigureFrame(
  document: CanvasDocument,
  frameId: string,
  widthMm: number,
  exportRoot = process.env.AGENT_CANVAS_EXPORT_DIR ?? DEFAULT_EXPORT_ROOT,
): Promise<FigureExportReceipt> {
  if (!Number.isFinite(widthMm) || widthMm <= 0 || widthMm > 2_000) {
    throw new Error("Export width must be between 0 and 2000 mm");
  }
  const sourceDocument = document;
  document = { ...document, scene: projectScene(document.scene).scene };
  const projectedFrame = document.scene.nodes[frameId];
  const frame = projectedFrame ? { ...projectedFrame, ...nodeLocalRect(document.scene, frameId) } : undefined;
  if (!frame || frame.type !== "Frame") {
    throw new Error(`${frameId} is not an exportable frame`);
  }
  const heightMm = widthMm * (frame.height / frame.width);
  const svg = await prepareExportSvg(renderResolvedFrameSvg(document, frame, widthMm, heightMm));
  const pdf = await renderPdf(svg, widthMm, heightMm);
  const sourceIds = [
    ...new Set(
      descendantIds(document.scene, frame.id)
        .map((id) => document.scene.nodes[id].figureSourceId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const sources = sourceIds.map(
    (id) => document.scene.figureSources[id],
  );
  const documentDirectory = path.join(exportRoot, document.id);
  await mkdir(documentDirectory, { recursive: true });
  // Every receipt refers to one immutable published set. Frame names and repeat
  // exports can never overwrite another artifact or leave a mixed three-file set.
  const stem = `${slug(frame.name).slice(0, 80)}-${slug(frame.id).slice(0, 48)}-r${document.revision}-${formatWidth(widthMm)}mm`;
  const directory = path.join(documentDirectory, `${stem}-${crypto.randomUUID()}`);
  const staging = await mkdtemp(path.join(documentDirectory, ".export-"));
  const svgPath = path.join(directory, `${stem}.svg`);
  const pdfPath = path.join(directory, `${stem}.pdf`);
  const provenancePath = path.join(directory, `${stem}.provenance.json`);
  const provenance = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    source: {
      application: "Vibe Canvas",
      documentId: document.id,
      documentRevision: document.revision,
      frameId: frame.id,
    },
    input_files: sources.flatMap((source) => [
      {
        path: source.sourcePath,
        sha256: source.sourceHash,
        role: "figure-source",
      },
      ...source.inputFiles.map((input) => ({
        ...input,
        role: "declared-input",
      })),
    ]),
    transformations: {
      composition:
        "Source-owned SVG panels placed with Canvas-owned geometry and annotations",
      sourceOwned: Object.fromEntries(
        sources.map((source) => [
          source.id,
          source.semantics.transformations,
        ]),
      ),
    },
    runtime: {
      application: { name: "Vibe Canvas", node: process.version },
      sources: Object.fromEntries(
        sources.map((source) => [source.id, source.runtime]),
      ),
    },
    outputs: [
      { format: "svg", path: svgPath, widthMm, heightMm },
      { format: "pdf", path: pdfPath, widthMm, heightMm },
    ],
    document: {
      id: document.id,
      name: document.name,
      revision: document.revision,
      schemaVersion: sourceDocument.schemaVersion,
    },
    frame: {
      id: frame.id,
      name: frame.name,
      width: frame.width,
      height: frame.height,
      widthMm,
      heightMm,
    },
    sources: sources.map(figureSourceSummary),
    fonts: [...new Map(descendantIds(document.scene, frame.id).map((id) => document.scene.nodes[id]).filter((node) => node.content.text && !node.content.equation).map((node) => {
      const font = resolveCanvasFont(node.style.fontFamily, node.style.fontWeight, node.style.fontSize);
      return [`${font.requestedFamily}:${font.fontWeight}:${node.style.fontSize}`, { ...font, fontSize: node.style.fontSize }];
    })).values()],
  };
  try {
    const writes = await Promise.allSettled([
      atomicWrite(path.join(staging, path.basename(svgPath)), Buffer.from(svg, "utf8")),
      atomicWrite(path.join(staging, path.basename(pdfPath)), pdf),
      atomicWrite(path.join(staging, path.basename(provenancePath)), Buffer.from(`${JSON.stringify(provenance, null, 2)}\n`, "utf8")),
    ]);
    const failure = writes.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    await rename(staging, directory);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  return {
    frameId,
    widthMm,
    heightMm,
    svgPath,
    pdfPath,
    provenancePath,
    sourceIds,
  };
}

export function renderFrameSvg(
  document: CanvasDocument,
  frame: SceneNode,
  widthMm: number,
  heightMm: number,
): string {
  const resolved = { ...document, scene: projectScene(document.scene).scene };
  const resolvedFrame = { ...resolved.scene.nodes[frame.id], ...nodeLocalRect(resolved.scene, frame.id) };
  return renderResolvedFrameSvg(resolved, resolvedFrame, widthMm, heightMm);
}

function renderResolvedFrameSvg(document: CanvasDocument, frame: SceneNode, widthMm: number, heightMm: number): string {
  const body = renderNode(document, frame, true);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${number(widthMm)}mm" height="${number(heightMm)}mm" viewBox="0 0 ${number(frame.width)} ${number(frame.height)}">`,
    "<title>",
    escapeText(frame.name),
    "</title>",
    body,
    "</svg>",
  ].join("");
}

function renderNode(
  document: CanvasDocument,
  node: SceneNode,
  root = false,
): string {
  if (node.hidden) return "";
  const rect = root
    ? { x: 0, y: 0, width: node.width, height: node.height }
    : nodeLocalRect(document.scene, node.id);
  const transform = root ? "" : ` transform="translate(${number(rect.x)} ${number(rect.y)})"`;
  const opacity =
    node.style.opacity === 1 ? "" : ` opacity="${number(node.style.opacity)}"`;
  const clipId = `clip-${xmlId(node.id)}`;
  const clip = node.layout.clip
    ? `<defs><clipPath id="${clipId}"><rect width="${number(rect.width)}" height="${number(rect.height)}" rx="${number(node.style.radius)}"/></clipPath></defs>`
    : "";
  const clipAttribute = node.layout.clip ? ` clip-path="url(#${clipId})"` : "";
  const content = [
    renderNodeGround(node, rect.width, rect.height),
    ...Object.values(document.scene.connectors)
      .filter((connector) => connector.scopeId === node.id && connectorIsVisible(document.scene, connector))
      .map((connector) => renderConnector(document, node, connector)),
    renderNodeContent(document, node, rect.width, rect.height),
    ...node.children.map((id) =>
      renderNode(document, document.scene.nodes[id]),
    ),
  ].join("");
  return `<g${transform}${opacity}>${clip}<g${clipAttribute}>${content}</g></g>`;
}

function renderNodeGround(node: SceneNode, width: number, height: number): string {
  const hasFill = node.style.fill !== "transparent";
  const hasStroke =
    node.style.borderWidth > 0 && node.style.borderColor !== "transparent";
  if (!hasFill && !hasStroke) return "";
  if (node.style.symbol) {
    const geometry = processGeometry(node.style.symbol, width, height, layoutNodeText(node, width, height).headerHeight);
    const stroke = `stroke="${hasStroke ? escapeAttribute(node.style.borderColor) : "none"}" stroke-width="${number(node.style.borderWidth)}"`;
    return `<path d="${geometry.outline}" fill="${hasFill ? escapeAttribute(node.style.fill) : "none"}" ${stroke}/>${geometry.details.map((d) => `<path d="${d}" fill="none" ${stroke}/>`).join("")}`;
  }
  return `<rect width="${number(width)}" height="${number(height)}" rx="${number(node.style.radius)}" fill="${hasFill ? escapeAttribute(node.style.fill) : "none"}" stroke="${hasStroke ? escapeAttribute(node.style.borderColor) : "none"}" stroke-width="${number(node.style.borderWidth)}"/>`;
}

function renderNodeContent(
  document: CanvasDocument,
  node: SceneNode,
  width: number,
  height: number,
): string {
  if (node.content.equation) {
    const rendered = equationSvg(node.content.equation, node.style.fontSize, node.style.color);
    return renderEmbeddedSvg(rendered.svg, node.id, rendered.width, rendered.height, width, height);
  }
  if (node.type === "Image") {
    if (node.figureSourceId) {
      const source = document.scene.figureSources[node.figureSourceId];
      return source ? renderFigureSource(source, node.id, width, height) : "";
    }
    if (node.captureSourceId) {
      const source = document.scene.captureSources[node.captureSourceId];
      const visual = source?.original.mediaType === "image/svg+xml" && !source.derivation
        ? source.original : source?.preview ?? source?.original;
      if (visual?.mediaType === "image/svg+xml") {
        return renderEmbeddedSvg(Buffer.from(visual.dataBase64, "base64").toString("utf8"), node.id, source.width, source.height, width, height);
      }
      return source
        ? `<image href="${escapeAttribute(captureDataUrl(source))}" width="${number(width)}" height="${number(height)}" preserveAspectRatio="xMidYMid meet"/>`
        : "";
    }
    if (node.content.src) {
      const vector = svgFromDataUrl(node.content.src);
      if (vector !== undefined) {
        const source = svgIntrinsicSize(vector);
        return renderEmbeddedSvg(vector, node.id, source.width, source.height, width, height, "xMidYMid slice");
      }
      // This one immutable demo asset belongs to the application bundle. Never
      // interpret arbitrary scene paths as filesystem or network authority.
      if (node.content.src === "/kannstoperi-reference.svg") {
        const assetRoot = process.env.AGENT_CANVAS_CLIENT_DIR ?? path.join(REPO_ROOT, "public");
        const svg = readFileSync(path.join(assetRoot, "kannstoperi-reference.svg"), "utf8");
        assertPassiveSvg(svg);
        return renderEmbeddedSvg(svg, node.id, 660, 888, width, height);
      }
      return `<image href="${escapeAttribute(node.content.src)}" width="${number(width)}" height="${number(height)}" preserveAspectRatio="xMidYMid slice"/>`;
    }
  }
  if (!node.content.text) return "";
  const text = layoutNodeText(node, width, height);
  return `<text data-canvas-text="true" data-canvas-font-request="${escapeAttribute(text.requestedFamily)}" data-canvas-font-resolved="${escapeAttribute(text.resolvedFamily)}"${text.fallbackReason ? ` data-canvas-font-fallback="${escapeAttribute(text.fallbackReason)}"` : ""} fill="${escapeAttribute(node.style.color)}" font-family="${escapeAttribute(text.fontFamily)}" font-size="${number(text.fontSize)}" font-weight="${text.fontWeight}" style="font-variation-settings:${escapeAttribute(text.fontVariationSettings)};font-optical-sizing:none;font-kerning:none;font-variant-ligatures:none" text-anchor="${text.textAnchor}" xml:space="preserve">${text.lines.map((line) => `<tspan x="${number(line.x)}" y="${number(line.y)}">${escapeText(line.text)}</tspan>`).join("")}</text>`;
}

function renderFigureSource(
  source: FigureSource,
  nodeId: string,
  width: number,
  height: number,
): string {
  return renderEmbeddedSvg(source.render.svg, nodeId, source.render.width, source.render.height, width, height);
}

function renderEmbeddedSvg(svg: string, nodeId: string, sourceWidth: number, sourceHeight: number, width: number, height: number, preserveAspectRatio = "xMidYMid meet"): string {
  assertPassiveSvg(svg);
  const prefix = `source-${xmlId(nodeId)}-`;
  const xml = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = xml.documentElement!;
  const elements = [root, ...Array.from(root.getElementsByTagName("*"))];
  const ids = new Map(elements.filter((element) => element.hasAttribute("id")).map((element) => {
    const id = element.getAttribute("id")!;
    return [id, `${prefix}${xmlId(id)}`];
  }));
  const references = (value: string) => value.replace(/url\(\s*["']?#([^\s'"\)]+)["']?\s*\)/g,
    (_match, id: string) => `url(#${ids.get(id) ?? id})`);
  for (const element of elements) {
    // Imported source markup cannot claim ownership of Canvas-generated text.
    element.removeAttribute("data-canvas-text");
    element.removeAttribute("data-canvas-outlined");
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.localName === "id") attribute.value = ids.get(attribute.value)!;
      else if (attribute.localName === "href" && attribute.value.startsWith("#")) {
        attribute.value = `#${ids.get(attribute.value.slice(1)) ?? attribute.value.slice(1)}`;
      } else attribute.value = references(attribute.value);
    }
    if (element.localName === "style") {
      let css = references(element.textContent ?? "");
      for (const [id, replacement] of ids) {
        css = css.replace(new RegExp(`#${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`, "g"), `#${replacement}`);
      }
      element.textContent = css.replace(/(^|})\s*([^{}]+)\{/g, (_match, before: string, selectors: string) =>
        `${before}${selectors.split(",").map((selector) => `#${prefix}root ${selector.trim()}`).join(",")}{`,
      );
    }
  }
  root.removeAttribute("x");
  root.removeAttribute("y");
  root.setAttribute("width", number(width));
  root.setAttribute("height", number(height));
  if (!root.hasAttribute("viewBox")) root.setAttribute("viewBox", `0 0 ${number(sourceWidth)} ${number(sourceHeight)}`);
  root.setAttribute("preserveAspectRatio", preserveAspectRatio);
  return `<g id="${prefix}root">${new XMLSerializer().serializeToString(root)}</g>`;
}

function renderConnector(
  document: CanvasDocument,
  frame: SceneNode,
  connector: Connector,
): string {
  const origin = nodeRect(document.scene, frame.id);
  const route = routeConnector(document.scene, connector);
  const points = route.points.map((point) => ({
    x: point.x - origin.x,
    y: point.y - origin.y,
  }));
  const dash =
    connector.stroke.dash === "dashed"
      ? ' stroke-dasharray="8 6"'
      : connector.stroke.dash === "dotted"
        ? ' stroke-dasharray="2 5"'
        : "";
  const path = `<path d="${pointsPath(points)}" fill="none" stroke="${escapeAttribute(connector.stroke.color)}" stroke-width="${number(connector.stroke.width)}"${dash} stroke-linecap="round" stroke-linejoin="round"/>`;
  const arrows = [
    renderArrow(connector.startArrow, points[0], points[1], connector),
    renderArrow(
      connector.endArrow,
      points.at(-1)!,
      points.at(-2),
      connector,
    ),
  ].join("");
  const label = connector.label.text
    ? (() => {
        const point = connectorLabelPoint(
          route,
          connector.label.position,
          connector.label.offset,
        );
        return `<text data-canvas-text="true" x="${number(point.x - origin.x)}" y="${number(point.y - origin.y)}" fill="${escapeAttribute(connector.stroke.color)}" font-family="${CANVAS_FONT_FAMILY}" font-size="12" font-weight="700" text-anchor="middle">${escapeText(connector.label.text)}</text>`;
      })()
    : "";
  return `<g>${path}${arrows}${label}</g>`;
}

function renderArrow(
  kind: Connector["startArrow"],
  tip: ScenePoint,
  adjacent: ScenePoint | undefined,
  connector: Connector,
): string {
  if (kind === "none" || !adjacent) return "";
  const dx = tip.x - adjacent.x;
  const dy = tip.y - adjacent.y;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  const px = -uy;
  const py = ux;
  const size = 8 + connector.stroke.width;
  const back = { x: tip.x - ux * size, y: tip.y - uy * size };
  const left = { x: back.x + px * size * 0.55, y: back.y + py * size * 0.55 };
  const right = { x: back.x - px * size * 0.55, y: back.y - py * size * 0.55 };
  const color = escapeAttribute(connector.stroke.color);
  if (kind === "open-arrow") {
    return `<path d="M ${number(left.x)} ${number(left.y)} L ${number(tip.x)} ${number(tip.y)} L ${number(right.x)} ${number(right.y)}" fill="none" stroke="${color}" stroke-width="${number(connector.stroke.width)}"/>`;
  }
  const rear = { x: tip.x - ux * size * 2, y: tip.y - uy * size * 2 };
  const points = kind === "diamond" ? [tip, left, rear, right] : [tip, left, right];
  return `<polygon points="${points.map((point) => `${number(point.x)},${number(point.y)}`).join(" ")}" fill="${color}" stroke="${color}" stroke-width="${number(connector.stroke.width)}"/>`;
}

export async function prepareExportSvg(svg: string): Promise<string> {
  assertPassiveSvg(svg, { maxBytes: 64 * 1024 * 1024 });
  const xml = new DOMParser().parseFromString(svg, "image/svg+xml");
  const color = (value: string) => {
    const match = /^#([\da-f]{4}|[\da-f]{8})$/i.exec(value.trim());
    if (!match) return value;
    const rgba = match[1].length === 4 ? Array.from(match[1]).map((digit) => digit.repeat(2)).join("") : match[1];
    return `rgba(${parseInt(rgba.slice(0, 2), 16)},${parseInt(rgba.slice(2, 4), 16)},${parseInt(rgba.slice(4, 6), 16)},${number(parseInt(rgba.slice(6, 8), 16) / 255)})`;
  };
  const cssColors = (value: string) => value.replace(/((?:fill|stroke|color|stop-color|flood-color)\s*:\s*)(#[\da-f]{8}|#[\da-f]{4})(?=\s*(?:;|}|$))/gi,
    (_match, property: string, value: string) => property + color(value));
  for (const element of [xml.documentElement!, ...Array.from(xml.getElementsByTagName("*"))]) {
    for (const name of ["fill", "stroke", "color", "stop-color", "flood-color"]) {
      if (element.hasAttribute(name)) element.setAttribute(name, color(element.getAttribute(name)!));
    }
    if (element.hasAttribute("style")) element.setAttribute("style", cssColors(element.getAttribute("style")!));
    if (element.localName === "style") element.textContent = cssColors(element.textContent ?? "");
  }
  for (const image of Array.from(xml.getElementsByTagName("image"))) {
    const attribute = image.hasAttribute("href") ? "href" : "xlink:href";
    const href = image.getAttribute(attribute)!;
    const bytes = embeddedRasterImage(href);
    // PDFKit cannot decode WebP. Both published outputs use the same lossless
    // raster conversion, performed only from already validated embedded bytes.
    if (href.startsWith("data:image/webp;")) {
      const png = await sharp(bytes).png().toBuffer();
      image.setAttribute(attribute, `data:image/png;base64,${png.toString("base64")}`);
    }
  }
  let textCharacters = 0, outlineBytes = 0;
  for (const text of Array.from(xml.getElementsByTagName("text"))) {
    if (text.getAttribute("data-canvas-text") !== "true" || text.hasAttribute("data-canvas-outlined")) continue;
    textCharacters += (text.textContent ?? "").length;
    if (textCharacters > 50_000) throw new Error("Rendered text exceeds 50000 characters; export a smaller frame");
    const request = text.getAttribute("data-canvas-font-request") ?? CANVAS_FONT_FAMILY;
    const weight = Number(text.getAttribute("font-weight"));
    const size = Number(text.getAttribute("font-size"));
    const font = exportCanvasFont(request, weight, size);
    const scale = size / font.unitsPerEm;
    const anchor = text.getAttribute("text-anchor");
    const spans = Array.from(text.getElementsByTagName("tspan"));
    const lines = spans.length ? spans : [text];
    const paths = lines.flatMap((line) => {
      const content = (line.textContent ?? "").normalize("NFC");
      // Keep mark positioning/shaping while disabling the optional kerning and
      // ligatures also disabled in the editor's deterministic text projection.
      const run = font.layout(content, { kern: false, liga: false, clig: false, dlig: false });
      const local = resolveCanvasFont(request, weight, size).fontVariationSettings !== "normal";
      const advances = run.positions.map((position) => local ? position.xAdvance * scale : Math.round(position.xAdvance / font.unitsPerEm * 1000) / 1000 * size);
      const advance = measureCanvasText(content, size, weight, request);
      let x = Number(line.getAttribute("x") ?? 0) - (anchor === "middle" ? advance / 2 : anchor === "end" ? advance : 0);
      const y = Number(line.getAttribute("y") ?? 0);
      return run.glyphs.map((glyph, index) => {
        const position = run.positions[index];
        const d = glyph.path.toSVG();
        const path = d ? `<path d="${d}" transform="translate(${x + position.xOffset * scale} ${y - position.yOffset * scale}) scale(${scale} ${-scale})"/>` : "";
        x += advances[index];
        return path;
      });
    }).join("");
    outlineBytes += Buffer.byteLength(paths, "utf8");
    if (outlineBytes > 64 * 1024 * 1024) throw new Error("Rendered glyph paths exceed 64 MiB; export a smaller frame");
    const title = lines.map((line) => line.textContent ?? "").join(" ");
    const outline = new DOMParser().parseFromString(`<g xmlns="http://www.w3.org/2000/svg" data-canvas-outline="true" fill="${escapeAttribute(text.getAttribute("fill") ?? "#17191d")}"><title>${escapeText(title)}</title>${paths}</g>`, "image/svg+xml").documentElement!;
    text.parentNode!.insertBefore(xml.importNode(outline, true), text);
    // Keep invisible text searchable in PDF and machine-readable in SVG; visible
    // glyphs use the resolved face's vectors, so viewers need no host font and
    // local system font files are never embedded in the portable artifact.
    text.setAttribute("opacity", "0");
    text.setAttribute("fill-opacity", "0");
    text.setAttribute("stroke", "none");
    text.setAttribute("data-canvas-outlined", "true");
  }
  return new XMLSerializer().serializeToString(xml);
}

// svg-to-pdfkit does not inherit <text opacity="0"> onto <tspan> children (so
// tspans paint opaquely over glyph outlines) and omits <text> entirely when
// fill-opacity is 0 or opacity is 0 without tspans. Transparent rgba(0,0,0,0)
// fill keeps every outlined label invisible while emitting searchable Unicode
// glyphs scaled to the exact measured Canvas line advance.
function preparePdfSvg(svg: string): string {
  const xml = new DOMParser().parseFromString(svg, "image/svg+xml");
  for (const text of Array.from(xml.getElementsByTagName("text"))) {
    if (text.getAttribute("data-canvas-outlined") !== "true") continue;
    const request = text.getAttribute("data-canvas-font-request") ?? CANVAS_FONT_FAMILY;
    const resolved = text.getAttribute("data-canvas-font-resolved") ?? request;
    const serif = resolved === "DejaVu Serif" || resolved === "New York" || request === "DejaVu Serif" || request === "system-serif";
    const weight = Number(text.getAttribute("font-weight") || 400);
    const size = Number(text.getAttribute("font-size") || 16);
    text.removeAttribute("opacity");
    text.removeAttribute("fill-opacity");
    text.setAttribute("fill", "rgba(0,0,0,0)");
    text.setAttribute("stroke", "none");
    text.setAttribute("font-family", serif ? "DejaVu Serif" : CANVAS_FONT_FAMILY);
    const spans = Array.from(text.getElementsByTagName("tspan"));
    for (const line of spans.length ? spans : [text]) {
      if (line !== text) {
        line.removeAttribute("opacity");
        line.removeAttribute("fill-opacity");
        line.removeAttribute("fill");
        line.removeAttribute("stroke");
      }
      const content = (line.textContent ?? "").normalize("NFC");
      const advance = Number.isFinite(size) && size > 0 ? measureCanvasText(content, size, Number.isFinite(weight) ? weight : 400, request) : 0;
      if (advance > 0) {
        line.setAttribute("textLength", number(advance));
        line.setAttribute("lengthAdjust", "spacingAndGlyphs");
      }
    }
  }
  return new XMLSerializer().serializeToString(xml);
}

function renderPdf(svg: string, widthMm: number, heightMm: number): Promise<Buffer> {
  const width = (widthMm * 72) / 25.4;
  const height = (heightMm * 72) / 25.4;
  const pdfSvg = preparePdfSvg(svg);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const pdf = new PDFDocument({ size: [width, height], margin: 0 });
    for (const family of [CANVAS_FONT_FAMILY, "DejaVu Serif"]) {
      const serif = family === "DejaVu Serif";
      pdf.registerFont(family, searchableCanvasFontPath(serif, false));
      pdf.registerFont(`${family}-Bold`, searchableCanvasFontPath(serif, true));
    }
    pdf.on("data", (chunk: Buffer) => chunks.push(chunk));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
    try {
      SVGtoPDF(pdf, pdfSvg, 0, 0, {
        width, height, preserveAspectRatio: "xMidYMid meet",
        fontCallback: (family, bold, italic, fontOptions) => {
          if (italic) fontOptions.fauxItalic = true;
          const serif = family === "DejaVu Serif" || family === "Canvas System Serif" || /(?:^|,)\s*serif\s*$/i.test(family);
          const base = serif ? "DejaVu Serif" : CANVAS_FONT_FAMILY;
          return bold ? `${base}-Bold` : base;
        },
        imageCallback: (href) => { embeddedRasterImage(href); return href; },
        documentCallback: (file) => { throw new Error(file ? "External SVG documents are not allowed" : "Unresolved SVG reference during export"); },
        warningCallback: (message: string) => { throw new Error(`PDF export: ${message}`); },
      });
      pdf.end();
    } catch (error) {
      reject(error);
    }
  });
}

async function atomicWrite(target: string, value: Buffer): Promise<void> {
  const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const handle = await open(temporary, "wx");
  try {
    await handle.writeFile(value);
    await handle.sync();
    await handle.close();
    await rename(temporary, target);
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

function pointsPath(points: ScenePoint[]): string {
  return points
    .map((point, index) => `${index ? "L" : "M"} ${number(point.x)} ${number(point.y)}`)
    .join(" ");
}

function slug(value: string): string {
  return (
    value
      .normalize("NFKD")
      .replace(/[^\w-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "figure"
  );
}

function formatWidth(value: number): string {
  return number(value).replace(".", "_");
}

function xmlId(value: string): string {
  return Buffer.from(value, "utf8").toString("hex");
}

function number(value: number): string {
  return Number(value.toFixed(4)).toString();
}

function escapeText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeAttribute(value: string): string {
  return escapeText(value).replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}
