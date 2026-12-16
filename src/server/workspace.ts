import { createHash } from "node:crypto";
import type { Scene } from "../shared/types.js";
import type { SceneDiff } from "../shared/workspace.js";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

function sceneEvidence(scene: Scene) {
  return { ...scene,
    figureSources: Object.fromEntries(Object.entries(scene.figureSources).map(([id, source]) => [id, { ...source, render: { ...source.render, svg: undefined } }])),
    captureSources: Object.fromEntries(Object.entries(scene.captureSources).map(([id, source]) => [id, { ...source,
      original: { ...source.original, dataBase64: undefined },
      ...(source.preview ? { preview: { ...source.preview, dataBase64: undefined } } : {}),
    }])),
  };
}

export function sceneHash(scene: Scene): string {
  return createHash("sha256").update(JSON.stringify(canonical(sceneEvidence(scene)))).digest("hex");
}

export function diffScenes(before: Scene, after: Scene): SceneDiff {
  const changes: SceneDiff["changes"] = [];
  const collections = { nodes: "node", connectors: "connector", componentFamilies: "componentFamily", figureSources: "figureSource", captureSources: "captureSource" } as const;
  const left = sceneEvidence(before);
  const right = sceneEvidence(after);
  for (const [collection, entity] of Object.entries(collections)) {
    const previous = left[collection as keyof typeof collections] as Record<string, unknown>;
    const next = right[collection as keyof typeof collections] as Record<string, unknown>;
    for (const id of [...new Set([...Object.keys(previous), ...Object.keys(next)])].sort()) {
      const a = previous[id] as Record<string, unknown> | undefined;
      const b = next[id] as Record<string, unknown> | undefined;
      if (!a || !b) changes.push({ entity, id, kind: a ? "removed" : "added", fields: [] });
      else {
        const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => JSON.stringify(canonical(a[key])) !== JSON.stringify(canonical(b[key]))).sort();
        if (fields.length) changes.push({ entity, id, kind: "changed", fields });
      }
    }
  }
  if (JSON.stringify(before.rootIds) !== JSON.stringify(after.rootIds)) changes.push({ entity: "node", id: "$root-order", kind: "changed", fields: ["rootIds"] });
  return { changes };
}
