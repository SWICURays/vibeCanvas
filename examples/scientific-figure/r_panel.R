# R/ggplot2 proof panel for the Vibe Canvas scientific-figure vertical.
# Values are fixed display fixtures; no analysis is performed here.

library(ggplot2)

`%||%` <- function(value, fallback) {
  if (is.null(value)) fallback else value
}

estimates <- data.frame(
  outcome = factor(
    c("Primary", "Secondary", "Exploratory"),
    levels = c("Exploratory", "Secondary", "Primary")
  ),
  estimate = c(0.42, 0.18, -0.06),
  lower = c(0.18, -0.04, -0.31),
  upper = c(0.66, 0.40, 0.19)
)

panel <- ggplot(estimates, aes(x = estimate, y = outcome)) +
  geom_vline(xintercept = 0, colour = "#B8BEC7", linewidth = 0.5) +
  geom_errorbar(
    aes(xmin = lower, xmax = upper),
    orientation = "y",
    width = 0,
    linewidth = 0.8,
    colour = "#3380E6"
  ) +
  geom_point(size = 3, colour = "#3380E6") +
  labs(
    title = "Source-owned effect estimates",
    x = "Estimate (95% confidence interval)",
    y = NULL
  ) +
  theme_minimal(base_family = "Helvetica", base_size = 11) +
  theme(
    panel.grid.major.y = element_blank(),
    panel.grid.minor = element_blank(),
    plot.title = element_text(face = "bold", size = 12),
    axis.text.y = element_text(colour = "#20242A")
  )

metadata <- list(
  sourceId = "r-estimates",
  name = "R effect estimates",
  sourcePath = normalizePath("examples/scientific-figure/r_panel.R"),
  renderWidth = 640,
  renderHeight = 420,
  rerenderCommand = "Rscript examples/scientific-figure/r_panel.R",
  semantics = list(
    question = "What are the declared effects for three outcomes?",
    authority = "Fixed fixture values in r_panel.R",
    population = "Demonstration fixture",
    quantity = "Effect estimate",
    units = "arbitrary units",
    groups = "Outcome",
    uncertainty = "Declared 95% confidence intervals",
    transformations = "none",
    exclusions = "none",
    target = "Vibe Canvas integration proof"
  )
)

if (exists("vibe_canvas_document_id") && exists("vibe_canvas_revision")) {
  source(file.path("adapters", "r", "vibe_canvas_export.R"))
  node <- list(
    id = "panel-r",
    name = "Panel B · R",
    parentId = "figure-artboard",
    x = 610, y = 120, width = 520, height = 340
  )
  r_result <- vibe_canvas_export(
    panel,
    metadata,
    document_id = vibe_canvas_document_id,
    expected_revision = vibe_canvas_revision,
    node = node
  )
  vibe_canvas_revision <- r_result$document$revision
}
