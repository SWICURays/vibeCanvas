import type {
  ComponentPropertyValue,
  Scene,
  SceneNode,
} from "../shared/types.js";

const clone = <T>(value: T): T => structuredClone(value);

function propertyValue(
  instance: SceneNode,
  propertyId: string,
  fallback: ComponentPropertyValue,
) {
  return instance.instanceOverrides[propertyId] ?? fallback;
}

export function projectComponentNode(
  scene: Scene,
  instanceId: string,
  sourceNodeId: string,
): SceneNode {
  const instance = scene.nodes[instanceId];
  const source = scene.nodes[sourceNodeId];
  if (!instance || instance.type !== "Instance") {
    throw new Error(`${instanceId} is not an instance`);
  }
  if (!source || !instance.componentFamily || !instance.componentSourceId) {
    throw new Error(`Instance ${instanceId} has no valid source`);
  }
  return applyComponentProperties(scene, instance, source);
}

function applyComponentProperties(scene: Scene, instance: SceneNode, source: SceneNode): SceneNode {
  const family = scene.componentFamilies[instance.componentFamily!];
  const projected = clone(source);

  for (const property of Object.values(family.properties)) {
    if (property.bindings[instance.componentSourceId!]?.nodeId !== source.id) {
      continue;
    }
    const value = propertyValue(instance, property.id, property.defaultValue);
    if (property.type === "text" && typeof value === "string") {
      projected.content.text = value;
    }
    if (property.type === "boolean" && typeof value === "boolean") {
      projected.hidden = !value;
    }
    if (property.type === "instance-swap" && typeof value === "string") {
      const component = scene.nodes[value];
      if (component?.type === "Component") {
        projected.componentFamily = component.componentFamily;
        projected.componentVariant = component.componentVariant;
        projected.componentSourceId = component.id;
      }
    }
  }
  return projected;
}

export function projectInstanceRoot(scene: Scene, instanceId: string): SceneNode {
  const instance = scene.nodes[instanceId];
  if (!instance || instance.type !== "Instance" || !instance.componentSourceId) {
    throw new Error(`${instanceId} is not a sourced instance`);
  }
  return instanceRoot(scene, instance);
}

function instanceRoot(scene: Scene, instance: SceneNode): SceneNode {
  const source = applyComponentProperties(scene, instance, scene.nodes[instance.componentSourceId!]);
  return {
    ...source,
    id: instance.id,
    name: instance.name,
    type: "Instance",
    parentId: instance.parentId,
    x: instance.x,
    y: instance.y,
    width: instance.width,
    height: instance.height,
    layout: {
      ...source.layout,
      sizingX: instance.layout.sizingX,
      sizingY: instance.layout.sizingY,
    },
    constraints: clone(instance.constraints),
    children: [],
    platform: instance.platform,
    componentFamily: instance.componentFamily,
    componentVariant: instance.componentVariant,
    componentSourceId: instance.componentSourceId,
    instanceOverrides: clone(instance.instanceOverrides),
    locked: instance.locked,
    hidden: Boolean(instance.hidden || source.hidden),
  };
}

export interface SceneProjection {
  /** Read-only rendering projection. Never persist or send it as a scene operation. */
  scene: Scene;
  /** Every generated descendant belongs to its outer, canonical instance. */
  ownerIds: Record<string, string>;
  sourceIds: Record<string, string>;
}

type ProjectionVisitor = (node: SceneNode, sourceId: string, ownerId: string, children: string[]) => void;

function walkProjection(scene: Scene, visit: ProjectionVisitor): void {
  const occupied = new Set(Object.keys(scene.nodes));
  let nextId = 0;
  const generatedId = () => {
    let id: string;
    do { id = `@projection-${nextId++}`; } while (occupied.has(id));
    occupied.add(id);
    return id;
  };
  const walk = (
    original: SceneNode,
    parentId: string | null,
    context: SceneNode | undefined,
    ownerId: string | undefined,
    components: readonly string[],
  ): string => {
    const effective = context ? applyComponentProperties(scene, context, original) : original;
    const id = ownerId ? generatedId() : original.id;
    const owner = ownerId ?? original.id;
    let visual = effective;
    let childIds = original.children;
    let childContext = context;
    let childOwner = ownerId;
    let componentPath = components;
    if (effective.type === "Instance") {
      const sourceId = effective.componentSourceId!;
      if (components.includes(sourceId)) {
        throw new Error(`Component expansion cycle: ${[...components, sourceId].join(" → ")}`);
      }
      visual = instanceRoot(scene, effective);
      childIds = scene.nodes[sourceId].children;
      childContext = effective;
      childOwner = owner;
      componentPath = [...components, sourceId];
    } else if (effective.type === "Component") {
      componentPath = [...components, effective.id];
    }
    const children = childIds.map((child) =>
      walk(scene.nodes[child], id, childContext, childOwner, componentPath),
    );
    visit({ ...visual, id, parentId, children }, original.id, owner, children);
    return id;
  };
  for (const id of scene.rootIds) walk(scene.nodes[id], null, undefined, undefined, []);
}

export function validateComponentExpansion(scene: Scene): void {
  walkProjection(scene, () => undefined);
}

/** Resolves nested instances and all typed overrides once for every renderer. */
export function projectScene(scene: Scene): SceneProjection {
  const nodes: Scene["nodes"] = {};
  const ownerIds: Record<string, string> = {};
  const sourceIds: Record<string, string> = {};
  walkProjection(scene, (node, sourceId, ownerId) => {
    nodes[node.id] = node;
    ownerIds[node.id] = ownerId;
    sourceIds[node.id] = sourceId;
  });
  const connectors = { ...scene.connectors };
  let edgeNumber = 0;
  for (const scope of Object.values(nodes)) {
    const sourceScopeId = scope.type === "Instance" ? scope.componentSourceId! : sourceIds[scope.id];
    if (scope.id === sourceScopeId) continue;
    const sourceToProjected = new Map<string, string>([[sourceScopeId, scope.id]]);
    const collect = (id: string) => {
      sourceToProjected.set(sourceIds[id], id);
      nodes[id].children.forEach(collect);
    };
    scope.children.forEach(collect);
    for (const edge of Object.values(scene.connectors)) {
      if (edge.scopeId !== sourceScopeId) continue;
      let id: string;
      do { id = `@projection-edge-${edgeNumber++}`; } while (connectors[id] || nodes[id]);
      connectors[id] = {
        ...edge, id, scopeId: scope.id,
        start: edge.start.kind === "magnet" ? { ...edge.start, nodeId: sourceToProjected.get(edge.start.nodeId)! } : edge.start,
        end: edge.end.kind === "magnet" ? { ...edge.end, nodeId: sourceToProjected.get(edge.end.nodeId)! } : edge.end,
      };
      ownerIds[id] = ownerIds[scope.id];
      sourceIds[id] = edge.id;
    }
  }
  return { scene: { ...scene, nodes, connectors }, ownerIds, sourceIds };
}
