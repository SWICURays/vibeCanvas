# vibeCanvas

**A local, MCP-first visual workspace for diagrams, structured mockups, and scientific figures.**

You and your AI agent edit the exact same local document through one revision-guarded transaction boundary — with single-step undo, non-destructive evidence capture, MATLAB/R figure provenance, and deterministic SVG/PDF export. No cloud accounts, no remote sync required, and your files stay on your Mac.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/vibecanvas-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/vibecanvas-light.png">
  <img alt="vibeCanvas workspace showing an editable article screening flowchart with high-contrast Arbete green selection handles" src="docs/vibecanvas-light.png">
</picture>

---

## Prerequisites

- **macOS desktop app (`.dmg`):** Apple Silicon Mac (`arm64`), macOS 13 Ventura or newer. No Node.js, Xcode tools, or repository checkout required.
- **Build or run from source:** Node.js 22+ and npm. macOS is required to package `Vibe Canvas.app` / `.dmg`; browser + localhost MCP development mode (`npm run dev`) runs on macOS or Linux.
- **Optional scientific figure adapters:** MATLAB (R2021a+ with `exportgraphics`, `jsonencode`, and `webwrite`) or R 4.1+ (`ggplot2` and `jsonlite`, plus `curl` on `PATH`).

---

## Install on macOS

### Option 1: Download the macOS app (recommended)

Download the latest signed and notarized Apple Silicon `.dmg` from [GitHub Releases](https://github.com/SWICURays/vibeCanvas/releases), open it, and drag **Vibe Canvas.app** into **Applications**.

When you open **Vibe Canvas.app**, it starts its bundled local document engine and Streamable HTTP MCP server automatically at:

```text
http://127.0.0.1:4173/mcp
```

Closing the window (`Cmd-W`) keeps the local MCP engine running in the macOS menu bar so connected agents can keep working. Choose **Quit Vibe Canvas and stop MCP** (`Cmd-Q` or from the menu-bar icon) to stop the service completely.

### Option 2: Run from source

```bash
git clone https://github.com/SWICURays/vibeCanvas.git
cd vibeCanvas
npm ci

# Run the Electron desktop app
npm run desktop:dev

# Or run the local web + MCP server without Electron (opens on http://127.0.0.1:4173)
npm run dev
```

---

## Connect your AI agent (MCP)

Start **Vibe Canvas.app** (or `npm run dev`) first so the local MCP endpoint is listening on `http://127.0.0.1:4173/mcp`.

### Codex (complete setup for DMG users — no repository clone needed)

`Vibe Canvas.app` bundles the full 57-tool MCP server, while `.codex-plugin/` and `skills/` live only in the source repository (they are excluded from the `.app` bundle). A DMG user with a clean Codex profile can connect directly in two steps:

1. **Open `Vibe Canvas.app`** (confirm the menu-bar icon or bottom-right status bar reads `Local engine connected`).
2. **Register the local Streamable HTTP MCP server in Codex:**

   ```bash
   codex mcp add agent-canvas --url http://127.0.0.1:4173/mcp
   ```

   This writes the global server entry to `~/.codex/config.toml` (you can also edit `~/.codex/config.toml` manually):

   ```toml
   [mcp_servers.agent-canvas]
   url = "http://127.0.0.1:4173/mcp"
   ```

3. **Verify registration:**

   ```bash
   codex mcp get agent-canvas
   ```

   Start a new `codex` session and ask it to list your Vibe Canvas projects or create a diagram.

**Optional `$vibe-canvas` skill or repository plugin for Codex:** All 57 MCP tools work immediately through the direct connection above. If you also want the optional `$vibe-canvas` workflow skill (recommended conventions for multi-page targeting, baseline-delta edits, review marks, and scientific figure composition), install [`skills/vibe-canvas`](skills/vibe-canvas) into `~/.codex/skills/vibe-canvas`, or clone this repository where `.mcp.json` and `.codex-plugin/plugin.json` are present.

### Other MCP clients & verification status

| Client | Transport / configuration | Verification status |
| --- | --- | --- |
| **MCP TypeScript SDK** (`StreamableHTTPClientTransport`) | `new URL("http://127.0.0.1:4173/mcp")` | **Verified** end-to-end against the signed packaged app via `npm run desktop:smoke` (57 tools listed, scene edits, fonts, captures, review marks, multi-page bundles, rendered SVG/PDF export, restart). |
| **Codex** (`codex-cli`) | `codex mcp add agent-canvas --url http://127.0.0.1:4173/mcp` | **Verified** CLI configuration (`streamable_http` in `~/.codex/config.toml`); clean-machine interactive DMG session tracked per release in acceptance testing. |
| **Claude Code** (`claude` CLI) | `claude mcp add --transport http --scope user agent-canvas http://127.0.0.1:4173/mcp` | **CLI syntax checked; unverified** end-to-end in the automated release smoke gate. |
| **Cursor** | `~/.cursor/mcp.json` or `.cursor/mcp.json` with `{"mcpServers":{"agent-canvas":{"url":"http://127.0.0.1:4173/mcp"}}}` | **Unverified** in this release. |
| **Claude Desktop** | Local `claude_desktop_config.json` expects `stdio` commands (requires an HTTP-to-stdio bridge rather than a bare `url` entry) | **Unverified** in this release. |
| **Generic Streamable HTTP MCP client** | Endpoint `http://127.0.0.1:4173/mcp` (MCP Streamable HTTP, loopback only) | Protocol-compatible with `@modelcontextprotocol/sdk`; host-specific UI behaviors **unverified** outside the SDK smoke suite. |

---

## Local storage & what a connected client can receive

### Where files live

In **Vibe Canvas.app**, all writable user data lives outside the signed app bundle under:

```text
~/Library/Application Support/Vibe Canvas/
├── documents/   # Canonical project manifests, page JSON, content-addressed assets/, backups/, workspace library, and review-marks/
├── exports/     # Immutable SVG + searchable PDF + provenance.json figure export sets
└── logs/        # Local desktop and engine diagnostics
```

When running from a source checkout (`npm run dev` / `npm start`), default state lives in `.agent-canvas/` inside the checkout (configurable via `AGENT_CANVAS_DATA_DIR` and `AGENT_CANVAS_EXPORT_DIR`). Isolated desktop runs can override `VIBE_CANVAS_USER_DATA` and `VIBE_CANVAS_PORT`.

### Security boundary & what a connected client can receive

The service listens only on `127.0.0.1` (default port `4173`) with no authentication; treat any local process or MCP client connected to that loopback port as sharing your active workspace:

- **Readable via MCP:** project and page titles/IDs, scene hierarchy, text, styles, layout, proposals, checkpoints, workspace library templates/tokens, rendered PNG views of requested frames or selections (`render_canvas`), cropped PNGs and bounded node context for review marks (`read_canvas_context`), imported image/PDF/SVG capture bytes (`view_capture_source`), declared scientific figure provenance metadata (file paths, SHA-256 hashes, declared transformations), and installed font family names/weights (`list_fonts` — never host font file paths or raw OS font files).
- **Writable via MCP:** revision-guarded project/page lifecycle actions, scene operations, proposals, checkpoints, library items, review marks, figure/capture imports, and immutable SVG/PDF/provenance exports inside the configured `exports/` directory.
- **Not exposed via MCP:** arbitrary host filesystem reads or writes, network fetching during export, or shell/MATLAB/R/TeX code execution.

---

## MATLAB and R scientific figure adapters

Push rendered vector figures with declared semantics and source-file SHA-256 provenance directly into a running Vibe Canvas workspace (`http://127.0.0.1:4173`). DMG users can copy the standalone adapter file ([`adapters/matlab/vibe_canvas_export.m`](adapters/matlab/vibe_canvas_export.m) or [`adapters/r/vibe_canvas_export.R`](adapters/r/vibe_canvas_export.R)) into their analysis project without cloning the full repository; see [`examples/scientific-figure/`](examples/scientific-figure) for complete runnable examples.

**MATLAB** ([`examples/scientific-figure/matlab_panel.m`](examples/scientific-figure/matlab_panel.m)):

```matlab
addpath('/path/to/adapters/matlab');
metadata = struct( ...
    "sourceId", "panel-a", ...
    "name", "Dose response", ...
    "sourcePath", string(mfilename("fullpath")) + ".m", ...
    "inputFiles", ["data/cohort.csv"], ...
    "semantics", struct( ...
        "question", "Dose-response trend", "authority", "cohort analysis", ...
        "population", "Eligible adults", "quantity", "Mean response", ...
        "units", "mmol/L", "groups", "Dose tertiles", ...
        "uncertainty", "95% CI", "transformations", "None", ...
        "exclusions", "Missing baseline", "target", "Figure 1A"));
result = vibe_canvas_export(fig, metadata, ...
    DocumentId=documentId, ExpectedRevision=revision);
```

**R / ggplot2** ([`examples/scientific-figure/r_panel.R`](examples/scientific-figure/r_panel.R)):

```r
source("/path/to/adapters/r/vibe_canvas_export.R")
metadata <- list(
  sourceId = "panel-b",
  name = "Adjusted hazard ratio",
  sourcePath = "analysis/figure1_panel_b.R",
  inputFiles = list("data/cohort.csv"),
  semantics = list(
    question = "Adjusted hazard ratio", authority = "Cox model",
    population = "Eligible adults", quantity = "Hazard ratio",
    units = "HR", groups = "Exposure arms",
    uncertainty = "95% CI", transformations = "Log scale",
    exclusions = "Missing covariates", target = "Figure 1B"
  )
)
result <- vibe_canvas_export(my_ggplot, metadata,
  document_id = document_id, expected_revision = revision
)
```

Once imported, compose 85 mm or 180 mm multi-panel manuscript layouts in the **Compose** workspace (or via `apply_workbench`), add editable A/B/C panel labels and bounded vector TeX equations (e.g. `\alpha_i^2 + \frac{\beta}{n}`), run preflight checks, and export immutable SVG + searchable vector PDF + `provenance.json` sets.

---

## Key capabilities

- **Shared human–agent workspace:** Direct manipulation in the editor and structured MCP calls (`apply_operations`, `create_proposal`, `render_canvas`, `query_scene`, `focus_canvas`) go through the same validated `DocumentStore`. Coherent agent batches become one undo step.
- **Point here (`M`):** Drag a red review rectangle over any region on the canvas and ask your agent *"fix what I marked"*. The agent reads the exact cropped image and bounded node context via `read_canvas_context` and can point back with a blue rectangle (`set_canvas_mark`). Review marks stay outside undo history and exports.
- **Proposals & checkpoints:** Agents can stage visual/semantic diffs as proposals without mutating the live scene. Accept or reject explicitly, and save named checkpoints.
- **Editable diagrams:** Connectors with magnets, orthogonal routing, arrowheads, labels, auto-layout, process/decision/datastore/swimlane symbols, and bounded Mermaid/DOT import & export.
- **Evidence capture:** Import, paste, or drop PNG, JPEG, WebP, passive SVG, or selected PDF pages. Non-destructive crop, rotation, and four-corner perspective transforms preserve the original evidence.
- **Portable `.vibecanvas` files:** Save and share complete multi-page projects (pages, history, checkpoints, proposals, and content-addressed assets) as a single portable file up to 128 MiB.

---

## Build, package & verify from source

```bash
# Typecheck, unit/integration tests, and production bundle
npm run verify

# Replay and verify the declared source skeleton in an isolated temporary directory
npm run verify:bootstrap

# Build a macOS .app bundle under release/
npm run desktop:package

# Build a compressed macOS .dmg disk image from the packaged .app
npm run desktop:dmg

# Run end-to-end packaged desktop + MCP smoke verification against disposable data
npm run desktop:smoke
```

To sign a macOS build with your own Developer ID Application certificate (enables Hardened Runtime with minimal Electron JIT entitlements):

```bash
VIBE_CANVAS_SIGN_IDENTITY="Developer ID Application: Your Name (TEAMID)" npm run desktop:package
npm run desktop:dmg
```

To verify the MATLAB/R adapters against an isolated test server (creates fixture documents; never point `VIBE_CANVAS_TEST_ORIGIN` at your personal workspace):

```bash
VIBE_CANVAS_TEST_ORIGIN=http://127.0.0.1:4199 \
VIBE_CANVAS_MATLAB=/path/to/matlab \
VIBE_CANVAS_RSCRIPT=/path/to/Rscript \
npm run verify:adapters
```

---

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — runtime ownership, persistence, security boundaries, and MCP contracts
- [PRODUCT.md](PRODUCT.md) — capability scope and deliberate non-goals
- [DESIGN.md](DESIGN.md) — Arbete visual system tokens (dark & light mode) and icon rules

## License

[MIT](LICENSE) © 2026 Johan Lundberg
