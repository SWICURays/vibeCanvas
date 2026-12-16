import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

if (process.platform !== "darwin") throw new Error("Build the macOS DMG on macOS");

const pkg = JSON.parse(await readFile("package.json", "utf8"));
const artifact = JSON.parse(await readFile("release/artifact.json", "utf8"));
const arch = artifact.arch ?? process.env.VIBE_CANVAS_ARCH ?? process.arch;
const bundleDir = artifact.outputs?.[0] ?? path.join("release", `Vibe Canvas-darwin-${arch}`);
const appPath = path.resolve(bundleDir, "Vibe Canvas.app");
await stat(appPath);

const shortVersion = execFileSync(
  "plutil",
  ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", path.join(appPath, "Contents", "Info.plist")],
  { encoding: "utf8" },
).trim();
if (shortVersion !== pkg.version) {
  throw new Error(`App bundle version (${shortVersion}) disagrees with package.json (${pkg.version})`);
}

const dmgPath = path.resolve("release", `VibeCanvas-${pkg.version}-${arch}.dmg`);
const stageRoot = await mkdtemp(path.join(os.tmpdir(), "vibe-canvas-dmg-"));
try {
  execFileSync("ditto", [appPath, path.join(stageRoot, "Vibe Canvas.app")]);
  await symlink("/Applications", path.join(stageRoot, "Applications"));
  execFileSync("hdiutil", [
    "create",
    "-volname",
    "Vibe Canvas",
    "-srcfolder",
    stageRoot,
    "-ov",
    "-format",
    "UDZO",
    dmgPath,
  ], { stdio: "inherit" });
} finally {
  await rm(stageRoot, { recursive: true, force: true });
}

if (process.env.VIBE_CANVAS_SIGN_IDENTITY) {
  execFileSync("codesign", ["--force", "--sign", process.env.VIBE_CANVAS_SIGN_IDENTITY, "--timestamp", dmgPath], {
    stdio: "inherit",
  });
  execFileSync("codesign", ["--verify", "--verbose=2", dmgPath], { stdio: "inherit" });
}

const dmgBytes = await readFile(dmgPath);
const sha256 = createHash("sha256").update(dmgBytes).digest("hex");
const updated = {
  ...artifact,
  dmg: {
    path: dmgPath,
    bytes: dmgBytes.length,
    sha256,
    signed: Boolean(process.env.VIBE_CANVAS_SIGN_IDENTITY),
  },
};
await writeFile("release/artifact.json", `${JSON.stringify(updated, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(updated.dmg, null, 2)}\n`);
