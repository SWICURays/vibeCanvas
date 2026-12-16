// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveCaptureImport, prepareCaptureImport } from "./capture-import.js";

const pdf = vi.hoisted(() => ({
  getDocument: vi.fn(),
  getPage: vi.fn(),
  destroy: vi.fn(),
  render: vi.fn(),
}));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: pdf.getDocument,
}));

const bitmap = vi.fn();
const decode = vi.fn();
const releaseUrl = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("createImageBitmap", bitmap);
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 160;
      naturalHeight = 80;
      src = "";
      decode = decode;
    },
  );
  vi.stubGlobal(
    "URL",
    Object.assign(class {}, {
      createObjectURL: () => "blob:test-capture",
      revokeObjectURL: releaseUrl,
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const source =
  '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="80"><rect width="160" height="80" fill="blue"/></svg>';
const svgFile = (content = source) =>
  Object.assign(new File([content], "diagram.svg", { type: "image/svg+xml" }), {
    arrayBuffer: async () => new TextEncoder().encode(content).buffer,
  });

// Decoder boundary regression: retain until every supported browser uses one
// decoder for the declared capture formats. Real file selection is a separate
// packaged/browser acceptance gate; these controls isolate fallback semantics.
describe("browser capture decoding", () => {
  it("falls back to the image decoder when createImageBitmap rejects SVG", async () => {
    bitmap.mockRejectedValue(
      new Error("The source image could not be decoded"),
    );
    decode.mockResolvedValue(undefined);
    const result = await prepareCaptureImport(svgFile());
    expect(result).toMatchObject({
      width: 160,
      height: 80,
      original: { mediaType: "image/svg+xml" },
    });
    expect(atob(result.original.dataBase64)).toBe(source);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(releaseUrl).toHaveBeenCalledWith("blob:test-capture");
  });

  it("keeps bitmap decoding when supported and closes its resource", async () => {
    const close = vi.fn();
    bitmap.mockResolvedValue({ width: 320, height: 200, close });
    const result = await prepareCaptureImport(svgFile());
    expect(result).toMatchObject({ width: 320, height: 200 });
    expect(close).toHaveBeenCalledOnce();
    expect(decode).not.toHaveBeenCalled();
  });

  it("rejects malformed input when both decoders fail and releases the URL", async () => {
    bitmap.mockRejectedValue(new Error("Invalid SVG"));
    decode.mockRejectedValue(new Error("Image cannot be decoded"));
    await expect(
      prepareCaptureImport(svgFile("<svg malformed>")),
    ).rejects.toThrow("Image cannot be decoded");
    expect(releaseUrl).toHaveBeenCalledOnce();
  });

  it("rejects active SVG before either decoder is invoked", async () => {
    await expect(
      prepareCaptureImport(svgFile("<svg><script>alert(1)</script></svg>")),
    ).rejects.toThrow("active or external");
    expect(bitmap).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
  });
});

describe("PDF page and derivation preparation boundaries", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () =>
        ({
          drawImage: vi.fn(),
          translate: vi.fn(),
          rotate: vi.fn(),
        }) as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      (callback) => {
        callback(
          Object.assign(new Blob(["preview"], { type: "image/png" }), {
            arrayBuffer: async () => new TextEncoder().encode("preview").buffer,
          }),
        );
      },
    );
    pdf.render.mockReturnValue({ promise: Promise.resolve() });
    pdf.getPage.mockImplementation(async (pageNumber: number) => ({
      getViewport: ({ scale }: { scale: number }) => ({
        width: (pageNumber === 2 ? 240 : 120) * scale,
        height: 80 * scale,
      }),
      render: pdf.render,
    }));
    pdf.destroy.mockResolvedValue(undefined);
    pdf.getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: 3, getPage: pdf.getPage }),
      destroy: pdf.destroy,
    });
    decode.mockResolvedValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  const pdfFile = () =>
    Object.assign(
      new File(["pdf original"], "three-pages.pdf", {
        type: "application/pdf",
      }),
      {
        arrayBuffer: async () =>
          new TextEncoder().encode("pdf original").buffer,
      },
    );

  it("renders the explicit page and retains the complete PDF bytes and page identity", async () => {
    const result = await prepareCaptureImport(pdfFile(), 2);
    expect(pdf.getPage).toHaveBeenCalledWith(2);
    expect(result).toMatchObject({
      pageNumber: 2,
      pageCount: 3,
      width: 240,
      height: 80,
      preview: { width: 480, height: 160 },
    });
    expect(atob(result.original.dataBase64)).toBe("pdf original");
    expect(pdf.destroy).toHaveBeenCalledOnce();
  });

  it("rejects nonexistent and fractional page choices and destroys the PDF task", async () => {
    await expect(prepareCaptureImport(pdfFile(), 4)).rejects.toThrow(
      "between 1 and 3",
    );
    await expect(prepareCaptureImport(pdfFile(), 1.5)).rejects.toThrow(
      "between 1 and 3",
    );
    expect(pdf.getPage).not.toHaveBeenCalled();
    expect(pdf.destroy).toHaveBeenCalledTimes(2);
  });

  it("retains original PDF bytes and selected-page provenance across successive transformations", async () => {
    const source = await prepareCaptureImport(pdfFile(), 2);
    const crop = await deriveCaptureImport(source, [
      { kind: "crop", x: 10, y: 20, width: 120, height: 80 },
    ]);
    const rotated = await deriveCaptureImport(crop, [
      { kind: "rotate", degrees: 90 },
    ]);
    expect(rotated.original).toEqual(source.original);
    expect(rotated.original).not.toBe(source.original);
    expect(rotated).toMatchObject({
      pageNumber: 2,
      pageCount: 3,
      width: 80,
      height: 120,
      preview: { width: 80, height: 120 },
      derivation: {
        originalWidth: 480,
        originalHeight: 160,
        operations: [
          { kind: "crop", x: 10, y: 20, width: 120, height: 80 },
          { kind: "rotate", degrees: 90 },
        ],
      },
    });
    expect(source.derivation).toBeUndefined();
    expect(source.preview).toMatchObject({ width: 480, height: 160 });
  });
});
