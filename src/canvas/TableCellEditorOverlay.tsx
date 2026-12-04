import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CanvasDocument } from "../document/crdt";
import type { FontFamilyId, TableObject, Viewport } from "../document/schema";
import { useToolStore } from "../store/toolStore";
import { getFont } from "../text/fonts";
import { nextFontSizeStep } from "../text/textCommands";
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
 * Inline cell editor for a table: a single <textarea> positioned over the
 * active cell in world units, scaled by the viewport. Supports Tab/Shift+Tab
 * and Enter navigation across cells, text highlight tracking for the floating
 * contextual toolbar, and inline bold/italic/underline formatting.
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
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const openedAt = useRef(0);
  const [, force] = useState(0);

  const obj = doc.get(tableId);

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
        if (changes.some((c) => c.id === tableId)) {
          const area = areaRef.current;
          const o = doc.get(tableId);
          if (area && o?.type === "table") {
            const next = getCellText(o, row, col);
            if (area.value !== next) {
              area.value = next;
            }
          }
          force((n) => n + 1);
        }
      }),
    [doc, tableId, row, col],
  );

  useEffect(() => {
    const area = areaRef.current;
    const o = doc.get(tableId);
    if (!area || o?.type !== "table") return;
    openedAt.current = performance.now();
    area.value = getCellText(o, row, col);
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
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
    const area = areaRef.current;
    const highlighted = !!area && area.selectionStart !== area.selectionEnd;
    const store = useToolStore.getState();
    if (store.hasTableTextSelection !== highlighted) {
      store.setHasTableTextSelection(highlighted);
    }
    if (highlighted && area) {
      const o = doc.get(tableId);
      const cellStyle = o?.type === "table"
        ? getCellStyle(o, row, col)
        : undefined;
      const runs = cellStyle?.runs;
      const fmt = activeFormatInRange(
        runs,
        area.selectionStart,
        area.selectionEnd,
      );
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
          area.selectionStart,
          area.selectionEnd,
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
    const area = areaRef.current;
    const o = doc.get(tableId);
    if (!area || o?.type !== "table") return;
    const start = area.selectionStart;
    const end = area.selectionEnd;
    if (end <= start) {
      const cur = getCellStyle(o, row, col)?.[format];
      doc.setTableCellTypingStyle(tableId, row, col, { [format]: !cur });
      area.focus({ preventScroll: true });
      force((n) => n + 1);
      return;
    }
    const runs = getCellStyle(o, row, col)?.runs;
    const current = activeFormatInRange(runs, start, end);
    doc.formatTableCellText(tableId, row, col, start, end - start, {
      [format]: current[format] ? null : true,
    });
    area.focus({ preventScroll: true });
    area.setSelectionRange(start, end);
    syncSelectionState();
    force((n) => n + 1);
  };

  const applySelectionAttrs = (detail: {
    fontFamily?: FontFamilyId;
    fontSize?: number;
    fontSizeDirection?: 1 | -1;
    color?: string;
  }) => {
    const area = areaRef.current;
    const o = doc.get(tableId);
    if (!area || o?.type !== "table") return;
    const start = area.selectionStart;
    const end = area.selectionEnd;
    if (end <= start) return;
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
    area.focus({ preventScroll: true });
    area.setSelectionRange(start, end);
    syncSelectionState();
    force((n) => n + 1);
  };

  useEffect(() => {
    const onSelectionChange = () => {
      if (document.activeElement === areaRef.current) {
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
  const runs = style?.runs;
  const hasRuns = Boolean(runs && runs.length > 0);

  return (
    <div
      ref={hostRef}
      className="text-editor-host"
      style={{ transform: cellHostTransform(obj, row, col, vp) }}
    >
      {hasRuns && runs && (
        <div
          className="text-editor-backdrop table-cell-editor"
          aria-hidden="true"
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
          }}
        >
          {runs.map((run, idx) => (
            <span
              key={idx}
              style={{
                fontFamily: run.fontFamily
                  ? getFont(run.fontFamily).stack
                  : undefined,
                fontSize: run.fontSize ?? undefined,
                color: run.color ?? undefined,
                fontWeight: run.bold ? 700 : baseWeight,
                fontStyle: run.italic ? "italic" : "normal",
                textDecoration: run.underline ? "underline" : "none",
              }}
            >
              {run.text}
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={areaRef}
        className={"text-editor table-cell-editor"
          + (hasRuns ? " text-editor-rich" : "")}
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
          color: hasRuns ? "transparent" : color,
          textAlign,
          backgroundColor: "transparent",
          outlineWidth: Math.max(1, 2 / vp.scale),
        }}
        onInput={(e) => {
          doc.setTableCell(
            tableId,
            row,
            col,
            (e.target as HTMLTextAreaElement).value,
          );
          syncSelectionState();
          force((n) => n + 1);
        }}
        onSelect={syncSelectionState}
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
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (row + 1 < obj.rows) {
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
            areaRef.current?.focus({ preventScroll: true });
            return;
          }
          onFinish(false);
        }}
      />
    </div>
  );
}
