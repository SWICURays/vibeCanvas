import type { Rect } from "./types.js";

/** Review annotations are world-coordinate sidecars, never scene content. */
export interface CanvasMark {
  id: string;
  actor: "ui" | "mcp";
  documentId: string;
  documentRevision: number;
  rect: Rect;
  createdAt: string;
  updatedAt: string;
  nodeIds: string[];
  imageSha256: string;
}

export interface CanvasMarkState {
  documentId: string;
  /** Current document revision; each mark retains its capture revision. */
  documentRevision: number;
  version: number;
  marks: CanvasMark[];
}

export interface SetCanvasMarkRequest {
  expectedVersion: number;
  expectedDocumentRevision: number;
  rect: Rect;
}

export interface ClearCanvasMarkRequest {
  expectedVersion: number;
  markId: string;
}

export const CANVAS_MARK_MAX_SIZE = 1600;
export const CANVAS_MARK_MAX_COORDINATE = 1_000_000;
export const CANVAS_MARK_MAX_EXTENT = 100_000;
export const CANVAS_MARK_MAX_NODES = 200;
