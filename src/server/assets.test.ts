import { expect, it } from "vitest";
import { MAX_CANVAS_BUNDLE_BYTES } from "../shared/workspace.js";
import { serializeCanvasBundle } from "./assets.js";

it("limits complete UTF-8 portable bytes, including metadata and JSON escaping", () => {
  expect(MAX_CANVAS_BUNDLE_BYTES).toBe(128 * 1024 ** 2);
  const bundle = { format: "vibe-canvas", version: 1, document: { name: "Å🧪", history: ["\n\"\\"] }, assets: {} };
  const serialized = JSON.stringify(bundle);
  const bytes = Buffer.byteLength(serialized, "utf8");
  expect(bytes).toBeGreaterThan(serialized.length);
  expect(serializeCanvasBundle(bundle, bytes)).toBe(serialized);
  expect(() => serializeCanvasBundle(bundle, bytes - 1)).toThrow("portable size limit");
  expect(() => serializeCanvasBundle(undefined)).toThrow("Invalid Canvas bundle");
});
