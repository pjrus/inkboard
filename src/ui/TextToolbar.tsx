import { useEffect, useRef } from "react";
import { useToolStore } from "../store/toolStore";
import { ColourPicker } from "./ColourPicker";
import { FontSelector } from "./FontSelector";
import { FontSizeSelector } from "./FontSizeSelector";
import { BulletListIcon, NumberedListIcon } from "./icons";
import { TextAlignmentControls } from "./TextAlignmentControls";
import { TextBackgroundPicker } from "./TextBackgroundPicker";

/**
 * Dedicated secondary formatting toolbar for the Text tool, rendered below the
 * main toolbar. Clicking outside the toolbar stack hides it while keeping the
 * Text tool active; clicking T again toggles it back open.
 */
export function TextToolbar() {
  const tool = useToolStore((s) => s.tool);
  const canvasMode = useToolStore((s) => s.canvasMode);
  const open = useToolStore((s) => s.textToolbarOpen);
  const setOpen = useToolStore((s) => s.setTextToolbarOpen);
  const selection = useToolStore((s) => s.selection);
  const commands = useToolStore((s) => s.selectionCommands);
  const editingTextId = useToolStore((s) => s.editingTextId);
  const listMode = useToolStore((s) => s.textListMode);
  const setListMode = useToolStore((s) => s.setTextListMode);
  const cropping = useToolStore((s) => s.croppingImageId);
  const ref = useRef<HTMLDivElement>(null);

  const isPureTextSelection = selection !== null
    && selection.textIds.length > 0
    && selection.strokeIds.length === 0
    && selection.imageIds.length === 0
    && selection.tableIds.length === 0;

  const visible = canvasMode === "edit"
    && !cropping
    && ((tool === "text" && open) || (tool !== "text" && isPureTextSelection));

  useEffect(() => {
    if (!visible || tool !== "text") return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      const stack = ref.current?.closest(".top-stack");
      if (stack && stack.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [visible, tool, setOpen]);

  if (!visible) return null;

  return (
    <div
      ref={ref}
      className="text-toolbar"
      role="toolbar"
      aria-label="Text formatting"
    >
      <FontSelector />
      <span className="tb-sep" />
      <FontSizeSelector />
      <span className="tb-sep" />
      <ColourPicker mode="text" />
      <TextBackgroundPicker />
      <span className="tb-sep" />
      <TextAlignmentControls />
      <span className="tb-sep" />
      <button
        type="button"
        className={"tb-btn"
          + (!editingTextId && !isPureTextSelection && listMode === "bullet"
            ? " active"
            : "")}
        aria-pressed={!editingTextId && !isPureTextSelection
          ? listMode === "bullet"
          : undefined}
        aria-label="Bulleted list"
        title="Bulleted list (or type - and space)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (editingTextId || isPureTextSelection) {
            commands?.toggleBulletList();
          } else {
            setListMode(listMode === "bullet" ? "none" : "bullet");
          }
        }}
      >
        <BulletListIcon />
      </button>
      <button
        type="button"
        className={"tb-btn"
          + (!editingTextId && !isPureTextSelection && listMode === "numbered"
            ? " active"
            : "")}
        aria-pressed={!editingTextId && !isPureTextSelection
          ? listMode === "numbered"
          : undefined}
        aria-label="Numbered list"
        title="Numbered list (or type 1. and space)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (editingTextId || isPureTextSelection) {
            commands?.toggleNumberedList();
          } else {
            setListMode(listMode === "numbered" ? "none" : "numbered");
          }
        }}
      >
        <NumberedListIcon />
      </button>
    </div>
  );
}
