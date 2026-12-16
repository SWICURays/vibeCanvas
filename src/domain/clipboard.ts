import { z } from "zod/v3";
import { descendantIds, nodeRect } from "./scene.js";
import {
  CLIPBOARD_SCHEMA_VERSION,
  type CanvasClipboardPayload,
  type DocumentView,
  type CaptureSource,
  type ComponentFamily,
  type ComponentPropertyDefinition,
  type Connector,
  type FigureSource,
  type SceneNode,
  type SceneOperation,
} from "../shared/types.js";
import {
  componentFamilySchema,
  captureSourceSchema,
  connectorSchema,
  figureSourceSchema,
  sceneNodeSchema,
} from "../server/validation.js";
import { flatten, topLevelIds } from "./selection.js";

const clipboardSchema = z
  .object({
    kind: z.literal("agent-canvas"),
    version: z.literal(CLIPBOARD_SCHEMA_VERSION),
    sourceDocumentId: z.string().min(1).max(160),
    rootIds: z.array(z.string().min(1).max(160)).max(500),
    dependencyRootIds: z.array(z.string().min(1).max(160)).max(500),
    nodes: z.record(sceneNodeSchema),
    componentFamilies: z.record(componentFamilySchema),
    connectors: z.record(connectorSchema),
    figureSources: z.record(figureSourceSchema),
    captureSources: z.record(captureSourceSchema),
  })
  .strict()
  .refine(
    (value) =>
      value.rootIds.length > 0 || Object.keys(value.connectors).length > 0,
    { message: "Clipboard needs at least one node or connector" },
  );

const CONTAINER_TYPES = new Set<SceneNode["type"]>([
  "Frame",
  "Stack",
  "Group",
  "Component",
]);

export interface PastePlan {
  operations: SceneOperation[];
  selectedIds: string[];
  selectedConnectorIds: string[];
  targetParentId: string | null;
}

export function createClipboardPayload(
  document: DocumentView,
  selected: string[],
  selectedConnectors: string[] = [],
): CanvasClipboardPayload {
  const rootIds = topLevelIds(document, selected);
  if (!rootIds.length && !selectedConnectors.length) {
    throw new Error("Select at least one node or connector to copy");
  }
  const included = new Set<string>();
  const families = new Set<string>();
  const addSubtree = (id: string) => {
    descendantIds(document.scene, id).forEach((nodeId) => included.add(nodeId));
  };
  rootIds.forEach(addSubtree);

  let changed = true;
  while (changed) {
    changed = false;
    [...included].forEach((id) => {
      const familyId = document.scene.nodes[id]?.componentFamily;
      if (familyId && !families.has(familyId)) {
        families.add(familyId);
        changed = true;
      }
    });
    [...families].forEach((familyId) => {
      const family = document.scene.componentFamilies[familyId];
      if (!family) throw new Error(`Missing component family ${familyId}`);
      family.variants.forEach((variantId) => {
        const before = included.size;
        addSubtree(variantId);
        if (included.size !== before) changed = true;
      });
      Object.values(family.properties).forEach((property) => {
        if (
          property.type === "instance-swap" &&
          property.allowedFamilyId &&
          !families.has(property.allowedFamilyId)
        ) {
          families.add(property.allowedFamilyId);
          changed = true;
        }
      });
    });
  }

  const orderedIds = flatten(document)
    .map((node) => node.id)
    .filter((id) => included.has(id));
  const selectedIds = new Set(rootIds.flatMap((id) => descendantIds(document.scene, id)));
  const dependencyIds = new Set(
    orderedIds.filter((id) => !selectedIds.has(id)),
  );
  const dependencyRootIds = orderedIds.filter(
    (id) =>
      dependencyIds.has(id) &&
      !dependencyIds.has(document.scene.nodes[id].parentId ?? ""),
  );
  const nodes = Object.fromEntries(
    orderedIds.map((id) => [id, structuredClone(document.scene.nodes[id])]),
  );
  const componentFamilies = Object.fromEntries(
    [...families].map((id) => [
      id,
      structuredClone(document.scene.componentFamilies[id]),
    ]),
  );
  const connectors = Object.fromEntries(
    Object.values(document.scene.connectors)
      .filter((connector) => {
        if (selectedConnectors.includes(connector.id)) return true;
        if (
          connector.start.kind !== "magnet" ||
          connector.end.kind !== "magnet"
        ) {
          return false;
        }
        return (
          selectedIds.has(connector.start.nodeId) &&
          selectedIds.has(connector.end.nodeId)
        );
      })
      .map((connector) => [connector.id, structuredClone(connector)]),
  );
  const figureSourceIds = new Set(
    Object.values(nodes)
      .map((node) => node.figureSourceId)
      .filter((id): id is string => Boolean(id)),
  );
  const figureSources = Object.fromEntries(
    [...figureSourceIds].map((id) => {
      const source = document.scene.figureSources[id];
      if (!source) throw new Error(`Missing figure source ${id}`);
      return [id, structuredClone(source)];
    }),
  );
  const captureSourceIds = new Set(
    Object.values(nodes)
      .map((node) => node.captureSourceId)
      .filter((id): id is string => Boolean(id)),
  );
  const captureSources = Object.fromEntries(
    [...captureSourceIds].map((id) => {
      const source = document.scene.captureSources[id];
      if (!source) throw new Error(`Missing capture source ${id}`);
      return [id, structuredClone(source)];
    }),
  );

  return validateClipboardPayload({
    kind: "agent-canvas",
    version: CLIPBOARD_SCHEMA_VERSION,
    sourceDocumentId: document.id,
    rootIds,
    dependencyRootIds,
    nodes,
    componentFamilies,
    connectors,
    figureSources,
    captureSources,
  });
}

export function serializeClipboardPayload(payload: CanvasClipboardPayload) {
  return JSON.stringify(validateClipboardPayload(payload));
}

export function parseClipboardPayload(value: string): CanvasClipboardPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("Clipboard does not contain valid JSON");
  }
  return validateClipboardPayload(parsed);
}

export function validateClipboardPayload(
  value: unknown,
): CanvasClipboardPayload {
  const migratedV2 =
    value &&
    typeof value === "object" &&
    "kind" in value &&
    "version" in value &&
    value.kind === "agent-canvas" &&
    value.version === 1
      ? { ...value, version: 2, connectors: {} }
      : value;
  const migratedV3 =
    migratedV2 &&
    typeof migratedV2 === "object" &&
    "kind" in migratedV2 &&
    "version" in migratedV2 &&
    migratedV2.kind === "agent-canvas" &&
    migratedV2.version === 2
      ? {
          ...migratedV2,
          version: 3,
          figureSources: {},
        }
      : migratedV2;
  const migrated =
    migratedV3 &&
    typeof migratedV3 === "object" &&
    "kind" in migratedV3 &&
    "version" in migratedV3 &&
    migratedV3.kind === "agent-canvas" &&
    migratedV3.version === 3
      ? {
          ...migratedV3,
          version: CLIPBOARD_SCHEMA_VERSION,
          captureSources: {},
        }
      : migratedV3;
  const payload = clipboardSchema.parse(migrated) as CanvasClipboardPayload;
  const entryIds = [...payload.rootIds, ...payload.dependencyRootIds];
  if (new Set(entryIds).size !== entryIds.length) {
    throw new Error("Clipboard roots must be unique");
  }
  const visited = new Set<string>();
  const visit = (id: string, parentId: string | null, isRoot = false) => {
    if (visited.has(id)) throw new Error(`Clipboard contains a cycle at ${id}`);
    const node = payload.nodes[id];
    if (!node) throw new Error(`Clipboard is missing node ${id}`);
    if (node.id !== id) throw new Error(`Clipboard node key differs from ${id}`);
    if (!isRoot && node.parentId !== parentId) {
      throw new Error(`Clipboard parent mismatch for ${id}`);
    }
    visited.add(id);
    node.children.forEach((childId) => visit(childId, id));
  };
  entryIds.forEach((id) => visit(id, payload.nodes[id]?.parentId ?? null, true));
  const extras = Object.keys(payload.nodes).filter((id) => !visited.has(id));
  if (extras.length) {
    throw new Error(`Clipboard contains unreachable nodes: ${extras.join(", ")}`);
  }

  Object.entries(payload.componentFamilies).forEach(([familyId, family]) => {
    if (family.id !== familyId) {
      throw new Error(`Clipboard family key differs from ${family.id}`);
    }
    family.variants.forEach((variantId) => {
      const variant = payload.nodes[variantId];
      if (
        !variant ||
        variant.type !== "Component" ||
        variant.componentFamily !== familyId
      ) {
        throw new Error(`Clipboard is missing component variant ${variantId}`);
      }
    });
    Object.values(family.properties).forEach((property) => {
      if (
        JSON.stringify(Object.keys(property.bindings).sort()) !==
        JSON.stringify([...family.variants].sort())
      ) {
        throw new Error(
          `Clipboard property ${property.id} must bind every family variant`,
        );
      }
      family.variants.forEach((variantId) => {
        const targetId = property.bindings[variantId]?.nodeId;
        const target = targetId ? payload.nodes[targetId] : undefined;
        if (!target || !payloadSubtree(payload, variantId).includes(target.id)) {
          throw new Error(
            `Clipboard is missing ${property.id} binding for ${variantId}`,
          );
        }
        if (property.type === "text" && target.content.text === undefined) {
          throw new Error(`Clipboard text binding ${target.id} is invalid`);
        }
        if (
          property.type === "instance-swap" &&
          (target.type !== "Instance" ||
            target.componentFamily !== property.allowedFamilyId)
        ) {
          throw new Error(`Clipboard swap binding ${target.id} is invalid`);
        }
      });
      if (
        property.type === "instance-swap" &&
        (!property.allowedFamilyId ||
          !payload.componentFamilies[property.allowedFamilyId])
      ) {
        throw new Error(
          `Clipboard is missing dependency family for ${property.id}`,
        );
      }
      if (
        (property.type === "text" &&
          typeof property.defaultValue !== "string") ||
        (property.type === "boolean" &&
          typeof property.defaultValue !== "boolean")
      ) {
        throw new Error(`Clipboard default for ${property.id} is invalid`);
      }
      if (property.type === "instance-swap") {
        const defaultComponent =
          typeof property.defaultValue === "string"
            ? payload.nodes[property.defaultValue]
            : undefined;
        if (
          !defaultComponent ||
          defaultComponent.type !== "Component" ||
          defaultComponent.componentFamily !== property.allowedFamilyId
        ) {
          throw new Error(`Clipboard swap default for ${property.id} is invalid`);
        }
      }
    });
  });
  Object.values(payload.nodes).forEach((node) => {
    if (
      node.figureSourceId &&
      (!payload.figureSources[node.figureSourceId] || node.type !== "Image")
    ) {
      throw new Error(`Clipboard figure source for ${node.id} is invalid`);
    }
    if (node.captureSourceId) {
      if (!payload.captureSources[node.captureSourceId] || !node.captureRole) {
        throw new Error(`Clipboard capture source for ${node.id} is invalid`);
      }
      if (node.captureRole === "reference" && node.type !== "Image") {
        throw new Error(`Clipboard reference ${node.id} must be an image`);
      }
      if (
        (node.captureRole === "audit" || node.captureRole === "alternative") &&
        !CONTAINER_TYPES.has(node.type)
      ) {
        throw new Error(`Clipboard ${node.captureRole} ${node.id} must be a container`);
      }
    } else if (node.captureRole) {
      throw new Error(`Clipboard role on ${node.id} is missing a source`);
    }
    if (node.componentFamily && !payload.componentFamilies[node.componentFamily]) {
      throw new Error(`Clipboard is missing family ${node.componentFamily}`);
    }
    if (
      node.type === "Instance" &&
      (!node.componentSourceId || !payload.nodes[node.componentSourceId])
    ) {
      throw new Error(`Clipboard is missing source for instance ${node.id}`);
    }
    if (node.type === "Instance" && node.componentFamily) {
      const family = payload.componentFamilies[node.componentFamily];
      const source = node.componentSourceId
        ? payload.nodes[node.componentSourceId]
        : undefined;
      if (
        !family ||
        !source ||
        source.type !== "Component" ||
        source.componentFamily !== family.id
      ) {
        throw new Error(`Clipboard source for instance ${node.id} is invalid`);
      }
      Object.entries(node.instanceOverrides).forEach(([propertyId, value]) => {
        const property = family.properties[propertyId];
        const valid =
          property &&
          ((property.type === "text" && typeof value === "string") ||
            (property.type === "boolean" && typeof value === "boolean") ||
            (property.type === "instance-swap" && typeof value === "string"));
        if (!valid) {
          throw new Error(
            `Clipboard override ${propertyId} on ${node.id} is invalid`,
          );
        }
        if (property.type === "instance-swap" && typeof value === "string") {
          const replacement = payload.nodes[value];
          if (
            !replacement ||
            replacement.type !== "Component" ||
            replacement.componentFamily !== property.allowedFamilyId
          ) {
            throw new Error(
              `Clipboard swap override ${propertyId} on ${node.id} is invalid`,
            );
          }
        }
      });
    }
  });
  Object.entries(payload.figureSources).forEach(([id, source]) => {
    if (source.id !== id) {
      throw new Error(`Clipboard figure source key differs from ${source.id}`);
    }
  });
  Object.entries(payload.captureSources).forEach(([id, source]) => {
    if (source.id !== id) {
      throw new Error(`Clipboard capture source key differs from ${source.id}`);
    }
  });
  Object.entries(payload.connectors).forEach(([id, connector]) => {
    if (connector.id !== id) {
      throw new Error(`Clipboard connector key differs from ${connector.id}`);
    }
    for (const endpoint of [connector.start, connector.end]) {
      if (endpoint.kind === "magnet" && !payload.nodes[endpoint.nodeId]) {
        throw new Error(
          `Clipboard connector ${id} is missing endpoint ${endpoint.nodeId}`,
        );
      }
    }
  });
  return payload;
}

export function createPastePlan(
  document: DocumentView,
  payloadValue: unknown,
  selected: string[],
  offset = 24,
  idFactory: () => string = () => crypto.randomUUID(),
): PastePlan {
  const payload = validateClipboardPayload(payloadValue);
  const crossDocument = payload.sourceDocumentId !== document.id;
  const selectedNodeIds = new Set(
    payload.rootIds.flatMap((id) => payloadSubtree(payload, id)),
  );
  const includedNodeIds = crossDocument
    ? new Set(Object.keys(payload.nodes))
    : selectedNodeIds;
  const orderedNodeIds = payloadOrder(payload).filter((id) =>
    includedNodeIds.has(id),
  );
  const nodeIds = new Map(
    orderedNodeIds.map((id) => [id, idFactory()] as const),
  );
  const familyIds = new Map<string, string>(
    crossDocument
      ? Object.keys(payload.componentFamilies).map((id) => [id, idFactory()])
      : [],
  );
  const connectorIds = new Map(
    Object.keys(payload.connectors).map(
      (id) => [id, idFactory()] as const,
    ),
  );
  const figureSourceIds = new Map<string, string>(
    crossDocument
      ? Object.keys(payload.figureSources).map((id) => [id, idFactory()])
      : [],
  );
  const captureSourceIds = new Map<string, string>(
    crossDocument
      ? Object.keys(payload.captureSources).map((id) => [id, idFactory()])
      : [],
  );
  const targetParentId = resolvePasteParent(document, payload, selected);
  const targetParent = targetParentId
    ? document.scene.nodes[targetParentId]
    : null;
  const freeTarget = !targetParent || targetParent.layout.mode === "free";
  const dependencyRoots = new Set(payload.dependencyRootIds);
  const sceneRight = Math.max(
    0,
    ...document.scene.rootIds.map((id) => {
      const rect = nodeRect(document.scene, id);
      return rect.x + rect.width;
    }),
  );
  let dependencyIndex = 0;

  const operations: SceneOperation[] = orderedNodeIds.map((oldId) => {
    const oldNode = payload.nodes[oldId];
    const selectedRoot = payload.rootIds.includes(oldId);
    const dependencyRoot = crossDocument && dependencyRoots.has(oldId);
    const parentId = selectedRoot
      ? targetParentId
      : dependencyRoot
        ? null
        : nodeIds.get(oldNode.parentId ?? "") ?? null;
    const node = remapNode(
      oldNode,
      nodeIds,
      familyIds,
      figureSourceIds,
      captureSourceIds,
      payload.componentFamilies,
    );
    node.children = [];
    node.parentId = parentId;
    if (selectedRoot && freeTarget) {
      node.x += offset;
      node.y += offset;
    }
    if (dependencyRoot) {
      node.x = sceneRight + 80 + dependencyIndex * 48;
      node.y = 80 + dependencyIndex * 48;
      dependencyIndex += 1;
    }
    return { kind: "create", node, parentId };
  });
  if (crossDocument) {
    Object.values(payload.captureSources).forEach((source) => {
      operations.unshift({
        kind: "upsertCaptureSource",
        source: remapCaptureSource(source, captureSourceIds),
      });
    });
    Object.values(payload.figureSources).forEach((source) => {
      operations.unshift({
        kind: "upsertFigureSource",
        source: remapFigureSource(source, figureSourceIds),
      });
    });
    Object.values(payload.componentFamilies).forEach((family) => {
      operations.push({
        kind: "upsertComponentFamily",
        family: remapFamily(family, nodeIds, familyIds),
      });
    });
  }
  Object.values(payload.connectors).forEach((connector) => {
    operations.push({
      kind: "createConnector",
      connector: remapConnector(
        connector,
        nodeIds,
        connectorIds,
        targetParentId,
        offset,
      ),
    });
  });
  if (operations.length > 500) {
    throw new Error("Clipboard selection is too large to paste atomically");
  }
  return {
    operations,
    selectedIds: payload.rootIds.map((id) => nodeIds.get(id)!),
    selectedConnectorIds: [...connectorIds.values()],
    targetParentId,
  };
}

function remapConnector(
  connector: Connector,
  nodeIds: Map<string, string>,
  connectorIds: Map<string, string>,
  targetParentId: string | null,
  offset: number,
): Connector {
  const remapEndpoint = (
    endpoint: Connector["start"],
  ): Connector["start"] =>
    endpoint.kind === "magnet"
      ? {
          ...endpoint,
          nodeId: nodeIds.get(endpoint.nodeId) ?? endpoint.nodeId,
        }
      : {
          ...endpoint,
          x: endpoint.x + offset,
          y: endpoint.y + offset,
        };
  return {
    ...structuredClone(connector),
    id: connectorIds.get(connector.id)!,
    scopeId:
      (connector.scopeId ? nodeIds.get(connector.scopeId) : undefined) ??
      targetParentId,
    start: remapEndpoint(connector.start),
    end: remapEndpoint(connector.end),
  };
}

function resolvePasteParent(
  document: DocumentView,
  payload: CanvasClipboardPayload,
  selected: string[],
): string | null {
  if (selected.length === 1) {
    const selectedNode = document.scene.nodes[selected[0]];
    if (
      selectedNode &&
      !selectedNode.locked &&
      CONTAINER_TYPES.has(selectedNode.type)
    ) {
      return selectedNode.id;
    }
  }
  if (payload.sourceDocumentId === document.id) {
    const parents = new Set(
      payload.rootIds.map((id) => payload.nodes[id].parentId),
    );
    if (parents.size === 1) {
      const parentId = payload.nodes[payload.rootIds[0]].parentId;
      if (parentId === null) return null;
      const parent = document.scene.nodes[parentId];
      if (parent && !parent.locked && CONTAINER_TYPES.has(parent.type)) {
        return parentId;
      }
    }
  }
  return null;
}

function payloadSubtree(payload: CanvasClipboardPayload, id: string): string[] {
  const node = payload.nodes[id];
  if (!node) throw new Error(`Clipboard is missing node ${id}`);
  return [id, ...node.children.flatMap((child) => payloadSubtree(payload, child))];
}

function payloadOrder(payload: CanvasClipboardPayload) {
  return [...payload.rootIds, ...payload.dependencyRootIds].flatMap((id) =>
    payloadSubtree(payload, id),
  );
}

function remapNode(
  node: SceneNode,
  nodeIds: Map<string, string>,
  familyIds: Map<string, string>,
  figureSourceIds: Map<string, string>,
  captureSourceIds: Map<string, string>,
  families: Record<string, ComponentFamily>,
): SceneNode {
  const next = structuredClone(node);
  next.id = nodeIds.get(node.id)!;
  next.parentId = node.parentId ? nodeIds.get(node.parentId) ?? null : null;
  next.children = node.children.map((id) => nodeIds.get(id)!).filter(Boolean);
  if (node.review?.targetNodeId) {
    next.review = { ...node.review, targetNodeId: nodeIds.get(node.review.targetNodeId) ?? node.review.targetNodeId };
  }
  if (node.componentFamily) {
    next.componentFamily =
      familyIds.get(node.componentFamily) ?? node.componentFamily;
  }
  if (node.componentSourceId) {
    next.componentSourceId =
      nodeIds.get(node.componentSourceId) ?? node.componentSourceId;
  }
  if (node.figureSourceId) {
    next.figureSourceId =
      figureSourceIds.get(node.figureSourceId) ?? node.figureSourceId;
  }
  if (node.captureSourceId) {
    next.captureSourceId =
      captureSourceIds.get(node.captureSourceId) ?? node.captureSourceId;
  }
  if (node.componentFamily) {
    const family = families[node.componentFamily];
    Object.entries(next.instanceOverrides).forEach(([propertyId, value]) => {
      const property = family?.properties[propertyId];
      if (property?.type === "instance-swap" && typeof value === "string") {
        next.instanceOverrides[propertyId] = nodeIds.get(value) ?? value;
      }
    });
  }
  return next;
}

function remapFigureSource(
  source: FigureSource,
  figureSourceIds: Map<string, string>,
): FigureSource {
  return {
    ...structuredClone(source),
    id: figureSourceIds.get(source.id)!,
  };
}

function remapCaptureSource(
  source: CaptureSource,
  captureSourceIds: Map<string, string>,
): CaptureSource {
  return {
    ...structuredClone(source),
    id: captureSourceIds.get(source.id)!,
  };
}

function remapFamily(
  family: ComponentFamily,
  nodeIds: Map<string, string>,
  familyIds: Map<string, string>,
): ComponentFamily {
  return {
    ...structuredClone(family),
    id: familyIds.get(family.id)!,
    variants: family.variants.map((id) => nodeIds.get(id)!),
    properties: Object.fromEntries(
      Object.entries(family.properties).map(([propertyId, property]) => [
        propertyId,
        remapProperty(property, nodeIds, familyIds),
      ]),
    ),
  };
}

function remapProperty(
  property: ComponentPropertyDefinition,
  nodeIds: Map<string, string>,
  familyIds: Map<string, string>,
): ComponentPropertyDefinition {
  const next = structuredClone(property);
  next.bindings = Object.fromEntries(
    Object.entries(property.bindings).map(([variantId, binding]) => [
      nodeIds.get(variantId)!,
      { nodeId: nodeIds.get(binding.nodeId)! },
    ]),
  );
  if (next.allowedFamilyId) {
    next.allowedFamilyId =
      familyIds.get(next.allowedFamilyId) ?? next.allowedFamilyId;
  }
  if (next.type === "instance-swap" && typeof next.defaultValue === "string") {
    next.defaultValue =
      nodeIds.get(next.defaultValue) ?? next.defaultValue;
  }
  return next;
}
