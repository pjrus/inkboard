import type { CanvasDocument } from "../document/crdt";
import type {
  CanvasMode,
  CanvasObject,
  FontFamilyId,
  LassoFilter,
  PenTool,
  StrokeObject,
  StrokePoint,
  TableObject,
  TextAlign,
  TextObject,
  Tool,
  Viewport,
} from "../document/schema";
import {
  MAX_TEXT_WIDTH,
  MIN_TEXT_WIDTH,
  packPoints,
  unpackPoints,
} from "../document/schema";
import { DEFAULT_TEXT_WIDTH } from "../document/schema";
import type { CanvasSelection } from "../store/toolStore";
import type { InlineFormatKey } from "../text/textFormatting";
import { lineHeightFor } from "../text/textLayout";
import {
  applyLinePrefixDiff,
  BULLET_PREFIX,
  toggleBulletList,
  toggleNumberedList,
} from "../text/textLists";
import type { CanvasRenderer } from "./CanvasRenderer";
import {
  pan,
  type Point,
  screenLengthToWorld,
  screenToWorld,
  zoomBy,
} from "./coordinates";
import { beginPinch, type PinchStart, updatePinch } from "./gestures";
import {
  commitCropSession,
  type CropHandle,
  cropHandleCursor,
  type CropSession,
  hitTestCropHandle,
  pointInFullCropImage,
  resetCropSession,
  resizeCropSession,
  startCropSession,
} from "./imageCrop";
import {
  computeBounds,
  HIGHLIGHTER_WIDTH_FACTOR,
  liveSmoothingFactor,
  polygonBounds,
  simplifyPoints,
  splitStroke,
  strokeSegmentHitTest,
  type XY,
} from "./strokeGeometry";
import {
  addTableColData,
  addTableRowData,
  createTableData,
  hitTestTableCell,
  hitTestTableResizeHandle,
  removeTableColData,
  removeTableRowData,
  resizeTableTrack,
  tableHeight,
  tableResizeCursor,
  tableWidth,
} from "./tableGeometry";
import {
  isImageLikeObject,
  lassoHits,
  snapAngle,
  toDegrees,
} from "./transform";

/**
 * Central pointer/wheel/keyboard state machine for the canvas.
 *
 * States are explicit so conflicting interactions (pinch while drawing,
 * dragging a page while inking, resizing a text box while panning) are
 * impossible by construction. Text editing lives in a DOM overlay outside this
 * class; the controller only decides when it opens and closes.
 */
type State =
  | { type: "idle"; }
  | {
    type: "drawing";
    pointerId: number;
    points: StrokePoint[];
    tool: PenTool;
    color: string;
    width: number;
    hasPressure: boolean;
  }
  | { type: "erasing"; pointerId: number; last: Point; }
  | {
    type: "panning";
    pointerId: number;
    last: Point;
    start?: Point;
    moved?: boolean;
    pendingLink?: string;
  }
  | { type: "pinching"; pinch: PinchStart; }
  | {
    type: "movingObject";
    pointerId: number;
    objectId: string;
    start: Point;
    moved: boolean;
  }
  | {
    type: "lassoing";
    pointerId: number;
    points: XY[];
    additive: boolean;
    startScreen: Point;
    maxDistPx: number;
  }
  | {
    type: "movingSelection";
    pointerId: number;
    start: Point;
    moved: boolean;
    pendingTableCell?: {
      tableId: string;
      row: number;
      col: number;
      alreadySelectedCell: boolean;
    };
  }
  | {
    type: "rotatingSelection";
    pointerId: number;
    pivot: Point;
    startAngle: number;
    angle: number;
  }
  | {
    type: "resizingText";
    pointerId: number;
    id: string;
    startScreenX: number;
    startScreenY: number;
    startWidth: number;
    rotation: number;
  }
  | {
    type: "resizingTable";
    pointerId: number;
    id: string;
    axis: "col" | "row";
    index: number;
    startScreenX: number;
    startScreenY: number;
    startColWidths: number[];
    startRowHeights: number[];
    rotation: number;
  }
  | {
    type: "croppingHandle";
    pointerId: number;
    handle: CropHandle;
  };

export interface TextStyle {
  fontFamily: FontFamilyId;
  fontSize: number;
  color: string;
  textAlign: TextAlign;
  backgroundColor?: string;
}

export interface ControllerHost {
  getTool(): Tool;
  /**
   * View mode outranks the tool: while it is active nothing on the board can
   * be created, moved, rotated, edited or deleted, whatever tool is selected.
   */
  getMode(): CanvasMode;
  /** Which object types the lasso may pick up. Local preference, never synced. */
  getLassoFilter(): LassoFilter;
  getColor(): string;
  getWidth(): number;
  /** Settings applied to the *next* text box the user creates. */
  getTextStyle(): TextStyle;
  /** True once a stylus has been used: fingers then navigate only. */
  stylusSeen(): boolean;
  onStylusSeen(): void;
  onViewportChange(vp: Viewport): void;
  onSelectionChange(id: string | null): void;
  onObjectSelectionChange(sel: CanvasSelection | null): void;
  onEditingTextChange(id: string | null): void;
  onSelectedTableCellChange?: (
    cell: { tableId: string; row: number; col: number; } | null,
  ) => void;
  onEditingTableCellChange?: (
    cell: { tableId: string; row: number; col: number; } | null,
  ) => void;
  onCroppingImageChange?: (id: string | null) => void;
}

const ERASER_RADIUS_PX = 12;
const LASSO_CLICK_TOLERANCE_PX = 4;
const SELECTION_GRAB_PAD_PX = 8;
const DRAG_THRESHOLD_PX = 3;
const TEXT_HIT_PAD_PX = 4;
const TABLE_RESIZE_HIT_PX = 6;
const DOUBLE_TAP_MS = 400;
const DOUBLE_TAP_SLOP_PX = 16;

/** How far a paste or duplicate lands from its source, in screen pixels. */
const PASTE_OFFSET_PX = 20;

export class CanvasInteractionController {
  private state: State = { type: "idle" };
  private touches = new Map<number, Point>();
  private spaceDown = false;
  private disposers: (() => void)[] = [];
  /** Local object selection; never enters the document. */
  private selectedIds = new Set<string>();
  private editingTextId: string | null = null;
  private selectedTableCell: {
    tableId: string;
    row: number;
    col: number;
  } | null = null;
  private editingTableCell: {
    tableId: string;
    row: number;
    col: number;
  } | null = null;
  private cropSession: CropSession | null = null;
  private hoveredCropHandle: CropHandle | null = null;
  private hoveredTableResize: {
    id: string;
    axis: "col" | "row";
    index: number;
  } | null = null;
  private hoveredLink: string | null = null;
  private lastTap: {
    t: number;
    x: number;
    y: number;
    id: string | null;
  } | null = null;

  constructor(
    private readonly el: HTMLElement,
    private readonly renderer: CanvasRenderer,
    private readonly doc: CanvasDocument,
    private readonly host: ControllerHost,
  ) {
    this.bind();
    this.updateCursor();
    // Keep the selection consistent with the document (remote deletes/edits).
    this.disposers.push(
      doc.onChange((changes) => {
        for (const c of changes) {
          if (c.kind === "remove" && c.id === this.editingTextId) {
            this.endTextEdit(false);
          }
          if (c.kind === "remove" && c.id === this.editingTableCell?.tableId) {
            this.endTableCellEdit();
          }
          if (c.kind === "remove" && c.id === this.selectedTableCell?.tableId) {
            this.setSelectedTableCell(null);
          }
          if (c.kind === "update" && c.object.type === "table") {
            if (
              this.editingTableCell?.tableId === c.id
              && (this.editingTableCell.row >= c.object.rows
                || this.editingTableCell.col >= c.object.cols)
            ) {
              this.endTableCellEdit();
            }
            if (
              this.selectedTableCell?.tableId === c.id
              && (this.selectedTableCell.row >= c.object.rows
                || this.selectedTableCell.col >= c.object.cols)
            ) {
              this.setSelectedTableCell(null);
            }
          }
          if (c.kind === "remove" && c.id === this.cropSession?.id) {
            this.cancelCrop();
          }
        }
        if (this.selectedIds.size === 0) return;
        let touched = false;
        for (const c of changes) {
          if (!this.selectedIds.has(c.id)) continue;
          touched = true;
          if (c.kind === "remove") this.selectedIds.delete(c.id);
        }
        if (touched) this.publishSelection();
      }),
    );
  }

  // ---- object selection ----------------------------------------------

  getSelectedIds(): string[] {
    return Array.from(this.selectedIds);
  }

  clearObjectSelection() {
    if (this.selectedIds.size === 0) {
      if (this.editingTextId) this.endTextEdit();
      if (this.editingTableCell) this.endTableCellEdit();
      if (this.selectedTableCell) this.setSelectedTableCell(null);
      return;
    }
    this.selectedIds.clear();
    if (this.editingTextId) this.endTextEdit();
    if (this.editingTableCell) this.endTableCellEdit();
    if (this.selectedTableCell) this.setSelectedTableCell(null);
    this.publishSelection();
  }

  /** The object behind a selected id. Every object type is selectable. */
  private selectable(id: string): CanvasObject | undefined {
    return this.doc.get(id);
  }

  private selectedIdsOfType(type: "stroke" | "text" | "table"): string[] {
    const out: string[] = [];
    for (const id of this.selectedIds) {
      if (this.selectable(id)?.type === type) out.push(id);
    }
    return out;
  }

  /** Editing is refused outright while the board is in View mode. */
  private get editable(): boolean {
    return this.host.getMode() === "edit";
  }

  /**
   * Leave any in-flight interaction and drop the local selection.
   *
   * Called when switching into View mode: pending text is committed, handles
   * and lassos disappear and the viewport is left exactly where it was.
   * Nothing in the document is deleted or modified.
   */
  cancelInteractions() {
    if (this.editingTextId) this.endTextEdit();
    if (this.editingTableCell) this.endTableCellEdit();
    if (this.cropSession) this.commitCrop();
    this.cancelCurrent();
    this.clearObjectSelection();
    this.setSelection(null);
    this.updateCursor();
  }

  setSelectionWidth(width: number) {
    this.doc.setStrokeWidth(this.selectedIdsOfType("stroke"), width);
  }

  adjustSelectionWidth(direction: 1 | -1) {
    this.doc.adjustStrokeWidths(this.selectedIdsOfType("stroke"), direction);
  }

  /** Colour applies to the whole selection in one undo step: strokes, text and tables. */
  setSelectionColor(color: string) {
    const ids = this.getSelectedIds();
    if (ids.length === 0) return;
    this.doc.transact(() => {
      for (const id of ids) {
        const m = this.doc.objects.get(id);
        if (!m) continue;
        const type = m.get("type");
        if (type === "image" || type === "pdf-page") continue;
        m.set("color", color);
        if (type === "table") {
          m.set("borderColor", color);
          m.set("updatedAt", Date.now());
        } else if (type === "text") {
          m.set("updatedAt", Date.now());
        }
      }
    });
  }

  setSelectionFont(fontFamily: FontFamilyId) {
    this.doc.setTextProperties(this.selectedIdsOfType("text"), { fontFamily });
  }

  setSelectionFontSize(fontSize: number) {
    this.doc.setTextProperties(this.selectedIdsOfType("text"), { fontSize });
  }

  adjustSelectionFontSize(direction: 1 | -1) {
    this.doc.adjustTextFontSizes(this.selectedIdsOfType("text"), direction);
  }

  setSelectionAlign(textAlign: TextAlign) {
    this.doc.setTextProperties(this.selectedIdsOfType("text"), { textAlign });
  }

  setSelectionTextBackground(backgroundColor?: string) {
    this.doc.setTextProperties(this.selectedIdsOfType("text"), {
      backgroundColor,
    });
  }

  /**
   * Toggle bullet-point prefixes on the actively edited text box (preserving
   * caret/selection) or on all selected text boxes in one undoable step.
   */
  toggleSelectionBulletList() {
    this.toggleSelectionList("bullet");
  }

  /**
   * Toggle numbered prefixes (`1. `, `2. `, ...) on the actively edited text
   * box or on all selected text boxes in one undoable step.
   */
  toggleSelectionNumberedList() {
    this.toggleSelectionList("numbered");
  }

  /** Toggle bold, italic, or underline on the currently highlighted text. */
  toggleSelectionTextFormat(format: InlineFormatKey) {
    if (!this.editingTextId) return;
    window.dispatchEvent(
      new CustomEvent("inkboard:toggle-format", { detail: { format } }),
    );
  }

  private toggleSelectionList(kind: "bullet" | "numbered") {
    if (this.editingTextId) {
      window.dispatchEvent(
        new CustomEvent(
          kind === "bullet"
            ? "inkboard:toggle-bullet"
            : "inkboard:toggle-numbered",
        ),
      );
      return;
    }
    const ids = this.selectedIdsOfType("text");
    if (ids.length === 0) return;
    const toggle = kind === "bullet" ? toggleBulletList : toggleNumberedList;
    this.doc.transact(() => {
      for (const id of ids) {
        const ytext = this.doc.getTextHandle(id);
        if (!ytext) continue;
        const prev = ytext.toString();
        const next = toggle(prev).text;
        if (next === prev) continue;
        applyLinePrefixDiff(ytext, prev, next);
        const m = this.doc.objects.get(id);
        if (m) m.set("updatedAt", Date.now());
      }
    });
  }

  /**
   * Rotate the whole selection about its shared centre, as one undo step.
   * Used by the contextual toolbar's quarter-turn buttons; the drag handle
   * commits through the same document command.
   */
  rotateSelection(angleDelta: number) {
    const pivot = this.renderer.selectionPivot();
    if (!pivot) return;
    this.doc.rotateObjects(this.getSelectedIds(), angleDelta, pivot);
  }

  deleteSelection() {
    const ids = this.getSelectedIds();
    this.selectedIds.clear();
    if (this.editingTextId) this.endTextEdit(false);
    if (this.editingTableCell) this.endTableCellEdit();
    this.doc.removeObjects(ids);
    this.publishSelection();
  }

  /** Snapshots of the selected objects, for the clipboard. */
  getSelectedObjects(): CanvasObject[] {
    const out: CanvasObject[] = [];
    for (const id of this.selectedIds) {
      const o = this.selectable(id);
      if (o) out.push(o);
    }
    if (out.length === 0 && this.renderer.selectedId) {
      const o = this.doc.get(this.renderer.selectedId);
      if (o) out.push(o);
    }
    return out;
  }

  /** Copy + paste in one step, within this board. False if nothing selected. */
  duplicateSelection(): boolean {
    const objs = this.getSelectedObjects();
    if (objs.length === 0) return false;
    return this.insertCopies(objs).length > 0;
  }

  /**
   * Insert detached, offset clones and select them. Returns their snapshots,
   * or nothing in View mode. Images must already point at this board's assets.
   */
  insertCopies(objs: CanvasObject[]): CanvasObject[] {
    if (!this.editable || objs.length === 0) return [];
    const d = screenLengthToWorld(PASTE_OFFSET_PX, this.viewport);
    const ids = this.doc.cloneObjects(objs, d, d);
    this.setSelection(null);
    this.selectedIds = new Set(ids);
    this.publishSelection();
    return ids.map((id) => this.doc.get(id)!);
  }

  /** Select multiple objects (or single object) and publish the selection. */
  selectObjects(ids: string[]): void {
    if (ids.length === 1 && this.host.getTool() === "pan") {
      this.setSelection(ids[0]);
      return;
    }
    this.selectedIds = new Set(ids);
    this.publishSelection();
  }

  private publishSelection() {
    this.renderer.selectedIds = new Set(this.selectedIds);
    this.renderer.invalidateStatic();
    if (this.selectedIds.size === 0) {
      this.host.onObjectSelectionChange(null);
      return;
    }
    const sel: CanvasSelection = {
      ids: [],
      strokeIds: [],
      textIds: [],
      imageIds: [],
      tableIds: [],
      widths: [],
      strokeTools: [],
      colors: [],
      fonts: [],
      fontSizes: [],
      aligns: [],
      backgroundColors: [],
    };
    for (const id of this.selectedIds) {
      const o = this.selectable(id);
      if (!o) continue;
      sel.ids.push(id);
      if (isImageLikeObject(o)) {
        sel.imageIds.push(id);
      } else if (o.type === "table") {
        sel.tableIds.push(id);
        sel.colors.push(o.color);
      } else if (o.type === "stroke") {
        sel.strokeIds.push(id);
        sel.widths.push(o.width);
        sel.strokeTools.push(o.tool);
        sel.colors.push(o.color);
      } else if (o.type === "text") {
        sel.textIds.push(id);
        sel.colors.push(o.color);
        sel.fonts.push(o.fontFamily);
        sel.fontSizes.push(o.fontSize);
        sel.aligns.push(o.textAlign ?? "left");
        sel.backgroundColors.push(o.backgroundColor ?? "transparent");
      }
    }
    if (
      this.selectedTableCell
      && (this.selectedIds.size !== 1
        || !this.selectedIds.has(this.selectedTableCell.tableId))
    ) {
      this.setSelectedTableCell(null);
    }
    if (
      this.hoveredTableResize
      && (this.selectedIds.size !== 1
        || !this.selectedIds.has(this.hoveredTableResize.id))
    ) {
      this.setHoveredTableResize(null);
    }
    this.host.onObjectSelectionChange(sel.ids.length ? sel : null);
  }

  // ---- text ----------------------------------------------------------

  /** Create a text box at a world point and open the inline editor on it. */
  createTextAt(wp: Point): TextObject {
    const style = this.host.getTextStyle();
    // Anchor the click at the middle of the first line, where a caret would be.
    const y = wp.y - lineHeightFor(style.fontSize) / 2;
    this.doc.closeUndoGroup();
    const obj = this.doc.addText(
      {
        x: wp.x,
        y,
        width: DEFAULT_TEXT_WIDTH,
        text: "",
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        color: style.color,
        textAlign: style.textAlign,
        backgroundColor: style.backgroundColor,
      },
      true,
    );
    this.selectedIds = new Set([obj.id]);
    this.publishSelection();
    this.beginTextEdit(obj.id);
    return obj;
  }

  beginTextEdit(id: string) {
    if (this.editingTextId === id) return;
    if (this.doc.get(id)?.type !== "text") return;
    this.editingTextId = id;
    this.renderer.editingTextId = id;
    this.renderer.invalidateStatic();
    this.host.onEditingTextChange(id);
  }

  /**
   * Leave editing. A box the user never typed into is removed again; because
   * creation and removal share one undo capture group, an abandoned box does
   * not litter the history with a phantom object.
   */
  endTextEdit(removeIfEmpty = true) {
    const id = this.editingTextId;
    if (!id) return;
    this.editingTextId = null;
    this.renderer.editingTextId = null;
    const obj = this.doc.get(id);
    if (
      removeIfEmpty
      && obj?.type === "text"
      && (obj.text.trim() === ""
        || obj.text.trim() === BULLET_PREFIX.trim()
        || obj.text.trim() === "1.")
    ) {
      this.doc.removeObjects([id], true);
      this.selectedIds.delete(id);
      this.publishSelection();
    } else if (obj?.type === "text") {
      this.doc.touchText(id);
    }
    this.doc.closeUndoGroup();
    this.renderer.invalidateStatic();
    this.host.onEditingTextChange(null);
    this.publishSelection();
  }

  /** Enter editing on the single selected text box (used by the toolbar). */
  editSelectedText() {
    const ids = this.selectedIdsOfType("text");
    if (ids.length === 1) this.beginTextEdit(ids[0]);
  }

  setTextWidth(id: string, width: number) {
    this.doc.setTextProperties([id], { width: clampTextWidth(width) });
  }

  // ---- tables --------------------------------------------------------

  /** Insert a new table centred in the current viewport and select it. */
  insertTable(
    rows: number,
    cols: number,
    headerRow = true,
  ): TableObject | null {
    if (!this.editable) return null;
    if (this.editingTextId) this.endTextEdit();
    if (this.editingTableCell) this.endTableCellEdit();
    const { width, height } = this.renderer.getSize();
    const center = screenToWorld(
      { x: width / 2, y: height / 2 },
      this.viewport,
    );
    const style = this.host.getTextStyle();
    const draft = createTableData({
      x: 0,
      y: 0,
      rows,
      cols,
      color: style.color,
      borderColor: style.color,
      headerRow,
      fontFamily: style.fontFamily,
    });
    const tw = tableWidth(draft);
    const th = tableHeight(draft);
    const obj = this.doc.addTable({
      ...draft,
      x: center.x - tw / 2,
      y: center.y - th / 2,
    });
    this.setSelection(null);
    this.selectedIds = new Set([obj.id]);
    this.publishSelection();
    return obj;
  }

  setSelectedTableCell(
    cell: { tableId: string; row: number; col: number; } | null,
  ) {
    if (
      this.selectedTableCell?.tableId === cell?.tableId
      && this.selectedTableCell?.row === cell?.row
      && this.selectedTableCell?.col === cell?.col
    ) {
      return;
    }
    this.selectedTableCell = cell;
    this.renderer.selectedTableCell = cell;
    this.renderer.invalidateStatic();
    this.host.onSelectedTableCellChange?.(cell);
  }

  beginTableCellEdit(tableId: string, row: number, col: number) {
    const obj = this.doc.get(tableId);
    if (!obj || obj.type !== "table") return;
    if (row < 0 || row >= obj.rows || col < 0 || col >= obj.cols) return;
    if (this.editingTextId) this.endTextEdit();
    if (this.hoveredTableResize) this.setHoveredTableResize(null);
    this.doc.closeUndoGroup();
    const cell = { tableId, row, col };
    if (!this.selectedIds.has(tableId) || this.selectedIds.size !== 1) {
      this.selectedIds = new Set([tableId]);
      this.publishSelection();
    }
    this.setSelectedTableCell(cell);
    this.editingTableCell = cell;
    this.renderer.editingTableCell = cell;
    this.renderer.invalidateStatic();
    this.host.onEditingTableCellChange?.(cell);
  }

  endTableCellEdit(keepCellSelected = false) {
    if (!this.editingTableCell) return;
    this.editingTableCell = null;
    this.renderer.editingTableCell = null;
    if (!keepCellSelected) {
      this.setSelectedTableCell(null);
    }
    this.doc.closeUndoGroup();
    this.renderer.invalidateStatic();
    this.host.onEditingTableCellChange?.(null);
  }

  private soleSelectedTable(): TableObject | undefined {
    const ids = this.selectedIdsOfType("table");
    if (ids.length !== 1 || this.selectedIds.size !== 1) return undefined;
    const obj = this.doc.get(ids[0]);
    return obj?.type === "table" ? obj : undefined;
  }

  private activeTableCellTarget(): {
    table: TableObject;
    row: number;
    col: number;
  } | null {
    const ref = this.editingTableCell ?? this.selectedTableCell;
    if (!ref) return null;
    const obj = this.doc.get(ref.tableId);
    if (!obj || obj.type !== "table") return null;
    if (
      ref.row < 0 || ref.row >= obj.rows || ref.col < 0 || ref.col >= obj.cols
    ) {
      return null;
    }
    return { table: obj, row: ref.row, col: ref.col };
  }

  editSelectedTableCell() {
    const active = this.activeTableCellTarget();
    if (active) {
      this.beginTableCellEdit(active.table.id, active.row, active.col);
      return;
    }
    const t = this.soleSelectedTable();
    if (t) this.beginTableCellEdit(t.id, 0, 0);
  }

  addSelectedTableRow() {
    const t = this.soleSelectedTable();
    if (!t) return;
    const patch = addTableRowData(t);
    if (patch) this.doc.updateTable(t.id, patch);
  }

  removeSelectedTableRow() {
    const t = this.soleSelectedTable();
    if (!t) return;
    const patch = removeTableRowData(t);
    if (patch) this.doc.updateTable(t.id, patch);
  }

  addSelectedTableCol() {
    const t = this.soleSelectedTable();
    if (!t) return;
    const patch = addTableColData(t);
    if (patch) this.doc.updateTable(t.id, patch);
  }

  removeSelectedTableCol() {
    const t = this.soleSelectedTable();
    if (!t) return;
    const patch = removeTableColData(t);
    if (patch) this.doc.updateTable(t.id, patch);
  }

  toggleSelectedTableHeader() {
    const t = this.soleSelectedTable();
    if (!t) return;
    this.doc.updateTable(t.id, { headerRow: !t.headerRow });
  }

  setSelectedTableBackground(backgroundColor?: string) {
    const t = this.soleSelectedTable();
    if (!t) return;
    this.doc.updateTable(t.id, { backgroundColor });
  }

  setSelectedTableCellBackground(backgroundColor?: string) {
    const target = this.activeTableCellTarget();
    if (!target) return;
    this.doc.setTableCellStyle(target.table.id, target.row, target.col, {
      backgroundColor,
    });
  }

  setSelectedTableCellAlign(textAlign: TextAlign) {
    const target = this.activeTableCellTarget();
    if (!target) return;
    this.doc.setTableCellStyle(target.table.id, target.row, target.col, {
      textAlign,
    });
  }

  setSelectedTableCellFont(fontFamily: FontFamilyId) {
    const target = this.activeTableCellTarget();
    if (!target) return;
    this.doc.setTableCellTypingStyle(target.table.id, target.row, target.col, {
      fontFamily,
    });
  }

  setSelectedTableCellFontSize(fontSize: number) {
    const target = this.activeTableCellTarget();
    if (!target) return;
    this.doc.setTableCellTypingStyle(target.table.id, target.row, target.col, {
      fontSize,
    });
  }

  adjustSelectedTableCellFontSize(direction: 1 | -1) {
    const target = this.activeTableCellTarget();
    if (!target) return;
    this.doc.adjustTableCellFontSize(
      target.table.id,
      target.row,
      target.col,
      direction,
    );
  }

  setSelectedTableCellColor(color: string) {
    const target = this.activeTableCellTarget();
    if (!target) return;
    this.doc.setTableCellStyle(target.table.id, target.row, target.col, {
      color,
    });
  }

  toggleSelectedTableCellTypingFormat(format: InlineFormatKey) {
    const target = this.activeTableCellTarget();
    if (!target) return;
    const idx = target.row * target.table.cols + target.col;
    const cur = target.table.cellStyles?.[idx]?.[format];
    this.doc.setTableCellTypingStyle(target.table.id, target.row, target.col, {
      [format]: !cur,
    });
  }

  private dispatchTableEvent(name: string, detail: Record<string, unknown>) {
    if (!this.editingTableCell) return;
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }

  toggleSelectedTableTextFormat(format: InlineFormatKey) {
    this.dispatchTableEvent("inkboard:toggle-table-format", { format });
  }

  setSelectedTableTextSelectionFont(fontFamily: FontFamilyId) {
    this.dispatchTableEvent("inkboard:format-table-selection", { fontFamily });
  }

  setSelectedTableTextSelectionFontSize(fontSize: number) {
    this.dispatchTableEvent("inkboard:format-table-selection", { fontSize });
  }

  adjustSelectedTableTextSelectionFontSize(direction: 1 | -1) {
    this.dispatchTableEvent("inkboard:format-table-selection", {
      fontSizeDirection: direction,
    });
  }

  setSelectedTableTextSelectionColor(color: string) {
    this.dispatchTableEvent("inkboard:format-table-selection", { color });
  }

  clearSelectedTableCellContent() {
    const target = this.activeTableCellTarget();
    if (!target) return;
    this.doc.setTableCell(target.table.id, target.row, target.col, "", false);
  }

  // ---- lasso ---------------------------------------------------------

  /**
   * Objects inside a world-space lasso polygon.
   *
   * The user's type filter is applied *first*, so a disabled type costs one
   * boolean rather than a polygon test per object. That ordering is what makes
   * "select my handwriting, not the PDF page underneath it" cheap as well as
   * possible. Then a bounds prefilter, then the real geometry.
   */
  private objectsInLasso(poly: XY[]): string[] {
    const filter = this.host.getLassoFilter();
    const pb = polygonBounds(poly);
    // Bounds prefilter here (an index query the renderer already keeps lists
    // for), type filter and polygon geometry in lassoHits.
    const candidates: CanvasObject[] = [];
    if (filter.ink) candidates.push(...this.renderer.getStrokesInBounds(pb));
    if (filter.text) candidates.push(...this.renderer.getTextsInBounds(pb));
    if (filter.tables) candidates.push(...this.renderer.getTablesInBounds(pb));
    if (filter.images) candidates.push(...this.renderer.getPagesInBounds(pb));
    return lassoHits(candidates, poly, filter).map((o) => o.id);
  }

  /** True while the pointer is over the selection's rotation grip. */
  private onRotationHandle(wp: Point): boolean {
    const h = this.renderer.rotationHandle();
    return h !== null && Math.hypot(wp.x - h.x, wp.y - h.y) <= h.radius;
  }

  private beginRotation(wp: Point, pointerId: number): boolean {
    const pivot = this.renderer.selectionPivot();
    if (!pivot) return false;
    this.state = {
      type: "rotatingSelection",
      pointerId,
      pivot,
      // Every frame measures against this starting angle rather than the
      // previous frame, so a long gesture cannot accumulate drift.
      startAngle: Math.atan2(wp.y - pivot.y, wp.x - pivot.x),
      angle: 0,
    };
    this.renderer.selectionPreview = { dx: 0, dy: 0, angle: 0, pivot };
    this.renderer.angleLabel = "0°";
    this.renderer.invalidateStatic();
    this.renderer.invalidateOverlay();
    this.updateCursor();
    return true;
  }

  private pointInSelection(wp: Point): boolean {
    const b = this.renderer.getSelectionBounds();
    if (!b) return false;
    const pad = screenLengthToWorld(SELECTION_GRAB_PAD_PX, this.viewport);
    return (
      wp.x >= b.minX - pad
      && wp.x <= b.maxX + pad
      && wp.y >= b.minY - pad
      && wp.y <= b.maxY + pad
    );
  }

  private onResizeHandle(wp: Point): boolean {
    const h = this.renderer.textResizeHandle();
    if (!h) return false;
    return Math.hypot(wp.x - h.x, wp.y - h.y) <= h.radius;
  }

  private hitTestTableResize(wp: Point) {
    if (this.editingTableCell) return null;
    const table = this.renderer.soleSelectedTable();
    if (!table) return null;
    const handle = hitTestTableResizeHandle(
      table,
      wp,
      screenLengthToWorld(TABLE_RESIZE_HIT_PX, this.viewport),
    );
    return handle ? { table, handle } : null;
  }

  private setHoveredTableResize(
    next: { id: string; axis: "col" | "row"; index: number; } | null,
  ) {
    const prev = this.hoveredTableResize;
    if (
      prev?.id === next?.id
      && prev?.axis === next?.axis
      && prev?.index === next?.index
    ) {
      return;
    }
    this.hoveredTableResize = next;
    this.renderer.hoveredTableResize = next;
    this.renderer.invalidateStatic();
    this.updateCursor();
  }

  // ---- viewport helpers ----------------------------------------------

  get viewport(): Viewport {
    return this.renderer.getViewport();
  }

  setViewport(vp: Viewport) {
    this.renderer.setViewport(vp);
    this.host.onViewportChange(vp);
  }

  zoomAtCenter(factor: number) {
    const { width, height } = this.renderer.getSize();
    this.setViewport(
      zoomBy(this.viewport, { x: width / 2, y: height / 2 }, factor),
    );
  }

  setSelection(id: string | null) {
    this.renderer.selectedId = id;
    this.renderer.invalidateStatic();
    this.host.onSelectionChange(id);
  }

  /** Enter interactive crop mode on an image or PDF page. */
  startCrop(id: string) {
    if (!this.editable) return;
    const obj = this.doc.get(id);
    if (!obj || obj.type !== "image") return;
    if (this.editingTextId) this.endTextEdit();
    this.cropSession = startCropSession(obj);
    this.hoveredCropHandle = null;
    this.renderer.cropSession = this.cropSession;
    this.renderer.invalidateStatic();
    this.host.onCroppingImageChange?.(obj.id);
    this.updateCursor();
  }

  /** Enter crop mode on the single image in the lasso selection, if any. */
  startCropOnSelection() {
    if (this.selectedIds.size !== 1) return;
    const [id] = this.selectedIds;
    this.startCrop(id);
  }

  /** Reset the active crop rectangle back to the full uncropped image. */
  resetCrop() {
    if (!this.cropSession) return;
    this.cropSession = resetCropSession(this.cropSession);
    this.renderer.cropSession = this.cropSession;
    this.renderer.invalidateStatic();
  }

  /** Commit the active crop rectangle to the document and exit crop mode. */
  commitCrop() {
    const session = this.cropSession;
    if (!session) return;
    const next = commitCropSession(session);
    this.cropSession = null;
    this.hoveredCropHandle = null;
    this.renderer.cropSession = null;
    this.doc.cropImage(session.id, next);
    this.renderer.invalidateStatic();
    this.host.onCroppingImageChange?.(null);
    this.updateCursor();
  }

  /** Discard uncommitted crop changes and exit crop mode. */
  cancelCrop() {
    if (!this.cropSession) return;
    this.cropSession = null;
    this.hoveredCropHandle = null;
    this.renderer.cropSession = null;
    if (this.state.type === "croppingHandle") {
      this.state = { type: "idle" };
    }
    this.renderer.invalidateStatic();
    this.host.onCroppingImageChange?.(null);
    this.updateCursor();
  }

  updateCursor() {
    const tool = this.host.getTool();
    let cursor = "default";
    if (this.state.type === "panning") {
      cursor = this.state.pendingLink && !this.state.moved
        ? "pointer"
        : "grabbing";
    } else if (this.state.type === "pinching") {
      cursor = "grabbing";
    } else if (
      this.state.type === "movingObject"
      || this.state.type === "movingSelection"
    ) {
      cursor = "move";
    } else if (this.state.type === "rotatingSelection") cursor = "grabbing";
    else if (this.state.type === "resizingText") cursor = "ew-resize";
    else if (this.state.type === "resizingTable") {
      cursor = tableResizeCursor(this.state.axis, this.state.rotation);
    } else if (this.state.type === "croppingHandle") {
      cursor = cropHandleCursor(
        this.state.handle,
        this.cropSession?.rotation ?? 0,
      );
    } // In View mode the canvas is one big pannable surface, whatever the tool.
    else if (!this.editable) cursor = this.hoveredLink ? "pointer" : "grab";
    else if (this.spaceDown) cursor = "grab";
    else if (this.cropSession) {
      cursor = this.hoveredCropHandle
        ? cropHandleCursor(this.hoveredCropHandle, this.cropSession.rotation)
        : "default";
    } else if (
      this.hoveredTableResize
      && (tool === "lasso" || tool === "text" || tool === "pan")
    ) {
      const table = this.renderer.soleSelectedTable();
      cursor = tableResizeCursor(
        this.hoveredTableResize.axis,
        table?.rotation ?? 0,
      );
    } else if (tool === "pan") cursor = "grab";
    else if (tool === "text") cursor = "text";
    else if (
      tool === "pen" || tool === "pencil" || tool === "highlighter"
      || tool === "lasso"
    ) {
      cursor = "crosshair";
    } else if (tool === "eraser" || tool === "strokeEraser") cursor = "none";
    this.el.style.cursor = cursor;
  }

  destroy() {
    for (const d of this.disposers) d();
  }

  // ---- event binding -------------------------------------------------

  private bind() {
    const el = this.el;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ) => {
      el.addEventListener(type, fn, opts);
      this.disposers.push(() => el.removeEventListener(type, fn, opts));
    };
    on("pointerdown", (e) => this.onPointerDown(e));
    on("pointermove", (e) => this.onPointerMove(e));
    on("pointerup", (e) => this.onPointerUp(e));
    on("pointercancel", (e) => this.onPointerUp(e));
    on("pointerleave", (e) => {
      if (this.state.type === "idle") {
        this.hideEraserCursor(e);
        this.setHoveredTableResize(null);
      }
    });
    on("wheel", (e) => this.onWheel(e), { passive: false });
    on("contextmenu", (e) => e.preventDefault());
    // Safari trackpad pinch / iOS page zoom.
    const stopGesture = (e: Event) => e.preventDefault();
    el.addEventListener("gesturestart", stopGesture);
    el.addEventListener("gesturechange", stopGesture);
    this.disposers.push(() => {
      el.removeEventListener("gesturestart", stopGesture);
      el.removeEventListener("gesturechange", stopGesture);
    });

    const keydown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !isTypingTarget(e.target) && !e.repeat) {
        this.spaceDown = true;
        e.preventDefault();
        this.updateCursor();
      }
    };
    const keyup = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        this.spaceDown = false;
        this.updateCursor();
      }
    };
    const blur = () => {
      this.spaceDown = false;
      this.touches.clear();
      if (this.state.type === "pinching") {
        this.state = { type: "idle" };
      }
      this.updateCursor();
    };
    const windowTouchEnd = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || !this.touches.has(e.pointerId)) return;
      this.onPointerUp(e);
    };
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", keyup);
    window.addEventListener("blur", blur);
    window.addEventListener("pointerup", windowTouchEnd);
    window.addEventListener("pointercancel", windowTouchEnd);
    this.disposers.push(() => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pointerup", windowTouchEnd);
      window.removeEventListener("pointercancel", windowTouchEnd);
    });
  }

  private screenPoint(e: PointerEvent | WheelEvent): Point {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** Second tap on the same object within the double-tap window. */
  private isDoubleTap(sp: Point, id: string | null): boolean {
    const now = Date.now();
    const prev = this.lastTap;
    this.lastTap = { t: now, x: sp.x, y: sp.y, id };
    return (
      prev !== null
      && prev.id === id
      && id !== null
      && now - prev.t < DOUBLE_TAP_MS
      && Math.hypot(sp.x - prev.x, sp.y - prev.y) < DOUBLE_TAP_SLOP_PX
    );
  }

  // ---- pointer down --------------------------------------------------

  private onPointerDown(e: PointerEvent) {
    // React synthetic onPointerDown handlers live on #root (above this.el), so
    // native pointerdown on this.el fires *before* React's stopPropagation().
    // Ignore presses inside inline DOM editors and the floating text toolbar so
    // mouse text selection and toolbar clicks never terminate editing.
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(".text-editor-host")
      || target?.closest(".text-floating-toolbar")
    ) {
      return;
    }

    const sp = this.screenPoint(e);
    if (e.pointerType === "pen") this.host.onStylusSeen();

    if (e.pointerType === "touch") {
      try {
        this.el.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable in this environment.
      }
      this.touches.set(e.pointerId, sp);
      if (this.touches.size === 2) {
        this.cancelCurrent();
        const [a, b] = Array.from(this.touches.values());
        this.state = {
          type: "pinching",
          pinch: beginPinch(a, b, this.viewport),
        };
        this.updateCursor();
        return;
      }
      if (this.touches.size > 2) return;
    }

    if (this.state.type !== "idle") return;
    if (e.button === 2) return;

    // A press anywhere on the canvas means "outside the editor": commit the
    // text and swallow this press, so finishing an edit never also draws.
    if (this.editingTextId) {
      this.endTextEdit();
      return;
    }
    if (this.editingTableCell) {
      const wp = screenToWorld(sp, this.viewport);
      const curTable = this.doc.get(this.editingTableCell.tableId);
      if (curTable?.type === "table") {
        const hit = hitTestTableCell(curTable, wp);
        if (hit) {
          e.preventDefault();
          this.beginTableCellEdit(curTable.id, hit.row, hit.col);
          return;
        }
      }
      this.endTableCellEdit();
      return;
    }

    const tool = this.host.getTool();
    const fingerNavigates = e.pointerType === "touch" && this.host.stylusSeen();
    const wp = screenToWorld(sp, this.viewport);

    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // Some browsers throw if the pointer is already gone; drawing still works.
    }

    // View mode: every press navigates, including a stylus drag, except a
    // clean tap/click on a link inside a text box.
    if (!this.editable) {
      const pendingLink = this.renderer.hitTestLink(wp) ?? undefined;
      this.state = {
        type: "panning",
        pointerId: e.pointerId,
        last: sp,
        start: sp,
        moved: false,
        pendingLink,
      };
      this.updateCursor();
      return;
    }

    if (this.cropSession) {
      if (e.button === 1 || this.spaceDown || fingerNavigates) {
        this.state = { type: "panning", pointerId: e.pointerId, last: sp };
        this.updateCursor();
        return;
      }
      const handle = hitTestCropHandle(
        this.cropSession,
        wp,
        screenLengthToWorld(14, this.viewport),
      );
      if (handle) {
        this.state = { type: "croppingHandle", pointerId: e.pointerId, handle };
        this.updateCursor();
        return;
      }
      if (!pointInFullCropImage(this.cropSession, wp)) {
        this.commitCrop();
      }
      return;
    }

    // Grips win over everything else while they are showing.
    if (
      this.selectedIds.size > 0
      && this.onRotationHandle(wp)
      && this.beginRotation(wp, e.pointerId)
    ) {
      return;
    }

    if (
      (tool === "lasso" || tool === "text" || tool === "pan")
      && this.onResizeHandle(wp)
    ) {
      const t = this.renderer.soleSelectedText();
      if (t) {
        this.state = {
          type: "resizingText",
          pointerId: e.pointerId,
          id: t.id,
          startScreenX: sp.x,
          startScreenY: sp.y,
          startWidth: t.width,
          rotation: t.rotation ?? 0,
        };
        this.updateCursor();
        return;
      }
    }

    if (
      e.pointerType !== "touch"
      && e.button === 0
      && !this.spaceDown
      && (tool === "lasso" || tool === "text" || tool === "pan")
    ) {
      const hit = this.hitTestTableResize(wp);
      if (hit) {
        const { table, handle } = hit;
        this.setHoveredTableResize(null);
        this.state = {
          type: "resizingTable",
          pointerId: e.pointerId,
          id: table.id,
          axis: handle.axis,
          index: handle.index,
          startScreenX: sp.x,
          startScreenY: sp.y,
          startColWidths: table.colWidths.slice(),
          startRowHeights: table.rowHeights.slice(),
          rotation: table.rotation ?? 0,
        };
        this.renderer.tableResize = {
          id: table.id,
          colWidths: table.colWidths.slice(),
          rowHeights: table.rowHeights.slice(),
          axis: handle.axis,
          index: handle.index,
        };
        this.renderer.invalidateStatic();
        this.updateCursor();
        return;
      }
    }

    if (e.button === 1 || this.spaceDown || fingerNavigates || tool === "pan") {
      if (tool === "pan" && !this.spaceDown && e.button === 0) {
        // Text sits above pages, so it is hit-tested first.
        const text = this.renderer.hitTestText(
          wp,
          screenLengthToWorld(TEXT_HIT_PAD_PX, this.viewport),
        );
        if (text) {
          this.setSelection(null);
          this.beginTextInteraction(text, sp, e);
          return;
        }
        const table = this.renderer.hitTestTable(wp);
        if (table) {
          this.setSelection(null);
          this.beginTableInteraction(table, wp, sp, e);
          return;
        }
        const page = this.renderer.hitTestPage(wp);
        if (page) {
          this.setSelection(page.id);
          this.state = {
            type: "movingObject",
            pointerId: e.pointerId,
            objectId: page.id,
            start: sp,
            moved: false,
          };
          this.updateCursor();
          return;
        }
        this.setSelection(null);
        this.clearObjectSelection();
      }
      this.state = { type: "panning", pointerId: e.pointerId, last: sp };
      this.updateCursor();
      return;
    }

    if (tool === "text") {
      const text = this.renderer.hitTestText(
        wp,
        screenLengthToWorld(TEXT_HIT_PAD_PX, this.viewport),
      );
      if (text) {
        this.beginTextInteraction(text, sp, e);
        return;
      }
      const table = this.renderer.hitTestTable(wp);
      if (table) {
        this.beginTableInteraction(table, wp, sp, e);
        return;
      }
      this.lastTap = null;
      // Cancelling the press suppresses the compatibility mouse events, and
      // with them the browser's default "focus what was clicked" behaviour -
      // which would otherwise pull focus out of the editor we are about to
      // open and end the edit before a single character could be typed.
      e.preventDefault();
      this.createTextAt(wp);
      return;
    }

    if (tool === "pen" || tool === "pencil" || tool === "highlighter") {
      const hasPressure = e.pointerType === "pen";
      const width = this.host.getWidth()
        * (tool === "highlighter" ? HIGHLIGHTER_WIDTH_FACTOR : 1);
      const points: StrokePoint[] = [
        { x: wp.x, y: wp.y, pressure: hasPressure ? e.pressure : 0.5 },
      ];
      this.state = {
        type: "drawing",
        pointerId: e.pointerId,
        points,
        tool,
        color: this.host.getColor(),
        width,
        hasPressure,
      };
      this.renderer.activeStroke = {
        points,
        tool,
        color: this.host.getColor(),
        width,
        hasPressure,
      };
      this.renderer.invalidateOverlay();
      return;
    }

    if (tool === "lasso") {
      if (this.selectedIds.size > 0 && this.pointInSelection(wp)) {
        // Double-tapping a selected text box or table cell opens it for editing.
        const text = this.renderer.hitTestText(wp);
        if (
          text
          && this.selectedIds.has(text.id)
          && this.isDoubleTap(sp, text.id)
        ) {
          e.preventDefault();
          this.beginTextEdit(text.id);
          return;
        }
        const table = this.renderer.hitTestTable(wp);
        if (
          table
          && this.selectedIds.has(table.id)
          && this.isDoubleTap(sp, table.id)
        ) {
          const hit = hitTestTableCell(table, wp);
          if (hit) {
            e.preventDefault();
            this.beginTableCellEdit(table.id, hit.row, hit.col);
            return;
          }
        }
        const pendingTableCell = table
            && this.selectedIds.size === 1
            && this.selectedIds.has(table.id)
            && !e.shiftKey
          ? this.makePendingTableCell(table, wp)
          : undefined;
        this.state = {
          type: "movingSelection",
          pointerId: e.pointerId,
          start: sp,
          moved: false,
          pendingTableCell,
        };
        this.updateCursor();
        return;
      }
      const text = this.renderer.hitTestText(
        wp,
        screenLengthToWorld(TEXT_HIT_PAD_PX, this.viewport),
      );
      if (text) {
        this.beginTextInteraction(text, sp, e);
        return;
      }
      const table = this.renderer.hitTestTable(wp);
      if (table) {
        this.beginTableInteraction(table, wp, sp, e);
        return;
      }
      this.state = {
        type: "lassoing",
        pointerId: e.pointerId,
        points: [wp],
        additive: e.shiftKey,
        startScreen: sp,
        maxDistPx: 0,
      };
      this.renderer.lassoPath = this.state.points;
      this.renderer.invalidateOverlay();
      return;
    }

    if (tool === "eraser" || tool === "strokeEraser") {
      this.doc.closeUndoGroup();
      this.state = { type: "erasing", pointerId: e.pointerId, last: wp };
      this.eraseAlong(wp, wp);
      this.showEraserCursor(wp);
    }
  }

  /** Click selects a text box; a second click on the same box edits it. */
  private beginTextInteraction(text: TextObject, sp: Point, e: PointerEvent) {
    const doubled = this.isDoubleTap(sp, text.id);
    if (!e.shiftKey && !this.selectedIds.has(text.id)) {
      this.selectedIds = new Set([text.id]);
    } else if (e.shiftKey) this.selectedIds.add(text.id);
    this.publishSelection();
    if (doubled) {
      e.preventDefault(); // keep focus for the editor (see the text tool above)
      this.beginTextEdit(text.id);
      this.state = { type: "idle" };
      return;
    }
    this.state = {
      type: "movingSelection",
      pointerId: e.pointerId,
      start: sp,
      moved: false,
    };
    this.updateCursor();
  }

  private makePendingTableCell(table: TableObject, wp: Point) {
    const hit = hitTestTableCell(table, wp);
    if (!hit) return undefined;
    return {
      tableId: table.id,
      row: hit.row,
      col: hit.col,
      alreadySelectedCell: this.selectedTableCell?.tableId === table.id
        && this.selectedTableCell.row === hit.row
        && this.selectedTableCell.col === hit.col,
    };
  }

  /**
   * 3-level table interaction:
   * 1. First click on an unselected table selects the whole table.
   * 2. Clicking a cell on an already-selected table (without dragging) selects that cell.
   * 3. Clicking the already-selected cell again (or double-clicking any cell) edits its text.
   */
  private beginTableInteraction(
    table: TableObject,
    wp: Point,
    sp: Point,
    e: PointerEvent,
  ) {
    const wasSoleTable = this.selectedIds.size === 1
      && this.selectedIds.has(table.id);
    const doubled = this.isDoubleTap(sp, table.id);
    if (!e.shiftKey && !this.selectedIds.has(table.id)) {
      this.selectedIds = new Set([table.id]);
      this.setSelectedTableCell(null);
    } else if (e.shiftKey) {
      this.selectedIds.add(table.id);
      this.setSelectedTableCell(null);
    }
    this.publishSelection();
    if (doubled) {
      const target = hitTestTableCell(table, wp) ?? { row: 0, col: 0 };
      e.preventDefault();
      this.beginTableCellEdit(table.id, target.row, target.col);
      this.state = { type: "idle" };
      return;
    }
    const pendingTableCell = wasSoleTable && !e.shiftKey
      ? this.makePendingTableCell(table, wp)
      : undefined;
    this.state = {
      type: "movingSelection",
      pointerId: e.pointerId,
      start: sp,
      moved: false,
      pendingTableCell,
    };
    this.updateCursor();
  }

  // ---- pointer move --------------------------------------------------

  private onPointerMove(e: PointerEvent) {
    const sp = this.screenPoint(e);

    if (e.pointerType === "touch" && this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, sp);
      if (this.state.type === "pinching") {
        const [a, b] = Array.from(this.touches.values());
        if (a && b) this.setViewport(updatePinch(this.state.pinch, a, b));
        return;
      }
    }

    const s = this.state;
    switch (s.type) {
      case "idle":
        if (!this.editable) {
          if (this.hoveredTableResize) this.setHoveredTableResize(null);
          const hit = this.renderer.hitTestLink(
            screenToWorld(sp, this.viewport),
          );
          if (hit !== this.hoveredLink) {
            this.hoveredLink = hit;
            this.updateCursor();
          }
          return;
        }
        if (this.hoveredLink) {
          this.hoveredLink = null;
          this.updateCursor();
        }
        if (this.cropSession) {
          this.setHoveredTableResize(null);
          const hit = hitTestCropHandle(
            this.cropSession,
            screenToWorld(sp, this.viewport),
            screenLengthToWorld(14, this.viewport),
          );
          if (hit !== this.hoveredCropHandle) {
            this.hoveredCropHandle = hit;
            this.updateCursor();
          }
          return;
        }
        const idleTool = this.host.getTool();
        if (
          e.pointerType !== "touch"
          && !this.spaceDown
          && (idleTool === "lasso" || idleTool === "text" || idleTool === "pan")
        ) {
          const hit = this.hitTestTableResize(screenToWorld(sp, this.viewport));
          this.setHoveredTableResize(
            hit
              ? {
                id: hit.table.id,
                axis: hit.handle.axis,
                index: hit.handle.index,
              }
              : null,
          );
        } else if (this.hoveredTableResize) {
          this.setHoveredTableResize(null);
        }
        if (this.isEraser()) {
          this.showEraserCursor(screenToWorld(sp, this.viewport));
        }
        return;
      case "drawing": {
        if (e.pointerId !== s.pointerId) return;
        const events = typeof e.getCoalescedEvents === "function"
          ? e.getCoalescedEvents()
          : [e];
        const left = e.clientX - sp.x;
        const top = e.clientY - sp.y;
        const minDist = Math.min(
          screenLengthToWorld(0.5, this.viewport),
          s.width * 0.1,
        );
        const minDist2 = minDist * minDist;
        const smoothAlpha = liveSmoothingFactor(s.tool);
        for (const ce of events.length ? events : [e]) {
          let wp = screenToWorld(
            { x: ce.clientX - left, y: ce.clientY - top },
            this.viewport,
          );
          if (ce.shiftKey && s.points.length > 0) {
            const first = s.points[0];
            const dx = Math.abs(wp.x - first.x);
            const dy = Math.abs(wp.y - first.y);
            if (dx >= dy) {
              wp = { x: wp.x, y: first.y };
            } else {
              wp = { x: first.x, y: wp.y };
            }
          }
          const pressure = s.hasPressure ? ce.pressure : 0.5;
          const last = s.points[s.points.length - 1];
          if (last) {
            const dx = wp.x - last.x;
            const dy = wp.y - last.y;
            const pressureChanged = s.hasPressure
              && Math.abs((last.pressure ?? 0.5) - pressure) >= 0.02;
            if (dx * dx + dy * dy < minDist2 && !pressureChanged) {
              continue;
            }
            const alpha = ce.shiftKey ? 1 : smoothAlpha;
            s.points.push({
              x: last.x + dx * alpha,
              y: last.y + dy * alpha,
              pressure,
            });
          } else {
            s.points.push({ x: wp.x, y: wp.y, pressure });
          }
        }
        this.renderer.invalidateOverlay();
        return;
      }
      case "erasing": {
        if (e.pointerId !== s.pointerId) return;
        const wp = screenToWorld(sp, this.viewport);
        this.eraseAlong(s.last, wp);
        s.last = wp;
        this.showEraserCursor(wp);
        return;
      }
      case "panning": {
        if (e.pointerId !== s.pointerId) return;
        if (s.pendingLink && !s.moved && s.start) {
          if (
            Math.hypot(sp.x - s.start.x, sp.y - s.start.y) < DRAG_THRESHOLD_PX
          ) {
            return;
          }
          s.moved = true;
          this.updateCursor();
        }
        this.setViewport(pan(this.viewport, sp.x - s.last.x, sp.y - s.last.y));
        s.last = sp;
        return;
      }
      case "movingObject": {
        if (e.pointerId !== s.pointerId) return;
        const dxPx = sp.x - s.start.x;
        const dyPx = sp.y - s.start.y;
        if (!s.moved && Math.hypot(dxPx, dyPx) < DRAG_THRESHOLD_PX) return;
        s.moved = true;
        this.renderer.dragPreview = {
          id: s.objectId,
          dx: dxPx / this.viewport.scale,
          dy: dyPx / this.viewport.scale,
        };
        this.renderer.invalidateStatic();
        return;
      }
      case "lassoing": {
        if (e.pointerId !== s.pointerId) return;
        const wp = screenToWorld(sp, this.viewport);
        s.points.push(wp);
        s.maxDistPx = Math.max(
          s.maxDistPx,
          Math.hypot(sp.x - s.startScreen.x, sp.y - s.startScreen.y),
        );
        this.renderer.invalidateOverlay();
        return;
      }
      case "movingSelection": {
        if (e.pointerId !== s.pointerId) return;
        const dxPx = sp.x - s.start.x;
        const dyPx = sp.y - s.start.y;
        if (!s.moved && Math.hypot(dxPx, dyPx) < DRAG_THRESHOLD_PX) return;
        s.moved = true;
        // Transient: the CRDT only hears about the move on pointer up.
        this.renderer.selectionPreview = {
          dx: dxPx / this.viewport.scale,
          dy: dyPx / this.viewport.scale,
          angle: 0,
          pivot: { x: 0, y: 0 },
        };
        this.renderer.invalidateStatic();
        return;
      }
      case "rotatingSelection": {
        if (e.pointerId !== s.pointerId) return;
        const wp = screenToWorld(sp, this.viewport);
        const current = Math.atan2(wp.y - s.pivot.y, wp.x - s.pivot.x);
        // Always measured from the gesture's starting angle, never from the
        // previous frame: no accumulated drift over a long rotation.
        s.angle = e.shiftKey
          ? snapAngle(current - s.startAngle)
          : current - s.startAngle;
        this.renderer.selectionPreview = {
          dx: 0,
          dy: 0,
          angle: s.angle,
          pivot: s.pivot,
        };
        this.renderer.angleLabel = `${toDegrees(s.angle)}°`;
        this.renderer.invalidateStatic();
        this.renderer.invalidateOverlay();
        return;
      }
      case "resizingText": {
        if (e.pointerId !== s.pointerId) return;
        const dx = sp.x - s.startScreenX;
        const dy = sp.y - s.startScreenY;
        const projected = dx * Math.cos(s.rotation) + dy * Math.sin(s.rotation);
        const width = clampTextWidth(
          s.startWidth + projected / this.viewport.scale,
        );
        this.renderer.textResize = { id: s.id, width };
        this.renderer.invalidateStatic();
        return;
      }
      case "resizingTable": {
        if (e.pointerId !== s.pointerId) return;
        const dx = sp.x - s.startScreenX;
        const dy = sp.y - s.startScreenY;
        const projected = s.axis === "col"
          ? dx * Math.cos(s.rotation) + dy * Math.sin(s.rotation)
          : -dx * Math.sin(s.rotation) + dy * Math.cos(s.rotation);
        const deltaWorld = projected / this.viewport.scale;
        const colWidths = s.axis === "col"
          ? resizeTableTrack(
            s.startColWidths,
            s.index,
            (s.startColWidths[s.index] ?? 140) + deltaWorld,
            "col",
          )
          : s.startColWidths.slice();
        const rowHeights = s.axis === "row"
          ? resizeTableTrack(
            s.startRowHeights,
            s.index,
            (s.startRowHeights[s.index] ?? 44) + deltaWorld,
            "row",
          )
          : s.startRowHeights.slice();
        this.renderer.tableResize = {
          id: s.id,
          colWidths,
          rowHeights,
          axis: s.axis,
          index: s.index,
        };
        this.renderer.invalidateStatic();
        return;
      }
      case "croppingHandle": {
        if (e.pointerId !== s.pointerId || !this.cropSession) return;
        const wp = screenToWorld(sp, this.viewport);
        this.cropSession = resizeCropSession(this.cropSession, s.handle, wp);
        this.renderer.cropSession = this.cropSession;
        this.renderer.invalidateStatic();
        return;
      }
      case "pinching":
        return;
    }
  }

  // ---- pointer up ----------------------------------------------------

  private onPointerUp(e: PointerEvent) {
    if (e.pointerType === "touch") {
      this.touches.delete(e.pointerId);
      if (this.state.type === "pinching") {
        if (this.touches.size < 2) {
          this.state = { type: "idle" };
          this.updateCursor();
        }
        return;
      }
    }
    const s = this.state;
    if (s.type === "idle" || s.type === "pinching") return;
    if ("pointerId" in s && s.pointerId !== e.pointerId) return;

    if (this.el.hasPointerCapture(e.pointerId)) {
      this.el.releasePointerCapture(e.pointerId);
    }

    switch (s.type) {
      case "drawing":
        this.commitStroke(s, e.type === "pointercancel");
        break;
      case "erasing":
        this.doc.closeUndoGroup();
        if (e.pointerType === "touch") this.hideEraserCursor();
        break;
      case "movingObject": {
        const preview = this.renderer.dragPreview;
        this.renderer.dragPreview = null;
        if (s.moved && preview && e.type !== "pointercancel") {
          this.doc.translateObjects([s.objectId], preview.dx, preview.dy);
        }
        this.renderer.invalidateStatic();
        break;
      }
      case "lassoing":
        this.finishLasso(s, e.type === "pointercancel");
        break;
      case "movingSelection": {
        const drag = this.renderer.selectionPreview;
        this.renderer.selectionPreview = null;
        // A tap inside the selection without movement keeps the selection, or
        // drills down from whole table -> specific cell -> inline cell edit.
        // One drag, one CRDT transaction, one undo entry.
        if (e.type !== "pointercancel") {
          if (s.moved && drag) {
            this.doc.translateObjects(this.getSelectedIds(), drag.dx, drag.dy);
          } else if (!s.moved && s.pendingTableCell) {
            const { tableId, row, col, alreadySelectedCell } =
              s.pendingTableCell;
            if (alreadySelectedCell) {
              this.beginTableCellEdit(tableId, row, col);
            } else {
              this.setSelectedTableCell({ tableId, row, col });
            }
          }
        }
        this.renderer.invalidateStatic();
        break;
      }
      case "rotatingSelection": {
        this.renderer.selectionPreview = null;
        this.renderer.angleLabel = null;
        // One gesture, one CRDT transaction, one undo entry.
        if (s.angle !== 0 && e.type !== "pointercancel") {
          this.doc.rotateObjects(this.getSelectedIds(), s.angle, s.pivot);
        }
        this.renderer.invalidateStatic();
        this.renderer.invalidateOverlay();
        break;
      }
      case "resizingText": {
        const resize = this.renderer.textResize;
        this.renderer.textResize = null;
        if (
          resize
          && e.type !== "pointercancel"
          && Math.abs(resize.width - s.startWidth) > 0.5
        ) {
          this.setTextWidth(s.id, resize.width);
        }
        this.renderer.invalidateStatic();
        break;
      }
      case "resizingTable": {
        const resize = this.renderer.tableResize;
        this.renderer.tableResize = null;
        if (resize && e.type !== "pointercancel") {
          const prev = s.axis === "col"
            ? s.startColWidths[s.index]
            : s.startRowHeights[s.index];
          const next = s.axis === "col"
            ? resize.colWidths[s.index]
            : resize.rowHeights[s.index];
          if (Math.abs(next - prev) > 0.5) {
            this.doc.updateTable(
              s.id,
              s.axis === "col"
                ? { colWidths: resize.colWidths }
                : { rowHeights: resize.rowHeights },
            );
          }
        }
        this.renderer.invalidateStatic();
        break;
      }
      case "croppingHandle":
        break;
      case "panning":
        if (e.type === "pointerup" && s.pendingLink && !s.moved) {
          window.open(s.pendingLink, "_blank", "noopener,noreferrer");
        }
        break;
    }
    this.state = { type: "idle" };
    this.updateCursor();
  }

  private finishLasso(
    s: Extract<State, { type: "lassoing"; }>,
    cancelled: boolean,
  ) {
    this.renderer.lassoPath = null;
    this.renderer.invalidateOverlay();
    if (cancelled) return;
    if (s.maxDistPx < LASSO_CLICK_TOLERANCE_PX) {
      // A tap/click rather than a lasso: deselect.
      if (!s.additive) this.clearObjectSelection();
      return;
    }
    const poly = simplifyPoints(
      s.points.map((p) => ({ x: p.x, y: p.y })),
      screenLengthToWorld(1.5, this.viewport),
    );
    if (poly.length < 3) {
      if (!s.additive) this.clearObjectSelection();
      return;
    }
    const hits = this.objectsInLasso(poly);
    if (s.additive) { for (const id of hits) this.selectedIds.add(id); }
    else this.selectedIds = new Set(hits);
    this.publishSelection();
  }

  /** Abort whatever is in progress (used when a second finger lands). */
  private cancelCurrent() {
    const s = this.state;
    if (s.type === "drawing") {
      // A stroke that started a few ms before the second finger arrived was
      // almost certainly the start of a gesture, not ink: discard it.
      this.renderer.activeStroke = null;
      this.renderer.invalidateOverlay();
      if (this.el.hasPointerCapture(s.pointerId)) {
        this.el.releasePointerCapture(s.pointerId);
      }
    } else if (s.type === "movingObject") {
      this.renderer.dragPreview = null;
      this.renderer.invalidateStatic();
    } else if (s.type === "erasing") {
      this.doc.closeUndoGroup();
      this.hideEraserCursor();
    } else if (s.type === "lassoing") {
      // Second finger landed: this was a gesture, not a lasso.
      this.renderer.lassoPath = null;
      this.renderer.invalidateOverlay();
      if (this.el.hasPointerCapture(s.pointerId)) {
        this.el.releasePointerCapture(s.pointerId);
      }
    } else if (s.type === "movingSelection" || s.type === "rotatingSelection") {
      this.renderer.selectionPreview = null;
      this.renderer.angleLabel = null;
      this.renderer.invalidateStatic();
      this.renderer.invalidateOverlay();
    } else if (s.type === "resizingText") {
      this.renderer.textResize = null;
      this.renderer.invalidateStatic();
    } else if (s.type === "resizingTable") {
      this.renderer.tableResize = null;
      this.renderer.invalidateStatic();
    }
    this.state = { type: "idle" };
  }

  private commitStroke(
    s: Extract<State, { type: "drawing"; }>,
    cancelled: boolean,
  ) {
    this.renderer.activeStroke = null;
    this.renderer.invalidateOverlay();
    if (cancelled) return;
    let pts = s.points;
    if (pts.length === 0) return;
    if (pts.length === 1) pts = [pts[0], { ...pts[0], x: pts[0].x + 0.01 }];
    // Commit the exact points rendered during live drawing (sub-pixel jitter is
    // already filtered during pointermove). Post-release RDP simplification
    // alters perfect-freehand's point-count-dependent streamline EMA and drops
    // stylus pressure samples, causing strokes to jump when the pointer lifts.
    this.doc.addStroke({
      tool: s.tool,
      color: s.color,
      width: s.width,
      points: packPoints(pts),
      bounds: computeBounds(pts, s.width),
    });
  }

  // ---- eraser --------------------------------------------------------

  private eraserRadiusWorld() {
    return screenLengthToWorld(ERASER_RADIUS_PX, this.viewport);
  }

  private isEraser() {
    const t = this.host.getTool();
    return t === "eraser" || t === "strokeEraser";
  }

  private eraseAlong(from: Point, to: Point) {
    const partial = this.host.getTool() === "eraser";
    const radius = this.eraserRadiusWorld();
    const sweep = {
      minX: Math.min(from.x, to.x) - radius,
      minY: Math.min(from.y, to.y) - radius,
      maxX: Math.max(from.x, to.x) + radius,
      maxY: Math.max(from.y, to.y) + radius,
    };
    const hits: string[] = [];
    const replacements: {
      id: string;
      pieces: Omit<StrokeObject, "id" | "type" | "createdAt">[];
    }[] = [];
    for (const stroke of this.renderer.getStrokes()) {
      const b = stroke.bounds;
      if (
        b.maxX < sweep.minX
        || b.minX > sweep.maxX
        || b.maxY < sweep.minY
        || b.minY > sweep.maxY
      ) {
        continue;
      }
      const pts = unpackPoints(stroke.points);
      if (partial) {
        const pieces = splitStroke(pts, stroke.width, from, to, radius);
        if (!pieces) continue;
        replacements.push({
          id: stroke.id,
          pieces: pieces.map((pp) => ({
            tool: stroke.tool,
            color: stroke.color,
            width: stroke.width,
            points: packPoints(pp),
            bounds: computeBounds(pp, stroke.width),
          })),
        });
      } else if (strokeSegmentHitTest(pts, stroke.width, from, to, radius)) {
        hits.push(stroke.id);
      }
    }
    if (replacements.length) {
      this.doc.transactGrouped(() => {
        for (const r of replacements) {
          this.doc.replaceStroke(r.id, r.pieces);
        }
      });
    }
    if (hits.length) this.doc.removeObjects(hits, true);
  }

  private showEraserCursor(wp: Point) {
    this.renderer.eraserCursor = {
      x: wp.x,
      y: wp.y,
      radius: this.eraserRadiusWorld(),
    };
    this.renderer.invalidateOverlay();
  }

  private hideEraserCursor(_e?: PointerEvent) {
    if (this.renderer.eraserCursor) {
      this.renderer.eraserCursor = null;
      this.renderer.invalidateOverlay();
    }
  }

  // ---- wheel ---------------------------------------------------------

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    const sp = this.screenPoint(e);
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dx = e.deltaX * unit;
    const dy = e.deltaY * unit;
    if (e.ctrlKey || e.metaKey) {
      // Trackpad pinch arrives as wheel + ctrlKey; keyboard ctrl+wheel too.
      const factor = Math.exp(-dy * (e.ctrlKey && !e.metaKey ? 0.01 : 0.002));
      this.setViewport(zoomBy(this.viewport, sp, factor));
    } else if (e.shiftKey && dx === 0) {
      this.setViewport(pan(this.viewport, -dy, 0));
    } else {
      this.setViewport(pan(this.viewport, -dx, -dy));
    }
  }
}

export function clampTextWidth(width: number): number {
  return Math.min(MAX_TEXT_WIDTH, Math.max(MIN_TEXT_WIDTH, width));
}

export function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  const tag = t.tagName;
  return (
    tag === "INPUT"
    || tag === "TEXTAREA"
    || tag === "SELECT"
    || t.isContentEditable
  );
}
