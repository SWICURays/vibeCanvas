import { spawn, execFileSync } from "node:child_process";
import {
  access,
  cp,
  mkdir,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { extractFile } from "@electron/asar";

const LABEL = "io.vibe.canvas";
const BUNDLE_ID = "se.johanlundberg.vibecanvas";
const exists = (file) =>
  access(file).then(
    () => true,
    () => false,
  );
const health = () =>
  fetch("http://127.0.0.1:4173/api/health", {
    signal: AbortSignal.timeout(800),
  })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
const wait = (duration) =>
  new Promise((resolve) => setTimeout(resolve, duration));

export function assertLegacyOwnership(plist, repository) {
  const root = path.resolve(repository);
  const ownedDirectory = (variable, folder) => {
    const value = plist.EnvironmentVariables?.[variable];
    return value === undefined || (typeof value === "string" && path.resolve(root, value) === path.join(root, ".agent-canvas", folder));
  };
  if (
    plist.Label !== LABEL ||
    path.resolve(plist.WorkingDirectory ?? "/") !== root ||
    !Array.isArray(plist.ProgramArguments) ||
    !plist.ProgramArguments.includes(path.join(root, "src/server/index.ts")) ||
    String(plist.EnvironmentVariables?.PORT) !== "4173" ||
    !ownedDirectory("AGENT_CANVAS_DATA_DIR", "documents") ||
    !ownedDirectory("AGENT_CANVAS_EXPORT_DIR", "exports")
  )
    throw new Error(
      "The existing launch agent is not the declared Vibe Canvas checkout; no service was changed",
    );
}

/** The on-disk plist is not proof of the configuration currently loaded by launchd. */
export function assertLiveLegacyOwnership(output, plist, repository, plistPath, service) {
  assertLegacyOwnership(plist, repository);
  const fail = () => { throw new Error("The loaded launch agent differs from the inspected Vibe Canvas checkout; no service was changed"); };
  const lines = String(output).split(/\r?\n/);
  if (lines[0] !== `${service} = {`) fail();
  const scalar = (name) => {
    const prefix = `\t${name} = `;
    const matches = lines.filter((line) => line.startsWith(prefix));
    if (matches.length !== 1) fail();
    return matches[0].slice(prefix.length);
  };
  const block = (name, required = true) => {
    const indexes = lines.flatMap((line, index) => line === `\t${name} = {` ? [index] : []);
    if (!indexes.length && !required) return [];
    if (indexes.length !== 1) fail();
    const values = [];
    for (let index = indexes[0] + 1; index < lines.length; index++) {
      if (lines[index] === "\t}") return values;
      if (!lines[index].startsWith("\t\t")) fail();
      values.push(lines[index].slice(2));
    }
    fail();
  };
  const environment = (name, required = true) => {
    const values = {};
    for (const line of block(name, required)) {
      const separator = line.indexOf(" => ");
      if (separator < 1 || Object.hasOwn(values, line.slice(0, separator))) fail();
      values[line.slice(0, separator)] = line.slice(separator + 4);
    }
    return values;
  };
  const liveEnvironment = environment("environment");
  const expectedEnvironment = Object.fromEntries(Object.entries(plist.EnvironmentVariables ?? {}).map(([key, value]) => [key, String(value)]));
  // launchd adds this identity; it is not an extra user-configured override.
  if (liveEnvironment.XPC_SERVICE_NAME !== LABEL) fail();
  delete liveEnvironment.XPC_SERVICE_NAME;
  if (scalar("path") !== plistPath || scalar("program") !== (plist.Program ?? plist.ProgramArguments[0]) ||
    path.resolve(scalar("working directory")) !== path.resolve(repository) ||
    JSON.stringify(block("arguments")) !== JSON.stringify(plist.ProgramArguments) ||
    Object.keys(liveEnvironment).length !== Object.keys(expectedEnvironment).length ||
    Object.entries(expectedEnvironment).some(([key, value]) => liveEnvironment[key] !== value)) fail();
  // Inherited/default launchd settings can also redirect the runtime's storage.
  assertLegacyOwnership({ ...plist, EnvironmentVariables: {
    ...environment("inherited environment", false), ...environment("default environment", false), ...liveEnvironment,
  } }, repository);
}

export async function installDesktop({
  source,
  destination = path.join(os.homedir(), "Applications", "Vibe Canvas.app"),
  migrateFrom,
} = {}) {
  if (process.platform !== "darwin")
    throw new Error("The desktop installer requires macOS");
  source = path.resolve(
    source ?? `release/Vibe Canvas-darwin-${process.arch}/Vibe Canvas.app`,
  );
  destination = path.resolve(destination);
  if (
    path.basename(destination) !== "Vibe Canvas.app" ||
    source === destination
  )
    throw new Error("Choose a separate Vibe Canvas.app destination");
  const info = JSON.parse(
    execFileSync(
      "/usr/bin/plutil",
      ["-convert", "json", "-o", "-", path.join(source, "Contents/Info.plist")],
      { encoding: "utf8" },
    ),
  );
  if (info.CFBundleIdentifier !== BUNDLE_ID)
    throw new Error("This is not a Vibe Canvas application bundle");
  const build = JSON.parse(
    extractFile(
      path.join(source, "Contents/Resources/app.asar"),
      "dist/build-info.json",
    ).toString(),
  );
  execFileSync(
    "/usr/bin/codesign",
    ["--verify", "--deep", "--strict", source],
    { stdio: "pipe" },
  );
  const userId = process.getuid();
  const service = `gui/${userId}/${LABEL}`;
  const plistPath = path.join(
    os.homedir(),
    "Library/LaunchAgents",
    `${LABEL}.plist`,
  );
  const dataRoot = path.join(
    os.homedir(),
    "Library/Application Support/Vibe Canvas",
  );
  const hadDataRoot = await exists(dataRoot);
  const previousHealth = await health();
  if (previousHealth?.runtime === "desktop")
    throw new Error(
      "Quit the running Vibe Canvas app before updating. Its library will be retained.",
    );
  let legacy;
  if (await exists(plistPath)) {
    if (!migrateFrom)
      throw new Error(
        "An existing checkout service was found. Pass --migrate-from with its exact repository path to migrate safely.",
      );
    const plist = JSON.parse(
      execFileSync(
        "/usr/bin/plutil",
        ["-convert", "json", "-o", "-", plistPath],
        { encoding: "utf8" },
      ),
    );
    assertLegacyOwnership(plist, migrateFrom);
    legacy = plist;
  } else if (previousHealth)
    throw new Error(
      "Another process owns port 4173. Stop it explicitly before installing.",
    );
  if (migrateFrom && (await exists(path.join(dataRoot, "documents"))))
    throw new Error(
      "A desktop library already exists. The installer will not merge or overwrite two libraries.",
    );
  const stamp = `${new Date().toISOString().replaceAll(/[:.]/g, "-")}-${process.pid}`;
  const backup = path.join(
    os.homedir(),
    "Library/Application Support/Vibe Canvas Install Backups",
    stamp,
  );
  await mkdir(backup, { recursive: true, mode: 0o700 });
  await mkdir(path.dirname(destination), { recursive: true });
  const staged = path.join(backup, "candidate.app");
  execFileSync("/usr/bin/ditto", [source, staged]);
  let stoppedLegacy = false;
  let previousApp = false;
  let installed = false;
  let createdData = false;
  let savedData = false;
  let disabledLegacy = false;
  let child;
  const journal = async (state) =>
    writeFile(
      path.join(backup, "installation.json"),
      JSON.stringify(
        {
          state,
          source,
          destination,
          dataRoot,
          migrateFrom,
          build,
          at: new Date().toISOString(),
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
  await journal("prepared");
  try {
    if (legacy) {
      await cp(plistPath, path.join(backup, "service.plist"));
      let loaded;
      try {
        loaded = execFileSync("/bin/launchctl", ["print", service], { encoding: "utf8", stdio: "pipe" });
      } catch {
        throw new Error(
          "The declared legacy service is not loaded; inspect its state before migrating",
        );
      }
      assertLiveLegacyOwnership(loaded, legacy, migrateFrom, plistPath, service);
      execFileSync("/bin/launchctl", ["bootout", service], { stdio: "pipe" });
      stoppedLegacy = true;
      for (let attempt = 0; attempt < 40 && (await health()); attempt++)
        await wait(200);
      if (await health())
        throw new Error(
          "Port 4173 is still occupied after stopping the exact legacy service",
        );
    }
    if (migrateFrom) {
      const oldRoot = path.join(path.resolve(migrateFrom), ".agent-canvas");
      if (!(await stat(path.join(oldRoot, "documents"))).isDirectory())
        throw new Error(
          "No document directory exists in the declared checkout",
        );
      await mkdir(path.join(backup, "legacy-data"), { mode: 0o700 });
      for (const folder of ["documents", "exports"])
        if (await exists(path.join(oldRoot, folder)))
          await cp(
            path.join(oldRoot, folder),
            path.join(backup, "legacy-data", folder),
            { recursive: true, errorOnExist: true, force: false },
          );
      await mkdir(dataRoot, { recursive: true, mode: 0o700 });
      createdData = true;
      for (const folder of ["documents", "exports"])
        if (await exists(path.join(backup, "legacy-data", folder)))
          await cp(
            path.join(backup, "legacy-data", folder),
            path.join(dataRoot, folder),
            { recursive: true, errorOnExist: true, force: false },
          );
    } else if (await exists(dataRoot)) {
      await cp(dataRoot, path.join(backup, "previous-data"), {
        recursive: true,
      });
      savedData = true;
    }
    if (await exists(destination)) {
      const currentInfo = JSON.parse(
        execFileSync(
          "/usr/bin/plutil",
          [
            "-convert",
            "json",
            "-o",
            "-",
            path.join(destination, "Contents/Info.plist"),
          ],
          { encoding: "utf8" },
        ),
      );
      if (currentInfo.CFBundleIdentifier !== BUNDLE_ID)
        throw new Error("The installation target belongs to a different app");
      await rename(destination, path.join(backup, "previous.app"));
      previousApp = true;
    }
    await rename(staged, destination);
    installed = true;
    await journal("starting");
    // A fresh candidate creates its own user-data directory during startup.
    // It must be quarantined on failure just like data created by migration.
    createdData ||= !hadDataRoot;
    child = spawn(path.join(destination, "Contents/MacOS/Vibe Canvas"), [], {
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        VIBE_CANVAS_USER_DATA: dataRoot,
        VIBE_CANVAS_PORT: "4173",
      },
    });
    child.unref();
    let running;
    for (let attempt = 0; attempt < 100; attempt++) {
      running = await health();
      if (
        running?.runtime === "desktop" &&
        running.buildId === build.sourceCommit
      )
        break;
      await wait(200);
    }
    if (
      running?.runtime !== "desktop" ||
      running.buildId !== build.sourceCommit
    )
      throw new Error(
        "The installed app did not pass its startup identity check",
      );
    const response = await fetch(
      "http://127.0.0.1:4173/api/documents?includeArchived=true",
    );
    if (!response.ok)
      throw new Error("The migrated library could not be listed");
    const documents = await response.json();
    for (const document of documents) {
      const read = await fetch(
        `http://127.0.0.1:4173/api/documents/${document.id}`,
      );
      if (!read.ok)
        throw new Error(
          `Migrated document ${document.id} could not be reopened`,
        );
      const reopened = await read.json();
      if (
        reopened.id !== document.id ||
        reopened.revision !== document.revision
      )
        throw new Error("Migrated document identity mismatch");
    }
    if (legacy) {
      await rename(plistPath, path.join(backup, "disabled-service.plist"));
      disabledLegacy = true;
    }
    await journal("verified");
    return {
      destination,
      dataRoot,
      backup,
      documentCount: documents.length,
      buildId: build.sourceCommit,
      previousCheckoutPreserved: Boolean(migrateFrom),
    };
  } catch (error) {
    if (child?.pid) {
      child.kill("SIGTERM");
      for (let attempt = 0; attempt < 30 && (await health()); attempt++)
        await wait(200);
    }
    if (installed)
      await rename(destination, path.join(backup, "failed-candidate.app"));
    if (previousApp)
      await rename(path.join(backup, "previous.app"), destination);
    if (createdData && (await exists(dataRoot)))
      await rename(dataRoot, path.join(backup, "failed-desktop-data"));
    if (savedData) {
      await rename(dataRoot, path.join(backup, "failed-desktop-data"));
      await cp(path.join(backup, "previous-data"), dataRoot, {
        recursive: true,
      });
    }
    if (disabledLegacy)
      await rename(path.join(backup, "disabled-service.plist"), plistPath);
    if (stoppedLegacy)
      execFileSync(
        "/bin/launchctl",
        ["bootstrap", `gui/${userId}`, plistPath],
        { stdio: "pipe" },
      );
    await journal("rolled-back");
    throw new Error(
      `${error.message}\nInstallation rolled back. Recovery files: ${backup}`,
    );
  }
}

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  const args = process.argv.slice(2);
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    if (
      !["--source", "--destination", "--migrate-from"].includes(args[index]) ||
      !args[index + 1]
    )
      throw new Error(
        "Usage: install-desktop.mjs [--source app] [--destination app] [--migrate-from checkout]",
      );
    options[
      args[index] === "--migrate-from" ? "migrateFrom" : args[index].slice(2)
    ] = args[index + 1];
  }
  console.log(JSON.stringify(await installDesktop(options), null, 2));
}
