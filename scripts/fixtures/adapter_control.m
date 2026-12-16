% Synthetic serialization control, not a scientific analysis.
addpath(getenv("VIBE_CANVAS_MATLAB_ADAPTER"));
canvasOrigin = string(getenv("VIBE_CANVAS_TEST_ORIGIN"));
canvasId = string(getenv("VIBE_CANVAS_TEST_DOCUMENT"));
canvasSource = string(mfilename("fullpath")) + ".m";
canvasFigure = figure("Visible", "off");
canvasCleanup = onCleanup(@() close(canvasFigure));
plot(1:3, [1 3 2]);
title("MATLAB adapter control");
canvasFields = ["question", "authority", "population", "quantity", "units", "groups", "uncertainty", "transformations", "exclusions", "target"];
canvasSemantics = struct();
for canvasField = canvasFields
    canvasSemantics.(canvasField) = "synthetic adapter control; no scientific inference";
end
for canvasCount = 0:2
    canvasMetadata = struct("sourceId", "matlab-control-" + canvasCount, ...
        "name", "MATLAB provenance control", "sourcePath", canvasSource, "semantics", canvasSemantics);
    if canvasCount > 0
        canvasMetadata.inputFiles = repmat(canvasSource, 1, canvasCount);
    end
    vibe_canvas_export(canvasFigure, canvasMetadata, DocumentId=canvasId, ...
        ExpectedRevision=canvasCount + 1, ServerUrl=canvasOrigin);
end
disp("MATLAB real adapter: zero/singleton/multiple input files sent");
clear canvasCleanup
