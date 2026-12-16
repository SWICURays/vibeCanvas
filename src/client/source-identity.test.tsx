// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { SourceWorkbench } from "./SourceWorkbench.js";
import { emptyScene } from "../domain/scene.js";

it("discards a late source-check receipt after the selected source changes", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const source = (id: string) => ({ id, name: `Source ${id}`, sourcePath: `/selected/${id}.R`, sourceHash: "a".repeat(64), inputFiles: [], updatedAt: "2026-09-06T00:00:00Z", language: "r", runtime: { name: "R", version: "4", packages: {} }, render: { sha256: "b".repeat(64) }, semantics: { question: "Declared question" } });
  const scene = emptyScene(); scene.figureSources = { A: source("A"), B: source("B") } as any;
  const canvas = { id: "document-A", revision: 2, scene };
  const host = window.document.createElement("div"); window.document.body.append(host);
  const root = createRoot(host);
  let release!: (value: any) => void;
  const pending = new Promise((resolve) => { release = resolve; });
  const receipt = (id: string) => ({ sourceId: id, checkedAt: "2026-09-06T18:00:00Z", files: [{ declaredPath: `/selected/${id}.R`, expectedSha256: "a".repeat(64), actualSha256: "a".repeat(64), status: "unchanged" }] });
  let delayed = false;
  (window as any).vibeDesktop = { checkSourceFiles: (_documentId: string, sourceId: string) => delayed ? pending : Promise.resolve(receipt(sourceId)) };
  try {
    await act(async () => root.render(createElement(SourceWorkbench, { session: { document: canvas, selected: [], isSaving: false, error: null } as any, onReview: () => {} })));
    const check = () => [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Check local files"))!;
    await act(async () => check().click());
    expect(host.querySelector("h3")!.textContent).toBe("Source A");
    expect(host.querySelector(".source-check")!.textContent).toContain("/selected/A.R");
    delayed = true;
    await act(async () => check().click());
    await act(async () => { const select = host.querySelector("select")!; select.value = "B"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(host.querySelector("h3")!.textContent).toBe("Source B");
    expect(host.querySelector(".source-check")).toBeNull();
    await act(async () => release(receipt("A")));
    expect(host.querySelector("h3")!.textContent).toBe("Source B");
    expect(host.querySelector(".source-check")).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); delete (window as any).vibeDesktop; }
});
