// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ReviewPanel } from "./ReviewPanel.js";
import { emptyScene } from "../domain/scene.js";

it("creates a backup using the acknowledged queued revision and shows only the confirmed receipt", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const calls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return { ok: true, json: async () => url.endsWith("/backup") ? { backup: { id: "proof" } } : { backups: [] } };
  }));
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const current = { id: "canvas", name: "Canvas", revision: 7, scene: emptyScene(), proposals: {}, checkpoints: {} };
  const command = vi.fn(async (_label, run) => (await run({ ...current, revision: 8 })).value);
  try {
    await act(async () => root.render(createElement(ReviewPanel, { session: { document: current, runDocumentCommand: command, isSaving: false } as any, onOpen: vi.fn() })));
    await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Back up now")!.click());
    expect(command).toHaveBeenCalledOnce();
    expect(calls[0]).toEqual({ url: "/api/documents/canvas/backup", body: { expectedRevision: 8 } });
    expect(host.textContent).toContain("Local backup created.");
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
