---
trigger: always_on
description: Enforce dprint formatting before every commit.
---

# Formatting Rule (`dprint`)

- Always run `npm run format` (or verify `npm run format:check` exits 0) after editing files and **before creating any git commit**.
- Never bypass the `.githooks/pre-commit` hook with `--no-verify`.
- Configuration lives in `dprint.json` (80-character line width, 2-space indent, double quotes, semicolons always) and is enforced in CI (`.github/workflows/ci.yml`).
