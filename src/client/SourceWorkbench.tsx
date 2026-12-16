import { useEffect, useRef, useState } from "react";
import { FileCheck2, RefreshCw } from "lucide-react";
import type { useEditorSession } from "./editor-session.js";
import type { DocumentView } from "../shared/types.js";
import type { SourceCheckReceipt } from "../shared/source-check.js";
import { request } from "./api.js";

export function SourceWorkbench({
  session,
  onReview,
}: {
  session: ReturnType<typeof useEditorSession>;
  onReview: () => void;
}) {
  const document = session.document!;
  const sources = Object.values(document.scene.figureSources);
  const [sourceId, setSourceId] = useState(sources[0]?.id ?? "");
  const [receipt, setReceipt] = useState<SourceCheckReceipt | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const bundleInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const source = document.scene.figureSources[sourceId];
  const identity = JSON.stringify([
    document.id,
    sourceId,
    source?.sourceHash,
    source?.inputFiles,
  ]);
  const scope = useRef({ identity, generation: 0, mounted: true });
  if (scope.current.identity !== identity) {
    scope.current.identity = identity;
    scope.current.generation += 1;
  }
  useEffect(() => {
    scope.current.mounted = true;
    return () => {
      scope.current.mounted = false;
    };
  }, []);
  useEffect(() => {
    const selectedSource =
      document.scene.nodes[session.selected[0]]?.figureSourceId;
    if (selectedSource) setSourceId(selectedSource);
  }, [session.selected[0], document.id]);
  useEffect(() => {
    if (!document.scene.figureSources[sourceId])
      setSourceId(sources[0]?.id ?? "");
  }, [document.id, document.revision]);
  useEffect(() => {
    setReceipt(null);
    setError("");
    setBusy(false);
  }, [identity]);
  const run = async (action: (isCurrent: () => boolean) => Promise<void>) => {
    const generation = scope.current.generation;
    const isCurrent = () =>
      scope.current.mounted && scope.current.generation === generation;
    setBusy(true);
    setError("");
    try {
      await action(isCurrent);
    } catch (cause) {
      if (isCurrent())
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (isCurrent()) setBusy(false);
    }
  };
  return (
    <aside className="workspace-panel">
      <h2>Scientific sources</h2>
      <p>
        MATLAB and R own the analysis. Canvas owns composition, comparison and
        annotations.
      </p>
      {!sources.length ? (
        <div className="workspace-empty">
          <FileCheck2 size={28} />
          <h2>No scientific panels yet</h2>
          <p>
            Use the MATLAB or R adapter to send an existing figure with its
            provenance.
          </p>
        </div>
      ) : (
        <>
          <label>
            Figure source
            <select
              value={sourceId}
              onChange={(event) => setSourceId(event.target.value)}
            >
              {sources.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          {source && (
            <>
              <h3>{source.name}</h3>
              <p>
                {source.runtime.name} {source.runtime.version} · imported{" "}
                {new Date(source.updatedAt).toLocaleString()}
              </p>
              <p className="source-path">{source.sourcePath}</p>
              <p>
                Script SHA-256 <code>{source.sourceHash.slice(0, 20)}…</code>
              </p>
              <p>
                Render SHA-256 <code>{source.render.sha256.slice(0, 20)}…</code>
              </p>
              <div className="workspace-row">
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(async (isCurrent) => {
                      if (window.vibeDesktop) {
                        const checked =
                          await window.vibeDesktop.checkSourceFiles(
                            document.id,
                            source.id,
                          );
                        if (isCurrent()) setReceipt(checked);
                      } else filesInput.current?.click();
                    })
                  }
                >
                  <FileCheck2 size={13} /> Check local files
                </button>
              </div>
              <p>
                Only files you select are inspected. A check compares hashes; it
                never executes code.
              </p>
              {receipt && (
                <section className="workspace-item">
                  <strong>
                    Checked {new Date(receipt.checkedAt).toLocaleTimeString()}
                  </strong>
                  {receipt.files.map((file, index) => (
                    <p className={`source-check ${file.status}`} key={index}>
                      <strong>
                        {file.status === "unchanged"
                          ? "Unchanged"
                          : file.status === "changed"
                            ? "Changed since import"
                            : "Not selected"}
                      </strong>
                      <br />
                      {file.declaredPath}
                    </p>
                  ))}
                </section>
              )}
              <h3>Refresh without losing composition</h3>
              <p>
                Re-render in {source.language === "matlab" ? "MATLAB" : "R"},
                then select the new figure bundle. Canvas creates a before/after
                proposal and preserves every panel’s placement.
              </p>
              {source.rerenderCommand && (
                <>
                  <textarea
                    aria-label="Declared rerender command"
                    readOnly
                    value={source.rerenderCommand}
                  />
                  <button
                    onClick={() =>
                      void run(async () => {
                        await navigator.clipboard.writeText(
                          source.rerenderCommand!,
                        );
                      })
                    }
                  >
                    Copy declared command
                  </button>
                </>
              )}
              <div className="workspace-row">
                <button
                  className="primary-action"
                  disabled={busy || session.isSaving}
                  onClick={() => bundleInput.current?.click()}
                >
                  <RefreshCw size={13} /> Propose source refresh
                </button>
              </div>
              <h3>Declared meaning</h3>
              {Object.entries(source.semantics).map(([key, value]) => (
                <p key={key}>
                  <strong>{key}</strong>
                  <br />
                  {value}
                </p>
              ))}
            </>
          )}
        </>
      )}
      {(error || session.error) && (
        <div role="alert" className="workspace-error">
          {error || session.error}
        </div>
      )}
      <input
        ref={bundleInput}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file || !source) return;
          void run(async (isCurrent) => {
            if (file.size > 24 * 1024 * 1024)
              throw new Error("Figure bundle exceeds 24 MB");
            const bundle = JSON.parse(await file.text());
            if (!isCurrent()) return;
            if (bundle.source?.id !== source.id)
              throw new Error(
                "The new bundle must use the same stable source ID",
              );
            const result = await session.runDocumentCommand(
              "Propose source refresh",
              async (current) => {
                const next = await request<{ document: DocumentView }>(
                  `/api/documents/${current.id}/figure-sources/propose`,
                  {
                    method: "POST",
                    body: JSON.stringify({
                      bundle,
                      expectedRevision: current.revision,
                    }),
                  },
                );
                return { document: next.document, value: true };
              },
            );
            if (result && isCurrent()) onReview();
          });
        }}
      />
      <input
        ref={filesInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const selected = [...(event.target.files ?? [])];
          event.target.value = "";
          if (!source) return;
          void run(async (isCurrent) => {
            const files: SourceCheckReceipt["files"] = [];
            for (const declared of [
              { path: source.sourcePath, sha256: source.sourceHash },
              ...source.inputFiles,
            ]) {
              const matching = selected.filter(
                (file) => file.name === declared.path.split(/[\\/]/).at(-1),
              );
              const file = matching.length === 1 ? matching[0] : undefined;
              if (!file) {
                files.push({
                  declaredPath: declared.path,
                  expectedSha256: declared.sha256,
                  status: "not-selected",
                });
                continue;
              }
              if (file.size > 64 * 1024 * 1024)
                throw new Error(
                  "Browser checks support files up to 64 MB; use the desktop app for larger inputs",
                );
              const hash = [
                ...new Uint8Array(
                  await crypto.subtle.digest(
                    "SHA-256",
                    await file.arrayBuffer(),
                  ),
                ),
              ]
                .map((byte) => byte.toString(16).padStart(2, "0"))
                .join("");
              files.push({
                declaredPath: declared.path,
                selectedPath: file.name,
                expectedSha256: declared.sha256,
                actualSha256: hash,
                status: hash === declared.sha256 ? "unchanged" : "changed",
              });
            }
            if (isCurrent())
              setReceipt({
                sourceId: source.id,
                checkedAt: new Date().toISOString(),
                files,
              });
          });
        }}
      />
    </aside>
  );
}
