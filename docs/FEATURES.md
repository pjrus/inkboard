# Inkboard Features Reference

A concise map of Inkboard's implemented features and where each lives in the
codebase.

## 1. Infinite Canvas & Navigation

- **Pan & Zoom**: Focal-point zoom (wheel, trackpad pinch, toolbar zoom
  controls) and pan (Hand tool, `Space` + drag, middle mouse, wheel). Two-finger
  pinch/pan on touch; once a stylus is detected, single-finger touch navigates
  instead of drawing.
- **View vs. Edit Mode**: `CanvasMode` (`"edit" | "view"`). View mode disables
  all mutations regardless of the active tool and enables clicking links inside
  text boxes.
- **Files**: `src/canvas/coordinates.ts`, `src/canvas/gestures.ts`,
  `src/canvas/CanvasInteractionController.ts`, `src/canvas/CanvasViewport.tsx`,
  `src/ui/ModeSwitch.tsx`, `src/ui/ZoomControls.tsx`.

## 2. Ink & Drawing Tools

- **Tools**: Pen (`P`), Pencil (`N` — textured grain fill), Highlighter (`H` —
  5× width, translucent multiply blend, constant width), Object Eraser (`E`),
  and Partial Stroke Eraser (splits strokes at intersection).
- **Consistent Stroke Width**: Outlines are generated via `perfect-freehand`
  with `simulatePressure: false` so stroke thickness stays consistent before and
  after Ramer-Douglas-Peucker simplification on commit; real stylus pressure is
  preserved via `thinning` and per-point pressure samples.
- **Shift-Constrain**: Holding `Shift` while drawing constrains the stroke to
  horizontal or vertical axes.
- **Files**: `src/canvas/strokeGeometry.ts`, `src/canvas/pencilGrain.ts`,
  `src/document/strokeCommands.ts`, `src/ui/ColourPicker.tsx`,
  `src/ui/ThicknessPicker.tsx`.

## 3. Text Boxes, Tables & Clickable Links

- **Inline Editing**: Click anywhere with the Text tool (`T`) to create a text
  box; double-click an existing box to edit it via a DOM `<textarea>` overlay
  glued to the world-space box.
- **Floating Text Toolbar & Inline Formatting**: A contextual floating menu
  anchors near the active text box, switching between textbox options
  (background fill, alignment, bullet/numbered lists, delete) and inline text
  formatting (font, size, bold/italic/underline via `Cmd/Ctrl+B/I/U`, colour)
  when text is highlighted.
- **Nested Lists**: Bulleted (`- `) and numbered (`1. `) lists with
  auto-continuation on `Enter`, automatic renumbering, hanging indents,
  `Tab`/`Shift+Tab` nesting, HTML-style depth-cycled bullet markers (disc,
  circle, square), and full PDF export parity.
- **Tables**: Click **Table** in the toolbar to pick dimensions from an
  interactive grid (with optional shaded header row). Double-click any cell to
  edit inline (`Tab` / `Shift+Tab` / `Enter` navigate cells), add or remove
  rows and columns from the selection bar, rotate, recolour, lasso-select, and
  export to PDF as crisp vector lines and embedded text.
- **Layout & Styling**: Four bundled offline fonts (`Open Sans`, `Inter`,
  `Roboto`, `Lato`) with regular, bold, italic, and bold-italic weights, preset
  world-space font sizes, text colour, optional background fill,
  left/center/right alignment, draggable width grip, and content-driven height.
- **Clickable Links**: URLs in text boxes are underlined and open in a new tab
  when clicked in View mode.
- **CRDT**: Text content and inline formatting attributes (`bold`, `italic`,
  `underline`) are stored in a `Y.Text` for conflict-free concurrent editing;
  tables are stored as `TableObject` maps in the board CRDT.
- **Files**: `src/text/fonts.ts`, `src/text/fontLoader.ts`,
  `src/text/textLayout.ts`, `src/text/textLists.ts`,
  `src/text/textFormatting.ts`, `src/text/textMeasure.ts`, `src/text/links.ts`,
  `src/text/textCommands.ts`, `src/canvas/TextEditorOverlay.tsx`,
  `src/ui/TextToolbar.tsx`, `src/canvas/tableGeometry.ts`,
  `src/canvas/TableCellEditorOverlay.tsx`, `src/ui/TablePopover.tsx`.

## 4. Selection, Lasso & Transforms

- **Lasso (`L`) & Click Selection**: Select strokes, text boxes, tables, and
  images/PDF pages with independent type filters (`ink`, `text`, `tables`,
  `images`). `Shift`-lasso adds to the selection.
- **Group Operations**: Move, rotate (with handle and `Shift` 15° snap),
  recolour, adjust stroke thickness (`[` / `]`), copy/paste/duplicate
  (`Ctrl/Cmd+C/V/D`), and delete as a single undoable CRDT transaction.
- **Files**: `src/canvas/transform.ts`, `src/ui/SelectionBar.tsx`,
  `src/boards/clipboard.ts`.

## 5. Images & PDF Import / Crop / Export

- **Import**: Drag-and-drop or paste images (PNG, JPEG, WebP, GIF, SVG) and
  PDFs. PDF pages are rasterised via `pdfjs-dist` into IndexedDB assets and
  laid out vertically or horizontally.
- **Non-Destructive Crop**: Images and PDF pages support interactive 8-handle
  cropping stored as normalized `[0..1]` `crop` coordinates.
- **PDF Export**: Client-side continuous-page PDF export via `pdf-lib`. Strokes
  export as vector paths, text as embedded subsetted fonts, and images as stored
  bitmaps.
- **Files**: `src/canvas/imageImport.ts`, `src/canvas/imageCrop.ts`,
  `src/canvas/ImageCache.ts`, `src/pdf/PDFImporter.ts`,
  `src/pdf/PDFLayoutEngine.ts`, `src/export/`.

## 6. Boards, Persistence, Themes & Backup

- **Storage**: Multi-board IndexedDB storage (`Dexie`) with incremental Yjs
  update logs and periodic compaction.
- **Backup & Restore**: Export/import all boards and referenced assets in a
  single `.inkboard` archive.
- **Themes**: App chrome theme (`Light`, `Dark`, `System`) is local-only. Board
  background colour supports 6 presets (`Paper`, `White`, `Yellow`, `Grey`,
  `Charcoal`, `Chalkboard`) plus any custom hex colour (with automatic
  luminance-based canvas contrast). It belongs to the board CRDT and carries
  into PDF exports.
- **Files**: `src/storage/db.ts`, `src/document/persistence.ts`,
  `src/boards/BoardRepository.ts`, `src/boards/BoardSession.ts`,
  `src/boards/backup.ts`, `src/theme/`.

## 7. MCP Server & Local Live Bridge

- **Local Live Bridge**: Opt-in `127.0.0.1` WebSocket bridge connecting the live
  browser app to `packages/mcp-server` (`inkboard-mcp`) for reading boards,
  rendering PNG previews, exporting PDFs, and applying CRDT-safe undoable edits.
- **Offline Archive Backend**: Query and mutate `.inkboard` backup files without
  the browser running.
- **Files**: `src/bridge/`, `src/ui/McpBridgeDialog.tsx`,
  `packages/mcp-server/`, `docs/MCP.md`.
