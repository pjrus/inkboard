import { describe, expect, it } from "vitest";
import {
  addTableColData,
  addTableRowData,
  cellRect,
  createTableData,
  getCellText,
  hitTestTableCell,
  removeTableColData,
  removeTableRowData,
  tableBounds,
  tableHeight,
  tableWidth,
} from "../../canvas/tableGeometry";
import type { TableObject } from "../../document/schema";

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
});
