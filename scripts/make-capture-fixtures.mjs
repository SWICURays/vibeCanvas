// Deterministic local acceptance fixtures; never reads or overwrites user files.
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import PDFDocument from "pdfkit";

const directory = await mkdtemp(path.join(os.tmpdir(), "vibe-canvas-capture-fixtures-"));
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420"><rect width="640" height="420" fill="#f7f4ee"/><rect x="70" y="55" width="180" height="85" rx="12" fill="#12666a"/><path d="M160 140V220H400" fill="none" stroke="#12666a" stroke-width="5"/><path d="M460 160L540 230L460 300L380 230Z" fill="#e9ad47"/><text x="103" y="108" font-family="sans-serif" font-size="24" fill="white">Capture</text><text x="405" y="238" font-family="sans-serif" font-size="21">Review?</text><text x="70" y="375" font-family="sans-serif" font-size="18">Local acceptance fixture — exact original retained</text></svg>';
await writeFile(path.join(directory, "flow.svg"), svg);
for (const format of ["png", "jpeg", "webp"]) await sharp(Buffer.from(svg)).toFormat(format).toFile(path.join(directory, `flow.${format}`));
const pdf = new PDFDocument({ size: [640, 420], margin: 40 });
const chunks = []; pdf.on("data", (chunk) => chunks.push(chunk));
const ended = new Promise((resolve) => pdf.on("end", resolve));
pdf.rect(0, 0, 640, 420).fill("#12666a").fillColor("white").fontSize(32).text("PAGE ONE — reference", 50, 60);
pdf.addPage().rect(0, 0, 640, 420).fill("#f7f4ee").fillColor("#12666a").fontSize(32).text("PAGE TWO — selected", 50, 60);
pdf.rect(80, 180, 160, 80).fill("#12666a").moveTo(240, 220).lineTo(400, 220).stroke("#12666a").rect(400, 180, 160, 80).fill("#e9ad47");
pdf.end(); await ended; await writeFile(path.join(directory, "two-pages.pdf"), Buffer.concat(chunks));
process.stdout.write(`${directory}\n`);
