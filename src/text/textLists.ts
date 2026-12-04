/**
 * Pure bullet-point and numbered list helpers for text boxes.
 *
 * List items are stored as plain text lines prefixed with "• " (bullets) or
 * "1. ", "2. ", ... (numbered) inside Y.Text, so collaborative editing,
 * undo/redo, clipboard copy/paste, and PDF export all work without extra CRDT
 * schema fields.
 */

export const BULLET_PREFIX = "• ";
export const NUMBERED_PREFIX_RE = /^(\d+)\.\s/;

/** True when a single paragraph/line starts with a bullet prefix. */
export function isBulletLine(line: string): boolean {
  return line.startsWith(BULLET_PREFIX);
}

/** True when a single paragraph/line starts with a numbered prefix (`1. `, `2. `, ...). */
export function isNumberedLine(line: string): boolean {
  return NUMBERED_PREFIX_RE.test(line);
}

/** Return the list prefix (`"• "` or `"1. "`) of a line, or null if plain text. */
export function listPrefix(line: string): string | null {
  if (line.startsWith(BULLET_PREFIX)) return BULLET_PREFIX;
  const m = line.match(NUMBERED_PREFIX_RE);
  return m ? m[0] : null;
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
 * Renumber every contiguous block of numbered lines sequentially (`1. `, `2. `, ...)
 * while keeping `cursor` aligned with the same character.
 */
export function renumberLists(
  text: string,
  cursor = 0,
): { text: string; cursor: number; } {
  const lines = text.split("\n");
  let nextCursor = cursor;
  let offset = 0;
  let seq = 0;
  const out = lines.slice();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(NUMBERED_PREFIX_RE);
    if (m) {
      seq++;
      const expected = `${seq}. `;
      const oldPrefix = m[0];
      if (oldPrefix !== expected) {
        out[i] = expected + line.slice(oldPrefix.length);
        const delta = expected.length - oldPrefix.length;
        if (cursor > offset) {
          nextCursor = Math.max(offset, nextCursor + delta);
        }
      }
    } else {
      seq = 0;
    }
    offset += line.length + 1;
  }

  return { text: out.join("\n"), cursor: nextCursor };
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
 * (or every line when no range is given). Converts numbered prefixes cleanly.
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
    const existing = listPrefix(out[i]);
    const replacement = removing ? "" : BULLET_PREFIX;
    const oldLen = existing ? existing.length : 0;
    if (existing === replacement) continue;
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

  return {
    text: out.join("\n"),
    selectionStart: nextStart,
    selectionEnd: nextEnd,
  };
}

/**
 * Toggle numbered prefixes (`1. `, `2. `, ...) on all lines touched by
 * `[selectionStart, selectionEnd]` (or every line when no range is given).
 * Converts bullet prefixes cleanly.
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

  let seq = 1;
  for (let i = firstIdx; i <= lastIdx; i++) {
    const ls = lineStarts[i];
    const existing = listPrefix(out[i]);
    const replacement = removing ? "" : `${seq++}. `;
    const oldLen = existing ? existing.length : 0;
    if (existing === replacement) continue;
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

  return {
    text: out.join("\n"),
    selectionStart: nextStart,
    selectionEnd: nextEnd,
  };
}

/**
 * Convert a markdown-style `- ` or `* ` typed at the start of a line into `• `.
 * Returns null if the cursor is not right after such a prefix.
 */
export function handleBulletInput(
  text: string,
  cursor: number,
): { text: string; cursor: number; } | null {
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  if (cursor - lineStart !== 2) return null;
  const prefix = text.slice(lineStart, cursor);
  if (prefix !== "- " && prefix !== "* ") return null;
  return {
    text: text.slice(0, lineStart) + BULLET_PREFIX + text.slice(cursor),
    cursor: lineStart + BULLET_PREFIX.length,
  };
}

/**
 * Handle pressing Enter on a bullet or numbered list line:
 * - On an empty list item (`• ` or `N. `), strip the prefix to exit the list.
 * - Otherwise, insert a newline with the next prefix (and renumber subsequent
 *   numbered items when inserting in the middle of a list).
 */
export function handleListEnter(
  text: string,
  cursor: number,
): { text: string; cursor: number; } | null {
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const nextNl = text.indexOf("\n", cursor);
  const lineEnd = nextNl === -1 ? text.length : nextNl;
  const line = text.slice(lineStart, lineEnd);

  if (isBulletLine(line)) {
    if (line === BULLET_PREFIX && cursor === lineEnd) {
      return {
        text: text.slice(0, lineStart) + text.slice(lineEnd),
        cursor: lineStart,
      };
    }
    const insert = "\n" + BULLET_PREFIX;
    return {
      text: text.slice(0, cursor) + insert + text.slice(cursor),
      cursor: cursor + insert.length,
    };
  }

  const m = line.match(NUMBERED_PREFIX_RE);
  if (m) {
    const prefix = m[0];
    const num = parseInt(m[1], 10);
    if (line === prefix && cursor === lineEnd) {
      const stripped = text.slice(0, lineStart) + text.slice(lineEnd);
      return renumberLists(stripped, lineStart);
    }
    const insert = `\n${num + 1}. `;
    const nextText = text.slice(0, cursor) + insert + text.slice(cursor);
    return renumberLists(nextText, cursor + insert.length);
  }

  return null;
}

/** Backwards-compatible alias for bullet Enter handling. */
export const handleBulletEnter = handleListEnter;

/**
 * Handle pressing Backspace immediately after a bullet (`• `) or numbered
 * (`N. `) prefix: removes the entire prefix in one step and renumbers any
 * following items.
 */
export function handleListBackspace(
  text: string,
  cursor: number,
): { text: string; cursor: number; } | null {
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const rest = text.slice(lineStart);
  const prefix = listPrefix(rest);
  if (!prefix || cursor !== lineStart + prefix.length) return null;
  const stripped = text.slice(0, lineStart) + text.slice(cursor);
  return isNumberedLine(rest)
    ? renumberLists(stripped, lineStart)
    : { text: stripped, cursor: lineStart };
}

/** Backwards-compatible alias for bullet Backspace handling. */
export const handleBulletBackspace = handleListBackspace;
