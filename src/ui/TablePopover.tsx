import { useRef, useState } from "react";
import {
  DEFAULT_TABLE_COLS,
  DEFAULT_TABLE_ROWS,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  MIN_TABLE_COLS,
  MIN_TABLE_ROWS,
} from "../document/schema";
import { TableIcon } from "./icons";

const BASE_GRID_ROWS = 6;
const BASE_GRID_COLS = 6;
const MAX_VISUAL_ROWS = 12;
const MAX_VISUAL_COLS = MAX_TABLE_COLS;

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(v)));
}

interface Props {
  onInsert: (rows: number, cols: number, headerRow: boolean) => void;
  onClose: () => void;
}

/**
 * Tool-style popover for inserting a table.
 *
 * - Numerical size inputs with touch-friendly steppers above the grid.
 * - Interactive grid that starts at 6x6 and auto-expands Excel-style as you
 *   approach the bottom/right edge (up to 12x12 visually, 20x12 numerically).
 * - Touch-safe interaction: dragging a finger across the grid previews the
 *   size without accidental inserts; tapping selects the size for the primary
 *   Insert button (mouse click still inserts immediately).
 */
export function TablePopover({ onInsert, onClose }: Props) {
  const [rows, setRows] = useState(DEFAULT_TABLE_ROWS);
  const [cols, setCols] = useState(DEFAULT_TABLE_COLS);
  const [headerRow, setHeaderRow] = useState(true);
  const [draggingTouch, setDraggingTouch] = useState(false);
  const lastPointerType = useRef<string>("mouse");

  const visibleRows = clamp(
    Math.max(BASE_GRID_ROWS, rows + 1),
    BASE_GRID_ROWS,
    MAX_VISUAL_ROWS,
  );
  const visibleCols = clamp(
    Math.max(BASE_GRID_COLS, cols + 1),
    BASE_GRID_COLS,
    MAX_VISUAL_COLS,
  );

  const commit = (r = rows, c = cols) => {
    onInsert(
      clamp(r, MIN_TABLE_ROWS, MAX_TABLE_ROWS),
      clamp(c, MIN_TABLE_COLS, MAX_TABLE_COLS),
      headerRow,
    );
    onClose();
  };

  const updateFromPoint = (clientX: number, clientY: number) => {
    const el = document.elementFromPoint(clientX, clientY);
    const cell = el?.closest<HTMLElement>("[data-grid-row][data-grid-col]");
    if (!cell) return;
    const r = Number(cell.dataset.gridRow);
    const c = Number(cell.dataset.gridCol);
    if (Number.isFinite(r) && Number.isFinite(c)) {
      setRows(r);
      setCols(c);
    }
  };

  return (
    <div
      className="tool-popover table-tool-popover"
      role="dialog"
      aria-label="Insert table"
    >
      <div className="tool-popover-header">
        <div className="tool-popover-title">
          <TableIcon />
          <span>Table</span>
        </div>
        <span className="tool-popover-val">
          {rows} &times; {cols}
        </span>
      </div>

      {/* Custom numerical size control above the grid */}
      <div className="tool-popover-section">
        <div className="tool-popover-label">Custom Size</div>
        <div className="table-size-inputs">
          <div className="table-dim-control">
            <label className="table-dim-label" htmlFor="table-rows-input">
              Rows
            </label>
            <div className="table-dim-stepper">
              <button
                type="button"
                className="table-dim-btn"
                aria-label="Decrease rows"
                disabled={rows <= MIN_TABLE_ROWS}
                onClick={() =>
                  setRows((r) => clamp(r - 1, MIN_TABLE_ROWS, MAX_TABLE_ROWS))}
              >
                &minus;
              </button>
              <input
                id="table-rows-input"
                type="number"
                inputMode="numeric"
                min={MIN_TABLE_ROWS}
                max={MAX_TABLE_ROWS}
                value={rows}
                className="table-dim-input"
                aria-label="Number of rows"
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  if (Number.isFinite(n)) {
                    setRows(clamp(n, MIN_TABLE_ROWS, MAX_TABLE_ROWS));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commit();
                  }
                }}
              />
              <button
                type="button"
                className="table-dim-btn"
                aria-label="Increase rows"
                disabled={rows >= MAX_TABLE_ROWS}
                onClick={() =>
                  setRows((r) => clamp(r + 1, MIN_TABLE_ROWS, MAX_TABLE_ROWS))}
              >
                +
              </button>
            </div>
          </div>

          <span className="table-dim-times" aria-hidden="true">&times;</span>

          <div className="table-dim-control">
            <label className="table-dim-label" htmlFor="table-cols-input">
              Cols
            </label>
            <div className="table-dim-stepper">
              <button
                type="button"
                className="table-dim-btn"
                aria-label="Decrease columns"
                disabled={cols <= MIN_TABLE_COLS}
                onClick={() =>
                  setCols((c) => clamp(c - 1, MIN_TABLE_COLS, MAX_TABLE_COLS))}
              >
                &minus;
              </button>
              <input
                id="table-cols-input"
                type="number"
                inputMode="numeric"
                min={MIN_TABLE_COLS}
                max={MAX_TABLE_COLS}
                value={cols}
                className="table-dim-input"
                aria-label="Number of columns"
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  if (Number.isFinite(n)) {
                    setCols(clamp(n, MIN_TABLE_COLS, MAX_TABLE_COLS));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commit();
                  }
                }}
              />
              <button
                type="button"
                className="table-dim-btn"
                aria-label="Increase columns"
                disabled={cols >= MAX_TABLE_COLS}
                onClick={() =>
                  setCols((c) => clamp(c + 1, MIN_TABLE_COLS, MAX_TABLE_COLS))}
              >
                +
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Auto-expanding touch-friendly grid picker */}
      <div className="tool-popover-section">
        <div className="tool-popover-label">
          <span>Grid Size</span>
          <span className="tool-popover-val">
            {visibleRows} &times; {visibleCols} max
          </span>
        </div>
        <div
          className="table-grid-picker"
          role="grid"
          aria-label="Choose table size"
          onPointerDown={(e) => {
            lastPointerType.current = e.pointerType;
            if (e.pointerType === "touch") {
              setDraggingTouch(true);
              updateFromPoint(e.clientX, e.clientY);
            }
          }}
          onPointerMove={(e) => {
            if (draggingTouch && e.pointerType === "touch") {
              updateFromPoint(e.clientX, e.clientY);
            }
          }}
          onPointerUp={() => setDraggingTouch(false)}
          onPointerCancel={() => setDraggingTouch(false)}
        >
          {Array.from({ length: visibleRows }, (_, rIdx) => {
            const r = rIdx + 1;
            return (
              <div className="table-grid-row" role="row" key={r}>
                {Array.from({ length: visibleCols }, (_, cIdx) => {
                  const c = cIdx + 1;
                  const active = r <= rows && c <= cols;
                  const isHeader = active && headerRow && r === 1;
                  return (
                    <button
                      key={c}
                      type="button"
                      role="gridcell"
                      data-grid-row={r}
                      data-grid-col={c}
                      aria-label={`${r} by ${c} table`}
                      className={"table-grid-cell"
                        + (active ? " active" : "")
                        + (isHeader ? " header" : "")}
                      onPointerEnter={(e) => {
                        if (e.pointerType === "mouse") {
                          setRows(r);
                          setCols(c);
                        }
                      }}
                      onFocus={() => {
                        setRows(r);
                        setCols(c);
                      }}
                      onClick={() => {
                        if (lastPointerType.current === "touch") {
                          // On touch, tapping previews/selects safely so users
                          // confirm with the Insert button (minimising mis-taps).
                          setRows(r);
                          setCols(c);
                        } else {
                          commit(r, c);
                        }
                      }}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      <div className="tool-popover-section table-popover-actions">
        <label className="table-popover-toggle">
          <input
            type="checkbox"
            checked={headerRow}
            onChange={(e) => setHeaderRow(e.target.checked)}
          />
          <span>Shaded header row</span>
        </label>
        <button
          type="button"
          className="btn btn-primary table-insert-btn"
          onClick={() => commit()}
        >
          Insert {rows} &times; {cols} Table
        </button>
      </div>

      <div className="tool-popover-footer">
        <div className="tool-popover-hint">
          <span className="hint-bullet">&bull;</span>
          <span>
            Drag or type size (expands past 6&times;6). Double-click any cell to
            edit.
          </span>
        </div>
      </div>
    </div>
  );
}
