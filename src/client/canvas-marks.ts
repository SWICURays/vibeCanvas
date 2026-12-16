import { useCallback, useEffect, useRef, useState } from "react";
import type { CanvasMarkState } from "../shared/canvas-marks.js";
import type { DocumentView, Rect } from "../shared/types.js";
import { request } from "./api.js";
import { subscribeWorkspaceEvents } from "./workspace-events.js";

export interface CanvasMarkBasis {
  documentId: string;
  documentRevision: number;
  version: number;
}

/** Own review I/O separately from document transactions and their undo queue. */
export function useCanvasMarks(document: DocumentView | null) {
  const [state, setState] = useState<CanvasMarkState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const active = useRef(document?.id);
  active.current = document?.id;
  const readSequence = useRef(0);
  const writePending = useRef(false);
  const writeError = useRef<string | null>(null);
  const mounted = useRef(true);
  const current = state?.documentId === document?.id ? state : null;

  const accept = useCallback((next: CanvasMarkState) => {
    if (!mounted.current || next.documentId !== active.current) return;
    setState((previous) => previous?.documentId === next.documentId && previous.version > next.version ? previous : next);
  }, []);

  const refresh = useCallback(async () => {
    const id = active.current;
    if (!id) return;
    const sequence = ++readSequence.current;
    try {
      const next = await request<CanvasMarkState>(`/api/documents/${encodeURIComponent(id)}/marks`);
      if (active.current === id && sequence === readSequence.current) {
        accept(next);
        if (!writeError.current) setError(null);
      }
    } catch (cause) {
      if (mounted.current && active.current === id && sequence === readSequence.current)
        setError(writeError.current ?? (cause instanceof Error ? cause.message : "Could not read canvas marks"));
    } finally {
      if (mounted.current && active.current === id && sequence === readSequence.current) setLoading(false);
    }
  }, [accept]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    ++readSequence.current;
    setState(null);
    writeError.current = null;
    setError(null);
    setLoading(Boolean(document?.id));
    void refresh();
  }, [document?.id, refresh]);

  useEffect(() => {
    const offMark = subscribeWorkspaceEvents("mark", (data) => {
      try { accept(JSON.parse(data) as CanvasMarkState); }
      catch { void refresh(); }
    });
    const offReady = subscribeWorkspaceEvents("ready", () => { void refresh(); });
    const onVisible = () => { if (window.document.visibilityState === "visible") void refresh(); };
    window.addEventListener("focus", onVisible);
    window.document.addEventListener("visibilitychange", onVisible);
    return () => {
      offMark(); offReady();
      window.removeEventListener("focus", onVisible);
      window.document.removeEventListener("visibilitychange", onVisible);
    };
  }, [accept, refresh]);

  const basis = (): CanvasMarkBasis | null => document && current && !loading && !saving
    ? { documentId: document.id, documentRevision: document.revision, version: current.version }
    : null;

  const mutate = async (method: "PUT" | "DELETE", body: object, id: string) => {
    if (writePending.current || active.current !== id) return false;
    writePending.current = true;
    setSaving(true);
    writeError.current = null;
    setError(null);
    try {
      const next = await request<CanvasMarkState>(`/api/documents/${encodeURIComponent(id)}/marks`, { method, body: JSON.stringify(body) });
      accept(next);
      return true;
    } catch (cause) {
      // A timed-out response is uncertain, not proof the mark was never stored.
      // Read back before showing recovery, and never replay a guessed version.
      await refresh();
      if (mounted.current && active.current === id) {
        writeError.current = cause instanceof Error ? cause.message : "Could not confirm the canvas mark";
        setError(writeError.current);
      }
      return false;
    } finally {
      writePending.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  return {
    state: current, error, loading, saving, refresh, basis,
    place: (rect: Rect, capturedBasis = basis()) => capturedBasis
      ? mutate("PUT", { rect, expectedVersion: capturedBasis.version, expectedDocumentRevision: capturedBasis.documentRevision }, capturedBasis.documentId)
      : Promise.resolve(false),
    clear: (markId: string) => current && document
      ? mutate("DELETE", { expectedVersion: current.version, markId }, document.id)
      : Promise.resolve(false),
  };
}

export type CanvasMarksSession = ReturnType<typeof useCanvasMarks>;
