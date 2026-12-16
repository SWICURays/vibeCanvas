// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectSummary } from "../shared/projects.js";
import { PagesPanel } from "./PagesPanel.js";
import { projectApi } from "./project-api.js";
vi.mock("./project-api.js", () => ({ projectApi: { createPage: vi.fn(), changePage: vi.fn(), change: vi.fn() } }));

const project: ProjectSummary = { format: "vibe-canvas-project", version: 1, id: "mail", name: "VibeMail", revision: 2,
  createdAt: "now", updatedAt: "now", pageIds: ["inbox", "compose"],
  pages: ["inbox", "compose"].map(id => ({ id, name: id, revision: 4, updatedAt: "now" })),
};
let root: Root, host: HTMLDivElement;
const open = vi.fn(), refresh = vi.fn(async () => {});
beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
async function render(pageId: string) { await act(async () => root.render(createElement(PagesPanel, { project, pageId, error: null, onRefresh: refresh, onOpen: open }))); }
const button = (label: string) => [...host.querySelectorAll("button")].find(button => (button.getAttribute("aria-label") ?? button.textContent)?.trim() === label)!;
async function click(label: string) { await act(async () => button(label).click()); }

// Contract-lived intent safety at the actual mounted page sidebar.
it("creates within the captured project but never steals a later human page selection", async () => {
  let finish!: (value: ProjectSummary) => void;
  vi.mocked(projectApi.createPage).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await render("inbox"); await click("New page in this project");
  expect(projectApi.createPage).toHaveBeenCalledWith("mail", "Page 3", 2);
  await render("compose");
  await act(async () => finish({ ...project, revision: 3, pageIds: [...project.pageIds, "new-page"] }));
  expect(refresh).toHaveBeenCalled(); expect(open).not.toHaveBeenCalled();
  expect(button("compose").getAttribute("aria-current")).toBe("page");
});

it("archives the explicit page and opens an active sibling only after acknowledgement", async () => {
  const result = { ...project, pages: project.pages.map(page => page.id === "compose" ? { ...page, archivedAt: "now", revision: 5 } : page) };
  vi.mocked(projectApi.changePage).mockResolvedValue(result);
  await render("compose"); await click("Actions for compose"); await click("Archive");
  expect(projectApi.changePage).toHaveBeenCalledWith("mail", "compose", "archive", 4);
  expect(open).toHaveBeenCalledWith("inbox");
});
