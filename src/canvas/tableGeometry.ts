import {
  type Bounds,
  DEFAULT_CELL_HEIGHT,
  DEFAULT_CELL_WIDTH,
  DEFAULT_FONT_FAMILY,
  type FontFamilyId,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  MIN_TABLE_COLS,
  MIN_TABLE_ROWS,
  type TableCellStyle,
  type TableObject,
} from "../document/schema";
import type { Point as XY } from "./coordinates";

/**
 * Pure geometry and structure helpers for tables. All coordinates are in world
 * units and have no DOM dependencies so they are fast to unit-test.
 */

export const TABLE_CELL_PAD_X = 10;
export const TABLE_CELL_PAD_Y = 8;
export const DEFAULT_TABLE_FONT_SIZE = 15;

export function tableWidth(t: Pick<TableObject, "colWidths">): number {
  let w = 0;
  for (const cw of t.colWidths) w += cw;
  return w;
}

export function tableHeight(t: Pick<TableObject, "rowHeights">): number {
  let h = 0;
  for (const rh of t.rowHeights) h += rh;
  return h;
}

export function tableBounds(t: TableObject): Bounds {
  return {
    minX: t.x,
    minY: t.y,
    maxX: t.x + tableWidth(t),
    maxY: t.y + tableHeight(t),
  };
}

export function cellIndex(cols: number, row: number, col: number): number {
  return row * cols + col;
}

export function getCellText(t: TableObject, row: number, col: number): string {
  if (row < 0 || row >= t.rows || col < 0 || col >= t.cols) return "";
  return t.cells[cellIndex(t.cols, row, col)] ?? "";
}

export function getCellStyle(
  t: TableObject,
  row: number,
  col: number,
): TableCellStyle | undefined {
  if (!t.cellStyles || row < 0 || row >= t.rows || col < 0 || col >= t.cols) {
    return undefined;
  }
  return t.cellStyles[cellIndex(t.cols, row, col)] ?? undefined;
}

/** World-space axis-aligned bounding box of a cell, accounting for table rotation. */
export function transformedCellBounds(
  t: TableObject,
  row: number,
  col: number,
): Bounds {
  const r = cellRect(t, row, col);
  const angle = t.rotation ?? 0;
  if (angle === 0) {
    return {
      minX: r.x,
      minY: r.y,
      maxX: r.x + r.width,
      maxY: r.y + r.height,
    };
  }
  const b = tableBounds(t);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const corners = [
    { x: r.x, y: r.y },
    { x: r.x + r.width, y: r.y },
    { x: r.x + r.width, y: r.y + r.height },
    { x: r.x, y: r.y + r.height },
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of corners) {
    const dx = pt.x - cx;
    const dy = pt.y - cy;
    const rx = cx + dx * cos - dy * sin;
    const ry = cy + dx * sin + dy * cos;
    if (rx < minX) minX = rx;
    if (ry < minY) minY = ry;
    if (rx > maxX) maxX = rx;
    if (ry > maxY) maxY = ry;
  }
  return { minX, minY, maxX, maxY };
}

/** Upright world-space rectangle for cell `(row, col)`. */
export function cellRect(
  t: TableObject,
  row: number,
  col: number,
): { x: number; y: number; width: number; height: number; } {
  let x = t.x;
  for (let c = 0; c < col; c++) x += t.colWidths[c] ?? DEFAULT_CELL_WIDTH;
  let y = t.y;
  for (let r = 0; r < row; r++) y += t.rowHeights[r] ?? DEFAULT_CELL_HEIGHT;
  return {
    x,
    y,
    width: t.colWidths[col] ?? DEFAULT_CELL_WIDTH,
    height: t.rowHeights[row] ?? DEFAULT_CELL_HEIGHT,
  };
}

/**
 * Which cell a world point lands in, accounting for table rotation.
 * Returns null if the point is outside the table.
 */
export function hitTestTableCell(
  t: TableObject,
  p: XY,
): { row: number; col: number; } | null {
  const b = tableBounds(t);
  const angle = t.rotation ?? 0;
  let lx = p.x;
  let ly = p.y;
  if (angle !== 0) {
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const dx = p.x - cx;
    const dy = p.y - cy;
    lx = cx + dx * cos - dy * sin;
    ly = cy + dx * sin + dy * cos;
  }
  if (lx < b.minX || lx > b.maxX || ly < b.minY || ly > b.maxY) return null;

  let col = t.cols - 1;
  let accX = t.x;
  for (let c = 0; c < t.cols; c++) {
    accX += t.colWidths[c] ?? DEFAULT_CELL_WIDTH;
    if (lx <= accX) {
      col = c;
      break;
    }
  }
  let row = t.rows - 1;
  let accY = t.y;
  for (let r = 0; r < t.rows; r++) {
    accY += t.rowHeights[r] ?? DEFAULT_CELL_HEIGHT;
    if (ly <= accY) {
      row = r;
      break;
    }
  }
  return { row, col };
}

export function clampRows(rows: number): number {
  return Math.min(MAX_TABLE_ROWS, Math.max(MIN_TABLE_ROWS, Math.round(rows)));
}

export function clampCols(cols: number): number {
  return Math.min(MAX_TABLE_COLS, Math.max(MIN_TABLE_COLS, Math.round(cols)));
}

/** Build a new table payload with clamped dimensions and empty row-major cells. */
export function createTableData(opts: {
  x: number;
  y: number;
  rows: number;
  cols: number;
  color: string;
  borderColor: string;
  headerRow?: boolean;
  headerBackground?: string;
  backgroundColor?: string;
  fontFamily?: FontFamilyId;
  fontSize?: number;
  cellWidth?: number;
  cellHeight?: number;
}): Omit<TableObject, "id" | "type" | "createdAt" | "updatedAt"> {
  const rows = clampRows(opts.rows);
  const cols = clampCols(opts.cols);
  const cw = opts.cellWidth ?? DEFAULT_CELL_WIDTH;
  const ch = opts.cellHeight ?? DEFAULT_CELL_HEIGHT;
  return {
    x: opts.x,
    y: opts.y,
    rows,
    cols,
    colWidths: Array.from({ length: cols }, () => cw),
    rowHeights: Array.from({ length: rows }, () => ch),
    cells: Array.from({ length: rows * cols }, () => ""),
    headerRow: opts.headerRow ?? true,
    borderColor: opts.borderColor,
    color: opts.color,
    headerBackground: opts.headerBackground,
    backgroundColor: opts.backgroundColor,
    fontFamily: opts.fontFamily ?? DEFAULT_FONT_FAMILY,
    fontSize: opts.fontSize ?? DEFAULT_TABLE_FONT_SIZE,
    rotation: 0,
  };
}

export function addTableRowData(
  t: TableObject,
): Pick<TableObject, "rows" | "rowHeights" | "cells" | "cellStyles"> | null {
  if (t.rows >= MAX_TABLE_ROWS) return null;
  const lastHeight = t.rowHeights[t.rowHeights.length - 1]
    ?? DEFAULT_CELL_HEIGHT;
  const res: Pick<
    TableObject,
    "rows" | "rowHeights" | "cells" | "cellStyles"
  > = {
    rows: t.rows + 1,
    rowHeights: [...t.rowHeights, lastHeight],
    cells: [...t.cells, ...Array.from({ length: t.cols }, () => "")],
  };
  if (t.cellStyles) {
    res.cellStyles = [
      ...t.cellStyles,
      ...Array.from({ length: t.cols }, () => null),
    ];
  }
  return res;
}

export function removeTableRowData(
  t: TableObject,
): Pick<TableObject, "rows" | "rowHeights" | "cells" | "cellStyles"> | null {
  if (t.rows <= MIN_TABLE_ROWS) return null;
  const count = (t.rows - 1) * t.cols;
  const res: Pick<
    TableObject,
    "rows" | "rowHeights" | "cells" | "cellStyles"
  > = {
    rows: t.rows - 1,
    rowHeights: t.rowHeights.slice(0, -1),
    cells: t.cells.slice(0, count),
  };
  if (t.cellStyles) {
    res.cellStyles = t.cellStyles.slice(0, count);
  }
  return res;
}

export function addTableColData(
  t: TableObject,
): Pick<TableObject, "cols" | "colWidths" | "cells" | "cellStyles"> | null {
  if (t.cols >= MAX_TABLE_COLS) return null;
  const lastWidth = t.colWidths[t.colWidths.length - 1] ?? DEFAULT_CELL_WIDTH;
  const nextCols = t.cols + 1;
  const nextCells: string[] = [];
  const nextStyles: (TableCellStyle | null)[] | undefined = t.cellStyles
    ? []
    : undefined;
  for (let r = 0; r < t.rows; r++) {
    for (let c = 0; c < t.cols; c++) {
      const idx = cellIndex(t.cols, r, c);
      nextCells.push(t.cells[idx] ?? "");
      if (nextStyles) nextStyles.push(t.cellStyles![idx] ?? null);
    }
    nextCells.push("");
    if (nextStyles) nextStyles.push(null);
  }
  const res: Pick<
    TableObject,
    "cols" | "colWidths" | "cells" | "cellStyles"
  > = {
    cols: nextCols,
    colWidths: [...t.colWidths, lastWidth],
    cells: nextCells,
  };
  if (nextStyles) res.cellStyles = nextStyles;
  return res;
}

export function removeTableColData(
  t: TableObject,
): Pick<TableObject, "cols" | "colWidths" | "cells" | "cellStyles"> | null {
  if (t.cols <= MIN_TABLE_COLS) return null;
  const nextCols = t.cols - 1;
  const nextCells: string[] = [];
  const nextStyles: (TableCellStyle | null)[] | undefined = t.cellStyles
    ? []
    : undefined;
  for (let r = 0; r < t.rows; r++) {
    for (let c = 0; c < nextCols; c++) {
      const idx = cellIndex(t.cols, r, c);
      nextCells.push(t.cells[idx] ?? "");
      if (nextStyles) nextStyles.push(t.cellStyles![idx] ?? null);
    }
  }
  const res: Pick<
    TableObject,
    "cols" | "colWidths" | "cells" | "cellStyles"
  > = {
    cols: nextCols,
    colWidths: t.colWidths.slice(0, -1),
    cells: nextCells,
  };
  if (nextStyles) res.cellStyles = nextStyles;
  return res;
}
