import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  stat,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const BOOTSTRAP_VERSION = 2;
export const REPOSITORY_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const DECLARED_ROOTS = Object.freeze([
  ".codex-plugin",
  ".gitignore",
  ".mcp.json",
  "adapters",
  "ARCHITECTURE.md",
  "DESIGN.md",
  "desktop",
  "docs",
  "examples",
  "LICENSE",
  "PRODUCT.md",
  "README.md",
  "index.html",
  "package-lock.json",
  "package.json",
  "public",
  "scripts",
  "skills",
  "src",
  "tsconfig.json",
  "vite.config.ts",
]);

const GENERATED_ROOTS = new Set([
  ".agent-canvas",
  ".git",
  "coverage",
  "dist",
  "node_modules",
  "release",
  "playwright-report",
  "test-results",
]);

const isWithin = (parent, candidate) => {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

async function walkFiles(root, relative = "") {
  const absolute = path.join(root, relative);
  const metadata = await stat(absolute);
  if (metadata.isFile()) return [relative];
  if (!metadata.isDirectory()) {
    throw new Error(`Unsupported bootstrap entry: ${absolute}`);
  }
  const entries = await readdir(absolute);
  const nested = await Promise.all(
    entries
      .sort()
      .map((entry) => walkFiles(root, path.join(relative, entry))),
  );
  return nested.flat();
}

export async function collectDeclaredFiles(root = REPOSITORY_ROOT) {
  const files = await Promise.all(
    DECLARED_ROOTS.map((entry) => walkFiles(root, entry)),
  );
  return files.flat().sort();
}

async function assertSafeTarget(target) {
  await mkdir(target, { recursive: true });
  const targetMetadata = await lstat(target);
  if (targetMetadata.isSymbolicLink()) {
    throw new Error("Bootstrap target must not be a symbolic link");
  }

  const [sourceRealPath, targetRealPath] = await Promise.all([
    realpath(REPOSITORY_ROOT),
    realpath(target),
  ]);
  if (
    isWithin(sourceRealPath, targetRealPath) ||
    isWithin(targetRealPath, sourceRealPath)
  ) {
    throw new Error("Bootstrap target must be separate from the source repository");
  }
}

async function assertOwnedTargetSurface(target, files) {
  const allowed = new Set();
  for (const file of files) {
    allowed.add(file);
    let parent = path.dirname(file);
    while (parent !== ".") {
      allowed.add(parent);
      parent = path.dirname(parent);
    }
  }

  const inspect = async (relative = "") => {
    const absolute = path.join(target, relative);
    const entries = await readdir(absolute, { withFileTypes: true });
    for (const entry of entries) {
      const child = path.join(relative, entry.name);
      const root = child.split(path.sep)[0];
      if (!relative && GENERATED_ROOTS.has(root)) continue;
      if (entry.isSymbolicLink()) {
        throw new Error(`Bootstrap target contains a symbolic link: ${child}`);
      }
      if (!allowed.has(child)) {
        throw new Error(`Bootstrap target contains an unexpected entry: ${child}`);
      }
      if (entry.isDirectory()) await inspect(child);
      else if (!entry.isFile()) {
        throw new Error(`Bootstrap target contains an unsupported entry: ${child}`);
      }
    }
  };

  await inspect();
}

export async function bootstrap(targetArgument) {
  if (!targetArgument) {
    throw new Error(
      "Usage: npm run bootstrap -- /absolute/path/to/empty/agent-canvas",
    );
  }
  const target = path.resolve(targetArgument);
  await assertSafeTarget(target);
  const files = await collectDeclaredFiles();
  await assertOwnedTargetSurface(target, files);
  for (const relative of files) {
    const sourceFile = path.join(REPOSITORY_ROOT, relative);
    const targetFile = path.join(target, relative);
    if (!isWithin(target, targetFile)) {
      throw new Error(`Bootstrap path escaped target: ${relative}`);
    }
    await mkdir(path.dirname(targetFile), { recursive: true });
    const existing = await readFile(targetFile).catch((error) => {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return undefined;
      }
      throw error;
    });
    const source = await readFile(sourceFile);
    if (existing !== undefined && !existing.equals(source)) {
      throw new Error(`Bootstrap target differs at ${relative}`);
    }
    if (existing === undefined) await copyFile(sourceFile, targetFile);
  }

  process.stdout.write(
    `Vibe Canvas bootstrap v${BOOTSTRAP_VERSION}: ${files.length} files at ${target}\n`,
  );
  return { target, files };
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (invokedPath === import.meta.url) {
  bootstrap(process.argv[2]).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
