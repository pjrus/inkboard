# Inkboard MCP Server Documentation

Inkboard's Model Context Protocol (MCP) integration exposes local boards to AI
assistants and external tools for structured reading, querying, exporting, and
CRDT-safe authoring.

> **Status:** Implemented in `packages/mcp-server` (MCP v2 `2026-07-28` SDK).
> See also [docs/mcp-tutorial.md](mcp-tutorial.md) and
> [docs/mcp-server-plan.md](mcp-server-plan.md).

## Architecture

Because Inkboard runs locally in the browser with IndexedDB storage, the MCP
server supports two pluggable `BoardBackend` implementations:

1. **Local Live Bridge (Primary)** (`LiveBridgeBackend` + `BridgeServer` +
   browser `McpBridgeClient`):
   - A local WebSocket/HTTP bridge bound strictly to `127.0.0.1` connects the
     running Inkboard tab to the MCP server.
   - Exchanges Yjs updates (`Y.encodeStateAsUpdate` / `Y.applyUpdate`), board
     metadata, and assets on demand so edits appear live on the canvas with full
     CRDT and undo safety.
2. **Offline Archive Backend** (`InkboardFileBackend`):
   - Reads and writes portable `.inkboard` backup archives directly from a
     configured sandbox directory when the browser app is not running.

## Transports

Built on `@modelcontextprotocol/server` and `@modelcontextprotocol/node`
(protocol version `2026-07-28`):

- **Stateless `stdio`** (`serveStdio`): Default for local MCP desktop clients
  (Claude Desktop, Cursor, Antigravity, etc.).
- **Stateless Streamable HTTP** (`createMcpHandler` via `--http-port` on
  `127.0.0.1` with `legacy: "reject"`): For HTTP-based MCP clients.

## Registered MCP Tools

### Read & Export Tools

| Tool                | Description                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `list_boards`       | Lists available boards with IDs, names, timestamps, and metadata.                         |
| `get_board_summary` | Returns board dimensions/bounds, background colour, and object counts.                    |
| `query_objects`     | Queries canvas objects (strokes, text boxes, images) with optional type/bounds filtering. |
| `export_board_pdf`  | Exports a board to PDF via the same vector/text export pipeline.                          |

### Write Tools (CRDT-Safe)

| Tool              | Description                                                                |
| ----------------- | -------------------------------------------------------------------------- |
| `create_board`    | Creates a new Inkboard board.                                              |
| `add_text_box`    | Inserts a positioned, styled text box (`Y.Text`) onto a board.             |
| `update_text_box` | Updates text content, position, width, or styling of an existing text box. |
| `add_stroke`      | Adds a stroke object with world-space points, tool, colour, and width.     |
| `delete_objects`  | Removes one or more objects by ID in a single CRDT transaction.            |

## Security Model

- **Loopback-only binding**: Both the live bridge and Streamable HTTP server
  bind exclusively to `127.0.0.1`.
- **Origin & pairing checks**: The browser bridge requires explicit opt-in in
  the UI (`McpBridgeDialog`) and validates origin/pairing tokens.
- **Filesystem sandboxing**: The offline archive backend restricts all file
  access to explicitly configured paths (`packages/mcp-server/src/security.ts`)
  and rejects path traversal.
- **Schema validation**: All tool inputs are validated with Zod before touching
  the CRDT.

## Package Layout (`feat/mcp-integration`)

```
packages/mcp-server/src/
  server.ts                      MCP tool registration & handlers
  cli.ts                         CLI entrypoint (stdio / --http-port / bridge)
  crdt.ts                        Headless Yjs CanvasDocument helpers
  schema.ts                      Shared object schemas & Zod validators
  geometry.ts                    Bounds & transform helpers
  security.ts                    Sandbox path resolution & auth checks
  backend/
    BoardBackend.ts              Backend interface
    LiveBridgeBackend.ts         Browser live-bridge backend
    InkboardFileBackend.ts       Offline .inkboard archive backend
  bridge/
    BridgeServer.ts              Local loopback relay server
    protocol.ts                  Bridge message protocol
```
