import type { CanvasCheckpoint, CanvasProposal, CheckpointSummary, ProposalSummary } from "./workspace.js";

export const SCENE_SCHEMA_VERSION = 5 as const;
export const CLIPBOARD_SCHEMA_VERSION = 4 as const;
export const FIGURE_BUNDLE_VERSION = 1 as const;
export const MAGNET_IDS = ["north", "east", "south", "west"] as const;
export const CAPTURE_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
  "application/pdf",
] as const;
export const CAPTURE_PREVIEW_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
] as const;
export const CAPTURE_ROLES = [
  "reference",
  "audit",
  "alternative",
  "uncertainty",
] as const;

export const NODE_TYPES = [
  "Frame",
  "Stack",
  "Group",
  "Text",
  "Shape",
  "Image",
  "Component",
  "Instance",
] as const;

export type NodeType = (typeof NODE_TYPES)[number];
export type Platform = "web" | "ios" | "shared";
export type Sizing = "fixed" | "hug" | "fill";
export type OperationSource = "ui" | "mcp" | "system";
export type FigureLanguage = "matlab" | "r";
export type HorizontalConstraint =
  | "left"
  | "center"
  | "right"
  | "left-right"
  | "scale";
export type VerticalConstraint =
  | "top"
  | "center"
  | "bottom"
  | "top-bottom"
  | "scale";
export type ComponentPropertyType = "text" | "boolean" | "instance-swap";
export type ComponentPropertyValue = string | boolean;
export type MagnetId = (typeof MAGNET_IDS)[number];
export type CaptureMediaType = (typeof CAPTURE_MEDIA_TYPES)[number];
export type CapturePreviewMediaType =
  (typeof CAPTURE_PREVIEW_MEDIA_TYPES)[number];
export type CaptureRole = (typeof CAPTURE_ROLES)[number];
export type Arrowhead =
  | "none"
  | "open-arrow"
  | "filled-arrow"
  | "diamond";

export interface ScenePoint {
  x: number;
  y: number;
}

export type ConnectorEndpoint =
  | { kind: "magnet"; nodeId: string; magnet: MagnetId }
  | { kind: "point"; x: number; y: number };

export interface ConnectorStroke {
  color: string;
  width: number;
  dash: "solid" | "dashed" | "dotted";
}

export interface ConnectorLabel {
  text: string;
  position: number;
  offset: number;
}

export interface Connector {
  id: string;
  name: string;
  scopeId: string | null;
  start: ConnectorEndpoint;
  end: ConnectorEndpoint;
  routing: "orthogonal";
  stroke: ConnectorStroke;
  startArrow: Arrowhead;
  endArrow: Arrowhead;
  label: ConnectorLabel;
}

export type ConnectorPatch = Partial<
  Pick<Connector, "name" | "routing" | "startArrow" | "endArrow">
> & {
  stroke?: Partial<ConnectorStroke>;
  label?: Partial<ConnectorLabel>;
};

export interface Constraints {
  horizontal: HorizontalConstraint;
  vertical: VerticalConstraint;
}

export interface Layout {
  mode: "free" | "horizontal" | "vertical";
  gap: number;
  padding: number;
  align: "start" | "center" | "end" | "stretch";
  sizingX: Sizing;
  sizingY: Sizing;
  clip: boolean;
}

export interface NodeStyle {
  symbol?: "process" | "decision" | "terminator" | "datastore" | "swimlane";
  fill: string;
  color: string;
  borderColor: string;
  borderWidth: number;
  radius: number;
  opacity: number;
  fontSize: number;
  fontWeight: number;
  /** Named/semantic request; unavailable families retain an explicit fallback. */
  fontFamily?: string;
  textAlign: "left" | "center" | "right";
}

export interface NodeContent {
  text?: string;
  equation?: string;
  diagramSource?: { format: "mermaid" | "dot"; source: string };
  src?: string;
  alt?: string;
}

export interface FigureInputFile {
  path: string;
  sha256: string;
}

export interface FigureRuntime {
  name: string;
  version: string;
  packages: Record<string, string>;
}

export interface FigureSemantics {
  question: string;
  authority: string;
  population: string;
  quantity: string;
  units: string;
  groups: string;
  uncertainty: string;
  transformations: string;
  exclusions: string;
  target: string;
}

export interface FigureRender {
  mediaType: "image/svg+xml";
  svg: string;
  width: number;
  height: number;
  sha256: string;
}

export interface FigureSource {
  id: string;
  name: string;
  language: FigureLanguage;
  sourcePath: string;
  sourceHash: string;
  rerenderCommand?: string;
  inputFiles: FigureInputFile[];
  runtime: FigureRuntime;
  semantics: FigureSemantics;
  render: FigureRender;
  updatedAt: string;
}

export interface FigureBundle {
  version: typeof FIGURE_BUNDLE_VERSION;
  source: Omit<FigureSource, "updatedAt">;
}

export interface FigureExportReceipt {
  frameId: string;
  widthMm: number;
  heightMm: number;
  svgPath: string;
  pdfPath: string;
  provenancePath: string;
  sourceIds: string[];
}

export interface CaptureBlob {
  mediaType: CaptureMediaType;
  dataBase64: string;
  sha256: string;
  byteLength: number;
}

export interface CapturePreview {
  mediaType: CapturePreviewMediaType;
  dataBase64: string;
  sha256: string;
  byteLength: number;
  width: number;
  height: number;
}

export interface CaptureSource {
  id: string;
  name: string;
  original: CaptureBlob;
  preview?: CapturePreview;
  width: number;
  height: number;
  pageNumber?: number;
  pageCount?: number;
  derivation?: CaptureDerivation;
  importedAt: string;
}

export interface CaptureImport {
  id: string;
  name: string;
  original: {
    mediaType: CaptureMediaType;
    dataBase64: string;
    sha256?: string;
  };
  preview?: {
    mediaType: CapturePreviewMediaType;
    dataBase64: string;
    sha256?: string;
    width: number;
    height: number;
  };
  width: number;
  height: number;
  pageNumber?: number;
  pageCount?: number;
  derivation?: CaptureDerivation;
}

export type CaptureTransform =
  | { kind: "crop"; x: number; y: number; width: number; height: number }
  | { kind: "rotate"; degrees: 90 | 180 | 270 }
  | { kind: "perspective"; corners: [ScenePoint, ScenePoint, ScenePoint, ScenePoint]; width: number; height: number };

/** Original evidence is retained byte-for-byte; only the explicit preview is derived. */
export interface CaptureDerivation {
  originalWidth: number;
  originalHeight: number;
  operations: CaptureTransform[];
}

export interface SceneNode {
  id: string;
  name: string;
  type: NodeType;
  parentId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  layout: Layout;
  style: NodeStyle;
  content: NodeContent;
  children: string[];
  platform: Platform;
  componentFamily?: string;
  componentVariant?: string;
  componentSourceId?: string;
  figureSourceId?: string;
  captureSourceId?: string;
  captureRole?: CaptureRole;
  review?: { kind: "comment" | "uncertainty"; status: "open" | "resolved"; targetNodeId?: string };
  /** Copied library provenance; updates are explicit, never a live hidden binding. */
  libraryBindings?: Record<string, number>;
  constraints: Constraints;
  instanceOverrides: Record<string, ComponentPropertyValue>;
  locked?: boolean;
  hidden?: boolean;
}

export type NewSceneNode = Pick<SceneNode, "id" | "name" | "type"> &
  Partial<
    Omit<
      SceneNode,
      | "id"
      | "name"
      | "type"
      | "layout"
      | "style"
      | "content"
      | "children"
      | "constraints"
      | "instanceOverrides"
    >
  > & {
    layout?: Partial<Layout>;
    style?: Partial<NodeStyle>;
    content?: Partial<NodeContent>;
    children?: string[];
    constraints?: Partial<Constraints>;
    instanceOverrides?: Record<string, ComponentPropertyValue>;
  };

export interface ComponentPropertyBinding {
  nodeId: string;
}

export interface ComponentPropertyDefinition {
  id: string;
  name: string;
  type: ComponentPropertyType;
  defaultValue: ComponentPropertyValue;
  bindings: Record<string, ComponentPropertyBinding>;
  allowedFamilyId?: string;
}

export interface ComponentFamily {
  id: string;
  name: string;
  variants: string[];
  properties: Record<string, ComponentPropertyDefinition>;
}

export interface Scene {
  schemaVersion: typeof SCENE_SCHEMA_VERSION;
  rootIds: string[];
  nodes: Record<string, SceneNode>;
  componentFamilies: Record<string, ComponentFamily>;
  connectors: Record<string, Connector>;
  figureSources: Record<string, FigureSource>;
  captureSources: Record<string, CaptureSource>;
}

export type NodePatch = Partial<
  Omit<
    SceneNode,
    | "id"
    | "type"
    | "children"
    | "parentId"
    | "layout"
    | "style"
    | "content"
    | "constraints"
    | "instanceOverrides"
    | "figureSourceId"
    | "captureSourceId"
    | "captureRole"
  >
> & {
  layout?: Partial<Layout>;
  style?: Partial<NodeStyle>;
  content?: Partial<NodeContent>;
  constraints?: Partial<Constraints>;
  instanceOverrides?: Record<string, ComponentPropertyValue>;
  figureSourceId?: string | null;
  captureSourceId?: string | null;
  captureRole?: CaptureRole | null;
};

export type SceneOperation =
  | { kind: "create"; node: NewSceneNode; parentId?: string | null; index?: number }
  | { kind: "update"; id: string; patch: NodePatch }
  | { kind: "move"; ids: string[]; dx: number; dy: number }
  | {
      kind: "resize";
      id: string;
      x?: number;
      y?: number;
      width: number;
      height: number;
    }
  | {
      kind: "reparent";
      ids: string[];
      parentId: string | null;
      index?: number;
      preservePosition?: boolean;
    }
  | { kind: "reorder"; parentId: string | null; ids: string[]; index: number }
  | { kind: "delete"; ids: string[] }
  | { kind: "group"; ids: string[]; groupId: string; name?: string }
  | { kind: "ungroup"; id: string }
  | { kind: "upsertComponentFamily"; family: ComponentFamily }
  | { kind: "setInstanceVariant"; id: string; componentId: string }
  | {
      kind: "upsertComponentProperty";
      familyId: string;
      property: ComponentPropertyDefinition;
    }
  | { kind: "removeComponentProperty"; familyId: string; propertyId: string }
  | {
      kind: "setInstanceProperty";
      id: string;
      propertyId: string;
      value: ComponentPropertyValue;
    }
  | { kind: "clearInstanceProperty"; id: string; propertyId: string }
  | { kind: "createConnector"; connector: Connector }
  | { kind: "updateConnector"; id: string; patch: ConnectorPatch }
  | {
      kind: "reconnectConnector";
      id: string;
      endpoint: "start" | "end";
      value: ConnectorEndpoint;
    }
  | { kind: "deleteConnector"; ids: string[] }
  | { kind: "upsertFigureSource"; source: FigureSource }
  | { kind: "deleteFigureSource"; id: string }
  | { kind: "upsertCaptureSource"; source: CaptureSource }
  | { kind: "deleteCaptureSource"; id: string };

export interface DocumentSnapshot {
  scene: Scene;
  label: string;
  at: string;
  source: OperationSource;
}

export interface CanvasDocument {
  schemaVersion: typeof SCENE_SCHEMA_VERSION;
  id: string;
  name: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  scene: Scene;
  undo: DocumentSnapshot[];
  redo: DocumentSnapshot[];
  archivedAt?: string;
  checkpoints?: Record<string, CanvasCheckpoint>;
  proposals?: Record<string, CanvasProposal>;
}

/** Transport projection: history labels remain available without old scene blobs. */
export type DocumentView = Omit<CanvasDocument, "undo" | "redo" | "checkpoints" | "proposals"> & {
  undo: Omit<DocumentSnapshot, "scene">[];
  redo: Omit<DocumentSnapshot, "scene">[];
  checkpoints?: Record<string, CheckpointSummary>;
  proposals?: Record<string, ProposalSummary>;
};

export interface CanvasClipboardPayload {
  kind: "agent-canvas";
  version: typeof CLIPBOARD_SCHEMA_VERSION;
  sourceDocumentId: string;
  rootIds: string[];
  dependencyRootIds: string[];
  nodes: Record<string, SceneNode>;
  componentFamilies: Record<string, ComponentFamily>;
  connectors: Record<string, Connector>;
  figureSources: Record<string, FigureSource>;
  captureSources: Record<string, CaptureSource>;
}

export interface DocumentSummary {
  id: string;
  name: string;
  revision: number;
  updatedAt: string;
  archivedAt?: string;
}

export interface DocumentChange {
  id: string;
  revision: number;
  label: string;
  source: OperationSource;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const DEFAULT_LAYOUT: Layout = {
  mode: "free",
  gap: 12,
  padding: 0,
  align: "start",
  sizingX: "fixed",
  sizingY: "fixed",
  clip: false,
};

export const DEFAULT_STYLE: NodeStyle = {
  fill: "transparent",
  color: "#17191d",
  borderColor: "transparent",
  borderWidth: 0,
  radius: 0,
  opacity: 1,
  fontSize: 16,
  fontWeight: 400,
  textAlign: "left",
};

export const DEFAULT_CONSTRAINTS: Constraints = {
  horizontal: "left",
  vertical: "top",
};

export const DEFAULT_CONNECTOR_STROKE: ConnectorStroke = {
  color: "#8aa4b8",
  width: 2,
  dash: "solid",
};

export const DEFAULT_CONNECTOR_LABEL: ConnectorLabel = {
  text: "",
  position: 0.5,
  offset: -10,
};

export type NewConnector = Pick<
  Connector,
  "id" | "name" | "scopeId" | "start" | "end"
> &
  Partial<
    Pick<
      Connector,
      "routing" | "stroke" | "startArrow" | "endArrow" | "label"
    >
  >;

export function makeConnector(input: NewConnector): Connector {
  return {
    routing: "orthogonal",
    startArrow: "none",
    endArrow: "open-arrow",
    ...input,
    stroke: { ...DEFAULT_CONNECTOR_STROKE, ...input.stroke },
    label: { ...DEFAULT_CONNECTOR_LABEL, ...input.label },
  };
}

export function makeNode(input: NewSceneNode): SceneNode {
  const {
    layout,
    style,
    content,
    children,
    constraints,
    instanceOverrides,
    ...properties
  } = input;

  return {
    parentId: null,
    x: 0,
    y: 0,
    width: 120,
    height: 40,
    platform: "shared",
    ...properties,
    layout: { ...DEFAULT_LAYOUT, ...layout },
    style: { ...DEFAULT_STYLE, ...style },
    content: { ...content },
    children: [...(children ?? [])],
    constraints: { ...DEFAULT_CONSTRAINTS, ...constraints },
    instanceOverrides: { ...instanceOverrides },
  };
}
