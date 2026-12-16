import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CaptureImport,
  DocumentView,
  SceneOperation,
} from "../shared/types.js";
import { api } from "./api.js";
import { subscribeWorkspaceEvents } from "./workspace-events.js";

export const FRESHNESS_PROBE_MS = 15_000;

export type ConnectionState = "connecting" | "connected" | "reconnecting";
export type OperationPlan =
  | SceneOperation[]
  | ((current: DocumentView) => SceneOperation[]);

export function useDocumentSession() {
  const [document, setDocument] = useState<DocumentView | null>(null);
  const [status, setStatus] = useState("Loading documents…");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const activeId = useRef<string | null>(null);
  const viewGeneration = useRef(0);
  const cache = useRef(new Map<string, DocumentView>());
  const reads = useRef(new Map<string, number>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(new Map<string, number>());
  const writerRevision = useRef(new Map<string, number>());
  const invalidated = useRef(new Set<string>());
  const failedGeneration = useRef(new Map<string, number>());
  const failures = useRef(new Map<string, string>());
  const mounted = useRef(true);

  const pruneCache = useCallback(() => {
    for (const id of cache.current.keys()) {
      if (id !== activeId.current && !pending.current.has(id))
        cache.current.delete(id);
    }
  }, []);

  const remember = useCallback(
    (next: DocumentView) => {
      const previous = cache.current.get(next.id);
      if (previous && previous.revision > next.revision) return previous;
      cache.current.set(next.id, next);
      pruneCache();
      return next;
    },
    [pruneCache],
  );

  const readDocument = useCallback(
    async (id: string, deferWhileWriting = false) => {
      const sequence = (reads.current.get(id) ?? 0) + 1;
      reads.current.set(id, sequence);
      const generation = viewGeneration.current;
      const next = await api.read(id);
      if (reads.current.get(id) !== sequence) return cache.current.get(id);
      if (deferWhileWriting && pending.current.get(id)) {
        invalidated.current.add(id);
        return cache.current.get(id);
      }
      const current = remember(next);
      if (
        mounted.current &&
        activeId.current === id &&
        generation === viewGeneration.current
      )
        setDocument(current);
      return current;
    },
    [remember],
  );

  const reportFailure = useCallback(
    (id: string | null, cause: unknown, fallback: string) => {
      const message = cause instanceof Error ? cause.message : fallback;
      if (id) failures.current.set(id, message);
      if (mounted.current && activeId.current === id) {
        setError(message);
        setStatus(message);
      }
      return message;
    },
    [],
  );

  const loadDocument = useCallback(
    async (id: string, updateUrl = true) => {
      activeId.current = id;
      if (updateUrl) {
        const url = new URL(location.href);
        url.searchParams.set("document", id);
        window.history.replaceState(null, "", url);
      }
      pruneCache();
      const generation = ++viewGeneration.current;
      setDocument(cache.current.get(id) ?? null);
      setLoading(true);
      setError(null);
      setStatus("Loading document…");
      try {
        const next = await readDocument(id);
        if (mounted.current && generation === viewGeneration.current && next) {
          failures.current.delete(id);
          setStatus(`Saved · revision ${next.revision}`);
        }
      } catch (cause) {
        if (generation === viewGeneration.current)
          reportFailure(id, cause, "Could not load document");
      } finally {
        if (mounted.current && generation === viewGeneration.current)
          setLoading(false);
      }
    },
    [pruneCache, readDocument, reportFailure],
  );

  const refreshDocument = useCallback(
    async (id: string) => {
      if (pending.current.get(id)) {
        invalidated.current.add(id);
        return;
      }
      invalidated.current.delete(id);
      try {
        const next = await readDocument(id, true);
        if (
          mounted.current &&
          activeId.current === id &&
          next &&
          !pending.current.get(id) &&
          !failures.current.has(id)
        )
          setStatus(`Saved · revision ${next.revision}`);
      } catch (cause) {
        if (!failures.current.has(id))
          reportFailure(id, cause, "Could not refresh document");
      }
    },
    [readDocument, reportFailure],
  );

  const retry = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.list();
      const id = activeId.current ?? list[0]?.id;
      if (id) await loadDocument(id);
      else {
        setError(null);
        setStatus("Create a document to begin");
      }
    } catch (cause) {
      reportFailure(activeId.current, cause, "Could not load documents");
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [loadDocument, reportFailure]);

  useEffect(() => {
    mounted.current = true;
    void (async () => {
      try {
        const list = await api.list();
        if (!mounted.current || activeId.current) return;
        const requested = new URLSearchParams(location.search).get("document");
        const id =
          list.find((item) => item.id === requested)?.id ?? list[0]?.id;
        if (id) await loadDocument(id, false);
        else {
          setLoading(false);
          setStatus("Create a document to begin");
        }
      } catch (cause) {
        reportFailure(activeId.current, cause, "Could not load documents");
        if (mounted.current) setLoading(false);
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, [loadDocument, reportFailure]);

  useEffect(() => {
    setConnection("connecting");
    let timer: number | undefined;
    let needsCurrent = false;
    let running = false;
    let rerun = false;
    let disposed = false;
    const reconcile = async () => {
      if (running) {
        rerun = true;
        return;
      }
      running = true;
      const forceCurrent = needsCurrent;
      needsCurrent = false;
      const id = activeId.current;
      try {
        const list = await api.list();
        if (disposed || activeId.current !== id) return;
        const knownRevision = cache.current.get(id ?? "")?.revision;
        const latest = list.find((item) => item.id === id);
        if (id && (forceCurrent || knownRevision === undefined || (latest && latest.revision > knownRevision)))
          await refreshDocument(id);
      } catch (cause) {
        if (!disposed && !failures.current.has(id ?? ""))
          reportFailure(id, cause, "Could not refresh documents");
      } finally {
        running = false;
        if (rerun && !disposed) {
          rerun = false;
          refresh(false);
        }
      }
    };
    const refresh = (current: boolean) => {
      needsCurrent ||= current;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void reconcile(), 35);
    };
    const unsubscribeDocument = subscribeWorkspaceEvents("document", (data) => {
      let changedId: string | undefined;
      try {
        changedId = JSON.parse(data).id;
      } catch {
        /* Unknown event: refresh current state. */
      }
      refresh(!changedId || changedId === activeId.current);
    });
    const unsubscribeReady = subscribeWorkspaceEvents("ready", () => {
      setConnection("connected");
      refresh(true);
    });
    const unsubscribeError = subscribeWorkspaceEvents("error", () => {
      setConnection("reconnecting");
      if (!failures.current.has(activeId.current ?? ""))
        setStatus("Connection lost · reconnecting…");
    });
    const reactivate = () => {
      if (window.document.visibilityState !== "hidden") refresh(true);
    };
    const probe = window.setInterval(() => {
      if (window.document.visibilityState !== "hidden") refresh(false);
    }, FRESHNESS_PROBE_MS);
    window.addEventListener("focus", reactivate);
    window.addEventListener("online", reactivate);
    window.document.addEventListener("visibilitychange", reactivate);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.clearInterval(probe);
      window.removeEventListener("focus", reactivate);
      window.removeEventListener("online", reactivate);
      window.document.removeEventListener("visibilitychange", reactivate);
      unsubscribeDocument();
      unsubscribeReady();
      unsubscribeError();
    };
  }, [refreshDocument, reportFailure]);

  // Queue human intents; only an acknowledged response supplies the next
  // revision. A conflict invalidates queued plans instead of blindly retrying.
  const mutate = useCallback(
    <T>(
      basis: DocumentView,
      label: string,
      run: (
        current: DocumentView,
      ) => Promise<{ document: DocumentView; value: T }>,
      failed: T,
    ): Promise<T> => {
      const id = basis.id;
      if (activeId.current !== id) return Promise.resolve(failed);
      const generation = failedGeneration.current.get(id) ?? 0;
      if (!pending.current.has(id))
        writerRevision.current.set(id, basis.revision);
      pending.current.set(id, (pending.current.get(id) ?? 0) + 1);
      failures.current.delete(id);
      setError(null);
      setIsSaving(true);
      setStatus(`${label}…`);
      const task = queue.current.then(async () => {
        try {
          if ((failedGeneration.current.get(id) ?? 0) !== generation)
            return failed;
          const current = cache.current.get(id);
          if (!current) throw new Error("Reload the document before editing");
          if (current.revision !== writerRevision.current.get(id)) {
            throw new Error(
              "The document changed while edits were queued. Review the latest version and retry the unsaved edit.",
            );
          }
          const result = await run(current);
          if (result.document.id !== id)
            throw new Error(
              "The edit returned a different document. Reload before continuing.",
            );
          writerRevision.current.set(id, result.document.revision);
          const next = remember(result.document);
          if (mounted.current && activeId.current === id) {
            setDocument(next);
            setStatus(
              (pending.current.get(id) ?? 0) > 1
                ? "Saving queued changes…"
                : `Saved · revision ${next.revision}`,
            );
          }
          return result.value;
        } catch (cause) {
          failedGeneration.current.set(id, generation + 1);
          await readDocument(id).catch(() => undefined);
          reportFailure(id, cause, `${label} failed`);
          return failed;
        } finally {
          const count = (pending.current.get(id) ?? 1) - 1;
          if (count) pending.current.set(id, count);
          else {
            pending.current.delete(id);
            writerRevision.current.delete(id);
          }
          pruneCache();
          if (mounted.current) setIsSaving(pending.current.size > 0);
          if (!count && invalidated.current.has(id)) await refreshDocument(id);
        }
      });
      queue.current = task;
      return task;
    },
    [pruneCache, readDocument, refreshDocument, remember, reportFailure],
  );

  const runDocumentCommand = useCallback(
    async <T>(
      label: string,
      run: (
        current: DocumentView,
      ) => Promise<{ document: DocumentView; value: T }>,
    ): Promise<T | null> => {
      if (!document) return null;
      return mutate<T | null>(document, label, run, null);
    },
    [document, mutate],
  );

  const apply = useCallback(
    async (plan: OperationPlan, label: string) => {
      if (!document || (Array.isArray(plan) && !plan.length)) return false;
      return mutate(
        document,
        label,
        async (current) => {
          const operations = typeof plan === "function" ? plan(current) : plan;
          if (!operations.length) return { document: current, value: true };
          const next = await api.apply(
            current.id,
            operations,
            label,
            current.revision,
          );
          return { document: next, value: true };
        },
        false,
      );
    },
    [document, mutate],
  );

  const history = useCallback(
    async (direction: "undo" | "redo") => {
      if (!document) return false;
      return mutate(
        document,
        direction === "undo" ? "Undo" : "Redo",
        async (current) => {
          const next = await api.history(
            current.id,
            direction,
            current.revision,
          );
          return { document: next, value: true };
        },
        false,
      );
    },
    [document, mutate],
  );

  const exportFigure = useCallback(
    async (frameId: string, widthMm: number) => {
      if (!document) return null;
      const id = document.id;
      setStatus(`Exporting at ${widthMm} mm…`);
      try {
        const result = await api.exportFigure(id, frameId, widthMm);
        if (mounted.current && activeId.current === id)
          setStatus(
            `Exported ${result.widthMm} × ${Math.round(result.heightMm * 10) / 10} mm`,
          );
        return result;
      } catch (cause) {
        reportFailure(id, cause, "Export failed");
        return null;
      }
    },
    [document, reportFailure],
  );

  const importCapture = useCallback(
    async (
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
    ) => {
      if (!document) return null;
      return mutate(
        document,
        `Importing ${source.name}`,
        async (current) => {
          const result = await api.importCapture(
            current.id,
            source,
            node,
            current.revision,
          );
          return { document: result.document, value: result };
        },
        null,
      );
    },
    [document, mutate],
  );

  return {
    document,
    status,
    error,
    loading,
    isSaving,
    connection,
    loadDocument,
    retry,
    apply,
    history,
    exportFigure,
    importCapture,
    runDocumentCommand,
    showStatus: setStatus,
  };
}
