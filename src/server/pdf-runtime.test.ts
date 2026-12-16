import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

const execute = promisify(execFile);

// Regression guard while the same PDF owner runs in ordinary Node and Electron
// utility processes. A fresh process is essential: PDF.js caches host detection
// when imported, so a previously loaded Node module would hide the packaged bug.
describe("server PDF runtime", () => {
  it.each(["node", "electron-utility"] as const)(
    "verifies real page content without browser globals or resource fetches in %s",
    async (runtime) => {
      const preview = await sharp({ create: { width: 240, height: 160, channels: 3, background: "white" } }).png().toBuffer();
      const pdf = new PDFDocument({ autoFirstPage: false });
      const chunks: Buffer[] = [];
      const finished = new Promise<Buffer>((resolve, reject) => {
        pdf.on("data", chunk => chunks.push(chunk));
        pdf.on("end", () => resolve(Buffer.concat(chunks)));
        pdf.on("error", reject);
      });
      pdf.addPage({ size: [120, 80], margin: 0 }).text("First page", 10, 10);
      pdf.addPage({ size: [240, 160], margin: 0 }).text("Selected page", 10, 10);
      pdf.image(preview, 10, 35, { width: 60, height: 40 });
      pdf.end();
      const original = (await finished).toString("base64");
      const source = {
        id: "pdf-runtime-control", name: "Runtime control.pdf", width: 240, height: 160,
        pageNumber: 2, pageCount: 2,
        original: { mediaType: "application/pdf", dataBase64: original },
        preview: { mediaType: "image/png", dataBase64: preview.toString("base64"), width: 240, height: 160 },
      };
      const script = `
        import assert from 'node:assert/strict';
        if (${JSON.stringify(runtime)} === 'electron-utility') {
          Object.defineProperty(process.versions, 'electron', { value: '44.2.0' });
          Object.defineProperty(process, 'type', { value: 'utility' });
        }
        const processType = process.type;
        assert.equal(typeof window, 'undefined');
        assert.equal(typeof Worker, 'undefined');
        assert.equal(typeof DOMMatrix, 'undefined');
        let resourceFetches = 0;
        globalThis.fetch = async () => { resourceFetches++; throw new Error('External resource fetch is forbidden'); };
        const { captureSourceFromImport } = await import(${JSON.stringify(new URL("./captures.ts", import.meta.url).href)});
        const source = JSON.parse(process.env.VIBE_CANVAS_PDF_RUNTIME_SOURCE);
        const result = await captureSourceFromImport(source);
        assert.equal(result.pageNumber, 2);
        assert.equal(result.pageCount, 2);
        assert.equal(result.original.dataBase64, source.original.dataBase64);
        assert.equal(result.preview.dataBase64, source.preview.dataBase64);
        await assert.rejects(captureSourceFromImport({ ...source, original: { ...source.original, dataBase64: Buffer.from('%PDF-not-a-document').toString('base64') } }), /PDF could not be verified/);
        assert.equal(process.type, processType);
        assert.equal(typeof window, 'undefined');
        assert.equal(typeof Worker, 'undefined');
        assert.equal(resourceFetches, 0);
        console.log(JSON.stringify({ runtime: ${JSON.stringify(runtime)}, pageNumber: result.pageNumber, pageCount: result.pageCount, resourceFetches }));
      `;
      const result = await execute(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], {
        cwd: fileURLToPath(new URL("../../", import.meta.url)),
        env: { ...process.env, VIBE_CANVAS_PDF_RUNTIME_SOURCE: JSON.stringify(source) },
        timeout: 15_000,
      });
      expect(JSON.parse(result.stdout.trim().split("\n").at(-1)!)).toEqual({ runtime, pageNumber: 2, pageCount: 2, resourceFetches: 0 });
    },
  );
});
