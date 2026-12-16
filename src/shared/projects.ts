import type { DocumentSummary } from "./types.js";
import type { CanvasBundle } from "./workspace.js";

/** A page keeps the existing document identity and its independent history. */
export interface CanvasProject {
  format: "vibe-canvas-project";
  version: 1;
  id: string;
  name: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  pageIds: string[];
  archivedAt?: string;
}
export interface ProjectSummary extends CanvasProject { pages: DocumentSummary[] }
export interface ProjectBundle {
  format: "vibe-canvas-project";
  version: 1;
  project: CanvasProject;
  pages: CanvasBundle[];
  assets: Record<string, string>;
}
export interface PageTarget { projectId: string; pageId: string }
