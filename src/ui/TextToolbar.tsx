import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CanvasRenderer } from "../canvas/CanvasRenderer";
import { transformedBounds } from "../canvas/transform";
import type { CanvasDocument } from "../document/crdt";
import type { TextObject, Viewport } from "../document/schema";
import { useToolStore } from "../store/toolStore";
import { ColourPicker } from "./ColourPicker";
import { FontSelector } from "./FontSelector";
import { FontSizeSelector } from "./FontSizeSelector";
import { BulletListIcon, NumberedListIcon } from "./icons";
import { TextAlignmentControls } from "./TextAlignmentControls";
import { TextBackgroundPicker } from "./TextBackgroundPicker";

const FLOAT_GAP_PX = 14;
const TOP_CLEARANCE_PX = 84;
const EDGE_MARGIN_PX = 12;

interface Props {
  doc: CanvasDocument;
  renderer: CanvasRenderer;
}

/**
 * Floating contextual menu anchored near the active textbox.
 *
 * - Hidden by default until a textbox is clicked/selected or focused for editing.
 * - Swaps controls based on selection:
 *   - No text highlighted -> textbox options (background fill, alignment, lists, delete).
 *   - Text highlighted -> text formatting options (font, size, colour).
 * - Preserves textarea focus and highlighted selection on toolbar interactions.
 */
export function TextToolbar({ doc, renderer }: Props) {
  const canvasMode = useToolStore((s) => s.canvasMode);
  const selection = useToolStore((s) => s.selection);
  const commands = useToolStore((s) => s.selectionCommands);
  const editingTextId = useToolStore((s) => s.editingTextId);
  const hasTextSelection = useToolStore((s) => s.hasTextSelection);
  const activeFormat = useToolStore((s) => s.activeTextFormat);
  const cropping = useToolStore((s) => s.croppingImageId);

  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<
    { left: number; top: number; placement: "above" | "below"; } | null
  >(null);
  const [docVersion, force] = useState(0);

  const soleSelectedTextId = selection !== null
      && selection.ids.length === 1
      && selection.textIds.length === 1
    ? selection.textIds[0]
    : null;

  const activeTextId = canvasMode === "edit" && !cropping
    ? (editingTextId ?? soleSelectedTextId)
    : null;

  const showTextFormatting = editingTextId !== null && hasTextSelection;

  // Re-render when the active textbox moves, resizes, or edits its text.
  useEffect(() => {
    if (!activeTextId) return;
    return doc.onChange((changes) => {
      if (changes.some((c) => c.id === activeTextId)) force((n) => n + 1);
    });
  }, [doc, activeTextId]);

  // Anchor cleanly above (or below if near the top bar) the active textbox.
  useLayoutEffect(() => {
    if (!activeTextId) {
      setPos(null);
      return;
    }
    const compute = (vp: Viewport) => {
      const obj = doc.get(activeTextId);
      if (!obj || obj.type !== "text") {
        setPos(null);
        return;
      }
      const b = transformedBounds(obj as TextObject);
      const { width: hostW } = renderer.getSize();
      const centerX = ((b.minX + b.maxX) / 2) * vp.scale + vp.x;
      const topY = b.minY * vp.scale + vp.y;
      const bottomY = b.maxY * vp.scale + vp.y;

      const menuW = ref.current?.offsetWidth ?? 260;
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
  }, [doc, renderer, activeTextId, showTextFormatting, docVersion]);

  useLayoutEffect(() => {
    renderer.setFloatingToolbarPlacement(
      "text",
      activeTextId && pos ? pos.placement : null,
    );
    return () => renderer.setFloatingToolbarPlacement("text", null);
  }, [renderer, activeTextId, pos?.placement]);

  if (!activeTextId || !pos) return null;

  return (
    <div
      ref={ref}
      className={"text-toolbar text-floating-toolbar " + pos.placement}
      role="toolbar"
      aria-label={showTextFormatting ? "Text formatting" : "Textbox options"}
      style={{ left: pos.left, top: pos.top }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        // Keep textarea focus & highlighted selection intact when clicking
        // toolbar buttons or swatches; allow native inputs (e.g. color picker).
        if (!(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
        }
      }}
    >
      {showTextFormatting
        ? (
          <>
            <FontSelector />
            <span className="tb-sep" />
            <FontSizeSelector />
            <span className="tb-sep" />
            <div
              className="tb-group"
              role="group"
              aria-label="Text style"
            >
              <button
                type="button"
                className={"tb-btn tb-style-btn"
                  + (activeFormat.bold ? " active" : "")}
                aria-pressed={activeFormat.bold}
                aria-label="Bold (Cmd+B)"
                title="Bold (Cmd+B)"
                onClick={() => commands?.toggleTextFormat("bold")}
              >
                <strong>B</strong>
              </button>
              <button
                type="button"
                className={"tb-btn tb-style-btn"
                  + (activeFormat.italic ? " active" : "")}
                aria-pressed={activeFormat.italic}
                aria-label="Italic (Cmd+I)"
                title="Italic (Cmd+I)"
                onClick={() => commands?.toggleTextFormat("italic")}
              >
                <em>I</em>
              </button>
              <button
                type="button"
                className={"tb-btn tb-style-btn"
                  + (activeFormat.underline ? " active" : "")}
                aria-pressed={activeFormat.underline}
                aria-label="Underline (Cmd+U)"
                title="Underline (Cmd+U)"
                onClick={() => commands?.toggleTextFormat("underline")}
              >
                <span className="tb-underline-glyph">U</span>
              </button>
            </div>
            <span className="tb-sep" />
            <ColourPicker mode="text" />
          </>
        )
        : (
          <>
            <TextBackgroundPicker />
            <span className="tb-sep" />
            <TextAlignmentControls />
            <span className="tb-sep" />
            <button
              type="button"
              className="tb-btn"
              aria-label="Bulleted list"
              title="Bulleted list (or type - and space)"
              onClick={() => commands?.toggleBulletList()}
            >
              <BulletListIcon />
            </button>
            <button
              type="button"
              className="tb-btn"
              aria-label="Numbered list"
              title="Numbered list (or type 1. and space)"
              onClick={() => commands?.toggleNumberedList()}
            >
              <NumberedListIcon />
            </button>
            <span className="tb-sep" />
            <button
              type="button"
              className="btn btn-sm btn-danger"
              aria-label="Delete textbox"
              title="Delete textbox"
              onClick={() => commands?.remove()}
            >
              Delete
            </button>
          </>
        )}
    </div>
  );
}
