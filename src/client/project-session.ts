import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectSummary } from "../shared/projects.js";
import { projectApi } from "./project-api.js";
import { subscribeWorkspaceEvents } from "./workspace-events.js";

export function useProjectCatalog() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++sequence.current;
    try {
      const next = await projectApi.list(true);
      if (read === sequence.current) { setProjects(next); setError(null); }
    } catch (cause) {
      if (read === sequence.current) setError(cause instanceof Error ? cause.message : "Could not load projects");
    } finally {
      if (read === sequence.current) setReady(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const cleanups = ["project", "document", "ready"].map(event => subscribeWorkspaceEvents(event, () => void refresh()));
    return () => { sequence.current++; cleanups.forEach(cleanup => cleanup()); };
  }, [refresh]);
  return { projects, error, loading: !ready, refresh };
}
