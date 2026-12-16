import {
  SCENE_SCHEMA_VERSION,
  makeNode,
  type Connector,
  type ConnectorEndpoint,
  type ComponentPropertyDefinition,
  type ComponentPropertyValue,
  type Constraints,
  type Rect,
  type Scene,
  type SceneNode,
  type SceneOperation,
} from "../shared/types.js";
import { validateComponentExpansion } from "./components.js";
import { equationSvg } from "./equations.js";
import { layoutNodeText, measureCanvasText } from "./text.js";

const CONTAINER_TYPES = new Set<SceneNode["type"]>([
  "Frame",
  "Stack",
  "Group",
  "Component",
]);

const clone = <T>(value: T): T => structuredClone(value);
const unique = (ids: string[]) => [...new Set(ids)];

export function emptyScene(): Scene {
  return {
    schemaVersion: SCENE_SCHEMA_VERSION,
    rootIds: [],
    nodes: {},
    componentFamilies: {},
    connectors: {},
    figureSources: {},
    captureSources: {},
  };
}

function siblings(scene: Scene, parentId: string | null): string[] {
  if (parentId === null) return scene.rootIds;
  const parent = scene.nodes[parentId];
  if (!parent) throw new Error(`Parent ${parentId} does not exist`);
  if (!CONTAINER_TYPES.has(parent.type)) {
    throw new Error(`${parent.name} cannot contain child nodes`);
  }
  return parent.children;
}

function textHugSize(node: SceneNode): { width: number; height: number } {
  if (node.content.equation) return equationSvg(node.content.equation, node.style.fontSize, node.style.color);
  const lines = (node.content.text ?? "").split("\n");
  const width = Math.max(8, ...lines.map((line) => measureCanvasText(line, node.style.fontSize, node.style.fontWeight, node.style.fontFamily))) + node.style.borderWidth * 2;
  const layout = layoutNodeText(node, node.layout.sizingX === "hug" ? width : node.width, node.height);
  return {
    width,
    height: Math.max(layout.lineHeight, layout.lines.length * layout.lineHeight) + node.style.borderWidth * 2,
  };
}

function intrinsicSize(
  scene: Scene,
  node: SceneNode,
  visiting = new Set<string>(),
): { width: number; height: number } {
  if (visiting.has(node.id)) return { width: node.width, height: node.height };
  const nextVisiting = new Set(visiting).add(node.id);
  let width = node.width;
  let height = node.height;

  if (node.type === "Text") {
    const text = textHugSize(node);
    if (node.layout.sizingX === "hug") width = text.width;
    if (node.layout.sizingY === "hug") height = text.height;
  }

  if (node.children.length && (node.layout.sizingX === "hug" || node.layout.sizingY === "hug")) {
    const children = node.children.map((id) => intrinsicSize(scene, scene.nodes[id], nextVisiting));
    const horizontal = node.layout.mode === "horizontal";
    const vertical = node.layout.mode === "vertical";
    const gaps = Math.max(0, children.length - 1) * node.layout.gap;
    const contentWidth = horizontal
      ? children.reduce((sum, child) => sum + child.width, 0) + gaps
      : Math.max(0, ...children.map((child) => child.width));
    const contentHeight = vertical
      ? children.reduce((sum, child) => sum + child.height, 0) + gaps
      : Math.max(0, ...children.map((child) => child.height));
    if (node.layout.sizingX === "hug") width = contentWidth + node.layout.padding * 2;
    if (node.layout.sizingY === "hug") height = contentHeight + node.layout.padding * 2;
  }

  return { width: Math.max(1, width), height: Math.max(1, height) };
}

function stackChildRects(scene: Scene, parent: SceneNode): Map<string, Rect> {
  const rects = new Map<string, Rect>();
  const horizontal = parent.layout.mode === "horizontal";
  // A nested fill stack lays out its children in the size allocated by its
  // parent, which can differ from its stored/intrinsic dimensions.
  const parentSize = nodeLocalRect(scene, parent.id);
  const innerWidth = Math.max(0, parentSize.width - parent.layout.padding * 2);
  const innerHeight = Math.max(0, parentSize.height - parent.layout.padding * 2);
  const mainAvailable = horizontal ? innerWidth : innerHeight;
  const crossAvailable = horizontal ? innerHeight : innerWidth;
  const gapTotal = Math.max(0, parent.children.length - 1) * parent.layout.gap;
  const intrinsic = parent.children.map((id) => {
    const node = scene.nodes[id];
    if (!node) throw new Error(`Missing child ${id}`);
    return { node, size: intrinsicSize(scene, node) };
  });
  const fillMain = intrinsic.filter(({ node }) =>
    horizontal ? node.layout.sizingX === "fill" : node.layout.sizingY === "fill",
  );
  const fixedMain = intrinsic
    .filter(({ node }) =>
      horizontal ? node.layout.sizingX !== "fill" : node.layout.sizingY !== "fill",
    )
    .reduce((sum, { size }) => sum + (horizontal ? size.width : size.height), 0);
  const fillMainSize = fillMain.length
    ? Math.max(0, mainAvailable - gapTotal - fixedMain) / fillMain.length
    : 0;

  let cursor = parent.layout.padding;
  for (const { node, size } of intrinsic) {
    const fillsMain = horizontal
      ? node.layout.sizingX === "fill"
      : node.layout.sizingY === "fill";
    const fillsCross =
      parent.layout.align === "stretch" ||
      (horizontal ? node.layout.sizingY === "fill" : node.layout.sizingX === "fill");
    const main = fillsMain ? fillMainSize : horizontal ? size.width : size.height;
    const cross = fillsCross ? crossAvailable : horizontal ? size.height : size.width;
    const crossOffset =
      parent.layout.align === "center"
        ? parent.layout.padding + (crossAvailable - cross) / 2
        : parent.layout.align === "end"
          ? parent.layout.padding + crossAvailable - cross
          : parent.layout.padding;

    rects.set(
      node.id,
      horizontal
        ? { x: cursor, y: crossOffset, width: main, height: cross }
        : { x: crossOffset, y: cursor, width: cross, height: main },
    );
    cursor += main + parent.layout.gap;
  }

  return rects;
}

export function nodeLocalRect(scene: Scene, id: string): Rect {
  const node = scene.nodes[id];
  if (!node) throw new Error(`Node ${id} does not exist`);
  const size = intrinsicSize(scene, node);
  if (!node.parentId) return { x: node.x, y: node.y, ...size };
  const parent = scene.nodes[node.parentId];
  if (!parent || parent.layout.mode === "free") {
    return { x: node.x, y: node.y, ...size };
  }
  const rect = stackChildRects(scene, parent).get(node.id);
  if (!rect) throw new Error(`Node ${id} is not attached to parent ${parent.id}`);
  return rect;
}

export function nodeRect(scene: Scene, id: string): Rect {
  const node = scene.nodes[id];
  if (!node) throw new Error(`Node ${id} does not exist`);
  const local = nodeLocalRect(scene, id);
  if (!node.parentId) return local;
  const parentRect = nodeRect(scene, node.parentId);
  return { ...local, x: parentRect.x + local.x, y: parentRect.y + local.y };
}

export function selectionBounds(scene: Scene, ids: string[]): Rect | null {
  const rects = unique(ids)
    .filter((id) => scene.nodes[id])
    .map((id) => nodeRect(scene, id));
  if (!rects.length) return null;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function removeFromParent(scene: Scene, id: string): void {
  const node = scene.nodes[id];
  if (!node) throw new Error(`Node ${id} does not exist`);
  const list = siblings(scene, node.parentId);
  const index = list.indexOf(id);
  if (index < 0) throw new Error(`Node ${id} is detached from its parent`);
  list.splice(index, 1);
}

function insertIntoParent(
  scene: Scene,
  id: string,
  parentId: string | null,
  index?: number,
): void {
  const list = siblings(scene, parentId);
  const target = index === undefined ? list.length : Math.max(0, Math.min(index, list.length));
  list.splice(target, 0, id);
  scene.nodes[id].parentId = parentId;
}

function descendants(scene: Scene, id: string): string[] {
  const node = scene.nodes[id];
  return node ? [id, ...node.children.flatMap((child) => descendants(scene, child))] : [];
}

export function descendantIds(scene: Scene, id: string): string[] {
  return descendants(scene, id);
}

function assertUnlocked(scene: Scene, ids: string[]): void {
  const locked = unique(ids).find((id) => scene.nodes[id]?.locked);
  if (locked) throw new Error(`Locked node ${locked} cannot be transformed`);
}

function orderedSiblings(scene: Scene, ids: string[]): string[] {
  const deduped = unique(ids);
  if (!deduped.length) throw new Error("An operation needs at least one node");
  deduped.forEach((id) => {
    if (!scene.nodes[id]) throw new Error(`Node ${id} does not exist`);
  });
  const parents = new Set(deduped.map((id) => scene.nodes[id].parentId));
  if (parents.size !== 1) return deduped;
  const list = siblings(scene, scene.nodes[deduped[0]].parentId);
  return list.filter((id) => deduped.includes(id));
}

function reparent(
  scene: Scene,
  ids: string[],
  parentId: string | null,
  index?: number,
  preservePosition = true,
): void {
  const ordered = orderedSiblings(scene, ids);
  assertUnlocked(scene, ordered);
  if (parentId && !scene.nodes[parentId]) throw new Error(`Parent ${parentId} does not exist`);
  if (parentId && scene.nodes[parentId].locked) {
    throw new Error(`Locked node ${parentId} cannot receive children`);
  }
  if (parentId && ordered.some((id) => descendants(scene, id).includes(parentId))) {
    throw new Error("A node cannot be reparented into itself or its descendants");
  }

  const world = new Map(ordered.map((id) => [id, nodeRect(scene, id)]));
  ordered.forEach((id) => removeFromParent(scene, id));
  const target = index ?? siblings(scene, parentId).length;
  ordered.forEach((id, offset) => insertIntoParent(scene, id, parentId, target + offset));

  if (!preservePosition) return;
  const parentWorld = parentId ? nodeRect(scene, parentId) : { x: 0, y: 0 };
  const freeTarget =
    parentId === null || scene.nodes[parentId].layout.mode === "free";
  ordered.forEach((id) => {
    const rect = world.get(id)!;
    scene.nodes[id].x = rect.x - parentWorld.x;
    scene.nodes[id].y = rect.y - parentWorld.y;
    if (freeTarget) {
      scene.nodes[id].width = rect.width;
      scene.nodes[id].height = rect.height;
      scene.nodes[id].layout.sizingX = "fixed";
      scene.nodes[id].layout.sizingY = "fixed";
    }
  });
}

function constrainedAxis(
  position: number,
  size: number,
  oldParentSize: number,
  newParentSize: number,
  constraint: Constraints["horizontal"] | Constraints["vertical"],
): { position: number; size: number } {
  const delta = newParentSize - oldParentSize;
  switch (constraint) {
    case "center":
      return { position: position + delta / 2, size };
    case "right":
    case "bottom":
      return { position: position + delta, size };
    case "left-right":
    case "top-bottom":
      return { position, size: Math.max(1, size + delta) };
    case "scale": {
      const ratio = newParentSize / oldParentSize;
      return {
        position: position * ratio,
        size: Math.max(1, size * ratio),
      };
    }
    default:
      return { position, size };
  }
}

function resizeNode(
  scene: Scene,
  id: string,
  nextRect: Pick<Rect, "x" | "y" | "width" | "height">,
): void {
  const node = scene.nodes[id];
  if (!node) throw new Error(`Node ${id} does not exist`);
  if (node.locked) throw new Error(`Locked node ${id} cannot be resized`);
  const previous = {
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
  };
  Object.assign(node, nextRect);

  if (node.layout.mode !== "free") return;
  for (const childId of node.children) {
    const child = scene.nodes[childId];
    if (!child || child.locked) continue;
    const horizontal = constrainedAxis(
      child.x,
      child.width,
      previous.width,
      nextRect.width,
      child.constraints.horizontal,
    );
    const vertical = constrainedAxis(
      child.y,
      child.height,
      previous.height,
      nextRect.height,
      child.constraints.vertical,
    );
    resizeNode(scene, childId, {
      x: horizontal.position,
      y: vertical.position,
      width: horizontal.size,
      height: vertical.size,
    });
  }
}

function reorder(scene: Scene, parentId: string | null, ids: string[], index: number): void {
  const list = siblings(scene, parentId);
  const requested = unique(ids);
  if (!requested.length) throw new Error("A reorder needs at least one node");
  if (requested.some((id) => !list.includes(id))) {
    throw new Error("Reordered nodes must all be siblings in the target parent");
  }
  const block = list.filter((id) => requested.includes(id));
  const remaining = list.filter((id) => !requested.includes(id));
  const target = Math.max(0, Math.min(index, remaining.length));
  remaining.splice(target, 0, ...block);
  list.splice(0, list.length, ...remaining);
}

function group(scene: Scene, ids: string[], groupId: string, name = "Group"): void {
  if (scene.nodes[groupId]) throw new Error(`Duplicate node ${groupId}`);
  const ordered = orderedSiblings(scene, ids);
  const nodes = ordered.map((id) => scene.nodes[id]);
  const parentId = nodes[0].parentId;
  if (nodes.some((node) => node.parentId !== parentId)) {
    throw new Error("Grouped nodes must share a parent");
  }

  const bounds = selectionBounds(scene, ordered)!;
  const parentWorld = parentId ? nodeRect(scene, parentId) : { x: 0, y: 0 };
  const insertionIndex = Math.min(
    ...nodes.map((node) => siblings(scene, parentId).indexOf(node.id)),
  );
  const groupNode = makeNode({
    id: groupId,
    name,
    type: "Group",
    parentId,
    x: bounds.x - parentWorld.x,
    y: bounds.y - parentWorld.y,
    width: bounds.width,
    height: bounds.height,
    platform: nodes.every((node) => node.platform === nodes[0].platform)
      ? nodes[0].platform
      : "shared",
  });
  scene.nodes[groupId] = groupNode;
  siblings(scene, parentId).splice(insertionIndex, 0, groupId);
  reparent(scene, ordered, groupId, 0, true);
}

function ungroup(scene: Scene, id: string): void {
  const groupNode = scene.nodes[id];
  if (!groupNode || groupNode.type !== "Group") throw new Error(`${id} is not a group`);
  const parentId = groupNode.parentId;
  const index = siblings(scene, parentId).indexOf(id);
  const children = [...groupNode.children];
  reparent(scene, children, parentId, index, true);
  removeFromParent(scene, id);
  delete scene.nodes[id];
}

function setInstanceVariant(scene: Scene, id: string, componentId: string): void {
  const instance = scene.nodes[id];
  const component = scene.nodes[componentId];
  if (!instance || instance.type !== "Instance") throw new Error(`${id} is not an instance`);
  if (!component || component.type !== "Component") {
    throw new Error(`${componentId} is not a component`);
  }
  if (
    !instance.componentFamily ||
    instance.componentFamily !== component.componentFamily
  ) {
    throw new Error("The component variant belongs to another family");
  }

  Object.assign(instance, {
    width: component.width,
    height: component.height,
    platform: component.platform,
    componentVariant: component.componentVariant,
    componentSourceId: component.id,
  });
}

function propertyValueMatches(
  property: ComponentPropertyDefinition,
  value: ComponentPropertyValue,
): boolean {
  if (property.type === "boolean") return typeof value === "boolean";
  return typeof value === "string";
}

function propertyTargetIsValid(
  scene: Scene,
  property: ComponentPropertyDefinition,
  target: SceneNode,
): boolean {
  if (property.type === "text") return target.content.text !== undefined;
  if (property.type === "boolean") return true;
  return (
    target.type === "Instance" &&
    !!property.allowedFamilyId &&
    target.componentFamily === property.allowedFamilyId
  );
}

function setInstanceProperty(
  scene: Scene,
  id: string,
  propertyId: string,
  value: ComponentPropertyValue,
): void {
  const instance = scene.nodes[id];
  if (!instance || instance.type !== "Instance" || !instance.componentFamily) {
    throw new Error(`${id} is not a component instance`);
  }
  const property =
    scene.componentFamilies[instance.componentFamily]?.properties[propertyId];
  if (!property) throw new Error(`Component property ${propertyId} does not exist`);
  if (!propertyValueMatches(property, value)) {
    throw new Error(`Invalid value for component property ${propertyId}`);
  }
  if (property.type === "instance-swap") {
    const component = typeof value === "string" ? scene.nodes[value] : undefined;
    if (
      !component ||
      component.type !== "Component" ||
      component.componentFamily !== property.allowedFamilyId
    ) {
      throw new Error(`Invalid component swap value for ${propertyId}`);
    }
  }
  instance.instanceOverrides[propertyId] = value;
}

function assertFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) throw new Error(`${label} must be finite`);
}

function endpointNodeId(endpoint: ConnectorEndpoint): string | undefined {
  return endpoint.kind === "magnet" ? endpoint.nodeId : undefined;
}

function assertEditableEndpoint(scene: Scene, endpoint: ConnectorEndpoint): void {
  if (endpoint.kind === "point") return;
  const node = scene.nodes[endpoint.nodeId];
  if (!node) throw new Error(`Connector endpoint node ${endpoint.nodeId} does not exist`);
  if (node.locked) throw new Error(`Locked node ${endpoint.nodeId} cannot be connected`);
  if (node.hidden) throw new Error(`Hidden node ${endpoint.nodeId} cannot be connected`);
}

function validateConnector(scene: Scene, connector: Connector): void {
  if (scene.nodes[connector.id]) {
    throw new Error(`Connector identity collides with node ${connector.id}`);
  }
  if (connector.scopeId) {
    const scope = scene.nodes[connector.scopeId];
    if (
      !scope ||
      !CONTAINER_TYPES.has(scope.type) ||
      scope.layout.mode !== "free"
    ) {
      throw new Error(`Connector ${connector.id} has an invalid free-layout scope`);
    }
  }
  for (const [name, endpoint] of [
    ["start", connector.start],
    ["end", connector.end],
  ] as const) {
    if (endpoint.kind === "point") {
      assertFinite(endpoint.x, `${connector.id}.${name}.x`);
      assertFinite(endpoint.y, `${connector.id}.${name}.y`);
      continue;
    }
    const node = scene.nodes[endpoint.nodeId];
    if (!node) {
      throw new Error(
        `Connector ${connector.id} has a missing ${name} node ${endpoint.nodeId}`,
      );
    }
    if (
      connector.scopeId &&
      !descendants(scene, connector.scopeId).includes(endpoint.nodeId)
    ) {
      throw new Error(
        `Connector ${connector.id} crosses its drawing scope`,
      );
    }
  }
  assertFinite(connector.stroke.width, `${connector.id}.stroke.width`);
  if (connector.stroke.width <= 0) {
    throw new Error(`Connector ${connector.id} has an invalid stroke width`);
  }
  assertFinite(connector.label.position, `${connector.id}.label.position`);
  assertFinite(connector.label.offset, `${connector.id}.label.offset`);
  if (connector.label.position < 0 || connector.label.position > 1) {
    throw new Error(`Connector ${connector.id} has an invalid label position`);
  }
}

export function validateScene(scene: Scene): void {
  if (scene.schemaVersion !== SCENE_SCHEMA_VERSION) {
    throw new Error(`Unsupported scene schema ${scene.schemaVersion}`);
  }

  const seen = new Set<string>();
  const visit = (id: string, parentId: string | null) => {
    if (seen.has(id)) throw new Error(`Duplicate or cyclic node ${id}`);
    const node = scene.nodes[id];
    if (!node) throw new Error(`Missing node ${id}`);
    if (node.id !== id) throw new Error(`Node key and identity differ for ${id}`);
    if (node.parentId !== parentId) throw new Error(`Parent mismatch for ${id}`);
    if (new Set(node.children).size !== node.children.length) {
      throw new Error(`Duplicate child in ${id}`);
    }
    if (node.children.length && !CONTAINER_TYPES.has(node.type)) {
      throw new Error(`${node.type} ${id} cannot contain children`);
    }
    [node.x, node.y, node.width, node.height].forEach((value, index) =>
      assertFinite(value, `${id}.${["x", "y", "width", "height"][index]}`),
    );
    if (node.width <= 0 || node.height <= 0) throw new Error(`Invalid size for ${id}`);
    if (node.style.opacity < 0 || node.style.opacity > 1) {
      throw new Error(`Invalid opacity for ${id}`);
    }
    if (node.layout.gap < 0 || node.layout.padding < 0) {
      throw new Error(`Invalid layout spacing for ${id}`);
    }
    if (node.content.equation !== undefined) {
      if (node.type !== "Text") throw new Error(`Equation ${id} must be a Text node`);
      if (node.content.text) throw new Error(`Node ${id} cannot contain both text and equation`);
      equationSvg(node.content.equation, node.style.fontSize, node.style.color);
    }
    if (node.style.symbol && node.type !== "Shape" && node.type !== "Frame") throw new Error(`Process symbol ${id} must be a Shape or Frame`);
    if (node.figureSourceId) {
      if (node.type !== "Image") {
        throw new Error(`Only image nodes may bind figure sources (${id})`);
      }
      if (!scene.figureSources[node.figureSourceId]) {
        throw new Error(
          `Image ${id} references missing figure source ${node.figureSourceId}`,
        );
      }
    }
    if (node.captureSourceId) {
      if (!scene.captureSources[node.captureSourceId]) {
        throw new Error(
          `Node ${id} references missing capture source ${node.captureSourceId}`,
        );
      }
      if (!node.captureRole) {
        throw new Error(`Capture-bound node ${id} needs a capture role`);
      }
      if (node.captureRole === "reference" && node.type !== "Image") {
        throw new Error(`Only image nodes may project capture references (${id})`);
      }
      if (
        (node.captureRole === "audit" || node.captureRole === "alternative") &&
        !CONTAINER_TYPES.has(node.type)
      ) {
        throw new Error(`${node.captureRole} node ${id} must be a container`);
      }
    } else if (node.captureRole) {
      throw new Error(`Capture role on ${id} needs a capture source`);
    }
    seen.add(id);
    node.children.forEach((child) => visit(child, id));
  };

  if (new Set(scene.rootIds).size !== scene.rootIds.length) {
    throw new Error("Duplicate root node");
  }
  scene.rootIds.forEach((id) => visit(id, null));
  const orphans = Object.keys(scene.nodes).filter((id) => !seen.has(id));
  if (orphans.length) throw new Error(`Orphan nodes: ${orphans.join(", ")}`);

  Object.entries(scene.connectors).forEach(([id, connector]) => {
    if (connector.id !== id) {
      throw new Error(`Connector key and identity differ for ${id}`);
    }
    validateConnector(scene, connector);
  });
  Object.entries(scene.figureSources).forEach(([id, source]) => {
    if (source.id !== id) {
      throw new Error(`Figure source key and identity differ for ${id}`);
    }
  });
  Object.entries(scene.captureSources).forEach(([id, source]) => {
    if (source.id !== id) {
      throw new Error(`Capture source key and identity differ for ${id}`);
    }
  });

  Object.values(scene.componentFamilies).forEach((family) => {
    if (new Set(family.variants).size !== family.variants.length) {
      throw new Error(`Duplicate variants in component family ${family.id}`);
    }
    family.variants.forEach((id) => {
      const component = scene.nodes[id];
      if (
        !component ||
        component.type !== "Component" ||
        component.componentFamily !== family.id
      ) {
        throw new Error(`Invalid component variant ${id} in family ${family.id}`);
      }
    });
    Object.entries(family.properties).forEach(([propertyId, property]) => {
      if (property.id !== propertyId) {
        throw new Error(`Component property key differs from ${property.id}`);
      }
      if (!propertyValueMatches(property, property.defaultValue)) {
        throw new Error(`Invalid default for component property ${property.id}`);
      }
      const bindingVariants = Object.keys(property.bindings).sort();
      const familyVariants = [...family.variants].sort();
      if (JSON.stringify(bindingVariants) !== JSON.stringify(familyVariants)) {
        throw new Error(
          `Component property ${property.id} must bind every family variant`,
        );
      }
      family.variants.forEach((variantId) => {
        const binding = property.bindings[variantId];
        const target = binding ? scene.nodes[binding.nodeId] : undefined;
        if (
          !target ||
          !descendants(scene, variantId).includes(target.id) ||
          !propertyTargetIsValid(scene, property, target)
        ) {
          throw new Error(
            `Invalid ${property.type} binding for ${property.id} on ${variantId}`,
          );
        }
      });
      if (property.type === "instance-swap") {
        if (!property.allowedFamilyId) {
          throw new Error(`Instance-swap property ${property.id} needs a family`);
        }
        const defaultComponent =
          typeof property.defaultValue === "string"
            ? scene.nodes[property.defaultValue]
            : undefined;
        if (
          !defaultComponent ||
          defaultComponent.type !== "Component" ||
          defaultComponent.componentFamily !== property.allowedFamilyId
        ) {
          throw new Error(`Invalid default component for ${property.id}`);
        }
      } else if (property.allowedFamilyId) {
        throw new Error(`Only instance-swap properties may allow a family`);
      }
    });
  });
  Object.values(scene.nodes)
    .filter((node) => node.type === "Instance")
    .forEach((instance) => {
      const component = instance.componentSourceId
        ? scene.nodes[instance.componentSourceId]
        : undefined;
      if (
        !component ||
        component.type !== "Component" ||
        component.componentFamily !== instance.componentFamily
      ) {
        throw new Error(`Invalid component source for instance ${instance.id}`);
      }
      const family = scene.componentFamilies[instance.componentFamily!];
      Object.entries(instance.instanceOverrides).forEach(([propertyId, value]) => {
        const property = family.properties[propertyId];
        if (!property || !propertyValueMatches(property, value)) {
          throw new Error(
            `Invalid component property override ${propertyId} on ${instance.id}`,
          );
        }
        if (property.type === "instance-swap") {
          const replacement =
            typeof value === "string" ? scene.nodes[value] : undefined;
          if (
            !replacement ||
            replacement.type !== "Component" ||
            replacement.componentFamily !== property.allowedFamilyId
          ) {
            throw new Error(
              `Invalid instance-swap override ${propertyId} on ${instance.id}`,
            );
          }
        }
      });
    });
  validateComponentExpansion(scene);
}

export function applySceneOperations(scene: Scene, operations: SceneOperation[]): Scene {
  if (!operations.length) throw new Error("An atomic batch needs at least one operation");
  const next = clone(scene);

  for (const operation of operations) {
    switch (operation.kind) {
      case "create": {
        if (next.nodes[operation.node.id]) {
          throw new Error(`Duplicate node ${operation.node.id}`);
        }
        const node = makeNode(operation.node);
        node.children = [];
        node.parentId = operation.parentId ?? operation.node.parentId ?? null;
        next.nodes[node.id] = node;
        insertIntoParent(next, node.id, node.parentId, operation.index);
        break;
      }
      case "update": {
        const node = next.nodes[operation.id];
        if (!node) throw new Error(`Node ${operation.id} does not exist`);
        const patch = operation.patch;
        Object.assign(node, patch, {
          layout: { ...node.layout, ...patch.layout },
          style: { ...node.style, ...patch.style },
          content: { ...node.content, ...patch.content },
          constraints: { ...node.constraints, ...patch.constraints },
          instanceOverrides: {
            ...node.instanceOverrides,
            ...patch.instanceOverrides,
          },
        });
        if (patch.figureSourceId === null) delete node.figureSourceId;
        if (patch.captureSourceId === null) delete node.captureSourceId;
        if (patch.captureRole === null) delete node.captureRole;
        break;
      }
      case "move":
        assertUnlocked(next, operation.ids);
        unique(operation.ids).forEach((id) => {
          const node = next.nodes[id];
          if (!node) throw new Error(`Node ${id} does not exist`);
          node.x += operation.dx;
          node.y += operation.dy;
        });
        break;
      case "resize": {
        const node = next.nodes[operation.id];
        if (!node) throw new Error(`Node ${operation.id} does not exist`);
        resizeNode(next, operation.id, {
          x: operation.x ?? node.x,
          y: operation.y ?? node.y,
          width: operation.width,
          height: operation.height,
        });
        break;
      }
      case "reparent":
        reparent(
          next,
          operation.ids,
          operation.parentId,
          operation.index,
          operation.preservePosition ?? true,
        );
        break;
      case "reorder":
        reorder(next, operation.parentId, operation.ids, operation.index);
        break;
      case "delete": {
        const ids = unique(operation.ids);
        ids.forEach((id) => {
          if (!next.nodes[id]) throw new Error(`Node ${id} does not exist`);
        });
        const deleted = new Set(
          ids
            .filter(
              (id) =>
                !ids.some(
                  (other) =>
                    other !== id && descendants(next, other).includes(id),
                ),
            )
            .flatMap((id) => descendants(next, id)),
        );
        Object.values(next.connectors).forEach((connector) => {
          const startId = endpointNodeId(connector.start);
          const endId = endpointNodeId(connector.end);
          if (
            (connector.scopeId !== null && deleted.has(connector.scopeId)) ||
            (startId && deleted.has(startId)) ||
            (endId && deleted.has(endId))
          ) {
            delete next.connectors[connector.id];
          }
        });
        ids
          .filter(
            (id) =>
              !ids.some(
                (other) => other !== id && descendants(next, other).includes(id),
              ),
          )
          .forEach((id) => {
            removeFromParent(next, id);
            descendants(next, id).forEach((descendant) => delete next.nodes[descendant]);
          });
        break;
      }
      case "group":
        group(next, operation.ids, operation.groupId, operation.name);
        break;
      case "ungroup":
        ungroup(next, operation.id);
        break;
      case "upsertComponentFamily":
        next.componentFamilies[operation.family.id] = clone(operation.family);
        break;
      case "setInstanceVariant":
        setInstanceVariant(next, operation.id, operation.componentId);
        break;
      case "upsertComponentProperty": {
        const family = next.componentFamilies[operation.familyId];
        if (!family) {
          throw new Error(`Component family ${operation.familyId} does not exist`);
        }
        family.properties[operation.property.id] = clone(operation.property);
        break;
      }
      case "removeComponentProperty": {
        const family = next.componentFamilies[operation.familyId];
        if (!family) {
          throw new Error(`Component family ${operation.familyId} does not exist`);
        }
        if (!family.properties[operation.propertyId]) {
          throw new Error(
            `Component property ${operation.propertyId} does not exist`,
          );
        }
        delete family.properties[operation.propertyId];
        Object.values(next.nodes)
          .filter(
            (node) =>
              node.type === "Instance" &&
              node.componentFamily === operation.familyId,
          )
          .forEach((node) => {
            delete node.instanceOverrides[operation.propertyId];
          });
        break;
      }
      case "setInstanceProperty":
        setInstanceProperty(
          next,
          operation.id,
          operation.propertyId,
          operation.value,
        );
        break;
      case "clearInstanceProperty": {
        const instance = next.nodes[operation.id];
        if (!instance || instance.type !== "Instance") {
          throw new Error(`${operation.id} is not a component instance`);
        }
        delete instance.instanceOverrides[operation.propertyId];
        break;
      }
      case "createConnector": {
        const connector = clone(operation.connector);
        if (next.connectors[connector.id] || next.nodes[connector.id]) {
          throw new Error(`Duplicate connector ${connector.id}`);
        }
        assertEditableEndpoint(next, connector.start);
        assertEditableEndpoint(next, connector.end);
        next.connectors[connector.id] = connector;
        break;
      }
      case "updateConnector": {
        const connector = next.connectors[operation.id];
        if (!connector) {
          throw new Error(`Connector ${operation.id} does not exist`);
        }
        const patch = operation.patch;
        Object.assign(connector, patch, {
          stroke: { ...connector.stroke, ...patch.stroke },
          label: { ...connector.label, ...patch.label },
        });
        break;
      }
      case "reconnectConnector": {
        const connector = next.connectors[operation.id];
        if (!connector) {
          throw new Error(`Connector ${operation.id} does not exist`);
        }
        assertEditableEndpoint(next, operation.value);
        connector[operation.endpoint] = clone(operation.value);
        break;
      }
      case "deleteConnector": {
        unique(operation.ids).forEach((id) => {
          if (!next.connectors[id]) {
            throw new Error(`Connector ${id} does not exist`);
          }
          delete next.connectors[id];
        });
        break;
      }
      case "upsertFigureSource":
        next.figureSources[operation.source.id] = clone(operation.source);
        break;
      case "deleteFigureSource": {
        if (!next.figureSources[operation.id]) {
          throw new Error(`Figure source ${operation.id} does not exist`);
        }
        const binding = Object.values(next.nodes).find(
          (node) => node.figureSourceId === operation.id,
        );
        if (binding) {
          throw new Error(
            `Figure source ${operation.id} is still bound to ${binding.id}`,
          );
        }
        delete next.figureSources[operation.id];
        break;
      }
      case "upsertCaptureSource": {
        const existing = next.captureSources[operation.source.id];
        if (
          existing &&
          JSON.stringify(existing) !== JSON.stringify(operation.source)
        ) {
          throw new Error(
            `Capture source ${operation.source.id} is immutable; import a new identity`,
          );
        }
        next.captureSources[operation.source.id] = clone(operation.source);
        break;
      }
      case "deleteCaptureSource": {
        if (!next.captureSources[operation.id]) {
          throw new Error(`Capture source ${operation.id} does not exist`);
        }
        const binding = Object.values(next.nodes).find(
          (node) => node.captureSourceId === operation.id,
        );
        if (binding) {
          throw new Error(
            `Capture source ${operation.id} is still bound to ${binding.id}`,
          );
        }
        delete next.captureSources[operation.id];
        break;
      }
    }
  }

  validateScene(next);
  return next;
}

export function duplicateOperations(scene: Scene, ids: string[]): SceneOperation[] {
  const operations: SceneOperation[] = [];
  const mapping = new Map<string, string>();
  const topLevel = unique(ids)
    .filter((id) => scene.nodes[id])
    .filter((id) => !ids.some((other) => other !== id && descendants(scene, other).includes(id)));
  for (const id of topLevel.flatMap((root) => descendants(scene, root))) {
    mapping.set(id, crypto.randomUUID());
  }
  const copy = (id: string, parentId: string | null, root: boolean, index?: number): string => {
    const source = scene.nodes[id];
    if (!source) throw new Error(`Node ${id} does not exist`);
    const newId = mapping.get(id)!;
    operations.push({
      kind: "create",
      node: {
        ...clone(source),
        id: newId,
        name: `${source.name.slice(0, 235)} copy`,
        children: [],
        x: source.x + (root ? 16 : 0),
        y: source.y + (root ? 16 : 0),
        componentSourceId: source.componentSourceId
          ? mapping.get(source.componentSourceId) ?? source.componentSourceId
          : undefined,
        instanceOverrides: Object.fromEntries(Object.entries(source.instanceOverrides).map(([key, value]) => {
          const property = source.componentFamily ? scene.componentFamilies[source.componentFamily]?.properties[key] : undefined;
          return [key, property?.type === "instance-swap" && typeof value === "string" ? mapping.get(value) ?? value : value];
        })),
        review: source.review ? { ...source.review, targetNodeId: source.review.targetNodeId ? mapping.get(source.review.targetNodeId) ?? source.review.targetNodeId : undefined } : undefined,
      },
      parentId,
      index,
    });
    source.children.forEach((child, childIndex) => copy(child, newId, false, childIndex));
    return newId;
  };

  // A duplicated component remains a fully registered variant. Its property
  // bindings refer to the copied subtree, while external dependencies stay live.
  for (const family of Object.values(scene.componentFamilies)) {
    const copiedVariants = family.variants.filter((id) => mapping.has(id));
    if (!copiedVariants.length) continue;
    if (family.variants.length + copiedVariants.length > 100) {
      throw new Error(`Duplicating these components would exceed 100 variants in ${family.name}`);
    }
    const nextFamily = clone(family);
    nextFamily.variants.push(...copiedVariants.map((id) => mapping.get(id)!));
    for (const property of Object.values(nextFamily.properties)) {
      for (const variant of copiedVariants) {
        property.bindings[mapping.get(variant)!] = {
          nodeId: mapping.get(property.bindings[variant].nodeId)!,
        };
      }
    }
    operations.push({ kind: "upsertComponentFamily", family: nextFamily });
  }
  topLevel.forEach((id) => {
    const node = scene.nodes[id];
    const list = siblings(scene, node.parentId);
    copy(id, node.parentId, true, list.indexOf(id) + 1);
  });
  for (const connector of Object.values(scene.connectors)) {
    const copiedScope = connector.scopeId !== null && mapping.has(connector.scopeId);
    const internal = [connector.start, connector.end].every((endpoint) =>
      endpoint.kind === "magnet" ? mapping.has(endpoint.nodeId) : copiedScope,
    );
    if (!internal) continue;
    const endpoint = (value: ConnectorEndpoint): ConnectorEndpoint => value.kind === "magnet"
      ? { ...value, nodeId: mapping.get(value.nodeId)! }
      : clone(value);
    operations.push({
      kind: "createConnector",
      connector: {
        ...clone(connector), id: crypto.randomUUID(), name: `${connector.name.slice(0, 235)} copy`,
        scopeId: connector.scopeId ? mapping.get(connector.scopeId) ?? connector.scopeId : null,
        start: endpoint(connector.start), end: endpoint(connector.end),
      },
    });
  }
  return operations;
}

export type AlignmentMode =
  | "left"
  | "center"
  | "right"
  | "top"
  | "middle"
  | "bottom"
  | "distribute-x"
  | "distribute-y";

export function alignOperations(
  scene: Scene,
  ids: string[],
  mode: AlignmentMode,
): SceneOperation[] {
  const deduped = unique(ids).filter((id) => scene.nodes[id]);
  const bounds = selectionBounds(scene, deduped);
  if (!bounds || deduped.length < 2) return [];
  const rects = deduped.map((id) => ({ id, rect: nodeRect(scene, id) }));

  if (mode === "distribute-x" || mode === "distribute-y") {
    const axis = mode === "distribute-x" ? "x" : "y";
    const size = mode === "distribute-x" ? "width" : "height";
    const sorted = [...rects].sort((a, b) => a.rect[axis] - b.rect[axis]);
    const total = sorted.reduce((sum, item) => sum + item.rect[size], 0);
    const gap = (bounds[size] - total) / (sorted.length - 1);
    let cursor = bounds[axis];
    return sorted.slice(1, -1).map((item, index) => {
      cursor += sorted[index].rect[size] + gap;
      const delta = cursor - item.rect[axis];
      return {
        kind: "move",
        ids: [item.id],
        dx: axis === "x" ? delta : 0,
        dy: axis === "y" ? delta : 0,
      };
    });
  }

  return rects
    .map(({ id, rect }): SceneOperation | null => {
      const targetX =
        mode === "left"
          ? bounds.x
          : mode === "center"
            ? bounds.x + (bounds.width - rect.width) / 2
            : mode === "right"
              ? bounds.x + bounds.width - rect.width
              : rect.x;
      const targetY =
        mode === "top"
          ? bounds.y
          : mode === "middle"
            ? bounds.y + (bounds.height - rect.height) / 2
            : mode === "bottom"
              ? bounds.y + bounds.height - rect.height
              : rect.y;
      const dx = targetX - rect.x;
      const dy = targetY - rect.y;
      return dx || dy ? { kind: "move", ids: [id], dx, dy } : null;
    })
    .filter((operation): operation is SceneOperation => operation !== null);
}

export function snapSelection(
  scene: Scene,
  ids: string[],
  dx: number,
  dy: number,
  threshold = 6,
): { dx: number; dy: number; guides: { x?: number; y?: number } } {
  const moving = new Set(ids);
  const bounds = selectionBounds(scene, ids);
  if (!bounds) return { dx, dy, guides: {} };
  const candidates = Object.values(scene.nodes)
    .filter((node) => !moving.has(node.id))
    .filter((node) => {
      let parent = node.parentId;
      while (parent) {
        if (moving.has(parent)) return false;
        parent = scene.nodes[parent]?.parentId ?? null;
      }
      return true;
    })
    .map((node) => nodeRect(scene, node.id));

  const movingX = [bounds.x + dx, bounds.x + dx + bounds.width / 2, bounds.x + dx + bounds.width];
  const movingY = [bounds.y + dy, bounds.y + dy + bounds.height / 2, bounds.y + dy + bounds.height];
  const targetX = candidates.flatMap((rect) => [rect.x, rect.x + rect.width / 2, rect.x + rect.width]);
  const targetY = candidates.flatMap((rect) => [rect.y, rect.y + rect.height / 2, rect.y + rect.height]);

  const nearest = (movingValues: number[], targetValues: number[]) => {
    let best: { delta: number; guide: number } | undefined;
    for (const movingValue of movingValues) {
      for (const targetValue of targetValues) {
        const delta = targetValue - movingValue;
        if (
          Math.abs(delta) <= threshold &&
          (!best || Math.abs(delta) < Math.abs(best.delta))
        ) {
          best = { delta, guide: targetValue };
        }
      }
    }
    return best;
  };

  const x = nearest(movingX, targetX);
  const y = nearest(movingY, targetY);
  return {
    dx: dx + (x?.delta ?? 0),
    dy: dy + (y?.delta ?? 0),
    guides: { x: x?.guide, y: y?.guide },
  };
}
