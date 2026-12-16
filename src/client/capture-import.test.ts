import { describe, expect, it } from "vitest";
import {
  captureNodeSize,
  prepareCaptureImport,
  transformedSize,
  perspectiveMapping,
  warpPerspectivePixels,
  captureImportCopy,
} from "./capture-import.js";

describe("capture import preparation", () => {
  it("fits imported evidence without distorting its aspect ratio", () => {
    expect(captureNodeSize(660, 888)).toEqual({
      width: 357,
      height: 480,
    });
    expect(captureNodeSize(320, 180)).toEqual({
      width: 320,
      height: 180,
    });
    expect(captureNodeSize(4000, 20)).toEqual({ width: 560, height: 3 });
  });

  it("rejects empty and unsupported files before decoding", async () => {
    await expect(
      prepareCaptureImport({
        name: "empty.png",
        type: "image/png",
        size: 0,
      } as File),
    ).rejects.toThrow("smaller than 8 MB");
    await expect(
      prepareCaptureImport({
        name: "payload.exe",
        type: "application/octet-stream",
        size: 12,
      } as File),
    ).rejects.toThrow("Choose a PNG");
  });
});

// Numerical image operator controls: these test the exact pixel mapping used
// by the browser preview, not a second test-only implementation. Native decode,
// PDF rendering and file persistence require the separate browser owner gate.
describe("explicit capture transforms", () => {
  it("removes persisted bookkeeping before reopening an existing source at the strict import boundary", () => {
    const stored = {
      id: "source",
      name: "Photo",
      width: 4,
      height: 2,
      importedAt: "2026-09-06T00:00:00Z",
      original: {
        mediaType: "image/png" as const,
        dataBase64: "AA==",
        sha256: "a".repeat(64),
        byteLength: 1,
      },
      preview: {
        mediaType: "image/png" as const,
        dataBase64: "AA==",
        sha256: "b".repeat(64),
        byteLength: 1,
        width: 4,
        height: 2,
      },
    };
    const imported = captureImportCopy(stored);
    expect(imported).not.toHaveProperty("importedAt");
    expect(imported.original).not.toHaveProperty("byteLength");
    expect(imported.preview).not.toHaveProperty("byteLength");
    expect(imported.original.sha256).toBe(stored.original.sha256);
    expect(imported.original.dataBase64).toBe(stored.original.dataBase64);
  });
  it("validates sequential output dimensions and crop boundaries", () => {
    expect(transformedSize(120, 80, { kind: "rotate", degrees: 90 })).toEqual({
      width: 80,
      height: 120,
    });
    expect(transformedSize(120, 80, { kind: "rotate", degrees: 180 })).toEqual({
      width: 120,
      height: 80,
    });
    expect(
      transformedSize(120, 80, {
        kind: "crop",
        x: 20,
        y: 10,
        width: 100,
        height: 70,
      }),
    ).toEqual({ width: 100, height: 70 });
    expect(() =>
      transformedSize(120, 80, {
        kind: "crop",
        x: 21,
        y: 10,
        width: 100,
        height: 70,
      }),
    ).toThrow("inside");
    expect(() =>
      transformedSize(120, 80, {
        kind: "crop",
        x: 0,
        y: 0,
        width: NaN,
        height: 70,
      }),
    ).toThrow("whole pixels");
  });

  it("maps all four corners projectively, not by an affine or bounding-box approximation", () => {
    const corners = [
      { x: 20, y: 10 },
      { x: 100, y: 0 },
      { x: 120, y: 90 },
      { x: 0, y: 80 },
    ];
    const map = perspectiveMapping(corners);
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ].forEach(([u, v], index) => {
      expect(map(u, v).x).toBeCloseTo(corners[index].x);
      expect(map(u, v).y).toBeCloseTo(corners[index].y);
    });
    expect(map(0.5, 0.5).x).not.toBeCloseTo(60, 1);
    expect(() =>
      perspectiveMapping([corners[0], corners[2], corners[1], corners[3]]),
    ).toThrow("non-crossing");
  });

  it("preserves identity pixels and samples the selected source area", () => {
    const pixels = new Uint8ClampedArray([
      255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
    ]);
    expect(
      warpPerspectivePixels(pixels, 2, 2, {
        kind: "perspective",
        corners: [
          { x: 0, y: 0 },
          { x: 2, y: 0 },
          { x: 2, y: 2 },
          { x: 0, y: 2 },
        ],
        width: 2,
        height: 2,
      }),
    ).toEqual(pixels);
    expect(
      warpPerspectivePixels(pixels, 2, 2, {
        kind: "perspective",
        corners: [
          { x: 1, y: 0 },
          { x: 2, y: 0 },
          { x: 2, y: 1 },
          { x: 1, y: 1 },
        ],
        width: 1,
        height: 1,
      }),
    ).toEqual(new Uint8ClampedArray([0, 255, 0, 255]));
  });
});
