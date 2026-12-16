import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { access, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { spawn, execFileSync } from "node:child_process";

// Contract-lived migration regression suite. Native command/process/network
// effects are intercepted; rollback still exercises the real filesystem owner.
vi.mock("node:child_process", () => ({ spawn: vi.fn(), execFileSync: vi.fn() }));
vi.mock("@electron/asar", () => ({ extractFile: () => Buffer.from(JSON.stringify({ sourceCommit: "candidate-build" })) }));
import { assertLegacyOwnership, assertLiveLegacyOwnership, installDesktop } from "./install-desktop.mjs";

const directories = [];
const platform = Object.getOwnPropertyDescriptor(process, "platform");
afterEach(async () => {
  Object.defineProperty(process, "platform", platform);
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks();
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

it("only authorizes the exact legacy service and declared checkout", () => {
  const repository = "/tmp/canvas-install-control";
  const plist = { Label: "io.vibe.canvas", WorkingDirectory: `${repository}/`, ProgramArguments: ["node", `${repository}/src/server/index.ts`], EnvironmentVariables: { PORT: "4173" } };
  expect(() => assertLegacyOwnership(plist, repository)).not.toThrow();
  expect(() => assertLegacyOwnership({ ...plist, EnvironmentVariables: { ...plist.EnvironmentVariables, AGENT_CANVAS_DATA_DIR: `${repository}/.agent-canvas/documents`, AGENT_CANVAS_EXPORT_DIR: ".agent-canvas/exports" } }, repository)).not.toThrow();
  for (const env of [{ AGENT_CANVAS_DATA_DIR: "/tmp/another-library" }, { AGENT_CANVAS_EXPORT_DIR: "../another-exports" }]) expect(() => assertLegacyOwnership({ ...plist, EnvironmentVariables: { ...plist.EnvironmentVariables, ...env } }, repository)).toThrow("no service was changed");
  for (const altered of [{ ...plist, Label: "other" }, { ...plist, WorkingDirectory: "/tmp/someone-else" }, { ...plist, ProgramArguments: ["node", "/tmp/other/src/server/index.ts"] }, { ...plist, EnvironmentVariables: { PORT: "4180" } }]) expect(() => assertLegacyOwnership(altered, repository)).toThrow("no service was changed");
});

function declaredJob(repository) {
  return { Label: "io.vibe.canvas", WorkingDirectory: `${repository}/`, ProgramArguments: ["/opt/canvas/node", "--import", `file://${repository}/node_modules/tsx/dist/loader.mjs`, `${repository}/src/server/index.ts`], EnvironmentVariables: { PORT: "4173", NODE_ENV: "production" } };
}

// Shape captured from a read-only `launchctl print gui/<uid>/io.vibe.canvas`.
function liveJob(plist, plistPath, service) {
  return `${service} = {
\tactive count = 1
\tpath = ${plistPath}
\ttype = LaunchAgent
\tstate = running
\tprogram = ${plist.Program ?? plist.ProgramArguments[0]}
\targuments = {
${plist.ProgramArguments.map((arg) => `\t\t${arg}`).join("\n")}
\t}
\tworking directory = ${plist.WorkingDirectory}
\tinherited environment = {
\t\tSSH_AUTH_SOCK => /tmp/launchd-control/Listeners
\t}
\tdefault environment = {
\t\tPATH => /usr/bin:/bin:/usr/sbin:/sbin
\t}
\tenvironment = {
${Object.entries(plist.EnvironmentVariables).map(([key, value]) => `\t\t${key} => ${value}`).join("\n")}
\t\tXPC_SERVICE_NAME => io.vibe.canvas
\t}
\tpid = 1234
}
`;
}

it("requires the loaded path, executable, arguments, working directory and environment to match", () => {
  const repository = "/tmp/canvas-install-control";
  const plistPath = "/tmp/control/Library/LaunchAgents/io.vibe.canvas.plist";
  const service = "gui/501/io.vibe.canvas";
  const plist = declaredJob(repository);
  const live = liveJob(plist, plistPath, service);
  expect(() => assertLiveLegacyOwnership(live, plist, repository, plistPath, service)).not.toThrow();
  const changed = [
    live.replace(`\tpath = ${plistPath}`, "\tpath = /tmp/another.plist"),
    live.replace("\tprogram = /opt/canvas/node", "\tprogram = /opt/other/node"),
    live.replace(`\t\t${repository}/src/server/index.ts`, "\t\t/tmp/other/index.ts"),
    live.replace(`\tworking directory = ${repository}/`, "\tworking directory = /tmp/other"),
    live.replace("PORT => 4173", "PORT => 4180"),
    live.replace("NODE_ENV => production", "NODE_ENV => development"),
    live.replace("\t\tXPC_SERVICE_NAME", "\t\tAGENT_CANVAS_DATA_DIR => /tmp/other\n\t\tXPC_SERVICE_NAME"),
    live.replace("\tinherited environment = {", "\tinherited environment = {\n\t\tAGENT_CANVAS_EXPORT_DIR => /tmp/other"),
    live.replace("\tdefault environment = {", "\tdefault environment = {\n\t\tAGENT_CANVAS_DATA_DIR => /tmp/other"),
    live.replace("gui/501", "gui/999"),
  ];
  for (const value of changed) expect(() => assertLiveLegacyOwnership(value, plist, repository, plistPath, service)).toThrow("no service was changed");
});

async function installFixture({ existing = false, legacy = false, failedStartup = false, changedLive = false } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "canvas-install-rollback-")); directories.push(directory);
  vi.spyOn(os, "homedir").mockReturnValue(directory);
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  const source = path.join(directory, "candidate", "Vibe Canvas.app");
  const destination = path.join(directory, "Applications", "Vibe Canvas.app");
  const dataRoot = path.join(directory, "Library/Application Support/Vibe Canvas");
  const repository = path.join(directory, "checkout");
  const plistPath = path.join(directory, "Library/LaunchAgents/io.vibe.canvas.plist");
  const service = `gui/${process.getuid()}/io.vibe.canvas`;
  const plist = declaredJob(repository);
  await mkdir(path.join(source, "Contents"), { recursive: true });
  const info = JSON.stringify({ CFBundleIdentifier: "se.johanlundberg.vibecanvas" });
  await writeFile(path.join(source, "Contents/Info.plist"), info);
  await writeFile(path.join(source, "candidate-marker"), "candidate app");
  if (existing) {
    await mkdir(path.join(destination, "Contents"), { recursive: true });
    await writeFile(path.join(destination, "Contents/Info.plist"), info);
    await writeFile(path.join(destination, "previous-marker"), "previous app");
    await mkdir(path.join(dataRoot, "documents"), { recursive: true });
    await writeFile(path.join(dataRoot, "documents", "control.json"), "previous user data");
  }
  if (legacy) {
    await mkdir(path.dirname(plistPath), { recursive: true });
    await writeFile(plistPath, JSON.stringify(plist));
  }
  vi.mocked(execFileSync).mockImplementation((command, args) => {
    if (command === "/usr/bin/plutil") return readFileSync(args.at(-1), "utf8");
    if (command === "/usr/bin/codesign") return "";
    if (command === "/usr/bin/ditto") { cpSync(args[0], args[1], { recursive: true }); return ""; }
    if (command === "/bin/launchctl" && args[0] === "print") {
      const live = liveJob(plist, plistPath, service);
      return changedLive ? live.replace("NODE_ENV => production", "NODE_ENV => development") : live;
    }
    throw new Error(`Unexpected external command: ${command} ${args.join(" ")}`);
  });
  let running = false;
  const kill = vi.fn(() => { running = false; });
  vi.mocked(spawn).mockImplementation(() => {
    running = true;
    mkdirSync(path.join(dataRoot, "documents"), { recursive: true });
    writeFileSync(path.join(dataRoot, "documents", "control.json"), "candidate user data");
    return { pid: 999999, unref: vi.fn(), kill };
  });
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    if (String(url).endsWith("/api/health")) return new Response(JSON.stringify(running ? { runtime: "desktop", buildId: "candidate-build" } : null), { status: running ? 200 : 503 });
    if (String(url).endsWith("/api/documents?includeArchived=true")) return new Response(JSON.stringify([]), { status: failedStartup ? 500 : 200 });
    throw new Error(`Unexpected request: ${url}`);
  }));
  return { directory, source, destination, dataRoot, repository, kill, options: { source, destination, ...(legacy ? { migrateFrom: repository } : {}) } };
}

it("rejects a changed live configuration before bootout or candidate startup", async () => {
  const fixture = await installFixture({ legacy: true, changedLive: true });
  await expect(installDesktop(fixture.options)).rejects.toThrow("no service was changed");
  expect(vi.mocked(execFileSync).mock.calls.some(([command, args]) => command === "/bin/launchctl" && args[0] === "bootout")).toBe(false);
  expect(spawn).not.toHaveBeenCalled();
  await expect(access(fixture.dataRoot)).rejects.toThrow();
});

it.each([false, true])("quarantines candidate data after failed verification (prior installation: %s)", async (existing) => {
  const fixture = await installFixture({ existing, failedStartup: true });
  await expect(installDesktop(fixture.options)).rejects.toThrow("Installation rolled back");
  expect(fixture.kill).toHaveBeenCalledWith("SIGTERM");
  const backups = path.join(fixture.directory, "Library/Application Support/Vibe Canvas Install Backups");
  const backup = path.join(backups, (await readdir(backups))[0]);
  expect(await readFile(path.join(backup, "failed-desktop-data", "documents", "control.json"), "utf8")).toBe("candidate user data");
  expect(await readFile(path.join(backup, "failed-candidate.app", "candidate-marker"), "utf8")).toBe("candidate app");
  expect(JSON.parse(await readFile(path.join(backup, "installation.json"), "utf8")).state).toBe("rolled-back");
  if (existing) {
    expect(await readFile(path.join(fixture.dataRoot, "documents", "control.json"), "utf8")).toBe("previous user data");
    expect(await readFile(path.join(fixture.destination, "previous-marker"), "utf8")).toBe("previous app");
  } else {
    await expect(access(fixture.dataRoot)).rejects.toThrow();
    await expect(access(fixture.destination)).rejects.toThrow();
  }
  expect(await readFile(path.join(fixture.source, "candidate-marker"), "utf8")).toBe("candidate app");
});

it("keeps the candidate library after successful fresh-install verification", async () => {
  const fixture = await installFixture();
  const result = await installDesktop(fixture.options);
  expect(result.dataRoot).toBe(fixture.dataRoot);
  expect(await readFile(path.join(fixture.dataRoot, "documents", "control.json"), "utf8")).toBe("candidate user data");
  expect(JSON.parse(await readFile(path.join(result.backup, "installation.json"), "utf8")).state).toBe("verified");
  expect(fixture.kill).not.toHaveBeenCalled();
});
