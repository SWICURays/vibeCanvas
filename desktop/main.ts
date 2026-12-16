import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  shell,
  Tray,
  utilityProcess,
  type UtilityProcess,
} from "electron";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { FigureSource } from "../src/shared/types.js";
import type { SourceCheckReceipt } from "../src/shared/source-check.js";
import { MAX_CANVAS_BUNDLE_BYTES } from "../src/shared/workspace.js";

app.setName("Vibe Canvas");
app.setPath(
  "userData",
  process.env.VIBE_CANVAS_USER_DATA
    ? path.resolve(process.env.VIBE_CANVAS_USER_DATA)
    : path.join(app.getPath("appData"), "Vibe Canvas"),
);
const port = Number(process.env.VIBE_CANVAS_PORT ?? 4173);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("Invalid Vibe Canvas port");
const origin = `http://127.0.0.1:${port}`;
let window: BrowserWindow | null = null;
let service: UtilityProcess | undefined;
let tray: Tray | undefined;
let quitting = false;
let serviceReady = false;
let pendingFile: string | undefined;
let buildId = "development";
const dataRoot = app.getPath("userData");

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", (_event, argv) => {
    const file = argv.find((arg) => arg.endsWith(".vibecanvas"));
    if (file) pendingFile = path.resolve(file);
    void showCanvas();
  });
  app.on("open-file", (event, file) => {
    event.preventDefault();
    pendingFile = file;
    if (serviceReady) void showCanvas();
  });
  app.on("activate", () => {
    if (serviceReady) void showCanvas();
  });
  // Closing a document window is not a request to stop the shared MCP service.
  app.on("window-all-closed", () => undefined);
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    void quitCanvas();
  });
  process.on("SIGTERM", () => void quitCanvas());
  process.on("SIGINT", () => void quitCanvas());
  void app.whenReady().then(start).catch(showStartupError);
}

async function log(message: string) {
  await appendFile(
    path.join(dataRoot, "logs", "desktop.log"),
    `${new Date().toISOString()} ${message}\n`,
  ).catch(() => undefined);
}

async function health() {
  try {
    const result = await fetch(`${origin}/api/health`, {
      signal: AbortSignal.timeout(800),
    });
    return result.ok
      ? ((await result.json()) as {
          service?: string;
          buildId?: string;
          runtime?: string;
        })
      : null;
  } catch {
    return null;
  }
}

async function start() {
  await mkdir(path.join(dataRoot, "logs"), { recursive: true });
  buildId = JSON.parse(
    await readFile(
      path.join(app.getAppPath(), "dist", "build-info.json"),
      "utf8",
    ),
  ).sourceCommit;
  if (await health())
    throw new Error(
      `Another service is using ${origin}. Quit that Canvas service before opening this app. Your documents have not been changed. For an existing checkout installation, use the documented desktop migration command.`,
    );

  service = utilityProcess.fork(
    path.join(app.getAppPath(), "dist", "server", "index.mjs"),
    [],
    {
      serviceName: "Vibe Canvas Engine",
      stdio: "pipe",
      env: {
        ...process.env,
        NODE_ENV: "production",
        PORT: String(port),
        AGENT_CANVAS_ORIGIN: origin,
        AGENT_CANVAS_DATA_DIR: path.join(dataRoot, "documents"),
        AGENT_CANVAS_EXPORT_DIR: path.join(dataRoot, "exports"),
        AGENT_CANVAS_CLIENT_DIR: path.join(app.getAppPath(), "dist", "client"),
        VIBE_CANVAS_BUILD_ID: buildId,
        VIBE_CANVAS_DESKTOP: "1",
      },
    },
  );
  service.stdout?.on("data", (chunk) => void log(String(chunk).trim()));
  service.stderr?.on("data", (chunk) => void log(String(chunk).trim()));
  service.on("exit", (code) => {
    serviceReady = false;
    if (!quitting) {
      void log(`Engine exited: ${code}`);
      void dialog
        .showMessageBox({
          type: "error",
          title: "Canvas engine stopped",
          message: "The local document engine stopped.",
          detail:
            "Your saved documents remain on disk. Restart Vibe Canvas to reconnect; unsaved actions were not reported as saved.",
          buttons: ["Restart Canvas", "Quit"],
        })
        .then(({ response }) => {
          if (response === 0) app.relaunch();
          void quitCanvas();
        });
    }
  });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (quitting) return;
    const status = await health();
    if (
      status?.service === "agent-canvas" &&
      status.buildId === buildId &&
      status.runtime === "desktop"
    ) {
      serviceReady = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (quitting) return;
  if (!serviceReady)
    throw new Error(
      "Canvas could not start its local document engine. See desktop.log in the app's data folder.",
    );
  installMenu();
  installBridge();
  nativeTheme.on("updated", () => {
    if (window && !window.isDestroyed()) {
      window.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#111719" : "#F5F7F5");
    }
  });
  const icon = nativeImage.createFromPath(
    path.join(app.getAppPath(), "dist", "desktop", "tray.png"),
  );
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip("Vibe Canvas · local MCP ready");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Vibe Canvas", click: () => void showCanvas() },
      { label: "MCP ready · local files", enabled: false },
      { type: "separator" },
      {
        label: "Quit Vibe Canvas and stop MCP",
        click: () => void quitCanvas(),
      },
    ]),
  );
  await showCanvas();
}

async function showCanvas() {
  if (!serviceReady) return;
  if (window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  } else {
    window = new BrowserWindow({
      width: 1440,
      height: 940,
      minWidth: 880,
      minHeight: 620,
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#111719" : "#F5F7F5",
      title: "Vibe Canvas",
      show: false,
      webPreferences: {
        preload: path.join(app.getAppPath(), "dist", "desktop", "preload.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    const ownWindow = window;
    ownWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    ownWindow.webContents.on("will-navigate", (event, url) => {
      if (new URL(url).origin !== origin) event.preventDefault();
    });
    ownWindow.webContents.session.setPermissionRequestHandler(
      (contents, permission, callback) =>
        callback(
          contents === ownWindow.webContents &&
            permission === "clipboard-sanitized-write",
        ),
    );
    ownWindow.webContents.session.webRequest.onHeadersReceived(
      (details, callback) =>
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            "Content-Security-Policy": [
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-src 'none'",
            ],
          },
        }),
    );
    ownWindow.on("closed", () => {
      if (window === ownWindow) window = null;
    });
    try {
      await ownWindow.loadURL(origin);
      if (!quitting && !ownWindow.isDestroyed()) ownWindow.show();
    } catch (error) {
      // Quit can intentionally close the engine while the first page is loading.
      // That cancellation must never open a startup-error modal during shutdown.
      if (!quitting) throw error;
    }
  }
  if (pendingFile) {
    const file = pendingFile;
    pendingFile = undefined;
    await importBundle(file);
  }
}

function command(name: string) {
  window?.webContents.send("canvas:command", name);
}

function installMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Vibe Canvas",
        submenu: [
          {
            label: "About Vibe Canvas",
            click: () =>
              void dialog.showMessageBox({
                title: "Vibe Canvas",
                message: `Vibe Canvas ${app.getVersion()}`,
                detail: `A local, MCP-first visual workspace.\nBuild ${buildId.slice(0, 12)}\nMCP: ${origin}/mcp\n\nInstall a newer app bundle to update; your library is stored separately.`,
              }),
          },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          {
            label: "Quit Vibe Canvas and stop MCP",
            accelerator: "CmdOrCtrl+Q",
            click: () => void quitCanvas(),
          },
        ],
      },
      {
        label: "File",
        submenu: [
          {
            label: "Project Home",
            accelerator: "CmdOrCtrl+Shift+H",
            click: () => command("home"),
          },
          {
            label: "New Project",
            accelerator: "CmdOrCtrl+N",
            click: () => command("new-document"),
          },
          {
            label: "Open Canvas File…",
            accelerator: "CmdOrCtrl+O",
            click: () => void chooseBundle(),
          },
          {
            label: "Save Portable Copy…",
            accelerator: "CmdOrCtrl+Shift+S",
            click: () => command("save-bundle"),
          },
          { type: "separator" },
          { role: "close" },
        ],
      },
      {
        label: "Edit",
        submenu: [
          {
            label: "Undo",
            accelerator: "CmdOrCtrl+Z",
            click: () => command("undo"),
          },
          {
            label: "Redo",
            accelerator: "CmdOrCtrl+Shift+Z",
            click: () => command("redo"),
          },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      {
        label: "View",
        submenu: [
          {
            label: "Find / Commands",
            accelerator: "CmdOrCtrl+K",
            click: () => command("search"),
          },
          {
            label: "Fit Canvas",
            accelerator: "CmdOrCtrl+0",
            click: () => command("fit-all"),
          },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      { role: "windowMenu" },
      {
        label: "Help",
        submenu: [
          {
            label: "Show Local Data Folder",
            click: () => void shell.openPath(dataRoot),
          },
          { label: "Show Diagnostics", click: () => command("diagnostics") },
        ],
      },
    ]),
  );
}

function trustedSender(event: Electron.IpcMainInvokeEvent) {
  if (
    !window ||
    event.sender !== window.webContents ||
    !event.senderFrame ||
    new URL(event.senderFrame.url).origin !== origin
  )
    throw new Error("Untrusted desktop request");
}

function installBridge() {
  ipcMain.handle("canvas:info", (event) => {
    trustedSender(event);
    return {
      version: app.getVersion(),
      buildId,
      dataRoot,
      origin,
      packaged: app.isPackaged,
    };
  });
  ipcMain.handle("canvas:open-bundle", async (event) => {
    trustedSender(event);
    await chooseBundle();
  });
  ipcMain.handle(
    "canvas:check-source-files",
    async (
      event,
      documentId: unknown,
      sourceId: unknown,
    ): Promise<SourceCheckReceipt | null> => {
      trustedSender(event);
      for (const value of [documentId, sourceId])
        if (
          typeof value !== "string" ||
          !/^[a-zA-Z0-9_.:-]{1,160}$/.test(value)
        )
          throw new Error("Invalid source identity");
      const response = await fetch(
        `${origin}/api/documents/${encodeURIComponent(String(documentId))}`,
      );
      if (!response.ok) throw new Error("The source document is unavailable");
      const document = await response.json();
      const source = document.scene.figureSources[String(sourceId)] as
        | FigureSource
        | undefined;
      if (!source) throw new Error("The scientific source is unavailable");
      // Imported paths are metadata, never ambient filesystem read authority.
      // Only files explicitly chosen in this native dialog may be hashed.
      const selection = await dialog.showOpenDialog(window!, {
        title: "Check Scientific Source Files",
        message:
          "Select the source script and any declared input files. Canvas compares hashes only; it does not run your analysis.",
        properties: ["openFile", "multiSelections"],
      });
      if (selection.canceled) return null;
      if (selection.filePaths.length > 100)
        throw new Error("Choose at most 100 files per check");
      const declarations = [
        { path: source.sourcePath, sha256: source.sourceHash },
        ...source.inputFiles,
      ];
      const checks: SourceCheckReceipt["files"] = [];
      const { stat } = await import("node:fs/promises");
      for (const declared of declarations) {
        const exact = selection.filePaths.find(
          (candidate) => candidate === declared.path,
        );
        const candidates = selection.filePaths.filter(
          (candidate) =>
            path.basename(candidate) === path.basename(declared.path),
        );
        const selectedPath =
          exact ?? (candidates.length === 1 ? candidates[0] : undefined);
        if (!selectedPath) {
          checks.push({
            declaredPath: declared.path,
            expectedSha256: declared.sha256,
            status: "not-selected",
          });
          continue;
        }
        const metadata = await stat(selectedPath);
        if (!metadata.isFile() || metadata.size > 2 * 1024 ** 3)
          throw new Error(
            "A selected source is not a regular file or exceeds the 2 GB hash-check limit",
          );
        const digest = createHash("sha256");
        for await (const chunk of createReadStream(selectedPath))
          digest.update(chunk);
        const actualSha256 = digest.digest("hex");
        checks.push({
          declaredPath: declared.path,
          expectedSha256: declared.sha256,
          selectedPath,
          actualSha256,
          status: actualSha256 === declared.sha256 ? "unchanged" : "changed",
        });
      }
      return {
        sourceId: String(sourceId),
        checkedAt: new Date().toISOString(),
        files: checks,
      };
    },
  );
  ipcMain.handle("canvas:save-bundle", async (event, documentId: unknown) => {
    trustedSender(event);
    if (typeof documentId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(documentId))
      throw new Error("Invalid document identity");
    const response = await fetch(
      `${origin}/api/documents/${documentId}/project-bundle`,
    );
    if (!response.ok)
      throw new Error("Could not prepare the portable document");
    const bytes = Buffer.from(await response.arrayBuffer());
    const target = await dialog.showSaveDialog(window!, {
      title: "Save Portable Project Copy",
      defaultPath: "Untitled.vibecanvas",
      filters: [{ name: "Vibe Canvas document", extensions: ["vibecanvas"] }],
    });
    if (!target.canceled && target.filePath) {
      const { writeFile, rename, rm } = await import("node:fs/promises");
      const temporary = `${target.filePath}.${crypto.randomUUID()}.tmp`;
      try {
        await writeFile(temporary, bytes, { flag: "wx" });
        await rename(temporary, target.filePath);
      } finally {
        await rm(temporary, { force: true });
      }
      return target.filePath;
    }
    return null;
  });
}

async function chooseBundle() {
  const result = await dialog.showOpenDialog({
    title: "Open Canvas File",
    properties: ["openFile"],
    filters: [{ name: "Vibe Canvas document", extensions: ["vibecanvas"] }],
  });
  if (!result.canceled && result.filePaths[0])
    await importBundle(result.filePaths[0]);
}

async function importBundle(file: string) {
  try {
    const { stat } = await import("node:fs/promises");
    if ((await stat(file)).size > MAX_CANVAS_BUNDLE_BYTES)
      throw new Error("This Canvas bundle exceeds the 128 MB limit");
    const content: unknown = JSON.parse(await readFile(file, "utf8"));
    const response = await fetch(`${origin}/api/documents/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bundle: content }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Canvas import failed");
    window?.webContents.send(
      "canvas:document",
      result.id ?? result.document?.id,
    );
  } catch (error) {
    await dialog.showMessageBox({
      type: "error",
      message: "Could not open this Canvas file",
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}

async function showStartupError(error: unknown) {
  if (quitting) return;
  await log(
    `Startup failure: ${error instanceof Error ? error.message : String(error)}`,
  );
  await dialog.showMessageBox({
    type: "error",
    title: "Vibe Canvas could not start",
    message: "The local workspace could not open.",
    detail: error instanceof Error ? error.message : String(error),
    buttons: ["Quit"],
  });
  await quitCanvas();
}

async function quitCanvas() {
  if (quitting) return;
  quitting = true;
  await log("Quit requested; stopping the owned engine");
  tray?.destroy();
  if (service?.pid) {
    const child = service;
    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.kill();
      setTimeout(resolve, 5000).unref();
    });
  }
  await log("Engine stopped; quitting application");
  app.quit();
}
