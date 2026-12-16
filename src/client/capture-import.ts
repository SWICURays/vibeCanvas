import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type {
  CaptureImport,
  CaptureMediaType,
  CaptureSource,
  CaptureTransform,
} from "../shared/types.js";

const MAX_ORIGINAL_BYTES = 8 * 1024 * 1024;
const MAX_PREVIEW_EDGE = 1_600;
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;

const MEDIA_BY_EXTENSION: Record<string, CaptureMediaType> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
};

function mediaType(file: File): CaptureMediaType {
  const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
  const inferred = MEDIA_BY_EXTENSION[extension];
  const declared = file.type as CaptureMediaType;
  const supported = new Set(Object.values(MEDIA_BY_EXTENSION));
  if (supported.has(declared)) return declared;
  if (inferred) return inferred;
  throw new Error("Choose a PNG, JPEG, WebP, passive SVG, or PDF");
}

function base64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];
  const size = 0x8000;
  for (let index = 0; index < bytes.length; index += size) {
    chunks.push(String.fromCharCode(...bytes.subarray(index, index + size)));
  }
  return btoa(chunks.join(""));
}

function assertPassiveSvg(buffer: ArrayBuffer): void {
  const svg = new TextDecoder().decode(buffer);
  if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(svg)) {
    throw new Error("The selected file is not an SVG");
  }
  if (
    /<\s*(script|foreignObject|iframe|object|embed|audio|video)\b/i.test(svg) ||
    /\son[a-z]+\s*=/i.test(svg) ||
    /(?:href|src)\s*=\s*["']\s*(?:https?:|\/\/|javascript:|data:text\/html)/i.test(
      svg,
    ) ||
    /url\(\s*["']?\s*(?:https?:|\/\/|data:|javascript:)/i.test(svg) ||
    /@import\b|<!DOCTYPE|<!ENTITY/i.test(svg)
  ) {
    throw new Error("SVG contains active or external content");
  }
}

async function imageDimensions(
  buffer: ArrayBuffer,
  type: Exclude<CaptureMediaType, "application/pdf">,
): Promise<{ width: number; height: number }> {
  if (type === "image/svg+xml") assertPassiveSvg(buffer);
  const blob = new Blob([buffer], { type });
  if ("createImageBitmap" in window) {
    try {
      const bitmap = await createImageBitmap(blob);
      const result = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return result;
    } catch {
      // Some engines expose this API without SVG support. Use their normal
      // image decoder before concluding that the selected image is invalid.
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { width: image.naturalWidth, height: image.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob
          ? blob.size <= MAX_PREVIEW_BYTES
            ? resolve(blob)
            : reject(
                new Error("Capture preview exceeds 4 MB; crop a smaller area"),
              )
          : reject(new Error("Could not render capture preview")),
      "image/png",
    ),
  );
}

export async function prepareCaptureImport(
  file: File,
  pageNumber = 1,
): Promise<CaptureImport> {
  if (!file.size || file.size > MAX_ORIGINAL_BYTES) {
    throw new Error(
      `Capture must be smaller than ${MAX_ORIGINAL_BYTES / 1024 / 1024} MB`,
    );
  }
  const originalType = mediaType(file);
  const buffer = await file.arrayBuffer();
  const original = { mediaType: originalType, dataBase64: base64(buffer) };

  if (originalType !== "application/pdf") {
    const dimensions = await imageDimensions(buffer, originalType);
    return {
      id: crypto.randomUUID(),
      name: file.name,
      original,
      ...dimensions,
    };
  }

  const { GlobalWorkerOptions, getDocument } = await import("pdfjs-dist");
  GlobalWorkerOptions.workerSrc = workerUrl;
  const task = getDocument({
    data: new Uint8Array(buffer),
    useWorkerFetch: false,
    stopAtErrors: true,
  });
  try {
    const pdf = await task.promise;
    if (
      !Number.isInteger(pageNumber) ||
      pageNumber < 1 ||
      pageNumber > pdf.numPages
    ) {
      throw new Error(`Choose a page between 1 and ${pdf.numPages}`);
    }
    const page = await pdf.getPage(pageNumber);
    const natural = page.getViewport({ scale: 1 });
    const scale = Math.min(
      2,
      MAX_PREVIEW_EDGE / Math.max(natural.width, natural.height),
    );
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Canvas rendering is unavailable");
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    const previewBlob = await canvasBlob(canvas);
    return {
      id: crypto.randomUUID(),
      name: file.name,
      original,
      preview: {
        mediaType: "image/png",
        dataBase64: base64(await previewBlob.arrayBuffer()),
        width: canvas.width,
        height: canvas.height,
      },
      width: natural.width,
      height: natural.height,
      pageNumber,
      pageCount: pdf.numPages,
    };
  } finally {
    await task.destroy();
  }
}

export function captureNodeSize(
  width: number,
  height: number,
  maxWidth = 560,
  maxHeight = 480,
): { width: number; height: number } {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function capturePreviewUrl(
  source: CaptureImport | CaptureSource,
): string {
  const image = source.preview ?? source.original;
  return `data:${image.mediaType};base64,${image.dataBase64}`;
}

/** Strip persisted-only bookkeeping at the strict import boundary. */
export function captureImportCopy(
  source: CaptureImport | CaptureSource,
): CaptureImport {
  const blob = (value: CaptureImport["original"]) => ({
    mediaType: value.mediaType,
    dataBase64: value.dataBase64,
    ...(value.sha256 ? { sha256: value.sha256 } : {}),
  });
  return {
    id: source.id,
    name: source.name,
    original: blob(source.original),
    ...(source.preview
      ? {
          preview: {
            ...blob(source.preview),
            mediaType: source.preview.mediaType,
            width: source.preview.width,
            height: source.preview.height,
          },
        }
      : {}),
    width: source.width,
    height: source.height,
    ...(source.pageNumber ? { pageNumber: source.pageNumber } : {}),
    ...(source.pageCount ? { pageCount: source.pageCount } : {}),
    ...(source.derivation
      ? { derivation: structuredClone(source.derivation) }
      : {}),
  };
}

export function captureRasterSize(source: CaptureImport | CaptureSource) {
  return source.preview
    ? { width: source.preview.width, height: source.preview.height }
    : { width: source.width, height: source.height };
}

type PixelPoint = { x: number; y: number };

/** Output-to-source homography for a convex, clockwise TL/TR/BR/BL quadrilateral. */
export function perspectiveMapping(corners: PixelPoint[]) {
  if (
    corners.length !== 4 ||
    corners.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))
  ) {
    throw new Error("Perspective needs four finite corners");
  }
  const [a, b, c, d] = corners;
  for (let index = 0; index < 4; index++) {
    const p = corners[index],
      q = corners[(index + 1) % 4],
      r = corners[(index + 2) % 4];
    if ((q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x) <= 0.001) {
      throw new Error("Corners must form a clockwise, non-crossing area");
    }
  }
  const dx1 = b.x - c.x,
    dx2 = d.x - c.x,
    dx3 = a.x - b.x + c.x - d.x;
  const dy1 = b.y - c.y,
    dy2 = d.y - c.y,
    dy3 = a.y - b.y + c.y - d.y;
  const denominator = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / denominator;
  const h = (dx1 * dy3 - dx3 * dy1) / denominator;
  return (u: number, v: number): PixelPoint => ({
    x:
      ((b.x - a.x + g * b.x) * u + (d.x - a.x + h * d.x) * v + a.x) /
      (g * u + h * v + 1),
    y:
      ((b.y - a.y + g * b.y) * u + (d.y - a.y + h * d.y) * v + a.y) /
      (g * u + h * v + 1),
  });
}

export function transformedSize(
  width: number,
  height: number,
  operation: CaptureTransform,
) {
  if (operation.kind === "rotate") {
    if (![90, 180, 270].includes(operation.degrees))
      throw new Error("Choose a quarter-turn rotation");
    return operation.degrees === 180
      ? { width, height }
      : { width: height, height: width };
  }
  if (
    ![operation.width, operation.height].every(
      (value) => Number.isInteger(value) && value >= 1 && value <= 8192,
    ) ||
    operation.width * operation.height > 16_777_216
  ) {
    throw new Error(
      "Output dimensions must be whole pixels, up to 8192 per side and 16 megapixels",
    );
  }
  if (operation.kind === "crop") {
    if (
      ![operation.x, operation.y].every(
        (value) => Number.isInteger(value) && value >= 0,
      ) ||
      operation.x + operation.width > width ||
      operation.y + operation.height > height
    ) {
      throw new Error("Crop must remain inside the image");
    }
  } else {
    if (
      operation.corners.some(
        (point) =>
          point.x < 0 || point.x > width || point.y < 0 || point.y > height,
      )
    ) {
      throw new Error("Perspective corners must remain inside the image");
    }
    perspectiveMapping(operation.corners);
  }
  return { width: operation.width, height: operation.height };
}

function canvasAt(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Canvas rendering is unavailable");
  return { canvas, context };
}

export function warpPerspectivePixels(
  pixels: Uint8ClampedArray,
  sourceWidth: number,
  sourceHeight: number,
  operation: Extract<CaptureTransform, { kind: "perspective" }>,
): Uint8ClampedArray {
  const size = transformedSize(sourceWidth, sourceHeight, operation);
  const output = new Uint8ClampedArray(size.width * size.height * 4);
  const map = perspectiveMapping(operation.corners);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const point = map((x + 0.5) / size.width, (y + 0.5) / size.height);
      const sx = Math.max(0, Math.min(sourceWidth - 1, point.x - 0.5));
      const sy = Math.max(0, Math.min(sourceHeight - 1, point.y - 0.5));
      const x0 = Math.floor(sx),
        y0 = Math.floor(sy);
      const x1 = Math.min(sourceWidth - 1, x0 + 1),
        y1 = Math.min(sourceHeight - 1, y0 + 1);
      const wx = sx - x0,
        wy = sy - y0;
      for (let channel = 0; channel < 4; channel++) {
        const at = (px: number, py: number) =>
          pixels[(py * sourceWidth + px) * 4 + channel];
        output[(y * size.width + x) * 4 + channel] =
          at(x0, y0) * (1 - wx) * (1 - wy) +
          at(x1, y0) * wx * (1 - wy) +
          at(x0, y1) * (1 - wx) * wy +
          at(x1, y1) * wx * wy;
      }
    }
  }
  return output;
}

/** A derivation owns a new preview; the imported original and its hash never change. */
export async function deriveCaptureImport(
  source: CaptureImport | CaptureSource,
  operations: CaptureTransform[],
): Promise<CaptureImport> {
  if (!operations.length) throw new Error("Choose a transformation first");
  if ((source.derivation?.operations.length ?? 0) + operations.length > 12)
    throw new Error("A capture supports up to 12 explicit adjustments");
  const size = captureRasterSize(source);
  if (
    size.width * size.height > 16_777_216 ||
    Math.max(size.width, size.height) > 8192
  ) {
    throw new Error(
      "Image transformations support up to 16 megapixels and 8192 pixels per side",
    );
  }
  let current = canvasAt(size.width, size.height);
  const image = new Image();
  image.src = capturePreviewUrl(source);
  await image.decode();
  current.context.drawImage(image, 0, 0, size.width, size.height);
  for (const operation of operations) {
    const nextSize = transformedSize(
      current.canvas.width,
      current.canvas.height,
      operation,
    );
    const next = canvasAt(nextSize.width, nextSize.height);
    if (operation.kind === "crop") {
      next.context.drawImage(
        current.canvas,
        operation.x,
        operation.y,
        operation.width,
        operation.height,
        0,
        0,
        operation.width,
        operation.height,
      );
    } else if (operation.kind === "rotate") {
      next.context.translate(nextSize.width / 2, nextSize.height / 2);
      next.context.rotate((operation.degrees * Math.PI) / 180);
      next.context.drawImage(
        current.canvas,
        -current.canvas.width / 2,
        -current.canvas.height / 2,
      );
    } else {
      const sourcePixels = current.context.getImageData(
        0,
        0,
        current.canvas.width,
        current.canvas.height,
      );
      const output = next.context.createImageData(
        nextSize.width,
        nextSize.height,
      );
      output.data.set(
        warpPerspectivePixels(
          sourcePixels.data,
          current.canvas.width,
          current.canvas.height,
          operation,
        ),
      );
      next.context.putImageData(output, 0, 0);
    }
    current = next;
  }
  const previewBlob = await canvasBlob(current.canvas);
  const width = current.canvas.width,
    height = current.canvas.height;
  return {
    id: crypto.randomUUID(),
    name: `${source.name.slice(0, 230)} · derived`,
    original: captureImportCopy(source).original,
    pageNumber: source.pageNumber,
    pageCount: source.pageCount,
    width,
    height,
    preview: {
      mediaType: "image/png",
      dataBase64: base64(await previewBlob.arrayBuffer()),
      width,
      height,
    },
    derivation: {
      originalWidth: source.derivation?.originalWidth ?? size.width,
      originalHeight: source.derivation?.originalHeight ?? size.height,
      operations: [
        ...(source.derivation?.operations ?? []),
        ...structuredClone(operations),
      ],
    },
  };
}
