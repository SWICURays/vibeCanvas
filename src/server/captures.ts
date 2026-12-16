import { createHash } from "node:crypto";
import sharp from "sharp";
import type {
  CaptureBlob,
  CaptureImport,
  CapturePreview,
  CaptureSource,
} from "../shared/types.js";
import { captureDerivationSchema, captureSourceSchema } from "./validation.js";
import { assertPassiveSvg } from "./passive-svg.js";
import { serverPdfRuntime } from "./pdf-runtime.js";
import { assertSvgDimensions, svgIntrinsicSize } from "./svg.js";

export const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;
export const MAX_CAPTURE_PREVIEW_BYTES = 4 * 1024 * 1024;
export const MAX_CAPTURE_DIMENSION = 100_000;

const hash = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function decodeBase64(value: string, label: string, limit: number): Buffer {
  if (
    !value.length ||
    value.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      value,
    )
  ) {
    throw new Error(`${label} is not canonical base64`);
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > limit) throw new Error(`${label} exceeds ${limit} bytes`);
  if (bytes.toString("base64") !== value) {
    throw new Error(`${label} is not canonical base64`);
  }
  return bytes;
}

function assertMagic(
  bytes: Buffer,
  mediaType: CaptureBlob["mediaType"] | CapturePreview["mediaType"],
): void {
  const valid =
    mediaType === "image/png"
      ? bytes.subarray(0, 8).equals(
          Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        )
      : mediaType === "image/jpeg"
        ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
        : mediaType === "image/webp"
          ? bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
            bytes.subarray(8, 12).toString("ascii") === "WEBP"
          : mediaType === "application/pdf"
            ? bytes.subarray(0, 5).toString("ascii") === "%PDF-"
            : true;
  if (!valid) throw new Error(`Capture bytes do not match ${mediaType}`);
  if (mediaType === "image/svg+xml") assertPassiveSvg(bytes.toString("utf8"));
}

async function assertDecodedDimensions(blob: CaptureBlob, width: number, height: number): Promise<void> {
  if (blob.mediaType === "application/pdf") return;
  const bytes = Buffer.from(blob.dataBase64, "base64");
  try {
    if (blob.mediaType === "image/svg+xml") assertSvgDimensions(bytes.toString("utf8"), width, height);
    const decoder = sharp(bytes, { failOn: "warning", limitInputPixels: 40_000_000 });
    const metadata = await decoder.metadata();
    const expectedFormat = blob.mediaType === "image/svg+xml" ? "svg" : blob.mediaType.slice("image/".length);
    const rotated = metadata.orientation !== undefined && metadata.orientation >= 5;
    const decodedWidth = rotated ? metadata.height : metadata.width;
    const decodedHeight = rotated ? metadata.width : metadata.height;
    if (metadata.format !== expectedFormat || (blob.mediaType !== "image/svg+xml" && (decodedWidth !== width || decodedHeight !== height))) {
      throw new Error(`Declared ${width}×${height}, decoded ${decodedWidth}×${decodedHeight}`);
    }
    // Metadata alone accepts truncated images. Force full pixel decoding before commit.
    await decoder.raw().toBuffer();
  } catch (error) {
    throw new Error(`Capture image could not be decoded or dimensions disagree: ${(error as Error).message}`);
  }
}

/** Inspect only the supplied PDF bytes. No URL, font, XFA or external resource loading. */
async function assertPdfPage(value: CaptureImport, original: CaptureBlob): Promise<{ pageNumber: number; pageCount: number }> {
  const { getDocument } = await serverPdfRuntime();
  const task = getDocument({
    data: new Uint8Array(Buffer.from(original.dataBase64, "base64")),
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    enableXfa: false,
    useWasm: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    stopAtErrors: true,
    maxImageSize: 40_000_000,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    const pageNumber = value.pageNumber ?? 1;
    if ((value.pageCount !== undefined && value.pageCount !== pdf.numPages) || pageNumber > pdf.numPages) {
      throw new Error(`PDF page metadata disagrees with the original (${pdf.numPages} pages)`);
    }
    const page = await pdf.getPage(pageNumber);
    const natural = page.getViewport({ scale: 1 });
    assertDimensions(natural.width, natural.height, "PDF page");
    // Parsing the page operators catches corrupt content streams without executing
    // document scripts or drawing the supplied preview as evidence of validity.
    await page.getOperatorList();
    const sameAspect = (width: number, height: number) => Math.abs(width * natural.height - height * natural.width) <= natural.width + natural.height;
    if (value.derivation) {
      if (!sameAspect(value.derivation.originalWidth, value.derivation.originalHeight)) {
        throw new Error("PDF derivation raster dimensions disagree with the selected page");
      }
    } else {
      if (Math.abs(value.width - natural.width) > 0.01 || Math.abs(value.height - natural.height) > 0.01) {
        throw new Error(`PDF page dimensions disagree: declared ${value.width}×${value.height}, decoded ${natural.width}×${natural.height}`);
      }
      if (value.preview && !sameAspect(value.preview.width, value.preview.height)) throw new Error("PDF preview dimensions disagree with the selected page");
    }
    return { pageNumber, pageCount: pdf.numPages };
  } catch (error) {
    throw new Error(`Capture PDF could not be verified: ${(error as Error).message}`);
  } finally { await task.destroy(); }
}

function assertDimensions(width: number, height: number, label: string): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_CAPTURE_DIMENSION ||
    height > MAX_CAPTURE_DIMENSION
  ) {
    throw new Error(`${label} has invalid dimensions`);
  }
}

function assertDerivation(value: CaptureImport): void {
  if (!value.derivation) return;
  const derivation = captureDerivationSchema.parse(value.derivation);
  if (!value.preview || value.preview.mediaType !== "image/png") throw new Error("Derived capture requires a PNG preview");
  let width = derivation.originalWidth;
  let height = derivation.originalHeight;
  for (const operation of derivation.operations) {
    if (width * height > 40_000_000) throw new Error("Capture derivation exceeds 40 megapixels");
    if (operation.kind === "crop") {
      if (operation.x + operation.width > width || operation.y + operation.height > height) throw new Error("Capture crop is outside the current image");
      width = operation.width; height = operation.height;
    } else if (operation.kind === "rotate") {
      if (operation.degrees !== 180) [width, height] = [height, width];
    } else {
      if (operation.corners.some((point) => point.x < 0 || point.y < 0 || point.x > width || point.y > height)) throw new Error("Capture perspective corners are outside the current image");
      const crosses = operation.corners.map((a, index) => {
        const b = operation.corners[(index + 1) % 4], c = operation.corners[(index + 2) % 4];
        return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      });
      if (!crosses.every((cross) => cross > 0) && !crosses.every((cross) => cross < 0)) throw new Error("Capture perspective must form a non-degenerate convex quadrilateral");
      width = operation.width; height = operation.height;
    }
  }
  if (width * height > 40_000_000 || value.width !== width || value.height !== height || value.preview.width !== width || value.preview.height !== height) throw new Error("Capture derivation dimensions do not match its preview");
}

function checkedBlob(
  value: CaptureImport["original"],
  limit: number,
  label: string,
): CaptureBlob {
  const bytes = decodeBase64(value.dataBase64, label, limit);
  assertMagic(bytes, value.mediaType);
  const actualHash = hash(bytes);
  if (value.sha256 && value.sha256.toLowerCase() !== actualHash) {
    throw new Error(
      `${label} hash mismatch: declared ${value.sha256}, found ${actualHash}`,
    );
  }
  return {
    mediaType: value.mediaType,
    dataBase64: value.dataBase64,
    sha256: actualHash,
    byteLength: bytes.length,
  };
}

async function checkedPreview(value: NonNullable<CaptureImport["preview"]>): Promise<CapturePreview> {
  assertDimensions(value.width, value.height, "Capture preview");
  const blob = checkedBlob(value, MAX_CAPTURE_PREVIEW_BYTES, "Capture preview");
  if (blob.mediaType === "application/pdf") {
    throw new Error("Capture preview must be a passive image");
  }
  await assertDecodedDimensions(blob, value.width, value.height);
  return { ...blob, mediaType: value.mediaType, width: value.width, height: value.height };
}

export async function captureSourceFromImport(
  value: CaptureImport,
  importedAt = new Date().toISOString(),
): Promise<CaptureSource> {
  assertDimensions(value.width, value.height, "Capture");
  assertDerivation(value);
  if (
    value.pageNumber !== undefined &&
    (!Number.isInteger(value.pageNumber) || value.pageNumber < 1)
  ) {
    throw new Error("Capture page number must be a positive integer");
  }
  if (
    value.pageCount !== undefined &&
    (!Number.isInteger(value.pageCount) ||
      value.pageCount < 1 ||
      (value.pageNumber !== undefined && value.pageNumber > value.pageCount))
  ) {
    throw new Error("Capture page count is invalid");
  }
  const original = checkedBlob(
    value.original,
    MAX_CAPTURE_BYTES,
    "Capture original",
  );
  const page = original.mediaType === "application/pdf" ? await assertPdfPage(value, original) : undefined;
  if (!page && (value.pageNumber !== undefined || value.pageCount !== undefined)) throw new Error("Page metadata is only valid for PDF captures");
  await assertDecodedDimensions(original, value.derivation?.originalWidth ?? value.width, value.derivation?.originalHeight ?? value.height);
  const preview = value.preview ? await checkedPreview(value.preview) : undefined;
  if (original.mediaType === "application/pdf" && !preview) {
    throw new Error("PDF capture requires a passive image preview");
  }
  const source = {
    id: value.id,
    name: value.name,
    original,
    ...(preview ? { preview } : {}),
    width: value.width,
    height: value.height,
    ...page,
    ...(value.derivation ? { derivation: value.derivation } : {}),
    importedAt,
  };
  return captureSourceSchema.parse(source) as CaptureSource;
}

export async function assertCaptureSource(value: unknown): Promise<CaptureSource> {
  const source = captureSourceSchema.parse(value) as CaptureSource;
  return captureSourceFromImport(
    {
      id: source.id,
      name: source.name,
      original: source.original,
      preview: source.preview,
      width: source.width,
      height: source.height,
      pageNumber: source.pageNumber,
      pageCount: source.pageCount,
      derivation: source.derivation,
    },
    source.importedAt,
  );
}

/** Direct vector input shares the immutable, validated capture source owner. */
export async function captureSourceFromSvg(svg: string, id: string, name: string): Promise<CaptureSource> {
  const { width, height } = svgIntrinsicSize(svg);
  return captureSourceFromImport({
    id, name, width, height,
    original: { mediaType: "image/svg+xml", dataBase64: Buffer.from(svg, "utf8").toString("base64") },
  });
}

export function captureSourceSummary(source: CaptureSource) {
  return {
    id: source.id,
    name: source.name,
    originalMediaType: source.original.mediaType,
    originalHash: source.original.sha256,
    originalBytes: source.original.byteLength,
    previewMediaType: source.preview?.mediaType,
    previewHash: source.preview?.sha256,
    width: source.width,
    height: source.height,
    pageNumber: source.pageNumber,
    pageCount: source.pageCount,
    derivation: source.derivation,
    importedAt: source.importedAt,
  };
}

export async function captureImage(source: CaptureSource): Promise<{
  data: string;
  mimeType: string;
  rasterizedFrom?: "image/svg+xml";
}> {
  const visual = source.preview ?? source.original;
  if (visual.mediaType === "application/pdf") {
    throw new Error(`PDF capture ${source.id} has no passive preview`);
  }
  if (visual.mediaType === "image/svg+xml") {
    // MCP hosts consume raster image evidence. Rasterize only this readout;
    // neither the immutable source nor the Canvas/export projection is changed.
    const bytes = Buffer.from(visual.dataBase64, "base64");
    assertPassiveSvg(bytes.toString("utf8"));
    for (const edge of [1600, 800]) {
      const preview = await sharp(bytes, { limitInputPixels: 40_000_000 })
        .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
        .png({ compressionLevel: 9 }).toBuffer();
      if (preview.length <= MAX_CAPTURE_PREVIEW_BYTES) return {
        data: preview.toString("base64"), mimeType: "image/png", rasterizedFrom: "image/svg+xml",
      };
    }
    throw new Error("SVG inspection preview exceeds the image evidence size limit");
  }
  return { data: visual.dataBase64, mimeType: visual.mediaType };
}
