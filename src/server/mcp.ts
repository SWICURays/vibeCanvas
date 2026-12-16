import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import {
  makeConnector,
  makeNode,
  type ConnectorPatch,
  type CaptureImport,
  type FigureBundle,
  type Platform,
  type SceneOperation,
  type Scene,
  type DocumentView,
} from "../shared/types.js";
import { exportFigureFrame } from "./export.js";
import { figureSourceFromBundle, figureSourceSummary } from "./figures.js";
import {
  captureImage,
  captureSourceFromImport,
  captureSourceFromSvg,
  captureSourceSummary,
} from "./captures.js";
import {
  connectorScopeForNode,
  routeConnector,
} from "../domain/connectors.js";
import { planGraphLayout } from "../domain/graph-layout.js";
import { documentView, type DocumentStore } from "./store.js";
import { registerWorkspaceTools } from "./workspace-api.js";
import { registerInspectionTools } from "./inspection.js";
import { registerWorkbenchTools } from "./workbench.js";
import {
  connectorEndpointSchema,
  connectorPatchSchema,
  captureImportSchema,
  figureBundleSchema,
  sceneOperationSchema,
} from "./validation.js";
import { svgFromDataUrl } from "./svg.js";
import { canvasFontManifest } from "./fonts.js";
import { registerProjectTools, scopePageTools } from "./project-api.js";

const EDITOR_ORIGIN =
  process.env.AGENT_CANVAS_ORIGIN ?? "http://127.0.0.1:4173";

const output = (value: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  structuredContent: value,
});

const editorUrl = (documentId: string) =>
  `${EDITOR_ORIGIN}/?document=${encodeURIComponent(documentId)}`;

function sceneReadout(scene: Scene, includeAssetPayloads: boolean) {
  if (includeAssetPayloads) return scene;
  return { ...scene,
    figureSources: Object.fromEntries(Object.entries(scene.figureSources).map(([id, source]) => [id, figureSourceSummary(source)])),
    captureSources: Object.fromEntries(Object.entries(scene.captureSources).map(([id, source]) => [id, captureSourceSummary(source)])),
    assetPayloads: "omitted; use view_capture_source for image evidence, or includeAssetPayloads explicitly",
  };
}

function mutationResult(
  document: DocumentView,
  extra: Record<string, unknown> = {},
) {
  return output({
    documentId: document.id,
    revision: document.revision,
    updatedAt: document.updatedAt,
    undoDepth: document.undo.length,
    redoDepth: document.redo.length,
    editorUrl: editorUrl(document.id),
    ...extra,
  });
}

async function createSvgReference(store: DocumentStore, args: {
  documentId: string; expectedRevision: number; svg: string; name: string;
  alt?: string; parentId?: string | null; platform: Platform;
  x: number; y: number; width?: number; height?: number;
}) {
  const source = await captureSourceFromSvg(args.svg, crypto.randomUUID(), args.name);
  const nodeId = crypto.randomUUID();
  const width = args.width ?? (args.height === undefined ? source.width : args.height * source.width / source.height);
  const height = args.height ?? width * source.height / source.width;
  const document = await store.apply(args.documentId, [
    { kind: "upsertCaptureSource", source },
    { kind: "create", parentId: args.parentId ?? null, node: makeNode({
      id: nodeId, name: args.name, type: "Image", x: args.x, y: args.y, width, height,
      platform: args.platform, captureSourceId: source.id, captureRole: "reference",
      content: { alt: args.alt ?? args.name }, style: { fill: "transparent", radius: 0 },
    }) },
  ], `Import SVG ${args.name}`, args.expectedRevision, "mcp");
  return mutationResult(document, { nodeId, source: captureSourceSummary(source), vectorSourcePreserved: true });
}

export function createAgentCanvasMcpServer(store: DocumentStore): McpServer {
  const server = new McpServer({
    name: "agent-canvas",
    version: "0.1.0",
  });
  scopePageTools(server, store);
  registerProjectTools(server, store);
  registerWorkspaceTools(server, store);
  registerInspectionTools(server, store);
  registerWorkbenchTools(server, store);

  server.registerTool("list_fonts", {
    description: "Discover installed font families and supported normal-style weights on this local runtime. Use these exact family names in style.fontFamily (for example Avenir Next); fonts are loaded on demand from this Mac, not bundled or downloaded. Italic styles are not supported. Missing families retain their requested name with an explicit bundled fallback. Restart Vibe Canvas after installing fonts to refresh the catalogue.",
    inputSchema: z.object({ query: z.string().max(120).default(""), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(50) }).strict(),
    annotations: { readOnlyHint: true },
  }, async ({ query, offset, limit }) => {
    const grouped = new Map<string, { family: string; source: string; weights: number[]; variableWeightRanges: { min: number; max: number }[] }>();
    for (const family of ["DejaVu Sans", "DejaVu Serif"]) grouped.set(family, { family, source: "bundled", weights: [400, 700], variableWeightRanges: [] });
    for (const face of canvasFontManifest().faces) {
      const group = grouped.get(face.family) ?? { family: face.family, source: "installed", weights: [], variableWeightRanges: [] };
      if (!group.weights.includes(face.weight)) group.weights.push(face.weight);
      if (face.minWeight !== face.maxWeight && !group.variableWeightRanges.some((range) => range.min === face.minWeight && range.max === face.maxWeight)) group.variableWeightRanges.push({ min: face.minWeight, max: face.maxWeight });
      grouped.set(face.family, group);
    }
    const fonts = [...grouped.values()].filter((font) => font.family.toLowerCase().includes(query.toLowerCase())).sort((a, b) => a.family.localeCompare(b.family));
    for (const font of fonts) font.weights.sort((a, b) => a - b);
    return output({ fonts: fonts.slice(offset, offset + limit), total: fonts.length, offset, hasMore: offset + limit < fonts.length });
  });

  server.registerTool(
    "list_documents",
    {
      description: "Legacy flat page catalogue. Use list_projects to discover project membership and ordered pages; document IDs are stable page identities.",
      inputSchema: z.object({ includeArchived: z.boolean().default(false) }).strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ includeArchived }) => output({ documents: await store.list(includeArchived) }),
  );

  server.registerTool(
    "list_figure_sources",
    {
      description:
        "List stable scientific figure source identities and bounded provenance without returning the SVG payload.",
      inputSchema: z
        .object({ documentId: z.string().min(1) })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ documentId }) => {
      const document = await store.readView(documentId);
      return output({
        documentId,
        revision: document.revision,
        sources: Object.values(document.scene.figureSources).map(
          figureSourceSummary,
        ),
      });
    },
  );

  server.registerTool(
    "list_capture_sources",
    {
      description:
        "List immutable imported image/PDF evidence and hashes without returning the stored bytes.",
      inputSchema: z.object({ documentId: z.string().min(1) }).strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ documentId }) => {
      const document = await store.readView(documentId);
      return output({
        documentId,
        revision: document.revision,
        sources: Object.values(document.scene.captureSources).map(
          captureSourceSummary,
        ),
      });
    },
  );

  server.registerTool(
    "import_capture_source",
    {
      description:
        "Persist one validated immutable PNG, JPEG, WebP, SVG or PDF capture. SVG stays vector; use create_svg for plain SVG markup without base64. A PDF requires a passive image preview. Optionally create its reference Image in the same atomic revision.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          expectedRevision: z.number().int().positive(),
          source: captureImportSchema,
          node: z
            .object({
              id: z.string().min(1).max(160),
              name: z.string().min(1).max(240),
              parentId: z.string().min(1).max(160).nullable(),
              x: z.number().finite(),
              y: z.number().finite(),
              width: z.number().finite().positive(),
              height: z.number().finite().positive(),
            })
            .strict()
            .optional(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async ({ documentId, expectedRevision, source: sourceInput, node }) => {
      const source = await captureSourceFromImport(sourceInput as CaptureImport);
      const current = await store.readView(documentId);
      if (current.scene.captureSources[source.id]) {
        throw new Error(
          `Capture source ${source.id} already exists; capture sources are immutable`,
        );
      }
      const operations: SceneOperation[] = [
        { kind: "upsertCaptureSource", source },
      ];
      let nodeId: string | undefined;
      if (node) {
        nodeId = node.id;
        operations.push({
          kind: "create",
          parentId: node.parentId,
          node: makeNode({
            ...node,
            type: "Image",
            captureSourceId: source.id,
            captureRole: "reference",
            content: { alt: source.name },
          }),
        });
      }
      const document = await store.apply(
        documentId,
        operations,
        `Import capture ${source.name}`,
        expectedRevision,
        "mcp",
      );
      return mutationResult(document, {
        source: captureSourceSummary(source),
        nodeId,
      });
    },
  );

  server.registerTool(
    "view_capture_source",
    {
      description:
        "Inspect a persisted capture as MCP image evidence. Raster captures return retained pixels; SVG returns a bounded PNG preview without changing the persisted vector source. PDFs return only their retained passive preview.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          sourceId: z.string().min(1),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ documentId, sourceId }) => {
      const document = await store.readView(documentId);
      const source = document.scene.captureSources[sourceId];
      if (!source) throw new Error(`Capture source ${sourceId} does not exist`);
      const visual = await captureImage(source);
      const summary = {
        documentId,
        revision: document.revision,
        source: captureSourceSummary(source),
        ...(visual.rasterizedFrom ? { inspection: { mediaType: visual.mimeType, rasterizedFrom: visual.rasterizedFrom, sourceUnchanged: true } } : {}),
      };
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(summary, null, 2) },
          { type: "image" as const, data: visual.data, mimeType: visual.mimeType },
        ],
        structuredContent: summary,
      };
    },
  );

  server.registerTool(
    "import_figure_bundle",
    {
      description:
        "Import one validated MATLAB or R figure bundle. Creates or updates the stable source and may create its first bound image node in the same atomic revision.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          expectedRevision: z.number().int().positive(),
          bundle: figureBundleSchema,
          node: z
            .object({
              id: z.string().min(1).max(160),
              name: z.string().min(1).max(240),
              parentId: z.string().min(1).max(160).nullable(),
              x: z.number().finite(),
              y: z.number().finite(),
              width: z.number().finite().positive(),
              height: z.number().finite().positive(),
            })
            .strict()
            .optional(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async ({ documentId, expectedRevision, bundle, node }) => {
      const source = figureSourceFromBundle(bundle as FigureBundle);
      const current = await store.readView(documentId);
      const exists = Boolean(current.scene.figureSources[source.id]);
      const operations: SceneOperation[] = [
        { kind: "upsertFigureSource", source },
      ];
      let nodeId: string | undefined;
      if (!exists && node) {
        nodeId = node.id;
        operations.push({
          kind: "create",
          parentId: node.parentId,
          node: makeNode({
            ...node,
            type: "Image",
            figureSourceId: source.id,
            content: { alt: source.name },
          }),
        });
      }
      const document = await store.apply(
        documentId,
        operations,
        exists
          ? `Update figure source ${source.name}`
          : `Import figure source ${source.name}`,
        expectedRevision,
        "mcp",
      );
      return mutationResult(document, {
        source: figureSourceSummary(source),
        created: !exists,
        nodeId,
      });
    },
  );

  server.registerTool(
    "update_figure_source",
    {
      description:
        "Replace one existing figure source render and provenance bundle while preserving every bound canvas node and its geometry.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          expectedRevision: z.number().int().positive(),
          bundle: figureBundleSchema,
        })
        .strict(),
      annotations: { destructiveHint: true },
    },
    async ({ documentId, expectedRevision, bundle }) => {
      const source = figureSourceFromBundle(bundle as FigureBundle);
      const current = await store.readView(documentId);
      if (!current.scene.figureSources[source.id]) {
        throw new Error(`Figure source ${source.id} does not exist`);
      }
      const document = await store.apply(
        documentId,
        [{ kind: "upsertFigureSource", source }],
        `Update figure source ${source.name}`,
        expectedRevision,
        "mcp",
      );
      const boundNodeIds = Object.values(document.scene.nodes)
        .filter((node) => node.figureSourceId === source.id)
        .map((node) => node.id);
      return mutationResult(document, {
        source: figureSourceSummary(source),
        boundNodeIds,
      });
    },
  );

  server.registerTool(
    "export_figure",
    {
      description:
        "Export an explicit frame from the authoritative scene as matching SVG, PDF, and provenance JSON beneath the server-owned export directory.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          frameId: z.string().min(1),
          widthMm: z.number().finite().positive().max(2_000),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ documentId, frameId, widthMm }) => {
      const document = await store.read(documentId);
      return output({
        documentId,
        revision: document.revision,
        export: await exportFigureFrame(document, frameId, widthMm),
      });
    },
  );

  server.registerTool(
    "open_document",
    {
      description:
        "Open the current scene, revision, history metadata and editor URL. Asset payloads are omitted by default; source identities/provenance remain available.",
      inputSchema: z.object({ documentId: z.string().min(1), includeAssetPayloads: z.boolean().default(false) }).strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ documentId, includeAssetPayloads }) => {
      const document = await store.readView(documentId);
      return output({ document: { ...document, scene: sceneReadout(document.scene, includeAssetPayloads) }, editorUrl: editorUrl(documentId) });
    },
  );

  server.registerTool(
    "create_document",
    {
      description: "Legacy alias: create a new single-page project with an empty versioned scene. To add a surface within an existing project use create_page instead.",
      inputSchema: z.object({ name: z.string().trim().min(1).max(120) }).strict(),
      annotations: { destructiveHint: false },
    },
    async ({ name }) => {
      const document = await store.create(name);
      return output({ document: documentView(document), editorUrl: editorUrl(document.id) });
    },
  );

  server.registerTool(
    "get_scene",
    {
      description: "Read the authoritative current scene and revision.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          includeRoutes: z.boolean().default(false),
          includeAssetPayloads: z.boolean().default(false),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ documentId, includeRoutes, includeAssetPayloads }) => {
      const document = await store.readView(documentId);
      return output({
        documentId,
        name: document.name,
        revision: document.revision,
        scene: sceneReadout(document.scene, includeAssetPayloads),
        ...(includeRoutes
          ? {
              routes: Object.fromEntries(
                Object.values(document.scene.connectors).map((connector) => [
                  connector.id,
                  routeConnector(document.scene, connector),
                ]),
              ),
            }
          : {}),
      });
    },
  );

  server.registerTool(
    "apply_operations",
    {
      description:
        "Apply one atomic, validated schema-v5 transaction. Supports nodes, capture roles, constraints, reparenting, component properties, figure sources, first-class connectors, endpoint reconnection, and graph edits. The entire batch rolls back on any invalid operation and becomes one undo step.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          label: z.string().min(1).max(160).default("Agent edit"),
          expectedRevision: z.number().int().positive(),
          operations: z.array(sceneOperationSchema).min(1).max(500),
        })
        .strict(),
      annotations: { destructiveHint: true },
    },
    async ({ documentId, operations, label, expectedRevision }) => {
      const document = await store.apply(
        documentId,
        operations as SceneOperation[],
        label,
        expectedRevision,
        "mcp",
      );
      return mutationResult(document, { operationCount: operations.length });
    },
  );

  server.registerTool(
    "connect_nodes",
    {
      description:
        "Create one first-class orthogonal connector between named node magnets in their shared drawing scope.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          startNodeId: z.string().min(1),
          endNodeId: z.string().min(1),
          startMagnet: z
            .enum(["north", "east", "south", "west"])
            .default("east"),
          endMagnet: z
            .enum(["north", "east", "south", "west"])
            .default("west"),
          name: z.string().trim().min(1).max(240).default("Connector"),
          label: z.string().max(2_000).default(""),
          startArrow: z
            .enum(["none", "open-arrow", "filled-arrow", "diamond"])
            .default("none"),
          endArrow: z
            .enum(["none", "open-arrow", "filled-arrow", "diamond"])
            .default("open-arrow"),
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async (args) => {
      const current = await store.readView(args.documentId);
      const startScope = connectorScopeForNode(
        current.scene,
        args.startNodeId,
      );
      const endScope = connectorScopeForNode(current.scene, args.endNodeId);
      if (startScope !== endScope) {
        throw new Error("Connector endpoints must share one drawing scope");
      }
      const connectorId = crypto.randomUUID();
      const document = await store.apply(
        args.documentId,
        [
          {
            kind: "createConnector",
            connector: makeConnector({
              id: connectorId,
              name: args.name,
              scopeId: startScope,
              start: {
                kind: "magnet",
                nodeId: args.startNodeId,
                magnet: args.startMagnet,
              },
              end: {
                kind: "magnet",
                nodeId: args.endNodeId,
                magnet: args.endMagnet,
              },
              label: { text: args.label, position: 0.5, offset: -10 },
              startArrow: args.startArrow,
              endArrow: args.endArrow,
            }),
          },
        ],
        "Connect nodes",
        args.expectedRevision,
        "mcp",
      );
      return mutationResult(document, {
        connectorId,
        route: routeConnector(document.scene, document.scene.connectors[connectorId]),
      });
    },
  );

  server.registerTool(
    "update_connector",
    {
      description:
        "Update a connector's name, label, stroke, line pattern, or arrowheads without replacing its identity.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          connectorId: z.string().min(1),
          patch: connectorPatchSchema,
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async ({ documentId, connectorId, patch, expectedRevision }) => {
      const document = await store.apply(
        documentId,
        [
          {
            kind: "updateConnector",
            id: connectorId,
            patch: patch as ConnectorPatch,
          },
        ],
        "Update connector",
        expectedRevision,
        "mcp",
      );
      return mutationResult(document, {
        connectorId,
        route: routeConnector(document.scene, document.scene.connectors[connectorId]),
      });
    },
  );

  server.registerTool(
    "reconnect_connector",
    {
      description:
        "Reconnect one connector endpoint to a node magnet or a free point while preserving connector identity and styling.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          connectorId: z.string().min(1),
          endpoint: z.enum(["start", "end"]),
          value: connectorEndpointSchema,
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async ({ documentId, connectorId, endpoint, value, expectedRevision }) => {
      const document = await store.apply(
        documentId,
        [
          {
            kind: "reconnectConnector",
            id: connectorId,
            endpoint,
            value,
          },
        ],
        "Reconnect connector",
        expectedRevision,
        "mcp",
      );
      return mutationResult(document, {
        connectorId,
        endpoint,
        route: routeConnector(document.scene, document.scene.connectors[connectorId]),
      });
    },
  );

  server.registerTool(
    "auto_layout_graph",
    {
      description:
        "Arrange selected graph nodes deterministically left-to-right or top-to-bottom in one undoable transaction. Locked nodes remain anchors.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          nodeIds: z.array(z.string().min(1)).min(1).max(500),
          orientation: z.enum(["left-to-right", "top-to-bottom"]),
          layerSpacing: z.number().finite().positive().optional(),
          siblingSpacing: z.number().finite().nonnegative().optional(),
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async (args) => {
      const current = await store.readView(args.documentId);
      if (current.revision !== args.expectedRevision) {
        throw new Error(
          `Revision conflict: expected ${args.expectedRevision}, found ${current.revision}`,
        );
      }
      const operations = planGraphLayout(current.scene, args.nodeIds, {
        orientation: args.orientation,
        layerSpacing: args.layerSpacing,
        siblingSpacing: args.siblingSpacing,
      });
      if (!operations.length) {
        return mutationResult(current, {
          orientation: args.orientation,
          operationCount: 0,
        });
      }
      const document = await store.apply(
        args.documentId,
        operations,
        args.orientation === "left-to-right"
          ? "Auto-layout graph left to right"
          : "Auto-layout graph top to bottom",
        args.expectedRevision,
        "mcp",
      );
      return mutationResult(document, {
        orientation: args.orientation,
        operationCount: operations.length,
      });
    },
  );

  server.registerTool(
    "reparent_nodes",
    {
      description:
        "Reparent an ordered block through the editor's canonical operation boundary. World geometry is preserved for free targets; stack targets own final placement.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          ids: z.array(z.string().min(1)).min(1).max(500),
          parentId: z.string().min(1).nullable(),
          index: z.number().int().nonnegative().optional(),
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: true },
    },
    async ({ documentId, ids, parentId, index, expectedRevision }) => {
      const document = await store.apply(
        documentId,
        [
          {
            kind: "reparent",
            ids,
            parentId,
            index,
            preservePosition: true,
          },
        ],
        "Reparent nodes",
        expectedRevision,
        "mcp",
      );
      return mutationResult(document, { ids, parentId, index });
    },
  );

  server.registerTool(
    "define_component_property",
    {
      description:
        "Add, rename, or rebind one typed text, visibility, or instance-swap property across every variant in a component family.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          familyId: z.string().min(1),
          propertyId: z.string().min(1),
          name: z.string().min(1).max(240),
          type: z.enum(["text", "boolean", "instance-swap"]),
          defaultValue: z.union([z.string().max(200_000), z.boolean()]),
          bindings: z
            .array(
              z
                .object({
                  variantId: z.string().min(1),
                  nodeId: z.string().min(1),
                })
                .strict(),
            )
            .min(1)
            .max(100),
          allowedFamilyId: z.string().min(1).optional(),
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async (args) => {
      const document = await store.apply(
        args.documentId,
        [
          {
            kind: "upsertComponentProperty",
            familyId: args.familyId,
            property: {
              id: args.propertyId,
              name: args.name,
              type: args.type,
              defaultValue: args.defaultValue,
              bindings: Object.fromEntries(
                args.bindings.map(({ variantId, nodeId }) => [
                  variantId,
                  { nodeId },
                ]),
              ),
              allowedFamilyId: args.allowedFamilyId,
            },
          },
        ],
        "Define component property",
        args.expectedRevision,
        "mcp",
      );
      return mutationResult(document, {
        familyId: args.familyId,
        propertyId: args.propertyId,
      });
    },
  );

  server.registerTool(
    "set_instance_property",
    {
      description:
        "Set or clear one typed component-property override on an instance without detaching it from its source. Provide value or set clear to true.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          instanceId: z.string().min(1),
          propertyId: z.string().min(1),
          value: z.union([z.string().max(200_000), z.boolean()]).optional(),
          clear: z.boolean().default(false),
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async ({
      documentId,
      instanceId,
      propertyId,
      value,
      clear,
      expectedRevision,
    }) => {
      // Keep the root schema an object: SDK catalogue conversion drops the
      // properties of root Zod refinements. Cross-field validation stays here.
      if (!clear && value === undefined)
        throw new Error("Provide value or set clear to true");
      const operation: SceneOperation = clear
        ? { kind: "clearInstanceProperty", id: instanceId, propertyId }
        : {
            kind: "setInstanceProperty",
            id: instanceId,
            propertyId,
            value: value!,
          };
      const document = await store.apply(
        documentId,
        [operation],
        clear ? "Clear instance property" : "Set instance property",
        expectedRevision,
        "mcp",
      );
      return mutationResult(document, { instanceId, propertyId, cleared: clear });
    },
  );

  server.registerTool(
    "create_platform_frame",
    {
      description:
        "Create a web or iOS frame through the same atomic operation boundary as the editor.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          platform: z.enum(["web", "ios"]),
          name: z.string().min(1).max(240).optional(),
          x: z.number().finite().default(100),
          y: z.number().finite().default(100),
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async ({ documentId, platform, name, x, y, expectedRevision }) => {
      const id = crypto.randomUUID();
      const node = makeNode({
        id,
        name: name ?? `${platform === "ios" ? "iOS" : "Web"} frame`,
        type: "Frame",
        x,
        y,
        width: platform === "ios" ? 390 : 1280,
        height: platform === "ios" ? 844 : 800,
        platform: platform as Platform,
        style: {
          fill: "#ffffff",
          borderColor: "#d8dce5",
          borderWidth: 1,
          radius: platform === "ios" ? 38 : 12,
        },
        layout: { clip: true },
      });
      const document = await store.apply(
        documentId,
        [{ kind: "create", node }],
        `Create ${platform} frame`,
        expectedRevision,
        "mcp",
      );
      return mutationResult(document, { nodeId: id });
    },
  );

  server.registerTool(
    "create_component_variant",
    {
      description:
        "Create an explicit component-family variant for web or iOS in one transaction.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          familyId: z.string().min(1),
          familyName: z.string().min(1).max(240),
          platform: z.enum(["web", "ios"]),
          variant: z.string().min(1).max(120).optional(),
          name: z.string().min(1).max(240),
          parentId: z.string().min(1).nullable().optional(),
          x: z.number().finite().default(0),
          y: z.number().finite().default(0),
          width: z.number().positive().default(180),
          height: z.number().positive().default(48),
          text: z.string().max(10_000).default("Button"),
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async (args) => {
      const currentDocument = await store.readView(args.documentId);
      if (
        args.expectedRevision !== undefined &&
        currentDocument.revision !== args.expectedRevision
      ) {
        throw new Error(
          `Revision conflict: expected ${args.expectedRevision}, found ${currentDocument.revision}`,
        );
      }
      const id = crypto.randomUUID();
      const current = currentDocument.scene.componentFamilies[args.familyId];
      const variants = [...new Set([...(current?.variants ?? []), id])];
      const operations: SceneOperation[] = [
        {
          kind: "upsertComponentFamily",
          family: {
            id: args.familyId,
            name: args.familyName,
            variants,
            properties: current?.properties ?? {},
          },
        },
        {
          kind: "create",
          parentId: args.parentId ?? null,
          node: makeNode({
            id,
            name: args.name,
            type: "Component",
            x: args.x,
            y: args.y,
            width: args.width,
            height: args.height,
            platform: args.platform,
            componentFamily: args.familyId,
            componentVariant: args.variant ?? args.platform,
            content: { text: args.text },
            style: {
              fill: "#315bd9",
              color: "#ffffff",
              radius: args.platform === "ios" ? 14 : 8,
              textAlign: "center",
              fontWeight: 650,
            },
          }),
        },
      ];
      const document = await store.apply(
        args.documentId,
        operations,
        "Create component variant",
        args.expectedRevision,
        "mcp",
      );
      return mutationResult(document, { nodeId: id, familyId: args.familyId });
    },
  );

  server.registerTool(
    "instantiate_component",
    {
      description: "Create an editable instance linked to an explicit component variant.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          componentId: z.string().min(1),
          parentId: z.string().min(1).nullable().optional(),
          x: z.number().finite().default(0),
          y: z.number().finite().default(0),
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async ({ documentId, componentId, parentId, x, y, expectedRevision }) => {
      const currentDocument = await store.readView(documentId);
      const source = currentDocument.scene.nodes[componentId];
      if (!source || source.type !== "Component") throw new Error("Component not found");
      const id = crypto.randomUUID();
      const node = makeNode({
        ...structuredClone(source),
        id,
        name: `${source.name} instance`,
        type: "Instance",
        parentId: parentId ?? null,
        children: [],
        x,
        y,
        componentSourceId: componentId,
      });
      const document = await store.apply(
        documentId,
        [{ kind: "create", node, parentId: parentId ?? null }],
        "Instantiate component",
        expectedRevision,
        "mcp",
      );
      return mutationResult(document, { nodeId: id, componentId });
    },
  );

  server.registerTool(
    "switch_instance_variant",
    {
      description:
        "Switch an instance to another variant in the same component family.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          instanceId: z.string().min(1),
          componentId: z.string().min(1),
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async ({ documentId, instanceId, componentId, expectedRevision }) => {
      const document = await store.apply(
        documentId,
        [{ kind: "setInstanceVariant", id: instanceId, componentId }],
        "Switch component variant",
        expectedRevision,
        "mcp",
      );
      return mutationResult(document, { instanceId, componentId });
    },
  );

  server.registerTool(
    "create_svg",
    {
      description:
        "Render supplied passive SVG markup directly as a vector-backed Image node. Preserves exact source bytes, gradients, paths and text through persistence and SVG/PDF export; no PNG conversion. Canvas geometry is editable, individual SVG paths are not decomposed into scene nodes. External resources, scripts and active content are forbidden. Source needs intrinsic width/height or viewBox. Optional width/height set Canvas display size; omitted sizes preserve source aspect ratio.",
      inputSchema: z.object({
        documentId: z.string().min(1),
        expectedRevision: z.number().int().positive(),
        svg: z.string().min(1).max(8 * 1024 * 1024),
        name: z.string().min(1).max(240).default("Imported SVG"),
        parentId: z.string().min(1).nullable().optional(),
        platform: z.enum(["web", "ios", "shared"]).default("shared"),
        x: z.number().finite().default(0),
        y: z.number().finite().default(0),
        width: z.number().finite().positive().max(100_000).optional(),
        height: z.number().finite().positive().max(100_000).optional(),
      }).strict(),
      annotations: { destructiveHint: false },
    },
    async (args) => createSvgReference(store, args),
  );

  server.registerTool(
    "create_image_reference",
    {
      description:
        "Create an editable Image node from a URL or data URL for screenshot audits and comparison flows. SVG data URLs are validated and preserved as vector sources; use create_svg to supply plain SVG markup directly.",
      inputSchema: z
        .object({
          documentId: z.string().min(1),
          name: z.string().min(1).max(240).default("Imported reference"),
          src: z.string().min(1).max(10_000_000),
          alt: z.string().max(2_000).default("Imported design reference"),
          parentId: z.string().min(1).nullable().optional(),
          platform: z.enum(["web", "ios", "shared"]).default("shared"),
          x: z.number().finite().default(0),
          y: z.number().finite().default(0),
          width: z.number().positive(),
          height: z.number().positive(),
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async (args) => {
      const svg = svgFromDataUrl(args.src);
      if (svg !== undefined) return createSvgReference(store, { ...args, svg });
      const id = crypto.randomUUID();
      const document = await store.apply(
        args.documentId,
        [
          {
            kind: "create",
            parentId: args.parentId ?? null,
            node: makeNode({
              id,
              name: args.name,
              type: "Image",
              x: args.x,
              y: args.y,
              width: args.width,
              height: args.height,
              platform: args.platform,
              content: { src: args.src, alt: args.alt },
              style: { fill: "#d8dce5", radius: 8 },
            }),
          },
        ],
        "Import image reference",
        args.expectedRevision,
        "mcp",
      );
      return mutationResult(document, { nodeId: id });
    },
  );

  for (const direction of ["undo", "redo"] as const) {
    server.registerTool(
      direction,
      {
        description: `${direction === "undo" ? "Undo" : "Redo"} one atomic document transaction.`,
        inputSchema: z
          .object({
            documentId: z.string().min(1),
            expectedRevision: z.number().int().positive(),
          })
          .strict(),
        annotations: { destructiveHint: false },
      },
      async ({ documentId, expectedRevision }) => {
        const document = await store.history(
          documentId,
          direction,
          expectedRevision,
          "mcp",
        );
        return mutationResult(document);
      },
    );
  }

  server.registerTool(
    "get_editor_url",
    {
      description: "Return the localhost URL for direct human review.",
      inputSchema: z.object({ documentId: z.string().min(1) }).strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ documentId }) => {
      const document = await store.readView(documentId);
      return output({
        documentId,
        revision: document.revision,
        url: editorUrl(documentId),
      });
    },
  );

  return server;
}
