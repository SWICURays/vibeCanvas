import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import PDFDocument from "pdfkit";
import SVGtoPDF from "svg-to-pdfkit";
import sharp from "sharp";
import { makeConnector, makeNode } from "../shared/types.js";
import { layoutNodeText } from "../domain/text.js";
import { DocumentStore } from "./store.js";
import { exportFigureFrame, prepareExportSvg } from "./export.js";
import { canvasMarks } from "./canvas-marks.js";
import { serverPdfRuntime } from "./pdf-runtime.js";
import { captureSourceFromImport } from "./captures.js";
import { createDemoDocument } from "../domain/demo.js";
import { equationOperations, tableOperations } from "../domain/scientific.js";
import { processNodeOperations } from "../domain/process.js";
import { resolveCanvasFont } from "../domain/fonts.js";
import { exportCanvasFont } from "./fonts.js";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "vibe-canvas-export-"));
  directories.push(directory);
  const store = new DocumentStore(path.join(directory, "documents"));
  await store.init(false);
  const document = await store.create("Export evidence", "export-evidence");
  return { directory, store, document, exportRoot: path.join(directory, "exports") };
}

describe("authoritative SVG/PDF export", () => {
  it("preserves scientific combining-mark positioning while using deterministic advances", async () => {
    const xml = new DOMParser().parseFromString(await prepareExportSvg('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><text data-canvas-text="true" font-family="DejaVu Sans" font-size="20" font-weight="400" x="0" y="20">x̄</text></svg>'), "image/svg+xml");
    const paths = Array.from(xml.getElementsByTagName("path"));
    const font = exportCanvasFont();
    const run = font.layout("x̄", { kern: false, liga: false, clig: false, dlig: false });
    expect(paths).toHaveLength(2);
    expect(run.positions[1].xOffset).not.toBe(0);
    const origin = Math.round(run.positions[0].xAdvance / font.unitsPerEm * 1000) / 1000 * 20;
    expect(paths[1].getAttribute("transform")).toBe(`translate(${origin + run.positions[1].xOffset * 20 / font.unitsPerEm} 20) scale(${20 / font.unitsPerEm} ${-20 / font.unitsPerEm})`);
  });
  it("retains requested font identity, Swedish wraps and selected-family vectors through instances and export", async () => {
    const { document, store, exportRoot } = await fixture();
    const copy = "Förmåga och övning gör det lättare att våga fråga. ÅÄÖ åäö.";
    const source = makeNode({ id: "font-source", name: "Font source", type: "Component", componentFamily: "fonts", width: 190, height: 170 });
    const label = makeNode({ id: "font-label", name: "Swedish serif", type: "Text", width: 188, height: 170, style: { fontFamily: "system-serif", fontSize: 17, fontWeight: 650 }, content: { text: "Original" } });
    const current = await store.apply(document.id, [
      { kind: "upsertComponentFamily", family: { id: "fonts", name: "Fonts", variants: [source.id], properties: { copy: { id: "copy", name: "Copy", type: "text", defaultValue: copy, bindings: { [source.id]: { nodeId: label.id } } } } } },
      { kind: "create", node: source },
      { kind: "create", parentId: source.id, node: label },
      { kind: "create", node: makeNode({ id: "font-frame", name: "Typography", type: "Frame", width: 600, height: 220 }) },
      { kind: "create", parentId: "font-frame", node: makeNode({ id: "font-instance", name: "Instance", type: "Instance", componentFamily: "fonts", componentSourceId: source.id, width: 190, height: 170, instanceOverrides: { copy } }) },
      ...["system-rounded", "Absent named face"].map((fontFamily, index) => ({ kind: "create" as const, parentId: "font-frame", node: makeNode({ id: `other-${index}`, name: fontFamily, type: "Text", x: 205 + 195 * index, width: 188, height: 170, style: { fontFamily, fontWeight: 700, fontSize: 17 }, content: { text: copy } }) })),
    ], "Typography", document.revision);
    const receipt = await exportFigureFrame(current, "font-frame", 180, exportRoot);
    const xml = new DOMParser().parseFromString(await readFile(receipt.svgPath, "utf8"), "image/svg+xml");
    const texts = Array.from(xml.getElementsByTagName("text"));
    expect(texts).toHaveLength(3);
    for (const text of texts) {
      const request = text.getAttribute("data-canvas-font-request")!;
      const weight = request === "system-serif" ? 650 : 700;
      const projected = layoutNodeText({ ...label, content: { text: copy }, style: { ...label.style, fontFamily: request, fontWeight: weight } }, 188, 170);
      expect(text.getAttribute("font-family")).toBe(projected.fontFamily);
      expect(text.getAttribute("data-canvas-font-resolved")).toBe(projected.resolvedFamily);
      expect(Array.from(text.getElementsByTagName("tspan")).map((span) => span.textContent)).toEqual(projected.lines.map((line) => line.text));
    }
    expect(texts.find((text) => text.getAttribute("data-canvas-font-request") === "Absent named face")!.getAttribute("data-canvas-font-fallback")).toContain("not in the supported font registry");
    const outlines = Array.from(xml.getElementsByTagName("g")).filter((group) => group.getAttribute("data-canvas-outline") === "true");
    expect(outlines).toHaveLength(3);
    expect(outlines[0].getElementsByTagName("path").item(0)!.getAttribute("d")).not.toBe(outlines[2].getElementsByTagName("path").item(0)!.getAttribute("d"));
    const provenance = JSON.parse(await readFile(receipt.provenancePath, "utf8"));
    expect(provenance.fonts).toContainEqual({ ...resolveCanvasFont("system-serif", 650, 17), fontSize: 17 });
    expect((await readFile(receipt.pdfPath)).toString("latin1")).toContain("/FontFile2");
    expect((await store.read(document.id)).scene.nodes[label.id].style.fontFamily).toBe("system-serif");
  });
  it("exports portable Greek glyph outlines, searchable text, equations and process symbols", async () => {
    const { document, store, directory, exportRoot } = await fixture();
    let current = await store.apply(document.id, [
      { kind: "create", node: makeNode({ id: "science", name: "Scientific figure", type: "Frame", width: 700, height: 400, style: { fill: "#ffffff" } }) },
      { kind: "create", parentId: "science", node: makeNode({ id: "greek", name: "Greek text", type: "Text", x: 20, y: 20, width: 300, height: 50, content: { text: "α β γ Δ μ ± β₂ x²" }, style: { fontSize: 20 } }) },
      ...equationOperations({ id: "equation", expression: "\\alpha_i^2 + \\frac{\\beta}{n}", parentId: "science" }),
      { kind: "move", ids: ["equation"], dx: 20, dy: 80 },
      ...processNodeOperations({ id: "decision", symbol: "decision", text: "Accept?", parentId: "science", x: 380, y: 20 }),
      ...tableOperations({ id: "table", rows: [["Quantity", "Estimate"], ["β₂", "0.25"]], parentId: "science", width: 300 }),
      { kind: "move", ids: ["table"], dx: 20, dy: 180 },
    ], "Scientific content", document.revision);
    const scene = current.scene;
    const undone = await store.history(document.id, "undo", current.revision);
    expect(undone.scene.nodes.science).toBeUndefined();
    current = await store.history(document.id, "redo", undone.revision);
    expect(current.scene).toEqual(scene);
    const restarted = new DocumentStore(path.join(directory, "documents"));
    await restarted.init(false);
    expect((await restarted.read(document.id)).scene).toEqual(scene);
    await expect(store.apply(document.id, [{ kind: "update", id: "equation", patch: { content: { equation: "\\require{html}" } } }], "Forbidden expression", current.revision)).rejects.toThrow("Unsupported equation command");
    expect((await restarted.read(document.id)).revision).toBe(current.revision);
    const receipt = await exportFigureFrame(await restarted.read(document.id), "science", 180, exportRoot);
    const svg = await readFile(receipt.svgPath, "utf8");
    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    expect(Array.from(parsed.getElementsByTagName("g")).filter((element) => element.getAttribute("data-canvas-outline") === "true").length).toBeGreaterThan(3);
    expect(svg).toContain("α β γ Δ μ ± β₂ x²");
    expect(svg).toContain('d="M 90 0 L 180 55 L 90 110 L 0 55 Z"');
    expect(svg).toContain('data-mml-node="msubsup"');
    expect(Array.from(parsed.getElementsByTagName("text")).filter((element) => element.getAttribute("data-canvas-outlined") === "true").every((element) => element.getAttribute("opacity") === "0")).toBe(true);
    expect(await prepareExportSvg(svg)).toBe(svg);
    expect((await readFile(receipt.pdfPath)).toString("latin1")).toContain("/FontFile2");
    expect(scene.nodes.equation.content.equation).toBe("\\alpha_i^2 + \\frac{\\beta}{n}");
  });
  it("exports resolved component text, shared wrapping, nested scopes and diamond geometry", async () => {
    const { document, store, exportRoot } = await fixture();
    const copy = "An overridden component sentence wraps over several lines.";
    const source = makeNode({ id: "source", name: "Source", type: "Component", componentFamily: "f", width: 150, height: 120 });
    const label = makeNode({ id: "label", name: "Label", type: "Text", width: 130, height: 120, content: { text: "Old source copy" }, style: { fontSize: 14 } });
    const current = await store.apply(document.id, [
      { kind: "upsertComponentFamily", family: { id: "f", name: "Family", variants: [source.id], properties: {
        copy: { id: "copy", name: "Copy", type: "text", defaultValue: "Default", bindings: { source: { nodeId: "label" } } },
      } } },
      { kind: "create", node: source },
      { kind: "create", parentId: source.id, node: label },
      { kind: "create", node: makeNode({ id: "frame", name: "Figure", type: "Frame", width: 500, height: 320 }) },
      { kind: "create", parentId: "frame", node: makeNode({ id: "instance", name: "Instance", type: "Instance", x: 20, y: 20, width: 150, height: 120, componentFamily: "f", componentSourceId: "source", instanceOverrides: { copy } }) },
      { kind: "create", parentId: "frame", node: makeNode({ id: "nested", name: "Nested scope", type: "Frame", x: 200, y: 20, width: 250, height: 200 }) },
      { kind: "createConnector", connector: makeConnector({ id: "edge", name: "Nested edge", scopeId: "nested", start: { kind: "point", x: 20, y: 40 }, end: { kind: "point", x: 180, y: 100 }, endArrow: "diamond", label: { text: "Nested edge", position: 0.5, offset: 0 } }) },
    ], "Export fixture", document.revision);
    const receipt = await exportFigureFrame(current, "frame", 160, exportRoot);
    const svg = await readFile(receipt.svgPath, "utf8");
    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    const actualLines = Array.from(parsed.getElementsByTagName("tspan")).map((span) => span.textContent);
    const expectedLines = layoutNodeText({ ...label, content: { text: copy } }, label.width, label.height).lines;
    expect(actualLines).toEqual(expectedLines.map((line) => line.text));
    expect(actualLines.length).toBeGreaterThan(1);
    expect(svg).not.toContain("Old source copy");
    expect(svg).toContain("Nested edge");
    const diamond = parsed.getElementsByTagName("polygon").item(0)!;
    expect(diamond.getAttribute("points")!.trim().split(/\s+/)).toHaveLength(4);
    const pdf = await readFile(receipt.pdfPath);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const provenance = JSON.parse(await readFile(receipt.provenancePath, "utf8"));
    expect(provenance.source).toMatchObject({ documentId: document.id, documentRevision: current.revision, frameId: "frame" });
    expect((await store.read(document.id)).revision).toBe(current.revision);
  });

  it("keeps same-named frames and repeated exports in distinct immutable three-file sets", async () => {
    const { document, store, exportRoot } = await fixture();
    const current = await store.apply(document.id, [
      ...["red", "blue"].map((id) => ({ kind: "create" as const, node: makeNode({ id, name: "F".repeat(240), type: "Frame", style: { fill: id } }) })),
    ], "Two figures", document.revision);
    const first = await exportFigureFrame(current, "red", 100, exportRoot);
    const original = await readFile(first.svgPath, "utf8");
    const second = await exportFigureFrame(current, "blue", 100, exportRoot);
    const repeated = await exportFigureFrame(current, "red", 100, exportRoot);
    expect(new Set([first.svgPath, second.svgPath, repeated.svgPath]).size).toBe(3);
    expect(await readFile(first.svgPath, "utf8")).toBe(original);
    expect(original).toContain('fill="red"');
    expect(await readFile(second.svgPath, "utf8")).toContain('fill="blue"');
    const sets = await readdir(path.join(exportRoot, document.id));
    expect(sets).toHaveLength(3);
    expect(sets.some((name) => name.startsWith(".export-"))).toBe(false);
    for (const receipt of [first, second, repeated]) {
      expect(await readdir(path.dirname(receipt.svgPath))).toHaveLength(3);
      expect(JSON.parse(await readFile(receipt.provenancePath, "utf8")).frame.id).toBe(receipt.frameId);
    }
  });

  it("rejects an ordinary local image reference before PDF rendering or publication", async () => {
    const { document, store, exportRoot } = await fixture();
    const current = await store.apply(document.id, [
      { kind: "create", node: makeNode({ id: "frame", name: "Figure", type: "Frame" }) },
      { kind: "create", parentId: "frame", node: makeNode({ id: "image", name: "Forbidden image", type: "Image", content: { src: "/tmp/not-an-allowed-export-resource.png" } }) },
    ], "Untrusted reference", document.revision);
    await expect(exportFigureFrame(current, "frame", 100, exportRoot)).rejects.toThrow(/external\/local|embedded/i);
    expect(await readdir(exportRoot).catch(() => [])).toEqual([]);
  });

  it("publishes the same decoded WebP pixels in SVG and PDF while retaining original capture evidence", async () => {
    const { document, store, exportRoot } = await fixture();
    const webp = await sharp({ create: { width: 5, height: 7, channels: 4, background: "#eb4527" } }).webp({ lossless: true }).toBuffer();
    const source = await captureSourceFromImport({ id: "webp", name: "WebP evidence", width: 5, height: 7, original: { mediaType: "image/webp", dataBase64: webp.toString("base64") } });
    const current = await store.apply(document.id, [
      { kind: "upsertCaptureSource", source },
      { kind: "create", node: makeNode({ id: "frame", name: "WebP figure", type: "Frame", width: 100, height: 140 }) },
      { kind: "create", parentId: "frame", node: makeNode({ id: "image", name: "Evidence", type: "Image", width: 100, height: 140, captureSourceId: source.id, captureRole: "reference" }) },
    ], "WebP evidence", document.revision);
    const receipt = await exportFigureFrame(current, "frame", 100, exportRoot);
    const svg = await readFile(receipt.svgPath, "utf8");
    expect(svg).not.toContain("data:image/webp");
    const href = new DOMParser().parseFromString(svg, "image/svg+xml").getElementsByTagName("image").item(0)!.getAttribute("href")!;
    const actualPixels = await sharp(Buffer.from(href.split(",")[1], "base64")).raw().toBuffer();
    const expectedPixels = await sharp(webp).raw().toBuffer();
    expect(actualPixels).toEqual(expectedPixels);
    expect((await readFile(receipt.pdfPath)).toString("latin1")).toContain("/Subtype /Image");
    expect((await store.read(document.id)).scene.captureSources.webp.original.dataBase64).toBe(webp.toString("base64"));
  });

  it("preserves SVG viewport and local definitions without cross-panel identifier or style collisions", async () => {
    const { document, store, exportRoot } = await fixture();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="20 30 100 100"><defs><linearGradient id="paint"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs><style>.mark{stroke:#000000;}</style><rect class="mark" x="20" y="30" width="100" height="100" fill="url(\'#paint\')"/></svg>';
    const sourceSvg = svg.replace("</svg>", '<text data-canvas-text="true" x="22" y="45" font-family="Helvetica" font-size="10">Source mark</text></svg>');
    const source = await captureSourceFromImport({ id: "svg", name: "Vector evidence", width: 100, height: 100, original: { mediaType: "image/svg+xml", dataBase64: Buffer.from(sourceSvg).toString("base64") } });
    const current = await store.apply(document.id, [
      { kind: "upsertCaptureSource", source },
      { kind: "create", node: makeNode({ id: "frame", name: "Panels", type: "Frame", width: 220, height: 100 }) },
      ...["a:b", "a/b"].map((id, index) => ({ kind: "create" as const, parentId: "frame", node: makeNode({ id, name: id, type: "Image", x: index * 120, width: 100, height: 100, captureSourceId: source.id, captureRole: "reference" }) })),
    ], "Vector evidence", document.revision);
    const receipt = await exportFigureFrame(current, "frame", 100, exportRoot);
    const exported = new DOMParser().parseFromString(await readFile(receipt.svgPath, "utf8"), "image/svg+xml");
    const gradients = Array.from(exported.getElementsByTagName("linearGradient")).map((element) => element.getAttribute("id"));
    expect(gradients).toHaveLength(2);
    expect(new Set(gradients).size).toBe(2);
    for (const id of gradients) expect(Array.from(exported.getElementsByTagName("rect")).some((element) => element.getAttribute("fill") === `url(#${id})`)).toBe(true);
    expect(Array.from(exported.getElementsByTagName("svg")).filter((element) => element.getAttribute("viewBox") === "20 30 100 100")).toHaveLength(2);
    const styles = Array.from(exported.getElementsByTagName("style")).map((element) => element.textContent!);
    expect(styles.every((style) => /^#source-[a-f\d]+-root \.mark\{/.test(style))).toBe(true);
    const sourceText = Array.from(exported.getElementsByTagName("text"));
    expect(sourceText).toHaveLength(2);
    expect(sourceText.every((element) => !element.hasAttribute("data-canvas-text") && !element.hasAttribute("opacity") && element.getAttribute("font-family") === "Helvetica")).toBe(true);
  });

  // Regression for previously persisted image references and SVG evidence with
  // raster inspection previews. Retire if these source contracts are migrated.
  it("exports legacy SVG data URLs and SVG sources with raster previews as vectors", async () => {
    const { document, store, exportRoot } = await fixture();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><path d="M0 0H120V80H0Z" fill="#ff0000"/></svg>';
    const png = (await sharp(Buffer.from(svg)).png().toBuffer()).toString("base64");
    const source = await captureSourceFromImport({ id: "vector-preview", name: "Vector with preview", width: 120, height: 80,
      original: { mediaType: "image/svg+xml", dataBase64: Buffer.from(svg).toString("base64") },
      preview: { mediaType: "image/png", dataBase64: png, width: 120, height: 80 },
    });
    const current = await store.apply(document.id, [
      { kind: "upsertCaptureSource", source },
      { kind: "create", node: makeNode({ id: "legacy-frame", name: "Legacy vectors", type: "Frame", width: 240, height: 80 }) },
      { kind: "create", parentId: "legacy-frame", node: makeNode({ id: "legacy-svg", name: "Legacy data URL", type: "Image", width: 120, height: 80, content: { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` } }) },
      { kind: "create", parentId: "legacy-frame", node: makeNode({ id: "preview-svg", name: "Vector with preview", type: "Image", x: 120, width: 120, height: 80, captureSourceId: source.id, captureRole: "reference" }) },
    ], "Legacy vectors", document.revision);
    const receipt = await exportFigureFrame(current, "legacy-frame", 120, exportRoot);
    const vector = await readFile(receipt.svgPath, "utf8");
    expect(vector.match(/d="M0 0H120V80H0Z"/g)).toHaveLength(2);
    expect(vector).not.toMatch(/<image\b|data:image\/png/);
    expect((await readFile(receipt.pdfPath)).toString("latin1")).not.toContain("/Subtype /Image");
    await expect(exportFigureFrame({ ...current, scene: { ...current.scene, nodes: { ...current.scene.nodes, "legacy-svg": {
      ...current.scene.nodes["legacy-svg"], content: { src: `data:image/svg+xml,${encodeURIComponent(svg.replace("</svg>", '<use href="file:///tmp/external.svg#mark"/></svg>'))}` },
    } } } }, "legacy-frame", 120, exportRoot)).rejects.toThrow("resources must be local fragment references");
  });

  it("exports the representative flowchart's translucent borders and all labels", async () => {
    const { exportRoot } = await fixture();
    const receipt = await exportFigureFrame(createDemoDocument(), "relay-flow", 180, exportRoot);
    const svg = await readFile(receipt.svgPath, "utf8");
    expect(svg).toContain("rgba(255,255,255,0.2667)");
    for (const label of ["interpret", "audit", "yes", "try again", "Revise labels"]) expect(svg).toContain(label);
    expect((await readFile(receipt.pdfPath)).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("paints each outlined label once in PDF while preserving searchable Unicode and connector text without review marks", async () => {
    const { document, store, exportRoot } = await fixture();
    const current = await store.apply(document.id, [
      { kind: "create", node: makeNode({ id: "board", name: "Synthetic profile", type: "Frame", width: 640, height: 220, style: { fill: "#F7F8F4", radius: 0 } }) },
      { kind: "create", parentId: "board", node: makeNode({ id: "header", name: "Header", type: "Text", x: 260, y: 18, width: 356, height: 28, content: { text: "Grafisk profil    /    Förslag, december 2026" }, style: { fontFamily: "system-serif", fontSize: 17, fontWeight: 500, textAlign: "right", color: "#465752" } }) },
      { kind: "create", parentId: "board", node: makeNode({ id: "banner", name: "Banner", type: "Shape", x: 24, y: 58, width: 592, height: 92, style: { fill: "#225CA5", radius: 0 } }) },
      { kind: "create", parentId: "board", node: makeNode({ id: "title", name: "Title", type: "Text", x: 48, y: 74, width: 300, height: 64, content: { text: "Teknik" }, style: { fontFamily: "system-rounded", fontSize: 52, fontWeight: 700, color: "#FFFFFF" } }) },
      { kind: "create", parentId: "board", node: makeNode({ id: "swatch", name: "Swatch", type: "Text", x: 24, y: 174, width: 380, height: 26, content: { text: "Skogsgrönt #236448 · α β ± β₂" }, style: { fontFamily: "Menlo", fontSize: 16, fontWeight: 400, color: "#18211F" } }) },
      { kind: "createConnector", connector: makeConnector({ id: "flow", name: "Flow", scopeId: "board", start: { kind: "point", x: 430, y: 186 }, end: { kind: "point", x: 600, y: 186 }, stroke: { color: "#236448", width: 2, dash: "solid" }, label: { text: "Flöde åäö", position: 0.5, offset: 0 } }) },
    ], "Synthetic profile board", document.revision);

    const marks = canvasMarks(store);
    const human = await marks.set(document.id, { expectedVersion: 0, expectedDocumentRevision: current.revision, rect: { x: 20, y: 54, width: 340, height: 100 } }, "ui");
    await marks.set(document.id, { expectedVersion: human.version, expectedDocumentRevision: current.revision, rect: { x: 250, y: 12, width: 370, height: 36 } }, "mcp");

    const receipt = await exportFigureFrame(await store.read(document.id), "board", 320, exportRoot);
    const svg = await readFile(receipt.svgPath, "utf8");
    const pdfBytes = await readFile(receipt.pdfPath);
    expect(svg).not.toContain("canvas-mark");

    // Build a single-visible-rendering reference PDF from the exact same SVG with
    // all outlined <text> nodes removed so only the visible glyph paths remain.
    const outlineXml = new DOMParser().parseFromString(svg, "image/svg+xml");
    for (const text of Array.from(outlineXml.getElementsByTagName("text"))) {
      if (text.getAttribute("data-canvas-outlined") === "true") text.parentNode?.removeChild(text);
    }
    const outlineOnlySvg = new XMLSerializer().serializeToString(outlineXml);
    const ptWidth = (receipt.widthMm * 72) / 25.4;
    const ptHeight = (receipt.heightMm * 72) / 25.4;
    const outlineOnlyPdf = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const doc = new PDFDocument({ size: [ptWidth, ptHeight], margin: 0 });
      doc.on("data", (chunk: Buffer) => chunks.push(chunk));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);
      SVGtoPDF(doc, outlineOnlySvg, 0, 0, { width: ptWidth, height: ptHeight, preserveAspectRatio: "xMidYMid meet" });
      doc.end();
    });

    const require = createRequire(import.meta.url);
    const standardFontDataUrl = `${pathToFileURL(path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts")).href}/`;
    const inspectPdf = async (bytes: Uint8Array) => {
      const { getDocument } = await serverPdfRuntime();
      const task = getDocument({
        data: new Uint8Array(bytes),
        standardFontDataUrl,
        useWorkerFetch: false,
        useSystemFonts: false,
        disableFontFace: true,
        enableXfa: false,
        useWasm: false,
        isOffscreenCanvasSupported: false,
        isImageDecoderSupported: false,
        verbosity: 0,
      });
      try {
        const pdf = await task.promise;
        expect(pdf.numPages).toBe(1);
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 1.5 });
        expect(viewport.width).toBeCloseTo(ptWidth * 1.5, 1);
        expect(viewport.height).toBeCloseTo(ptHeight * 1.5, 1);
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const context = canvas.getContext("2d");
        await page.render({ canvasContext: context as never, viewport, canvas: canvas as never }).promise;
        const extracted = (await page.getTextContent()).items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        return { pixels: context.getImageData(0, 0, canvas.width, canvas.height).data, extracted };
      } finally {
        await task.destroy();
      }
    };

    const actual = await inspectPdf(pdfBytes);
    const singleVisible = await inspectPdf(outlineOnlyPdf);
    expect(singleVisible.extracted).toBe("");

    let differingPixels = 0;
    for (let index = 0; index < actual.pixels.length; index += 4) {
      if (
        actual.pixels[index] !== singleVisible.pixels[index] ||
        actual.pixels[index + 1] !== singleVisible.pixels[index + 1] ||
        actual.pixels[index + 2] !== singleVisible.pixels[index + 2] ||
        actual.pixels[index + 3] !== singleVisible.pixels[index + 3]
      ) {
        differingPixels += 1;
      }
    }
    expect(differingPixels).toBe(0);

    for (const expected of [
      "Grafisk profil / Förslag, december 2026",
      "Teknik",
      "Skogsgrönt #236448 · α β ± β₂",
      "Flöde åäö",
    ]) {
      expect(actual.extracted).toContain(expected);
    }
  });
});
