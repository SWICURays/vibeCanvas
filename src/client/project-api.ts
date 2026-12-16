import type { ProjectSummary, ProjectBundle } from "../shared/projects.js";
import type { DocumentView } from "../shared/types.js";
import { request } from "./api.js";

const post = <T>(url: string, body: unknown) => request<T>(url, { method: "POST", body: JSON.stringify(body) });
export const projectApi = {
  list: (includeArchived = false) => request<ProjectSummary[]>(`/api/projects?includeArchived=${includeArchived}`),
  create: (name: string) => post<ProjectSummary>("/api/projects", { name }),
  createPage: (projectId: string, name: string, expectedProjectRevision: number, duplicatePageId?: string) =>
    post<ProjectSummary>(`/api/projects/${projectId}/pages`, { name, expectedProjectRevision, duplicatePageId }),
  change: (projectId: string, action: "rename" | "archive" | "restore" | "reorder", expectedProjectRevision: number, name?: string, pageIds?: string[]) =>
    post<ProjectSummary>(`/api/projects/${projectId}/lifecycle`, { action, expectedProjectRevision, name, pageIds }),
  changePage: (projectId: string, pageId: string, action: "rename" | "archive" | "restore", expectedRevision: number, name?: string) =>
    post<ProjectSummary>(`/api/projects/${projectId}/pages/${pageId}/lifecycle`, { action, expectedRevision, name }),
  bundle: (projectId: string) => request<ProjectBundle>(`/api/projects/${projectId}/bundle`),
  async duplicate(project: ProjectSummary) {
    const bundle = await this.bundle(project.id);
    return post<{ document: DocumentView }>("/api/documents/import", { bundle, name: `${project.name.slice(0, 115)} copy` });
  },
};
