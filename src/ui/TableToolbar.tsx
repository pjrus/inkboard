import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CanvasRenderer } from "../canvas/CanvasRenderer";
import { getCellStyle, transformedCellBounds } from "../canvas/tableGeometry";
import { transformedBounds } from "../canvas/transform";
import type { CanvasDocument } from "../document/crdt";
import type {
  FontFamilyId,
  TableObject,
  TextAlign,
  Viewport,
} from "../document/schema";
import {
  PALETTE,
  TEXT_BACKGROUND_PALETTE,
  useToolStore,
} from "../store/toolStore";
import { FONTS, getFont } from "../text/fonts";
import { FONT_SIZE_PRESETS } from "../text/textCommands";
import type { InlineFormatKey, InlineFormatState } from "../text/textFormatting";
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ChevronIcon,
} from "./icons";
import { Popover } from "./Popover";

const FLOAT_GAP_PX = 14;
const TOP_CLEARANCE_PX = 84;
const EDGE_MARGIN_PX = 12;

type TableSelectionLevel = "table" | "cell" | "text";
type SubMenu =
  | "tableBg"
  | "cellBg"
  | "cellFont"
  | "cellFontSize"
  | "textFont"
  | "textFontSize"
  | "textColor"
  | null;

const ALIGN_OPTIONS: {
  value: TextAlign;
  label: string;
  icon: () => JSX.Element;
}[] = [
  { value: "left", label: "Align left", icon: AlignLeftIcon },
  { value: "center", label: "Align centre", icon: AlignCenterIcon },
  { value: "right", label: "Align right", icon: AlignRightIcon },
];

interface Props {
  doc: CanvasDocument;
  renderer: CanvasRenderer;
}

/**
 * Floating contextual menu anchored near the active table or table cell.
 *
 * Mirrors TextToolbar's contextual pattern across three selection levels:
 * 1. Whole table selected -> table structure & fill options (rows, cols, header, table fill, delete).
 * 2. Specific cell selected / focused (no text highlighted) -> cell options (typing font, size,
 *    bold/italic/underline defaults for new characters, cell fill, alignment, clear, table).
 * 3. Internal cell text highlighted -> range-only text formatting options (font, font size +/-,
 *    bold, italic, underline, colour).
 */
export function TableToolbar({ doc, renderer }: Props) {
  const canvasMode = useToolStore((s) => s.canvasMode);
  const selection = useToolStore((s) => s.selection);
  const commands = useToolStore((s) => s.selectionCommands);
  const selectedTableCell = useToolStore((s) => s.selectedTableCell);
  const editingTableCell = useToolStore((s) => s.editingTableCell);
  const hasTableTextSelection = useToolStore((s) => s.hasTableTextSelection);
  const activeFormat = useToolStore((s) => s.activeTableTextFormat);
  const activeTextStyle = useToolStore((s) => s.activeTableTextStyle);
  const cropping = useToolStore((s) => s.croppingImageId);

  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<
    { left: number; top: number; placement: "above" | "below"; } | null
  >(null);
  const [docVersion, force] = useState(0);
  const [openMenu, setOpenMenu] = useState<SubMenu>(null);

  const soleSelectedTableId = selection !== null
      && selection.ids.length === 1
      && selection.tableIds.length === 1
    ? selection.tableIds[0]
    : null;

  const activeCell = canvasMode === "edit" && !cropping
    ? (editingTableCell ?? selectedTableCell)
    : null;

  const activeTableId = canvasMode === "edit" && !cropping
    ? (activeCell?.tableId ?? soleSelectedTableId)
    : null;

  const level: TableSelectionLevel | null = !activeTableId
    ? null
    : editingTableCell && hasTableTextSelection
    ? "text"
    : activeCell
    ? "cell"
    : "table";

  // Close any open dropdown when switching between table / cell / text levels.
  useEffect(() => {
    setOpenMenu(null);
  }, [level, activeCell?.row, activeCell?.col, activeTableId]);

  // Re-render when the active table moves, resizes, or changes style/content.
  useEffect(() => {
    if (!activeTableId) return;
    return doc.onChange((changes) => {
      if (changes.some((c) => c.id === activeTableId)) force((n) => n + 1);
    });
  }, [doc, activeTableId]);

  // Anchor cleanly above (or below if near the top bar) the active table or cell.
  useLayoutEffect(() => {
    if (!activeTableId || !level) {
      setPos(null);
      return;
    }
    const compute = (vp: Viewport) => {
      const obj = doc.get(activeTableId);
      if (!obj || obj.type !== "table") {
        setPos(null);
        return;
      }
      const b = activeCell
          && activeCell.row < obj.rows
          && activeCell.col < obj.cols
        ? transformedCellBounds(obj, activeCell.row, activeCell.col)
        : transformedBounds(obj as TableObject);
      const { width: hostW } = renderer.getSize();
      const centerX = ((b.minX + b.maxX) / 2) * vp.scale + vp.x;
      const topY = b.minY * vp.scale + vp.y;
      const bottomY = b.maxY * vp.scale + vp.y;

      const menuW = ref.current?.offsetWidth ?? 280;
      const halfW = menuW / 2;
      const clampedX = hostW > 0
        ? Math.max(
          EDGE_MARGIN_PX + halfW,
          Math.min(hostW - EDGE_MARGIN_PX - halfW, centerX),
        )
        : centerX;

      if (topY - FLOAT_GAP_PX >= TOP_CLEARANCE_PX) {
        setPos({
          left: clampedX,
          top: topY - FLOAT_GAP_PX,
          placement: "above",
        });
      } else {
        setPos({
          left: clampedX,
          top: bottomY + FLOAT_GAP_PX,
          placement: "below",
        });
      }
    };
    compute(renderer.getViewport());
    return renderer.onViewportChanged(compute);
  }, [
    doc,
    renderer,
    activeTableId,
    activeCell?.row,
    activeCell?.col,
    level,
    docVersion,
  ]);

  if (!activeTableId || !level || !pos) return null;
  const obj = doc.get(activeTableId);
  if (!obj || obj.type !== "table") return null;

  const cellStyle = activeCell
    ? getCellStyle(obj, activeCell.row, activeCell.col)
    : undefined;

  const tableBg = obj.backgroundColor ?? "transparent";
  const cellBg = cellStyle?.backgroundColor ?? "transparent";
  const cellAlign: TextAlign = cellStyle?.textAlign ?? "left";
  const cellFont: FontFamilyId = cellStyle?.fontFamily ?? obj.fontFamily;
  const cellFontSize = cellStyle?.fontSize ?? obj.fontSize;
  const cellColor = cellStyle?.color ?? obj.color;
  const cellTypingFormat: InlineFormatState = {
    bold: Boolean(cellStyle?.bold),
    italic: Boolean(cellStyle?.italic),
    underline: Boolean(cellStyle?.underline),
  };

  // Highlighted range style (null means mixed across highlighted runs)
  const rangeFont = activeTextStyle ? activeTextStyle.fontFamily : cellFont;
  const rangeFontSize = activeTextStyle
    ? activeTextStyle.fontSize
    : cellFontSize;
  const rangeColor = activeTextStyle ? activeTextStyle.color : cellColor;

  const ariaLabel = level === "text"
    ? "Table text formatting"
    : level === "cell"
    ? "Table cell options"
    : "Table options";

  const renderFontPicker = (
    menuKey: "cellFont" | "textFont",
    currentFont: FontFamilyId | null,
    label: string,
    onPick: (f: FontFamilyId) => void,
  ) => {
    const mixed = currentFont === null;
    const open = openMenu === menuKey;
    return (
      <div className="tb-anchor">
        <button
          type="button"
          className="tb-btn tb-btn-wide tb-btn-text"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`${label}: ${
            mixed ? "mixed" : getFont(currentFont).label
          }`}
          title={label}
          onClick={() => setOpenMenu(open ? null : menuKey)}
        >
          <span
            className="font-name"
            style={mixed
              ? undefined
              : { fontFamily: getFont(currentFont).stack }}
          >
            {mixed ? "Mixed" : getFont(currentFont).label}
          </span>
          <ChevronIcon />
        </button>
        <Popover
          open={open}
          onClose={() => setOpenMenu(null)}
          label="Choose font"
        >
          <div className="font-list" role="radiogroup" aria-label={label}>
            {FONTS.map((f) => {
              const selected = !mixed && f.id === currentFont;
              return (
                <button
                  key={f.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={"font-row" + (selected ? " selected" : "")}
                  style={{ fontFamily: f.stack }}
                  onClick={() => {
                    onPick(f.id);
                    setOpenMenu(null);
                  }}
                >
                  {f.label}
                </button>
              );
            })}
          </div>
        </Popover>
      </div>
    );
  };

  const renderFontSizeControl = (
    menuKey: "cellFontSize" | "textFontSize",
    currentSize: number | null,
    label: string,
    onSet: (size: number) => void,
    onStep: (dir: 1 | -1) => void,
  ) => {
    const mixed = currentSize === null;
    const open = openMenu === menuKey;
    return (
      <div className="tb-anchor font-size-control">
        <div className="stepper" role="group" aria-label={label}>
          <button
            type="button"
            aria-label="Smaller text"
            title="Smaller text"
            onClick={() => onStep(-1)}
          >
            &minus;
          </button>
          <button
            type="button"
            className="stepper-value stepper-menu"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={`${label}: ${mixed ? "mixed" : currentSize}`}
            title={label}
            onClick={() => setOpenMenu(open ? null : menuKey)}
          >
            {mixed ? "Mixed" : currentSize}
            <ChevronIcon />
          </button>
          <button
            type="button"
            aria-label="Larger text"
            title="Larger text"
            onClick={() => onStep(1)}
          >
            +
          </button>
        </div>
        <Popover
          open={open}
          onClose={() => setOpenMenu(null)}
          label="Choose font size"
        >
          <div className="size-grid" role="radiogroup" aria-label={label}>
            {FONT_SIZE_PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={!mixed && p === currentSize}
                className={"size-btn"
                  + (!mixed && p === currentSize ? " selected" : "")}
                onClick={() => {
                  onSet(p);
                  setOpenMenu(null);
                }}
              >
                {p}
              </button>
            ))}
          </div>
        </Popover>
      </div>
    );
  };

  const renderStyleButtons = (
    fmt: InlineFormatState,
    onToggle: (key: InlineFormatKey) => void,
  ) => (
    <div className="tb-group" role="group" aria-label="Text style">
      <button
        type="button"
        className={"tb-btn tb-style-btn" + (fmt.bold ? " active" : "")}
        aria-pressed={fmt.bold}
        aria-label="Bold (Cmd+B)"
        title="Bold (Cmd+B)"
        onClick={() => onToggle("bold")}
      >
        <strong>B</strong>
      </button>
      <button
        type="button"
        className={"tb-btn tb-style-btn" + (fmt.italic ? " active" : "")}
        aria-pressed={fmt.italic}
        aria-label="Italic (Cmd+I)"
        title="Italic (Cmd+I)"
        onClick={() => onToggle("italic")}
      >
        <em>I</em>
      </button>
      <button
        type="button"
        className={"tb-btn tb-style-btn" + (fmt.underline ? " active" : "")}
        aria-pressed={fmt.underline}
        aria-label="Underline (Cmd+U)"
        title="Underline (Cmd+U)"
        onClick={() => onToggle("underline")}
      >
        <span className="tb-underline-glyph">U</span>
      </button>
    </div>
  );

  const renderBgPicker = (
    menuKey: "tableBg" | "cellBg",
    currentBg: string,
    label: string,
    onPick: (color?: string) => void,
  ) => {
    const isTransparent = currentBg === "transparent";
    const preset = TEXT_BACKGROUND_PALETTE.find(
      (p) => p.value.toLowerCase() === currentBg.toLowerCase(),
    );
    const open = openMenu === menuKey;
    return (
      <div className="tb-anchor">
        <button
          type="button"
          className="tb-btn tb-btn-wide"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`${label}: ${
            preset?.name ?? (isTransparent ? "None" : currentBg)
          }`}
          title={label}
          onClick={() => setOpenMenu(open ? null : menuKey)}
        >
          <span
            className={"swatch swatch-lg"
              + (isTransparent ? " swatch-transparent" : "")}
            style={isTransparent ? undefined : { background: currentBg }}
          />
          <ChevronIcon />
        </button>
        <Popover
          open={open}
          onClose={() => setOpenMenu(null)}
          label={`Choose ${label.toLowerCase()}`}
        >
          <div className="swatch-grid" role="radiogroup" aria-label={label}>
            {TEXT_BACKGROUND_PALETTE.map((p) => {
              const isNone = p.value === "transparent";
              const selected = isNone
                ? isTransparent
                : !isTransparent
                  && p.value.toLowerCase() === currentBg.toLowerCase();
              return (
                <button
                  key={p.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={p.name}
                  title={p.name}
                  className={"swatch-btn" + (selected ? " selected" : "")}
                  onClick={() => {
                    onPick(isNone ? undefined : p.value);
                    setOpenMenu(null);
                  }}
                >
                  {isNone
                    ? <span className="swatch swatch-transparent" />
                    : (
                      <span
                        className="swatch"
                        style={{ background: p.value }}
                      />
                    )}
                </button>
              );
            })}
          </div>
          <label className="custom-colour">
            <span>Custom</span>
            <input
              type="color"
              value={isTransparent ? "#ffffff" : currentBg}
              onChange={(e) => onPick(e.target.value)}
              aria-label={`Custom ${label.toLowerCase()}`}
            />
          </label>
        </Popover>
      </div>
    );
  };

  return (
    <div
      ref={ref}
      className={"text-toolbar text-floating-toolbar table-floating-toolbar "
        + pos.placement}
      role="toolbar"
      aria-label={ariaLabel}
      style={{ left: pos.left, top: pos.top }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
        }
      }}
    >
      {level === "text" && (
        <>
          {renderFontPicker(
            "textFont",
            rangeFont,
            "Selected text font",
            (f) => commands?.setTableTextSelectionFont(f),
          )}
          <span className="tb-sep" />
          {renderFontSizeControl(
            "textFontSize",
            rangeFontSize,
            "Selected text font size",
            (s) => commands?.setTableTextSelectionFontSize(s),
            (d) => commands?.adjustTableTextSelectionFontSize(d),
          )}
          <span className="tb-sep" />
          {renderStyleButtons(activeFormat, (key) =>
            commands?.toggleTableTextFormat(key))}
          <span className="tb-sep" />
          <div className="tb-anchor">
            <button
              type="button"
              className="tb-btn tb-btn-wide"
              aria-haspopup="dialog"
              aria-expanded={openMenu === "textColor"}
              aria-label={`Text colour: ${rangeColor ?? "mixed"}`}
              title="Text colour"
              onClick={() =>
                setOpenMenu(openMenu === "textColor" ? null : "textColor")}
            >
              <span
                className={"swatch swatch-lg"
                  + (rangeColor === null ? " swatch-mixed" : "")}
                style={rangeColor === null
                  ? undefined
                  : { background: rangeColor }}
              />
              <ChevronIcon />
            </button>
            <Popover
              open={openMenu === "textColor"}
              onClose={() => setOpenMenu(null)}
              label="Choose text colour"
            >
              <div
                className="swatch-grid"
                role="radiogroup"
                aria-label="Text colour"
              >
                {PALETTE.map((p) => {
                  const selected = rangeColor !== null
                    && p.value.toLowerCase() === rangeColor.toLowerCase();
                  return (
                    <button
                      key={p.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-label={p.name}
                      title={p.name}
                      className={"swatch-btn" + (selected ? " selected" : "")}
                      onClick={() => {
                        commands?.setTableTextSelectionColor(p.value);
                        setOpenMenu(null);
                      }}
                    >
                      <span
                        className="swatch"
                        style={{ background: p.value }}
                      />
                    </button>
                  );
                })}
              </div>
              <label className="custom-colour">
                <span>Custom</span>
                <input
                  type="color"
                  value={rangeColor ?? cellColor}
                  onChange={(e) =>
                    commands?.setTableTextSelectionColor(e.target.value)}
                  aria-label="Custom text colour"
                />
              </label>
            </Popover>
          </div>
        </>
      )}

      {level === "cell" && (
        <>
          {renderFontPicker(
            "cellFont",
            cellFont,
            "Cell typing font",
            (f) => commands?.setTableCellFont(f),
          )}
          <span className="tb-sep" />
          {renderFontSizeControl(
            "cellFontSize",
            cellFontSize,
            "Cell typing font size",
            (s) => commands?.setTableCellFontSize(s),
            (d) => commands?.adjustTableCellFontSize(d),
          )}
          <span className="tb-sep" />
          {renderStyleButtons(cellTypingFormat, (key) =>
            commands?.toggleTableCellTypingFormat(key))}
          <span className="tb-sep" />
          {renderBgPicker("cellBg", cellBg, "Cell background", (c) =>
            commands?.setTableCellBackground(c))}
          <span className="tb-sep" />
          <div
            className="segmented"
            role="radiogroup"
            aria-label="Cell alignment"
          >
            {ALIGN_OPTIONS.map((o) => (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={cellAlign === o.value}
                aria-label={o.label}
                title={o.label}
                className={"segmented-icon"
                  + (cellAlign === o.value ? " active" : "")}
                onClick={() => commands?.setTableCellAlign(o.value)}
              >
                <o.icon />
              </button>
            ))}
          </div>
          {!editingTableCell && (
            <>
              <span className="tb-sep" />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => commands?.editTableCell()}
              >
                Edit text
              </button>
            </>
          )}
          <span className="tb-sep" />
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Clear cell"
            title="Clear cell contents"
            onClick={() => commands?.clearTableCellContent()}
          >
            Clear
          </button>
          {!editingTableCell && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label="Select whole table"
              title="Select whole table (Esc)"
              onClick={() => commands?.clearTableCellSelection()}
            >
              Table
            </button>
          )}
        </>
      )}

      {level === "table" && (
        <>
          <div className="stepper" role="group" aria-label="Rows">
            <button
              type="button"
              aria-label="Remove row"
              title="Remove row"
              onClick={() => commands?.removeTableRow()}
            >
              &minus;
            </button>
            <span className="stepper-value">Row</span>
            <button
              type="button"
              aria-label="Add row"
              title="Add row"
              onClick={() => commands?.addTableRow()}
            >
              +
            </button>
          </div>
          <div className="stepper" role="group" aria-label="Columns">
            <button
              type="button"
              aria-label="Remove column"
              title="Remove column"
              onClick={() => commands?.removeTableCol()}
            >
              &minus;
            </button>
            <span className="stepper-value">Col</span>
            <button
              type="button"
              aria-label="Add column"
              title="Add column"
              onClick={() => commands?.addTableCol()}
            >
              +
            </button>
          </div>
          <span className="tb-sep" />
          <button
            type="button"
            className={"tb-btn tb-btn-text" + (obj.headerRow ? " active" : "")}
            aria-pressed={Boolean(obj.headerRow)}
            title="Toggle shaded header row"
            onClick={() => commands?.toggleTableHeader()}
          >
            Header
          </button>
          <span className="tb-sep" />
          {renderBgPicker("tableBg", tableBg, "Table background", (c) =>
            commands?.setTableBackground(c))}
          <span className="tb-sep" />
          <button
            type="button"
            className="btn btn-sm btn-danger"
            aria-label="Delete table"
            title="Delete table"
            onClick={() => commands?.remove()}
          >
            Delete
          </button>
        </>
      )}
    </div>
  );
}
