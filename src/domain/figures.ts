import type {
  CaptureSource,
  FigureSource,
  Scene,
  SceneNode,
} from "../shared/types.js";

export function figureSvgDataUrl(source: FigureSource): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source.render.svg)}`;
}

export function captureDataUrl(source: CaptureSource): string {
  const visual = source.preview ?? source.original;
  if (visual.mediaType === "application/pdf") {
    throw new Error(`PDF capture ${source.id} has no passive preview`);
  }
  return `data:${visual.mediaType};base64,${visual.dataBase64}`;
}

export function imageSourceForNode(
  scene: Scene,
  node: Pick<SceneNode, "figureSourceId" | "captureSourceId" | "content">,
): string | undefined {
  const figureSource = node.figureSourceId
    ? scene.figureSources[node.figureSourceId]
    : undefined;
  if (figureSource) return figureSvgDataUrl(figureSource);
  const captureSource = node.captureSourceId
    ? scene.captureSources[node.captureSourceId]
    : undefined;
  return captureSource ? captureDataUrl(captureSource) : node.content.src;
}
