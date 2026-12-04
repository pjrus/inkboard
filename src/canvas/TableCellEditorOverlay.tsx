import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CanvasDocument } from "../document/crdt";
import type { TableObject, Viewport } from "../document/schema";
import { getFont } from "../text/fonts";
import type { CanvasRenderer } from "./CanvasRenderer";
import {
  cellRect,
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
  onFinish: () => void;
}

/**
 * Inline cell editor for a table: a single <textarea> positioned over the
 * active cell in world units, scaled by the viewport. Supports Tab/Shift+Tab
 * and Enter navigation across cells.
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
        if (changes.some((c) => c.id === tableId)) force((n) => n + 1);
      }),
    [doc, tableId],
  );

  useEffect(() => {
    const area = areaRef.current;
    const o = doc.get(tableId);
    if (!area || o?.type !== "table") return;
    openedAt.current = performance.now();
    area.value = getCellText(o, row, col);
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
  }, [doc, tableId, row, col]);

  if (obj?.type !== "table") return null;
  if (row >= obj.rows || col >= obj.cols) return null;

  const vp = renderer.getViewport();
  const rect = cellRect(obj, row, col);

  return (
    <div
      ref={hostRef}
      className="text-editor-host"
      style={{ transform: cellHostTransform(obj, row, col, vp) }}
    >
      <textarea
        ref={areaRef}
        className="text-editor table-cell-editor"
        aria-label={`Table cell row ${row + 1} column ${col + 1}`}
        spellCheck={false}
        style={{
          width: rect.width,
          height: rect.height,
          padding: `${TABLE_CELL_PAD_Y}px ${TABLE_CELL_PAD_X}px`,
          fontFamily: getFont(obj.fontFamily).stack,
          fontSize: obj.fontSize,
          fontWeight: obj.headerRow && row === 0 ? 600 : 400,
          lineHeight: 1.3,
          color: obj.color,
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
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            onFinish();
            return;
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
              onFinish();
            }
          }
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={() => {
          if (performance.now() - openedAt.current < FOCUS_GRACE_MS) {
            areaRef.current?.focus({ preventScroll: true });
            return;
          }
          onFinish();
        }}
      />
    </div>
  );
}
