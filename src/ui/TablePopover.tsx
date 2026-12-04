import { useState } from "react";
import { DEFAULT_TABLE_COLS, DEFAULT_TABLE_ROWS } from "../document/schema";
import { TableIcon } from "./icons";

const PICKER_ROWS = 6;
const PICKER_COLS = 6;

interface Props {
  onInsert: (rows: number, cols: number, headerRow: boolean) => void;
  onClose: () => void;
}

/**
 * Tool-style popover for inserting a table, matching Pen/Text/Eraser popovers.
 * Hover to preview dimensions, click any cell to insert immediately.
 */
export function TablePopover({ onInsert, onClose }: Props) {
  const [hoverRows, setHoverRows] = useState(DEFAULT_TABLE_ROWS);
  const [hoverCols, setHoverCols] = useState(DEFAULT_TABLE_COLS);
  const [headerRow, setHeaderRow] = useState(true);

  const commit = (r: number, c: number) => {
    onInsert(r, c, headerRow);
    onClose();
  };

  return (
    <div className="tool-popover" role="dialog" aria-label="Insert table">
      <div className="tool-popover-header">
        <div className="tool-popover-title">
          <TableIcon />
          <span>Table</span>
        </div>
        <span className="tool-popover-val">
          {hoverRows} &times; {hoverCols}
        </span>
      </div>

      <div className="tool-popover-section">
        <div className="tool-popover-label">Grid Size</div>
        <div
          className="table-grid-picker"
          role="grid"
          aria-label="Choose table size"
        >
          {Array.from({ length: PICKER_ROWS }, (_, rIdx) => {
            const r = rIdx + 1;
            return (
              <div className="table-grid-row" role="row" key={r}>
                {Array.from({ length: PICKER_COLS }, (_, cIdx) => {
                  const c = cIdx + 1;
                  const active = r <= hoverRows && c <= hoverCols;
                  const isHeader = active && headerRow && r === 1;
                  return (
                    <button
                      key={c}
                      type="button"
                      role="gridcell"
                      aria-label={`${r} by ${c} table`}
                      className={"table-grid-cell"
                        + (active ? " active" : "")
                        + (isHeader ? " header" : "")}
                      onMouseEnter={() => {
                        setHoverRows(r);
                        setHoverCols(c);
                      }}
                      onFocus={() => {
                        setHoverRows(r);
                        setHoverCols(c);
                      }}
                      onClick={() => commit(r, c)}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      <div className="tool-popover-section">
        <label className="table-popover-toggle">
          <input
            type="checkbox"
            checked={headerRow}
            onChange={(e) => setHeaderRow(e.target.checked)}
          />
          <span>Shaded header row</span>
        </label>
      </div>

      <div className="tool-popover-footer">
        <div className="tool-popover-hint">
          <span className="hint-bullet">&bull;</span>
          <span>
            Double-click any cell to edit. Press Tab to move across cells.
          </span>
        </div>
      </div>
    </div>
  );
}
