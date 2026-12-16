import type { CanvasClipboardPayload, DocumentView, NodeStyle, Scene, SceneOperation } from "./types.js";

/** Maximum UTF-8 byte length of the complete serialized portable document. */
export const MAX_CANVAS_BUNDLE_BYTES = 128 * 1024 ** 2;

export interface SceneDiff {
  changes: Array<{
    entity: "node" | "connector" | "componentFamily" | "figureSource" | "captureSource";
    id: string;
    kind: "added" | "removed" | "changed";
    fields: string[];
  }>;
}

export interface CanvasCheckpoint {
  id: string;
  name: string;
  createdAt: string;
  sourceRevision: number;
  scene: Scene;
}
export type CheckpointSummary = Omit<CanvasCheckpoint, "scene">;

export interface CanvasProposal {
  id: string;
  name: string;
  createdAt: string;
  baseRevision: number;
  baseSceneHash: string;
  status: "pending" | "accepted" | "rejected";
  resolvedAt?: string;
  baseScene: Scene;
  proposedScene: Scene;
  diff: SceneDiff;
}
export type ProposalSummary = Omit<CanvasProposal, "baseScene" | "proposedScene"> & { stale?: boolean };

/** Opaque interchange payload. Only the server owner validates and materializes it. */
export interface CanvasBundle {
  format: "vibe-canvas";
  version: 1;
  document: unknown;
  assets: Record<string, string>;
}

export interface BackupSummary {
  id: string;
  documentId: string;
  name: string;
  createdAt: string;
  revision: number;
  byteLength: number;
  sha256: string;
}

export interface ProposalPreview {
  proposal: ProposalSummary;
  before: DocumentView;
  after: DocumentView;
  diff: SceneDiff;
}

export interface CheckpointPreview {
  checkpoint: CheckpointSummary;
  document: DocumentView;
  diff: SceneDiff;
}

export type DocumentLifecycleRequest = {
  action: "rename" | "duplicate" | "archive" | "restore";
  expectedRevision: number;
  name?: string;
};
export type ProposalCreateRequest = { name: string; operations: SceneOperation[]; expectedRevision: number };

interface LibraryIdentity { id: string; name: string; version: number; updatedAt: string }
export type LibraryItem = (LibraryIdentity & { kind: "template"; payload: CanvasClipboardPayload }) | (LibraryIdentity & { kind: "token"; style: Partial<NodeStyle> });
export interface LibraryUsage { documentId: string; documentName: string; nodeId: string; nodeName: string; version: number }
export type LibrarySummary = (LibraryIdentity & { kind: "template"; nodeCount: number; usages: LibraryUsage[] }) | (LibraryIdentity & { kind: "token"; style: Partial<NodeStyle>; usages: LibraryUsage[] });
export interface LibrarySnapshot { revision: number; items: LibrarySummary[] }
export type LibrarySaveRequest = { expectedLibraryRevision: number; name: string } & (
  | { kind: "template"; documentId: string; expectedRevision: number; selectedIds: string[]; selectedConnectorIds?: string[] }
  | { kind: "token"; style: Partial<NodeStyle> }
);
export interface LibraryUpdateRequest {
  expectedLibraryRevision: number;
  name?: string;
  style?: Partial<NodeStyle>;
  documentId?: string;
  expectedRevision?: number;
  selectedIds?: string[];
  selectedConnectorIds?: string[];
}
export interface LibraryApplyRequest { expectedRevision: number; selectedIds?: string[]; parentId?: string | null; x?: number; y?: number }
