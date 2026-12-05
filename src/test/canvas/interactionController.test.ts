import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanvasInteractionController } from "../../canvas/CanvasInteractionController";
import type { CanvasRenderer } from "../../canvas/CanvasRenderer";
import { DEFAULT_VIEWPORT } from "../../canvas/coordinates";
import { strokeOutline } from "../../canvas/strokeGeometry";
import { createTableData } from "../../canvas/tableGeometry";
import { CanvasDocument } from "../../document/crdt";
import {
  DEFAULT_LASSO_FILTER,
  type StrokeObject,
  type TableObject,
  type Tool,
  unpackPoints,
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

  it("keeps stroke outline identical between live preview and committed stroke on release", () => {
    const { el, doc, renderer, controller, setTool } = setup("pen");

    const drawAndCompare = (
      tool: "pen" | "pencil" | "highlighter",
      pointerType: "mouse" | "pen" | "touch",
      samples: { x: number; y: number; pressure?: number; }[],
    ) => {
      setTool(tool);
      const first = samples[0];
      el.dispatch(
        "pointerdown",
        makePointerEvent({
          type: "pointerdown",
          pointerId: 10,
          pointerType,
          clientX: first.x,
          clientY: first.y,
          pressure: first.pressure ?? 0.5,
        }),
      );
      for (let i = 1; i < samples.length; i++) {
        el.dispatch(
          "pointermove",
          makePointerEvent({
            type: "pointermove",
            pointerId: 10,
            pointerType,
            clientX: samples[i].x,
            clientY: samples[i].y,
            pressure: samples[i].pressure ?? 0.5,
          }),
        );
      }
      expect(renderer.activeStroke).not.toBeNull();
      const live = renderer.activeStroke!;
      const liveOutline = strokeOutline(
        live.points.slice(),
        live.tool,
        live.width,
        live.hasPressure,
      );

      const last = samples[samples.length - 1];
      el.dispatch(
        "pointerup",
        makePointerEvent({
          type: "pointerup",
          pointerId: 10,
          pointerType,
          clientX: last.x,
          clientY: last.y,
          pressure: last.pressure ?? 0.5,
        }),
      );

      const strokes = doc
        .getAll()
        .filter((o): o is StrokeObject => o.type === "stroke");
      const committed = strokes[strokes.length - 1];
      const committedOutline = strokeOutline(
        unpackPoints(committed.points),
        committed.tool,
        committed.width,
      );
      expect(committedOutline).toEqual(liveOutline);
      return committed;
    };

    // Sharp L-shaped corner (previously jumped 35+ px due to RDP + streamline)
    const corner = [];
    for (let i = 0; i <= 50; i++) corner.push({ x: i * 2, y: 0 });
    for (let i = 1; i <= 50; i++) corner.push({ x: 100, y: i * 2 });
    drawAndCompare("pen", "mouse", corner);

    // Stylus straight line with varying pressure (previously flattened by RDP)
    const pressureLine = Array.from({ length: 40 }, (_, i) => ({
      x: i * 4,
      y: 20,
      pressure: 0.1 + 0.85 * Math.sin((i / 39) * Math.PI),
    }));
    const committedPressure = drawAndCompare("pen", "pen", pressureLine);
    const pressures = unpackPoints(committedPressure.points).map(
      (p) => p.pressure ?? 0.5,
    );
    expect(Math.max(...pressures) - Math.min(...pressures)).toBeGreaterThan(
      0.7,
    );

    // Tight detailed loop with pencil
    const loop = Array.from({ length: 60 }, (_, i) => {
      const a = (i / 59) * Math.PI * 2;
      return { x: 100 + Math.cos(a) * 12, y: 100 + Math.sin(a) * 12 };
    });
    drawAndCompare("pencil", "touch", loop);

    // Fast sweeping highlighter stroke
    const sweep = Array.from({ length: 25 }, (_, i) => ({
      x: i * 16,
      y: 200 + Math.sin(i / 4) * 30,
    }));
    drawAndCompare("highlighter", "mouse", sweep);

    // Single-point tap
    drawAndCompare("pen", "mouse", [{ x: 40, y: 40 }]);

    controller.destroy();
    doc.destroy();
  });

  it("filters sub-pixel jitter live while preserving stylus pressure changes", () => {
    const { el, doc, renderer, controller } = setup("pen");

    // Mouse micro-jitter (< 0.3px) is dropped live
    el.dispatch(
      "pointerdown",
      makePointerEvent({
        pointerType: "mouse",
        pointerId: 1,
        clientX: 100,
        clientY: 100,
      }),
    );
    for (let i = 1; i <= 10; i++) {
      el.dispatch(
        "pointermove",
        makePointerEvent({
          type: "pointermove",
          pointerType: "mouse",
          pointerId: 1,
          clientX: 100 + i * 0.01,
          clientY: 100,
        }),
      );
    }
    expect(renderer.activeStroke!.points).toHaveLength(1);
    el.dispatch(
      "pointerup",
      makePointerEvent({
        type: "pointerup",
        pointerType: "mouse",
        pointerId: 1,
        clientX: 100,
        clientY: 100,
      }),
    );

    // Stylus pressure change on a stationary point is kept live
    el.dispatch(
      "pointerdown",
      makePointerEvent({
        pointerType: "pen",
        pointerId: 2,
        clientX: 200,
        clientY: 200,
        pressure: 0.2,
      }),
    );
    el.dispatch(
      "pointermove",
      makePointerEvent({
        type: "pointermove",
        pointerType: "pen",
        pointerId: 2,
        clientX: 200.01,
        clientY: 200,
        pressure: 0.8,
      }),
    );
    expect(renderer.activeStroke!.points).toHaveLength(2);

    controller.destroy();
    doc.destroy();
  });
});
