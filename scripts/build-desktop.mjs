import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import sharp from "sharp";

await mkdir("dist/desktop", { recursive: true });
await Promise.all([
  build({ entryPoints: ["desktop/main.ts", "desktop/preload.ts"], outdir: "dist/desktop", bundle: true, platform: "node", format: "cjs", packages: "external", outExtension: { ".js": ".cjs" }, sourcemap: true }),
  build({ entryPoints: ["src/server/index.ts"], outfile: "dist/server/index.mjs", bundle: true, platform: "node", format: "esm", packages: "external", sourcemap: true }),
]);
const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const dirty = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim().length > 0;
await writeFile("dist/build-info.json", JSON.stringify({ sourceCommit, dirty, builtAt: new Date().toISOString() }, null, 2));
// Product mark (vibeSuite Arbete family): forest-green plate (#236448),
// warm-white canvas frame (#F7F8F4), and mint editable node (#8FD0B3).
// Two optical weights match the profile: standard (>=64px) and small (<=32px).
const mark = '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" fill="none"><rect x="40" y="40" width="944" height="944" rx="210" fill="#236448"/><svg x="40" y="40" width="944" height="944" viewBox="0 0 100 100" fill="none"><g stroke-linejoin="round" stroke-linecap="round"><path d="M52.5 67H28A9 9 0 0 1 19 58V31A9 9 0 0 1 28 22H64A9 9 0 0 1 73 31V46.8" stroke="#F7F8F4" stroke-width="5.65"/><rect x="61.5" y="55.5" width="22.5" height="22.5" rx="4.3" stroke="#8FD0B3" stroke-width="5.4"/></g></svg></svg>';
const markSmall = '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128" fill="none"><rect x="5" y="5" width="118" height="118" rx="26" fill="#236448"/><svg x="5" y="5" width="118" height="118" viewBox="0 0 100 100" fill="none"><g stroke-linejoin="round" stroke-linecap="round"><path d="M50 67H26Q18 67 18 59V30Q18 22 26 22H64Q72 22 72 30V44" stroke="#F7F8F4" stroke-width="7.5"/><rect x="60" y="54" width="24" height="25" rx="4.4" stroke="#8FD0B3" stroke-width="7"/></g></svg></svg>';
await sharp(Buffer.from(mark)).png().toFile("dist/desktop/icon.png");
await sharp(Buffer.from(markSmall)).png().toFile("dist/desktop/icon-small.png");
const trayMark = (px) => `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 100 100" fill="none"><g stroke-linejoin="round" stroke-linecap="round"><path d="M50 67H26Q18 67 18 59V30Q18 22 26 22H64Q72 22 72 30V44" stroke="black" stroke-width="9"/><rect x="60" y="54" width="24" height="25" rx="4.4" stroke="black" stroke-width="8.5"/></g></svg>`;
await sharp(Buffer.from(trayMark(18))).png().toFile("dist/desktop/tray.png");
await sharp(Buffer.from(trayMark(36))).png().toFile("dist/desktop/tray@2x.png");
process.stdout.write(`Desktop runtime built from ${sourceCommit}${dirty ? " (working tree)" : ""}\n`);
