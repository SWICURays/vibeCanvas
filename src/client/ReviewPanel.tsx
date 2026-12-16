import { useEffect, useRef, useState } from "react";
import {
  Check,
  CheckCheck,
  Clock3,
  Download,
  GitBranch,
  X,
} from "lucide-react";
import type { useEditorSession } from "./editor-session.js";
import type { DocumentView } from "../shared/types.js";
import type {
  BackupSummary,
  CheckpointPreview,
  ProposalPreview,
} from "../shared/workspace.js";
import { api } from "./api.js";
import { savePortableDocument, workspaceApi } from "./workspace-api.js";

type Session = ReturnType<typeof useEditorSession>;
export function ReviewPanel({
  session,
  onOpen,
}: {
  session: Session;
  onOpen: (id: string) => void;
}) {
  const document = session.document!;
  const [name, setName] = useState("");
  const [previewId, setPreviewId] = useState<{
    kind: "proposal" | "checkpoint";
    id: string;
  } | null>(null);
  const [preview, setPreview] = useState<
    ProposalPreview | CheckpointPreview | null
  >(null);
  const [backups, setBackups] = useState<BackupSummary[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    setPreviewId(null);
    setBackups([]);
    setNotice("");
    setError("");
  }, [document.id]);
  useEffect(() => {
    setPreview(null);
    if (!previewId) return;
    let active = true;
    const read =
      previewId.kind === "proposal"
        ? workspaceApi.proposal(document.id, previewId.id)
        : workspaceApi.checkpoint(document.id, previewId.id);
    void read
      .then((result) => {
        if (active) setPreview(result);
      })
      .catch((cause) => {
        if (active) setError(cause.message);
      });
    return () => {
      active = false;
    };
  }, [document.id, document.revision, previewId]);
  const run = async (action: () => Promise<void>) => {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      if (alive.current)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const mutate = async (
    label: string,
    action: (current: DocumentView) => Promise<{ document: DocumentView }>,
  ) => {
    const result = await session.runDocumentCommand(label, async (current) => {
      const next = await action(current);
      return {
        document:
          next.document.id === current.id
            ? next.document
            : await api.read(current.id),
        value: next.document.id,
      };
    });
    if (!alive.current) return;
    if (result && result !== document.id) onOpen(result);
    if (result) setPreviewId(null);
  };
  const proposals = Object.values(document.proposals ?? {});
  const checkpoints = Object.values(document.checkpoints ?? {});
  const activeProposal =
    preview && "proposal" in preview ? preview.proposal : null;
  const previewUrl = (phase: "before" | "after") =>
    `/api/documents/${document.id}/render?maxSize=700&${previewId?.kind === "proposal" ? `proposalId=${previewId.id}&phase=${phase}` : phase === "before" ? `checkpointId=${previewId?.id}` : ""}&revision=${document.revision}`;
  return (
    <aside className="workspace-panel">
      <h2>Review & history</h2>
      <p>
        Keep the current canvas intact until you accept a proposal. Named
        checkpoints remain available beyond undo.
      </p>
      {(error || session.error) && (
        <div className="workspace-error" role="alert">
          {error || session.error}
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      <h3>
        <GitBranch size={13} /> Agent proposals ·{" "}
        {proposals.filter((p) => p.status === "pending").length} pending
      </h3>
      {!proposals.length && (
        <p>
          No proposals yet. Ask your agent to propose a change instead of
          applying it directly.
        </p>
      )}
      {proposals.map((proposal) => (
        <section className="workspace-item" key={proposal.id}>
          <strong>{proposal.name}</strong>
          <small>
            {proposal.status}
            {proposal.stale ? " · canvas changed since proposal" : ""} ·{" "}
            {proposal.diff.changes.length} changes
          </small>
          <div className="workspace-row">
            <button
              onClick={() =>
                setPreviewId({ kind: "proposal", id: proposal.id })
              }
            >
              Compare
            </button>
            {proposal.status === "pending" && (
              <>
                <button
                  className="primary-action"
                  disabled={busy || session.isSaving || proposal.stale}
                  onClick={() =>
                    void run(() =>
                      mutate("Accept proposal", (current) =>
                        workspaceApi.decide(
                          current.id,
                          proposal.id,
                          "accept",
                          current.revision,
                        ),
                      ),
                    )
                  }
                >
                  <Check size={13} /> Accept
                </button>
                <button
                  disabled={busy || session.isSaving}
                  onClick={() =>
                    void run(() =>
                      mutate("Reject proposal", (current) =>
                        workspaceApi.decide(
                          current.id,
                          proposal.id,
                          "reject",
                          current.revision,
                        ),
                      ),
                    )
                  }
                >
                  <X size={13} /> Reject
                </button>
              </>
            )}
          </div>
        </section>
      ))}
      {previewId && (
        <section className="workspace-item">
          <div className="workspace-row">
            <strong>
              {previewId.kind === "proposal"
                ? "Proposed change"
                : "Checkpoint comparison"}
            </strong>
            <button
              onClick={() => setPreviewId(null)}
              aria-label="Close comparison"
            >
              <X size={12} />
            </button>
          </div>
          {preview ? (
            <>
              <div className="diff-preview">
                <figure>
                  <img
                    alt={
                      previewId.kind === "proposal"
                        ? "Before proposal"
                        : "Saved checkpoint"
                    }
                    src={previewUrl("before")}
                  />
                  <figcaption>
                    {previewId.kind === "proposal" ? "Before" : "Checkpoint"}
                  </figcaption>
                </figure>
                <figure>
                  <img
                    alt={
                      previewId.kind === "proposal"
                        ? "After proposed change"
                        : "Current canvas"
                    }
                    src={previewUrl("after")}
                  />
                  <figcaption>
                    {previewId.kind === "proposal" ? "Proposed" : "Current"}
                  </figcaption>
                </figure>
              </div>
              {activeProposal?.stale && (
                <p>
                  This proposal is stale. Ask the agent for a fresh proposal
                  against the current canvas.
                </p>
              )}
              <ul className="diff-changes">
                {preview.diff.changes.slice(0, 80).map((change) => (
                  <li key={`${change.entity}-${change.id}`}>
                    {change.kind} {change.entity} “{change.id}”
                    {change.fields.length
                      ? ` · ${change.fields.join(", ")}`
                      : ""}
                  </li>
                ))}
              </ul>
              {preview.diff.changes.length > 80 && (
                <p>
                  {preview.diff.changes.length - 80} more changes in the
                  structured diff.
                </p>
              )}
            </>
          ) : (
            <p>Preparing comparison…</p>
          )}
        </section>
      )}
      <h3>
        <Clock3 size={13} /> Named checkpoints
      </h3>
      <form
        className="workspace-row"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await mutate("Save checkpoint", (current) =>
              workspaceApi.createCheckpoint(
                current.id,
                name.trim() || `Checkpoint · revision ${current.revision}`,
                current.revision,
              ),
            );
            setName("");
          });
        }}
      >
        <input
          aria-label="Checkpoint name"
          placeholder="Before the next change…"
          value={name}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
        />
        <button disabled={busy || session.isSaving}>
          <CheckCheck size={13} /> Save
        </button>
      </form>
      {checkpoints.map((checkpoint) => (
        <section className="workspace-item" key={checkpoint.id}>
          <strong>{checkpoint.name}</strong>
          <small>Saved from revision {checkpoint.sourceRevision}</small>
          <div className="workspace-row">
            <button
              onClick={() =>
                setPreviewId({ kind: "checkpoint", id: checkpoint.id })
              }
            >
              Compare
            </button>
            <button
              disabled={busy || session.isSaving}
              onClick={() =>
                void run(() =>
                  mutate("Restore checkpoint", (current) =>
                    workspaceApi.checkpointAction(
                      current.id,
                      checkpoint.id,
                      "restore",
                      current.revision,
                    ),
                  ),
                )
              }
            >
              Restore
            </button>
            <button
              disabled={busy || session.isSaving}
              onClick={() =>
                void run(() =>
                  mutate("Create alternative", (current) =>
                    workspaceApi.checkpointAction(
                      current.id,
                      checkpoint.id,
                      "duplicate",
                      current.revision,
                      `${checkpoint.name.slice(0, 108)} alternative`,
                    ),
                  ),
                )
              }
            >
              As new canvas
            </button>
          </div>
        </section>
      ))}
      <h3>Project file & page backup</h3>
      <p>
        Save copy carries every page and its history. A backup covers this page
        only; restoring it creates a separate single-page project.
      </p>
      <div className="workspace-row">
        <button
          onClick={() =>
            void run(async () => {
              const saved = await savePortableDocument(document);
              if (saved && alive.current) setNotice("Portable copy saved.");
            })
          }
        >
          <Download size={13} /> Save copy
        </button>
        <button
          disabled={busy || session.isSaving}
          onClick={() =>
            void run(async () => {
              const result = await session.runDocumentCommand(
                "Create backup",
                async (current) => {
                  const saved = await workspaceApi.backup(
                    current.id,
                    current.revision,
                  );
                  return { document: current, value: saved.backup };
                },
              );
              if (!result || !alive.current) return;
              const listed = await workspaceApi.backups(document.id);
              if (!alive.current) return;
              setBackups(listed.backups);
              setNotice("Local backup created.");
            })
          }
        >
          Back up now
        </button>
        <button
          onClick={() =>
            void run(async () => {
              const listed = await workspaceApi.backups(document.id);
              if (alive.current) setBackups(listed.backups);
            })
          }
        >
          Show backups
        </button>
      </div>
      {backups.map((backup) => (
        <section className="workspace-item" key={backup.id}>
          <strong>{new Date(backup.createdAt).toLocaleString()}</strong>
          <small>
            Revision {backup.revision} · {(backup.byteLength / 1024).toFixed(0)}{" "}
            KB
          </small>
          <button
            onClick={() =>
              void run(async () => {
                const restored = await workspaceApi.restoreBackup(backup.id);
                if (alive.current) onOpen(restored.document.id);
              })
            }
          >
            Restore as new canvas
          </button>
        </section>
      ))}
    </aside>
  );
}
