import { useEffect, useRef, useState } from "react";
import type { CanvasDocument } from "../document/crdt";
import type { Viewport } from "../document/schema";
import { useToolStore } from "../store/toolStore";
import { canvasTheme } from "../theme/canvasTheme";
import { TableToolbar } from "../ui/TableToolbar";
import { TextToolbar } from "../ui/TextToolbar";
import { CanvasInteractionController } from "./CanvasInteractionController";
import { CanvasRenderer } from "./CanvasRenderer";
import { TableCellEditorOverlay } from "./TableCellEditorOverlay";
import { TextEditorOverlay } from "./TextEditorOverlay";

export interface CanvasHandles {
  renderer: CanvasRenderer;
  controller: CanvasInteractionController;
}

interface Props {
  doc: CanvasDocument;
  initialViewport: Viewport;
  onViewportChange: (vp: Viewport) => void;
  onReady: (handles: CanvasHandles | null) => void;
}

/**
 * Thin React host for the imperative canvas. React never re-renders on
 * pointer movement; everything hot lives in the renderer/controller. The one
 * React child is the inline text editor, mounted only while a text box is
 * actually being edited.
 */
export function CanvasViewport({
  doc,
  initialViewport,
  onViewportChange,
  onReady,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const staticRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const tool = useToolStore((s) => s.tool);
  const canvasMode = useToolStore((s) => s.canvasMode);
  const editingTextId = useToolStore((s) => s.editingTextId);
  const editingTableCell = useToolStore((s) => s.editingTableCell);
  const handlesRef = useRef<CanvasHandles | null>(null);
  const [handles, setHandles] = useState<CanvasHandles | null>(null);

  useEffect(() => {
    const container = containerRef.current!;
    const renderer = new CanvasRenderer(
      staticRef.current!,
      overlayRef.current!,
      doc,
    );
    renderer.setViewport(initialViewport);

    const store = useToolStore;
    const controller = new CanvasInteractionController(
      container,
      renderer,
      doc,
      {
        getTool: () => store.getState().tool,
        getMode: () => store.getState().canvasMode,
        getLassoFilter: () => store.getState().lassoFilter,
        getColor: () => {
          const s = store.getState();
          if (s.tool === "highlighter") return s.highlighterColor ?? s.color;
          if (s.tool === "pencil") return s.pencilColor ?? s.color;
          return s.penColor ?? s.color;
        },
        getWidth: () => {
          const s = store.getState();
          return s.tool === "highlighter"
            ? (s.highlighterWidth ?? s.width)
            : s.width;
        },
        getTextStyle: () => {
          const s = store.getState();
          return {
            fontFamily: s.textFont,
            fontSize: s.textFontSize,
            color: s.textColor,
            textAlign: s.textAlign,
            backgroundColor: s.textBackgroundColor,
          };
        },
        stylusSeen: () => store.getState().stylusSeen,
        onStylusSeen: () => store.getState().markStylusSeen(),
        onViewportChange: (vp) => {
          store.getState().setZoom(vp.scale);
          onViewportChange(vp);
        },
        onSelectionChange: (id) => store.getState().setSelectedObjectId(id),
        onObjectSelectionChange: (sel) => store.getState().setSelection(sel),
        onEditingTextChange: (id) => store.getState().setEditingTextId(id),
        onSelectedTableCellChange: (cell) =>
          store.getState().setSelectedTableCell(cell),
        onEditingTableCellChange: (cell) =>
          store.getState().setEditingTableCell(cell),
        onCroppingImageChange: (id) => store.getState().setCroppingImageId(id),
      },
    );
    store.getState().setSelectionCommands({
      setWidth: (w) => controller.setSelectionWidth(w),
      adjustWidth: (d) => controller.adjustSelectionWidth(d),
      setColor: (c) => controller.setSelectionColor(c),
      setFont: (f) => controller.setSelectionFont(f),
      setFontSize: (n) => controller.setSelectionFontSize(n),
      adjustFontSize: (d) => controller.adjustSelectionFontSize(d),
      setAlign: (a) => controller.setSelectionAlign(a),
      setTextBackground: (c) => controller.setSelectionTextBackground(c),
      toggleBulletList: () => controller.toggleSelectionBulletList(),
      toggleNumberedList: () => controller.toggleSelectionNumberedList(),
      toggleTextFormat: (fmt) => controller.toggleSelectionTextFormat(fmt),
      rotate: (angle) => controller.rotateSelection(angle),
      editText: () => controller.editSelectedText(),
      editTableCell: () => controller.editSelectedTableCell(),
      addTableRow: () => controller.addSelectedTableRow(),
      removeTableRow: () => controller.removeSelectedTableRow(),
      addTableCol: () => controller.addSelectedTableCol(),
      removeTableCol: () => controller.removeSelectedTableCol(),
      toggleTableHeader: () => controller.toggleSelectedTableHeader(),
      setTableBackground: (c) => controller.setSelectedTableBackground(c),
      clearTableCellSelection: () => controller.setSelectedTableCell(null),
      setTableCellBackground: (c) =>
        controller.setSelectedTableCellBackground(c),
      setTableCellAlign: (a) => controller.setSelectedTableCellAlign(a),
      setTableCellFont: (f) => controller.setSelectedTableCellFont(f),
      setTableCellFontSize: (n) => controller.setSelectedTableCellFontSize(n),
      adjustTableCellFontSize: (d) =>
        controller.adjustSelectedTableCellFontSize(d),
      setTableCellColor: (c) => controller.setSelectedTableCellColor(c),
      toggleTableCellTypingFormat: (fmt) =>
        controller.toggleSelectedTableCellTypingFormat(fmt),
      toggleTableTextFormat: (fmt) =>
        controller.toggleSelectedTableTextFormat(fmt),
      setTableTextSelectionFont: (f) =>
        controller.setSelectedTableTextSelectionFont(f),
      setTableTextSelectionFontSize: (n) =>
        controller.setSelectedTableTextSelectionFontSize(n),
      adjustTableTextSelectionFontSize: (d) =>
        controller.adjustSelectedTableTextSelectionFontSize(d),
      setTableTextSelectionColor: (c) =>
        controller.setSelectedTableTextSelectionColor(c),
      clearTableCellContent: () => controller.clearSelectedTableCellContent(),
      cropImage: () => controller.startCropOnSelection(),
      remove: () => controller.deleteSelection(),
      clear: () => controller.clearObjectSelection(),
    });

    const resize = () => {
      const r = container.getBoundingClientRect();
      renderer.resize(
        r.width,
        r.height,
        Math.min(window.devicePixelRatio || 1, 3),
      );
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);
    window.addEventListener("resize", resize);

    const nextHandles = { renderer, controller };
    handlesRef.current = nextHandles;
    setHandles(nextHandles);
    onReady(nextHandles);
    store.getState().setZoom(initialViewport.scale);

    return () => {
      store.getState().setSelectionCommands(null);
      store.getState().setSelection(null);
      store.getState().setEditingTextId(null);
      store.getState().setSelectedTableCell(null);
      store.getState().setEditingTableCell(null);
      store.getState().setCroppingImageId(null);
      onReady(null);
      handlesRef.current = null;
      setHandles(null);
      ro.disconnect();
      window.removeEventListener("resize", resize);
      controller.destroy();
      renderer.destroy();
    };
    // The document and initial viewport are fixed for the lifetime of a board view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  // The canvas follows the board's background, whatever the app theme is.
  // Undo, redo and a change from the menu all arrive through the observer.
  useEffect(() => {
    const apply = () => {
      const background = doc.getBackground();
      handlesRef.current?.renderer.setTheme(canvasTheme(background));
      useToolStore.getState().setBackground(background);
    };
    apply();
    doc.settings.observe(apply);
    return () => doc.settings.unobserve(apply);
  }, [doc]);

  useEffect(() => {
    const controller = handlesRef.current?.controller;
    controller?.commitCrop();
    controller?.updateCursor();
    if (tool !== "pan") controller?.setSelection(null);
    // Selections belong to the tools that can act on them.
    if (tool !== "lasso" && tool !== "text") controller?.clearObjectSelection();
  }, [tool]);

  /**
   * Entering View mode commits any open text edit and puts every handle away.
   * The viewport is untouched, so the board stays exactly where the user was
   * looking, and remote updates keep arriving and rendering as normal.
   */
  useEffect(() => {
    const controller = handlesRef.current?.controller;
    if (canvasMode === "view") controller?.cancelInteractions();
    controller?.updateCursor();
  }, [canvasMode]);

  return (
    <div
      ref={containerRef}
      className="canvas-host"
      role="application"
      aria-label="Drawing canvas"
    >
      <canvas ref={staticRef} className="canvas-layer" />
      <canvas ref={overlayRef} className="canvas-layer" />
      {editingTextId && handles && (
        <TextEditorOverlay
          key={editingTextId}
          doc={doc}
          renderer={handles.renderer}
          objectId={editingTextId}
          onFinish={() => handles.controller.endTextEdit()}
        />
      )}
      {handles && <TextToolbar doc={doc} renderer={handles.renderer} />}
      {handles && <TableToolbar doc={doc} renderer={handles.renderer} />}
      {editingTableCell && handles && (
        <TableCellEditorOverlay
          key={`${editingTableCell.tableId}:${editingTableCell.row}:${editingTableCell.col}`}
          doc={doc}
          renderer={handles.renderer}
          tableId={editingTableCell.tableId}
          row={editingTableCell.row}
          col={editingTableCell.col}
          onMoveCell={(r, c) =>
            handles.controller.beginTableCellEdit(
              editingTableCell.tableId,
              r,
              c,
            )}
          onFinish={(keepCellSelected) =>
            handles.controller.endTableCellEdit(keepCellSelected)}
        />
      )}
    </div>
  );
}
