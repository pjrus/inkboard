import { TEXT_LINE_HEIGHT, type TextAlign } from "../document/schema";
import { getFont } from "./fonts";
import { parseListLine } from "./textLists";

/**
 * Text wrapping and vertical metrics.
 *
 * Pure functions with an injected width measurer, so the canvas renderer can
 * measure with the browser's text engine and the PDF exporter can measure with
 * the embedded font's own metrics while both run the exact same algorithm.
 * That is what keeps an exported PDF wrapping where the canvas wrapped.
 */

/** Width of a run of text at a given size, in the same units as the size. */
export type Measure = (text: string) => number;

export interface LineBox {
  text: string;
  width: number;
  /** Left edge of the line relative to the box's left edge (alignment applied). */
  x: number;
  /** Baseline offset from the top of the box. */
  baseline: number;
}

export interface TextLayoutResult {
  lines: LineBox[];
  lineHeight: number;
  /** Total height of the box: one line height per line. */
  height: number;
}

export interface LayoutOptions {
  width: number;
  fontSize: number;
  fontFamily: string;
  align?: TextAlign;
}

/**
 * Baseline offset of the first line from the top of the box.
 *
 * The font's own ascent/descent are centred inside the line box, so changing
 * family or size never shifts text out of its box.
 */
export function firstBaseline(fontFamily: string, fontSize: number): number {
  const f = getFont(fontFamily);
  const lineHeight = fontSize * TEXT_LINE_HEIGHT;
  const content = (f.ascent - f.descent) * fontSize;
  return (lineHeight - content) / 2 + f.ascent * fontSize;
}

export function lineHeightFor(fontSize: number): number {
  return fontSize * TEXT_LINE_HEIGHT;
}

/**
 * Greedy word wrap for a single paragraph, supporting a leading first-line
 * indent (e.g. nested list indentation) and a hanging continuation indent.
 */
function wrapParagraph(
  paragraph: string,
  width: number,
  measure: Measure,
  firstIndent = 0,
  continuationIndent = firstIndent,
): { text: string; indent: number; }[] {
  if (paragraph === "") return [{ text: "", indent: firstIndent }];
  const out: { text: string; indent: number; }[] = [];
  const words = paragraph.match(/\S+\s*/g) ?? [paragraph];
  let line = "";
  let currentIndent = firstIndent;
  const maxWidth = () => Math.max(1, width - currentIndent);

  const pushLine = () => {
    out.push({ text: line.trimEnd(), indent: currentIndent });
    line = "";
    currentIndent = continuationIndent;
  };

  for (const word of words) {
    const candidate = line + word;
    if (line !== "" && measure(candidate.trimEnd()) > maxWidth()) {
      pushLine();
    }
    if (measure(word.trimEnd()) > maxWidth()) {
      let chunk = line;
      for (const ch of word) {
        if (chunk !== "" && measure((chunk + ch).trimEnd()) > maxWidth()) {
          out.push({ text: chunk.trimEnd(), indent: currentIndent });
          chunk = "";
          currentIndent = continuationIndent;
        }
        chunk += ch;
      }
      line = chunk;
    } else {
      line += word;
    }
  }
  out.push({ text: line.trimEnd(), indent: currentIndent });
  return out;
}

/**
 * Greedy word wrap. Explicit newlines always break; words longer than the box
 * are split by character so nothing ever overflows horizontally.
 */
export function wrapLines(
  text: string,
  width: number,
  measure: Measure,
): string[] {
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    for (const row of wrapParagraph(paragraph, width, measure)) {
      out.push(row.text);
    }
  }
  return out;
}

export function layoutText(
  text: string,
  opts: LayoutOptions,
  measure: Measure,
): TextLayoutResult {
  const { width, fontSize, fontFamily } = opts;
  const align = opts.align ?? "left";
  const lineHeight = lineHeightFor(fontSize);
  const base = firstBaseline(fontFamily, fontSize);

  const wrapped: { text: string; indent: number; }[] = [];
  for (const paragraph of text.split("\n")) {
    const parsed = align === "left" ? parseListLine(paragraph) : null;
    if (parsed) {
      const firstIndent = Math.min(measure(parsed.indent), width * 0.45);
      const contIndent = Math.min(measure(parsed.fullPrefix), width * 0.6);
      const body = paragraph.slice(parsed.indent.length);
      wrapped.push(
        ...wrapParagraph(body, width, measure, firstIndent, contIndent),
      );
    } else {
      wrapped.push(...wrapParagraph(paragraph, width, measure));
    }
  }

  const lines: LineBox[] = wrapped.map(({ text: t, indent }, i) => {
    const w = t === "" ? 0 : measure(t);
    return {
      text: t,
      width: w,
      x: align === "center"
        ? (width - w) / 2
        : align === "right"
        ? width - w
        : indent,
      baseline: base + i * lineHeight,
    };
  });
  return { lines, lineHeight, height: Math.max(1, lines.length) * lineHeight };
}
