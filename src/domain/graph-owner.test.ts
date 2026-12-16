import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it, expect } from "vitest";
import { DocumentStore } from "../server/store.js";
import { graphExportText, graphImportOperations, parseGraphText } from "./graph-interchange.js";

it("retains graph source and live edits through canonical undo, redo and a restarted store", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "vibe-graph-owner-"));
  try {
    const store = new DocumentStore(directory); await store.init(false);
    const created = await store.create("Graph provenance", "graph-proof");
    const source = 'digraph Study { rankdir=LR; A [label="Input",shape=oval]; B [label="Reviewed?",shape=diamond]; A -> B [label="audit"]; }';
    let document = await store.apply(created.id, graphImportOperations(created.scene, { frameId: "flow", source, format: "dot" }), "Import original DOT", created.revision, "mcp");
    document = await store.apply(document.id, [{ kind: "update", id: "flow:B", patch: { content: { text: "Verified by author?" } } }], "Review wording", document.revision, "ui");
    document = await store.history(document.id, "undo", document.revision);
    expect(document.scene.nodes["flow:B"].content.text).toBe("Reviewed?");
    document = await store.history(document.id, "redo", document.revision);
    const reopened = new DocumentStore(directory); await reopened.init(false);
    const restored = await reopened.read(document.id);
    expect(restored.scene.nodes.flow.content.diagramSource).toEqual({ format: "dot", source });
    expect(restored.scene.nodes["flow:B"].content.text).toBe("Verified by author?");
    expect(parseGraphText(graphExportText(restored.scene, "flow", "mermaid", "LR"), "mermaid").nodes.find((node) => node.id === "B")!.label).toBe("Verified by author?");
    const before = await readFile(path.join(directory, `${document.id}.json`));
    expect(() => graphImportOperations(restored.scene, { frameId: "hostile", source: 'digraph { A [URL="file:///tmp/private"]; }', format: "dot" })).toThrow("Unsupported");
    expect(await readFile(path.join(directory, `${document.id}.json`))).toEqual(before);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
