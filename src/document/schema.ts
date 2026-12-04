/**
 * Canvas document schema.
 *
 * These are the plain-object shapes that live inside the CRDT (see crdt.ts).
 * Everything here is serialisable JSON; binary assets (PDF page images, source
 * PDFs) are stored separately in IndexedDB and referenced by `assetId`.
 */

export type Tool =
  | "pan"
  | "pen"
  | "pencil"
  | "highlighter"
  | "eraser"
  | "strokeEraser"
  | "lasso"
  | "text";

/**
 * Whether the board can be edited at all.
 *
 * This is deliberately *not* a tool: View mode outranks the tool, so a pen
 * that is still selected simply cannot draw until Edit mode comes back. It is
 * a local user preference and never enters the CRDT.
 */
export type CanvasMode = "edit" | "view";

/** Which object types the lasso is allowed to pick up. Local, never synced. */
export interface LassoFilter {
  /** Pen, pencil and highlighter strokes. */
  ink: boolean;
  text: boolean;
  /** Structured grid tables. */
  tables: boolean;
  /** Imported images and PDF page images. */
  images: boolean;
}

export const DEFAULT_LASSO_FILTER: LassoFilter = {
  ink: true,
  text: true,
  tables: true,
  images: true,
};

export const MIN_STROKE_WIDTH = 0.5;
export const MAX_STROKE_WIDTH = 40;

export type PenTool = "pen" | "pencil" | "highlighter";

export interface StrokePoint {
  x: number;
  y: number;
  /** 0..1, absent for devices without pressure. */
  pressure?: number;
  /** ms since stroke start (kept small on purpose). */
  t?: number;
}

export interface StrokeObject {
  id: string;
  type: "stroke";
  tool: PenTool;
  color: string;
  /** World-space width. */
  width: number;
  /** Flat array [x0, y0, p0, x1, y1, p1, ...] for compact CRDT storage. */
  points: number[];
  /** Cached bounding box in world space. */
  bounds: Bounds;
  createdAt: number;
  createdBy?: string;
}

/**
 * Normalized [0..1] sub-rectangle of the source bitmap to display.
 * When omitted, the full bitmap ({ x: 0, y: 0, width: 1, height: 1 }) is drawn.
 */
export interface ImageCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A bitmap on the board. Imported PDF pages are images: once rasterised they
 * are ordinary canvas content, and nothing but the import's own layout and
 * remove controls cares where they came from.
 *
 * The pixels live in the `assets` table under `assetId`, owned by this board.
 * Several images on one board may share an asset (a duplicate does); an image
 * never points at an asset owned by another board.
 */
export interface ImageObject {
  id: string;
  type: "image";
  assetId: string;
  /**
   * Set only on pages still attached to the PDF import that created them, so
   * the import's layout and remove controls can find them. Copies drop both.
   */
  pdfDocumentId?: string;
  pageNumber?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Normalized source-bitmap sub-rectangle when cropped; omitted when full. */
  crop?: ImageCrop;
  /** Radians, clockwise on screen, about the page's centre. */
  rotation: number;
  createdAt: number;
}

/** Ids of the bundled open-source families (see text/fonts.ts). */
export type FontFamilyId = "open-sans" | "inter" | "roboto" | "lato";

export type TextAlign = "left" | "center" | "right";

/** World-space defaults for new text boxes. */
export const DEFAULT_TEXT_WIDTH = 300;
export const MIN_TEXT_WIDTH = 80;
export const MAX_TEXT_WIDTH = 1600;
export const DEFAULT_FONT_SIZE = 20;
export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 200;
export const DEFAULT_FONT_FAMILY: FontFamilyId = "open-sans";
/** Multiple of the font size used as the distance between baselines. */
export const TEXT_LINE_HEIGHT = 1.35;

/**
 * A freeform text box.
 *
 * `width` is user-controlled and text wraps inside it; the height follows the
 * wrapped content and is therefore derived rather than stored (see
 * text/textMeasure.ts, which is the single place layout is computed so the
 * canvas, hit testing, lasso and the PDF exporter always agree).
 *
 * Inside the CRDT the `text` field is a Y.Text so two replicas can type into
 * the same box without clobbering each other; `toJSON()` flattens it back to a
 * plain string for the shapes used everywhere else in the app.
 */
export interface TextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  fontFamily?: FontFamilyId;
  fontSize?: number;
  color?: string;
}

export interface TextObject {
  id: string;
  type: "text";
  x: number;
  y: number;
  width: number;
  /** Derived from the wrapped layout; present only on snapshots that cached it. */
  height?: number;
  text: string;
  /** Optional inline formatting runs derived from Y.Text delta (omitted when plain). */
  runs?: TextRun[];
  fontFamily: FontFamilyId;
  /** World-space, so text zooms with strokes and pages. */
  fontSize: number;
  color: string;
  /** Optional background fill colour for the text box. */
  backgroundColor?: string;
  textAlign?: TextAlign;
  /** Radians, clockwise on screen, about the box's centre. */
  rotation?: number;
  createdAt: number;
  updatedAt: number;
  createdBy?: string;
}

export const DEFAULT_TABLE_ROWS = 3;
export const DEFAULT_TABLE_COLS = 3;
export const DEFAULT_CELL_WIDTH = 140;
export const DEFAULT_CELL_HEIGHT = 44;
export const MIN_TABLE_COL_WIDTH = 48;
export const MAX_TABLE_COL_WIDTH = 800;
export const MIN_TABLE_ROW_HEIGHT = 28;
export const MAX_TABLE_ROW_HEIGHT = 400;
export const MIN_TABLE_ROWS = 1;
export const MAX_TABLE_ROWS = 20;
export const MIN_TABLE_COLS = 1;
export const MAX_TABLE_COLS = 12;

/** Per-cell style overrides and active typing defaults for a table cell. */
export interface TableCellStyle {
  backgroundColor?: string;
  textAlign?: TextAlign;
  fontFamily?: FontFamilyId;
  fontSize?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Optional inline formatting runs for this cell's text (omitted when plain). */
  runs?: TextRun[];
}

/**
 * A structured grid table placed on the canvas.
 *
 * Cell text is stored row-major in `cells` (length `rows * cols`). Widths and
 * heights are in world units so tables zoom, rotate, lasso-select and export
 * cleanly alongside strokes, images and text boxes.
 */
export interface TableObject {
  id: string;
  type: "table";
  x: number;
  y: number;
  rows: number;
  cols: number;
  colWidths: number[];
  rowHeights: number[];
  /** Row-major flat cell strings of length rows * cols. */
  cells: string[];
  /** Optional row-major per-cell style overrides (sparse: null entries inherit table defaults). */
  cellStyles?: (TableCellStyle | null)[];
  /** Whether row 0 is styled as a shaded header row. */
  headerRow?: boolean;
  /** Border/grid stroke colour. */
  borderColor: string;
  /** Cell text colour. */
  color: string;
  /** Optional header row fill colour. */
  headerBackground?: string;
  /** Optional table body fill colour. */
  backgroundColor?: string;
  fontFamily: FontFamilyId;
  /** World-space font size for cell text. */
  fontSize: number;
  /** Radians, clockwise on screen, about the table's centre. */
  rotation?: number;
  createdAt: number;
  updatedAt: number;
  createdBy?: string;
}

export type CanvasObject =
  | StrokeObject
  | ImageObject
  | TextObject
  | TableObject;

export type PDFLayout = "vertical" | "horizontal";

export interface PDFDocumentMetadata {
  id: string;
  fileName: string;
  pageCount: number;
  layout: PDFLayout;
  /** Asset id of the retained original PDF blob, if kept. */
  sourceAssetId?: string;
  createdAt: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Viewport {
  /** Screen-space translation (CSS px) of world origin. */
  x: number;
  y: number;
  /** Screen px per world unit. */
  scale: number;
}

/** Explode a flat stroke point array into StrokePoint objects. */
export function unpackPoints(flat: number[]): StrokePoint[] {
  const out: StrokePoint[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3) {
    out.push({ x: flat[i], y: flat[i + 1], pressure: flat[i + 2] });
  }
  return out;
}

export function packPoints(points: StrokePoint[]): number[] {
  const flat: number[] = new Array(points.length * 3);
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    flat[i * 3] = p.x;
    flat[i * 3 + 1] = p.y;
    flat[i * 3 + 2] = p.pressure ?? 0.5;
  }
  return flat;
}
