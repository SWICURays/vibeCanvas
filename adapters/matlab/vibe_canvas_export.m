function result = vibe_canvas_export(figureHandle, metadata, options)
%VIBE_CANVAS_EXPORT Push one existing MATLAB figure to Vibe Canvas.
%
% The caller owns all scientific calculations and semantics. This adapter
% only renders the supplied figure, records declared provenance, and sends
% the neutral figure bundle to the local Vibe Canvas HTTP boundary.

arguments
    figureHandle (1, 1) matlab.ui.Figure
    metadata (1, 1) struct
    options.DocumentId (1, 1) string
    options.ExpectedRevision (1, 1) double {mustBeInteger, mustBePositive}
    options.ServerUrl (1, 1) string = "http://127.0.0.1:4173"
    options.Node (1, 1) struct = struct()
end

requiredMetadata = ["sourceId", "name", "sourcePath", "semantics"];
for fieldName = requiredMetadata
    if ~isfield(metadata, fieldName)
        error("VibeCanvas:MissingMetadata", ...
            "metadata.%s is required.", fieldName);
    end
end

requiredSemantics = ["question", "authority", "population", "quantity", ...
    "units", "groups", "uncertainty", "transformations", "exclusions", ...
    "target"];
for fieldName = requiredSemantics
    if ~isfield(metadata.semantics, fieldName)
        error("VibeCanvas:MissingSemantics", ...
            "metadata.semantics.%s is required; use ""unknown"" when needed.", ...
            fieldName);
    end
end

sourcePath = string(metadata.sourcePath);
if ~isfile(sourcePath)
    error("VibeCanvas:MissingSource", "Source file does not exist: %s", sourcePath);
end

svgPath = string(tempname) + ".svg";
cleanup = onCleanup(@() deleteIfPresent(svgPath));
exportgraphics(figureHandle, svgPath, ...
    "ContentType", "vector", "BackgroundColor", "none");
svg = fileread(svgPath);

fallbackSize = double(figureHandle.Position(3:4));
if isfield(metadata, "renderWidth")
    fallbackSize(1) = double(metadata.renderWidth);
end
if isfield(metadata, "renderHeight")
    fallbackSize(2) = double(metadata.renderHeight);
end
[renderWidth, renderHeight] = svgViewBoxSize(svg, fallbackSize);
if ~(isfinite(renderWidth) && renderWidth > 0 && ...
        isfinite(renderHeight) && renderHeight > 0)
    error("VibeCanvas:InvalidRenderSize", ...
        "renderWidth and renderHeight must be positive finite values.");
end

% Cells preserve JSON array shape for zero, one, and multiple input files.
inputFiles = cell(1, 0);
if isfield(metadata, "inputFiles")
    paths = string(metadata.inputFiles);
    for index = 1:numel(paths)
        if ~isfile(paths(index))
            error("VibeCanvas:MissingInput", ...
                "Input file does not exist: %s", paths(index));
        end
        inputFiles{index} = struct("path", char(paths(index)), ...
            "sha256", sha256File(paths(index)));
    end
end

installed = ver;
packages = struct();
for index = 1:numel(installed)
    key = matlab.lang.makeValidName(installed(index).Name);
    packages.(key) = installed(index).Version;
end

source = struct( ...
    "id", char(string(metadata.sourceId)), ...
    "name", char(string(metadata.name)), ...
    "language", "matlab", ...
    "sourcePath", char(sourcePath), ...
    "sourceHash", sha256File(sourcePath), ...
    "inputFiles", {inputFiles}, ...
    "runtime", struct( ...
        "name", "MATLAB", ...
        "version", version("-release"), ...
        "packages", packages), ...
    "semantics", metadata.semantics, ...
    "render", struct( ...
        "mediaType", "image/svg+xml", ...
        "svg", svg, ...
        "width", renderWidth, ...
        "height", renderHeight, ...
        "sha256", sha256File(svgPath)));
if isfield(metadata, "rerenderCommand")
    source.rerenderCommand = char(string(metadata.rerenderCommand));
end

request = struct( ...
    "bundle", struct("version", 1, "source", source), ...
    "expectedRevision", options.ExpectedRevision);
if ~isempty(fieldnames(options.Node))
    request.node = options.Node;
end

endpoint = options.ServerUrl + "/api/documents/" + ...
    urlencode(options.DocumentId) + "/figure-sources/import";
webOptions = weboptions( ...
    "MediaType", "application/json", ...
    "ContentType", "json", ...
    "Timeout", 30);
result = webwrite(endpoint, request, webOptions);
clear cleanup
deleteIfPresent(svgPath);
end

function digest = sha256File(filePath)
quotedPath = "'" + replace(string(filePath), "'", "'\''") + "'";
[status, output] = system("shasum -a 256 " + quotedPath);
if status ~= 0
    error("VibeCanvas:HashFailed", ...
        "Could not calculate SHA-256 for %s: %s", filePath, output);
end
parts = split(strtrim(string(output)));
digest = char(lower(parts(1)));
end

function [width, height] = svgViewBoxSize(svg, fallback)
viewBox = regexp(svg, ...
    'viewBox\s*=\s*["'']([^"'']+)["'']', "tokens", "once");
if isempty(viewBox)
    width = fallback(1);
    height = fallback(2);
    return
end
values = str2double(split(strtrim(string(viewBox{1}))));
if numel(values) ~= 4 || any(~isfinite(values)) || any(values(3:4) <= 0)
    error("VibeCanvas:InvalidViewBox", ...
        "The exported SVG contains an invalid viewBox.");
end
width = values(3);
height = values(4);
end

function deleteIfPresent(filePath)
if isfile(filePath)
    delete(filePath);
end
end
