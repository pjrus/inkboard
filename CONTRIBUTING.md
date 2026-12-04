# Contributing to Inkboard

Thank you for contributing to Inkboard. This guide summarizes the repository's
architecture, coding standards, and workflow so new features fit cleanly into
the codebase.

## Quick Start

```bash
npm install
npm run dev           # Vite dev server at http://localhost:5173
npm test              # Vitest unit test suite
npm run typecheck     # TypeScript strict check (tsc --noEmit)
npm run format        # Format code with dprint
npm run format:check  # CI formatting check
npm run build         # Typecheck + production bundle in dist/
```

## Architecture Principles

Inkboard is a **local-first infinite whiteboard** backed by a Yjs CRDT persisted
to IndexedDB (Dexie). See [ARCHITECTURE.md](ARCHITECTURE.md) for the directory
map and [docs/FEATURES.md](docs/FEATURES.md) for the feature inventory.

1. **Single source of truth in the CRDT (`src/document/crdt.ts`)**:
   - Every persistent object on a board lives in `schema.ts` as a member of
     `CanvasObject` and is stored in the Yjs `objects` map.
   - Local UI state (tool selection, lasso selection, hover state, live drag
     previews, viewport, app theme) never enters the CRDT.
   - Group multi-step mutations into a single Yjs transaction so each user
     gesture is one undo/redo step.

2. **Two-canvas imperative renderer (`src/canvas/CanvasRenderer.ts`)**:
   - `staticCanvas`: background, images/PDF pages, committed strokes, tables,
     and text boxes. Redrawn only when the document, viewport, selection, or
     theme changes.
   - `overlayCanvas`: active stroke being drawn, lasso outline, angle readout,
     eraser cursor. Redrawn per pointer frame.
   - Draw order is deterministic: images/pages → strokes → tables → text boxes →
     selection chrome.

3. **Explicit pointer state machine (`src/canvas/CanvasInteractionController.ts`)**:
   - All pointer interactions live in a discriminated union `State` so
     conflicting gestures (e.g. panning while drawing) are impossible by
     construction.
   - View mode (`mode === "view"`) always outranks the active tool: no edits,
     moves, rotations, or deletions are permitted in View mode.

4. **Pure geometry and layout modules**:
   - Keep math, hit-testing, bounds, wrapping, and transforms in pure functions
     (`src/canvas/coordinates.ts`, `src/canvas/strokeGeometry.ts`,
     `src/canvas/transform.ts`, `src/text/textLayout.ts`) with no DOM
     dependencies so they are fast and easy to unit-test in Vitest.

5. **Screen and PDF export parity (`src/export/ExportRenderer.ts`)**:
   - Any new `CanvasObject` type must be supported across:
     - `src/document/schema.ts` and `src/document/crdt.ts` (add, update,
       translate, rotate, clone, remove, serialize/deserialize)
     - `src/canvas/transform.ts` (`transformedBounds`, `objectCenter`,
       `objectCorners`, `lassoHits`)
     - `src/canvas/CanvasRenderer.ts` (rendering, hit testing, selection)
     - `src/export/ExportRenderer.ts` (vector/text PDF export)
     - `src/boards/backup.ts` and `src/boards/clipboard.ts` (if it references
       assets or needs cloning)

## Code Style & Formatting

- **Formatter**: CI enforces `dprint` (`.github/workflows/ci.yml`). Settings in
  `dprint.json`: 80-character line width, 2-space indent, double quotes,
  semicolons always. Run `npm run format` before committing.
- **TypeScript**: Strict mode (`tsconfig.json`). Avoid `any`; prefer narrow
  discriminated unions and explicit interfaces.
- **UI & Styling**: React 18 functional components with Zustand
  (`src/store/toolStore.ts`) for shared UI state. Styling uses CSS custom
  properties in `src/styles.css` so Light and Dark app themes stay consistent.
- **Dependencies**: Keep the bundle lightweight and offline-capable. Avoid
  adding network-dependent assets or heavy libraries when a small pure module
  suffices.

## Testing Standards

- Place unit tests under `src/test/` mirroring `src/` (e.g.
  `src/test/canvas/`, `src/test/document/`, `src/test/export/`).
- Test pure geometry, CRDT mutations (including undo/redo and clone/transform),
  and PDF export for any new canvas object or command.
- All tests must pass via `npm test` with no browser required.

## Pull Request Checklist

1. Create a focused branch from `main` (e.g. `feat/insert-tables`,
   `fix/stroke-width`).
2. Keep commits clear and scoped (Conventional Commits style: `feat:`, `fix:`,
   `docs:`, `refactor:`).
3. Verify locally before opening a PR:
   - `npm run format:check`
   - `npm run typecheck`
   - `npm test`
   - `npm run build`
4. Fill out `.github/PULL_REQUEST_TEMPLATE.md` with a concise summary and test
   plan.
