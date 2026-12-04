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
