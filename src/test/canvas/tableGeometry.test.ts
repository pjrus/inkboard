import { describe, expect, it } from "vitest";
import {
  addTableColData,
  addTableRowData,
  cellRect,
  createTableData,
  getCellText,
  hitTestTableCell,
  hitTestTableResizeHandle,
  removeTableColData,
  removeTableRowData,
  resizeTableTrack,
  tableBounds,
  tableHeight,
  tableResizeCursor,
  tableWidth,
} from "../../canvas/tableGeometry";
import {
  MAX_TABLE_COL_WIDTH,
  MAX_TABLE_ROW_HEIGHT,
  MIN_TABLE_COL_WIDTH,
  MIN_TABLE_ROW_HEIGHT,
  type TableObject,
} from "../../document/schema";

function makeTable(overrides: Partial<TableObject> = {}): TableObject {
  const base = createTableData({
    x: 100,
    y: 50,
    rows: 3,
    cols: 3,
    color: "#1b1b1f",
    borderColor: "#1b1b1f",
    cellWidth: 100,
    cellHeight: 40,
  });
  return {
    ...base,
    id: "t1",
    type: "table",
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("table geometry", () => {
  it("computes total width, height, bounds, and cell rects", () => {
    const t = makeTable();
    expect(tableWidth(t)).toBe(300);
    expect(tableHeight(t)).toBe(120);
    expect(tableBounds(t)).toEqual({
      minX: 100,
      minY: 50,
      maxX: 400,
      maxY: 170,
    });
    expect(cellRect(t, 1, 2)).toEqual({
      x: 300,
      y: 90,
      width: 100,
      height: 40,
    });
  });

  it("hit-tests cells accurately in upright and rotated frames", () => {
    const t = makeTable();
    expect(hitTestTableCell(t, { x: 150, y: 70 })).toEqual({ row: 0, col: 0 });
    expect(hitTestTableCell(t, { x: 350, y: 150 })).toEqual({ row: 2, col: 2 });
    expect(hitTestTableCell(t, { x: 50, y: 70 })).toBeNull();

    // Rotate 90 degrees clockwise about table centre (250, 110).
    // Local top-left cell centre (150, 70) -> offset (-100, -40) -> rotated (40, -100) -> (290, 10).
    const rotated = makeTable({ rotation: Math.PI / 2 });
    expect(hitTestTableCell(rotated, { x: 290, y: 10 })).toEqual({
      row: 0,
      col: 0,
    });
  });

  it("adds and removes rows while preserving existing cell values", () => {
    const t = makeTable({
      rows: 2,
      cols: 2,
      colWidths: [100, 100],
      rowHeights: [40, 40],
      cells: ["A", "B", "C", "D"],
    });
    const added = addTableRowData(t)!;
    expect(added.rows).toBe(3);
    expect(added.cells).toEqual(["A", "B", "C", "D", "", ""]);

    const removed = removeTableRowData({ ...t, ...added })!;
    expect(removed.rows).toBe(2);
    expect(removed.cells).toEqual(["A", "B", "C", "D"]);

    // Cannot shrink below 1 row
    const single = makeTable({
      rows: 1,
      cols: 2,
      colWidths: [100, 100],
      rowHeights: [40],
      cells: ["A", "B"],
    });
    expect(removeTableRowData(single)).toBeNull();
  });

  it("adds and removes columns while preserving row-major order", () => {
    const t = makeTable({
      rows: 2,
      cols: 2,
      colWidths: [100, 120],
      rowHeights: [40, 40],
      cells: ["A", "B", "C", "D"],
    });
    const added = addTableColData(t)!;
    expect(added.cols).toBe(3);
    expect(added.colWidths).toEqual([100, 120, 120]);
    expect(added.cells).toEqual(["A", "B", "", "C", "D", ""]);

    const updated: TableObject = { ...t, ...added };
    expect(getCellText(updated, 1, 1)).toBe("D");

    const removed = removeTableColData(updated)!;
    expect(removed.cols).toBe(2);
    expect(removed.cells).toEqual(["A", "B", "C", "D"]);
  });

  it("hit-tests column and row resize borders in upright and rotated frames", () => {
    const t = makeTable(); // x=100, y=50, 3x3, colWidths=[100,100,100], rowHeights=[40,40,40]
    // Internal column border between col 0 and col 1 at x=200
    expect(hitTestTableResizeHandle(t, { x: 202, y: 70 }, 6)).toEqual({
      axis: "col",
      index: 0,
    });
    // Outer right border of last col at x=400
    expect(hitTestTableResizeHandle(t, { x: 398, y: 110 }, 6)).toEqual({
      axis: "col",
      index: 2,
    });
    // Internal row border between row 0 and row 1 at y=90
    expect(hitTestTableResizeHandle(t, { x: 150, y: 92 }, 6)).toEqual({
      axis: "row",
      index: 0,
    });
    // Outer bottom border of last row at y=170
    expect(hitTestTableResizeHandle(t, { x: 250, y: 168 }, 6)).toEqual({
      axis: "row",
      index: 2,
    });
    // Interior of cell is not a border
    expect(hitTestTableResizeHandle(t, { x: 150, y: 70 }, 6)).toBeNull();
    // Left and top outer edges are not resize handles
    expect(hitTestTableResizeHandle(t, { x: 100, y: 70 }, 6)).toBeNull();
    expect(hitTestTableResizeHandle(t, { x: 150, y: 50 }, 6)).toBeNull();

    // Rotated 90 deg clockwise about centre (250, 110):
    // Local col 0 right border point (200, 110) -> offset (-50, 0) -> rotated (0, -50) -> (250, 60).
    const rotated = makeTable({ rotation: Math.PI / 2 });
    expect(hitTestTableResizeHandle(rotated, { x: 250, y: 60 }, 6)).toEqual({
      axis: "col",
      index: 0,
    });
  });

  it("clamps resized column widths and row heights and maps resize cursors", () => {
    expect(resizeTableTrack([100, 100], 0, 10, "col")).toEqual([
      MIN_TABLE_COL_WIDTH,
      100,
    ]);
    expect(resizeTableTrack([100, 100], 1, 2000, "col")).toEqual([
      100,
      MAX_TABLE_COL_WIDTH,
    ]);
    expect(resizeTableTrack([40, 40], 0, 5, "row")).toEqual([
      MIN_TABLE_ROW_HEIGHT,
      40,
    ]);
    expect(resizeTableTrack([40, 40], 1, 999, "row")).toEqual([
      40,
      MAX_TABLE_ROW_HEIGHT,
    ]);

    expect(tableResizeCursor("col", 0)).toBe("col-resize");
    expect(tableResizeCursor("row", 0)).toBe("row-resize");
    expect(tableResizeCursor("col", Math.PI / 2)).toBe("ns-resize");
    expect(tableResizeCursor("row", Math.PI / 2)).toBe("ew-resize");
  });
});
