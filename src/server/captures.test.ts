import { describe, expect, it } from "vitest";
import sharp from "sharp";
import PDFDocument from "pdfkit";
import type { CaptureImport } from "../shared/types.js";
import {
  captureImage,
  captureSourceFromImport,
  captureSourceFromSvg,
  MAX_CAPTURE_BYTES,
} from "./captures.js";

const png = (await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer()).toString("base64");

function imageImport(
  mediaType: CaptureImport["original"]["mediaType"] = "image/png",
  dataBase64 = png,
): CaptureImport {
  return {
    id: "capture-one",
    name: "Reference",
    original: { mediaType, dataBase64 },
    width: 1,
    height: 1,
  };
}

describe("capture source validation", () => {
  it("persists verified image bytes and returns the same visual", async () => {
    const source = await captureSourceFromImport(
      imageImport(),
      "2026-07-27T20:00:00.000Z",
    );
    expect(source.original.byteLength).toBe(Buffer.from(png, "base64").length);
    expect(source.original.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(await captureImage(source)).toEqual({
      data: png,
      mimeType: "image/png",
    });
  });

  it.each(["jpeg", "webp"] as const)("accepts fully decoded %s captures", async (format) => {
    const mediaType = `image/${format}` as const;
    const dataBase64 = (await sharp(Buffer.from(png, "base64")).toFormat(format).toBuffer()).toString("base64");
    expect((await captureSourceFromImport(imageImport(mediaType, dataBase64))).original)
      .toMatchObject({ mediaType });
  });

  it("retains a PDF but exposes only its passive preview", async () => {
    const pdf = await pdfPages([[120, 80], [160, 90], [120, 80]]);
    const preview = (await sharp({ create: { width: 320, height: 180, channels: 3, background: "white" } }).png().toBuffer()).toString("base64");
    const source = await captureSourceFromImport({
      ...imageImport("application/pdf", pdf),
      width: 160,
      height: 90,
      pageNumber: 2,
      pageCount: 3,
      preview: {
        mediaType: "image/png",
        dataBase64: preview,
        width: 320,
        height: 180,
      },
    });
    expect(source.original.mediaType).toBe("application/pdf");
    expect(await captureImage(source)).toEqual({
      data: preview,
      mimeType: "image/png",
    });
  });

  it.each([
    ["malformed base64", () => imageImport("image/png", "not-base64!")],
    ["signature-only PNG", () => imageImport("image/png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64"))],
    ["truncated PNG", () => imageImport("image/png", Buffer.from(png, "base64").subarray(0, 45).toString("base64"))],
    ["false dimensions", () => ({ ...imageImport(), width: 9000, height: 8000 })],
    ["fake JPEG", () => imageImport("image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64"))],
    ["fake WebP", () => imageImport("image/webp", Buffer.from("RIFF0000WEBPpayload").toString("base64"))],
    [
      "type mismatch",
      () => imageImport("image/jpeg", Buffer.from("not jpeg").toString("base64")),
    ],
    [
      "active SVG",
      () =>
        imageImport(
          "image/svg+xml",
          Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64"),
        ),
    ],
    [
      "hash mismatch",
      () => ({
        ...imageImport(),
        original: { ...imageImport().original, sha256: "0".repeat(64) },
      }),
    ],
    [
      "invalid dimensions",
      () => ({ ...imageImport(), width: 0 }),
    ],
    [
      "missing PDF preview",
      () =>
        imageImport(
          "application/pdf",
          Buffer.from("%PDF-1.7\n%%EOF").toString("base64"),
        ),
    ],
    [
      "oversized content",
      () =>
        imageImport(
          "image/png",
          Buffer.concat([
            Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
            Buffer.alloc(MAX_CAPTURE_BYTES),
          ]).toString("base64"),
        ),
    ],
  ])("rejects %s", async (_label, input) => {
    await expect(captureSourceFromImport(input() as CaptureImport)).rejects.toThrow();
  });
});

async function pdfPages(sizes: [number, number][]): Promise<string> {
  const pdf = new PDFDocument({ autoFirstPage: false });
  const chunks: Buffer[] = [];
  const completed = new Promise<Buffer>((resolve, reject) => { pdf.on("data", chunk => chunks.push(chunk)); pdf.on("end", () => resolve(Buffer.concat(chunks))); pdf.on("error", reject); });
  sizes.forEach((size, index) => { pdf.addPage({ size, margin: 0 }); pdf.text(`Page ${index + 1}`, 10, 10); });
  pdf.end();
  return (await completed).toString("base64");
}

// These are real format-owner controls, not magic-header fixtures. Retain while
// MCP can supply source bytes/metadata independently of the browser decoder.
describe("capture format provenance", () => {
  it("rejects a PDF prefix without a document structure", async () => {
    await expect(captureSourceFromImport({ ...imageImport("application/pdf", Buffer.from("%PDF-this-is-not-a-pdf").toString("base64")), pageNumber: 50, pageCount: 100, preview: { mediaType: "image/png", dataBase64: png, width: 1, height: 1 } })).rejects.toThrow("PDF could not be verified");
  });

  it("rejects false page metadata and dimensions against a real two-page PDF", async () => {
    const pdf = await pdfPages([[120, 80], [240, 160]]);
    const source: CaptureImport = { ...imageImport("application/pdf", pdf), width: 240, height: 160, pageNumber: 2, pageCount: 2, preview: { mediaType: "image/png", dataBase64: png, width: 1, height: 1 } };
    for (const patch of [{ pageCount: 100 }, { pageNumber: 3 }, { width: 9000, height: 8000 }]) {
      await expect(captureSourceFromImport({ ...source, ...patch })).rejects.toThrow(/PDF|page/);
    }
  });

  it("normalizes omitted PDF metadata from the parsed document and still requires a correctly proportioned preview", async () => {
    const pdf = await pdfPages([[120, 80], [240, 160]]);
    const preview = (await sharp({ create: { width: 240, height: 160, channels: 3, background: "white" } }).png().toBuffer()).toString("base64");
    const source: CaptureImport = { ...imageImport("application/pdf", pdf), width: 120, height: 80, preview: { mediaType: "image/png", dataBase64: preview, width: 240, height: 160 } };
    expect(await captureSourceFromImport(source)).toMatchObject({ pageNumber: 1, pageCount: 2 });
    expect(await captureSourceFromImport({ ...source, pageNumber: 2, width: 240, height: 160 })).toMatchObject({ pageNumber: 2, pageCount: 2 });
    await expect(captureSourceFromImport({ ...source, preview: undefined })).rejects.toThrow("requires a passive image preview");
    await expect(captureSourceFromImport({ ...source, preview: { ...source.preview!, width: 200 } })).rejects.toThrow("PDF preview dimensions disagree");
    await expect(captureSourceFromImport({ ...imageImport(), pageNumber: 1, pageCount: 1 })).rejects.toThrow("only valid for PDF");
  });

  it("retains real page provenance while validating derived raster dimensions separately", async () => {
    const pdf = await pdfPages([[120, 80], [240, 160]]);
    const preview = (await sharp({ create: { width: 30, height: 40, channels: 3, background: "white" } }).png().toBuffer()).toString("base64");
    const source: CaptureImport = { ...imageImport("application/pdf", pdf), width: 30, height: 40, pageNumber: 2, pageCount: 2, preview: { mediaType: "image/png", dataBase64: preview, width: 30, height: 40 }, derivation: { originalWidth: 480, originalHeight: 320, operations: [{ kind: "crop", x: 20, y: 30, width: 40, height: 30 }, { kind: "rotate", degrees: 90 }] } };
    const result = await captureSourceFromImport(source);
    expect(result).toMatchObject({ pageNumber: 2, pageCount: 2, width: 30, height: 40, derivation: source.derivation });
    expect(result.original.dataBase64).toBe(pdf);
    await expect(captureSourceFromImport({ ...source, derivation: { ...source.derivation!, originalWidth: 480, originalHeight: 800 } })).rejects.toThrow("raster dimensions disagree");
  });

  it("checks SVG intrinsic size after passive-resource validation, including viewBox and physical units", async () => {
    for (const [svg, width, height] of [
      ['<svg xmlns="http://www.w3.org/2000/svg" width="2" height="4" viewBox="0 0 2 2"><rect width="2" height="2"/></svg>', 2, 4],
      ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><rect width="120" height="80"/></svg>', 120, 80],
      ['<svg xmlns="http://www.w3.org/2000/svg" width="1in" height=".5in"><rect width="96" height="48"/></svg>', 96, 48],
    ] as const) {
      const source = { ...imageImport("image/svg+xml", Buffer.from(svg).toString("base64")), width, height };
      expect((await captureSourceFromImport(source)).width).toBe(width);
      await expect(captureSourceFromImport({ ...source, width: width + 100 })).rejects.toThrow("dimensions disagree");
    }
  });

  // Retain while vector sources feed a raster-only MCP visual evidence surface.
  it("preserves direct SVG bytes but rasterizes only the bounded inspection readout", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><rect width="120" height="80" fill="#ff0000"/></svg>';
    const source = await captureSourceFromSvg(svg, "vector", "Direct vector");
    const original = structuredClone(source);
    const visual = await captureImage(source);
    expect(source).toEqual(original);
    expect(source.preview).toBeUndefined();
    expect(Buffer.from(source.original.dataBase64, "base64").toString("utf8")).toBe(svg);
    expect(source).toMatchObject({ width: 120, height: 80, original: { mediaType: "image/svg+xml" } });
    expect(visual).toMatchObject({ mimeType: "image/png", rasterizedFrom: "image/svg+xml" });
    const image = sharp(Buffer.from(visual.data, "base64"));
    expect(await image.metadata()).toMatchObject({ width: 120, height: 80, format: "png" });
    expect(Array.from((await image.ensureAlpha().raw().toBuffer()).subarray(0, 4))).toEqual([255, 0, 0, 255]);
    await expect(captureSourceFromSvg(svg.replace('viewBox="0 0 120 80"', 'width="0" height="80"'), "invalid", "Invalid")).rejects.toThrow("dimensions");
  });
});
