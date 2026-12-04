import type { TextRun } from "../document/schema";

export type InlineFormatKey = "bold" | "italic" | "underline";

export interface InlineFormatState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

export const EMPTY_FORMAT: InlineFormatState = {
  bold: false,
  italic: false,
  underline: false,
};

interface DeltaOp {
  insert?: unknown;
  attributes?: Record<string, unknown>;
}

/**
 * Convert a Y.Text delta into normalized TextRun[] spans.
 * Returns undefined when no span carries any inline formatting so plain text
 * objects stay compact and fast.
 */
export function runsFromDelta(delta: DeltaOp[]): TextRun[] | undefined {
  const runs: TextRun[] = [];
  let hasAnyFormat = false;
  for (const op of delta) {
    if (typeof op.insert !== "string" || op.insert.length === 0) continue;
    const bold = Boolean(op.attributes?.bold);
    const italic = Boolean(op.attributes?.italic);
    const underline = Boolean(op.attributes?.underline);
    if (bold || italic || underline) hasAnyFormat = true;
    const prev = runs[runs.length - 1];
    if (
      prev
      && Boolean(prev.bold) === bold
      && Boolean(prev.italic) === italic
      && Boolean(prev.underline) === underline
    ) {
      prev.text += op.insert;
    } else {
      const run: TextRun = { text: op.insert };
      if (bold) run.bold = true;
      if (italic) run.italic = true;
      if (underline) run.underline = true;
      runs.push(run);
    }
  }
  return hasAnyFormat ? runs : undefined;
}

/**
 * Compute which inline formats are active across the entire `[start, end)` range.
 */
export function activeFormatInRange(
  runs: TextRun[] | undefined,
  start: number,
  end: number,
): InlineFormatState {
  if (!runs || end <= start) return EMPTY_FORMAT;
  let bold = true;
  let italic = true;
  let underline = true;
  let seen = false;
  let pos = 0;
  for (const run of runs) {
    const nextPos = pos + run.text.length;
    if (nextPos > start && pos < end) {
      seen = true;
      if (!run.bold) bold = false;
      if (!run.italic) italic = false;
      if (!run.underline) underline = false;
    }
    pos = nextPos;
    if (pos >= end) break;
  }
  return seen ? { bold, italic, underline } : EMPTY_FORMAT;
}

/**
 * Slice `runs` for a character sub-range `[start, start + length)`.
 */
export function sliceRuns(
  runs: TextRun[],
  start: number,
  length: number,
): TextRun[] {
  if (length <= 0) return [];
  const end = start + length;
  const out: TextRun[] = [];
  let pos = 0;
  for (const run of runs) {
    const nextPos = pos + run.text.length;
    if (nextPos > start && pos < end) {
      const from = Math.max(0, start - pos);
      const to = Math.min(run.text.length, end - pos);
      const text = run.text.slice(from, to);
      if (text.length > 0) {
        out.push({ ...run, text });
      }
    }
    pos = nextPos;
    if (pos >= end) break;
  }
  return out;
}

/**
 * Find the character start offset in `fullText` for each wrapped line in order.
 */
export function mapLineOffsets(fullText: string, lines: string[]): number[] {
  const offsets: number[] = [];
  let cursor = 0;
  for (const line of lines) {
    if (line === "") {
      offsets.push(cursor);
      if (fullText[cursor] === "\n") cursor++;
      continue;
    }
    const idx = fullText.indexOf(line, cursor);
    if (idx !== -1) {
      offsets.push(idx);
      cursor = idx + line.length;
      if (fullText[cursor] === " " || fullText[cursor] === "\n") cursor++;
    } else {
      offsets.push(cursor);
    }
  }
  return offsets;
}

/**
 * Merge adjacent runs with identical formatting and drop empty runs.
 * Returns undefined when no run carries any inline formatting.
 */
export function normalizeRuns(
  runs: TextRun[] | undefined,
): TextRun[] | undefined {
  if (!runs || runs.length === 0) return undefined;
  const out: TextRun[] = [];
  let hasFormat = false;
  for (const r of runs) {
    if (r.text.length === 0) continue;
    const bold = Boolean(r.bold);
    const italic = Boolean(r.italic);
    const underline = Boolean(r.underline);
    if (bold || italic || underline) hasFormat = true;
    const prev = out[out.length - 1];
    if (
      prev
      && Boolean(prev.bold) === bold
      && Boolean(prev.italic) === italic
      && Boolean(prev.underline) === underline
    ) {
      prev.text += r.text;
    } else {
      const next: TextRun = { text: r.text };
      if (bold) next.bold = true;
      if (italic) next.italic = true;
      if (underline) next.underline = true;
      out.push(next);
    }
  }
  return hasFormat ? out : undefined;
}

/**
 * Apply inline formatting attributes (`bold`, `italic`, `underline`) to a
 * character range `[start, start + length)` on `text` with optional existing
 * `runs`. Passing `null` or `false` clears that attribute.
 */
export function formatRuns(
  runs: TextRun[] | undefined,
  text: string,
  start: number,
  length: number,
  attrs: Partial<Record<InlineFormatKey, boolean | null>>,
): TextRun[] | undefined {
  if (length <= 0 || text.length === 0) return normalizeRuns(runs);
  const clampedStart = Math.max(0, Math.min(start, text.length));
  const clampedEnd = Math.max(
    clampedStart,
    Math.min(start + length, text.length),
  );
  if (clampedEnd <= clampedStart) return normalizeRuns(runs);

  const source: TextRun[] = runs && runs.length > 0 ? runs : [{ text }];
  const out: TextRun[] = [];
  let pos = 0;

  for (const run of source) {
    const nextPos = pos + run.text.length;
    if (nextPos <= clampedStart || pos >= clampedEnd) {
      out.push({ ...run });
    } else {
      if (pos < clampedStart) {
        out.push({ ...run, text: run.text.slice(0, clampedStart - pos) });
      }
      const midFrom = Math.max(0, clampedStart - pos);
      const midTo = Math.min(run.text.length, clampedEnd - pos);
      const mid: TextRun = {
        text: run.text.slice(midFrom, midTo),
        bold: attrs.bold === undefined
          ? run.bold
          : attrs.bold
          ? true
          : undefined,
        italic: attrs.italic === undefined
          ? run.italic
          : attrs.italic
          ? true
          : undefined,
        underline: attrs.underline === undefined
          ? run.underline
          : attrs.underline
          ? true
          : undefined,
      };
      out.push(mid);
      if (nextPos > clampedEnd) {
        out.push({ ...run, text: run.text.slice(clampedEnd - pos) });
      }
    }
    pos = nextPos;
  }

  return normalizeRuns(out);
}

/**
 * Keep inline formatting `runs` aligned when `prevText` is edited into
 * `nextText` using a minimal prefix/suffix diff. Inserted characters inherit
 * the formatting of the character immediately preceding the insertion point.
 */
export function spliceRuns(
  runs: TextRun[] | undefined,
  prevText: string,
  nextText: string,
): TextRun[] | undefined {
  if (!runs || runs.length === 0 || prevText === nextText) {
    return normalizeRuns(runs);
  }
  if (nextText.length === 0) return undefined;

  let start = 0;
  const minLen = Math.min(prevText.length, nextText.length);
  while (start < minLen && prevText[start] === nextText[start]) start++;

  let endPrev = prevText.length;
  let endNext = nextText.length;
  while (
    endPrev > start
    && endNext > start
    && prevText[endPrev - 1] === nextText[endNext - 1]
  ) {
    endPrev--;
    endNext--;
  }

  const inserted = nextText.slice(start, endNext);
  const before = sliceRuns(runs, 0, start);
  const after = sliceRuns(runs, endPrev, prevText.length - endPrev);

  if (inserted.length > 0) {
    const inherit = before.length > 0
      ? before[before.length - 1]
      : after[0];
    const insRun: TextRun = { text: inserted };
    if (inherit?.bold) insRun.bold = true;
    if (inherit?.italic) insRun.italic = true;
    if (inherit?.underline) insRun.underline = true;
    return normalizeRuns([...before, insRun, ...after]);
  }
  return normalizeRuns([...before, ...after]);
}
