import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoDocument } from "../domain/demo.js";
import { makeNode } from "../shared/types.js";
import { DocumentStore } from "./store.js";

const directories: string[] = [];

async function storeFixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agent-canvas-store-"));
  directories.push(directory);
  const store = new DocumentStore(directory);
  await store.init(false);
  return store;
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("DocumentStore", () => {
  it("commits a multi-operation transaction as one revision and undo step", async () => {
    const store = await storeFixture();
    const created = await store.create("Transaction");
    const changed = await store.apply(
      created.id,
      [
        {
          kind: "create",
          node: makeNode({ id: "a", name: "A", type: "Shape" }),
        },
        {
          kind: "create",
          node: makeNode({ id: "b", name: "B", type: "Text" }),
        },
        { kind: "move", ids: ["a", "b"], dx: 30, dy: 20 },
      ],
      "Create and move",
      created.revision,
      "mcp",
    );

    expect(changed.revision).toBe(2);
    expect(changed.undo).toHaveLength(1);
    expect(changed.undo[0]).toMatchObject({
      label: "Create and move",
      source: "mcp",
    });
    expect(changed.scene.nodes.a.x).toBe(30);
    expect(changed.scene.nodes.b.y).toBe(20);
  });

  it("does not persist any prefix of a failed transaction", async () => {
    const store = await storeFixture();
    const created = await store.create("Rollback");
    await store.apply(created.id, [
      {
        kind: "create",
        node: makeNode({ id: "safe", name: "Safe", type: "Shape" }),
      },
    ]);
    const before = await store.read(created.id);

    await expect(
      store.apply(
        created.id,
        [
          { kind: "update", id: "safe", patch: { name: "Leaked" } },
          { kind: "delete", ids: ["missing"] },
        ],
        "Must rollback",
        before.revision,
      ),
    ).rejects.toThrow("Node missing does not exist");

    const after = await store.read(created.id);
    expect(after).toEqual(before);
    expect((await readdir(store.directory)).some((file) => file.endsWith(".tmp"))).toBe(
      false,
    );
  });

  it("serializes concurrent writers and rejects a stale revision", async () => {
    const store = await storeFixture();
    const created = await store.create("Concurrency");
    const operation = (id: string) =>
      store.apply(
        created.id,
        [
          {
            kind: "create" as const,
            node: makeNode({ id, name: id, type: "Shape" }),
          },
        ],
        `Create ${id}`,
        created.revision,
      );

    const results = await Promise.allSettled([operation("a"), operation("b")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.status === "rejected" ? rejected.reason.message : "").toContain(
      "Revision conflict",
    );
    const persisted = await store.read(created.id);
    expect(Object.keys(persisted.scene.nodes)).toHaveLength(1);
  });

  it("persists stable identities and undo/redo across store restarts", async () => {
    const store = await storeFixture();
    const created = await store.create("Persistence", "stable-document");
    const changed = await store.apply(created.id, [
      {
        kind: "create",
        node: makeNode({
          id: "stable-node",
          name: "Before",
          type: "Text",
          content: { text: "Persistent" },
        }),
      },
      { kind: "update", id: "stable-node", patch: { name: "After" } },
    ]);

    const restarted = new DocumentStore(store.directory);
    const loaded = await restarted.read("stable-document");
    expect(loaded.scene.nodes["stable-node"]).toMatchObject({
      id: "stable-node",
      name: "After",
    });

    const undone = await restarted.history(
      loaded.id,
      "undo",
      changed.revision,
      "ui",
    );
    expect(undone.scene.nodes["stable-node"]).toBeUndefined();
    expect(undone.redo).toHaveLength(1);

    const redone = await restarted.history(
      loaded.id,
      "redo",
      undone.revision,
      "ui",
    );
    expect(redone.scene.nodes["stable-node"].name).toBe("After");
  });

  it("atomically migrates a version 1 document and its history to version 5", async () => {
    const store = await storeFixture();
    const legacy = structuredClone(createDemoDocument()) as unknown as Record<
      string,
      any
    >;
    legacy.id = "legacy";
    legacy.schemaVersion = 1;
    legacy.scene.schemaVersion = 1;
    delete legacy.scene.connectors;
    for (const node of Object.values(legacy.scene.nodes) as Array<
      Record<string, unknown>
    >) {
      delete node.constraints;
      delete node.instanceOverrides;
    }
    for (const family of Object.values(
      legacy.scene.componentFamilies,
    ) as Array<Record<string, unknown>>) {
      delete family.properties;
    }
    legacy.undo = [
      {
        scene: structuredClone(legacy.scene),
        label: "Legacy edit",
        at: legacy.updatedAt,
        source: "ui",
      },
    ];
    const target = path.join(store.directory, "legacy.json");
    await writeFile(target, `${JSON.stringify(legacy, null, 2)}\n`);

    const migrated = await store.read("legacy");
    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.scene.schemaVersion).toBe(5);
    expect(migrated.scene.nodes["web-free-note"]).toMatchObject({
      x: 500,
      y: 632,
      constraints: { horizontal: "left", vertical: "top" },
    });
    expect(migrated.scene.componentFamilies["family-primary-button"].properties)
      .toEqual({});
    expect(migrated.scene.connectors).toEqual({});
    expect(migrated.scene.figureSources).toEqual({});
    expect(migrated.scene.captureSources).toEqual({});
    expect(migrated.undo[0].scene.schemaVersion).toBe(5);

    const persisted = JSON.parse(await readFile(target, "utf8"));
    expect(persisted.schemaVersion).toBe(5);
    expect(persisted.scene.nodes["web-free-note"].constraints).toEqual({
      horizontal: "left",
      vertical: "top",
    });
    expect(persisted.scene.connectors).toEqual({});
    expect(persisted.scene.figureSources).toEqual({});
    expect(persisted.scene.captureSources).toEqual({});
    expect((await readdir(store.directory)).some((file) => file.endsWith(".tmp")))
      .toBe(false);
  });

  it("migrates version 2 without changing geometry or component properties", async () => {
    const store = await storeFixture();
    const legacy = structuredClone(createDemoDocument()) as unknown as Record<
      string,
      any
    >;
    legacy.id = "schema-two";
    legacy.schemaVersion = 2;
    legacy.scene.schemaVersion = 2;
    delete legacy.scene.connectors;
    legacy.undo = [
      {
        scene: structuredClone(legacy.scene),
        label: "Schema two edit",
        at: legacy.updatedAt,
        source: "ui",
      },
    ];
    const beforeNode = structuredClone(legacy.scene.nodes["web-free-note"]);
    const beforeProperties = structuredClone(
      legacy.scene.componentFamilies["family-primary-button"].properties,
    );
    const target = path.join(store.directory, "schema-two.json");
    await writeFile(target, `${JSON.stringify(legacy, null, 2)}\n`);

    const migrated = await store.read("schema-two");
    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.scene.nodes["web-free-note"]).toEqual(beforeNode);
    expect(
      migrated.scene.componentFamilies["family-primary-button"].properties,
    ).toEqual(beforeProperties);
    expect(migrated.scene.connectors).toEqual({});
    expect(migrated.scene.figureSources).toEqual({});
    expect(migrated.scene.captureSources).toEqual({});
    expect(migrated.undo[0].scene.connectors).toEqual({});
    expect(migrated.undo[0].scene.figureSources).toEqual({});
    expect(migrated.undo[0].scene.captureSources).toEqual({});
  });

  it("migrates version 3 by adding only the figure source registry", async () => {
    const store = await storeFixture();
    const legacy = structuredClone(createDemoDocument()) as unknown as Record<
      string,
      any
    >;
    legacy.id = "schema-three";
    legacy.schemaVersion = 3;
    legacy.scene.schemaVersion = 3;
    delete legacy.scene.figureSources;
    legacy.undo = [];
    legacy.redo = [];
    const beforeNodes = structuredClone(legacy.scene.nodes);
    const beforeConnectors = structuredClone(legacy.scene.connectors);
    await writeFile(
      path.join(store.directory, "schema-three.json"),
      `${JSON.stringify(legacy, null, 2)}\n`,
    );

    const migrated = await store.read("schema-three");
    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.scene.schemaVersion).toBe(5);
    expect(migrated.scene.figureSources).toEqual({});
    expect(migrated.scene.captureSources).toEqual({});
    expect(migrated.scene.nodes).toEqual(beforeNodes);
    expect(migrated.scene.connectors).toEqual(beforeConnectors);
  });

  it("migrates version 4 by adding only the capture source registry", async () => {
    const store = await storeFixture();
    const document = createDemoDocument();
    const legacy = structuredClone(document) as unknown as Record<string, unknown>;
    legacy.id = "schema-four";
    legacy.schemaVersion = 4;
    const scene = legacy.scene as Record<string, unknown>;
    scene.schemaVersion = 4;
    delete scene.captureSources;
    const undo = legacy.undo as Array<{ scene: Record<string, unknown> }>;
    undo.forEach((snapshot) => {
      snapshot.scene.schemaVersion = 4;
      delete snapshot.scene.captureSources;
    });
    await writeFile(
      path.join(store.directory, "schema-four.json"),
      JSON.stringify(legacy),
    );

    const migrated = await store.read("schema-four");
    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.scene.schemaVersion).toBe(5);
    expect(migrated.scene.captureSources).toEqual({});
    expect(migrated.scene.figureSources).toEqual(document.scene.figureSources);
    expect(migrated.scene.nodes).toEqual(document.scene.nodes);
  });

  it("leaves an unsupported serialized document byte-for-byte intact", async () => {
    const store = await storeFixture();
    const target = path.join(store.directory, "future.json");
    const source = '{"schemaVersion":99,"id":"future"}\n';
    await writeFile(target, source);

    await expect(store.read("future")).rejects.toThrow(
      "Unsupported document schema 99",
    );
    expect(await readFile(target, "utf8")).toBe(source);
  });

  it("rejects a file/document identity mismatch before migration can write", async () => {
    const store = await storeFixture();
    const document = createDemoDocument();
    const source = `${JSON.stringify(document, null, 2)}\n`;
    const target = path.join(store.directory, "claimed.json");
    await writeFile(target, source);

    await expect(store.read("claimed")).rejects.toThrow(
      "Document identity mismatch: opened claimed, found demo",
    );
    expect(await readFile(target, "utf8")).toBe(source);
  });
});
