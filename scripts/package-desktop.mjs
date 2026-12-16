import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";

const arch = process.env.VIBE_CANVAS_ARCH ?? process.arch;
if (process.platform !== "darwin") throw new Error("Build the macOS artifact on macOS");
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const iconset = "dist/desktop/VibeCanvas.iconset";
await mkdir(iconset, { recursive: true });
for (const size of [16, 32, 128, 256, 512]) {
  const src1x = size <= 32 ? "dist/desktop/icon-small.png" : "dist/desktop/icon.png";
  const src2x = size * 2 <= 32 ? "dist/desktop/icon-small.png" : "dist/desktop/icon.png";
  await sharp(src1x).resize(size, size).png().toFile(`${iconset}/icon_${size}x${size}.png`);
  await sharp(src2x).resize(size * 2, size * 2).png().toFile(`${iconset}/icon_${size}x${size}@2x.png`);
}
execFileSync("iconutil", ["-c", "icns", "-o", "dist/desktop/icon.icns", iconset]);
const outputs = await packager({
  dir: ".", name: "Vibe Canvas", platform: "darwin", arch, out: "release", overwrite: true,
  appVersion: pkg.version, buildVersion: pkg.version,
  appBundleId: "se.johanlundberg.vibecanvas", appCategoryType: "public.app-category.productivity",
  icon: "dist/desktop/icon.icns", asar: { unpack: "**/*.{node,dylib}" }, prune: true,
  executableName: "Vibe Canvas",
  ignore: [/^\/(?:\.git|\.agent-canvas|release|src|tickets|docs|examples|adapters|desktop|scripts|skills|\.codex-plugin|\.github)(?:\/|$)/, /\.test\.[^.]+$/, /\.map$/],
  extendInfo: { CFBundleDocumentTypes: [{ CFBundleTypeName: "Vibe Canvas Document", CFBundleTypeRole: "Editor", LSHandlerRank: "Owner", CFBundleTypeExtensions: ["vibecanvas"] }] },
  ...(process.env.VIBE_CANVAS_SIGN_IDENTITY
    ? {
        osxSign: {
          identity: process.env.VIBE_CANVAS_SIGN_IDENTITY,
          optionsForFile: () => ({
            hardenedRuntime: true,
            entitlements: [
              "com.apple.security.cs.allow-jit",
              "com.apple.security.cs.allow-unsigned-executable-memory",
            ],
          }),
        },
      }
    : {}),
});
const info = JSON.parse(await readFile("dist/build-info.json", "utf8"));
await writeFile("release/artifact.json", JSON.stringify({ ...info, version: pkg.version, arch, outputs, signing: process.env.VIBE_CANVAS_SIGN_IDENTITY ? "codesigned; notarization separate" : "local development; not notarized" }, null, 2));
process.stdout.write(`${outputs.join("\n")}\n`);
