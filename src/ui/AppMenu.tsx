import { useEffect, useState } from "react";
import { mcpBridge } from "../bridge/McpBridgeClient";
import { useToolStore } from "../store/toolStore";
import { BACKGROUNDS, normalizeHexColor } from "../theme/canvasTheme";
import { BridgeIcon, ExportIcon, MenuIcon } from "./icons";
import { Popover } from "./Popover";
import { ThemeSelector } from "./ThemeSelector";

interface Props {
  onExportPDF: () => void;
  onOpenMcpBridge: () => void;
  /** Absent in View mode, where the board cannot be changed. */
  onBackground?: (colour: string) => void;
}

/**
 * Overflow menu for board-level actions and preferences. Appearance lives
 * here rather than on the drawing toolbar: it is set once, not per stroke.
 */
export function AppMenu({
  onExportPDF,
  onOpenMcpBridge,
  onBackground,
}: Props) {
  const [open, setOpen] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState(
    () => mcpBridge.getState().status,
  );
  const background = useToolStore((s) => s.background);
  const [hexDraft, setHexDraft] = useState(background);

  useEffect(() => {
    setHexDraft(background);
  }, [background]);

  const commitHexDraft = () => {
    if (!onBackground) return;
    const norm = normalizeHexColor(hexDraft);
    if (norm) {
      onBackground(norm);
      setHexDraft(norm);
    } else {
      setHexDraft(background);
    }
  };

  useEffect(() => {
    return mcpBridge.subscribe((s) => setBridgeStatus(s.status));
  }, []);

  return (
    <div className="tb-anchor">
      <button
        type="button"
        className="tb-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Board menu"
        title="Board menu"
        onClick={() => setOpen((o) => !o)}
      >
        <MenuIcon />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} label="Board menu">
        <div className="menu">
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setOpen(false);
              onExportPDF();
            }}
          >
            <ExportIcon />
            <span>Export PDF...</span>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setOpen(false);
              onOpenMcpBridge();
            }}
          >
            <BridgeIcon />
            <span>Local MCP Bridge...</span>
            {bridgeStatus !== "off" && (
              <span
                className={`mcp-menu-dot mcp-status-${bridgeStatus}`}
                aria-hidden="true"
              />
            )}
          </button>
          <hr className="menu-divider" />
          {onBackground && (
            <>
              <div className="menu-section">
                <div className="menu-label" id="background-label">
                  Background
                </div>
                <div
                  className="swatch-grid swatch-grid-row"
                  role="radiogroup"
                  aria-labelledby="background-label"
                >
                  {BACKGROUNDS.map((b) => {
                    const selected =
                      b.value.toLowerCase() === background.toLowerCase();
                    return (
                      <button
                        key={b.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={b.name}
                        title={b.name}
                        className={"swatch-btn" + (selected ? " selected" : "")}
                        onClick={() => onBackground(b.value)}
                      >
                        <span
                          className="swatch"
                          style={{ background: b.value }}
                        />
                      </button>
                    );
                  })}
                </div>
                <div className="custom-colour">
                  <span>Custom</span>
                  <div className="custom-bg-controls">
                    <input
                      type="text"
                      className="custom-hex-input"
                      aria-label="Custom background hex colour"
                      value={hexDraft}
                      maxLength={7}
                      spellCheck={false}
                      onChange={(e) => {
                        const val = e.target.value;
                        setHexDraft(val);
                        const norm = normalizeHexColor(val);
                        if (norm && val.trim().replace(/^#/, "").length === 6) {
                          onBackground(norm);
                        }
                      }}
                      onBlur={commitHexDraft}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitHexDraft();
                        }
                      }}
                    />
                    <input
                      type="color"
                      aria-label="Pick custom background colour"
                      value={normalizeHexColor(background) ?? "#f3f1ec"}
                      onChange={(e) => onBackground(e.target.value)}
                    />
                  </div>
                </div>
              </div>
              <hr className="menu-divider" />
            </>
          )}
          <ThemeSelector />
        </div>
      </Popover>
    </div>
  );
}
