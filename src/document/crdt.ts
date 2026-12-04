import * as Y from "yjs";
import { computeBoundsFlat } from "../canvas/strokeGeometry";
import { objectCenter, rotatePoint } from "../canvas/transform";
import { nextFontSizeStep } from "../text/textCommands";
import {
  formatRuns,
  type InlineRunAttrs,
  normalizeRuns,
  runsFromDelta,
  spliceRuns,
  type TypingStyle,
} from "../text/textFormatting";
import { DEFAULT_BACKGROUND, legacyBackground } from "../theme/canvasTheme";
import { newId } from "./ids";
import type {
  CanvasObject,
  FontFamilyId,
  ImageCrop,
  ImageObject,
  PDFDocumentMetadata,
  PDFLayout,
  StrokeObject,
  TableCellStyle,
  TableObject,
  TextObject,
  TextRun,
} from "./schema";
import { nextWidthStep } from "./strokeCommands";

/**
 * CanvasDocument wraps a Y.Doc and exposes a typed API for canvas objects.
 *
 * Structure inside the Y.Doc:
 *   objects      Y.Map<Y.Map<any>>                id -> object fields
 *   pdfDocuments Y.Map<Y.Map<any>>                id -> PDFDocumentMetadata
 *   settings     Y.Map<any>                       board-wide values (background)
 *
 * Each canvas object is its own Y.Map so concurrent edits to different
 * fields (e.g. one peer moves a page while another rotates it) merge cleanly.
 * Stroke points are stored as a plain array: strokes are immutable once
 * committed, so there is no benefit to a Y.Array here and a lot of overhead.
 * A text object's `text` field is the exception: it is a Y.Text, so two
 * replicas typing into the same box merge character by character instead of
 * overwriting each other's string.
 *
 * All local mutations pass through `transact()` with LOCAL_ORIGIN so the
 * UndoManager only tracks this replica's edits.
 */

export const LOCAL_ORIGIN = Symbol("local");
export const MCP_ORIGIN = Symbol("mcp");

export type ObjectChange =
  | { kind: "add"; id: string; object: CanvasObject; }
  | { kind: "update"; id: string; object: CanvasObject; }
  | { kind: "remove"; id: string; };

export type ObjectListener = (
  changes: ObjectChange[],
  transactionOrigin: unknown,
) => void;

export class CanvasDocument {
  readonly ydoc: Y.Doc;
  readonly objects: Y.Map<Y.Map<unknown>>;
  readonly pdfDocuments: Y.Map<Y.Map<unknown>>;
  readonly settings: Y.Map<unknown>;
  readonly undoManager: Y.UndoManager;

  private listeners = new Set<ObjectListener>();
  private cache = new Map<string, CanvasObject>();

  constructor(ydoc?: Y.Doc) {
    this.ydoc = ydoc ?? new Y.Doc();
    this.objects = this.ydoc.getMap("objects");
    this.pdfDocuments = this.ydoc.getMap("pdfDocuments");
    this.settings = this.ydoc.getMap("settings");

    this.undoManager = new Y.UndoManager(
      [this.objects, this.pdfDocuments, this.settings],
      {
        trackedOrigins: new Set([LOCAL_ORIGIN, MCP_ORIGIN]),
        // Every logical user action calls stopCapturing() first, so a long
        // timeout here just lets multi-step actions (e.g. an import) coalesce.
        captureTimeout: 1000,
      },
    );

    this.rebuildCache();
    this.objects.observeDeep((events, txn) => this.handleEvents(events, txn));
  }

  // ---- reading -------------------------------------------------------

  /** Snapshot of every object. Returns cached plain objects (cheap). */
  getAll(): CanvasObject[] {
    return Array.from(this.cache.values());
  }

  get(id: string): CanvasObject | undefined {
    return this.cache.get(id);
  }

  getPDFDocument(id: string): PDFDocumentMetadata | undefined {
    const m = this.pdfDocuments.get(id);
    return m ? (m.toJSON() as PDFDocumentMetadata) : undefined;
  }

  pagesOf(pdfDocumentId: string): ImageObject[] {
    const pages: ImageObject[] = [];
    for (const o of this.cache.values()) {
      if (o.type === "image" && o.pdfDocumentId === pdfDocumentId) {
        pages.push(o);
      }
    }
    pages.sort((a, b) => (a.pageNumber ?? 0) - (b.pageNumber ?? 0));
    return pages;
  }

  /** The board's background colour, in the canvas and in exports alike. */
  getBackground(): string {
    return (this.settings.get("background") as string | undefined)
      ?? DEFAULT_BACKGROUND;
  }

  getObjectCounts(): {
    total: number;
    strokes: number;
    text: number;
    images: number;
    tables: number;
  } {
    let strokes = 0;
    let text = 0;
    let images = 0;
    let tables = 0;
    for (const o of this.cache.values()) {
      if (o.type === "stroke") strokes++;
      else if (o.type === "text") text++;
      else if (o.type === "image") images++;
      else if (o.type === "table") tables++;
    }
    return {
      total: strokes + text + images + tables,
      strokes,
      text,
      images,
      tables,
    };
  }

  onChange(listener: ObjectListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---- writing -------------------------------------------------------

  setBackground(colour: string): void {
    this.transact(() => this.settings.set("background", colour));
  }

  /**
   * Boards saved before backgrounds existed get one picked from their ink,
   * once. Not undoable: undo should never take a board's background away.
   */
  ensureBackground(): void {
    if (this.settings.has("background")) return;
    this.ydoc.transact(() =>
      this.settings.set("background", legacyBackground(this.getAll()))
    );
  }

  /** Run `fn` as one undoable, locally-originated transaction. */
  transact(fn: () => void, undoable = true): void {
    if (undoable) this.undoManager.stopCapturing();
    this.ydoc.transact(fn, LOCAL_ORIGIN);
    if (undoable) this.undoManager.stopCapturing();
  }

  /**
   * Run `fn` inside an undo capture group that is NOT closed afterwards, so a
   * following call within captureTimeout merges into the same undo item.
   * Used for multi-step operations such as progressive PDF import.
   */
  transactGrouped(fn: () => void): void {
    this.ydoc.transact(fn, LOCAL_ORIGIN);
  }

  addStroke(
    stroke: Omit<StrokeObject, "id" | "type" | "createdAt"> & { id?: string; },
  ): StrokeObject {
    const obj: StrokeObject = {
      ...stroke,
      id: stroke.id ?? newId(),
      type: "stroke",
      createdAt: Date.now(),
    };
    this.transact(() => this.objects.set(obj.id, toYMap(obj)));
    return obj;
  }

  /** Swap a stroke for the pieces left after erasing, as one grouped step. */
  replaceStroke(
    id: string,
    pieces: Omit<StrokeObject, "id" | "type" | "createdAt">[],
  ): void {
    this.transactGrouped(() => {
      if (!this.objects.has(id)) return;
      this.objects.delete(id);
      for (const p of pieces) {
        const obj: StrokeObject = {
          ...p,
          id: newId(),
          type: "stroke",
          createdAt: Date.now(),
        };
        this.objects.set(obj.id, toYMap(obj));
      }
    });
  }

  /**
   * Create a text box. The initial content is a Y.Text so later edits are
   * collaborative splices rather than whole-string replacements.
   */
  addText(
    input: Omit<TextObject, "id" | "type" | "createdAt" | "updatedAt"> & {
      id?: string;
    },
    grouped = false,
  ): TextObject {
    const now = Date.now();
    const obj: TextObject = {
      ...input,
      id: input.id ?? newId(),
      type: "text",
      createdAt: now,
      updatedAt: now,
    };
    const fn = () => {
      const m = toYMap({ ...obj, text: undefined, runs: undefined });
      const ytext = new Y.Text();
      if (obj.runs && obj.runs.length > 0) {
        let pos = 0;
        for (const run of obj.runs) {
          const attrs: Record<string, boolean> = {};
          if (run.bold) attrs.bold = true;
          if (run.italic) attrs.italic = true;
          if (run.underline) attrs.underline = true;
          ytext.insert(
            pos,
            run.text,
            Object.keys(attrs).length > 0 ? attrs : undefined,
          );
          pos += run.text.length;
        }
      } else if (obj.text) {
        ytext.insert(0, obj.text);
      }
      m.set("text", ytext);
      this.objects.set(obj.id, m);
    };
    // `grouped` lets "create a box, then type into it" become one undo step.
    if (grouped) this.transactGrouped(fn);
    else this.transact(fn);
    return obj;
  }

  /** Add an image to the board as one undo step. */
  addImage(
    input: Omit<ImageObject, "id" | "type" | "createdAt"> & { id?: string; },
  ): ImageObject {
    const obj: ImageObject = {
      ...input,
      id: input.id ?? newId(),
      type: "image",
      createdAt: Date.now(),
    };
    this.transact(() => this.objects.set(obj.id, toYMap(obj)));
    return obj;
  }

  /** Add a table to the board as one undo step. */
  addTable(
    input: Omit<TableObject, "id" | "type" | "createdAt" | "updatedAt"> & {
      id?: string;
    },
  ): TableObject {
    const now = Date.now();
    const obj: TableObject = {
      ...input,
      id: input.id ?? newId(),
      type: "table",
      colWidths: input.colWidths.slice(),
      rowHeights: input.rowHeights.slice(),
      cells: input.cells.slice(),
      ...(input.cellStyles
        ? {
          cellStyles: input.cellStyles.map((s) =>
            s
              ? {
                ...s,
                ...(s.runs ? { runs: s.runs.map((r) => ({ ...r })) } : {}),
              }
              : null
          ),
        }
        : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.transact(() => this.objects.set(obj.id, toYMap(obj)));
    return obj;
  }

  /** Update a single cell's text. Grouped so typing coalesces into one undo step. */
  setTableCell(
    id: string,
    row: number,
    col: number,
    value: string,
    grouped = true,
  ): void {
    const m = this.objects.get(id);
    if (!m || m.get("type") !== "table") return;
    const rows = m.get("rows") as number;
    const cols = m.get("cols") as number;
    if (row < 0 || row >= rows || col < 0 || col >= cols) return;
    const idx = row * cols + col;
    const current = (m.get("cells") as string[]) ?? [];
    const prevValue = current[idx] ?? "";
    if (prevValue === value) return;
    const next = current.slice();
    next[idx] = value;

    const currentStyles = m.get("cellStyles") as
      | (TableCellStyle | null)[]
      | undefined;
    const cellStyle = currentStyles?.[idx] ?? undefined;
    const hasCellTyping = Boolean(
      cellStyle
        && (cellStyle.bold
          || cellStyle.italic
          || cellStyle.underline
          || cellStyle.fontFamily
          || cellStyle.fontSize
          || cellStyle.color),
    );
    let nextStyles: (TableCellStyle | null)[] | undefined;
    if (cellStyle?.runs || hasCellTyping) {
      const typingStyle: TypingStyle = {
        bold: cellStyle?.bold,
        italic: cellStyle?.italic,
        underline: cellStyle?.underline,
        fontFamily: cellStyle?.fontFamily,
        fontSize: cellStyle?.fontSize,
        color: cellStyle?.color,
      };
      const updatedRuns = spliceRuns(
        cellStyle?.runs,
        prevValue,
        value,
        typingStyle,
      );
      nextStyles = currentStyles
        ? currentStyles.slice()
        : Array.from({ length: rows * cols }, () => null);
      while (nextStyles.length < rows * cols) nextStyles.push(null);
      const updatedCell: TableCellStyle = { ...(cellStyle ?? {}) };
      if (updatedRuns) updatedCell.runs = updatedRuns;
      else delete updatedCell.runs;
      nextStyles[idx] = Object.keys(updatedCell).length > 0
        ? updatedCell
        : null;
    }

    const fn = () => {
      m.set("cells", next);
      if (nextStyles) {
        if (nextStyles.some((s) => s !== null)) m.set("cellStyles", nextStyles);
        else m.delete("cellStyles");
      }
      m.set("updatedAt", Date.now());
    };
    if (grouped) this.transactGrouped(fn);
    else this.transact(fn);
  }

  /**
   * Update a cell's active typing defaults (font, fontSize, bold, italic, underline)
   * used for newly typed characters. Existing text in the cell preserves its own
   * font/size by pinning unstyled runs to the previous effective style.
   */
  setTableCellTypingStyle(
    id: string,
    row: number,
    col: number,
    patch: Partial<
      Pick<
        TableCellStyle,
        "fontFamily" | "fontSize" | "bold" | "italic" | "underline"
      >
    >,
  ): void {
    const m = this.objects.get(id);
    if (!m || m.get("type") !== "table") return;
    const rows = m.get("rows") as number;
    const cols = m.get("cols") as number;
    if (row < 0 || row >= rows || col < 0 || col >= cols) return;
    const idx = row * cols + col;
    const cells = (m.get("cells") as string[]) ?? [];
    const text = cells[idx] ?? "";
    const existing = m.get("cellStyles") as
      | (TableCellStyle | null)[]
      | undefined;
    const cur = existing?.[idx] ?? undefined;
    const prevFont = cur?.fontFamily ?? (m.get("fontFamily") as FontFamilyId);
    const prevSize = cur?.fontSize ?? (m.get("fontSize") as number);

    let runs: TextRun[] | undefined = cur?.runs
      ? cur.runs.map((r) => ({ ...r }))
      : undefined;

    const pinFont = patch.fontFamily !== undefined
      && patch.fontFamily !== prevFont;
    const pinSize = patch.fontSize !== undefined && patch.fontSize !== prevSize;
    if (text.length > 0 && (pinFont || pinSize)) {
      const source: TextRun[] = runs && runs.length > 0 ? runs : [{ text }];
      runs = normalizeRuns(
        source.map((r) => ({
          ...r,
          ...(pinFont && !r.fontFamily ? { fontFamily: prevFont } : {}),
          ...(pinSize && !r.fontSize ? { fontSize: prevSize } : {}),
        })),
      );
    }

    const nextPatch: Partial<TableCellStyle> = {
      ...(patch.fontFamily !== undefined
        ? { fontFamily: patch.fontFamily }
        : {}),
      ...(patch.fontSize !== undefined ? { fontSize: patch.fontSize } : {}),
      ...(patch.bold !== undefined ? { bold: patch.bold || undefined } : {}),
      ...(patch.italic !== undefined
        ? { italic: patch.italic || undefined }
        : {}),
      ...(patch.underline !== undefined
        ? { underline: patch.underline || undefined }
        : {}),
      ...(pinFont || pinSize ? { runs } : {}),
    };
    this.setTableCellStyle(id, row, col, nextPatch);
  }

  /** Update per-cell style overrides (fill, alignment, font, size, colour) in one undo step. */
  setTableCellStyle(
    id: string,
    row: number,
    col: number,
    patch: Partial<TableCellStyle>,
  ): void {
    const m = this.objects.get(id);
    if (!m || m.get("type") !== "table") return;
    const rows = m.get("rows") as number;
    const cols = m.get("cols") as number;
    if (row < 0 || row >= rows || col < 0 || col >= cols) return;
    const idx = row * cols + col;
    const existing = m.get("cellStyles") as
      | (TableCellStyle | null)[]
      | undefined;
    const styles: (TableCellStyle | null)[] = existing
      ? existing.slice()
      : Array.from({ length: rows * cols }, () => null);
    while (styles.length < rows * cols) styles.push(null);

    const nextCell: TableCellStyle = { ...(styles[idx] ?? {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (
        (k === "backgroundColor"
          && (v === undefined || v === "" || v === "transparent"))
        || v === undefined
      ) {
        delete nextCell[k as keyof TableCellStyle];
      } else {
        (nextCell as Record<string, unknown>)[k] = v;
      }
    }
    styles[idx] = Object.keys(nextCell).length > 0 ? nextCell : null;

    this.transact(() => {
      if (styles.some((s) => s !== null)) m.set("cellStyles", styles);
      else m.delete("cellStyles");
      m.set("updatedAt", Date.now());
    });
  }

  /** Apply inline formatting (bold, italic, underline, font, size, colour) to a character range in a table cell. */
  formatTableCellText(
    id: string,
    row: number,
    col: number,
    index: number,
    length: number,
    attrs: InlineRunAttrs,
  ): void {
    if (length <= 0) return;
    const m = this.objects.get(id);
    if (!m || m.get("type") !== "table") return;
    const rows = m.get("rows") as number;
    const cols = m.get("cols") as number;
    if (row < 0 || row >= rows || col < 0 || col >= cols) return;
    const idx = row * cols + col;
    const cells = (m.get("cells") as string[]) ?? [];
    const text = cells[idx] ?? "";
    const existing = m.get("cellStyles") as
      | (TableCellStyle | null)[]
      | undefined;
    const currentRuns = existing?.[idx]?.runs;
    const nextRuns = formatRuns(currentRuns, text, index, length, attrs);
    this.setTableCellStyle(id, row, col, { runs: nextRuns });
  }

  /** Step a table cell's active typing font size to the next/previous preset in one undo step. */
  adjustTableCellFontSize(
    id: string,
    row: number,
    col: number,
    direction: 1 | -1,
  ): void {
    const m = this.objects.get(id);
    if (!m || m.get("type") !== "table") return;
    const rows = m.get("rows") as number;
    const cols = m.get("cols") as number;
    if (row < 0 || row >= rows || col < 0 || col >= cols) return;
    const idx = row * cols + col;
    const existing = m.get("cellStyles") as
      | (TableCellStyle | null)[]
      | undefined;
    const currentSize = existing?.[idx]?.fontSize
      ?? (m.get("fontSize") as number);
    this.setTableCellTypingStyle(id, row, col, {
      fontSize: nextFontSizeStep(currentSize, direction),
    });
  }

  /** Apply structural or style updates to a table in one undo step. */
  updateTable(
    id: string,
    patch: Partial<
      Pick<
        TableObject,
        | "rows"
        | "cols"
        | "colWidths"
        | "rowHeights"
        | "cells"
        | "cellStyles"
        | "headerRow"
        | "borderColor"
        | "color"
        | "headerBackground"
        | "backgroundColor"
        | "fontFamily"
        | "fontSize"
      >
    >,
  ): void {
    const m = this.objects.get(id);
    if (!m || m.get("type") !== "table") return;
    this.transact(() => {
      for (const [k, v] of Object.entries(patch)) {
        if (
          v === undefined
          || (k === "backgroundColor" && (v === "" || v === "transparent"))
        ) {
          m.delete(k);
        } else {
          m.set(k, Array.isArray(v) ? v.slice() : v);
        }
      }
      m.set("updatedAt", Date.now());
    });
  }

  /** The live Y.Text behind a text object, for the inline editor to bind to. */
  getTextHandle(id: string): Y.Text | undefined {
    const m = this.objects.get(id);
    if (!m || m.get("type") !== "text") return undefined;
    const t = m.get("text");
    return t instanceof Y.Text ? t : undefined;
  }

  /**
   * Apply an editor splice to a text box.
   *
   * Deliberately *not* wrapped in `transact()`: leaving the undo capture group
   * open lets the UndoManager coalesce a burst of typing into one undo item
   * instead of one per keystroke. `closeUndoGroup()` ends the burst.
   */
  editText(id: string, edit: (text: Y.Text) => void): void {
    const ytext = this.getTextHandle(id);
    if (!ytext) return;
    this.transactGrouped(() => edit(ytext));
  }

  /** Stamp `updatedAt` without starting a new undo step. */
  touchText(id: string): void {
    const m = this.objects.get(id);
    if (!m || m.get("type") !== "text") return;
    this.transactGrouped(() => m.set("updatedAt", Date.now()));
  }

  /**
   * Apply inline formatting (`bold`, `italic`, `underline`) to a character
   * range inside a text box's `Y.Text` as one undoable step.
   */
  formatText(
    id: string,
    index: number,
    length: number,
    attrs: Partial<Record<"bold" | "italic" | "underline", boolean | null>>,
  ): void {
    if (length <= 0) return;
    const ytext = this.getTextHandle(id);
    const m = this.objects.get(id);
    if (!ytext || !m) return;
    this.transact(() => {
      ytext.format(index, length, attrs);
      m.set("updatedAt", Date.now());
    });
  }

  /** Apply text properties (font, size, colour, background, alignment, width) in one undo step. */
  setTextProperties(
    ids: string[],
    patch: Partial<
      Pick<
        TextObject,
        | "fontFamily"
        | "fontSize"
        | "color"
        | "backgroundColor"
        | "textAlign"
        | "width"
      >
    >,
  ): void {
    if (ids.length === 0) return;
    const now = Date.now();
    this.transact(() => {
      for (const id of ids) {
        const m = this.objects.get(id);
        if (!m || m.get("type") !== "text") continue;
        for (const [k, v] of Object.entries(patch)) {
          if (
            k === "backgroundColor"
            && (v === undefined || v === "" || v === "transparent")
          ) {
            m.delete(k);
          } else if (v !== undefined) {
            m.set(k, v);
          }
        }
        m.set("updatedAt", now);
      }
    });
  }

  /** Step each text box's size to the next/previous preset, in one undo step. */
  adjustTextFontSizes(ids: string[], direction: 1 | -1): void {
    const now = Date.now();
    this.transact(() => {
      for (const id of ids) {
        const m = this.objects.get(id);
        if (!m || m.get("type") !== "text") continue;
        m.set(
          "fontSize",
          nextFontSizeStep(m.get("fontSize") as number, direction),
        );
        m.set("updatedAt", now);
      }
    });
  }

  removeObjects(ids: string[], grouped = false): void {
    if (ids.length === 0) return;
    const fn = () => {
      for (const id of ids) this.objects.delete(id);
    };
    if (grouped) this.transactGrouped(fn);
    else this.transact(fn);
  }

  /**
   * Insert copies of `objects` with fresh ids, shifted by a world-space delta,
   * as one undo step. Returns the new ids. Backs copy/paste and duplicate.
   *
   * Copies are detached: an imported page's copy is a plain image, so the
   * PDF's layout and remove controls never reach it.
   */
  cloneObjects(objects: CanvasObject[], dx: number, dy: number): string[] {
    const now = Date.now();
    const ids: string[] = [];
    this.transact(() => {
      for (const o of objects) {
        const id = newId();
        const m = toYMap({
          ...o,
          id,
          createdAt: now,
          text: undefined,
          pdfDocumentId: undefined,
          pageNumber: undefined,
        });
        if (o.type === "text") {
          const ytext = new Y.Text();
          if (o.runs && o.runs.length > 0) {
            let pos = 0;
            for (const run of o.runs) {
              const attrs: Record<string, true> = {};
              if (run.bold) attrs.bold = true;
              if (run.italic) attrs.italic = true;
              if (run.underline) attrs.underline = true;
              ytext.insert(
                pos,
                run.text,
                Object.keys(attrs).length ? attrs : undefined,
              );
              pos += run.text.length;
            }
          } else if (o.text) {
            ytext.insert(0, o.text);
          }
          m.set("text", ytext);
          m.delete("runs");
          m.set("updatedAt", now);
        } else if (o.type === "table") {
          m.set("colWidths", o.colWidths.slice());
          m.set("rowHeights", o.rowHeights.slice());
          m.set("cells", o.cells.slice());
          if (o.cellStyles) {
            m.set(
              "cellStyles",
              o.cellStyles.map((s) =>
                s
                  ? {
                    ...s,
                    ...(s.runs ? { runs: s.runs.map((r) => ({ ...r })) } : {}),
                  }
                  : null
              ),
            );
          }
          m.set("updatedAt", now);
        }
        this.objects.set(id, m);
        this.applyTranslation(id, dx, dy);
        ids.push(id);
      }
    });
    return ids;
  }

  /** Close the current undo capture group (next change starts a new item). */
  closeUndoGroup(): void {
    this.undoManager.stopCapturing();
  }

  /** Insert a PDF document's metadata and all its page objects in one undo step. */
  addPDFDocument(meta: PDFDocumentMetadata, pages: ImageObject[]): void {
    this.transact(() => {
      this.pdfDocuments.set(meta.id, toYMap(meta));
      for (const p of pages) this.objects.set(p.id, toYMap(p));
    });
  }

  /** Apply the same field patch to many objects in one undo step. */
  updateObjects(ids: string[], patch: Record<string, unknown>): void {
    if (ids.length === 0) return;
    this.transact(() => {
      for (const id of ids) {
        const m = this.objects.get(id);
        if (!m) continue;
        for (const [k, v] of Object.entries(patch)) m.set(k, v);
      }
    });
  }

  /** Set the base width of the given strokes (bounds are recomputed). */
  setStrokeWidth(ids: string[], width: number): void {
    this.mapStrokeWidths(ids, () => width);
  }

  /** Step every stroke's width to the next/previous preset relative to its own width. */
  adjustStrokeWidths(ids: string[], direction: 1 | -1): void {
    this.mapStrokeWidths(ids, (w) => nextWidthStep(w, direction));
  }

  private mapStrokeWidths(ids: string[], fn: (width: number) => number): void {
    this.transact(() => {
      for (const id of ids) {
        const m = this.objects.get(id);
        if (!m || m.get("type") !== "stroke") continue;
        const width = fn(m.get("width") as number);
        m.set("width", width);
        m.set("bounds", computeBoundsFlat(m.get("points") as number[], width));
      }
    });
  }

  /**
   * Move any mix of strokes, text boxes and imported pages by a world-space
   * delta, as one undo step.
   *
   * This is the only translation command in the app: the lasso, a page drag
   * and the keyboard all route through it, so every object type's idea of
   * "where it is" is understood in exactly one place. Strokes move by
   * rewriting their points - once, on commit, never per pointer frame.
   */
  translateObjects(ids: string[], dx: number, dy: number): void {
    if (ids.length === 0 || (dx === 0 && dy === 0)) return;
    this.transact(() => {
      for (const id of ids) this.applyTranslation(id, dx, dy);
    });
  }

  /**
   * Rotate objects by `angleDelta` radians about a shared world-space pivot,
   * as one undo step.
   *
   * Each object's centre orbits the pivot and its own rotation advances by the
   * same delta, so a group keeps its arrangement instead of every member
   * spinning in place. Strokes have no rotation field: their points are
   * rotated about the pivot directly (see canvas/transform.ts for why).
   */
  rotateObjects(
    ids: string[],
    angleDelta: number,
    pivot: { x: number; y: number; },
  ): void {
    if (ids.length === 0 || angleDelta === 0) return;
    const now = Date.now();
    this.transact(() => {
      for (const id of ids) {
        const m = this.objects.get(id);
        const obj = this.get(id);
        if (!m || !obj) continue;
        if (obj.type === "stroke") {
          const pts = (m.get("points") as number[]).slice();
          const cos = Math.cos(angleDelta);
          const sin = Math.sin(angleDelta);
          for (let i = 0; i + 2 < pts.length; i += 3) {
            const x = pts[i] - pivot.x;
            const y = pts[i + 1] - pivot.y;
            pts[i] = pivot.x + x * cos - y * sin;
            pts[i + 1] = pivot.y + x * sin + y * cos;
          }
          m.set("points", pts);
          m.set("bounds", computeBoundsFlat(pts, m.get("width") as number));
        } else {
          const centre = objectCenter(obj);
          const moved = rotatePoint(centre, pivot, angleDelta);
          m.set("x", (m.get("x") as number) + (moved.x - centre.x));
          m.set("y", (m.get("y") as number) + (moved.y - centre.y));
          m.set("rotation", ((m.get("rotation") as number) ?? 0) + angleDelta);
          if (obj.type === "text" || obj.type === "table") {
            m.set("updatedAt", now);
          }
        }
      }
    });
  }

  /** Update an image or PDF page's cropped rectangle as one undo step. */
  cropImage(
    id: string,
    next: {
      x: number;
      y: number;
      width: number;
      height: number;
      crop?: ImageCrop;
    },
  ): void {
    const m = this.objects.get(id);
    const obj = this.get(id);
    if (!m || !obj || obj.type !== "image") return;
    this.transact(() => {
      m.set("x", next.x);
      m.set("y", next.y);
      m.set("width", next.width);
      m.set("height", next.height);
      if (next.crop) {
        m.set("crop", next.crop);
      } else {
        m.delete("crop");
      }
    });
  }

  private applyTranslation(id: string, dx: number, dy: number): void {
    const m = this.objects.get(id);
    if (!m) return;
    if (m.get("type") === "stroke") {
      const pts = (m.get("points") as number[]).slice();
      for (let i = 0; i + 2 < pts.length; i += 3) {
        pts[i] += dx;
        pts[i + 1] += dy;
      }
      const b = m.get("bounds") as {
        minX: number;
        minY: number;
        maxX: number;
        maxY: number;
      };
      m.set("points", pts);
      m.set("bounds", {
        minX: b.minX + dx,
        minY: b.minY + dy,
        maxX: b.maxX + dx,
        maxY: b.maxY + dy,
      });
      return;
    }
    m.set("x", (m.get("x") as number) + dx);
    m.set("y", (m.get("y") as number) + dy);
    if (m.get("type") === "text" || m.get("type") === "table") {
      m.set("updatedAt", Date.now());
    }
  }

  setPDFLayout(
    pdfDocumentId: string,
    layout: PDFLayout,
    positions: { id: string; x: number; y: number; }[],
  ): void {
    const meta = this.pdfDocuments.get(pdfDocumentId);
    if (!meta) return;
    this.transact(() => {
      meta.set("layout", layout);
      for (const pos of positions) {
        const m = this.objects.get(pos.id);
        if (!m) continue;
        m.set("x", pos.x);
        m.set("y", pos.y);
      }
    });
  }

  removePDFDocument(pdfDocumentId: string): void {
    const pages = this.pagesOf(pdfDocumentId);
    this.transact(() => {
      for (const p of pages) this.objects.delete(p.id);
      this.pdfDocuments.delete(pdfDocumentId);
    });
  }

  undo(): void {
    this.undoManager.undo();
  }

  redo(): void {
    this.undoManager.redo();
  }

  canUndo(): boolean {
    return this.undoManager.canUndo();
  }

  canRedo(): boolean {
    return this.undoManager.canRedo();
  }

  applyUpdate(update: Uint8Array, origin: unknown = "remote"): void {
    Y.applyUpdate(this.ydoc, update, origin);
  }

  /**
   * Apply a Yjs update originating from the local MCP bridge as one discrete
   * undoable step so Cmd/Ctrl+Z reverts AI edits cleanly.
   */
  applyMcpUpdate(update: Uint8Array): void {
    this.undoManager.stopCapturing();
    Y.applyUpdate(this.ydoc, update, MCP_ORIGIN);
    this.undoManager.stopCapturing();
  }

  destroy(): void {
    this.undoManager.destroy();
    this.ydoc.destroy();
    this.listeners.clear();
  }

  // ---- internals -----------------------------------------------------

  private rebuildCache() {
    this.cache.clear();
    this.objects.forEach((m, id) => this.cache.set(id, toObject(m)));
  }

  private handleEvents(events: Y.YEvent<any>[], txn: Y.Transaction) {
    const changes: ObjectChange[] = [];
    const touched = new Set<string>();
    for (const ev of events) {
      if (ev.target === this.objects) {
        ev.changes.keys.forEach((change, id) => {
          if (change.action === "delete") {
            this.cache.delete(id);
            changes.push({ kind: "remove", id });
          } else {
            const m = this.objects.get(id);
            if (!m) return;
            const obj = toObject(m);
            this.cache.set(id, obj);
            changes.push({
              kind: change.action === "add" ? "add" : "update",
              id,
              object: obj,
            });
          }
          touched.add(id);
        });
      } else {
        // Nested change inside an object's Y.Map (e.g. page moved).
        const path = ev.path;
        const id = path[0];
        if (typeof id === "string" && !touched.has(id)) {
          const m = this.objects.get(id);
          if (m) {
            const obj = toObject(m);
            this.cache.set(id, obj);
            changes.push({ kind: "update", id, object: obj });
            touched.add(id);
          }
        }
      }
    }
    if (changes.length) {
      for (const l of this.listeners) {
        l(changes, txn.origin);
      }
    }
  }
}

/**
 * Plain snapshot of an object's Y.Map. Boards saved before images were their
 * own type stored imported pages as "pdf-page"; they read back as images.
 */
function toObject(m: Y.Map<unknown>): CanvasObject {
  const o = m.toJSON();
  if (o.type === "pdf-page") o.type = "image";
  if (o.type === "text") {
    const ytext = m.get("text");
    if (ytext instanceof Y.Text) {
      const runs = runsFromDelta(ytext.toDelta());
      if (runs) o.runs = runs;
      else delete o.runs;
    }
  }
  return o as CanvasObject;
}

function toYMap(obj: object): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) m.set(k, v);
  return m;
}
