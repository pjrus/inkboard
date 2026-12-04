import { create } from "zustand";
import { boardRepository, DEFAULT_TOOL_PREFS } from "../boards/BoardRepository";
import type { SaveStatus } from "../document/persistence";
import {
  type CanvasMode,
  DEFAULT_LASSO_FILTER,
  type FontFamilyId,
  type LassoFilter,
  type PenTool,
  type TextAlign,
  type Tool,
} from "../document/schema";
import type { ToolPreferences } from "../storage/db";
import {
  EMPTY_FORMAT,
  type InlineFormatKey,
  type InlineFormatState,
} from "../text/textFormatting";
import { canvasTheme, DEFAULT_BACKGROUND } from "../theme/canvasTheme";

/**
 * Small UI/tool store. Nothing here changes per pointer event: the canvas
 * controller keeps its own imperative state and only publishes coarse values
 * (current zoom, selection) at a throttled rate.
 *
 * Pen settings and text settings are deliberately separate, so configuring a
 * text box never silently changes the pen the user is drawing with.
 */

export const PALETTE = [
  { name: "Black", value: "#1b1b1f" },
  { name: "Dark grey", value: "#5f6368" },
  { name: "Red", value: "#d93025" },
  { name: "Orange", value: "#f2994a" },
  { name: "Yellow", value: "#f2c94c" },
  { name: "Green", value: "#2e9e5b" },
  { name: "Blue", value: "#2b6de9" },
  { name: "Purple", value: "#8e44ad" },
  { name: "White", value: "#f2f1ee" },
];

export const TEXT_BACKGROUND_PALETTE = [
  { name: "Transparent", value: "transparent" },
  { name: "Yellow", value: "#fff9c4" },
  { name: "Green", value: "#dcfce7" },
  { name: "Blue", value: "#e0f2fe" },
  { name: "Purple", value: "#f3e8ff" },
  { name: "Pink", value: "#fce7f3" },
  { name: "Orange", value: "#ffedd5" },
  { name: "White", value: "#ffffff" },
  { name: "Dark", value: "#1e293b" },
];

export interface ImportProgress {
  fileName: string;
  done: number;
  total: number;
  error?: string;
}

/**
 * The current local selection, summarised for the UI. Never synced: what one
 * person has selected is nobody else's business.
 */
export interface CanvasSelection {
  ids: string[];
  strokeIds: string[];
  textIds: string[];
  /** Imported images and PDF page images. */
  imageIds: string[];
  tableIds: string[];
  /** Widths of the selected strokes only. */
  widths: number[];
  /** Pen/pencil/highlighter tool of each selected stroke. */
  strokeTools: PenTool[];
  /** Colours of every selected object (strokes, text and tables). */
  colors: string[];
  fonts: FontFamilyId[];
  fontSizes: number[];
  aligns: TextAlign[];
  backgroundColors: string[];
}

/** Reference to a specific cell within a table. */
export interface TableCellRef {
  tableId: string;
  row: number;
  col: number;
}

/** Document-level commands for the current selection (set by the canvas). */
export interface SelectionCommands {
  setWidth: (width: number) => void;
  adjustWidth: (direction: 1 | -1) => void;
  setColor: (color: string) => void;
  setFont: (font: FontFamilyId) => void;
  setFontSize: (size: number) => void;
  adjustFontSize: (direction: 1 | -1) => void;
  setAlign: (align: TextAlign) => void;
  setTextBackground: (color?: string) => void;
  toggleBulletList: () => void;
  toggleNumberedList: () => void;
  toggleTextFormat: (format: InlineFormatKey) => void;
  /** Rotate the whole selection about its shared centre, in radians. */
  rotate: (angleDelta: number) => void;
  /** Enter inline editing on the single selected text box. */
  editText: () => void;
  /** Enter inline editing on the single selected table (or selected cell). */
  editTableCell: () => void;
  addTableRow: () => void;
  removeTableRow: () => void;
  addTableCol: () => void;
  removeTableCol: () => void;
  toggleTableHeader: () => void;
  setTableBackground: (color?: string) => void;
  clearTableCellSelection: () => void;
  setTableCellBackground: (color?: string) => void;
  setTableCellAlign: (align: TextAlign) => void;
  setTableCellFont: (font: FontFamilyId) => void;
  setTableCellFontSize: (size: number) => void;
  adjustTableCellFontSize: (direction: 1 | -1) => void;
  setTableCellColor: (color: string) => void;
  toggleTableCellTypingFormat: (format: InlineFormatKey) => void;
  toggleTableTextFormat: (format: InlineFormatKey) => void;
  setTableTextSelectionFont: (font: FontFamilyId) => void;
  setTableTextSelectionFontSize: (size: number) => void;
  adjustTableTextSelectionFontSize: (direction: 1 | -1) => void;
  setTableTextSelectionColor: (color: string) => void;
  clearTableCellContent: () => void;
  /** Enter interactive crop mode on the single selected image or page. */
  cropImage: () => void;
  remove: () => void;
  clear: () => void;
}

interface ToolState extends ToolPreferences {
  selection: CanvasSelection | null;
  selectionCommands: SelectionCommands | null;
  setSelection: (sel: CanvasSelection | null) => void;
  setSelectionCommands: (cmds: SelectionCommands | null) => void;
  /** Id of the text box with the inline editor open, if any. */
  editingTextId: string | null;
  setEditingTextId: (id: string | null) => void;
  /** True while the active inline text editor has a non-empty character highlight. */
  hasTextSelection: boolean;
  setHasTextSelection: (has: boolean) => void;
  /** Active inline formatting across the currently highlighted text range. */
  activeTextFormat: InlineFormatState;
  setActiveTextFormat: (fmt: InlineFormatState) => void;
  /** Selected table cell (level 2: specific cell selected within a table). */
  selectedTableCell: TableCellRef | null;
  setSelectedTableCell: (cell: TableCellRef | null) => void;
  /** Active table cell editor target, if any. */
  editingTableCell: TableCellRef | null;
  setEditingTableCell: (cell: TableCellRef | null) => void;
  /** True while the active table cell editor has a non-empty character highlight (level 3). */
  hasTableTextSelection: boolean;
  setHasTableTextSelection: (has: boolean) => void;
  /** Active inline formatting across the currently highlighted table cell text range. */
  activeTableTextFormat: InlineFormatState;
  setActiveTableTextFormat: (fmt: InlineFormatState) => void;
  /** Active font/size/colour across the currently highlighted table cell text range (null field = mixed). */
  activeTableTextStyle: {
    fontFamily: FontFamilyId | null;
    fontSize: number | null;
    color: string | null;
  } | null;
  setActiveTableTextStyle: (
    style: {
      fontFamily: FontFamilyId | null;
      fontSize: number | null;
      color: string | null;
    } | null,
  ) => void;
  /** Id of the image or PDF page currently being cropped, if any. */
  croppingImageId: string | null;
  setCroppingImageId: (id: string | null) => void;

  /**
   * The open board's background colour, mirrored from its document so the
   * menu can show it and default ink can contrast with it.
   */
  background: string;

  /** Once a stylus has been seen, fingers navigate instead of drawing. */
  stylusSeen: boolean;
  saveStatus: SaveStatus;
  zoom: number;
  selectedObjectId: string | null;
  importProgress: ImportProgress | null;
  canUndo: boolean;
  canRedo: boolean;

  setTool: (tool: Tool) => void;
  setCanvasMode: (mode: CanvasMode) => void;
  toggleLassoFilter: (key: keyof LassoFilter) => void;
  setColor: (color: string) => void;
  setPencilColor: (color: string) => void;
  setWidth: (width: number) => void;
  setHighlighterColor: (color: string) => void;
  setHighlighterWidth: (width: number) => void;
  addCustomColor: (
    tool: "pen" | "pencil" | "highlighter",
    color: string,
  ) => void;
  removeCustomColor: (
    tool: "pen" | "pencil" | "highlighter",
    color: string,
  ) => void;
  setThicknessProfile: (
    tool: "pen" | "pencil" | "highlighter",
    index: number,
  ) => void;
  updateThicknessProfile: (
    tool: "pen" | "pencil" | "highlighter",
    index: number,
    value: number,
  ) => void;
  setTextColor: (color: string) => void;
  setTextFont: (font: FontFamilyId) => void;
  setTextFontSize: (size: number) => void;
  setTextAlign: (align: TextAlign) => void;
  setTextBackgroundColor: (color?: string) => void;
  setBackground: (background: string) => void;
  markStylusSeen: () => void;
  setSaveStatus: (s: SaveStatus) => void;
  setZoom: (z: number) => void;
  setSelectedObjectId: (id: string | null) => void;
  setImportProgress: (p: ImportProgress | null) => void;
  setHistory: (canUndo: boolean, canRedo: boolean) => void;
  hydrate: () => Promise<void>;
}

const PREF_KEYS = Object.keys(DEFAULT_TOOL_PREFS) as (keyof ToolPreferences)[];

const TOOL_STYLE_CONFIG = {
  pen: {
    customColorsKey: "customPenColors",
    defaultCustomColors: ["#2e9e5b", "#8e44ad", "#f2994a"],
    colorKey: "penColor",
    setsExplicit: true,
    profilesKey: "penThicknessProfiles",
    defaultProfiles: [1.5, 3, 6] as [number, number, number],
    profileIndexKey: "penThicknessIndex",
    widthKey: null,
  },
  pencil: {
    customColorsKey: "customPencilColors",
    defaultCustomColors: ["#2b6de9", "#2e9e5b", "#e67e22"],
    colorKey: "pencilColor",
    setsExplicit: false,
    profilesKey: "pencilThicknessProfiles",
    defaultProfiles: [1.5, 2.5, 4.5] as [number, number, number],
    profileIndexKey: "pencilThicknessIndex",
    widthKey: null,
  },
  highlighter: {
    customColorsKey: "customHighlighterColors",
    defaultCustomColors: ["#74c0fc", "#b197fc", "#ffa94d"],
    colorKey: "highlighterColor",
    setsExplicit: false,
    profilesKey: "highlighterThicknessProfiles",
    defaultProfiles: [2, 4, 8] as [number, number, number],
    profileIndexKey: "highlighterThicknessIndex",
    widthKey: "highlighterWidth",
  },
} as const;

export const useToolStore = create<ToolState>((set, get) => ({
  selection: null,
  selectionCommands: null,
  setSelection: (selection) => set({ selection }),
  setSelectionCommands: (selectionCommands) => set({ selectionCommands }),
  editingTextId: null,
  setEditingTextId: (editingTextId) =>
    set({
      editingTextId,
      hasTextSelection: editingTextId ? get().hasTextSelection : false,
      activeTextFormat: editingTextId ? get().activeTextFormat : EMPTY_FORMAT,
    }),
  hasTextSelection: false,
  setHasTextSelection: (hasTextSelection) => set({ hasTextSelection }),
  activeTextFormat: EMPTY_FORMAT,
  setActiveTextFormat: (activeTextFormat) => set({ activeTextFormat }),
  selectedTableCell: null,
  setSelectedTableCell: (selectedTableCell) => set({ selectedTableCell }),
  editingTableCell: null,
  setEditingTableCell: (editingTableCell) =>
    set({
      editingTableCell,
      hasTableTextSelection: editingTableCell
        ? get().hasTableTextSelection
        : false,
      activeTableTextFormat: editingTableCell
        ? get().activeTableTextFormat
        : EMPTY_FORMAT,
      activeTableTextStyle: editingTableCell
        ? get().activeTableTextStyle
        : null,
    }),
  hasTableTextSelection: false,
  setHasTableTextSelection: (hasTableTextSelection) =>
    set({ hasTableTextSelection }),
  activeTableTextFormat: EMPTY_FORMAT,
  setActiveTableTextFormat: (activeTableTextFormat) =>
    set({ activeTableTextFormat }),
  activeTableTextStyle: null,
  setActiveTableTextStyle: (activeTableTextStyle) =>
    set({ activeTableTextStyle }),
  croppingImageId: null,
  setCroppingImageId: (croppingImageId) => set({ croppingImageId }),

  ...DEFAULT_TOOL_PREFS,
  background: DEFAULT_BACKGROUND,

  stylusSeen: false,
  saveStatus: "idle",
  zoom: 1,
  selectedObjectId: null,
  importProgress: null,
  canUndo: false,
  canRedo: false,

  setTool: (tool) => {
    const s = get();
    const patch: Partial<ToolState> = {
      tool,
      selectedObjectId: tool === "pan" ? s.selectedObjectId : null,
    };
    if (tool === "highlighter") {
      const idx = s.highlighterThicknessIndex ?? 1;
      const w = (s.highlighterThicknessProfiles ?? [2, 4, 8])[idx];
      patch.highlighterWidth = w;
      patch.width = w;
      patch.color = s.highlighterColor ?? "#ffe838";
    } else if (tool === "pen") {
      const idx = s.penThicknessIndex ?? 1;
      patch.width = (s.penThicknessProfiles ?? [1.5, 3, 6])[idx];
      patch.color = s.penColor ?? s.color;
    } else if (tool === "pencil") {
      const idx = s.pencilThicknessIndex ?? 1;
      patch.width = (s.pencilThicknessProfiles ?? [1.5, 2.5, 4.5])[idx];
      patch.color = s.pencilColor ?? "#1b1b1f";
    }
    set(patch);
  },
  setCanvasMode: (canvasMode) => {
    if (get().canvasMode === canvasMode) return;
    // Entering View mode drops the selection and any open editor; the canvas
    // itself does that (see CanvasViewport), and the viewport is left alone.
    set({
      canvasMode,
      selection: canvasMode === "view" ? null : get().selection,
      hasTextSelection: canvasMode === "view" ? false : get().hasTextSelection,
      selectedTableCell: canvasMode === "view"
        ? null
        : get().selectedTableCell,
      hasTableTextSelection: canvasMode === "view"
        ? false
        : get().hasTableTextSelection,
      activeTableTextFormat: canvasMode === "view"
        ? EMPTY_FORMAT
        : get().activeTableTextFormat,
    });
  },
  /**
   * Toggling every type off would make the lasso useless, so the last
   * remaining type stays on rather than silently selecting nothing.
   */
  toggleLassoFilter: (key) => {
    const current = get().lassoFilter;
    const next = { ...current, [key]: !current[key] };
    if (!next.ink && !next.text && !next.tables && !next.images) return;
    set({ lassoFilter: next });
  },
  setColor: (color) => {
    const s = get();
    if (s.tool === "highlighter") {
      set({ color, highlighterColor: color });
    } else if (s.tool === "pencil") {
      set({ color, pencilColor: color });
    } else {
      set({ color, penColor: color, colorExplicit: true });
    }
  },
  setPencilColor: (pencilColor) => {
    set({
      pencilColor,
      color: pencilColor,
    });
  },
  setWidth: (width) => {
    if (get().tool === "highlighter") {
      set({ width, highlighterWidth: width });
    } else {
      set({ width });
    }
  },
  setHighlighterColor: (highlighterColor) => {
    set({
      highlighterColor,
      color: highlighterColor,
    });
  },
  setHighlighterWidth: (highlighterWidth) =>
    set({ highlighterWidth, width: highlighterWidth }),
  addCustomColor: (toolName, color) => {
    const s = get();
    const hex = color.toLowerCase();
    const cfg = TOOL_STYLE_CONFIG[toolName];
    const current = s[cfg.customColorsKey] ?? cfg.defaultCustomColors;
    const updated = current.some((c) => c.toLowerCase() === hex)
      ? current
      : [...current, hex];
    set({
      [cfg.customColorsKey]: updated,
      [cfg.colorKey]: hex,
      color: hex,
      ...(cfg.setsExplicit ? { colorExplicit: true } : {}),
    });
  },
  removeCustomColor: (toolName, color) => {
    const s = get();
    const hex = color.toLowerCase();
    const cfg = TOOL_STYLE_CONFIG[toolName];
    const current = s[cfg.customColorsKey] ?? cfg.defaultCustomColors;
    set({
      [cfg.customColorsKey]: current.filter((c) => c.toLowerCase() !== hex),
    });
  },
  setThicknessProfile: (toolName, index) => {
    const s = get();
    const cfg = TOOL_STYLE_CONFIG[toolName];
    const profiles = s[cfg.profilesKey] ?? cfg.defaultProfiles;
    const w = profiles[index];
    set({
      [cfg.profileIndexKey]: index,
      ...(cfg.widthKey ? { [cfg.widthKey]: w } : {}),
      width: w,
    });
  },
  updateThicknessProfile: (toolName, index, value) => {
    const s = get();
    const cfg = TOOL_STYLE_CONFIG[toolName];
    const profiles = [
      ...(s[cfg.profilesKey] ?? cfg.defaultProfiles),
    ] as [number, number, number];
    profiles[index] = value;
    set({
      [cfg.profilesKey]: profiles,
      [cfg.profileIndexKey]: index,
      ...(cfg.widthKey ? { [cfg.widthKey]: value } : {}),
      width: value,
    });
  },
  setTextColor: (textColor) => set({ textColor, textColorExplicit: true }),
  setTextFont: (textFont) => set({ textFont }),
  setTextFontSize: (textFontSize) => set({ textFontSize }),
  setTextAlign: (textAlign) => set({ textAlign }),
  setTextBackgroundColor: (textBackgroundColor) => set({ textBackgroundColor }),
  /**
   * Following the background only ever moves colours the user has not
   * chosen. Explicit picks, and every colour already on the board, are left
   * alone.
   */
  setBackground: (background) => {
    const s = get();
    if (s.background === background) return;
    const ink = canvasTheme(background).defaultInk;
    const patch: Partial<ToolState> = { background };
    if (!s.colorExplicit) {
      patch.penColor = ink;
      if (s.tool !== "highlighter" && s.tool !== "pencil") {
        patch.color = ink;
      }
    }
    if (!s.textColorExplicit) patch.textColor = ink;
    set(patch);
  },
  markStylusSeen: () => {
    if (!get().stylusSeen) set({ stylusSeen: true });
  },
  setSaveStatus: (saveStatus) => set({ saveStatus }),
  setZoom: (zoom) => {
    if (Math.abs(zoom - get().zoom) > 1e-4) set({ zoom });
  },
  setSelectedObjectId: (selectedObjectId) => set({ selectedObjectId }),
  setImportProgress: (importProgress) => set({ importProgress }),
  setHistory: (canUndo, canRedo) => {
    const s = get();
    if (s.canUndo !== canUndo || s.canRedo !== canRedo) {
      set({ canUndo, canRedo });
    }
  },
  hydrate: async () => {
    const prefs = await boardRepository.getToolPreferences();
    const ink = canvasTheme(get().background).defaultInk;
    const penColor = prefs.colorExplicit
      ? (prefs.penColor ?? prefs.color)
      : ink;
    const color = prefs.tool === "highlighter"
      ? (prefs.highlighterColor ?? "#ffe838")
      : prefs.tool === "pencil"
      ? (prefs.pencilColor ?? "#1b1b1f")
      : penColor;
    set({
      ...prefs,
      lassoFilter: { ...DEFAULT_LASSO_FILTER, ...prefs.lassoFilter },
      penColor,
      color,
      textColor: prefs.textColorExplicit ? prefs.textColor : ink,
    });
  },
}));

// Any change to a persisted preference is saved, debounced.
let persistTimer: ReturnType<typeof setTimeout> | null = null;
useToolStore.subscribe((s, prev) => {
  if (!PREF_KEYS.some((k) => s[k] !== prev[k])) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const now = useToolStore.getState();
    void boardRepository.saveToolPreferences({
      ...DEFAULT_TOOL_PREFS,
      ...(Object.fromEntries(
        PREF_KEYS.map((k) => [k, now[k]]),
      ) as Partial<ToolPreferences>),
    });
  }, 200);
});
