import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { DocumentStore } from "./store.js";
import { figureSourceFromBundle, sha256 } from "./figures.js";
import { proposeFigureRefresh } from "./workbench.js";
import type { FigureBundle } from "../shared/types.js";

it("proposes refresh of a maximum-length source name without altering panel composition", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "canvas-refresh-proof-"));
  try {
    const store = new DocumentStore(directory); await store.init(false);
    const created = await store.create("Refresh proof");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><rect width="100" height="60" fill="red"/></svg>';
    const bundle: FigureBundle = { version: 1, source: { id: "source", name: "A".repeat(240), language: "r", sourcePath: "/declared/source.R", sourceHash: "a".repeat(64), inputFiles: [], runtime: { name: "R", version: "4", packages: {} }, semantics: { question: "Fixture", authority: "source.R", population: "Fixture", quantity: "Value", units: "a.u.", groups: "None", uncertainty: "None", transformations: "None", exclusions: "None", target: "Figure" }, render: { mediaType: "image/svg+xml", svg, width: 100, height: 60, sha256: sha256(svg) } } };
    const source = figureSourceFromBundle(bundle);
    const current = await store.apply(created.id, [{ kind: "upsertFigureSource", source }, { kind: "create", node: { id: "panel", name: "Panel", type: "Image", figureSourceId: source.id, x: 123, y: 456, width: 320, height: 192 } }], "Import", created.revision);
    const changed = structuredClone(bundle); changed.source.sourceHash = "b".repeat(64);
    const result = await proposeFigureRefresh(store, current.id, changed, current.revision, "ui");
    expect(result.proposal.name).toHaveLength(120);
    expect((await store.read(current.id)).scene.nodes.panel).toEqual(current.scene.nodes.panel);
    const preview = await store.previewProposal(current.id, result.proposal.id);
    expect(preview.after.scene.nodes.panel).toEqual(current.scene.nodes.panel);
    expect(preview.after.scene.figureSources.source.sourceHash).toBe("b".repeat(64));
    expect(preview.before.scene.figureSources.source.sourceHash).toBe("a".repeat(64));
  } finally { await rm(directory, { recursive: true, force: true }); }
});
