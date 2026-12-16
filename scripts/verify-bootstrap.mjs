import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  collectDeclaredFiles,
  REPOSITORY_ROOT,
} from "./bootstrap.mjs";

const bootstrapScript = path.join(REPOSITORY_ROOT, "scripts", "bootstrap.mjs");

function run(command, args, cwd, stdio = "inherit") {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} exited ${code}`));
    });
  });
}

async function walkFiles(root, relative = "") {
  const absolute = path.join(root, relative);
  const metadata = await stat(absolute);
  if (metadata.isFile()) return [relative];
  const entries = await readdir(absolute);
  const nested = await Promise.all(
    entries
      .sort()
      .map((entry) => walkFiles(root, path.join(relative, entry))),
  );
  return nested.flat();
}

async function hashes(root, files) {
  const entries = await Promise.all(
    files.map(async (relative) => {
      const content = await readFile(path.join(root, relative));
      return [
        relative,
        createHash("sha256").update(content).digest("hex"),
      ];
    }),
  );
  return Object.fromEntries(entries);
}

async function assertRejectsUnownedTarget(root) {
  const target = path.join(root, "unowned-target");
  await mkdir(path.join(target, "src"), { recursive: true });
  await writeFile(path.join(target, "src", "owned-by-someone-else.txt"), "preserve\n");
  try {
    await run(process.execPath, [bootstrapScript, target], REPOSITORY_ROOT, "ignore");
  } catch {
    return;
  }
  throw new Error("Bootstrap accepted a target with an unowned entry");
}

async function assertRejectsSymbolicLink(root) {
  const target = path.join(root, "linked-target");
  const external = path.join(root, "external");
  await mkdir(target);
  await mkdir(external);
  await symlink(external, path.join(target, "src"));
  try {
    await run(process.execPath, [bootstrapScript, target], REPOSITORY_ROOT, "ignore");
  } catch {
    return;
  }
  throw new Error("Bootstrap accepted a target containing a symbolic link");
}

const temporaryRoot = await mkdtemp(
  path.join(os.tmpdir(), "agent-canvas-bootstrap-replay-"),
);

try {
  await assertRejectsUnownedTarget(temporaryRoot);
  await assertRejectsSymbolicLink(temporaryRoot);
  const target = path.join(temporaryRoot, "agent-canvas");
  await run(process.execPath, [bootstrapScript, target], REPOSITORY_ROOT);

  const declaredFiles = await collectDeclaredFiles();
  const generatedFiles = (await walkFiles(target)).sort();
  if (JSON.stringify(generatedFiles) !== JSON.stringify(declaredFiles)) {
    throw new Error("Initial bootstrap surface differs from the declared skeleton");
  }

  const sourceHashes = await hashes(REPOSITORY_ROOT, declaredFiles);
  const firstHashes = await hashes(target, declaredFiles);
  if (JSON.stringify(firstHashes) !== JSON.stringify(sourceHashes)) {
    throw new Error("Initial bootstrap contents differ from the source skeleton");
  }

  await run("npm", ["ci", "--ignore-scripts"], target);
  await run("npm", ["run", "verify"], target);
  await run(process.execPath, [bootstrapScript, target], REPOSITORY_ROOT);

  const secondHashes = await hashes(target, declaredFiles);
  if (JSON.stringify(secondHashes) !== JSON.stringify(firstHashes)) {
    throw new Error("Second bootstrap invocation was not idempotent");
  }

  process.stdout.write(
    `Isolated bootstrap replay passed: ${declaredFiles.length} declared files\n`,
  );
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
