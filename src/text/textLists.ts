/**
 * Pure bullet-point list helpers for text boxes.
 *
 * Bullet items are stored as plain text lines prefixed with "• " inside Y.Text,
 * so collaborative editing, undo/redo, clipboard copy/paste, and PDF export
 * all work without extra CRDT schema fields.
 */

export const BULLET_PREFIX = "• ";

/** True when a single paragraph/line starts with a bullet prefix. */
export function isBulletLine(line: string): boolean {
  return line.startsWith(BULLET_PREFIX);
}

/** True when every non-empty line in `text` is a bullet item. */
export function isAllBulleted(text: string): boolean {
  const lines = text.split("\n");
  const nonEmpty = lines.filter((l) => l.length > 0);
  if (nonEmpty.length === 0) return false;
  return nonEmpty.every(isBulletLine);
}

/**
 * Toggle bullet prefixes on all lines touched by `[selectionStart, selectionEnd]`
 * (or every line when no range is given). Returns the updated text and adjusted
 * selection range.
 */
export function toggleBulletList(
  text: string,
  selectionStart?: number,
  selectionEnd?: number,
): { text: string; selectionStart: number; selectionEnd: number; } {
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
    if (removing) {
      if (isBulletLine(out[i])) {
        out[i] = out[i].slice(BULLET_PREFIX.length);
        const delta = BULLET_PREFIX.length;
        if (i === firstIdx) {
          nextStart = Math.max(ls, nextStart - delta);
        } else if (ls < nextStart) {
          nextStart -= delta;
        }
        if (ls < nextEnd) {
          nextEnd = Math.max(ls, nextEnd - delta);
        }
      }
    } else if (!isBulletLine(out[i])) {
      out[i] = BULLET_PREFIX + out[i];
      const delta = BULLET_PREFIX.length;
      if (ls <= start && i === firstIdx) {
        nextStart += delta;
      } else if (ls < nextStart) {
        nextStart += delta;
      }
      if (ls <= end) {
        nextEnd += delta;
      }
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
 * Handle pressing Enter on a bullet line:
 * - On an empty bullet (`• `), strip the bullet to exit the list.
 * - Otherwise, insert a newline followed by `• ` to continue the list.
 */
export function handleBulletEnter(
  text: string,
  cursor: number,
): { text: string; cursor: number; } | null {
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const nextNl = text.indexOf("\n", cursor);
  const lineEnd = nextNl === -1 ? text.length : nextNl;
  const line = text.slice(lineStart, lineEnd);
  if (!isBulletLine(line)) return null;

  // Pressing Enter on an empty bullet exits the list cleanly.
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

/**
 * Handle pressing Backspace immediately after the `• ` prefix on a line:
 * removes the entire prefix in one step.
 */
export function handleBulletBackspace(
  text: string,
  cursor: number,
): { text: string; cursor: number; } | null {
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  if (cursor !== lineStart + BULLET_PREFIX.length) return null;
  if (!text.slice(lineStart).startsWith(BULLET_PREFIX)) return null;
  return {
    text: text.slice(0, lineStart) + text.slice(cursor),
    cursor: lineStart,
  };
}
