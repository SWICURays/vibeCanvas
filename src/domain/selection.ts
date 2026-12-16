import type { DocumentView, SceneNode } from "../shared/types.js";

export function topLevelIds(document: DocumentView, ids: string[]) {
  const selected = new Set(ids);
  return ids.filter((id) => {
    let parent = document.scene.nodes[id]?.parentId;
    while (parent) {
      if (selected.has(parent)) return false;
      parent = document.scene.nodes[parent]?.parentId ?? null;
    }
    return true;
  });
}

export function flatten(document: DocumentView): SceneNode[] {
  const output: SceneNode[] = [];
  const visit = (id: string) => {
    const node = document.scene.nodes[id];
    if (!node) return;
    output.push(node);
    node.children.forEach(visit);
  };
  document.scene.rootIds.forEach(visit);
  return output;
}
