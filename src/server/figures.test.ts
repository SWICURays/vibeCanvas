import { describe, expect, it } from "vitest";
import { figureSourceFromBundle, sha256 } from "./figures.js";

function bundle(svg: string) {
  return {
    version: 1,
    source: {
      id: "panel-a",
      name: "Panel A",
      language: "matlab",
      sourcePath: "/analysis/panel_a.m",
      sourceHash: "a".repeat(64),
      rerenderCommand: "vibe_canvas_export(gcf, metadata)",
      inputFiles: [
        { path: "/analysis/input.csv", sha256: "b".repeat(64) },
      ],
      runtime: {
        name: "MATLAB",
        version: "R2025b",
        packages: { MATLAB: "25.2" },
      },
      semantics: {
        question: "Does the response change over time?",
        authority: "panel_a.m",
        population: "Declared fixture",
        quantity: "Response",
        units: "a.u.",
        groups: "Condition",
        uncertainty: "95% confidence interval",
        transformations: "none",
        exclusions: "none",
        target: "manuscript figure",
      },
      render: {
        mediaType: "image/svg+xml",
        svg,
        width: 640,
        height: 420,
        sha256: sha256(svg),
      },
    },
  };
}

describe("figure bundle boundary", () => {
  it("accepts one passive, hash-matched SVG bundle", () => {
    const source = figureSourceFromBundle(
      bundle('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L1 1"/></svg>'),
      "2026-07-27T20:00:00.000Z",
    );
    expect(source).toMatchObject({
      id: "panel-a",
      language: "matlab",
      updatedAt: "2026-07-27T20:00:00.000Z",
    });
  });

  it.each([
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><path onload="alert(1)"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.test/a.png"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><style>@import "https://example.test/a.css";</style></svg>',
    '<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg"/>',
  ])("rejects active SVG without returning a source", (svg) => {
    expect(() => figureSourceFromBundle(bundle(svg))).toThrow();
  });

  it("rejects a mismatched render hash", () => {
    const value = bundle('<svg xmlns="http://www.w3.org/2000/svg"/>');
    value.source.render.sha256 = "f".repeat(64);
    expect(() => figureSourceFromBundle(value)).toThrow("Render hash mismatch");
  });
});
