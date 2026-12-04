import { describe, expect, it } from "vitest";
import {
  addTableColData,
  addTableRowData,
  createTableData,
  getCellStyle,
  removeTableColData,
  removeTableRowData,
} from "../../canvas/tableGeometry";
import { lassoHits } from "../../canvas/transform";
import { CanvasDocument } from "../../document/crdt";
import { DEFAULT_LASSO_FILTER, type TableObject } from "../../document/schema";

describe("table CRDT objects", () => {
  it("adds, edits cells, updates structure, and supports undo/redo", () => {
    const doc = new CanvasDocument();
    const t = doc.addTable(
      createTableData({
        x: 20,
        y: 30,
        rows: 2,
        cols: 2,
        color: "#1b1b1f",
        borderColor: "#1b1b1f",
      }),
    );

    expect(doc.get(t.id)?.type).toBe("table");

    doc.setTableCell(t.id, 0, 0, "Name", false);
    doc.setTableCell(t.id, 0, 1, "Score", false);
    const afterEdit = doc.get(t.id) as TableObject;
    expect(afterEdit.cells).toEqual(["Name", "Score", "", ""]);

    const rowPatch = addTableRowData(afterEdit)!;
    doc.updateTable(t.id, rowPatch);
    expect((doc.get(t.id) as TableObject).rows).toBe(3);

    const colPatch = addTableColData(doc.get(t.id) as TableObject)!;
    doc.updateTable(t.id, colPatch);
    expect((doc.get(t.id) as TableObject).cols).toBe(3);

    doc.undo();
    expect((doc.get(t.id) as TableObject).cols).toBe(2);
    doc.redo();
    expect((doc.get(t.id) as TableObject).cols).toBe(3);
  });

  it("translates, rotates, clones, and lasso-selects tables", () => {
    const doc = new CanvasDocument();
    const t = doc.addTable(
      createTableData({
        x: 0,
        y: 0,
        rows: 2,
        cols: 2,
        color: "#1b1b1f",
        borderColor: "#1b1b1f",
        cellWidth: 100,
        cellHeight: 50,
      }),
    );
    doc.setTableCell(t.id, 0, 0, "Header", false);

    doc.translateObjects([t.id], 50, 25);
    const moved = doc.get(t.id) as TableObject;
    expect(moved.x).toBe(50);
    expect(moved.y).toBe(25);

    doc.rotateObjects([t.id], Math.PI / 2, { x: 150, y: 75 });
    const rotated = doc.get(t.id) as TableObject;
    expect(rotated.rotation).toBeCloseTo(Math.PI / 2);

    const [cloneId] = doc.cloneObjects([rotated], 40, 40);
    const cloned = doc.get(cloneId) as TableObject;
    expect(cloned.id).not.toBe(t.id);
    expect(cloned.cells[0]).toBe("Header");
    expect(cloned.x).toBeCloseTo(rotated.x + 40);

    // Lasso polygon covering the original moved table
    const poly = [
      { x: 0, y: -100 },
      { x: 350, y: -100 },
      { x: 350, y: 250 },
      { x: 0, y: 250 },
    ];
    const hits = lassoHits([moved], poly, DEFAULT_LASSO_FILTER);
    expect(hits.map((h) => h.id)).toEqual([t.id]);

    // Lasso filter distinguishes tables independently from text, ink, and images
    expect(
      lassoHits([moved], poly, {
        ink: true,
        text: true,
        tables: false,
        images: true,
      }),
    ).toEqual([]);
    expect(
      lassoHits([moved], poly, {
        ink: false,
        text: false,
        tables: true,
        images: false,
      }).map((h) => h.id),
    ).toEqual([t.id]);
  });

  it("supports per-cell styles, inline text formatting, font size stepping, and preserves styles on row/col resize and clone", () => {
    const doc = new CanvasDocument();
    const t = doc.addTable(
      createTableData({
        x: 0,
        y: 0,
        rows: 2,
        cols: 2,
        color: "#1b1b1f",
        borderColor: "#1b1b1f",
      }),
    );

    doc.setTableCell(t.id, 1, 1, "Important value", false);
    doc.setTableCellStyle(t.id, 1, 1, {
      backgroundColor: "#fff9c4",
      textAlign: "center",
      fontFamily: "roboto",
      color: "#d93025",
    });
    doc.adjustTableCellFontSize(t.id, 1, 1, 1);
    doc.formatTableCellText(t.id, 1, 1, 0, 9, {
      bold: true,
      italic: true,
      underline: true,
    });

    const styled = doc.get(t.id) as TableObject;
    const cell = getCellStyle(styled, 1, 1);
    expect(cell?.backgroundColor).toBe("#fff9c4");
    expect(cell?.textAlign).toBe("center");
    expect(cell?.fontFamily).toBe("roboto");
    expect(cell?.color).toBe("#d93025");
    expect(cell?.fontSize).toBeGreaterThan(styled.fontSize);
    expect(cell?.runs).toEqual([
      { text: "Important", bold: true, italic: true, underline: true },
      { text: " value" },
    ]);

    // Adding & removing columns/rows keeps cellStyles aligned
    const colAdded = addTableColData(styled)!;
    doc.updateTable(t.id, colAdded);
    expect(getCellStyle(doc.get(t.id) as TableObject, 1, 1)?.backgroundColor)
      .toBe("#fff9c4");

    const rowAdded = addTableRowData(doc.get(t.id) as TableObject)!;
    doc.updateTable(t.id, rowAdded);
    expect(getCellStyle(doc.get(t.id) as TableObject, 1, 1)?.backgroundColor)
      .toBe("#fff9c4");

    const rowRemoved = removeTableRowData(doc.get(t.id) as TableObject)!;
    doc.updateTable(t.id, rowRemoved);
    const colRemoved = removeTableColData(doc.get(t.id) as TableObject)!;
    doc.updateTable(t.id, colRemoved);
    expect(getCellStyle(doc.get(t.id) as TableObject, 1, 1)?.runs).toEqual(
      cell?.runs,
    );

    // Cloning preserves cellStyles
    const [cloneId] = doc.cloneObjects([doc.get(t.id) as TableObject], 20, 20);
    const cloned = doc.get(cloneId) as TableObject;
    expect(getCellStyle(cloned, 1, 1)).toEqual(cell);
  });
});
