import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CanvasDocument } from "../document/crdt";
import type {
  FontFamilyId,
  TableObject,
  TextRun,
  Viewport,
} from "../document/schema";
import { useToolStore } from "../store/toolStore";
import { getFont } from "../text/fonts";
import {
  fontSizeShortcutDirection,
  nextFontSizeStep,
} from "../text/textCommands";
import {
  activeFormatInRange,
  activeRunStyleInRange,
  EMPTY_FORMAT,
  type InlineFormatKey,
  type InlineRunAttrs,
} from "../text/textFormatting";
import type { CanvasRenderer } from "./CanvasRenderer";
import {
  cellRect,
  getCellStyle,
  getCellText,
  TABLE_CELL_PAD_X,
  TABLE_CELL_PAD_Y,
} from "./tableGeometry";
import { objectCenter, rotatePoint } from "./transform";

const FOCUS_GRACE_MS = 250;

function cellHostTransform(
  t: TableObject,
  row: number,
  col: number,
  vp: Viewport,
): string {
  const rect = cellRect(t, row, col);
  const angle = t.rotation ?? 0;
  const corner = angle === 0
    ? { x: rect.x, y: rect.y }
    : rotatePoint({ x: rect.x, y: rect.y }, objectCenter(t), angle);
  const base = `translate(${corner.x * vp.scale + vp.x}px, ${
    corner.y * vp.scale + vp.y
  }px) scale(${vp.scale})`;
  return angle === 0 ? base : `${base} rotate(${angle}rad)`;
}

/** Measure character offsets `[start, end]` of the current DOM selection inside `root`. */
function getSelectionOffsets(
  root: HTMLElement,
): { start: number; end: number; } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (
    !root.contains(range.startContainer) || !root.contains(range.endContainer)
  ) {
    return null;
  }
  const offsetOf = (targetNode: Node, targetOffset: number): number => {
    const r = document.createRange();
    r.selectNodeContents(root);
    r.setEnd(targetNode, targetOffset);
    return r.toString().length;
  };
  const a = offsetOf(range.startContainer, range.startOffset);
  const b = offsetOf(range.endContainer, range.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

/** Place the DOM selection at character offsets `[start, end]` inside `root`. */
function setSelectionOffsets(
  root: HTMLElement,
  start: number,
  end: number,
): void {
  const sel = window.getSelection();
  if (!sel) return;
  const textLen = (root.textContent ?? "").length;
  const s = Math.max(0, Math.min(start, textLen));
  const e = Math.max(s, Math.min(end, textLen));

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let startNode: Node = root;
  let startOff = 0;
  let endNode: Node = root;
  let endOff = 0;
  let foundStart = false;
  let foundEnd = false;

  let node = walker.nextNode();
  while (node) {
    const len = node.textContent?.length ?? 0;
    if (!foundStart && s <= pos + len) {
      startNode = node;
      startOff = s - pos;
      foundStart = true;
    }
    if (!foundEnd && e <= pos + len) {
      endNode = node;
      endOff = e - pos;
      foundEnd = true;
      break;
    }
    pos += len;
    node = walker.nextNode();
  }
  if (!foundStart) {
    startNode = root;
    startOff = root.childNodes.length;
  }
  if (!foundEnd) {
    endNode = root;
    endOff = root.childNodes.length;
  }

  const range = document.createRange();
  range.setStart(startNode, startOff);
  range.setEnd(endNode, endOff);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Extract plain text from a contentEditable cell, normalizing browser line breaks. */
function extractPlainText(root: HTMLElement): string {
  // Normalise <br> / block elements that browsers may insert on editing
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? "";
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.tagName === "BR") {
      out += "\n";
      return;
    }
    const isBlock = el !== root
      && (el.tagName === "DIV" || el.tagName === "P");
    if (isBlock && out.length > 0 && !out.endsWith("\n")) {
      out += "\n";
    }
    for (const child of el.childNodes) walk(child);
  };
  walk(root);
  return out;
}

/** Rebuild `root` DOM children directly from `text` and `runs` so every glyph's metrics match its caret. */
function renderRunsToDom(
  root: HTMLElement,
  text: string,
  runs: TextRun[] | undefined,
  baseWeight: number,
  fallbackBold: boolean,
  fallbackItalic: boolean,
  fallbackUnderline: boolean,
): void {
  const frag = document.createDocumentFragment();
  if (runs && runs.length > 0) {
    for (const run of runs) {
      const span = document.createElement("span");
      if (run.fontFamily) span.style.fontFamily = getFont(run.fontFamily).stack;
      if (run.fontSize) span.style.fontSize = `${run.fontSize}px`;
      if (run.color) span.style.color = run.color;
      span.style.fontWeight = run.bold ? "700" : String(baseWeight);
      span.style.fontStyle = run.italic ? "italic" : "normal";
      span.style.textDecoration = run.underline ? "underline" : "none";
      span.textContent = run.text;
      frag.appendChild(span);
    }
  } else if (text.length > 0) {
    const span = document.createElement("span");
    span.style.fontWeight = fallbackBold ? "700" : String(baseWeight);
    span.style.fontStyle = fallbackItalic ? "italic" : "normal";
    span.style.textDecoration = fallbackUnderline ? "underline" : "none";
    span.textContent = text;
    frag.appendChild(span);
  }
  root.replaceChildren(frag);
}

interface Props {
  doc: CanvasDocument;
  renderer: CanvasRenderer;
  tableId: string;
  row: number;
  col: number;
  onMoveCell: (row: number, col: number) => void;
  onFinish: (keepCellSelected?: boolean) => void;
}

/**
 * Inline rich-text cell editor for a table: a single contentEditable <div>
 * positioned over the active cell in world units and scaled by the viewport.
 *
 * Rendering runs directly inside the editable element keeps the caret and
 * selection highlight aligned with mixed font sizes and families on the same line.
 */
export function TableCellEditorOverlay({
  doc,
  renderer,
  tableId,
  row,
  col,
  onMoveCell,
  onFinish,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const openedAt = useRef(0);
  const composingRef = useRef(false);
  const syncingLocalInputRef = useRef(false);
  const [, force] = useState(0);

  const obj = doc.get(tableId);

  const syncDomFromDoc = (restoreSel?: { start: number; end: number; }) => {
    const el = editorRef.current;
    const o = doc.get(tableId);
    if (!el || o?.type !== "table") return;
    const text = getCellText(o, row, col);
    const style = getCellStyle(o, row, col);
    const baseWeight = o.headerRow && row === 0 ? 600 : 400;
    renderRunsToDom(
      el,
      text,
      style?.runs,
      baseWeight,
      Boolean(style?.bold),
      Boolean(style?.italic),
      Boolean(style?.underline),
    );
    if (restoreSel) {
      setSelectionOffsets(el, restoreSel.start, restoreSel.end);
    }
  };

  useLayoutEffect(() => {
    const apply = (vp: Viewport) => {
      const host = hostRef.current;
      const o = doc.get(tableId);
      if (!host || o?.type !== "table") return;
      host.style.transform = cellHostTransform(o, row, col, vp);
    };
    apply(renderer.getViewport());
    return renderer.onViewportChanged(apply);
  }, [doc, renderer, tableId, row, col]);

  useEffect(
    () =>
      doc.onChange((changes) => {
        if (composingRef.current || syncingLocalInputRef.current) return;
        if (changes.some((c) => c.id === tableId)) {
          const el = editorRef.current;
          const prevSel = el && document.activeElement === el
            ? (getSelectionOffsets(el) ?? undefined)
            : undefined;
          syncDomFromDoc(prevSel);
          force((n) => n + 1);
        }
      }),
    [doc, tableId, row, col],
  );

  useEffect(() => {
    const el = editorRef.current;
    const o = doc.get(tableId);
    if (!el || o?.type !== "table") return;
    openedAt.current = performance.now();
    const text = getCellText(o, row, col);
    syncDomFromDoc();
    el.focus({ preventScroll: true });
    setSelectionOffsets(el, text.length, text.length);
    const store = useToolStore.getState();
    store.setHasTableTextSelection(false);
    store.setActiveTableTextFormat(EMPTY_FORMAT);
    store.setActiveTableTextStyle(null);
    return () => {
      const s = useToolStore.getState();
      s.setHasTableTextSelection(false);
      s.setActiveTableTextFormat(EMPTY_FORMAT);
      s.setActiveTableTextStyle(null);
    };
  }, [doc, tableId, row, col]);

  const syncSelectionState = () => {
    const el = editorRef.current;
    const offsets = el ? getSelectionOffsets(el) : null;
    const highlighted = Boolean(offsets && offsets.end > offsets.start);
    const store = useToolStore.getState();
    if (store.hasTableTextSelection !== highlighted) {
      store.setHasTableTextSelection(highlighted);
    }
    if (highlighted && offsets) {
      const o = doc.get(tableId);
      const cellStyle = o?.type === "table"
        ? getCellStyle(o, row, col)
        : undefined;
      const runs = cellStyle?.runs;
      const fmt = activeFormatInRange(runs, offsets.start, offsets.end);
      const cur = store.activeTableTextFormat;
      if (
        cur.bold !== fmt.bold
        || cur.italic !== fmt.italic
        || cur.underline !== fmt.underline
      ) {
        store.setActiveTableTextFormat(fmt);
      }
      if (o?.type === "table") {
        const rangeStyle = activeRunStyleInRange(
          runs,
          offsets.start,
          offsets.end,
          {
            fontFamily: cellStyle?.fontFamily ?? o.fontFamily,
            fontSize: cellStyle?.fontSize ?? o.fontSize,
            color: cellStyle?.color ?? o.color,
          },
        );
        const prev = store.activeTableTextStyle;
        if (
          !prev
          || prev.fontFamily !== rangeStyle.fontFamily
          || prev.fontSize !== rangeStyle.fontSize
          || prev.color !== rangeStyle.color
        ) {
          store.setActiveTableTextStyle(rangeStyle);
        }
      }
    } else {
      if (
        store.activeTableTextFormat.bold
        || store.activeTableTextFormat.italic
        || store.activeTableTextFormat.underline
      ) {
        store.setActiveTableTextFormat(EMPTY_FORMAT);
      }
      if (store.activeTableTextStyle !== null) {
        store.setActiveTableTextStyle(null);
      }
    }
  };

  const applyInlineFormat = (format: InlineFormatKey) => {
    const el = editorRef.current;
    const o = doc.get(tableId);
    if (!el || o?.type !== "table") return;
    const offsets = getSelectionOffsets(el);
    if (!offsets || offsets.end <= offsets.start) {
      const cur = getCellStyle(o, row, col)?.[format];
      doc.setTableCellTypingStyle(tableId, row, col, { [format]: !cur });
      el.focus({ preventScroll: true });
      force((n) => n + 1);
      return;
    }
    const { start, end } = offsets;
    const runs = getCellStyle(o, row, col)?.runs;
    const current = activeFormatInRange(runs, start, end);
    doc.formatTableCellText(tableId, row, col, start, end - start, {
      [format]: current[format] ? null : true,
    });
    el.focus({ preventScroll: true });
    syncDomFromDoc({ start, end });
    syncSelectionState();
    force((n) => n + 1);
  };

  const applySelectionAttrs = (detail: {
    fontFamily?: FontFamilyId;
    fontSize?: number;
    fontSizeDirection?: 1 | -1;
    color?: string;
  }) => {
    const el = editorRef.current;
    const o = doc.get(tableId);
    if (!el || o?.type !== "table") return;
    const offsets = getSelectionOffsets(el);
    if (!offsets || offsets.end <= offsets.start) return;
    const { start, end } = offsets;
    const cellStyle = getCellStyle(o, row, col);
    const attrs: InlineRunAttrs = {};
    if (detail.fontFamily !== undefined) attrs.fontFamily = detail.fontFamily;
    if (detail.color !== undefined) attrs.color = detail.color;
    if (detail.fontSize !== undefined) {
      attrs.fontSize = detail.fontSize;
    } else if (detail.fontSizeDirection !== undefined) {
      const rangeStyle = activeRunStyleInRange(cellStyle?.runs, start, end, {
        fontFamily: cellStyle?.fontFamily ?? o.fontFamily,
        fontSize: cellStyle?.fontSize ?? o.fontSize,
        color: cellStyle?.color ?? o.color,
      });
      const baseSize = rangeStyle.fontSize
        ?? cellStyle?.fontSize
        ?? o.fontSize;
      attrs.fontSize = nextFontSizeStep(baseSize, detail.fontSizeDirection);
    }
    doc.formatTableCellText(tableId, row, col, start, end - start, attrs);
    el.focus({ preventScroll: true });
    syncDomFromDoc({ start, end });
    syncSelectionState();
    force((n) => n + 1);
  };

  useEffect(() => {
    const onSelectionChange = () => {
      if (document.activeElement === editorRef.current) {
        syncSelectionState();
      }
    };
    const onPointerUp = () => syncSelectionState();
    const onToggleFormat = (ev: Event) => {
      const format = (ev as CustomEvent<{ format: InlineFormatKey; }>).detail
        ?.format;
      if (format) applyInlineFormat(format);
    };
    const onFormatSelection = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          fontFamily?: FontFamilyId;
          fontSize?: number;
          fontSizeDirection?: 1 | -1;
          color?: string;
        }>
      ).detail;
      if (detail) applySelectionAttrs(detail);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("inkboard:toggle-table-format", onToggleFormat);
    window.addEventListener(
      "inkboard:format-table-selection",
      onFormatSelection,
    );
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener(
        "inkboard:toggle-table-format",
        onToggleFormat,
      );
      window.removeEventListener(
        "inkboard:format-table-selection",
        onFormatSelection,
      );
    };
  }, [doc, tableId, row, col]);

  if (obj?.type !== "table") return null;
  if (row >= obj.rows || col >= obj.cols) return null;

  const vp = renderer.getViewport();
  const rect = cellRect(obj, row, col);
  const style = getCellStyle(obj, row, col);
  const fontFamily = style?.fontFamily ?? obj.fontFamily;
  const fontSize = style?.fontSize ?? obj.fontSize;
  const color = style?.color ?? obj.color;
  const textAlign = style?.textAlign ?? "left";
  const baseWeight = obj.headerRow && row === 0 ? 600 : 400;

  return (
    <div
      ref={hostRef}
      className="text-editor-host"
      style={{ transform: cellHostTransform(obj, row, col, vp) }}
    >
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        className="text-editor table-cell-editor"
        aria-label={`Table cell row ${row + 1} column ${col + 1}`}
        spellCheck={false}
        style={{
          width: rect.width,
          height: rect.height,
          padding: `${TABLE_CELL_PAD_Y}px ${TABLE_CELL_PAD_X}px`,
          fontFamily: getFont(fontFamily).stack,
          fontSize,
          fontWeight: baseWeight,
          lineHeight: 1.3,
          color,
          textAlign,
          backgroundColor: "transparent",
          outlineWidth: Math.max(1, 2 / vp.scale),
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
          const el = editorRef.current;
          if (!el) return;
          const offsets = getSelectionOffsets(el);
          const nextText = extractPlainText(el);
          syncingLocalInputRef.current = true;
          try {
            doc.setTableCell(tableId, row, col, nextText);
          } finally {
            syncingLocalInputRef.current = false;
          }
          syncDomFromDoc(offsets ?? undefined);
          syncSelectionState();
          force((n) => n + 1);
        }}
        onInput={() => {
          if (composingRef.current) return;
          const el = editorRef.current;
          if (!el) return;
          const offsets = getSelectionOffsets(el);
          const nextText = extractPlainText(el);
          syncingLocalInputRef.current = true;
          try {
            doc.setTableCell(tableId, row, col, nextText);
          } finally {
            syncingLocalInputRef.current = false;
          }
          syncDomFromDoc(offsets ?? undefined);
          syncSelectionState();
          force((n) => n + 1);
        }}
        onPaste={(e) => {
          e.preventDefault();
          const el = editorRef.current;
          if (!el) return;
          const plain = e.clipboardData.getData("text/plain");
          const cur = getCellText(obj, row, col);
          const offsets = getSelectionOffsets(el)
            ?? { start: cur.length, end: cur.length };
          const nextText = cur.slice(0, offsets.start) + plain
            + cur.slice(offsets.end);
          const caret = offsets.start + plain.length;
          doc.setTableCell(tableId, row, col, nextText);
          syncDomFromDoc({ start: caret, end: caret });
          syncSelectionState();
          force((n) => n + 1);
        }}
        onKeyUp={syncSelectionState}
        onMouseUp={syncSelectionState}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            onFinish(true);
            return;
          }
          if (e.metaKey || e.ctrlKey) {
            const sizeDir = fontSizeShortcutDirection(e);
            if (sizeDir !== null) {
              e.preventDefault();
              const el = editorRef.current;
              const offsets = el ? getSelectionOffsets(el) : null;
              if (offsets && offsets.end > offsets.start) {
                applySelectionAttrs({ fontSizeDirection: sizeDir });
              } else {
                doc.adjustTableCellFontSize(tableId, row, col, sizeDir);
                force((n) => n + 1);
              }
              return;
            }
            const k = e.key.toLowerCase();
            if (k === "b" || k === "i" || k === "u") {
              e.preventDefault();
              applyInlineFormat(
                k === "b" ? "bold" : k === "i" ? "italic" : "underline",
              );
              return;
            }
          }
          if (e.key === "Tab") {
            e.preventDefault();
            const total = obj.rows * obj.cols;
            const cur = row * obj.cols + col;
            const next = (cur + (e.shiftKey ? -1 : 1) + total) % total;
            onMoveCell(Math.floor(next / obj.cols), next % obj.cols);
            return;
          }
          if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) {
              const el = editorRef.current;
              if (!el) return;
              const cur = getCellText(obj, row, col);
              const offsets = getSelectionOffsets(el)
                ?? { start: cur.length, end: cur.length };
              const nextText = cur.slice(0, offsets.start) + "\n"
                + cur.slice(offsets.end);
              const caret = offsets.start + 1;
              doc.setTableCell(tableId, row, col, nextText);
              syncDomFromDoc({ start: caret, end: caret });
              syncSelectionState();
              force((n) => n + 1);
            } else if (row + 1 < obj.rows) {
              onMoveCell(row + 1, col);
            } else {
              onFinish(true);
            }
          }
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={(e) => {
          const related = e.relatedTarget as HTMLElement | null;
          if (related?.closest(".table-floating-toolbar")) {
            return;
          }
          if (performance.now() - openedAt.current < FOCUS_GRACE_MS) {
            editorRef.current?.focus({ preventScroll: true });
            return;
          }
          onFinish(false);
        }}
      />
    </div>
  );
}
