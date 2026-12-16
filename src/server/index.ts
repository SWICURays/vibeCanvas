import path from "node:path";
import { createServer } from "node:http";
import express from "express";
import { createHttpApp } from "./http.js";
import { DocumentStore, REPO_ROOT } from "./store.js";

const port = Number(process.env.PORT || 4173);
const store = new DocumentStore();
await store.init();

const runtime = await createHttpApp(store);
const app = runtime.app;
let closeFrontend = async () => undefined;
if (process.env.NODE_ENV === "production") {
  const clientDirectory = process.env.AGENT_CANVAS_CLIENT_DIR ?? path.join(REPO_ROOT, "dist", "client");
  app.use(express.static(clientDirectory));
  app.get("*splat", (_request, response) => {
    response.sendFile(path.join(clientDirectory, "index.html"));
  });
} else {
  const { createServer: createViteServer } = await import("vite");
  const vite = await createViteServer({
    root: REPO_ROOT,
    server: { middlewareMode: true },
    appType: "spa",
  });
  app.use(vite.middlewares);
  closeFrontend = async () => {
    await vite.close();
  };
}

const server = createServer(app);
server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`Vibe Canvas · http://localhost:${port}\n`);
});

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  await runtime.close().catch(() => undefined);
  await closeFrontend().catch(() => undefined);
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
