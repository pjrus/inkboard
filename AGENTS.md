# Inkboard Agent Guidelines

Inkboard is a local-first infinite whiteboard backed by a Yjs CRDT persisted to IndexedDB (Dexie), built with React 18, TypeScript, Vite, and Zustand. See `ARCHITECTURE.md` and `CONTRIBUTING.md` for architecture and contribution details.

## Mandatory Pre-Commit Rules

1. **Formatting (`dprint`) is required before every commit**:
   - Run `npm run format` after making edits and confirm `npm run format:check` passes with zero errors before committing.
   - A tracked git pre-commit hook (`.githooks/pre-commit`, enabled via `npm install` / `git config core.hooksPath .githooks`) blocks any commit that fails `dprint check`.
   - Never bypass the pre-commit hook with `--no-verify`.
   - Formatting config lives in `dprint.json` and is enforced by CI (`.github/workflows/ci.yml`).

2. **Verification before committing**:
   - `npm run format:check` — must pass (dprint).
   - `npm test` — run Vitest unit tests (root app + `packages/mcp-server`).
   - `npm run build` — verify `tsc --noEmit`, Vite bundle, and MCP server build.

## Common Commands

```bash
npm run dev           # Start Vite dev server
npm run format        # Format all files with dprint
npm run format:check  # Check dprint formatting (CI + pre-commit)
npm run typecheck     # TypeScript strict check
npm test              # Run all unit tests
npm run build         # Typecheck + production build
```
