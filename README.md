# Inkboard

A local-first infinite whiteboard for handwriting, typed notes and PDF annotation.
Everything lives in your browser's IndexedDB. No account, no server, works offline — including fonts and PDF export.

![Inkboard canvas](docs/canvas-dark.png)

## Run

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # vitest unit tests
npm run build      # typecheck + production bundle in dist/
```

## Features

### Canvas

- Infinite canvas with focal-point zoom (wheel, trackpad pinch, toolbar) and pan (hand tool, space+drag, middle mouse, wheel)
- Two-finger pinch and pan on touch; once a stylus has been seen, single-finger touch pans instead of drawing
- Pen and pencil, 9 preset colours plus a custom one, 5 thickness presets in world units, pressure support for stylus input
- Object eraser and CRDT-aware undo/redo
- Multiple boards, autosaved as you work; viewport and tool preferences are restored when you reopen a board

### Text

- Click anywhere with the text tool (T) and type directly on the canvas
- Multiline with automatic wrapping, a draggable width grip and content-driven height
- Four bundled open-source fonts (Open Sans, Inter, Roboto, Lato) with inline bold, italic and underline formatting (`Cmd/Ctrl+B/I/U`), preset sizes in world units, colour, optional background fill and left/centre/right alignment
- Nested bullet and numbered lists with hanging indents, auto-continuation, auto-renumbering, `Tab`/`Shift+Tab` indentation, and depth-cycled bullet markers — controlled from a floating contextual toolbar near the active text box
- Text content and inline formatting are stored in a `Y.Text`, so two replicas can edit the same box without clobbering each other

### Selection

![Lasso selection](docs/lasso.png)

- Lasso (L) or click to select handwriting, text and imported pages, with a forgiving 40%-inside rule; shift-lasso adds to the selection
- Make strokes thinner or thicker (`[` and `]`), recolour, move as a group, or delete
- Copy, paste and duplicate (Ctrl+C / Ctrl+V / Ctrl+D), within a board or across boards
- Mixed selections only offer the controls that apply to everything in them
- Every edit is one undo step and flows through the CRDT; the selection itself stays local

### Images and PDF

- Drag-and-drop image files (PNG, JPEG, WebP, GIF, SVG) or PDF documents directly onto the canvas
- Paste screenshots and copied images directly from the system clipboard (Ctrl+V / Cmd+V)
- Import PDF via PDF.js in a worker: each page is rasterised to a JPEG asset in IndexedDB and placed on the canvas as an ordinary image
- Vertical or horizontal layout, switchable after import, with progressive rendering and a progress toast
- Move or delete pages with the hand tool, or remove a whole document. Copies of a page are independent images: relayout and removal never touch them
- Export back to PDF entirely in the browser as one continuous page sized to the content, with no page breaks. Handwriting exports as vector paths, text as real embedded text with the font bundled in, images as their stored JPEGs. No toolbars or selection outlines ever reach the file

![Export and appearance menu](docs/menu.png)

### Themes and backgrounds

Each board has its own background colour (Paper, White, Yellow, Grey, Charcoal, Chalkboard, or any custom hex colour), picked from the board menu. It belongs to the board: PDF export fills the page with it, and dark mode leaves it alone.

The app theme (Light, Dark or System) restyles only the toolbar, menus and board list. New ink and text default to a colour that stands out on the board's background; colours you have chosen, imported PDF pages and ink already drawn never change.

![Light theme](docs/canvas-light.png)

### MCP Server & Local Live Bridge

Connect local AI assistants (Claude Desktop, Claude Code, Cursor, VS Code) to your live Inkboard canvas over an opt-in `127.0.0.1` WebSocket bridge, or query `.inkboard` backups offline via `packages/mcp-server` (`inkboard-mcp`).

- **Enable live bridge:** Open **Board menu → Local MCP Bridge...** (or **Local MCP Bridge...** in the **My Boards** footer), toggle the bridge on, and copy the session pairing token or generated JSON config snippet
- **Tools, resources & prompts:** Read boards and objects (`list_boards`, `get_board_summary`, `query_objects`, `export_board_pdf`), inspect PNG previews (`inkboard://boards/{boardId}/preview`), and apply CRDT-safe, Cmd/Ctrl+Z undoable edits (`create_board`, `add_text_box`, `update_text_box`, `add_stroke`, `delete_objects`)
- **Modes & safety:** Run over MCP v2 (`2026-07-28`) `stdio` or stateless Streamable HTTP (`--http-port <port>` on `127.0.0.1`), live (`--token <token>`, bridge port `4197`) or offline (`--inkboard-dir <dir>` / `--inkboard-file <file>`), restrict mutations with `--read-only`, and sandbox PDF file writes with `--export-dir <dir>`

See [docs/mcp-tutorial.md](docs/mcp-tutorial.md) for setup, MCP Inspector testing, and client configuration, and [docs/mcp-server-plan.md](docs/mcp-server-plan.md) for the architecture.

## Licence

MIT — see [LICENSE.md](LICENSE.md).
