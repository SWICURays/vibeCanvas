import { execFile } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);

export const SERVICE_LABEL = "io.vibe.canvas";
export const SERVICE_PORT = 4173;
export const REPOSITORY_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const HEALTH_URL = `http://127.0.0.1:${SERVICE_PORT}/api/health`;

const userId = typeof process.getuid === "function" ? process.getuid() : undefined;
const launchDomain = userId === undefined ? undefined : `gui/${userId}`;
const serviceTarget = launchDomain ? `${launchDomain}/${SERVICE_LABEL}` : undefined;
const launchAgentsDirectory = path.join(os.homedir(), "Library", "LaunchAgents");
const launchAgentPath = path.join(
  launchAgentsDirectory,
  `${SERVICE_LABEL}.plist`,
);

export function xmlEscape(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildLaunchAgent({
  repositoryRoot = REPOSITORY_ROOT,
  nodePath = process.execPath,
} = {}) {
  const loaderUrl = pathToFileURL(
    path.join(repositoryRoot, "node_modules", "tsx", "dist", "loader.mjs"),
  ).href;
  const entryPath = path.join(repositoryRoot, "src", "server", "index.ts");
  const logsDirectory = path.join(repositoryRoot, ".agent-canvas", "logs");
  const values = {
    repositoryRoot: xmlEscape(repositoryRoot),
    nodePath: xmlEscape(nodePath),
    loaderUrl: xmlEscape(loaderUrl),
    entryPath: xmlEscape(entryPath),
    stdoutPath: xmlEscape(path.join(logsDirectory, "service.stdout.log")),
    stderrPath: xmlEscape(path.join(logsDirectory, "service.stderr.log")),
  };

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${values.nodePath}</string>
    <string>--import</string>
    <string>${values.loaderUrl}</string>
    <string>${values.entryPath}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${values.repositoryRoot}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NODE_ENV</key>
    <string>production</string>
    <key>PORT</key>
    <string>${SERVICE_PORT}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${values.stdoutPath}</string>
  <key>StandardErrorPath</key>
  <string>${values.stderrPath}</string>
</dict>
</plist>
`;
}

async function runLaunchctl(arguments_, { allowFailure = false } = {}) {
  if (!launchDomain || !serviceTarget) {
    throw new Error("A macOS GUI user session is required");
  }
  try {
    return await execFileAsync("/bin/launchctl", arguments_, {
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    if (allowFailure) return undefined;
    const detail =
      error && typeof error === "object" && "stderr" in error
        ? String(error.stderr).trim()
        : "";
    throw new Error(
      `launchctl ${arguments_.join(" ")} failed${detail ? `: ${detail}` : ""}`,
    );
  }
}

async function isServiceLoaded() {
  return Boolean(
    await runLaunchctl(["print", serviceTarget], { allowFailure: true }),
  );
}

async function getHealth() {
  try {
    const response = await fetch(HEALTH_URL, {
      signal: AbortSignal.timeout(1_000),
    });
    if (!response.ok) return undefined;
    const body = await response.json();
    if (body?.ok !== true || body?.service !== "agent-canvas") return undefined;
    return body;
  } catch {
    return undefined;
  }
}

async function waitForHealth() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const health = await getHealth();
    if (health) return health;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return undefined;
}

async function waitForShutdown() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const [loaded, health] = await Promise.all([
      isServiceLoaded(),
      getHealth(),
    ]);
    if (!loaded && !health) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out while stopping ${SERVICE_LABEL}`);
}

async function bootstrapService() {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await runLaunchctl(["bootstrap", launchDomain, launchAgentPath]);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }
  throw lastError;
}

async function preflight() {
  if (process.platform !== "darwin") {
    throw new Error("The local service installer currently supports macOS launchd");
  }
  await Promise.all([
    access(path.join(REPOSITORY_ROOT, "dist", "client", "index.html")),
    access(path.join(REPOSITORY_ROOT, "node_modules", "tsx", "dist", "loader.mjs")),
    access(path.join(REPOSITORY_ROOT, "src", "server", "index.ts")),
  ]).catch(() => {
    throw new Error("Missing build or dependencies; run npm install and npm run build");
  });
}

async function diagnosticTail() {
  const stderrPath = path.join(
    REPOSITORY_ROOT,
    ".agent-canvas",
    "logs",
    "service.stderr.log",
  );
  const content = await readFile(stderrPath, "utf8").catch(() => "");
  return content.trim().split("\n").slice(-20).join("\n");
}

export async function installService() {
  await preflight();
  const wasLoaded = await isServiceLoaded();
  const existingHealth = await getHealth();
  if (!wasLoaded && existingHealth) {
    throw new Error(
      `A manually started Vibe Canvas already owns port ${SERVICE_PORT}; stop it before installing the persistent service`,
    );
  }

  const logsDirectory = path.join(REPOSITORY_ROOT, ".agent-canvas", "logs");
  await Promise.all([
    mkdir(launchAgentsDirectory, { recursive: true }),
    mkdir(logsDirectory, { recursive: true }),
  ]);
  await runLaunchctl(["bootout", serviceTarget], { allowFailure: true });
  await waitForShutdown();

  const temporaryPath = `${launchAgentPath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, buildLaunchAgent(), "utf8");
  await chmod(temporaryPath, 0o644);
  await rename(temporaryPath, launchAgentPath);

  await bootstrapService();
  await runLaunchctl(["kickstart", "-k", serviceTarget]);
  const health = await waitForHealth();
  if (!health) {
    const detail = await diagnosticTail();
    throw new Error(
      `Vibe Canvas service did not become healthy${detail ? `:\n${detail}` : ""}`,
    );
  }
  process.stdout.write(
    `Vibe Canvas service installed · ${HEALTH_URL} · schema ${health.schemaVersion}\n`,
  );
}

export async function serviceStatus() {
  const [loaded, health] = await Promise.all([
    isServiceLoaded(),
    getHealth(),
  ]);
  process.stdout.write(
    `${JSON.stringify(
      {
        label: SERVICE_LABEL,
        loaded,
        healthy: Boolean(health),
        url: `http://127.0.0.1:${SERVICE_PORT}`,
        schemaVersion: health?.schemaVersion,
      },
      null,
      2,
    )}\n`,
  );
  if (!loaded || !health) process.exitCode = 1;
}

export async function uninstallService() {
  await runLaunchctl(["bootout", serviceTarget], { allowFailure: true });
  await rm(launchAgentPath, { force: true });
  process.stdout.write(
    `Removed ${SERVICE_LABEL}; npm run service:install can recreate it\n`,
  );
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : "";
if (invokedPath === import.meta.url) {
  const command = process.argv[2];
  const actions = {
    install: installService,
    status: serviceStatus,
    uninstall: uninstallService,
  };
  const action = actions[command];
  if (!action) {
    process.stderr.write(
      "Usage: node scripts/local-service.mjs <install|status|uninstall>\n",
    );
    process.exitCode = 1;
  } else {
    action().catch((error) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
  }
}
