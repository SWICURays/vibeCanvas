import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createCanvas, DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import sharp from "sharp";
import PDFDocument from "pdfkit";
import SVGtoPDF from "svg-to-pdfkit";

const require = createRequire(import.meta.url);
for (const [name, value] of Object.entries({ DOMMatrix, ImageData, Path2D })) {
  if (typeof Reflect.get(globalThis, name) !== "function") {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  }
}
const pdfWorkerUrl = pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs")).href;
await import(pdfWorkerUrl);
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
const standardFontDataUrl = `${pathToFileURL(path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts")).href}/`;

const directory = await mkdtemp(path.join(os.tmpdir(), "vibe-canvas-desktop-smoke-"));
const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const executable = process.env.VIBE_CANVAS_EXECUTABLE ?? path.resolve(`release/Vibe Canvas-darwin-${process.arch}/Vibe Canvas.app/Contents/MacOS/Vibe Canvas`);
let child;
let client;
let logs = "";
let evidence;
const invokedTools = new Set();

function callTool(name, args) {
  invokedTools.add(name);
  return client.callTool({ name, arguments: args });
}

async function inspectExportPdf(bytes) {
  const task = pdfjs.getDocument({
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
    const doc = await task.promise;
    assert.equal(doc.numPages, 1);
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1.5 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext("2d");
    await page.render({ canvasContext: context, viewport, canvas }).promise;
    const extracted = (await page.getTextContent()).items.map((item) => item.str ?? "").join(" ").replace(/\s+/g, " ").trim();
    return { pixels: context.getImageData(0, 0, canvas.width, canvas.height).data, extracted };
  } finally {
    await task.destroy();
  }
}

async function request(route, method = "GET", data) {
  const response = await fetch(`${origin}${route}`, { method, signal: AbortSignal.timeout(30_000), ...(data === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }) });
  const result = await response.json();
  assert.equal(response.ok, true, JSON.stringify(result));
  return result;
}
async function launch() {
  child = spawn(executable, [], { env: { ...process.env, VIBE_CANVAS_USER_DATA: directory, VIBE_CANVAS_PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => { logs += chunk; });
  child.stderr.on("data", (chunk) => { logs += chunk; });
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`App exited ${child.exitCode ?? child.signalCode}: ${logs}`);
    const state = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) }).then((r) => r.json()).catch(() => null);
    if (state?.service === "agent-canvas" && state.runtime === "desktop") return state;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Packaged app did not become ready. ${logs}\n${await readFile(path.join(directory, "logs", "desktop.log"), "utf8").catch(() => "")}`);
}
async function stop() {
  await client?.close().catch(() => undefined);
  client = undefined;
  if (child && child.exitCode === null && child.signalCode === null) {
    const processToStop = child;
    const exited = new Promise((resolve) => processToStop.once("exit", resolve));
    processToStop.kill("SIGTERM");
    await Promise.race([exited, new Promise((_, reject) => setTimeout(() => reject(new Error("App did not stop gracefully")), 8000).unref())]);
  }
}
try {
  const identity = await launch();
  // Packaged-effect controls for local font delivery. Keep these here while
  // Electron utility-process font loading differs from ordinary Node tests.
  const fontManifest = await request("/api/fonts");
  const proofFonts = ["New York", "SF Rounded", "Avenir Next"].map((family) => {
    const face = fontManifest.faces.find((face) => face.family === family && face.minWeight <= 400 && face.maxWeight >= 400);
    assert.ok(face, `Packaged runtime must discover ${family}`);
    return face;
  });
  const fontEvidence = [];
  for (const font of proofFonts) {
    const response = await fetch(`${origin}/api/fonts/${font.id}`, { signal: AbortSignal.timeout(30_000) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "font/otf");
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length > 1000);
    const sha256 = response.headers.get("x-canvas-font-sha256");
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
    assert.notEqual(bytes.toString("ascii", 0, 4), "ttcf", "Browser must receive the selected standalone face");
    fontEvidence.push({ id: font.id, family: font.family, bytes: bytes.length, sha256 });
  }
  const unknownFont = await fetch(`${origin}/api/fonts/not-an-approved-font`, { signal: AbortSignal.timeout(30_000) });
  assert.equal(unknownFont.status, 404);
  await unknownFont.arrayBuffer();
  const document = await request("/api/documents", "POST", { name: "Packaged app persistence proof" });
  const framed = await request(`/api/documents/${document.id}/operations`, "POST", {
    expectedRevision: document.revision, label: "Create export frame",
    operations: [{ kind: "create", node: { id: "proof-frame", type: "Frame", name: "Packaged proof", x: 0, y: 0, width: 620, height: 610, style: { fill: "#ffffff" } } }],
  });
  const png = await sharp(randomBytes(512 * 512 * 3), { raw: { width: 512, height: 512, channels: 3 } }).png().toBuffer();
  assert.ok(png.length > 100_000);
  let imported = await request(`/api/documents/${document.id}/capture-sources/import`, "POST", {
    expectedRevision: framed.revision,
    source: { id: "desktop-proof", name: "Normal-sized photograph control", original: { mediaType: "image/png", dataBase64: png.toString("base64") }, width: 512, height: 512 },
    node: { id: "reference", name: "Imported evidence", parentId: "proof-frame", x: 80, y: 80, width: 320, height: 320 },
  });
  // Ordinary Node tests cannot detect Electron utility-process PDF.js detection.
  // Keep real multi-page import in the packaged-effect gate.
  const pdfDocument = new PDFDocument({ size: [512, 512], margin: 0 });
  const chunks = []; pdfDocument.on("data", (chunk) => chunks.push(chunk));
  const complete = new Promise((resolve) => pdfDocument.on("end", resolve));
  pdfDocument.rect(0, 0, 512, 512).fill("blue").addPage().rect(0, 0, 512, 512).fill("red");
  pdfDocument.end(); await complete;
  const pdfOriginal = Buffer.concat(chunks);
  const pdfPreview = await sharp({ create: { width: 512, height: 512, channels: 3, background: "red" } }).png().toBuffer();
  imported = await request(`/api/documents/${document.id}/capture-sources/import`, "POST", {
    expectedRevision: imported.document.revision,
    source: { id: "pdf-proof", name: "Selected PDF page two", original: { mediaType: "application/pdf", dataBase64: pdfOriginal.toString("base64") }, preview: { mediaType: "image/png", dataBase64: pdfPreview.toString("base64"), width: 512, height: 512 }, width: 512, height: 512, pageNumber: 2, pageCount: 2 },
    node: { id: "pdf-reference", name: "PDF page two", parentId: "proof-frame", x: 440, y: 80, width: 100, height: 100 },
  });
  client = new Client({ name: "vibe-canvas-desktop-smoke", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
  const catalog = (await client.listTools()).tools;
  assert.equal(catalog.length, 57, "Packaged SDK catalogue must contain all current tools");
  assert.equal(new Set(catalog.map((tool) => tool.name)).size, 57);
  const keyContracts = {
    apply_operations: ["documentId", "expectedRevision", "operations"],
    create_proposal: ["documentId", "expectedRevision", "operations"],
    import_capture_source: ["documentId", "expectedRevision", "source"],
    set_instance_property: ["documentId", "instanceId", "propertyId", "value", "clear"],
    read_canvas_context: ["documentId", "markId", "includeImage"],
    set_canvas_mark: ["documentId", "expectedVersion", "expectedDocumentRevision", "rect"],
    clear_canvas_mark: ["documentId", "expectedVersion", "markId"],
    list_fonts: ["query", "offset", "limit"],
    create_svg: ["documentId", "expectedRevision", "svg"],
  };
  const inspectItems = (schema) => {
    if (!schema || typeof schema !== "object") return;
    assert.equal(Array.isArray(schema.items), false, "Homogeneous exact-four arrays must advertise object-valued items");
    for (const child of Object.values(schema)) inspectItems(child);
  };
  for (const [name, fields] of Object.entries(keyContracts)) {
    const tool = catalog.find((entry) => entry.name === name);
    assert.ok(tool, `Missing ${name} in packaged SDK catalogue`);
    assert.equal(tool.inputSchema.type, "object");
    for (const field of fields) assert.ok(tool.inputSchema.properties?.[field], `${name} must advertise ${field}`);
    if (name === "apply_operations" || name === "create_proposal") {
      const operations = tool.inputSchema.properties.operations;
      assert.equal(operations.type, "array");
      assert.ok(operations.items?.anyOf?.length > 10, `${name} must retain typed operation variants`);
    }
    inspectItems(tool.inputSchema);
  }
  const fontNodes = [
    { id: "proof-serif", family: "system-serif", resolved: "New York", text: "Ångström och övning · New York", y: 474 },
    { id: "proof-rounded", family: "system-rounded", resolved: "SF Rounded", text: "ÅÄÖ åäö · Rounded 123", y: 516 },
    { id: "proof-avenir", family: "Avenir Next", resolved: "Avenir Next", text: "Avenir Next · Förmåga ÅÄÖ åäö", y: 558 },
  ];
  const result = await callTool("apply_operations", {
    documentId: document.id, expectedRevision: imported.document.revision, label: "Packaged MCP proof",
    operations: [
      { kind: "create", node: { id: "proof-text", type: "Text", name: "MCP proof", content: { text: "Same packaged engine, same document" }, x: 80, y: 430, width: 420, height: 36 }, parentId: "proof-frame" },
      ...fontNodes.map((font) => ({ kind: "create", parentId: "proof-frame", node: { id: font.id, type: "Text", name: font.family, content: { text: font.text }, x: 80, y: font.y, width: 460, height: 36, style: { fontFamily: font.family, fontSize: 22, fontWeight: 650 } } })),
    ],
  });
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const fonts = await callTool("list_fonts", { query: "Avenir Next" });
  assert.notEqual(fonts.isError, true, JSON.stringify(fonts));
  assert.ok(fonts.structuredContent.fonts.find((font) => font.family === "Avenir Next" && font.weights.includes(600)));
  const directSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40"><defs><linearGradient id="vector-paint"><stop offset="0" stop-color="#1199ff"/><stop offset="1" stop-color="#ff8844"/></linearGradient></defs><path d="M0 0H100V40H0Z" fill="url(#vector-paint)"/></svg>';
  const vector = await callTool("create_svg", { documentId: document.id, expectedRevision: result.structuredContent.revision, svg: directSvg, name: "Direct SVG", parentId: "proof-frame", x: 400, y: 350 });
  assert.notEqual(vector.isError, true, JSON.stringify(vector));
  assert.equal(vector.structuredContent.vectorSourcePreserved, true);
  const vectorId = vector.structuredContent.nodeId, vectorSourceId = vector.structuredContent.source.id;
  const capture = await callTool("view_capture_source", { documentId: document.id, sourceId: "desktop-proof" });
  const image = capture.content.find((item) => item.type === "image");
  assert.ok(image);
  assert.equal(image.data, png.toString("base64"));
  const current = await request(`/api/documents/${document.id}`);
  assert.ok(current.scene.nodes["proof-text"]);
  for (const font of fontNodes) assert.equal(current.scene.nodes[font.id].style.fontFamily, font.family);
  assert.equal(current.undo.some((entry) => "scene" in entry), false);
  const stale = await fetch(`${origin}/api/documents/${document.id}/operations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedRevision: 0, label: "Rejected stale edit", operations: [{ kind: "delete", ids: ["reference"] }] }) });
  assert.equal(stale.ok, false);
  await stale.arrayBuffer();
  // Review context is a sidecar, not a second scene/undo command owner.
  const emptyContext = await callTool("read_canvas_context", {});
  assert.notEqual(emptyContext.isError, true, JSON.stringify(emptyContext));
  assert.equal(emptyContext.structuredContent.mark, null);
  assert.equal(emptyContext.content.some((item) => item.type === "image"), false);
  const humanMarks = await request(`/api/documents/${document.id}/marks`, "PUT", {
    expectedVersion: 0, expectedDocumentRevision: current.revision,
    rect: { x: 70, y: 422, width: 480, height: 180 },
  });
  const humanMark = humanMarks.marks.find((mark) => mark.actor === "ui");
  assert.ok(humanMark);
  for (const font of fontNodes) assert.ok(humanMark.nodeIds.includes(font.id));
  const context = await callTool("read_canvas_context", {});
  assert.notEqual(context.isError, true, JSON.stringify(context));
  assert.equal(context.structuredContent.documentId, document.id);
  assert.equal(context.structuredContent.mark.id, humanMark.id);
  assert.equal(context.structuredContent.stale, false);
  assert.equal(context.structuredContent.currentDocumentRevision, current.revision);
  const contextImage = context.content.find((item) => item.type === "image");
  assert.ok(contextImage);
  assert.equal(contextImage.mimeType, "image/png");
  const markPng = Buffer.from(contextImage.data, "base64");
  assert.equal(createHash("sha256").update(markPng).digest("hex"), humanMark.imageSha256);
  const markPixels = await sharp(markPng).metadata();
  assert.equal(markPixels.width, context.structuredContent.image.width);
  assert.equal(markPixels.height, context.structuredContent.image.height);
  const staleMark = await callTool("set_canvas_mark", {
    documentId: document.id, expectedVersion: 0, expectedDocumentRevision: current.revision,
    rect: { x: 70, y: 474, width: 480, height: 38 },
  });
  assert.equal(staleMark.isError, true);
  assert.match(JSON.stringify(staleMark.content), /Revision conflict/);
  assert.deepEqual(await request(`/api/documents/${document.id}/marks`), humanMarks);
  const agentResult = await callTool("set_canvas_mark", {
    documentId: document.id, expectedVersion: humanMarks.version, expectedDocumentRevision: current.revision,
    rect: { x: 70, y: 474, width: 480, height: 38 },
  });
  assert.notEqual(agentResult.isError, true, JSON.stringify(agentResult));
  const agentMark = agentResult.structuredContent.marks.find((mark) => mark.actor === "mcp");
  assert.ok(agentMark);
  assert.ok(agentMark.nodeIds.includes("proof-serif"));
  assert.equal(agentResult.structuredContent.marks.length, 2);
  assert.deepEqual(agentResult.structuredContent.marks.find((mark) => mark.actor === "ui"), humanMark);
  const afterAgentContext = await callTool("read_canvas_context", {});
  assert.equal(afterAgentContext.structuredContent.mark.id, humanMark.id, "Agent reply must never replace default human context");
  assert.deepEqual(await request(`/api/documents/${document.id}`), current, "Marks must not alter scene, revision, or undo/redo");
  const exported = await request(`/api/documents/${document.id}/exports`, "POST", { frameId: "proof-frame", widthMm: 180 });
  const svg = await readFile(exported.svgPath, "utf8");
  const pdf = await readFile(exported.pdfPath);
  const provenance = JSON.parse(await readFile(exported.provenancePath, "utf8"));
  assert.ok(svg.includes("Same packaged engine, same document"));
  assert.ok(svg.includes(png.toString("base64")));
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.equal(provenance.document.revision, current.revision);
  for (const font of fontNodes) {
    assert.ok(svg.includes(`data-canvas-font-request="${font.family}"`));
    assert.ok(svg.includes(`data-canvas-font-resolved="${font.resolved}"`));
    assert.ok(svg.includes(font.text));
    const resolution = provenance.fonts.find((entry) => entry.requestedFamily === font.family);
    assert.ok(resolution);
    assert.equal(resolution.resolvedFamily, font.resolved);
    assert.equal(resolution.fallbackReason, undefined, "Selected packaged system fonts must not silently fall back");
  }
  assert.ok(svg.includes('data-canvas-outline="true"'), "Portable exports must include visible font outlines");
  assert.ok(svg.includes('linearGradient'), "Direct SVG must remain vector in export");
  assert.equal(Buffer.from(current.scene.captureSources[vectorSourceId].original.dataBase64, "base64").toString("utf8"), directSvg);
  const outlineXml = new DOMParser().parseFromString(svg, "image/svg+xml");
  for (const textNode of Array.from(outlineXml.getElementsByTagName("text"))) {
    if (textNode.getAttribute("data-canvas-outlined") === "true") textNode.parentNode?.removeChild(textNode);
  }
  const outlineOnlySvg = new XMLSerializer().serializeToString(outlineXml);
  const ptWidth = (exported.widthMm * 72) / 25.4;
  const ptHeight = (exported.heightMm * 72) / 25.4;
  const outlineOnlyPdf = await new Promise((resolve, reject) => {
    const pdfChunks = [];
    const referenceDoc = new PDFDocument({ size: [ptWidth, ptHeight], margin: 0 });
    referenceDoc.on("data", (chunk) => pdfChunks.push(chunk));
    referenceDoc.on("end", () => resolve(Buffer.concat(pdfChunks)));
    referenceDoc.on("error", reject);
    SVGtoPDF(referenceDoc, outlineOnlySvg, 0, 0, { width: ptWidth, height: ptHeight, preserveAspectRatio: "xMidYMid meet" });
    referenceDoc.end();
  });
  const actualPdfRender = await inspectExportPdf(pdf);
  const singleVisiblePdfRender = await inspectExportPdf(outlineOnlyPdf);
  assert.equal(singleVisiblePdfRender.extracted, "");
  let pdfDiffPixels = 0;
  for (let index = 0; index < actualPdfRender.pixels.length; index += 4) {
    if (
      actualPdfRender.pixels[index] !== singleVisiblePdfRender.pixels[index] ||
      actualPdfRender.pixels[index + 1] !== singleVisiblePdfRender.pixels[index + 1] ||
      actualPdfRender.pixels[index + 2] !== singleVisiblePdfRender.pixels[index + 2] ||
      actualPdfRender.pixels[index + 3] !== singleVisiblePdfRender.pixels[index + 3]
    ) pdfDiffPixels += 1;
  }
  assert.equal(pdfDiffPixels, 0, "Searchable PDF layer must not double-paint visible glyphs");
  for (const expectedLabel of ["Same packaged engine, same document", ...fontNodes.map((font) => font.text)]) {
    assert.ok(actualPdfRender.extracted.includes(expectedLabel), `Missing searchable PDF label: ${expectedLabel}`);
  }
  await stop();
  const restarted = await launch();
  assert.equal(restarted.buildId, identity.buildId);
  const reopened = await request(`/api/documents/${document.id}`);
  assert.equal(reopened.revision, current.revision);
  assert.equal(reopened.scene.captureSources["desktop-proof"].original.sha256, createHash("sha256").update(png).digest("hex"));
  assert.ok(reopened.scene.nodes["proof-text"]);
  assert.ok(reopened.scene.nodes[vectorId]);
  assert.equal(Buffer.from(reopened.scene.captureSources[vectorSourceId].original.dataBase64, "base64").toString("utf8"), directSvg);
  assert.equal(reopened.scene.captureSources["pdf-proof"].pageNumber, 2);
  assert.equal(reopened.scene.captureSources["pdf-proof"].original.sha256, createHash("sha256").update(pdfOriginal).digest("hex"));
  for (const font of fontNodes) assert.equal(reopened.scene.nodes[font.id].style.fontFamily, font.family);
  assert.deepEqual(await request("/api/fonts"), fontManifest);
  assert.deepEqual(await request(`/api/documents/${document.id}/marks`), agentResult.structuredContent);
  client = new Client({ name: "vibe-canvas-desktop-smoke-restarted", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
  for (const mark of [humanMark, agentMark]) {
    const restored = await callTool("read_canvas_context", { documentId: document.id, markId: mark.id });
    assert.notEqual(restored.isError, true, JSON.stringify(restored));
    assert.deepEqual(restored.structuredContent.mark, mark);
    assert.equal(restored.structuredContent.stale, false);
    const restoredImage = restored.content.find((item) => item.type === "image");
    assert.ok(restoredImage);
    assert.equal(createHash("sha256").update(Buffer.from(restoredImage.data, "base64")).digest("hex"), mark.imageSha256);
  }
  assert.deepEqual(await request(`/api/documents/${document.id}`), current);
  const beforePages = await request(`/api/documents/${document.id}`);
  const createdPage = await callTool("create_page", { projectId: document.id, name: "Second work surface", expectedProjectRevision: 1 });
  assert.notEqual(createdPage.isError, true, JSON.stringify(createdPage));
  const pageId = createdPage.structuredContent.project.pageIds[1];
  const pageScope = { projectId: document.id, pageId };
  const pageEdit = await callTool("apply_operations", { ...pageScope, expectedRevision: 1,
    operations: [{ kind: "create", node: { id: "page-marker", type: "Frame", name: "Independent page marker", width: 240, height: 180 } }] });
  assert.notEqual(pageEdit.isError, true, JSON.stringify(pageEdit));
  const wrongScope = await callTool("apply_operations", { documentId: document.id, expectedRevision: current.revision,
    operations: [{ kind: "delete", ids: ["proof-frame"] }] });
  assert.equal(wrongScope.isError, true, "Multi-page project must reject implicit legacy targets");
  assert.deepEqual(await request(`/api/documents/${document.id}`), beforePages);
  const pageUndo = await callTool("undo", { ...pageScope, expectedRevision: pageEdit.structuredContent.revision });
  assert.notEqual(pageUndo.isError, true);
  assert.equal((await request(`/api/documents/${pageId}`)).scene.nodes["page-marker"], undefined);
  const pageRedo = await callTool("redo", { ...pageScope, expectedRevision: pageUndo.structuredContent.revision });
  assert.notEqual(pageRedo.isError, true);
  const projectBundle = await request(`/api/documents/${pageId}/project-bundle`);
  assert.equal(projectBundle.format, "vibe-canvas-project");
  assert.equal(projectBundle.pages.length, 2);
  const projectCopy = await request("/api/documents/import", "POST", { bundle: projectBundle });
  const copiedProjects = await request("/api/projects");
  const copiedProject = copiedProjects.find(project => project.pageIds.includes(projectCopy.document.id));
  assert.equal(copiedProject.pageIds.length, 2);
  assert.deepEqual((await request(`/api/documents/${copiedProject.pageIds[0]}`)).undo, beforePages.undo);
  await stop(); await launch();
  assert.ok((await request(`/api/documents/${pageId}`)).scene.nodes["page-marker"]);
  assert.deepEqual((await request(`/api/projects/${document.id}`)).pageIds, createdPage.structuredContent.project.pageIds);
  evidence = { outcome: "passed", buildId: identity.buildId, documentId: document.id, revision: reopened.revision, captureBytes: png.length, captureSha256: reopened.scene.captureSources["desktop-proof"].original.sha256,
    sdkCatalogue: { toolCount: catalog.length, invokedToolCount: invokedTools.size, invokedTools: [...invokedTools], verifiedContracts: Object.keys(keyContracts), codexHostDiscovery: "not exercised" },
    fonts: fontEvidence,
    svg: { sourcePreserved: true, persistedAfterRestart: true, vectorExport: true },
    pages: { projectId: document.id, pageId, isolatedHistory: true, ambiguousTargetRejected: true, projectImportPreservedHistory: true, persistedAfterRestart: true },
    marks: { version: agentResult.structuredContent.version, humanMarkId: humanMark.id, agentMarkId: agentMark.id, humanImageSha256: humanMark.imageSha256, agentImageSha256: agentMark.imageSha256, imageWidth: markPixels.width, imageHeight: markPixels.height, sceneAndHistoryUnchanged: true, restoredAfterRestart: true },
    exportProof: { svgBytes: Buffer.byteLength(svg), pdfBytes: pdf.length, pdfSha256: createHash("sha256").update(pdf).digest("hex"), pdfRenderedDiffPixels: pdfDiffPixels, pdfSearchableLabelsVerified: fontNodes.length + 1, provenanceRevision: provenance.document.revision }, executable };
} finally {
  await stop();
  await rm(directory, { recursive: true, force: true });
}
process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
