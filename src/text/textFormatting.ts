import type { FontFamilyId, TextRun } from "../document/schema";

export type InlineFormatKey = "bold" | "italic" | "underline";

export interface InlineRunAttrs {
  bold?: boolean | null;
  italic?: boolean | null;
  underline?: boolean | null;
  fontFamily?: FontFamilyId | null;
  fontSize?: number | null;
  color?: string | null;
}

export interface TypingStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  fontFamily?: FontFamilyId;
  fontSize?: number;
  color?: string;
}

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
    const fontFamily = r.fontFamily;
    const fontSize = r.fontSize;
    const color = r.color;
    if (bold || italic || underline || fontFamily || fontSize || color) {
      hasFormat = true;
    }
    const prev = out[out.length - 1];
    if (
      prev
      && Boolean(prev.bold) === bold
      && Boolean(prev.italic) === italic
      && Boolean(prev.underline) === underline
      && prev.fontFamily === fontFamily
      && prev.fontSize === fontSize
      && prev.color === color
    ) {
      prev.text += r.text;
    } else {
      const next: TextRun = { text: r.text };
      if (bold) next.bold = true;
      if (italic) next.italic = true;
      if (underline) next.underline = true;
      if (fontFamily) next.fontFamily = fontFamily;
      if (fontSize) next.fontSize = fontSize;
      if (color) next.color = color;
      out.push(next);
    }
  }
  return hasFormat ? out : undefined;
}

/**
 * Apply inline formatting attributes (`bold`, `italic`, `underline`,
 * `fontFamily`, `fontSize`, `color`) to a character range `[start, start + length)`
 * on `text` with optional existing `runs`. Passing `null` or `false` clears that attribute.
 */
export function formatRuns(
  runs: TextRun[] | undefined,
  text: string,
  start: number,
  length: number,
  attrs: InlineRunAttrs,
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
        fontFamily: attrs.fontFamily === undefined
          ? run.fontFamily
          : (attrs.fontFamily ?? undefined),
        fontSize: attrs.fontSize === undefined
          ? run.fontSize
          : (attrs.fontSize ?? undefined),
        color: attrs.color === undefined
          ? run.color
          : (attrs.color ?? undefined),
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
 * Resolve the effective fontFamily, fontSize, and color across `[start, end)`.
 * Returns `null` for any property that is mixed across runs in the range.
 */
export function activeRunStyleInRange(
  runs: TextRun[] | undefined,
  start: number,
  end: number,
  fallback: { fontFamily: FontFamilyId; fontSize: number; color: string; },
): {
  fontFamily: FontFamilyId | null;
  fontSize: number | null;
  color: string | null;
} {
  if (!runs || runs.length === 0 || end <= start) return { ...fallback };
  let fontFamily: FontFamilyId | null = null;
  let fontSize: number | null = null;
  let color: string | null = null;
  let mixedFont = false;
  let mixedSize = false;
  let mixedColor = false;
  let seen = false;
  let pos = 0;
  for (const run of runs) {
    const nextPos = pos + run.text.length;
    if (nextPos > start && pos < end) {
      const rf = run.fontFamily ?? fallback.fontFamily;
      const rs = run.fontSize ?? fallback.fontSize;
      const rc = run.color ?? fallback.color;
      if (!seen) {
        seen = true;
        fontFamily = rf;
        fontSize = rs;
        color = rc;
      } else {
        if (fontFamily !== rf) mixedFont = true;
        if (fontSize !== rs) mixedSize = true;
        if (color !== rc) mixedColor = true;
      }
    }
    pos = nextPos;
    if (pos >= end) break;
  }
  if (!seen) return { ...fallback };
  return {
    fontFamily: mixedFont ? null : fontFamily,
    fontSize: mixedSize ? null : fontSize,
    color: mixedColor ? null : color,
  };
}

/**
 * Keep inline formatting `runs` aligned when `prevText` is edited into
 * `nextText` using a minimal prefix/suffix diff. When `typingStyle` is
 * supplied (e.g. a cell's active font/size/bold/italic/underline), newly
 * inserted characters receive that style while existing runs remain untouched.
 */
export function spliceRuns(
  runs: TextRun[] | undefined,
  prevText: string,
  nextText: string,
  typingStyle?: TypingStyle,
): TextRun[] | undefined {
  if (prevText === nextText) return normalizeRuns(runs);
  if (nextText.length === 0) return undefined;

  const hasTypingStyle = Boolean(
    typingStyle
      && (typingStyle.bold
        || typingStyle.italic
        || typingStyle.underline
        || typingStyle.fontFamily
        || typingStyle.fontSize
        || typingStyle.color),
  );
  if ((!runs || runs.length === 0) && !hasTypingStyle) return undefined;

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

  const baseRuns: TextRun[] = runs && runs.length > 0
    ? runs
    : (prevText.length > 0 ? [{ text: prevText }] : []);
  const inserted = nextText.slice(start, endNext);
  const before = sliceRuns(baseRuns, 0, start);
  const after = sliceRuns(baseRuns, endPrev, prevText.length - endPrev);

  if (inserted.length > 0) {
    const insRun: TextRun = { text: inserted };
    if (typingStyle) {
      if (typingStyle.bold) insRun.bold = true;
      if (typingStyle.italic) insRun.italic = true;
      if (typingStyle.underline) insRun.underline = true;
      if (typingStyle.fontFamily) insRun.fontFamily = typingStyle.fontFamily;
      if (typingStyle.fontSize) insRun.fontSize = typingStyle.fontSize;
      if (typingStyle.color) insRun.color = typingStyle.color;
    } else {
      const inherit = before.length > 0 ? before[before.length - 1] : after[0];
      if (inherit?.bold) insRun.bold = true;
      if (inherit?.italic) insRun.italic = true;
      if (inherit?.underline) insRun.underline = true;
      if (inherit?.fontFamily) insRun.fontFamily = inherit.fontFamily;
      if (inherit?.fontSize) insRun.fontSize = inherit.fontSize;
      if (inherit?.color) insRun.color = inherit.color;
    }
    return normalizeRuns([...before, insRun, ...after]);
  }
  return normalizeRuns([...before, ...after]);
}
