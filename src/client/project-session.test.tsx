// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectSummary } from "../shared/projects.js";
import { projectApi } from "./project-api.js";
import { useProjectCatalog } from "./project-session.js";
vi.mock("./project-api.js", () => ({ projectApi: { list: vi.fn() } }));

class Events extends EventTarget {
  static instances: Events[] = [];
  constructor(readonly url: string) { super(); Events.instances.push(this); }
  close() {}
}
const fixture = (pageIds: string[]): ProjectSummary[] => [{ format: "vibe-canvas-project", version: 1, id: "mail", name: "VibeMail", revision: pageIds.length,
  createdAt: "now", updatedAt: "now", pageIds, pages: pageIds.map(id => ({ id, name: id, revision: 1, updatedAt: "now" })),
}];
let root: Root, host: HTMLDivElement, catalog: ReturnType<typeof useProjectCatalog>;
function Harness() { catalog = useProjectCatalog(); return createElement("output", null, catalog.loading ? "Loading" : catalog.projects.flatMap(project => project.pageIds).join(",")); }
beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("EventSource", Events);
  Events.instances = []; host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const projectEvent = () => Events.instances[0].dispatchEvent(new MessageEvent("project", { data: '{"id":"mail","revision":2}' }));

// Permanent UI catalogue authority: project events, not a redundant document selector.
it("shows a newly committed page after its real transport project event", async () => {
  vi.mocked(projectApi.list).mockResolvedValue(fixture(["inbox"]));
  await act(async () => root.render(createElement(Harness)));
  vi.mocked(projectApi.list).mockResolvedValue(fixture(["inbox", "compose"]));
  await act(async () => { projectEvent(); });
  expect(host.textContent).toBe("inbox,compose"); expect(catalog.loading).toBe(false);
});

it("does not let an older catalogue response hide a newly committed page", async () => {
  let finish!: (value: ProjectSummary[]) => void;
  vi.mocked(projectApi.list).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(fixture(["inbox", "compose"]));
  await act(async () => root.render(createElement(Harness)));
  expect(host.textContent).toBe("Loading");
  await act(async () => { projectEvent(); });
  await act(async () => finish(fixture(["inbox"])));
  expect(host.textContent).toBe("inbox,compose");
});
