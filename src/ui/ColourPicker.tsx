import { useState } from "react";
import { summarise } from "../document/strokeCommands";
import { PALETTE, useToolStore } from "../store/toolStore";
import { ChevronIcon } from "./icons";
import { Popover } from "./Popover";

interface Props {
  /** "text" targets the text tool (or selected text); "selection" targets the current selection. */
  mode?: "selection" | "text";
  value?: string | null;
  onChange?: (color: string) => void;
  label?: string;
}

/** Colour picker for the currently selected objects, active text tool, or controlled target. */
export function ColourPicker({
  mode = "selection",
  value,
  onChange,
  label: customLabel,
}: Props) {
  const penColor = useToolStore((s) => s.penColor ?? s.color);
  const textColor = useToolStore((s) => s.textColor);
  const setTextColor = useToolStore((s) => s.setTextColor);
  const selection = useToolStore((s) => s.selection);
  const commands = useToolStore((s) => s.selectionCommands);
  const [open, setOpen] = useState(false);

  const controlled = onChange !== undefined;
  const editingSelection = !controlled
    && (mode === "text"
      ? !!selection && selection.textIds.length > 0
      : !!selection);
  const summary = editingSelection && selection
    ? summarise(selection.colors)
    : null;
  const mixed = controlled ? value === null : (summary?.mixed ?? false);
  const color = controlled
    ? (value ?? textColor)
    : (summary?.value ?? (mode === "text" ? textColor : penColor));
  const setColor = (c: string) => {
    if (onChange) {
      onChange(c);
      return;
    }
    if (editingSelection && commands) commands.setColor(c);
    if (mode === "text") setTextColor(c);
  };
  const current = PALETTE.find(
    (p) => p.value.toLowerCase() === color.toLowerCase(),
  );
  const label = customLabel
    ?? (mode === "text"
      ? (editingSelection ? "Text colour" : "Default text colour")
      : "Selection colour");

  return (
    <div className="tb-anchor">
      <button
        type="button"
        className="tb-btn tb-btn-wide"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label}: ${mixed ? "mixed" : (current?.name ?? color)}`}
        title={label}
        onClick={() => setOpen((o) => !o)}
      >
        <span
          className={"swatch swatch-lg" + (mixed ? " swatch-mixed" : "")}
          style={mixed ? undefined : { background: color }}
        />
        <ChevronIcon />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} label="Choose colour">
        {mixed && <div className="popover-hint">Mixed colours</div>}
        <div className="swatch-grid" role="radiogroup" aria-label={label}>
          {PALETTE.map((p) => {
            const selected = !mixed
              && p.value.toLowerCase() === color.toLowerCase();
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
                  setColor(p.value);
                  setOpen(false);
                }}
              >
                <span className="swatch" style={{ background: p.value }} />
              </button>
            );
          })}
        </div>
        <label className="custom-colour">
          <span>Custom</span>
          <input
            type="color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
            aria-label="Custom colour"
          />
        </label>
      </Popover>
    </div>
  );
}
