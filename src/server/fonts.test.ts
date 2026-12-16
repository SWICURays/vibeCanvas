import { createHash } from "node:crypto";
import { createServer } from "node:http";
import express from "express";
import { describe, expect, it } from "vitest";
import { canvasFontManifest, exportCanvasFont, registerFontRoutes } from "./fonts.js";
import { makeNode } from "../shared/types.js";
import { resolveCanvasFont, selectCanvasFontFace } from "../domain/fonts.js";
import { create } from "fontkit";
import { layoutNodeText, measureCanvasText } from "../domain/text.js";
import { operationBatchSchema } from "./validation.js";

describe("runtime-owned font snapshot", () => {
  it("serves only advertised system fonts with the exact metric-engine bytes", async () => {
    const app = express();
    registerFontRoutes(app);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as { port: number };
    const root = `http://127.0.0.1:${address.port}`;
    try {
      const manifest = await (await fetch(`${root}/api/fonts`)).json() as ReturnType<typeof canvasFontManifest>;
      expect(manifest).toEqual(canvasFontManifest());
      if (process.platform === "darwin") expect(manifest.faces.some((face) => face.family === "Avenir Next")).toBe(true);
      const requested = ["New York", "SF Rounded", "Avenir Next", "Helvetica"].flatMap((family) => {
        const face = selectCanvasFontFace(family, 400);
        return face ? [face] : [];
      });
      for (const entry of requested) {
        const result = await fetch(`${root}/api/fonts/${entry.id}`);
        expect(result.headers.get("content-type")).toContain("font/otf");
        const bytes = Buffer.from(await result.arrayBuffer());
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(result.headers.get("x-canvas-font-sha256"));
        let browserEngine = create(bytes);
        expect("fonts" in browserEngine).toBe(false);
        const axes: Record<string, number> = {};
        if (browserEngine.variationAxes.wght) axes.wght = 400;
        if (browserEngine.variationAxes.opsz) axes.opsz = Math.max(browserEngine.variationAxes.opsz.min, Math.min(browserEngine.variationAxes.opsz.max, 16));
        if (Object.keys(axes).length) browserEngine = browserEngine.getVariation(axes);
        expect(browserEngine.glyphForCodePoint(0x00e5).path.toSVG()).toBe(exportCanvasFont(entry.family, 400, 16).glyphForCodePoint(0x00e5).path.toSVG());
        expect(resolveCanvasFont(entry.family).fallbackReason).toBeUndefined();
      }
      expect((await fetch(`${root}/api/fonts/etc-passwd`)).status).toBe(404);
      expect((await fetch(`${root}/api/fonts/DejaVuSans.ttf`)).status).toBe(404);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("keeps API font requests and projected text on the selected face at every supported runtime", () => {
    for (const family of ["DejaVu Sans", "DejaVu Serif", "system-serif", "system-rounded", "Avenir Next", "Absent family"]) {
      const node = makeNode({ id: "copy", name: "Copy", type: "Text", width: 188, height: 200, content: { text: "Förmåga och övning gör det lättare att våga fråga. ÅÄÖ åäö." }, style: { fontFamily: family, fontWeight: 650, fontSize: 17 } });
      const parsed = operationBatchSchema.parse({ expectedRevision: 1, label: "Font", operations: [{ kind: "create", node }] });
      expect(parsed.operations[0]).toMatchObject({ node: { style: { fontFamily: family } } });
      const projected = layoutNodeText(node, node.width, node.height);
      expect(projected.requestedFamily).toBe(family);
      expect(projected.lines.every((line) => measureCanvasText(line.text, 17, 650, family) <= 188)).toBe(true);
      const font = exportCanvasFont(family, 650, 17);
      expect(font.glyphForCodePoint(0x00e5).path.toSVG().length).toBeGreaterThan(10);
    }
  });

  it("measures actual local weight and optical-size variations rather than a fixed DejaVu stand-in", () => {
    const sample = "Förmåga ÅÄÖ åäö";
    for (const id of ["system-serif", "system-rounded"].filter((id) => selectCanvasFontFace(id))) {
      const regular = measureCanvasText(sample, 17, 400, id);
      const semibold = measureCanvasText(sample, 17, 600, id);
      const bold = measureCanvasText(sample, 17, 700, id);
      expect(regular).toBeLessThan(semibold);
      expect(semibold).toBeLessThan(bold);
      expect(regular).not.toBe(measureCanvasText(sample, 17, 400, "DejaVu Sans"));
      const face = exportCanvasFont(id, 600, 17);
      const exact = Array.from(sample).reduce((sum, letter) => sum + face.glyphForCodePoint(letter.codePointAt(0)!).advanceWidth / face.unitsPerEm * 17, 0);
      expect(semibold).toBe(exact);
      expect(resolveCanvasFont(id, 650, 17).fontWeight).toBe(650);
      if (id === "system-serif") expect(measureCanvasText(sample, 38, 400, id) / 38).not.toBe(regular / 17);
    }
  });

  it.skipIf(process.platform !== "darwin")("selects each actual Avenir Next collection face, not the collection's first Bold face", () => {
    for (const weight of [275, 400, 500, 600, 700, 900]) {
      expect(resolveCanvasFont("Avenir Next", weight, 17)).toMatchObject({ resolvedFamily: "Avenir Next", fontWeight: weight, fontVariationSettings: "normal" });
      const face = exportCanvasFont("Avenir Next", weight, 17);
      const sample = "Förmåga ÅÄÖ åäö";
      const exact = Array.from(sample).reduce((sum, letter) => sum + face.glyphForCodePoint(letter.codePointAt(0)!).advanceWidth / face.unitsPerEm * 17, 0);
      expect(measureCanvasText(sample, 17, weight, "Avenir Next")).toBe(exact);
    }
    expect(resolveCanvasFont("avenir next", 650).fontWeight).toBe(700);
    expect(measureCanvasText("Förmåga", 17, 400, "Avenir Next")).not.toBe(measureCanvasText("Förmåga", 17, 400, "DejaVu Sans"));
  });
});
