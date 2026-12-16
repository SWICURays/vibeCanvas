# Push one existing ggplot to Vibe Canvas.
#
# The caller owns all scientific calculations and semantics. This adapter only
# renders the supplied plot, records declared provenance, and sends the neutral
# figure bundle to the local Vibe Canvas HTTP boundary.
vibe_canvas_export <- function(plot,
                               metadata,
                               document_id,
                               expected_revision,
                               node = NULL,
                               server_url = "http://127.0.0.1:4173") {
  if (!requireNamespace("ggplot2", quietly = TRUE)) {
    stop("Package 'ggplot2' is required.", call. = FALSE)
  }
  if (!requireNamespace("jsonlite", quietly = TRUE)) {
    stop("Package 'jsonlite' is required.", call. = FALSE)
  }
  required <- c("sourceId", "name", "sourcePath", "semantics")
  missing <- setdiff(required, names(metadata))
  if (length(missing)) {
    stop("Missing metadata: ", paste(missing, collapse = ", "), call. = FALSE)
  }
  semantic_fields <- c(
    "question", "authority", "population", "quantity", "units", "groups",
    "uncertainty", "transformations", "exclusions", "target"
  )
  missing_semantics <- setdiff(semantic_fields, names(metadata$semantics))
  if (length(missing_semantics)) {
    stop(
      "Missing semantic metadata (use 'unknown' when needed): ",
      paste(missing_semantics, collapse = ", "),
      call. = FALSE
    )
  }
  if (!file.exists(metadata$sourcePath)) {
    stop("Source file does not exist: ", metadata$sourcePath, call. = FALSE)
  }
  if (!is.numeric(expected_revision) ||
      length(expected_revision) != 1 ||
      expected_revision < 1 ||
      expected_revision %% 1 != 0) {
    stop("expected_revision must be one positive integer.", call. = FALSE)
  }

  render_width <- metadata$renderWidth %||% 640
  render_height <- metadata$renderHeight %||% 420
  if (!is.finite(render_width) || render_width <= 0 ||
      !is.finite(render_height) || render_height <= 0) {
    stop("renderWidth and renderHeight must be positive.", call. = FALSE)
  }

  svg_path <- tempfile(fileext = ".svg")
  request_path <- tempfile(fileext = ".json")
  on.exit(unlink(c(svg_path, request_path)), add = TRUE)
  grDevices::svg(
    svg_path,
    width = render_width / 72,
    height = render_height / 72,
    onefile = TRUE,
    bg = "transparent",
    pointsize = 12
  )
  tryCatch(
    print(plot),
    finally = grDevices::dev.off()
  )
  svg <- readChar(
    svg_path,
    nchars = file.info(svg_path)$size,
    useBytes = TRUE
  )

  input_paths <- metadata$inputFiles %||% character()
  missing_inputs <- input_paths[!file.exists(input_paths)]
  if (length(missing_inputs)) {
    stop("Input files do not exist: ", paste(missing_inputs, collapse = ", "), call. = FALSE)
  }
  input_files <- lapply(input_paths, function(input_path) {
    list(path = input_path, sha256 = sha256_file(input_path))
  })

  packages <- c(
    ggplot2 = as.character(utils::packageVersion("ggplot2")),
    jsonlite = as.character(utils::packageVersion("jsonlite"))
  )
  source <- list(
    id = metadata$sourceId,
    name = metadata$name,
    language = "r",
    sourcePath = metadata$sourcePath,
    sourceHash = sha256_file(metadata$sourcePath),
    inputFiles = input_files,
    runtime = list(
      name = "R",
      version = paste(R.version$major, R.version$minor, sep = "."),
      packages = as.list(packages)
    ),
    semantics = metadata$semantics,
    render = list(
      mediaType = "image/svg+xml",
      svg = svg,
      width = render_width,
      height = render_height,
      sha256 = sha256_file(svg_path)
    )
  )
  if (!is.null(metadata$rerenderCommand)) {
    source$rerenderCommand <- metadata$rerenderCommand
  }
  request <- list(
    bundle = list(version = 1, source = source),
    expectedRevision = expected_revision
  )
  if (!is.null(node)) {
    request$node <- node
  }
  jsonlite::write_json(
    request,
    request_path,
    auto_unbox = TRUE,
    null = "null",
    digits = NA
  )

  endpoint <- paste0(
    sub("/+$", "", server_url),
    "/api/documents/",
    utils::URLencode(document_id, reserved = TRUE),
    "/figure-sources/import"
  )
  response <- system2(
    "curl",
    c(
      "-sS",
      "-H", shQuote("Content-Type: application/json"),
      "--data-binary", shQuote(paste0("@", request_path)),
      "--write-out", shQuote("\\n%{http_code}"),
      shQuote(endpoint)
    ),
    stdout = TRUE,
    stderr = TRUE
  )
  status <- attr(response, "status") %||% 0L
  if (status != 0L) {
    stop("Could not reach Vibe Canvas: ", paste(response, collapse = "\n"), call. = FALSE)
  }
  http_status <- suppressWarnings(as.integer(tail(response, 1)))
  response_body <- paste(head(response, -1), collapse = "\n")
  if (is.na(http_status) || http_status < 200 || http_status >= 300) {
    stop(
      "Vibe Canvas rejected the bundle (HTTP ", http_status, "): ",
      response_body,
      call. = FALSE
    )
  }
  jsonlite::fromJSON(response_body, simplifyVector = FALSE)
}

sha256_file <- function(path) {
  output <- system2("shasum", c("-a", "256", shQuote(path)), stdout = TRUE)
  status <- attr(output, "status") %||% 0L
  if (status != 0L || !length(output)) {
    stop("Could not calculate SHA-256 for ", path, call. = FALSE)
  }
  tolower(strsplit(output[[1]], "[[:space:]]+")[[1]][[1]])
}

`%||%` <- function(value, fallback) {
  if (is.null(value)) fallback else value
}
