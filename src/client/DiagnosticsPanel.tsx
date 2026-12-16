import { useEffect, useState } from "react";
import { request } from "./api.js";

export function DiagnosticsPanel() {
  const [health, setHealth] = useState<{
    buildId: string;
    runtime: string;
    schemaVersion: number;
  } | null>(null);
  const [desktop, setDesktop] = useState<Awaited<
    ReturnType<NonNullable<Window["vibeDesktop"]>["info"]>
  > | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const load = async () => {
    setError("");
    try {
      setHealth(await request("/api/health"));
      if (window.vibeDesktop) setDesktop(await window.vibeDesktop.info());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  useEffect(() => {
    void load();
  }, []);
  const endpoint = `${desktop?.origin ?? location.origin}/mcp`;
  return (
    <aside className="workspace-panel">
      <h2>Local connection</h2>
      <p>Your canvas and agent connect to the same engine on this Mac.</p>
      {error && (
        <div className="workspace-error" role="alert">
          {error}
        </div>
      )}
      <h3>{health ? "MCP ready" : "Checking engine…"}</h3>
      <label>
        MCP endpoint
        <input readOnly value={endpoint} />
      </label>
      <button
        onClick={() =>
          void navigator.clipboard
            .writeText(endpoint)
            .then(() => setCopied(true))
            .catch((cause) => setError(cause.message))
        }
      >
        {copied ? "Copied" : "Copy endpoint"}
      </button>
      <h3>Runtime</h3>
      <p>
        {health?.runtime ?? "Unavailable"} · scene schema{" "}
        {health?.schemaVersion ?? "unknown"}
      </p>
      <p className="source-path">Build {health?.buildId ?? "unknown"}</p>
      {desktop && (
        <>
          <h3>Local data folder</h3>
          <p className="source-path">{desktop.dataRoot}</p>
          <p>
            Documents and backups live outside the app and survive app updates.
            Closing this window keeps MCP running. Quit Vibe Canvas to stop it.
          </p>
        </>
      )}
      <h3>Connect your agent</h3>
      <p>
        Enable the vibe-canvas plugin/skill and its local HTTP MCP server. The
        app must be running. No cloud account is required.
      </p>
      <pre className="connection-example">
        {JSON.stringify(
          { mcpServers: { "vibe-canvas": { type: "http", url: endpoint } } },
          null,
          2,
        )}
      </pre>
      <button onClick={() => void load()}>Refresh diagnostics</button>
    </aside>
  );
}
