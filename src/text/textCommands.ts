import { MAX_FONT_SIZE, MIN_FONT_SIZE } from "../document/schema";
import { nextStep } from "../document/strokeCommands";

/**
 * Shared font-size scale, mirroring strokeCommands.ts for stroke widths, so
 * the preset list and the +/- stepper always agree on "the next size up".
 * Sizes are world-space, like stroke widths.
 */
export const FONT_SIZE_PRESETS = [12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 64];

export function clampFontSize(size: number): number {
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size));
}

/** Next preset above (direction 1) or below (-1) the given size. */
export function nextFontSizeStep(size: number, direction: 1 | -1): number {
  const beyond = direction === 1 ? size * 1.25 : size / 1.25;
  return clampFontSize(nextStep(FONT_SIZE_PRESETS, size, direction, beyond));
}

/**
 * Map a keyboard event to a font-size step direction:
 * - `Cmd/Ctrl + Shift + .` (`>`) -> `1` (larger)
 * - `Cmd/Ctrl + Shift + ,` (`<`) -> `-1` (smaller)
 */
export function fontSizeShortcutDirection(
  e: Pick<
    KeyboardEvent,
    "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "key" | "code"
  >,
): 1 | -1 | null {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey) return null;
  if (e.key === ">" || e.code === "Period") return 1;
  if (e.key === "<" || e.code === "Comma") return -1;
  return null;
}
