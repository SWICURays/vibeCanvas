import { useEffect, useRef, useState } from "react";
import { Crop, RotateCw, Scan, X } from "lucide-react";
import type { CaptureImport, CaptureTransform } from "../shared/types.js";
import {
  capturePreviewUrl,
  captureImportCopy,
  captureRasterSize,
  deriveCaptureImport,
  prepareCaptureImport,
} from "./capture-import.js";
import type { EditorSession } from "./editor-session.js";
import "./capture-workbench.css";

export function CaptureWorkbench({ session }: { session: EditorSession }) {
  const draft = session.captureDraft;
  return draft ? (
    <CaptureEditor
      key={`${draft.documentId}:${draft.source.id}`}
      session={session}
      draft={draft}
    />
  ) : null;
}

function CaptureEditor({
  session,
  draft,
}: {
  session: EditorSession;
  draft: NonNullable<EditorSession["captureDraft"]>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const generation = useRef(0);
  const image = useRef<HTMLImageElement>(null);
  const dragOrigin = useRef<{ x: number; y: number } | null>(null);
  const [source, setSource] = useState<CaptureImport>(() =>
    captureImportCopy(draft.source),
  );
  const [base, setBase] = useState<CaptureImport>(() =>
    captureImportCopy(draft.source),
  );
  const [mode, setMode] = useState<"crop" | "rotate" | "perspective">("crop");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [page, setPage] = useState(draft.source.pageNumber ?? 1);
  const raster = captureRasterSize(source);
  const [crop, setCrop] = useState({
    x: 0,
    y: 0,
    width: raster.width,
    height: raster.height,
  });
  const [degrees, setDegrees] = useState<90 | 180 | 270>(90);
  const [corners, setCorners] = useState<
    [
      { x: number; y: number },
      { x: number; y: number },
      { x: number; y: number },
      { x: number; y: number },
    ]
  >([
    { x: 0, y: 0 },
    { x: raster.width, y: 0 },
    { x: raster.width, y: raster.height },
    { x: 0, y: raster.height },
  ]);
  const [corner, setCorner] = useState(0);
  const [output, setOutput] = useState({
    width: raster.width,
    height: raster.height,
  });

  useEffect(() => {
    dialog.current?.showModal();
    return () => {
      generation.current++;
    };
  }, []);
  useEffect(() => {
    const size = captureRasterSize(source);
    setCrop({ x: 0, y: 0, ...size });
    setOutput(size);
    setCorners([
      { x: 0, y: 0 },
      { x: size.width, y: 0 },
      { x: size.width, y: size.height },
      { x: 0, y: size.height },
    ]);
    setCorner(0);
  }, [source]);

  const choosePage = async (next: number) => {
    setPage(next);
    const sequence = ++generation.current;
    setError("");
    setBusy(true);
    try {
      const file =
        draft.file ??
        new File(
          [
            Uint8Array.from(atob(draft.source.original.dataBase64), (char) =>
              char.charCodeAt(0),
            ),
          ],
          draft.source.name,
          { type: "application/pdf" },
        );
      const prepared = await prepareCaptureImport(file, next);
      if (sequence !== generation.current) return;
      setSource(prepared);
      setBase(prepared);
    } catch (cause) {
      if (sequence === generation.current)
        setError(
          cause instanceof Error ? cause.message : "Could not render this page",
        );
    } finally {
      if (sequence === generation.current) setBusy(false);
    }
  };
  const applyTransform = async () => {
    setBusy(true);
    setError("");
    const sequence = ++generation.current;
    try {
      const operation: CaptureTransform =
        mode === "crop"
          ? { kind: "crop", ...crop }
          : mode === "rotate"
            ? { kind: "rotate", degrees }
            : { kind: "perspective", corners, ...output };
      const next = await deriveCaptureImport(source, [operation]);
      if (sequence === generation.current)
        setSource({ ...next, name: `${base.name.slice(0, 230)} · derived` });
    } catch (cause) {
      if (sequence === generation.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not transform this image",
        );
    } finally {
      if (sequence === generation.current) setBusy(false);
    }
  };
  const pixelPoint = (event: { clientX: number; clientY: number }) => {
    const rect = image.current!.getBoundingClientRect();
    return {
      x: Math.round(
        Math.max(
          0,
          Math.min(
            raster.width,
            ((event.clientX - rect.left) / rect.width) * raster.width,
          ),
        ),
      ),
      y: Math.round(
        Math.max(
          0,
          Math.min(
            raster.height,
            ((event.clientY - rect.top) / rect.height) * raster.height,
          ),
        ),
      ),
    };
  };
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      if (
        !(await session.commitCapture({ ...source, id: crypto.randomUUID() }))
      )
        setError(
          "Capture was not saved. Check the document status, then try again.",
        );
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="capture-workbench"
      aria-labelledby="capture-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) session.cancelCapture();
      }}
    >
      <header>
        <div>
          <h2 id="capture-title">Prepare capture</h2>
          <p title={base.name}>{base.name}</p>
        </div>
        <button
          type="button"
          aria-label="Close capture"
          disabled={busy}
          onClick={session.cancelCapture}
        >
          <X size={18} />
        </button>
      </header>
      <div className="capture-workbench-body">
        <div className="capture-preview-area">
          <div
            className="capture-image-stage"
            style={{ aspectRatio: `${raster.width}/${raster.height}` }}
            onPointerDown={(event) => {
              if (busy || mode === "rotate" || event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              const point = pixelPoint(event);
              if (mode === "perspective") {
                setCorners(
                  (current) =>
                    current.map((value, index) =>
                      index === corner ? point : value,
                    ) as typeof corners,
                );
                setCorner((corner + 1) % 4);
              } else dragOrigin.current = point;
            }}
            onPointerMove={(event) => {
              const start = dragOrigin.current;
              if (!start || mode !== "crop") return;
              const point = pixelPoint(event);
              setCrop({
                x: Math.min(start.x, point.x),
                y: Math.min(start.y, point.y),
                width: Math.max(1, Math.abs(point.x - start.x)),
                height: Math.max(1, Math.abs(point.y - start.y)),
              });
            }}
            onPointerUp={() => {
              dragOrigin.current = null;
            }}
            onPointerCancel={() => {
              dragOrigin.current = null;
            }}
          >
            <img
              ref={image}
              src={capturePreviewUrl(source)}
              alt={`Capture preview${source.pageNumber ? `, PDF page ${source.pageNumber}` : ""}`}
              draggable={false}
            />
            {!busy && mode !== "rotate" && (
              <svg
                viewBox={`0 0 ${raster.width} ${raster.height}`}
                aria-hidden="true"
              >
                {mode === "crop" ? (
                  <rect
                    x={crop.x}
                    y={crop.y}
                    width={crop.width}
                    height={crop.height}
                  />
                ) : (
                  <>
                    <polygon
                      points={corners
                        .map((point) => `${point.x},${point.y}`)
                        .join(" ")}
                    />
                    {corners.map((point, index) => (
                      <text
                        key={index}
                        x={point.x}
                        y={point.y}
                        dx={8}
                        dy={20}
                        fontSize={Math.max(raster.width / 45, 12)}
                      >
                        {index + 1}
                      </text>
                    ))}
                  </>
                )}
              </svg>
            )}
          </div>
          <p className="capture-preview-caption">
            {raster.width} × {raster.height} px{busy ? " · Rendering…" : ""}
          </p>
        </div>
        <div className="capture-controls">
          {source.original.mediaType === "application/pdf" && (
            <fieldset disabled={busy}>
              <legend>PDF page</legend>
              <label>
                Page to import
                <select
                  aria-label="PDF page to import"
                  value={page}
                  onChange={(event) =>
                    void choosePage(Number(event.target.value))
                  }
                >
                  {Array.from(
                    { length: draft.source.pageCount ?? 1 },
                    (_, index) => (
                      <option key={index} value={index + 1}>
                        Page {index + 1} of {draft.source.pageCount}
                      </option>
                    ),
                  )}
                </select>
              </label>
              <small>
                Changing page resets preview adjustments. The complete PDF stays
                attached.
              </small>
            </fieldset>
          )}
          <div className="capture-mode-tabs" aria-label="Image adjustment">
            {(
              [
                { id: "crop", label: "Crop", Icon: Crop },
                { id: "rotate", label: "Rotate", Icon: RotateCw },
                { id: "perspective", label: "Straighten", Icon: Scan },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                type="button"
                key={id}
                aria-pressed={mode === id}
                disabled={busy}
                onClick={() => {
                  setMode(id);
                  setError("");
                }}
              >
                <Icon size={15} />
                {label}
              </button>
            ))}
          </div>
          <fieldset disabled={busy}>
            <legend>
              {mode === "crop"
                ? "Crop bounds"
                : mode === "rotate"
                  ? "Rotation"
                  : "Perspective correction"}
            </legend>
            {mode === "crop" ? (
              <>
                <p>Drag an area on the image or enter pixel bounds.</p>
                <div className="capture-number-grid">
                  {(["x", "y", "width", "height"] as const).map((key) => (
                    <label key={key}>
                      {key.toUpperCase()}
                      <input
                        type="number"
                        aria-label={`Crop ${key}`}
                        min={key === "width" || key === "height" ? 1 : 0}
                        step={1}
                        value={crop[key]}
                        onChange={(event) =>
                          setCrop({
                            ...crop,
                            [key]: Number(event.target.value),
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
              </>
            ) : mode === "rotate" ? (
              <label>
                Clockwise
                <select
                  aria-label="Rotation clockwise"
                  value={degrees}
                  onChange={(event) =>
                    setDegrees(Number(event.target.value) as typeof degrees)
                  }
                >
                  <option value={90}>90°</option>
                  <option value={180}>180°</option>
                  <option value={270}>270°</option>
                </select>
              </label>
            ) : (
              <>
                <p>
                  Click four corners clockwise: top-left, top-right,
                  bottom-right, bottom-left.
                </p>
                {corners.map((point, index) => (
                  <div className="capture-corner" key={index}>
                    <button
                      type="button"
                      aria-label={`Set perspective corner ${index + 1}`}
                      aria-pressed={corner === index}
                      onClick={() => setCorner(index)}
                    >
                      {index + 1}
                    </button>
                    {(["x", "y"] as const).map((axis) => (
                      <label key={axis}>
                        {axis.toUpperCase()}
                        <input
                          type="number"
                          aria-label={`Corner ${index + 1} ${axis}`}
                          value={point[axis]}
                          min={0}
                          step={1}
                          onChange={(event) =>
                            setCorners(
                              (current) =>
                                current.map((value, i) =>
                                  i === index
                                    ? {
                                        ...value,
                                        [axis]: Number(event.target.value),
                                      }
                                    : value,
                                ) as typeof corners,
                            )
                          }
                        />
                      </label>
                    ))}
                  </div>
                ))}
                <div className="capture-number-grid">
                  {(["width", "height"] as const).map((key) => (
                    <label key={key}>
                      Output {key}
                      <input
                        type="number"
                        aria-label={`Perspective ${key}`}
                        value={output[key]}
                        min={1}
                        step={1}
                        onChange={(event) =>
                          setOutput({
                            ...output,
                            [key]: Number(event.target.value),
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
              </>
            )}
            <button
              type="button"
              className="capture-apply"
              onClick={() => void applyTransform()}
            >
              Apply to preview
            </button>
          </fieldset>
          <div className="capture-evidence">
            <strong>Original preserved</strong>
            <p>
              {source.derivation
                ? `${source.derivation.operations.length} explicit adjustment${source.derivation.operations.length === 1 ? "" : "s"}. Original bytes remain unchanged.`
                : "No adjustments. The original file will be saved intact."}
            </p>
            {!!source.derivation?.operations.length && (
              <>
                <ol>
                  {source.derivation.operations.map((operation, index) => (
                    <li key={index}>
                      {operation.kind === "rotate"
                        ? `Rotate ${operation.degrees}°`
                        : operation.kind === "crop"
                          ? `Crop ${operation.width} × ${operation.height} at ${operation.x}, ${operation.y}`
                          : `Perspective to ${operation.width} × ${operation.height}`}
                    </li>
                  ))}
                </ol>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setSource(base);
                    setError("");
                  }}
                >
                  Reset adjustments
                </button>
              </>
            )}
          </div>
          {error && (
            <p className="capture-error" role="alert">
              {session.error || error}
            </p>
          )}
        </div>
      </div>
      <footer>
        <span>Changes apply only after “Apply to preview”.</span>
        <button type="button" disabled={busy} onClick={session.cancelCapture}>
          Cancel
        </button>
        <button
          type="button"
          className="capture-save"
          disabled={
            busy ||
            (page !== source.pageNumber &&
              source.original.mediaType === "application/pdf")
          }
          onClick={() => void save()}
        >
          {busy ? "Working…" : "Add to canvas"}
        </button>
      </footer>
    </dialog>
  );
}
