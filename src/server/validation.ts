import { z } from "zod/v3";
import {
  CAPTURE_MEDIA_TYPES,
  CAPTURE_PREVIEW_MEDIA_TYPES,
  CAPTURE_ROLES,
  FIGURE_BUNDLE_VERSION,
  MAGNET_IDS,
  NODE_TYPES,
  SCENE_SCHEMA_VERSION,
  type CanvasDocument,
  type DocumentView,
  type SceneOperation,
} from "../shared/types.js";

const finite = z.number().finite();
const positive = finite.positive();
const identifier = z.string().min(1).max(160);
const platform = z.enum(["web", "ios", "shared"]);
const sizing = z.enum(["fixed", "hug", "fill"]);
const layoutMode = z.enum(["free", "horizontal", "vertical"]);
const alignment = z.enum(["start", "center", "end", "stretch"]);
const textAlignment = z.enum(["left", "center", "right"]);
const operationSource = z.enum(["ui", "mcp", "system"]);
const horizontalConstraint = z.enum([
  "left",
  "center",
  "right",
  "left-right",
  "scale",
]);
const verticalConstraint = z.enum([
  "top",
  "center",
  "bottom",
  "top-bottom",
  "scale",
]);
const componentPropertyType = z.enum(["text", "boolean", "instance-swap"]);
const componentPropertyValue = z.union([z.string().max(200_000), z.boolean()]);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/i, "Expected a SHA-256 hex digest");
const sourcePath = z.string().min(1).max(4_096);
const base64 = z
  .string()
  .min(4)
  .max(12_000_000)
  .regex(
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/,
    "Expected canonical base64",
  );
const captureRole = z.enum(CAPTURE_ROLES);

export const constraintsSchema = z
  .object({
    horizontal: horizontalConstraint,
    vertical: verticalConstraint,
  })
  .strict();

export const layoutSchema = z
  .object({
    mode: layoutMode,
    gap: finite.nonnegative(),
    padding: finite.nonnegative(),
    align: alignment,
    sizingX: sizing,
    sizingY: sizing,
    clip: z.boolean(),
  })
  .strict();

export const styleSchema = z
  .object({
    symbol: z.enum(["process", "decision", "terminator", "datastore", "swimlane"]).optional(),
    fill: z.string().max(200),
    color: z.string().max(200),
    borderColor: z.string().max(200),
    borderWidth: finite.nonnegative(),
    radius: finite.nonnegative(),
    opacity: finite.min(0).max(1),
    fontSize: positive.max(512),
    fontWeight: finite.min(1).max(1000),
    fontFamily: z.string().trim().min(1).max(120).optional(),
    textAlign: textAlignment,
  })
  .strict();

export const contentSchema = z
  .object({
    text: z.string().max(200_000).optional(),
    equation: z.string().max(2_000).optional(),
    diagramSource: z.object({ format: z.enum(["mermaid", "dot"]), source: z.string().max(100_000) }).strict().optional(),
    src: z.string().max(10_000_000).optional(),
    alt: z.string().max(2_000).optional(),
  })
  .strict();

const nodeProperties = {
  id: identifier,
  name: z.string().min(1).max(240),
  type: z.enum(NODE_TYPES),
  parentId: identifier.nullable(),
  x: finite,
  y: finite,
  width: positive,
  height: positive,
  layout: layoutSchema,
  style: styleSchema,
  content: contentSchema,
  children: z.array(identifier),
  platform,
  componentFamily: identifier.optional(),
  componentVariant: identifier.optional(),
  componentSourceId: identifier.optional(),
  figureSourceId: identifier.optional(),
  captureSourceId: identifier.optional(),
  captureRole: captureRole.optional(),
  review: z.object({ kind: z.enum(["comment", "uncertainty"]), status: z.enum(["open", "resolved"]), targetNodeId: identifier.optional() }).strict().optional(),
  libraryBindings: z.record(z.number().int().positive()).refine((bindings) => Object.keys(bindings).length <= 100, "Too many library bindings").optional(),
  constraints: constraintsSchema,
  instanceOverrides: z.record(componentPropertyValue),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
};

export const sceneNodeSchema = z.object(nodeProperties).strict().refine((node) => !(node.content.text?.trim() && node.content.equation?.trim()), "A node cannot contain both text and equation content");

export const newSceneNodeSchema = z
  .object({
    id: nodeProperties.id,
    name: nodeProperties.name,
    type: nodeProperties.type,
    parentId: nodeProperties.parentId.optional(),
    x: nodeProperties.x.optional(),
    y: nodeProperties.y.optional(),
    width: nodeProperties.width.optional(),
    height: nodeProperties.height.optional(),
    layout: layoutSchema.partial().strict().optional(),
    style: styleSchema.partial().strict().optional(),
    content: contentSchema.optional(),
    children: z.array(identifier).max(0).optional(),
    platform: nodeProperties.platform.optional(),
    componentFamily: nodeProperties.componentFamily,
    componentVariant: nodeProperties.componentVariant,
    componentSourceId: nodeProperties.componentSourceId,
    figureSourceId: nodeProperties.figureSourceId,
    captureSourceId: nodeProperties.captureSourceId,
    captureRole: nodeProperties.captureRole,
    review: nodeProperties.review,
    libraryBindings: nodeProperties.libraryBindings,
    constraints: constraintsSchema.partial().strict().optional(),
    instanceOverrides: z.record(componentPropertyValue).optional(),
    locked: nodeProperties.locked,
    hidden: nodeProperties.hidden,
  })
  .strict();

export const nodePatchSchema = z
  .object({
    name: z.string().min(1).max(240).optional(),
    x: finite.optional(),
    y: finite.optional(),
    width: positive.optional(),
    height: positive.optional(),
    layout: layoutSchema.partial().strict().optional(),
    style: styleSchema.partial().strict().optional(),
    content: contentSchema.partial().strict().optional(),
    platform: platform.optional(),
    componentFamily: identifier.optional(),
    componentVariant: identifier.optional(),
    componentSourceId: identifier.optional(),
    figureSourceId: identifier.nullable().optional(),
    captureSourceId: identifier.nullable().optional(),
    captureRole: captureRole.nullable().optional(),
    review: nodeProperties.review,
    libraryBindings: nodeProperties.libraryBindings,
    constraints: constraintsSchema.partial().strict().optional(),
    instanceOverrides: z.record(componentPropertyValue).optional(),
    locked: z.boolean().optional(),
    hidden: z.boolean().optional(),
  })
  .strict();

export const componentPropertySchema = z
  .object({
    id: identifier,
    name: z.string().min(1).max(240),
    type: componentPropertyType,
    defaultValue: componentPropertyValue,
    bindings: z.record(
      z
        .object({
          nodeId: identifier,
        })
        .strict(),
    ),
    allowedFamilyId: identifier.optional(),
  })
  .strict();

export const componentFamilySchema = z
  .object({
    id: identifier,
    name: z.string().min(1).max(240),
    variants: z.array(identifier).max(100),
    properties: z.record(componentPropertySchema),
  })
  .strict();

export const connectorEndpointSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("magnet"),
      nodeId: identifier,
      magnet: z.enum(MAGNET_IDS),
    })
    .strict(),
  z
    .object({
      kind: z.literal("point"),
      x: finite,
      y: finite,
    })
    .strict(),
]);

export const connectorStrokeSchema = z
  .object({
    color: z.string().min(1).max(200),
    width: positive.max(64),
    dash: z.enum(["solid", "dashed", "dotted"]),
  })
  .strict();

export const connectorLabelSchema = z
  .object({
    text: z.string().max(10_000),
    position: finite.min(0).max(1),
    offset: finite,
  })
  .strict();

export const connectorSchema = z
  .object({
    id: identifier,
    name: z.string().min(1).max(240),
    scopeId: identifier.nullable(),
    start: connectorEndpointSchema,
    end: connectorEndpointSchema,
    routing: z.literal("orthogonal"),
    stroke: connectorStrokeSchema,
    startArrow: z.enum(["none", "open-arrow", "filled-arrow", "diamond"]),
    endArrow: z.enum(["none", "open-arrow", "filled-arrow", "diamond"]),
    label: connectorLabelSchema,
  })
  .strict();

export const connectorPatchSchema = z
  .object({
    name: z.string().min(1).max(240).optional(),
    routing: z.literal("orthogonal").optional(),
    stroke: connectorStrokeSchema.partial().strict().optional(),
    startArrow: z
      .enum(["none", "open-arrow", "filled-arrow", "diamond"])
      .optional(),
    endArrow: z
      .enum(["none", "open-arrow", "filled-arrow", "diamond"])
      .optional(),
    label: connectorLabelSchema.partial().strict().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "Connector update cannot be empty",
  });

export const figureSourceSchema = z
  .object({
    id: identifier,
    name: z.string().min(1).max(240),
    language: z.enum(["matlab", "r"]),
    sourcePath,
    sourceHash: sha256,
    rerenderCommand: z.string().min(1).max(8_192).optional(),
    inputFiles: z
      .array(
        z
          .object({
            path: sourcePath,
            sha256,
          })
          .strict(),
      )
      .max(100),
    runtime: z
      .object({
        name: z.string().min(1).max(120),
        version: z.string().min(1).max(240),
        packages: z.record(z.string().min(1).max(240)),
      })
      .strict(),
    semantics: z
      .object({
        question: z.string().min(1).max(4_000),
        authority: z.string().min(1).max(4_000),
        population: z.string().min(1).max(4_000),
        quantity: z.string().min(1).max(4_000),
        units: z.string().min(1).max(4_000),
        groups: z.string().min(1).max(4_000),
        uncertainty: z.string().min(1).max(4_000),
        transformations: z.string().min(1).max(4_000),
        exclusions: z.string().min(1).max(4_000),
        target: z.string().min(1).max(4_000),
      })
      .strict(),
    render: z
      .object({
        mediaType: z.literal("image/svg+xml"),
        svg: z
          .string()
          .min(1)
          .max(4_000_000)
          .refine(
            (value) =>
              /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(value),
            "Render must be SVG",
          )
          .refine(
            (value) =>
              !/<\s*(script|foreignObject|iframe|object|embed|audio|video)\b/i.test(
                value,
              ),
            "SVG contains active content",
          )
          .refine(
            (value) => !/\son[a-z]+\s*=/i.test(value),
            "SVG contains an event handler",
          )
          .refine(
            (value) =>
              !/(?:href|src)\s*=\s*["']\s*(?:https?:|\/\/|javascript:|data:text\/html)/i.test(
                value,
              ),
            "SVG contains an external or executable resource",
          )
          .refine(
            (value) => !/<!DOCTYPE|<!ENTITY/i.test(value),
            "SVG contains a document type or entity",
          ),
        width: positive.max(100_000),
        height: positive.max(100_000),
        sha256,
      })
      .strict(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const figureBundleSchema = z
  .object({
    version: z.literal(FIGURE_BUNDLE_VERSION),
    source: figureSourceSchema.omit({ updatedAt: true }),
  })
  .strict();

export const captureBlobSchema = z
  .object({
    mediaType: z.enum(CAPTURE_MEDIA_TYPES),
    dataBase64: base64,
    sha256,
    byteLength: z.number().int().positive().max(8 * 1024 * 1024),
  })
  .strict();

export const capturePreviewSchema = z
  .object({
    mediaType: z.enum(CAPTURE_PREVIEW_MEDIA_TYPES),
    dataBase64: base64,
    sha256,
    byteLength: z.number().int().positive().max(4 * 1024 * 1024),
    width: positive.max(100_000),
    height: positive.max(100_000),
  })
  .strict();

export const captureDerivationSchema = z.object({
  originalWidth: positive.int().max(100_000), originalHeight: positive.int().max(100_000),
  operations: z.array(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("crop"), x: finite.int().nonnegative(), y: finite.int().nonnegative(), width: positive.int(), height: positive.int() }).strict(),
    z.object({ kind: z.literal("rotate"), degrees: z.union([z.literal(90), z.literal(180), z.literal(270)]) }).strict(),
    z.object({ kind: z.literal("perspective"), corners: z.array(z.object({ x: finite, y: finite }).strict()).length(4).transform((points) => [points[0], points[1], points[2], points[3]] as [typeof points[number], typeof points[number], typeof points[number], typeof points[number]]), width: positive.int().max(100_000), height: positive.int().max(100_000) }).strict(),
  ])).min(1).max(12),
}).strict();

export const captureSourceSchema = z
  .object({
    id: identifier,
    name: z.string().min(1).max(240),
    original: captureBlobSchema,
    preview: capturePreviewSchema.optional(),
    width: positive.max(100_000),
    height: positive.max(100_000),
    pageNumber: z.number().int().positive().optional(),
    pageCount: z.number().int().positive().optional(),
    derivation: captureDerivationSchema.optional(),
    importedAt: z.string().datetime(),
  })
  .strict();

export const captureImportSchema = z
  .object({
    id: identifier,
    name: z.string().min(1).max(240),
    original: z
      .object({
        mediaType: z.enum(CAPTURE_MEDIA_TYPES),
        dataBase64: base64,
        sha256: sha256.optional(),
      })
      .strict(),
    preview: z
      .object({
        mediaType: z.enum(CAPTURE_PREVIEW_MEDIA_TYPES),
        dataBase64: base64,
        sha256: sha256.optional(),
        width: positive.max(100_000),
        height: positive.max(100_000),
      })
      .strict()
      .optional(),
    width: positive.max(100_000),
    height: positive.max(100_000),
    pageNumber: z.number().int().positive().optional(),
    pageCount: z.number().int().positive().optional(),
    derivation: captureDerivationSchema.optional(),
  })
  .strict();

export const sceneOperationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("create"),
      node: newSceneNodeSchema,
      parentId: identifier.nullable().optional(),
      index: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("update"),
      id: identifier,
      patch: nodePatchSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("move"),
      ids: z.array(identifier).min(1),
      dx: finite,
      dy: finite,
    })
    .strict(),
  z
    .object({
      kind: z.literal("resize"),
      id: identifier,
      x: finite.optional(),
      y: finite.optional(),
      width: positive,
      height: positive,
    })
    .strict(),
  z
    .object({
      kind: z.literal("reparent"),
      ids: z.array(identifier).min(1),
      parentId: identifier.nullable(),
      index: z.number().int().nonnegative().optional(),
      preservePosition: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("reorder"),
      parentId: identifier.nullable(),
      ids: z.array(identifier).min(1),
      index: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("delete"),
      ids: z.array(identifier).min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("group"),
      ids: z.array(identifier).min(1),
      groupId: identifier,
      name: z.string().min(1).max(240).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("ungroup"), id: identifier }).strict(),
  z
    .object({
      kind: z.literal("upsertComponentFamily"),
      family: componentFamilySchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("setInstanceVariant"),
      id: identifier,
      componentId: identifier,
    })
    .strict(),
  z
    .object({
      kind: z.literal("upsertComponentProperty"),
      familyId: identifier,
      property: componentPropertySchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("removeComponentProperty"),
      familyId: identifier,
      propertyId: identifier,
    })
    .strict(),
  z
    .object({
      kind: z.literal("setInstanceProperty"),
      id: identifier,
      propertyId: identifier,
      value: componentPropertyValue,
    })
    .strict(),
  z
    .object({
      kind: z.literal("clearInstanceProperty"),
      id: identifier,
      propertyId: identifier,
    })
    .strict(),
  z
    .object({
      kind: z.literal("createConnector"),
      connector: connectorSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("updateConnector"),
      id: identifier,
      patch: connectorPatchSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("reconnectConnector"),
      id: identifier,
      endpoint: z.enum(["start", "end"]),
      value: connectorEndpointSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("deleteConnector"),
      ids: z.array(identifier).min(1).max(500),
    })
    .strict(),
  z
    .object({
      kind: z.literal("upsertFigureSource"),
      source: figureSourceSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("deleteFigureSource"),
      id: identifier,
    })
    .strict(),
  z
    .object({
      kind: z.literal("upsertCaptureSource"),
      source: captureSourceSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("deleteCaptureSource"),
      id: identifier,
    })
    .strict(),
]);

export const operationBatchSchema = z
  .object({
    operations: z.array(sceneOperationSchema).min(1).max(500),
    label: z.string().min(1).max(160).default("Edit"),
    expectedRevision: z.number().int().positive(),
  })
  .strict();

export const historyRequestSchema = z
  .object({
    direction: z.enum(["undo", "redo"]),
    expectedRevision: z.number().int().positive(),
  })
  .strict();

export const createDocumentSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
  })
  .strict();

export const figureImportRequestSchema = z
  .object({
    bundle: figureBundleSchema,
    expectedRevision: z.number().int().positive(),
    node: z
      .object({
        id: identifier,
        name: z.string().min(1).max(240),
        parentId: identifier.nullable(),
        x: finite,
        y: finite,
        width: positive,
        height: positive,
      })
      .strict()
      .optional(),
  })
  .strict();

export const figureExportRequestSchema = z
  .object({
    frameId: identifier,
    widthMm: positive.max(2_000),
  })
  .strict();

export const captureImportRequestSchema = z
  .object({
    source: captureImportSchema,
    expectedRevision: z.number().int().positive(),
    node: z
      .object({
        id: identifier,
        name: z.string().min(1).max(240),
        parentId: identifier.nullable(),
        x: finite,
        y: finite,
        width: positive,
        height: positive,
      })
      .strict()
      .optional(),
  })
  .strict();

export const sceneSchema = z
  .object({
    schemaVersion: z.literal(SCENE_SCHEMA_VERSION),
    rootIds: z.array(identifier),
    nodes: z.record(sceneNodeSchema),
    componentFamilies: z.record(componentFamilySchema),
    connectors: z.record(connectorSchema),
    figureSources: z.record(figureSourceSchema),
    captureSources: z.record(captureSourceSchema),
  })
  .strict();

const documentSnapshotSchema = z
  .object({
    scene: sceneSchema,
    label: z.string().min(1).max(160),
    at: z.string().datetime(),
    source: operationSource.default("system"),
  })
  .strict();

export const sceneDiffSchema = z.object({ changes: z.array(z.object({
  entity: z.enum(["node", "connector", "componentFamily", "figureSource", "captureSource"]),
  id: z.string().min(1).max(200), kind: z.enum(["added", "removed", "changed"]), fields: z.array(z.string().max(100)).max(100),
}).strict()).max(50_000) }).strict();

const checkpointSchema = z.object({ id: identifier, name: z.string().trim().min(1).max(120), createdAt: z.string().datetime(), sourceRevision: z.number().int().positive(), scene: sceneSchema }).strict();
const proposalSchema = z.object({ id: identifier, name: z.string().trim().min(1).max(120), createdAt: z.string().datetime(), baseRevision: z.number().int().positive(), baseSceneHash: sha256,
  status: z.enum(["pending", "accepted", "rejected"]), resolvedAt: z.string().datetime().optional(), baseScene: sceneSchema, proposedScene: sceneSchema, diff: sceneDiffSchema,
}).strict();
const boundedRecords = <T extends z.ZodTypeAny>(schema: T) => z.record(schema)
  .refine((value) => Object.keys(value).length <= 50, "At most 50 saved records; remove an old record first")
  .refine((value) => Object.entries(value).every(([key, entry]) => key === entry.id), "Saved record identity does not match its key");

const canvasDocumentSchema = z
  .object({
    schemaVersion: z.literal(SCENE_SCHEMA_VERSION),
    id: identifier,
    name: z.string().min(1).max(120),
    revision: z.number().int().positive(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    scene: sceneSchema,
    undo: z.array(documentSnapshotSchema).max(100),
    redo: z.array(documentSnapshotSchema).max(100),
    archivedAt: z.string().datetime().optional(),
    checkpoints: boundedRecords(checkpointSchema).optional(),
    proposals: boundedRecords(proposalSchema).optional(),
  })
  .strict();

export function parseOperations(value: unknown): SceneOperation[] {
  return z.array(sceneOperationSchema).min(1).max(500).parse(value) as SceneOperation[];
}

export function parseDocument(value: unknown): CanvasDocument {
  return canvasDocumentSchema.parse(value) as CanvasDocument;
}

export function parseDocumentView(value: unknown): DocumentView {
  return canvasDocumentSchema.extend({
    undo: z.array(documentSnapshotSchema.omit({ scene: true })).max(100),
    redo: z.array(documentSnapshotSchema.omit({ scene: true })).max(100),
    checkpoints: boundedRecords(checkpointSchema.omit({ scene: true })).optional(),
    proposals: boundedRecords(proposalSchema.omit({ baseScene: true, proposedScene: true }).extend({ stale: z.boolean().optional() })).optional(),
  }).parse(value) as DocumentView;
}
