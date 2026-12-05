import type { CanvasDocument } from "../document/crdt";
import {
  type Bounds,
  type CanvasObject,
  type ImageObject,
  type PenTool,
  type StrokeObject,
  type StrokePoint,
  type TableObject,
  type TextObject,
  unpackPoints,
  type Viewport,
} from "../document/schema";
import { canvasFont } from "../text/fonts";
import { mapLineOffsets, sliceRuns } from "../text/textFormatting";
import {
  measureText,
  measureTextLinks,
  onTextMeasurementsInvalidated,
  textBounds,
} from "../text/textMeasure";
import {
  type CanvasTheme,
  canvasTheme,
  DEFAULT_BACKGROUND,
} from "../theme/canvasTheme";
import {
  boundsIntersect,
  DEFAULT_VIEWPORT,
  visibleWorldBounds,
} from "./coordinates";
import { ImageCache } from "./ImageCache";
import type { CropSession } from "./imageCrop";
import { pencilFill } from "./pencilGrain";
import { strokeAlpha, strokeOutline, type XY } from "./strokeGeometry";
import {
  cellIndex,
  getCellStyle,
  TABLE_CELL_PAD_X,
  TABLE_CELL_PAD_Y,
  tableHeight,
  tableWidth,
} from "./tableGeometry";
import {
  boundsCenter,
  objectCenter,
  pointsBounds,
  rectContains,
  rotatePoint,
  rotationOf,
  transformedBounds,
  unionBounds,
} from "./transform";

const OVERSCAN_PX = 200;
/** Screen-space size of the width-resize grip on a selected text box. */
export const TEXT_HANDLE_PX = 10;
/** Screen-space radius of the rotation grip (generous, for finger and stylus). */
export const ROTATE_HANDLE_PX = 22;
/** How far above the selection the rotation grip floats, in screen pixels. */
const ROTATE_HANDLE_OFFSET_PX = 34;

/**
 * A transform being previewed on the current selection.
 *
 * Purely transient: the CRDT hears about a move or a rotation once, when the
 * gesture ends, so a drag is one undo step and not one per pointer frame.
 */
export interface SelectionPreview {
  dx: number;
  dy: number;
  /** Radians about `pivot`. */
  angle: number;
  pivot: XY;
}

export interface ActiveStroke {
  points: StrokePoint[];
  tool: PenTool;
  color: string;
  width: number;
  hasPressure: boolean;
}

export interface EraserCursor {
  x: number;
  y: number;
  radius: number;
}

/**
 * Imperative renderer over two stacked <canvas> elements:
 *
 *   static  - background, PDF pages, committed strokes, text boxes (redrawn on
 *             viewport/document/theme change only)
 *   overlay - the stroke being drawn, eraser cursor, lasso outline
 *             (redrawn per pointer frame; cheap)
 *
 * Both are driven by requestAnimationFrame; multiple invalidations within a
 * frame collapse into one draw. Stroke outlines are cached as Path2D in world
 * units so a pan/zoom is a transform change plus a fill per visible stroke.
 * Text layout is cached in text/textMeasure.ts on the same principle.
 *
 * Draw order matches LAYER in schema.ts: pages, then ink, then text, so typed
 * annotations always sit on top of an imported page without touching it.
 */
export class CanvasRenderer {
  readonly imageCache: ImageCache;

  private staticCtx: CanvasRenderingContext2D;
  private overlayCtx: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private viewport: Viewport = DEFAULT_VIEWPORT;
  private theme: CanvasTheme = canvasTheme(DEFAULT_BACKGROUND);

  private pages: ImageObject[] = [];
  private tables: TableObject[] = [];
  private strokes: StrokeObject[] = [];
  private texts: TextObject[] = [];
  private pathCache = new Map<string, Path2D>();

  private staticDirty = true;
  private overlayDirty = true;
  private rafId: number | null = null;
  private disposers: (() => void)[] = [];
  private viewportListeners = new Set<(vp: Viewport) => void>();
  private floatingToolbars = new Map<string, "above" | "below">();

  activeStroke: ActiveStroke | null = null;
  eraserCursor: EraserCursor | null = null;
  selectedId: string | null = null;
  dragPreview: { id: string; dx: number; dy: number; } | null = null;
  /** Local-only object selection (never persisted or synced). */
  selectedIds = new Set<string>();
  /** Uncommitted move/rotation of the selection while a gesture is running. */
  selectionPreview: SelectionPreview | null = null;
  /** Live angle readout shown while rotating, e.g. "45°". */
  angleLabel: string | null = null;
  /** Live width while a text box is being resized (not yet committed). */
  textResize: { id: string; width: number; } | null = null;
  /** Live column/row sizes while a table border is being dragged (not yet committed). */
  tableResize: {
    id: string;
    colWidths: number[];
    rowHeights: number[];
    axis: "col" | "row";
    index: number;
  } | null = null;
  /** Hovered column or row divider on the sole selected table (desktop). */
  hoveredTableResize: {
    id: string;
    axis: "col" | "row";
    index: number;
  } | null = null;
  /** The text box whose DOM editor is open; drawn by the overlay, not here. */
  editingTextId: string | null = null;
  /** The table cell currently selected at the cell level, if any. */
  selectedTableCell: { tableId: string; row: number; col: number; } | null =
    null;
  /** The table cell whose DOM editor is open, if any. */
  editingTableCell: { tableId: string; row: number; col: number; } | null =
    null;
  /** Temporary lasso outline in world space while the user drags. */
  lassoPath: XY[] | null = null;
  /** Active interactive crop session for an image or PDF page, if any. */
  cropSession: CropSession | null = null;
  /** Pages whose asset is still being rasterised (for placeholder text). */
  pendingAssets = new Set<string>();

  constructor(
    private readonly staticCanvas: HTMLCanvasElement,
    private readonly overlayCanvas: HTMLCanvasElement,
    private readonly doc: CanvasDocument,
  ) {
    this.staticCtx = staticCanvas.getContext("2d", { alpha: false })!;
    this.overlayCtx = overlayCanvas.getContext("2d")!;
    this.imageCache = new ImageCache(() => this.invalidateStatic());
    this.rebuildLists();
    this.disposers.push(
      doc.onChange((changes) => {
        const dirtyTypes = new Set<CanvasObject["type"]>();
        for (const c of changes) {
          if (c.kind !== "add") this.pathCache.delete(c.id);
          const obj = doc.get(c.id);
          if (obj) {
            dirtyTypes.add(obj.type);
          } else {
            // Removed object: mark whichever cached list still holds it.
            if (this.strokes.some((o) => o.id === c.id)) {
              dirtyTypes.add("stroke");
            } else if (this.texts.some((o) => o.id === c.id)) {
              dirtyTypes.add("text");
            } else if (this.pages.some((o) => o.id === c.id)) {
              dirtyTypes.add("image");
            } else if (this.tables.some((o) => o.id === c.id)) {
              dirtyTypes.add("table");
            }
          }
        }
        this.rebuildLists(dirtyTypes);
        this.invalidateStatic();
      }),
      // Web fonts finishing their load changes every text metric.
      onTextMeasurementsInvalidated(() => this.invalidateStatic()),
    );
  }

  // ---- public API ----------------------------------------------------

  resize(cssWidth: number, cssHeight: number, dpr: number) {
    this.width = cssWidth;
    this.height = cssHeight;
    this.dpr = dpr;
    for (const c of [this.staticCanvas, this.overlayCanvas]) {
      c.width = Math.max(1, Math.round(cssWidth * dpr));
      c.height = Math.max(1, Math.round(cssHeight * dpr));
      c.style.width = `${cssWidth}px`;
      c.style.height = `${cssHeight}px`;
    }
    this.invalidateStatic();
    this.invalidateOverlay();
  }

  getViewport(): Viewport {
    return this.viewport;
  }

  setViewport(vp: Viewport) {
    this.viewport = vp;
    for (const l of this.viewportListeners) l(vp);
    this.invalidateStatic();
    this.invalidateOverlay();
  }

  /**
   * Notified on every viewport change, including mid-pinch. The inline text
   * editor uses this to keep its DOM overlay glued to its world-space box.
   */
  onViewportChanged(fn: (vp: Viewport) => void): () => void {
    this.viewportListeners.add(fn);
    return () => this.viewportListeners.delete(fn);
  }

  /** Presentation only: no document object is touched or rewritten. */
  setTheme(theme: CanvasTheme) {
    this.theme = theme;
    this.invalidateStatic();
    this.invalidateOverlay();
  }

  getSize() {
    return { width: this.width, height: this.height };
  }

  invalidateStatic() {
    this.staticDirty = true;
    this.schedule();
  }

  invalidateOverlay() {
    this.overlayDirty = true;
    this.schedule();
  }

  /** Called when a page image has just been written to storage. */
  assetReady(assetId: string) {
    this.pendingAssets.delete(assetId);
    this.imageCache.invalidate(assetId);
    this.invalidateStatic();
  }

  /**
   * Top-most page under a world point, if any. Rotation is accounted for: the
   * point is taken back into the page's own frame before the rectangle test.
   */
  hitTestPage(p: { x: number; y: number; }): ImageObject | undefined {
    for (let i = this.pages.length - 1; i >= 0; i--) {
      if (rectContains(this.pages[i], p)) return this.pages[i];
    }
    return undefined;
  }

  /**
   * Top-most text box under a world point. Hit testing uses the whole box, not
   * the glyphs, so clicking any blank part of a text box selects it, and it
   * follows the box's rotation.
   */
  hitTestText(
    p: { x: number; y: number; },
    padWorld = 0,
  ): TextObject | undefined {
    for (let i = this.texts.length - 1; i >= 0; i--) {
      if (rectContains(this.effectiveText(this.texts[i]), p, padWorld)) {
        return this.texts[i];
      }
    }
    return undefined;
  }

  /** Return the URL under world point `p` in the topmost text box, if any. */
  hitTestLink(p: { x: number; y: number; }): string | null {
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.effectiveText(this.texts[i]);
      if (!rectContains(t, p)) continue;
      const spans = measureTextLinks(t);
      if (spans.length === 0) continue;
      const angle = t.rotation ?? 0;
      const local = angle === 0 ? p : rotatePoint(p, objectCenter(t), -angle);
      const rx = local.x - t.x;
      const ry = local.y - t.y;
      for (const span of spans) {
        if (
          rx >= span.x && rx <= span.x + span.width
          && ry >= span.y && ry <= span.y + span.height
        ) {
          return span.url;
        }
      }
    }
    return null;
  }

  /** Top-most table under a world point, if any. */
  hitTestTable(p: { x: number; y: number; }): TableObject | undefined {
    for (let i = this.tables.length - 1; i >= 0; i--) {
      if (rectContains(this.effectiveTable(this.tables[i]), p)) {
        return this.tables[i];
      }
    }
    return undefined;
  }

  getStrokes(): StrokeObject[] {
    return this.strokes;
  }

  /** Strokes whose bounds intersect the given world rectangle (candidate query). */
  getStrokesInBounds(b: Bounds): StrokeObject[] {
    return this.strokes.filter((s) => boundsIntersect(s.bounds, b));
  }

  getTextsInBounds(b: Bounds): TextObject[] {
    return this.texts.filter((t) => boundsIntersect(transformedBounds(t), b));
  }

  getTablesInBounds(b: Bounds): TableObject[] {
    return this.tables.filter((t) => boundsIntersect(transformedBounds(t), b));
  }

  getPagesInBounds(b: Bounds): ImageObject[] {
    return this.pages.filter((p) => boundsIntersect(transformedBounds(p), b));
  }

  /** The text object as it currently looks, including an uncommitted resize. */
  effectiveText(t: TextObject): TextObject {
    return this.textResize && this.textResize.id === t.id
      ? { ...t, width: this.textResize.width }
      : t;
  }

  /** The table object as it currently looks, including an uncommitted resize. */
  effectiveTable(t: TableObject): TableObject {
    return this.tableResize && this.tableResize.id === t.id
      ? {
        ...t,
        colWidths: this.tableResize.colWidths,
        rowHeights: this.tableResize.rowHeights,
      }
      : t;
  }

  /** Every selected object, in document order. */
  getSelectedObjects(): (
    | StrokeObject
    | TextObject
    | ImageObject
    | TableObject
  )[] {
    if (this.selectedIds.size === 0) return [];
    const out: (StrokeObject | TextObject | ImageObject | TableObject)[] = [];
    for (const p of this.pages) if (this.selectedIds.has(p.id)) out.push(p);
    for (const tb of this.tables) {
      if (this.selectedIds.has(tb.id)) out.push(this.effectiveTable(tb));
    }
    for (const s of this.strokes) if (this.selectedIds.has(s.id)) out.push(s);
    for (const t of this.texts) {
      if (this.selectedIds.has(t.id)) out.push(this.effectiveText(t));
    }
    return out;
  }

  /**
   * Selection bounds *before* the live preview transform. This is the frame
   * the dashed outline and the handles are laid out in; the preview transform
   * is then applied to the whole lot, so the chrome turns with the content.
   */
  selectionBaseBounds(): Bounds | null {
    return unionBounds(this.getSelectedObjects().map(transformedBounds));
  }

  /** Map a world point through the live selection preview. */
  previewPoint(p: XY): XY {
    const pv = this.selectionPreview;
    if (!pv) return p;
    const rotated = pv.angle === 0 ? p : rotatePoint(p, pv.pivot, pv.angle);
    return { x: rotated.x + pv.dx, y: rotated.y + pv.dy };
  }

  /**
   * Axis-aligned world bounds of the selection as it currently appears,
   * preview included. Used to decide whether a press lands "on" the selection.
   */
  getSelectionBounds(): Bounds | null {
    const b = this.selectionBaseBounds();
    if (!b) return null;
    if (!this.selectionPreview) return b;
    return pointsBounds(
      [
        { x: b.minX, y: b.minY },
        { x: b.maxX, y: b.minY },
        { x: b.maxX, y: b.maxY },
        { x: b.minX, y: b.maxY },
      ].map((p) => this.previewPoint(p)),
    );
  }

  /** Centre the selection rotates about: the middle of its own bounds. */
  selectionPivot(): XY | null {
    const b = this.selectionBaseBounds();
    return b ? boundsCenter(b) : null;
  }

  /**
   * Track where contextual floating toolbars (e.g. text/table toolbars) are
   * currently anchored so the rotation grip can flip to the bottom instead of
   * being overshadowed by an above-placed toolbar.
   */
  setFloatingToolbarPlacement(
    source: string,
    placement: "above" | "below" | null,
  ) {
    const prevSide = this.rotationHandleSide();
    if (placement === null) this.floatingToolbars.delete(source);
    else this.floatingToolbars.set(source, placement);
    if (this.rotationHandleSide() !== prevSide) {
      this.invalidateStatic();
    }
  }

  /** Which side of the selection the rotation grip should appear on. */
  rotationHandleSide(): "top" | "bottom" {
    for (const placement of this.floatingToolbars.values()) {
      if (placement === "above") return "bottom";
    }
    return "top";
  }

  /**
   * World-space centre of the rotation grip, which floats above the selection
   * (or below when an above-anchored floating toolbar would overshadow it).
   * One grip for the whole selection, never one per object.
   */
  rotationHandle(): { x: number; y: number; radius: number; } | null {
    const b = this.selectionBaseBounds();
    if (!b || this.editingTextId) return null;
    const offset = ROTATE_HANDLE_OFFSET_PX / this.viewport.scale;
    const y = this.rotationHandleSide() === "bottom"
      ? b.maxY + offset
      : b.minY - offset;
    const p = this.previewPoint({
      x: (b.minX + b.maxX) / 2,
      y,
    });
    return { x: p.x, y: p.y, radius: ROTATE_HANDLE_PX / this.viewport.scale };
  }

  /**
   * The single selected text box, if the selection is exactly one text box.
   * Only then is a width grip shown: resizing many boxes at once is out of
   * scope for this milestone.
   */
  soleSelectedText(): TextObject | undefined {
    if (this.selectedIds.size !== 1) return undefined;
    const id = this.selectedIds.values().next().value as string;
    return this.texts.find((t) => t.id === id);
  }

  /** The single selected table, if the selection is exactly one table. */
  soleSelectedTable(): TableObject | undefined {
    if (this.selectedIds.size !== 1) return undefined;
    const id = this.selectedIds.values().next().value as string;
    return this.tables.find((t) => t.id === id);
  }

  /** World-space centre of the width grip, or null when none is shown. */
  textResizeHandle(): { x: number; y: number; radius: number; } | null {
    const raw = this.soleSelectedText();
    if (!raw || this.editingTextId === raw.id) return null;
    const t = this.effectiveText(raw);
    const b = textBounds(t);
    // Just outside the box, so the grip never sits on top of the last glyph.
    const offset = (TEXT_HANDLE_PX * 0.9) / this.viewport.scale;
    // The grip lives in the box's own frame, so it turns with a rotated box.
    const local = rotatePoint(
      { x: b.maxX + offset, y: (b.minY + b.maxY) / 2 },
      boundsCenter(b),
      rotationOf(t),
    );
    const p = this.previewPoint(local);
    return { x: p.x, y: p.y, radius: TEXT_HANDLE_PX / this.viewport.scale };
  }

  destroy() {
    for (const d of this.disposers) d();
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.overlayCanvas.style.mixBlendMode = "";
    this.imageCache.clear();
    this.pathCache.clear();
  }

  // ---- internals -----------------------------------------------------

  private rebuildLists(dirtyTypes?: Set<CanvasObject["type"]>) {
    const rebuildPages = !dirtyTypes || dirtyTypes.has("image");
    const rebuildTables = !dirtyTypes || dirtyTypes.has("table");
    const rebuildStrokes = !dirtyTypes || dirtyTypes.has("stroke");
    const rebuildTexts = !dirtyTypes || dirtyTypes.has("text");

    const pages: ImageObject[] | null = rebuildPages ? [] : null;
    const tables: TableObject[] | null = rebuildTables ? [] : null;
    const strokes: StrokeObject[] | null = rebuildStrokes ? [] : null;
    const texts: TextObject[] | null = rebuildTexts ? [] : null;

    for (const o of this.doc.getAll()) {
      if (o.type === "image" && pages) pages.push(o);
      else if (o.type === "table" && tables) tables.push(o);
      else if (o.type === "stroke" && strokes) strokes.push(o);
      else if (o.type === "text" && texts) texts.push(o);
    }
    if (pages) {
      // Pages from one import share a timestamp; keep them in page order.
      pages.sort(
        (a, b) =>
          a.createdAt - b.createdAt
          || (a.pageNumber ?? 0) - (b.pageNumber ?? 0),
      );
      this.pages = pages;
    }
    if (tables) {
      tables.sort((a, b) => a.createdAt - b.createdAt);
      this.tables = tables;
    }
    if (strokes) {
      strokes.sort((a, b) => a.createdAt - b.createdAt);
      this.strokes = strokes;
    }
    if (texts) {
      texts.sort((a, b) => a.createdAt - b.createdAt);
      this.texts = texts;
    }
  }

  private schedule() {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      if (this.staticDirty) this.renderStatic();
      if (this.overlayDirty) this.renderOverlay();
    });
  }

  private applyWorldTransform(ctx: CanvasRenderingContext2D) {
    const { scale, x, y } = this.viewport;
    ctx.setTransform(
      this.dpr * scale,
      0,
      0,
      this.dpr * scale,
      this.dpr * x,
      this.dpr * y,
    );
  }

  private renderStatic() {
    this.staticDirty = false;
    const ctx = this.staticCtx;
    const { width, height, dpr, viewport, theme } = this;
    if (width === 0 || height === 0) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, width * dpr, height * dpr);

    const visible = visibleWorldBounds(viewport, width, height, OVERSCAN_PX);
    this.applyWorldTransform(ctx);

    const hasSelection = this.selectedIds.size > 0;
    // A selected object is drawn inside the live preview transform, but stays
    // in its own layer: selecting a page never lifts it above the ink on it.
    const inPreview = (id: string, draw: () => void) => {
      if (!hasSelection || !this.selectedIds.has(id)) {
        draw();
        return;
      }
      ctx.save();
      this.applyPreviewTransform(ctx);
      draw();
      ctx.restore();
    };

    // Layer 10: PDF pages
    this.imageCache.beginPass();
    for (const page of this.pages) {
      if (this.cropSession && this.cropSession.id === page.id) {
        const f = this.cropSession.fullRect;
        this.withRotation(
          ctx,
          this.cropSession.rotation,
          this.cropSession.pivot,
          () =>
            this.drawPageUpright(ctx, { ...page, crop: undefined }, {
              minX: f.x,
              minY: f.y,
              maxX: f.x + f.width,
              maxY: f.y + f.height,
            }),
        );
        continue;
      }
      const selected = hasSelection && this.selectedIds.has(page.id);
      if (!selected && !boundsIntersect(transformedBounds(page), visible)) {
        continue;
      }
      inPreview(
        page.id,
        () => this.drawPage(ctx, page, pageBounds(page, this.dragPreview)),
      );
    }

    // Layer 15: tables (above PDF pages, below ink so handwriting/highlighter
    // can annotate on top of table cells)
    for (const table of this.tables) {
      const selected = hasSelection && this.selectedIds.has(table.id);
      const t = this.effectiveTable(table);
      if (!selected && !boundsIntersect(transformedBounds(t), visible)) {
        continue;
      }
      inPreview(table.id, () => this.drawTable(ctx, t));
    }

    // Layer 20: strokes
    for (const stroke of this.strokes) {
      const selected = hasSelection && this.selectedIds.has(stroke.id);
      if (!selected && !boundsIntersect(stroke.bounds, visible)) continue;
      inPreview(stroke.id, () => this.drawStroke(ctx, stroke, selected));
    }

    // Layer 30: text boxes, above ink so typed notes read over handwriting
    for (const text of this.texts) {
      if (text.id === this.editingTextId) continue; // the DOM editor draws it
      const selected = hasSelection && this.selectedIds.has(text.id);
      const t = this.effectiveText(text);
      if (!selected && !boundsIntersect(transformedBounds(t), visible)) {
        continue;
      }
      inPreview(text.id, () => this.drawText(ctx, t));
    }

    // Layer 100: selection affordances
    if (this.cropSession) {
      this.drawCropOverlay(ctx, this.cropSession);
    } else {
      if (hasSelection) this.drawSelectionChrome(ctx);
      if (this.selectedId) {
        const page = this.pages.find((p) => p.id === this.selectedId);
        if (page) {
          const b = pageBounds(page, this.dragPreview);
          this.withRotation(ctx, page.rotation ?? 0, boundsCenter(b), () => {
            ctx.strokeStyle = theme.accent;
            ctx.lineWidth = 2 / viewport.scale;
            ctx.strokeRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
          });
        }
      }
    }
  }

  /** Apply the uncommitted selection move/rotation to the current context. */
  private applyPreviewTransform(ctx: CanvasRenderingContext2D) {
    const pv = this.selectionPreview;
    if (!pv) return;
    ctx.translate(pv.dx, pv.dy);
    if (pv.angle !== 0) {
      ctx.translate(pv.pivot.x, pv.pivot.y);
      ctx.rotate(pv.angle);
      ctx.translate(-pv.pivot.x, -pv.pivot.y);
    }
  }

  private drawSelectionChrome(ctx: CanvasRenderingContext2D) {
    const { theme, viewport } = this;
    const sb = this.selectionBaseBounds();
    if (!sb) return;
    const pad = 6 / viewport.scale;
    ctx.save();
    // The outline lives in the same preview transform as the content, so a
    // rotating selection turns inside its box instead of wobbling in an
    // axis-aligned one.
    this.applyPreviewTransform(ctx);
    ctx.setLineDash([6 / viewport.scale, 4 / viewport.scale]);
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 1.5 / viewport.scale;
    ctx.strokeRect(
      sb.minX - pad,
      sb.minY - pad,
      sb.maxX - sb.minX + pad * 2,
      sb.maxY - sb.minY + pad * 2,
    );
    ctx.setLineDash([]);
    // Stem joining the rotation grip to the top (or bottom) of the selection.
    if (!this.editingTextId) {
      const stemX = (sb.minX + sb.maxX) / 2;
      const offset = ROTATE_HANDLE_OFFSET_PX / viewport.scale;
      const bottom = this.rotationHandleSide() === "bottom";
      ctx.beginPath();
      ctx.moveTo(stemX, bottom ? sb.maxY + pad : sb.minY - pad);
      ctx.lineTo(stemX, bottom ? sb.maxY + offset : sb.minY - offset);
      ctx.stroke();
    }
    ctx.restore();

    const rotate = this.rotationHandle();
    if (rotate) {
      // Drawn at a constant screen size, upright, so it stays grabbable at any
      // zoom and never turns into an unreadable smear mid-rotation.
      const r = ROTATE_HANDLE_PX / 2.4 / viewport.scale;
      ctx.beginPath();
      ctx.arc(rotate.x, rotate.y, r, 0, Math.PI * 2);
      ctx.fillStyle = theme.handleFill;
      ctx.fill();
      ctx.strokeStyle = theme.handleStroke;
      ctx.lineWidth = 1.5 / viewport.scale;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(rotate.x, rotate.y, r * 0.5, Math.PI * 0.6, Math.PI * 2.1);
      ctx.stroke();
    }

    const handle = this.textResizeHandle();
    if (handle) {
      const r = TEXT_HANDLE_PX / 2 / viewport.scale;
      ctx.beginPath();
      ctx.roundRect(handle.x - r, handle.y - r * 1.6, r * 2, r * 3.2, r * 0.6);
      ctx.fillStyle = theme.handleFill;
      ctx.fill();
      ctx.strokeStyle = theme.handleStroke;
      ctx.lineWidth = 1.5 / viewport.scale;
      ctx.stroke();
    }
  }

  private drawCropOverlay(
    ctx: CanvasRenderingContext2D,
    session: CropSession,
  ) {
    const { scale } = this.viewport;
    const { theme } = this;
    const { fullRect: f, cropRect: c } = session;
    this.withRotation(ctx, session.rotation, session.pivot, () => {
      // Dim the cropped-out region of the full image.
      ctx.save();
      ctx.beginPath();
      ctx.rect(f.x, f.y, f.width, f.height);
      ctx.rect(c.x, c.y, c.width, c.height);
      ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
      ctx.fill("evenodd");
      ctx.restore();

      // Subtle rule-of-thirds guides inside the crop box.
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
      ctx.lineWidth = 1 / scale;
      ctx.beginPath();
      for (const frac of [1 / 3, 2 / 3]) {
        const gx = c.x + c.width * frac;
        ctx.moveTo(gx, c.y);
        ctx.lineTo(gx, c.y + c.height);
        const gy = c.y + c.height * frac;
        ctx.moveTo(c.x, gy);
        ctx.lineTo(c.x + c.width, gy);
      }
      ctx.stroke();

      // Crisp crop border.
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = 2 / scale;
      ctx.strokeRect(c.x, c.y, c.width, c.height);

      // 8 handles: 4 corners + 4 edge midpoints.
      const cornerSize = 10 / scale;
      const edgeLen = 16 / scale;
      const edgeThick = 5 / scale;
      const mx = c.x + c.width / 2;
      const my = c.y + c.height / 2;
      const rx = c.x + c.width;
      const by = c.y + c.height;

      const drawHandleRect = (
        hx: number,
        hy: number,
        hw: number,
        hh: number,
      ) => {
        ctx.beginPath();
        ctx.roundRect(hx - hw / 2, hy - hh / 2, hw, hh, 2 / scale);
        ctx.fillStyle = theme.handleFill;
        ctx.fill();
        ctx.strokeStyle = theme.handleStroke;
        ctx.lineWidth = 1.5 / scale;
        ctx.stroke();
      };

      // Corner handles
      drawHandleRect(c.x, c.y, cornerSize, cornerSize);
      drawHandleRect(rx, c.y, cornerSize, cornerSize);
      drawHandleRect(rx, by, cornerSize, cornerSize);
      drawHandleRect(c.x, by, cornerSize, cornerSize);

      // Edge midpoint handles (only if edge is long enough to avoid overlap)
      if (c.width > cornerSize * 3) {
        drawHandleRect(mx, c.y, Math.min(edgeLen, c.width * 0.4), edgeThick);
        drawHandleRect(mx, by, Math.min(edgeLen, c.width * 0.4), edgeThick);
      }
      if (c.height > cornerSize * 3) {
        drawHandleRect(c.x, my, edgeThick, Math.min(edgeLen, c.height * 0.4));
        drawHandleRect(rx, my, edgeThick, Math.min(edgeLen, c.height * 0.4));
      }
      ctx.restore();
    });
  }

  /**
   * Draw a rotated object's contents in its own upright frame.
   *
   * The bitmap and the glyphs are never re-rendered or re-rasterised: the
   * canvas is turned around the object's centre and the object is drawn
   * exactly as it always was.
   */
  private withRotation(
    ctx: CanvasRenderingContext2D,
    angle: number,
    centre: XY,
    draw: () => void,
  ) {
    if (angle === 0) {
      draw();
      return;
    }
    ctx.save();
    ctx.translate(centre.x, centre.y);
    ctx.rotate(angle);
    ctx.translate(-centre.x, -centre.y);
    draw();
    ctx.restore();
  }

  private drawPage(
    ctx: CanvasRenderingContext2D,
    page: ImageObject,
    b: Bounds,
  ) {
    this.withRotation(
      ctx,
      page.rotation ?? 0,
      boundsCenter(b),
      () => this.drawPageUpright(ctx, page, b),
    );
  }

  private drawPageUpright(
    ctx: CanvasRenderingContext2D,
    page: ImageObject,
    b: Bounds,
  ) {
    const { scale } = this.viewport;
    const { theme } = this;
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    const off = 3 / scale;
    // Cheap paper shadow (real shadowBlur is too slow for hundreds of pages).
    ctx.fillStyle = theme.pageShadow;
    ctx.fillRect(b.minX + off, b.minY + off, w, h);
    ctx.fillStyle = theme.pageFill;
    ctx.fillRect(b.minX, b.minY, w, h);

    const bitmap = this.imageCache.get(page.assetId);
    if (bitmap) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = scale < 1 ? "high" : "medium";
      // Imported pages are drawn exactly as rasterised: never inverted or
      // recoloured, in either theme.
      const crop = page.crop;
      if (crop) {
        ctx.drawImage(
          bitmap,
          crop.x * bitmap.width,
          crop.y * bitmap.height,
          crop.width * bitmap.width,
          crop.height * bitmap.height,
          b.minX,
          b.minY,
          w,
          h,
        );
      } else {
        ctx.drawImage(bitmap, b.minX, b.minY, w, h);
      }
    } else {
      const pending = this.pendingAssets.has(page.assetId)
        || !this.imageCache.isMissing(page.assetId);
      ctx.fillStyle = theme.pagePlaceholderText;
      ctx.font = `${Math.max(12, 16 / scale)}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        pending ? "Rendering..." : "Image unavailable",
        b.minX + w / 2,
        b.minY + h / 2,
      );
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
    }

    ctx.strokeStyle = theme.pageBorder;
    ctx.lineWidth = 1 / scale;
    ctx.strokeRect(b.minX, b.minY, w, h);
  }

  private fillStrokePath(
    ctx: CanvasRenderingContext2D,
    path: Path2D,
    tool: PenTool,
    color: string,
    useCanvasMultiply: boolean,
  ) {
    ctx.fillStyle = tool === "pencil" ? pencilFill(ctx, color) : color;
    ctx.globalAlpha = strokeAlpha(tool);
    // Multiply keeps text and PDF content under the highlight readable.
    if (useCanvasMultiply && tool === "highlighter") {
      ctx.globalCompositeOperation = "multiply";
    }
    ctx.fill(path);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  }

  private drawStroke(
    ctx: CanvasRenderingContext2D,
    stroke: StrokeObject,
    selected: boolean,
  ) {
    let path = this.pathCache.get(stroke.id);
    if (!path) {
      const pts = unpackPoints(stroke.points);
      path = outlineToPath(strokeOutline(pts, stroke.tool, stroke.width));
      this.pathCache.set(stroke.id, path);
    }
    if (selected) {
      // Subtle halo so selected ink stays readable.
      ctx.strokeStyle = this.theme.selectionHalo;
      ctx.lineWidth = 5 / this.viewport.scale;
      ctx.lineJoin = "round";
      ctx.stroke(path);
    }
    this.fillStrokePath(ctx, path, stroke.tool, stroke.color, true);
  }

  private drawTable(ctx: CanvasRenderingContext2D, table: TableObject) {
    const w = tableWidth(table);
    const h = tableHeight(table);
    this.withRotation(ctx, table.rotation ?? 0, objectCenter(table), () => {
      ctx.save();

      // Body background
      if (table.backgroundColor && table.backgroundColor !== "transparent") {
        ctx.fillStyle = table.backgroundColor;
        ctx.fillRect(table.x, table.y, w, h);
      }

      // Header row shading
      if (table.headerRow && table.rows > 0) {
        const hh = table.rowHeights[0] ?? 44;
        ctx.fillStyle = table.headerBackground ?? "rgba(128, 128, 128, 0.14)";
        ctx.fillRect(table.x, table.y, w, hh);
      }

      // Per-cell background fills
      if (table.cellStyles) {
        let fy = table.y;
        for (let r = 0; r < table.rows; r++) {
          const rh = table.rowHeights[r] ?? 44;
          let fx = table.x;
          for (let c = 0; c < table.cols; c++) {
            const cw = table.colWidths[c] ?? 140;
            const bg = getCellStyle(table, r, c)?.backgroundColor;
            if (bg && bg !== "transparent") {
              ctx.fillStyle = bg;
              ctx.fillRect(fx, fy, cw, rh);
            }
            fx += cw;
          }
          fy += rh;
        }
      }

      // Grid lines and outer border
      ctx.strokeStyle = table.borderColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.rect(table.x, table.y, w, h);

      let accX = table.x;
      for (let c = 0; c < table.cols - 1; c++) {
        accX += table.colWidths[c] ?? 140;
        ctx.moveTo(accX, table.y);
        ctx.lineTo(accX, table.y + h);
      }
      let accY = table.y;
      for (let r = 0; r < table.rows - 1; r++) {
        accY += table.rowHeights[r] ?? 44;
        ctx.moveTo(table.x, accY);
        ctx.lineTo(table.x + w, accY);
      }
      ctx.stroke();

      // Stronger divider below header row
      if (table.headerRow && table.rows > 1) {
        const headerY = table.y + (table.rowHeights[0] ?? 44);
        ctx.beginPath();
        ctx.lineWidth = 2;
        ctx.moveTo(table.x, headerY);
        ctx.lineTo(table.x + w, headerY);
        ctx.stroke();
      }

      // Cell text
      const editing = this.editingTableCell?.tableId === table.id
        ? this.editingTableCell
        : null;
      const selectedCell = this.selectedTableCell?.tableId === table.id
        ? this.selectedTableCell
        : null;

      let cy = table.y;
      for (let r = 0; r < table.rows; r++) {
        const rh = table.rowHeights[r] ?? 44;
        let cx = table.x;
        for (let c = 0; c < table.cols; c++) {
          const cw = table.colWidths[c] ?? 140;
          const isEditingCell = editing !== null
            && editing.row === r
            && editing.col === c;
          const isSelectedCell = selectedCell !== null
            && selectedCell.row === r
            && selectedCell.col === c;

          // Visual highlight for a selected cell (level 2) when not editing
          if (isSelectedCell && !isEditingCell) {
            ctx.save();
            ctx.fillStyle = this.theme.selectionFill;
            ctx.fillRect(cx, cy, cw, rh);
            ctx.strokeStyle = this.theme.accent;
            ctx.lineWidth = Math.max(1.5, 2 / this.viewport.scale);
            ctx.strokeRect(cx + 0.75, cy + 0.75, cw - 1.5, rh - 1.5);
            ctx.restore();
          }

          const text = table.cells[cellIndex(table.cols, r, c)] ?? "";
          if (!isEditingCell && text !== "") {
            const style = getCellStyle(table, r, c);
            const cellFontFamily = style?.fontFamily ?? table.fontFamily;
            const cellFontSize = style?.fontSize ?? table.fontSize;
            const cellColor = style?.color ?? table.color;
            const cellAlign = style?.textAlign ?? "left";
            const isHeader = Boolean(table.headerRow && r === 0);

            ctx.save();
            ctx.beginPath();
            ctx.rect(cx + 2, cy + 2, Math.max(0, cw - 4), Math.max(0, rh - 4));
            ctx.clip();
            ctx.fillStyle = cellColor;
            ctx.textBaseline = "middle";
            const lines = text.split("\n");
            const effectiveLineFontSize = style?.runs && style.runs.length > 0
              ? Math.max(
                cellFontSize,
                ...style.runs.map((run) => run.fontSize ?? cellFontSize),
              )
              : cellFontSize;
            const effectiveLineHeight = effectiveLineFontSize * 1.3;
            const totalTextH = lines.length * effectiveLineHeight;
            const startY = cy + Math.max(
              TABLE_CELL_PAD_Y + effectiveLineHeight / 2,
              (rh - totalTextH) / 2 + effectiveLineHeight / 2,
            );

            if (style?.runs && style.runs.length > 0) {
              ctx.textAlign = "left";
              const offsets = mapLineOffsets(text, lines);
              for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                if (line === "") continue;
                const slices = sliceRuns(style.runs, offsets[i], line.length);
                const widths = slices.map((run) => {
                  ctx.font = canvasFont(
                    run.fontFamily ?? cellFontFamily,
                    run.fontSize ?? cellFontSize,
                    {
                      bold: run.bold || isHeader,
                      italic: run.italic,
                    },
                  );
                  return ctx.measureText(run.text).width;
                });
                const actualWidth = widths.reduce((sum, v) => sum + v, 0);
                let cursorX = cx + TABLE_CELL_PAD_X;
                if (cellAlign === "center") {
                  cursorX = cx
                    + Math.max(TABLE_CELL_PAD_X, (cw - actualWidth) / 2);
                } else if (cellAlign === "right") {
                  cursorX = cx + Math.max(
                    TABLE_CELL_PAD_X,
                    cw - TABLE_CELL_PAD_X - actualWidth,
                  );
                }
                const lineY = startY + i * effectiveLineHeight;
                for (let j = 0; j < slices.length; j++) {
                  const run = slices[j];
                  const rw = widths[j];
                  const runFontSize = run.fontSize ?? cellFontSize;
                  const runColor = run.color ?? cellColor;
                  ctx.font = canvasFont(
                    run.fontFamily ?? cellFontFamily,
                    runFontSize,
                    {
                      bold: run.bold || isHeader,
                      italic: run.italic,
                    },
                  );
                  ctx.fillStyle = runColor;
                  ctx.fillText(run.text, cursorX, lineY);
                  if (run.underline) {
                    const uy = lineY + Math.max(1, runFontSize * 0.42);
                    ctx.strokeStyle = runColor;
                    ctx.lineWidth = Math.max(1, runFontSize * 0.06);
                    ctx.beginPath();
                    ctx.moveTo(cursorX, uy);
                    ctx.lineTo(cursorX + rw, uy);
                    ctx.stroke();
                  }
                  cursorX += rw;
                }
              }
            } else {
              const isBold = Boolean(style?.bold || isHeader);
              const isItalic = Boolean(style?.italic);
              ctx.font = canvasFont(cellFontFamily, cellFontSize, {
                bold: isBold,
                italic: isItalic,
              });
              ctx.textAlign = cellAlign;
              const textX = cellAlign === "center"
                ? cx + cw / 2
                : cellAlign === "right"
                ? cx + cw - TABLE_CELL_PAD_X
                : cx + TABLE_CELL_PAD_X;
              for (let i = 0; i < lines.length; i++) {
                const lineY = startY + i * effectiveLineHeight;
                ctx.fillText(lines[i], textX, lineY);
                if (style?.underline && lines[i] !== "") {
                  const lw = ctx.measureText(lines[i]).width;
                  const ux = cellAlign === "center"
                    ? textX - lw / 2
                    : cellAlign === "right"
                    ? textX - lw
                    : textX;
                  const uy = lineY + Math.max(1, cellFontSize * 0.42);
                  ctx.strokeStyle = cellColor;
                  ctx.lineWidth = Math.max(1, cellFontSize * 0.06);
                  ctx.beginPath();
                  ctx.moveTo(ux, uy);
                  ctx.lineTo(ux + lw, uy);
                  ctx.stroke();
                }
              }
            }
            ctx.restore();
          }
          cx += cw;
        }
        cy += rh;
      }

      // Highlight the hovered or actively-dragged column/row resize divider
      const guide = this.tableResize?.id === table.id
        ? this.tableResize
        : this.hoveredTableResize?.id === table.id
        ? this.hoveredTableResize
        : null;
      if (guide) {
        const invScale = 1 / this.viewport.scale;
        ctx.save();
        ctx.strokeStyle = this.theme.accent;
        ctx.fillStyle = this.theme.accent;
        ctx.lineWidth = Math.max(2, 2.5 * invScale);
        if (guide.axis === "col" && guide.index < table.cols) {
          let gx = table.x;
          for (let c = 0; c <= guide.index; c++) {
            gx += table.colWidths[c] ?? 140;
          }
          ctx.beginPath();
          ctx.moveTo(gx, table.y);
          ctx.lineTo(gx, table.y + h);
          ctx.stroke();

          const pillW = 4 * invScale;
          const pillH = Math.min(h * 0.5, 22 * invScale);
          ctx.beginPath();
          ctx.roundRect(
            gx - pillW / 2,
            table.y + (h - pillH) / 2,
            pillW,
            pillH,
            pillW / 2,
          );
          ctx.fill();
        } else if (guide.axis === "row" && guide.index < table.rows) {
          let gy = table.y;
          for (let r = 0; r <= guide.index; r++) {
            gy += table.rowHeights[r] ?? 44;
          }
          ctx.beginPath();
          ctx.moveTo(table.x, gy);
          ctx.lineTo(table.x + w, gy);
          ctx.stroke();

          const pillW = Math.min(w * 0.5, 22 * invScale);
          const pillH = 4 * invScale;
          ctx.beginPath();
          ctx.roundRect(
            table.x + (w - pillW) / 2,
            gy - pillH / 2,
            pillW,
            pillH,
            pillH / 2,
          );
          ctx.fill();
        }
        ctx.restore();
      }

      ctx.restore();
    });
  }

  /**
   * Text is drawn straight onto the canvas in world units, so it culls, zooms
   * and pans like every other object. Only the box being edited gets a DOM
   * editor, which keeps a board with hundreds of text objects cheap.
   */
  private drawText(ctx: CanvasRenderingContext2D, text: TextObject) {
    // Rotation turns the whole box: wrapping, font, size and alignment are
    // untouched, so a rotated box reads exactly as it did upright.
    this.withRotation(ctx, text.rotation ?? 0, objectCenter(text), () => {
      const layout = measureText(text);
      if (text.backgroundColor && text.backgroundColor !== "transparent") {
        ctx.save();
        ctx.fillStyle = text.backgroundColor;
        ctx.beginPath();
        if (typeof ctx.roundRect === "function") {
          ctx.roundRect(text.x, text.y, text.width, layout.height, 4);
        } else {
          ctx.rect(text.x, text.y, text.width, layout.height);
        }
        ctx.fill();
        ctx.restore();
      }
      ctx.save();
      ctx.fillStyle = text.color;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      const underlineThickness = Math.max(1, text.fontSize * 0.06);
      const underlineOffset = Math.max(1, text.fontSize * 0.1);
      if (text.runs && text.runs.length > 0) {
        const offsets = mapLineOffsets(
          text.text,
          layout.lines.map((l) => l.text),
        );
        for (let i = 0; i < layout.lines.length; i++) {
          const line = layout.lines[i];
          if (line.text === "") continue;
          const slices = sliceRuns(text.runs, offsets[i], line.text.length);
          const widths = slices.map((run) => {
            ctx.font = canvasFont(text.fontFamily, text.fontSize, run);
            return ctx.measureText(run.text).width;
          });
          const actualWidth = widths.reduce((sum, w) => sum + w, 0);
          let cursorX = text.x + line.x;
          if (text.textAlign === "center") {
            cursorX = text.x + Math.max(0, (text.width - actualWidth) / 2);
          } else if (text.textAlign === "right") {
            cursorX = text.x + Math.max(0, text.width - actualWidth);
          }
          for (let j = 0; j < slices.length; j++) {
            const run = slices[j];
            const w = widths[j];
            ctx.font = canvasFont(text.fontFamily, text.fontSize, run);
            ctx.fillText(run.text, cursorX, text.y + line.baseline);
            if (run.underline) {
              const uy = text.y + line.baseline + underlineOffset;
              ctx.strokeStyle = text.color;
              ctx.lineWidth = underlineThickness;
              ctx.beginPath();
              ctx.moveTo(cursorX, uy);
              ctx.lineTo(cursorX + w, uy);
              ctx.stroke();
            }
            cursorX += w;
          }
        }
      } else {
        ctx.font = canvasFont(text.fontFamily, text.fontSize);
        for (const line of layout.lines) {
          if (line.text !== "") {
            ctx.fillText(line.text, text.x + line.x, text.y + line.baseline);
          }
        }
      }
      const links = measureTextLinks(text);
      if (links.length > 0) {
        ctx.strokeStyle = text.color;
        ctx.lineWidth = underlineThickness;
        for (const span of links) {
          const y = text.y + span.baseline + underlineOffset;
          ctx.beginPath();
          ctx.moveTo(text.x + span.x, y);
          ctx.lineTo(text.x + span.x + span.width, y);
          ctx.stroke();
        }
      }
      ctx.restore();
    });
  }

  private renderOverlay() {
    this.overlayDirty = false;
    const ctx = this.overlayCtx;
    const { width, height, dpr, viewport, theme } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width * dpr, height * dpr);
    this.applyWorldTransform(ctx);

    const isLiveHighlighter = this.activeStroke?.tool === "highlighter"
      && this.activeStroke.points.length > 0;
    // The overlay canvas is transparent, so Canvas2D "multiply" inside it
    // would only blend against transparent pixels and wash out dark content
    // underneath until pointerup. CSS mix-blend-mode: multiply composites the
    // live highlighter against staticCanvas with the exact same formula as
    // committed highlighter strokes.
    this.overlayCanvas.style.mixBlendMode = isLiveHighlighter ? "multiply" : "";

    if (this.activeStroke && this.activeStroke.points.length > 0) {
      const s = this.activeStroke;
      const outline = strokeOutline(s.points, s.tool, s.width, s.hasPressure);
      this.fillStrokePath(
        ctx,
        outlineToPath(outline),
        s.tool,
        s.color,
        false,
      );
    }

    if (this.lassoPath && this.lassoPath.length > 1) {
      ctx.beginPath();
      ctx.moveTo(this.lassoPath[0].x, this.lassoPath[0].y);
      for (let i = 1; i < this.lassoPath.length; i++) {
        ctx.lineTo(this.lassoPath[i].x, this.lassoPath[i].y);
      }
      ctx.closePath();
      ctx.fillStyle = theme.selectionFill;
      ctx.fill();
      ctx.setLineDash([5 / viewport.scale, 4 / viewport.scale]);
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = 1.5 / viewport.scale;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (this.angleLabel) {
      // Drawn in screen space so the readout stays upright and legible at any
      // zoom while the selection underneath it turns.
      const pivot = this.selectionPivot();
      if (pivot) {
        const p = this.previewPoint(pivot);
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const sx = p.x * viewport.scale + viewport.x;
        const sy = p.y * viewport.scale + viewport.y;
        ctx.font = "600 12px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const w = ctx.measureText(this.angleLabel).width + 14;
        ctx.beginPath();
        ctx.roundRect(sx - w / 2, sy - 12, w, 24, 6);
        ctx.fillStyle = theme.handleFill;
        ctx.fill();
        ctx.strokeStyle = theme.handleStroke;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = theme.accent;
        ctx.fillText(this.angleLabel, sx, sy);
        ctx.restore();
        this.applyWorldTransform(ctx);
      }
    }

    if (this.eraserCursor) {
      const c = this.eraserCursor;
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.radius, 0, Math.PI * 2);
      ctx.fillStyle = theme.eraserFill;
      ctx.fill();
      ctx.strokeStyle = theme.eraserStroke;
      ctx.lineWidth = 1.5 / viewport.scale;
      ctx.stroke();
    }
  }
}

function pageBounds(
  page: ImageObject,
  drag: { id: string; dx: number; dy: number; } | null,
): Bounds {
  const dx = drag && drag.id === page.id ? drag.dx : 0;
  const dy = drag && drag.id === page.id ? drag.dy : 0;
  return {
    minX: page.x + dx,
    minY: page.y + dy,
    maxX: page.x + dx + page.width,
    maxY: page.y + dy + page.height,
  };
}

function outlineToPath(outline: number[][]): Path2D {
  const path = new Path2D();
  if (outline.length === 0) return path;
  const [x0, y0] = outline[0];
  path.moveTo(x0, y0);
  // Smooth the polygon with quadratic curves through midpoints.
  for (let i = 1; i < outline.length; i++) {
    const [x1, y1] = outline[i];
    const [x2, y2] = outline[(i + 1) % outline.length];
    path.quadraticCurveTo(x1, y1, (x1 + x2) / 2, (y1 + y2) / 2);
  }
  path.closePath();
  return path;
}
