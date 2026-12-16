import type {
  DocumentView,
  DocumentSummary,
  SceneOperation,
} from "../shared/types.js";
import type {
  BackupSummary,
  CanvasBundle,
  CheckpointPreview,
  ProposalPreview,
} from "../shared/workspace.js";
import { request } from "./api.js";
import type { ProjectBundle } from "../shared/projects.js";

const post = <T>(url: string, body: unknown) =>
  request<T>(url, { method: "POST", body: JSON.stringify(body) });
export const workspaceApi = {
  list: (includeArchived = false) =>
    request<DocumentSummary[]>(
      `/api/documents?includeArchived=${includeArchived}`,
    ),
  lifecycle: (
    id: string,
    action: "rename" | "duplicate" | "archive" | "restore",
    expectedRevision: number,
    name?: string,
  ) =>
    post<{ document: DocumentView }>(`/api/documents/${id}/lifecycle`, {
      action,
      expectedRevision,
      name,
    }),
  bundle: (id: string) => request<CanvasBundle>(`/api/documents/${id}/bundle`),
  importBundle: (bundle: unknown) =>
    post<{ document: DocumentView }>("/api/documents/import", { bundle }),
  backup: (id: string, expectedRevision: number) =>
    post<{ backup: BackupSummary }>(`/api/documents/${id}/backup`, {
      expectedRevision,
    }),
  backups: (id: string) =>
    request<{ backups: BackupSummary[] }>(`/api/documents/${id}/backups`),
  restoreBackup: (id: string) =>
    post<{ document: DocumentView }>(
      `/api/documents/backups/${id}/restore`,
      {},
    ),
  proposal: (id: string, proposalId: string) =>
    request<ProposalPreview>(`/api/documents/${id}/proposals/${proposalId}`),
  propose: (
    id: string,
    name: string,
    operations: SceneOperation[],
    expectedRevision: number,
  ) =>
    post<{ document: DocumentView }>(`/api/documents/${id}/proposals`, {
      name,
      operations,
      expectedRevision,
    }),
  decide: (
    id: string,
    proposalId: string,
    decision: "accept" | "reject" | "delete",
    expectedRevision: number,
  ) =>
    post<{ document: DocumentView }>(
      `/api/documents/${id}/proposals/${proposalId}/decision`,
      { decision, expectedRevision },
    ),
  checkpoint: (id: string, checkpointId: string) =>
    request<CheckpointPreview>(
      `/api/documents/${id}/checkpoints/${checkpointId}`,
    ),
  createCheckpoint: (id: string, name: string, expectedRevision: number) =>
    post<{ document: DocumentView }>(`/api/documents/${id}/checkpoints`, {
      name,
      expectedRevision,
    }),
  checkpointAction: (
    id: string,
    checkpointId: string,
    action: "restore" | "duplicate" | "delete",
    expectedRevision: number,
    name?: string,
  ) =>
    post<{ document: DocumentView }>(
      `/api/documents/${id}/checkpoints/${checkpointId}/action`,
      { action, expectedRevision, name },
    ),
};

export async function savePortableDocument(document: DocumentView) {
  if (window.vibeDesktop) return window.vibeDesktop.saveBundle(document.id);
  const bundle = await request<ProjectBundle>(`/api/documents/${document.id}/project-bundle`);
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(bundle)], { type: "application/json" }),
  );
  const anchor = documentElement("a");
  anchor.href = url;
  anchor.download = `${bundle.project.name.replace(/[^\p{L}\p{N} ._-]/gu, "_")}.vibecanvas`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return anchor.download;
}
const documentElement = (name: "a") => window.document.createElement(name);
