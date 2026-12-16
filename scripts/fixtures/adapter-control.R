# Synthetic serialization control, not a scientific analysis.
source(Sys.getenv("VIBE_CANVAS_R_ADAPTER"))
control_source <- Sys.getenv("VIBE_CANVAS_TEST_SOURCE")
control_fields <- c("question", "authority", "population", "quantity", "units", "groups", "uncertainty", "transformations", "exclusions", "target")
control_semantics <- as.list(setNames(rep("synthetic adapter control; no scientific inference", length(control_fields)), control_fields))
control_plot <- ggplot2::ggplot(data.frame(x = 1:3, y = c(1, 3, 2)), ggplot2::aes(x, y)) + ggplot2::geom_line() + ggplot2::ggtitle("R adapter control")
for (control_count in 0:2) {
  vibe_canvas_export(control_plot,
    list(sourceId = paste0("r-control-", control_count), name = "R provenance control", sourcePath = control_source,
         semantics = control_semantics, inputFiles = rep(control_source, control_count)),
    document_id = Sys.getenv("VIBE_CANVAS_TEST_DOCUMENT"), expected_revision = control_count + 1,
    server_url = Sys.getenv("VIBE_CANVAS_TEST_ORIGIN"))
}
cat("R real adapter: zero/singleton/multiple input files sent\n")
