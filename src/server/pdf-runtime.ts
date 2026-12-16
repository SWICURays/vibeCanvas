type PdfRuntime = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let runtime: Promise<PdfRuntime> | undefined;

/** One server-only bootstrap, independent of PDF.js's Electron host heuristic. */
export function serverPdfRuntime(): Promise<PdfRuntime> {
  return runtime ??= initializePdfRuntime();
}

async function initializePdfRuntime(): Promise<PdfRuntime> {
  // Electron utility processes have Node module access but are deliberately not
  // classified as Node by PDF.js. Install its required geometry primitives before
  // evaluating the display module; never impersonate a different process type.
  const { DOMMatrix, ImageData, Path2D } = await import("@napi-rs/canvas");
  for (const [name, value] of Object.entries({ DOMMatrix, ImageData, Path2D })) {
    if (typeof Reflect.get(globalThis, name) !== "function") {
      Object.defineProperty(globalThis, name, {
        value,
        writable: true,
        configurable: true,
      });
    }
  }

  // Preloading the fixed packaged worker registers PDF.js's own main-thread
  // handler. This selects its loopback worker without any window/Worker globals.
  // Resolve only this dependency, never a path or URL supplied by a document.
  const workerModule = pathToFileURL(
    createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href;
  await import(/* @vite-ignore */ workerModule);
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdf.GlobalWorkerOptions.workerSrc = workerModule;
  return pdf;
}
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
