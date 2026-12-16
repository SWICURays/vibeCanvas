import type {
  DocumentView,
  CaptureImport,
  DocumentSummary,
  FigureExportReceipt,
  SceneOperation,
} from "../shared/types.js";
import { ensureDocumentFonts } from "./fonts.js";

export const REQUEST_TIMEOUT_MS = 15_000;

export async function request<T>(
  url: string,
  init?: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(init?.signal?.reason);
  if (init?.signal?.aborted) forwardAbort();
  else init?.signal?.addEventListener("abort", forwardAbort, { once: true });
  const readOnly = !init?.method || ["GET", "HEAD"].includes(init.method.toUpperCase());
  const timeoutError = new Error(
    readOnly
      ? "The local service did not respond in time. Check the connection and retry."
      : "The request timed out and may have completed on the server. Reload to check before retrying the change.",
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(url, {
          cache: "no-store",
          ...init,
          signal: controller.signal,
          headers: { "Content-Type": "application/json", ...init?.headers },
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
        // Workspace previews also carry documents outside the active editor session.
        const view = payload?.scene?.nodes ? payload : payload?.document?.scene?.nodes ? payload.document : undefined;
        if (view) await ensureDocumentFonts(view);
        return payload as T;
      })(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(timeoutError);
          controller.abort(timeoutError);
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    init?.signal?.removeEventListener("abort", forwardAbort);
  }
}

export const api = {
  getFocus: (documentId?: string) => request<{ runtimeId: string; documentId: string; nodeIds: string[]; actor: "ui" | "mcp"; sequence: number } | null>(`/api/focus${documentId ? `?documentId=${encodeURIComponent(documentId)}` : ""}`),
  setFocus: (documentId: string, nodeIds: string[]) => request<{ runtimeId: string; documentId: string; nodeIds: string[]; actor: "ui" | "mcp"; sequence: number }>("/api/focus", { method: "POST", body: JSON.stringify({ documentId, nodeIds, actor: "ui" }) }),
  list: () => request<DocumentSummary[]>("/api/documents"),
  read: (id: string) => request<DocumentView>(`/api/documents/${id}`),
  create: (name: string) =>
    request<DocumentView>("/api/documents", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  apply: (
    id: string,
    operations: SceneOperation[],
    label: string,
    expectedRevision: number,
  ) =>
    request<DocumentView>(`/api/documents/${id}/operations`, {
      method: "POST",
      body: JSON.stringify({ operations, label, expectedRevision }),
    }),
  history: (
    id: string,
    direction: "undo" | "redo",
    expectedRevision: number,
  ) =>
    request<DocumentView>(`/api/documents/${id}/history`, {
      method: "POST",
      body: JSON.stringify({ direction, expectedRevision }),
    }),
  exportFigure: (id: string, frameId: string, widthMm: number) =>
    request<FigureExportReceipt>(`/api/documents/${id}/exports`, {
      method: "POST",
      body: JSON.stringify({ frameId, widthMm }),
    }),
  importCapture: (
    id: string,
    source: CaptureImport,
    node: {
      id: string;
      name: string;
      parentId: string | null;
      x: number;
      y: number;
      width: number;
      height: number;
    },
    expectedRevision: number,
  ) =>
    request<{ document: DocumentView; nodeId?: string }>(
      `/api/documents/${id}/capture-sources/import`,
      {
        method: "POST",
        body: JSON.stringify({ source, node, expectedRevision }),
      },
    ),
};
