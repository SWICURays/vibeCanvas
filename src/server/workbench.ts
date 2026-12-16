import type { Express } from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import {
  composeManuscriptOperations,
  manuscriptPreflight,
} from "../domain/manuscript.js";
import {
  graphExportText,
  graphImportOperations,
} from "../domain/graph-interchange.js";
import {
  processNodeOperations,
  swimlaneOperations,
} from "../domain/process.js";
import { equationOperations, tableOperations } from "../domain/scientific.js";
import type {
  FigureBundle,
  OperationSource,
  Scene,
  SceneOperation,
} from "../shared/types.js";
import { figureSourceFromBundle, figureSourceSummary } from "./figures.js";
import { figureBundleSchema } from "./validation.js";
import { documentView, type DocumentStore } from "./store.js";

const id = z.string().min(1).max(100);
const actionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("compose-manuscript"),
      frameId: id,
      panelIds: z.array(id).min(1).max(26),
      widthMm: z.union([z.literal(85), z.literal(180)]),
      columns: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("process-symbol"),
      id,
      symbol: z.enum(["process", "decision", "terminator", "datastore"]),
      text: z.string().max(2000),
      parentId: id.nullable().optional(),
      x: z.number().finite().optional(),
      y: z.number().finite().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("swimlanes"),
      id,
      lanes: z.array(z.string().min(1).max(240)).min(1).max(12),
      width: z.number().positive().max(10000).optional(),
      laneHeight: z.number().positive().max(2000).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("import-graph"),
      frameId: id,
      source: z.string().min(1).max(100000),
      format: z.enum(["mermaid", "dot"]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("equation"),
      id,
      expression: z.string().min(1).max(2000),
      parentId: id.nullable().optional(),
      fontSize: z.number().positive().max(512).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("table"),
      id,
      rows: z
        .array(z.array(z.string().max(2000)).min(1).max(12))
        .min(1)
        .max(30),
      header: z.boolean().optional(),
      width: z.number().positive().max(5000).optional(),
      parentId: id.nullable().optional(),
    })
    .strict(),
]);
const requestSchema = z
  .object({
    documentId: id,
    expectedRevision: z.number().int().positive(),
    action: actionSchema,
  })
  .strict();
export type WorkbenchAction = z.infer<typeof actionSchema>;
export function workbenchOperations(
  scene: Scene,
  action: z.infer<typeof actionSchema>,
): SceneOperation[] {
  switch (action.kind) {
    case "compose-manuscript":
      return composeManuscriptOperations(scene, action);
    case "process-symbol":
      return processNodeOperations(action);
    case "swimlanes":
      return swimlaneOperations(action);
    case "import-graph":
      return graphImportOperations(scene, action);
    case "equation":
      return equationOperations(action);
    case "table":
      return tableOperations(action);
  }
}
async function applyWorkbench(
  store: DocumentStore,
  input: z.infer<typeof requestSchema>,
  source: OperationSource,
) {
  const current = await store.readView(input.documentId);
  const operations = workbenchOperations(current.scene, input.action);
  return documentView(
    await store.apply(
      input.documentId,
      operations,
      input.action.kind,
      input.expectedRevision,
      source,
    ),
  );
}
export async function proposeFigureRefresh(
  store: DocumentStore,
  documentId: string,
  bundle: FigureBundle,
  expectedRevision: number,
  source: OperationSource,
) {
  const next = figureSourceFromBundle(bundle);
  const current = await store.readView(documentId);
  const previous = current.scene.figureSources[next.id];
  if (!previous)
    throw new Error(
      "A source refresh must use an existing stable figure source ID",
    );
  if (
    JSON.stringify({ ...previous, updatedAt: "" }) ===
    JSON.stringify({ ...next, updatedAt: "" })
  )
    throw new Error("The figure bundle is unchanged");
  const result = await store.createProposal(
    documentId,
    `Refresh ${next.name}`.slice(0, 120),
    [{ kind: "upsertFigureSource", source: next }],
    expectedRevision,
    source,
  );
  return {
    document: documentView(result.document),
    proposal: result.proposal,
    before: figureSourceSummary(previous),
    after: figureSourceSummary(next),
    placement: "preserved",
  };
}
const output = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});
export function registerWorkbenchTools(
  server: McpServer,
  store: DocumentStore,
) {
  server.registerTool(
    "apply_workbench",
    {
      description:
        "Apply one transactional manuscript, process symbol, swimlane, supported Mermaid/DOT graph, equation or editable table recipe. All created content remains ordinary editable scene nodes.",
      inputSchema: requestSchema,
      annotations: { destructiveHint: false },
    },
    async (input) => {
      const document = await applyWorkbench(store, input, "mcp");
      return output({
        documentId: document.id,
        revision: document.revision,
        action: input.action.kind,
      });
    },
  );
  server.registerTool(
    "inspect_manuscript",
    {
      description:
        "Preflight a physical-width figure composition for overflow, typography and missing scientific semantics. Does not alter source analysis.",
      inputSchema: z
        .object({
          documentId: id,
          frameId: id,
          widthMm: z.number().positive().max(2000),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ documentId, frameId, widthMm }) =>
      output(
        manuscriptPreflight(
          (await store.readView(documentId)).scene,
          frameId,
          widthMm,
        ),
      ),
  );
  server.registerTool(
    "export_graph_text",
    {
      description:
        "Return a supported Mermaid or DOT serialization of the live graph. Unsupported layout/styling is not part of the interchange; unsupported graph semantics reject explicitly.",
      inputSchema: z
        .object({
          documentId: id,
          frameId: id,
          format: z.enum(["mermaid", "dot"]),
          direction: z.enum(["TB", "LR"]).default("TB"),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ documentId, frameId, format, direction }) =>
      output({
        format,
        source: graphExportText(
          (await store.readView(documentId)).scene,
          frameId,
          format,
          direction,
        ),
      }),
  );
  server.registerTool(
    "propose_figure_refresh",
    {
      description:
        "Validate a new MATLAB/R bundle for an existing source and stage a before/after proposal. Placement and current source remain unchanged until acceptance; never executes analysis code.",
      inputSchema: z
        .object({
          documentId: id,
          bundle: figureBundleSchema,
          expectedRevision: z.number().int().positive(),
        })
        .strict(),
      annotations: { destructiveHint: false },
    },
    async ({ documentId, bundle, expectedRevision }) => {
      const result = await proposeFigureRefresh(
        store,
        documentId,
        bundle,
        expectedRevision,
        "mcp",
      );
      return output({
        documentId,
        revision: result.document.revision,
        proposal: result.proposal,
        before: result.before,
        after: result.after,
        placement: result.placement,
      });
    },
  );
}
export function registerWorkbenchRoutes(app: Express, store: DocumentStore) {
  app.post("/api/documents/:id/workbench", async (request, response, next) => {
    try {
      const input = requestSchema.parse({
        ...request.body,
        documentId: request.params.id,
      });
      response.json({ document: await applyWorkbench(store, input, "ui") });
    } catch (error) {
      next(error);
    }
  });
  app.post(
    "/api/documents/:id/figure-sources/propose",
    async (request, response, next) => {
      try {
        const input = z
          .object({
            bundle: figureBundleSchema,
            expectedRevision: z.number().int().positive(),
          })
          .strict()
          .parse(request.body);
        response.json(
          await proposeFigureRefresh(
            store,
            request.params.id,
            input.bundle,
            input.expectedRevision,
            "ui",
          ),
        );
      } catch (error) {
        next(error);
      }
    },
  );
}
