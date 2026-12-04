import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanvasInteractionController } from "../../canvas/CanvasInteractionController";
import type { CanvasRenderer } from "../../canvas/CanvasRenderer";
import { DEFAULT_VIEWPORT } from "../../canvas/coordinates";
import { createTableData } from "../../canvas/tableGeometry";
import { CanvasDocument } from "../../document/crdt";
import {
  DEFAULT_LASSO_FILTER,
  type TableObject,
  type Tool,
} from "../../document/schema";

function makeFakeElement() {
  const listeners = new Map<string, Set<(e: any) => void>>();
  const captures = new Set<number>();
  return {
    style: { cursor: "default" },
    addEventListener(type: string, fn: (e: any) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (e: any) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event: any) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    setPointerCapture: (id: number) => captures.add(id),
    releasePointerCapture: (id: number) => captures.delete(id),
    hasPointerCapture: (id: number) => captures.has(id),
  };
}

function makeFakeWindow() {
  const listeners = new Map<string, Set<(e: any) => void>>();
  return {
    addEventListener(type: string, fn: (e: any) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (e: any) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event: any = {}) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
  };
}

function makePointerEvent(
  overrides: Partial<{
    type: string;
    pointerId: number;
    pointerType: string;
    clientX: number;
    clientY: number;
    button: number;
    pressure: number;
    shiftKey: boolean;
  }> = {},
) {
  return {
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    clientX: 100,
    clientY: 100,
    button: 0,
    pressure: 0.5,
    shiftKey: false,
    preventDefault: vi.fn(),
    ...overrides,
  };
}

describe("CanvasInteractionController", () => {
  const origWindow = globalThis.window;
  let fakeWindow: ReturnType<typeof makeFakeWindow>;

  beforeEach(() => {
    fakeWindow = makeFakeWindow();
    (globalThis as any).window = fakeWindow;
  });

  afterEach(() => {
    (globalThis as any).window = origWindow;
  });

  function setup(initialTool: Tool = "pen") {
    let tool: Tool = initialTool;
    let viewport = { ...DEFAULT_VIEWPORT };
    const el = makeFakeElement();
    const doc = new CanvasDocument();
    const strokes = () => doc.getAll().filter((o) => o.type === "stroke");

    const renderer = {
      selectedIds: new Set<string>(),
      selectedId: null,
      activeStroke: null,
      eraserCursor: null,
      dragPreview: null,
      selectionPreview: null,
      angleLabel: null,
      textResize: null,
      tableResize: null,
      hoveredTableResize: null,
      editingTextId: null,
      selectedTableCell: null,
      editingTableCell: null,
      lassoPath: null,
      cropSession: null,
      getViewport: () => viewport,
      setViewport: (vp: typeof viewport) => {
        viewport = vp;
      },
      getSize: () => ({ width: 800, height: 600 }),
      invalidateStatic: vi.fn(),
      invalidateOverlay: vi.fn(),
      getStrokes: strokes,
      hitTestText: () => undefined,
      hitTestTable: (p: { x: number; y: number; }) =>
        doc.getAll().find((o): o is TableObject =>
          o.type === "table"
          && p.x >= o.x
          && p.x <= o.x + o.colWidths.reduce((a, b) => a + b, 0)
          && p.y >= o.y
          && p.y <= o.y + o.rowHeights.reduce((a, b) => a + b, 0)
        ),
      hitTestPage: () => undefined,
      hitTestLink: () => null,
      rotationHandle: () => null,
      textResizeHandle: () => null,
      soleSelectedTable: () => {
        if (renderer.selectedIds.size !== 1) return undefined;
        const [id] = renderer.selectedIds;
        const o = doc.get(id);
        return o?.type === "table" ? o : undefined;
      },
      selectionPivot: () => null,
      getSelectionBounds: () => null,
    } as unknown as CanvasRenderer;

    const onSelectedTableCellChange = vi.fn();
    const onEditingTableCellChange = vi.fn();
    const controller = new CanvasInteractionController(
      el as unknown as HTMLElement,
      renderer,
      doc,
      {
        getTool: () => tool,
        getMode: () => "edit",
        getLassoFilter: () => DEFAULT_LASSO_FILTER,
        getColor: () => "#1b1b1f",
        getWidth: () => 3,
        getTextStyle: () => ({
          fontFamily: "open-sans",
          fontSize: 20,
          color: "#1b1b1f",
          textAlign: "left",
        }),
        stylusSeen: () => false,
        onStylusSeen: vi.fn(),
        onViewportChange: vi.fn(),
        onSelectionChange: vi.fn(),
        onObjectSelectionChange: vi.fn(),
        onEditingTextChange: vi.fn(),
        onSelectedTableCellChange,
        onEditingTableCellChange,
      },
    );

    return {
      el,
      doc,
      renderer,
      controller,
      onSelectedTableCellChange,
      onEditingTableCellChange,
      setTool: (t: Tool) => {
        tool = t;
      },
    };
  }

  it("clears leaked pinch touch IDs on window pointerup so single-finger drawing recovers", () => {
    const { el, doc, controller } = setup("pen");

    // First finger starts drawing, second finger switches to pinching.
    el.dispatch(
      "pointerdown",
      makePointerEvent({ pointerId: 1, clientX: 50, clientY: 50 }),
    );
    el.dispatch(
      "pointerdown",
      makePointerEvent({ pointerId: 2, clientX: 150, clientY: 50 }),
    );
    expect(doc.getAll()).toHaveLength(0);

    // First finger lifts on element; second finger lifts outside element (window only).
    el.dispatch(
      "pointerup",
      makePointerEvent({ type: "pointerup", pointerId: 1 }),
    );
    fakeWindow.dispatch(
      "pointerup",
      makePointerEvent({ type: "pointerup", pointerId: 2 }),
    );

    // Next single-finger touch must draw a stroke instead of entering pinch mode.
    el.dispatch(
      "pointerdown",
      makePointerEvent({ pointerId: 3, clientX: 20, clientY: 20 }),
    );
    el.dispatch(
      "pointermove",
      makePointerEvent({
        type: "pointermove",
        pointerId: 3,
        clientX: 80,
        clientY: 80,
      }),
    );
    el.dispatch(
      "pointerup",
      makePointerEvent({
        type: "pointerup",
        pointerId: 3,
        clientX: 80,
        clientY: 80,
      }),
    );

    expect(doc.getAll()).toHaveLength(1);
    controller.destroy();
    doc.destroy();
  });

  it("splits a stroke with the precision eraser", () => {
    const { el, doc, controller, setTool } = setup("pen");
    doc.addStroke({
      tool: "pen",
      color: "#000000",
      width: 2,
      points: [0, 50, 0.5, 200, 50, 0.5],
      bounds: { minX: -2, minY: 48, maxX: 202, maxY: 52 },
    });

    setTool("eraser");
    el.dispatch(
      "pointerdown",
      makePointerEvent({
        pointerType: "mouse",
        pointerId: 1,
        clientX: 100,
        clientY: 50,
      }),
    );
    el.dispatch(
      "pointerup",
      makePointerEvent({
        type: "pointerup",
        pointerType: "mouse",
        pointerId: 1,
        clientX: 100,
        clientY: 50,
      }),
    );

    expect(doc.getAll()).toHaveLength(2);
    controller.destroy();
    doc.destroy();
  });

  it("deletes the whole stroke with the object eraser (strokeEraser)", () => {
    const { el, doc, controller, setTool } = setup("pen");
    doc.addStroke({
      tool: "pen",
      color: "#000000",
      width: 2,
      points: [0, 50, 0.5, 200, 50, 0.5],
      bounds: { minX: -2, minY: 48, maxX: 202, maxY: 52 },
    });

    setTool("strokeEraser");
    el.dispatch(
      "pointerdown",
      makePointerEvent({
        pointerType: "mouse",
        pointerId: 1,
        clientX: 100,
        clientY: 50,
      }),
    );
    el.dispatch(
      "pointerup",
      makePointerEvent({
        type: "pointerup",
        pointerType: "mouse",
        pointerId: 1,
        clientX: 100,
        clientY: 50,
      }),
    );

    expect(doc.getAll()).toHaveLength(0);
    controller.destroy();
    doc.destroy();
  });

  it("drills down through table -> cell -> inline edit on successive clicks", () => {
    vi.useFakeTimers();
    try {
      const {
        el,
        doc,
        controller,
        onSelectedTableCellChange,
        onEditingTableCellChange,
      } = setup("pan");
      const table = doc.addTable(
        createTableData({
          x: 100,
          y: 100,
          rows: 2,
          cols: 2,
          color: "#1b1b1f",
          borderColor: "#1b1b1f",
          cellWidth: 100,
          cellHeight: 50,
        }),
      );

      // Click 1: selects whole table (no cell selected yet)
      el.dispatch(
        "pointerdown",
        makePointerEvent({
          pointerType: "mouse",
          pointerId: 1,
          clientX: 250,
          clientY: 175,
        }),
      );
      el.dispatch(
        "pointerup",
        makePointerEvent({
          type: "pointerup",
          pointerType: "mouse",
          pointerId: 1,
          clientX: 250,
          clientY: 175,
        }),
      );
      expect(controller.getSelectedIds()).toEqual([table.id]);
      expect(onSelectedTableCellChange).not.toHaveBeenCalled();
      expect(onEditingTableCellChange).not.toHaveBeenCalled();

      // Advance past double-tap window, then Click 2 on cell (1, 1): selects cell
      vi.advanceTimersByTime(600);
      el.dispatch(
        "pointerdown",
        makePointerEvent({
          pointerType: "mouse",
          pointerId: 2,
          clientX: 250,
          clientY: 175,
        }),
      );
      el.dispatch(
        "pointerup",
        makePointerEvent({
          type: "pointerup",
          pointerType: "mouse",
          pointerId: 2,
          clientX: 250,
          clientY: 175,
        }),
      );
      expect(onSelectedTableCellChange).toHaveBeenLastCalledWith({
        tableId: table.id,
        row: 1,
        col: 1,
      });
      expect(onEditingTableCellChange).not.toHaveBeenCalled();

      // Advance past double-tap window, then Click 3 on same cell: opens inline edit
      vi.advanceTimersByTime(600);
      el.dispatch(
        "pointerdown",
        makePointerEvent({
          pointerType: "mouse",
          pointerId: 3,
          clientX: 250,
          clientY: 175,
        }),
      );
      el.dispatch(
        "pointerup",
        makePointerEvent({
          type: "pointerup",
          pointerType: "mouse",
          pointerId: 3,
          clientX: 250,
          clientY: 175,
        }),
      );
      expect(onEditingTableCellChange).toHaveBeenLastCalledWith({
        tableId: table.id,
        row: 1,
        col: 1,
      });

      controller.destroy();
      doc.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resizes table column width and row height uniformly via desktop mouse drag with single-step undo", () => {
    const { el, doc, renderer, controller } = setup("pan");
    const table = doc.addTable(
      createTableData({
        x: 100,
        y: 100,
        rows: 2,
        cols: 2,
        color: "#1b1b1f",
        borderColor: "#1b1b1f",
        cellWidth: 100,
        cellHeight: 50,
      }),
    );

    // Select the table first
    el.dispatch(
      "pointerdown",
      makePointerEvent({
        pointerType: "mouse",
        pointerId: 1,
        clientX: 150,
        clientY: 125,
      }),
    );
    el.dispatch(
      "pointerup",
      makePointerEvent({
        type: "pointerup",
        pointerType: "mouse",
        pointerId: 1,
        clientX: 150,
        clientY: 125,
      }),
    );
    expect(controller.getSelectedIds()).toEqual([table.id]);

    // Hover over column 0 right divider (x = 200, y = 125) -> col-resize cursor & hover guide
    el.dispatch(
      "pointermove",
      makePointerEvent({
        type: "pointermove",
        pointerType: "mouse",
        pointerId: 1,
        clientX: 200,
        clientY: 125,
      }),
    );
    expect(el.style.cursor).toBe("col-resize");
    expect(renderer.hoveredTableResize).toEqual({
      id: table.id,
      axis: "col",
      index: 0,
    });

    // Drag column 0 divider right by +60px
    el.dispatch(
      "pointerdown",
      makePointerEvent({
        pointerType: "mouse",
        pointerId: 2,
        clientX: 200,
        clientY: 125,
      }),
    );
    el.dispatch(
      "pointermove",
      makePointerEvent({
        type: "pointermove",
        pointerType: "mouse",
        pointerId: 2,
        clientX: 260,
        clientY: 125,
      }),
    );
    expect(renderer.tableResize?.colWidths).toEqual([160, 100]);
    // Not committed to CRDT until pointerup
    expect((doc.get(table.id) as TableObject).colWidths).toEqual([100, 100]);

    el.dispatch(
      "pointerup",
      makePointerEvent({
        type: "pointerup",
        pointerType: "mouse",
        pointerId: 2,
        clientX: 260,
        clientY: 125,
      }),
    );
    expect(renderer.tableResize).toBeNull();
    expect((doc.get(table.id) as TableObject).colWidths).toEqual([160, 100]);

    // Drag row 1 bottom border (y = 200) down by +30px
    el.dispatch(
      "pointerdown",
      makePointerEvent({
        pointerType: "mouse",
        pointerId: 3,
        clientX: 150,
        clientY: 200,
      }),
    );
    el.dispatch(
      "pointermove",
      makePointerEvent({
        type: "pointermove",
        pointerType: "mouse",
        pointerId: 3,
        clientX: 150,
        clientY: 230,
      }),
    );
    el.dispatch(
      "pointerup",
      makePointerEvent({
        type: "pointerup",
        pointerType: "mouse",
        pointerId: 3,
        clientX: 150,
        clientY: 230,
      }),
    );
    expect((doc.get(table.id) as TableObject).rowHeights).toEqual([50, 80]);

    // Single undo reverts the row resize, second undo reverts the column resize
    doc.undo();
    expect((doc.get(table.id) as TableObject).rowHeights).toEqual([50, 50]);
    doc.undo();
    expect((doc.get(table.id) as TableObject).colWidths).toEqual([100, 100]);

    // Touch drag on a divider is ignored for now (desktop-only priority)
    el.dispatch(
      "pointerdown",
      makePointerEvent({
        pointerType: "touch",
        pointerId: 4,
        clientX: 200,
        clientY: 125,
      }),
    );
    expect(renderer.tableResize).toBeNull();

    controller.destroy();
    doc.destroy();
  });
});
