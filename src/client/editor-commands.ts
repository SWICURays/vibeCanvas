import type { Dispatch, SetStateAction } from "react";
import { duplicateOperations } from "../domain/scene.js";
import {
  makeNode,
  type DocumentView,
  type SceneNode,
  type SceneOperation,
} from "../shared/types.js";
import { topLevelIds } from "./editor-geometry.js";

type ApplyOperations = (
  operations: SceneOperation[],
  label: string,
) => Promise<unknown>;

export function createEditorCommands({
  document,
  selected,
  apply,
  showStatus,
  setSelected,
}: {
  document: DocumentView | null;
  selected: string[];
  apply: ApplyOperations;
  showStatus: (status: string) => void;
  setSelected: Dispatch<SetStateAction<string[]>>;
}) {
  const createNode = async (type: SceneNode["type"]) => {
    if (!document) return;
    const id = crypto.randomUUID();
    const parentId =
      selected.length === 1 &&
      ["Frame", "Stack", "Group", "Component"].includes(
        document.scene.nodes[selected[0]]?.type,
      )
        ? selected[0]
        : null;
    const dimensions =
      type === "Frame"
        ? { width: 480, height: 320 }
        : type === "Stack"
          ? { width: 320, height: 180 }
          : type === "Image"
            ? { width: 280, height: 200 }
            : type === "Component"
              ? { width: 180, height: 48 }
              : { width: 160, height: 48 };
    const node = makeNode({
      id,
      name: `New ${type.toLowerCase()}`,
      type,
      x: 180,
      y: 160,
      ...dimensions,
      platform: parentId
        ? document.scene.nodes[parentId].platform
        : "shared",
      content:
        type === "Text"
          ? { text: "Edit this text" }
          : type === "Shape"
            ? { text: "Shape" }
            : type === "Image"
              ? {
                  src: "/kannstoperi-reference.svg",
                  alt: "Imported design reference",
                }
              : type === "Component"
                ? { text: "Component" }
                : {},
      style:
        type === "Frame" || type === "Shape" || type === "Image"
          ? {
              fill: "#ffffff",
              borderColor: "#d8dce5",
              borderWidth: 1,
              radius: 8,
            }
          : type === "Component"
            ? {
                fill: "#252a30",
                color: "#ffffff",
                radius: 8,
                fontWeight: 650,
                textAlign: "center",
              }
            : {},
      layout:
        type === "Stack"
          ? { mode: "vertical", gap: 12, padding: 16 }
          : {},
    });
    if (await apply([{ kind: "create", node, parentId }], `Create ${type}`)) setSelected([id]);
  };

  const groupSelection = async () => {
    if (!document || !selected.length) return;
    const id = crypto.randomUUID();
    const committed = await apply(
      [
        {
          kind: "group",
          ids: topLevelIds(document, selected),
          groupId: id,
        },
      ],
      "Group selection",
    );
    if (committed) setSelected([id]);
  };

  const ungroupSelection = async () => {
    if (!document) return;
    const groups = selected.filter(
      (id) => document.scene.nodes[id]?.type === "Group",
    );
    const committed = await apply(
      groups.map((id) => ({ kind: "ungroup" as const, id })),
      "Ungroup selection",
    );
    if (committed) setSelected([]);
  };

  const createComponentFamily = async () => {
    if (!document) return;
    const components = selected
      .map((id) => document.scene.nodes[id])
      .filter((node): node is SceneNode => node?.type === "Component");
    if (!components.length) {
      showStatus("Select one or more components first");
      return;
    }
    const familyId = crypto.randomUUID();
    const operations: SceneOperation[] = [
      {
        kind: "upsertComponentFamily",
        family: {
          id: familyId,
          name:
            components.length > 1 ? "Component family" : components[0].name,
          variants: components.map((component) => component.id),
          properties: {},
        },
      },
      ...components.map(
        (component, index): SceneOperation => ({
          kind: "update",
          id: component.id,
          patch: {
            componentFamily: familyId,
            componentVariant:
              component.platform === "shared"
                ? `variant-${index + 1}`
                : component.platform,
          },
        }),
      ),
    ];
    await apply(operations, "Create component family");
  };

  const instantiateSelectedComponent = async () => {
    if (!document || selected.length !== 1) return;
    const source = document.scene.nodes[selected[0]];
    if (
      !source ||
      source.type !== "Component" ||
      !source.componentFamily
    ) {
      showStatus("Select a component that belongs to a family");
      return;
    }
    const id = crypto.randomUUID();
    const node = makeNode({
      ...structuredClone(source),
      id,
      name: `${source.name} instance`,
      type: "Instance",
      children: [],
      x: source.x + 20,
      y: source.y + source.height + 20,
      componentSourceId: source.id,
    });
    const committed = await apply(
      [{ kind: "create", node, parentId: source.parentId }],
      "Instantiate component",
    );
    if (committed) setSelected([id]);
  };

  const reorderLayer = async (direction: -1 | 1) => {
    if (!document || !selected.length) return;
    const ids = topLevelIds(document, selected);
    const parentId = document.scene.nodes[ids[0]].parentId;
    if (!ids.every((id) => document.scene.nodes[id].parentId === parentId)) {
      return;
    }
    const list = parentId
      ? document.scene.nodes[parentId].children
      : document.scene.rootIds;
    const index =
      direction < 0
        ? Math.max(
            0,
            Math.min(...ids.map((id) => list.indexOf(id))) - 1,
          )
        : Math.min(
            list.length - ids.length,
            Math.max(...ids.map((id) => list.indexOf(id))) + 1,
          );
    await apply(
      [{ kind: "reorder", parentId, ids, index }],
      direction < 0 ? "Send backward" : "Bring forward",
    );
  };

  const duplicateSelection = async () => {
    if (!document || !selected.length) return;
    await apply(
      duplicateOperations(document.scene, topLevelIds(document, selected)),
      "Duplicate selection",
    );
  };

  const deleteSelection = async () => {
    if (!document || !selected.length) return;
    const committed = await apply(
      [{ kind: "delete", ids: topLevelIds(document, selected) }],
      "Delete selection",
    );
    if (committed) setSelected([]);
  };

  return {
    createNode,
    groupSelection,
    ungroupSelection,
    createComponentFamily,
    instantiateSelectedComponent,
    reorderLayer,
    duplicateSelection,
    deleteSelection,
  };
}
