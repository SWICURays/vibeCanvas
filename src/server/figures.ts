import { createHash } from "node:crypto";
import {
  type FigureBundle,
  type FigureSource,
} from "../shared/types.js";
import { figureBundleSchema, figureSourceSchema } from "./validation.js";
import { assertPassiveSvg } from "./passive-svg.js";

export const MAX_FIGURE_SVG_BYTES = 4_000_000;

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function parseFigureBundle(value: unknown): FigureBundle {
  const bundle = figureBundleSchema.parse(value) as FigureBundle;
  assertPassiveSvg(bundle.source.render.svg);
  if (Buffer.byteLength(bundle.source.render.svg, "utf8") > MAX_FIGURE_SVG_BYTES) {
    throw new Error(`SVG exceeds ${MAX_FIGURE_SVG_BYTES} bytes`);
  }
  const actualHash = sha256(bundle.source.render.svg);
  if (actualHash !== bundle.source.render.sha256.toLowerCase()) {
    throw new Error(
      `Render hash mismatch: declared ${bundle.source.render.sha256}, found ${actualHash}`,
    );
  }
  return bundle;
}

export function figureSourceFromBundle(
  value: unknown,
  updatedAt = new Date().toISOString(),
): FigureSource {
  const bundle = parseFigureBundle(value);
  return figureSourceSchema.parse({
    ...bundle.source,
    sourceHash: bundle.source.sourceHash.toLowerCase(),
    inputFiles: bundle.source.inputFiles.map((input) => ({
      ...input,
      sha256: input.sha256.toLowerCase(),
    })),
    render: {
      ...bundle.source.render,
      sha256: bundle.source.render.sha256.toLowerCase(),
    },
    updatedAt,
  }) as FigureSource;
}

export function assertFigureSource(value: unknown): FigureSource {
  const source = figureSourceSchema.parse(value) as FigureSource;
  assertPassiveSvg(source.render.svg);
  if (Buffer.byteLength(source.render.svg, "utf8") > MAX_FIGURE_SVG_BYTES) {
    throw new Error(`SVG exceeds ${MAX_FIGURE_SVG_BYTES} bytes`);
  }
  const actualHash = sha256(source.render.svg);
  if (actualHash !== source.render.sha256.toLowerCase()) {
    throw new Error(
      `Render hash mismatch: declared ${source.render.sha256}, found ${actualHash}`,
    );
  }
  return { ...source,
    sourceHash: source.sourceHash.toLowerCase(),
    inputFiles: source.inputFiles.map((input) => ({ ...input, sha256: input.sha256.toLowerCase() })),
    render: { ...source.render, sha256: actualHash },
  };
}

export function figureSourceSummary(source: FigureSource) {
  return {
    id: source.id,
    name: source.name,
    language: source.language,
    sourcePath: source.sourcePath,
    sourceHash: source.sourceHash,
    renderHash: source.render.sha256,
    runtime: source.runtime,
    inputFiles: source.inputFiles,
    semantics: source.semantics,
    rerenderCommand: source.rerenderCommand,
    width: source.render.width,
    height: source.render.height,
    updatedAt: source.updatedAt,
  };
}
