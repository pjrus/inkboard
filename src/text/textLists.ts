/**
 * Pure bullet-point and numbered list helpers (including nested lists) for
 * text boxes.
 *
 * List items are stored as plain text lines with 2-space indentation per level
 * followed by "• " (bullets) or "1. ", "2. ", ... (numbered) inside Y.Text, so
 * collaborative editing, undo/redo, clipboard copy/paste, and PDF export all
 * work without extra CRDT schema fields.
 */

export const BULLET_PREFIX = "• ";
/** Bullet markers cycled by nesting depth: disc (0), hollow circle (1), square (2). */
export const BULLET_MARKERS = ["• ", "◦ ", "▪ "] as const;
export const INDENT_UNIT = "  ";
export const MAX_LIST_DEPTH = 4;
export const NUMBERED_PREFIX_RE = /^(\d+)\.\s/;
const LIST_LINE_RE = /^( *)([•◦▪] |\d+\.\s)/;

/** Return the bullet marker (`• `, `◦ `, `▪ `) for a given nesting depth. */
export function bulletMarkerForDepth(depth: number): string {
  return BULLET_MARKERS[Math.max(0, depth) % BULLET_MARKERS.length];
}

export interface ParsedListLine {
  indent: string;
  depth: number;
  kind: "bullet" | "numbered";
  marker: string;
  fullPrefix: string;
  rest: string;
}

/** Parse a list line's leading indentation, depth, kind, marker, and body text. */
export function parseListLine(line: string): ParsedListLine | null {
  const m = line.match(LIST_LINE_RE);
  if (!m) return null;
  const indent = m[1];
  const marker = m[2];
  const fullPrefix = indent + marker;
  return {
    indent,
    depth: Math.floor(indent.length / INDENT_UNIT.length),
    kind: BULLET_MARKERS.includes(marker as (typeof BULLET_MARKERS)[number])
      ? "bullet"
      : "numbered",
    marker,
    fullPrefix,
    rest: line.slice(fullPrefix.length),
  };
}

/** True when a single paragraph/line is a bullet item (at any nesting depth). */
export function isBulletLine(line: string): boolean {
  return parseListLine(line)?.kind === "bullet";
}

/** True when a single paragraph/line is a numbered item (at any nesting depth). */
export function isNumberedLine(line: string): boolean {
  return parseListLine(line)?.kind === "numbered";
}

/** Return the full list prefix including leading indentation, or null if plain text. */
export function listPrefix(line: string): string | null {
  return parseListLine(line)?.fullPrefix ?? null;
}

/** True when every non-empty line in `text` is a bullet item. */
export function isAllBulleted(text: string): boolean {
  const nonEmpty = text.split("\n").filter((l) => l.length > 0);
  return nonEmpty.length > 0 && nonEmpty.every(isBulletLine);
}

/** True when every non-empty line in `text` is a numbered item. */
export function isAllNumbered(text: string): boolean {
  const nonEmpty = text.split("\n").filter((l) => l.length > 0);
  return nonEmpty.length > 0 && nonEmpty.every(isNumberedLine);
}

/**
 * Renumber every contiguous block of numbered lines sequentially per nesting
 * depth (`1. `, `2. `, ...; nested `  1. `, `  2. `, ...) while keeping
 * `[selectionStart, selectionEnd]` aligned with the same characters.
 */
export function renumberListsRange(
  text: string,
  selectionStart = 0,
  selectionEnd = selectionStart,
): { text: string; selectionStart: number; selectionEnd: number; } {
  const lines = text.split("\n");
  let nextStart = selectionStart;
  let nextEnd = selectionEnd;
  let offset = 0;
  const counters = new Map<number, number>();
  const out = lines.slice();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const parsed = parseListLine(line);
    if (!parsed) {
      counters.clear();
      offset += line.length + 1;
      continue;
    }

    // Any shallower item resets deeper counters.
    for (const d of Array.from(counters.keys())) {
      if (d > parsed.depth) counters.delete(d);
    }

    if (parsed.kind === "numbered") {
      const seq = (counters.get(parsed.depth) ?? 0) + 1;
      counters.set(parsed.depth, seq);
      const expected = `${seq}. `;
      if (parsed.marker !== expected) {
        out[i] = parsed.indent + expected + parsed.rest;
        const delta = expected.length - parsed.marker.length;
        const markerPos = offset + parsed.indent.length;
        if (selectionStart > markerPos) {
          nextStart = Math.max(markerPos, nextStart + delta);
        }
        if (selectionEnd > markerPos) {
          nextEnd = Math.max(markerPos, nextEnd + delta);
        }
      }
    } else {
      // A bullet item at this depth breaks a numbered run at the same depth.
      counters.delete(parsed.depth);
    }

    offset += line.length + 1;
  }

  return {
    text: out.join("\n"),
    selectionStart: nextStart,
    selectionEnd: nextEnd,
  };
}

/** Renumber all numbered lists while keeping a single `cursor` aligned. */
export function renumberLists(
  text: string,
  cursor = 0,
): { text: string; cursor: number; } {
  const res = renumberListsRange(text, cursor, cursor);
  return { text: res.text, cursor: res.selectionStart };
}

function lineRange(
  text: string,
  selectionStart?: number,
  selectionEnd?: number,
) {
  const hasRange = selectionStart !== undefined && selectionEnd !== undefined;
  const start = hasRange
    ? Math.max(0, Math.min(selectionStart, text.length))
    : 0;
  const end = hasRange
    ? Math.max(start, Math.min(selectionEnd, text.length))
    : text.length;

  const lines = text.split("\n");
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }

  let firstIdx = 0;
  let lastIdx = lines.length - 1;
  if (hasRange) {
    for (let i = 0; i < lines.length; i++) {
      const ls = lineStarts[i];
      const le = ls + lines[i].length;
      if (start >= ls && start <= le) firstIdx = i;
      if (end >= ls && end <= le) lastIdx = i;
    }
  }
  return { lines, lineStarts, firstIdx, lastIdx, start, end };
}

/**
 * Toggle bullet prefixes on all lines touched by `[selectionStart, selectionEnd]`
 * (or every line when no range is given). Preserves nesting indentation and
 * converts numbered prefixes cleanly.
 */
export function toggleBulletList(
  text: string,
  selectionStart?: number,
  selectionEnd?: number,
): { text: string; selectionStart: number; selectionEnd: number; } {
  const { lines, lineStarts, firstIdx, lastIdx, start, end } = lineRange(
    text,
    selectionStart,
    selectionEnd,
  );

  const targetLines = lines.slice(firstIdx, lastIdx + 1);
  const nonEmpty = targetLines.filter((l) => l.length > 0);
  const removing = nonEmpty.length > 0
    ? nonEmpty.every(isBulletLine)
    : targetLines.every(isBulletLine);

  let nextStart = start;
  let nextEnd = end;
  const out = lines.slice();

  for (let i = firstIdx; i <= lastIdx; i++) {
    const ls = lineStarts[i];
    const parsed = parseListLine(out[i]);
    const indent = parsed?.indent ?? "";
    const depth = parsed?.depth ?? 0;
    const replacement = removing
      ? ""
      : `${indent}${bulletMarkerForDepth(depth)}`;
    const oldLen = parsed ? parsed.fullPrefix.length : 0;
    if ((parsed?.fullPrefix ?? "") === replacement) continue;
    out[i] = replacement + out[i].slice(oldLen);
    const delta = replacement.length - oldLen;
    if (i === firstIdx) {
      nextStart = Math.max(ls, nextStart + delta);
    } else if (ls < nextStart) {
      nextStart += delta;
    }
    if (ls <= end) {
      nextEnd = Math.max(ls, nextEnd + delta);
    }
  }

  return renumberListsRange(out.join("\n"), nextStart, nextEnd);
}

/**
 * Toggle numbered prefixes (`1. `, `2. `, ...) on all lines touched by
 * `[selectionStart, selectionEnd]` (or every line when no range is given).
 * Preserves nesting indentation and converts bullet prefixes cleanly.
 */
export function toggleNumberedList(
  text: string,
  selectionStart?: number,
  selectionEnd?: number,
): { text: string; selectionStart: number; selectionEnd: number; } {
  const { lines, lineStarts, firstIdx, lastIdx, start, end } = lineRange(
    text,
    selectionStart,
    selectionEnd,
  );

  const targetLines = lines.slice(firstIdx, lastIdx + 1);
  const nonEmpty = targetLines.filter((l) => l.length > 0);
  const removing = nonEmpty.length > 0
    ? nonEmpty.every(isNumberedLine)
    : targetLines.every(isNumberedLine);

  let nextStart = start;
  let nextEnd = end;
  const out = lines.slice();

  for (let i = firstIdx; i <= lastIdx; i++) {
    const ls = lineStarts[i];
    const parsed = parseListLine(out[i]);
    const replacement = removing ? "" : `${parsed?.indent ?? ""}1. `;
    const oldLen = parsed ? parsed.fullPrefix.length : 0;
    if ((parsed?.fullPrefix ?? "") === replacement) continue;
    out[i] = replacement + out[i].slice(oldLen);
    const delta = replacement.length - oldLen;
    if (i === firstIdx) {
      nextStart = Math.max(ls, nextStart + delta);
    } else if (ls < nextStart) {
      nextStart += delta;
    }
    if (ls <= end) {
      nextEnd = Math.max(ls, nextEnd + delta);
    }
  }

  return renumberListsRange(out.join("\n"), nextStart, nextEnd);
}

/**
 * Indent (`Tab`) or outdent (`Shift+Tab`) list lines in `[selectionStart, selectionEnd]`.
 * Returns null if none of the touched lines is a list item so Tab behaves normally
 * outside lists.
 */
export function handleListTab(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  shiftKey: boolean,
): { text: string; selectionStart: number; selectionEnd: number; } | null {
  const { lines, lineStarts, firstIdx, lastIdx, start, end } = lineRange(
    text,
    selectionStart,
    selectionEnd,
  );

  const hasListLine = lines
    .slice(firstIdx, lastIdx + 1)
    .some((l) => parseListLine(l) !== null);
  if (!hasListLine) return null;

  let nextStart = start;
  let nextEnd = end;
  const out = lines.slice();

  for (let i = firstIdx; i <= lastIdx; i++) {
    const parsed = parseListLine(out[i]);
    if (!parsed) continue;
    const ls = lineStarts[i];
    let delta = 0;
    if (shiftKey) {
      if (parsed.indent.length > 0) {
        const remove = Math.min(INDENT_UNIT.length, parsed.indent.length);
        const nextIndent = parsed.indent.slice(remove);
        const nextDepth = Math.floor(nextIndent.length / INDENT_UNIT.length);
        const nextMarker = parsed.kind === "bullet"
          ? bulletMarkerForDepth(nextDepth)
          : parsed.marker;
        out[i] = nextIndent + nextMarker + parsed.rest;
        delta = (nextIndent.length + nextMarker.length)
          - parsed.fullPrefix.length;
      }
    } else if (parsed.depth < MAX_LIST_DEPTH) {
      const nextIndent = INDENT_UNIT + parsed.indent;
      const nextDepth = Math.floor(nextIndent.length / INDENT_UNIT.length);
      const nextMarker = parsed.kind === "bullet"
        ? bulletMarkerForDepth(nextDepth)
        : parsed.marker;
      out[i] = nextIndent + nextMarker + parsed.rest;
      delta = (nextIndent.length + nextMarker.length)
        - parsed.fullPrefix.length;
    }
    if (delta !== 0) {
      if (i === firstIdx) {
        nextStart = Math.max(ls, nextStart + delta);
      } else if (ls < nextStart) {
        nextStart += delta;
      }
      if (ls <= end) {
        nextEnd = Math.max(ls, nextEnd + delta);
      }
    }
  }

  return renumberListsRange(out.join("\n"), nextStart, nextEnd);
}

/**
 * Convert a markdown-style `- ` or `* ` typed at the start of a line (with
 * optional leading spaces) into `• `.
 */
export function handleBulletInput(
  text: string,
  cursor: number,
): { text: string; cursor: number; } | null {
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const beforeCursor = text.slice(lineStart, cursor);
  const m = beforeCursor.match(/^( *)(- |\* )$/);
  if (!m) return null;
  const indent = m[1];
  const depth = Math.floor(indent.length / INDENT_UNIT.length);
  const replacement = indent + bulletMarkerForDepth(depth);
  return {
    text: text.slice(0, lineStart) + replacement + text.slice(cursor),
    cursor: lineStart + replacement.length,
  };
}

/**
 * Handle pressing Enter on a bullet or numbered list line:
 * - On an empty nested item (`  • ` or `  1. `), outdent by one level.
 * - On an empty top-level item (`• ` or `1. `), strip the prefix to exit.
 * - Otherwise, insert a newline at the same depth with the next prefix (and
 *   renumber subsequent numbered items).
 */
export function handleListEnter(
  text: string,
  cursor: number,
): { text: string; cursor: number; } | null {
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const nextNl = text.indexOf("\n", cursor);
  const lineEnd = nextNl === -1 ? text.length : nextNl;
  const line = text.slice(lineStart, lineEnd);
  const parsed = parseListLine(line);
  if (!parsed) return null;

  // Pressing Enter on an empty list item outdents one level, or exits at depth 0.
  if (parsed.rest === "" && cursor === lineEnd) {
    if (parsed.depth > 0) {
      const nextIndent = parsed.indent.slice(INDENT_UNIT.length);
      const nextDepth = Math.floor(nextIndent.length / INDENT_UNIT.length);
      const nextMarker = parsed.kind === "bullet"
        ? bulletMarkerForDepth(nextDepth)
        : parsed.marker;
      const nextLine = nextIndent + nextMarker;
      const updated = text.slice(0, lineStart) + nextLine + text.slice(lineEnd);
      return renumberLists(updated, lineStart + nextLine.length);
    }
    const stripped = text.slice(0, lineStart) + text.slice(lineEnd);
    return renumberLists(stripped, lineStart);
  }

  if (parsed.kind === "bullet") {
    const insert = `\n${parsed.indent}${bulletMarkerForDepth(parsed.depth)}`;
    return {
      text: text.slice(0, cursor) + insert + text.slice(cursor),
      cursor: cursor + insert.length,
    };
  }

  const num = parseInt(parsed.marker, 10);
  const insert = `\n${parsed.indent}${num + 1}. `;
  const nextText = text.slice(0, cursor) + insert + text.slice(cursor);
  return renumberLists(nextText, cursor + insert.length);
}

/** Backwards-compatible alias for bullet Enter handling. */
export const handleBulletEnter = handleListEnter;

/**
 * Handle pressing Backspace immediately after a list prefix:
 * - At depth > 0, outdent one level.
 * - At depth 0, remove the entire prefix in one step and renumber following items.
 */
export function handleListBackspace(
  text: string,
  cursor: number,
): { text: string; cursor: number; } | null {
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const nextNl = text.indexOf("\n", cursor);
  const lineEnd = nextNl === -1 ? text.length : nextNl;
  const line = text.slice(lineStart, lineEnd);
  const parsed = parseListLine(line);
  if (!parsed || cursor !== lineStart + parsed.fullPrefix.length) return null;

  if (parsed.depth > 0) {
    const remove = Math.min(INDENT_UNIT.length, parsed.indent.length);
    const nextIndent = parsed.indent.slice(remove);
    const nextDepth = Math.floor(nextIndent.length / INDENT_UNIT.length);
    const nextMarker = parsed.kind === "bullet"
      ? bulletMarkerForDepth(nextDepth)
      : parsed.marker;
    const updated = text.slice(0, lineStart)
      + nextIndent
      + nextMarker
      + text.slice(cursor);
    return renumberLists(
      updated,
      lineStart + nextIndent.length + nextMarker.length,
    );
  }

  const stripped = text.slice(0, lineStart) + text.slice(cursor);
  return parsed.kind === "numbered"
    ? renumberLists(stripped, lineStart)
    : { text: stripped, cursor: lineStart };
}

/** Backwards-compatible alias for bullet Backspace handling. */
export const handleBulletBackspace = handleListBackspace;
