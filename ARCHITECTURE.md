## Architecture

```
src/
  canvas/          coordinates.ts (all screen<->world maths), gestures.ts (pinch),
                   strokeGeometry.ts (outline, hit test, simplify, split, lasso tests),
                   tableGeometry.ts (table bounds, cell rects, rotated hit test, row/col ops),
                   transform.ts (object bounds, corners, rotation, lasso hit testing),
                   imageImport.ts, imageCrop.ts (8-handle non-destructive crop), ImageCache.ts,
                   pencilGrain.ts (textured grain fill),
                   CanvasRenderer.ts (2 stacked <canvas>, Path2D cache, culling, LRU image cache,
                                      theme palette, tables, rich text & nested list drawing),
                   CanvasInteractionController.ts (state machine: idle/drawing/erasing/panning/
                                      pinching/movingObject/lassoing/movingSelection/
                                      rotatingSelection/resizingText/croppingHandle),
                   TextEditorOverlay.tsx (single <textarea> + formatted display overlay for inline
                                      bold/italic/underline and nested bullet/numbered lists),
                   TableCellEditorOverlay.tsx (inline cell editor with Tab/Enter navigation),
                   CanvasViewport.tsx (thin React host)
  document/        schema.ts (CanvasObject = stroke | image | text | table; TextRun spans;
                              PDF pages are images),
                   crdt.ts (Yjs wrapper: objects, pdfDocuments, settings (background), Y.Text
                            editing with inline formatting attributes, undo, commands),
                   strokeCommands.ts (shared thickness scale, width stepping),
                   ids.ts (short random ids), persistence.ts (incremental update log + compaction)
  text/            fonts.ts (four bundled families + vertical metrics + bold/italic styles),
                   fontLoader.ts (self-hosted @fontsource regular/bold/italic faces + WOFF bytes for export),
                   textLayout.ts (pure wrapping/baselines with list hanging indents & injected measurer),
                   textLists.ts (bullet & numbered lists: auto-continuation, renumbering, Tab/Shift+Tab
                                 nesting, depth-cycled HTML-style bullet markers),
                   textFormatting.ts (Y.Text delta <-> TextRun[] conversion, range format state, line slicing),
                   links.ts (URL detection & View-mode click hit testing),
                   textMeasure.ts (the one on-screen layout cache), textCommands.ts (size scale)
  theme/           ThemeProvider.tsx, themePreferences.ts (local, never in the CRDT),
                   canvasTheme.ts (preset & custom hex board backgrounds; luminance-picked canvas
                                   palette derived from the board's background, never the app theme)
  export/          exportBounds.ts, exportCoordinates.ts (world -> PDF, in one place),
                   exportPlan.ts (one page sized to the content),
                   ExportRenderer.ts (draws images, vector strokes, tables, nested lists & formatted text),
                   PDFExporter.ts, ExportDialog.tsx
  pdf/             PDFImporter.ts (PDF.js -> JPEG assets), PDFLayoutEngine.ts (vertical/horizontal placement)
  storage/         db.ts (Dexie: boards, updates, assets, preferences)
  boards/          BoardRepository.ts, BoardSession.ts, BoardList.tsx, BoardView.tsx,
                   clipboard.ts (in-app copy/paste; re-homes image assets across boards),
                   backup.ts (every board + referenced assets in one .inkboard file; restore adds copies)
  bridge/          McpBridgeClient.ts (opt-in 127.0.0.1 WebSocket client syncing live boards with MCP),
                   bridgeSettings.ts (local bridge config & pairing token),
                   previewRenderer.ts (offscreen PNG preview renderer), protocol.ts
  ui/              Toolbar, TextToolbar (floating contextual textbox/formatting menu), TablePopover,
                   McpBridgeDialog, ColourPicker, ThicknessPicker, FontSelector, FontSizeSelector,
                   TextAlignmentControls, TextBackgroundPicker, ThemeSelector, AppMenu, SelectionBar,
                   CropBar, PageSelectionBar, ModeSwitch, ZoomControls, tool-popovers/ (Pen, Pencil,
                   Highlighter, InkColor, Eraser, Lasso, Hand), ...
  store/           toolStore.ts (zustand: tool, pen/text settings, inline format state, selection,
                                 zoom, save status)
packages/
  mcp-server/      Local MCP v2 (2026-07-28) server (stdio & Streamable HTTP on 127.0.0.1) with
                   LiveBridgeBackend (live browser tab) and InkboardFileBackend (offline .inkboard files)
```

The document is already a CRDT, so collaboration would only need a WebRTC/WebSocket layer exchanging Yjs
updates plus the assets they reference. No such layer exists yet.
