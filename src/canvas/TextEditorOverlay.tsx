import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as Y from "yjs";
import type { CanvasDocument } from "../document/crdt";
import {
  TEXT_LINE_HEIGHT,
  type TextObject,
  type Viewport,
} from "../document/schema";
import { useToolStore } from "../store/toolStore";
import { getFont } from "../text/fonts";
import { fontSizeShortcutDirection } from "../text/textCommands";
import {
  activeFormatInRange,
  EMPTY_FORMAT,
  type InlineFormatKey,
  runsFromDelta,
} from "../text/textFormatting";
import {
  applyLinePrefixDiff,
  handleBulletInput,
  handleListBackspace,
  handleListEnter,
  handleListTab,
  toggleBulletList,
  toggleNumberedList,
} from "../text/textLists";
import { textHeight } from "../text/textMeasure";
import type { CanvasRenderer } from "./CanvasRenderer";
import { objectCenter, rotatePoint } from "./transform";

/** How long after opening a stray blur is treated as the browser, not the user. */
const FOCUS_GRACE_MS = 250;

/**
 * CSS transform placing the editor over its world-space box.
 *
 * A rotated box keeps its rotation while it is being edited: the textarea is
 * turned by the same angle, so wrapping, font and size are preserved and the
 * caret lands where the glyphs are. Rotation is never reset by editing.
 */
function hostTransform(o: TextObject, vp: Viewport): string {
  const angle = o.rotation ?? 0;
  // The element's own origin is its top-left, so the *rotated* position of
  // that corner is where it has to sit before the box is turned.
  const corner = angle === 0
    ? { x: o.x, y: o.y }
    : rotatePoint({ x: o.x, y: o.y }, objectCenter(o), angle);
  const t = `translate(${corner.x * vp.scale + vp.x}px, ${
    corner.y * vp.scale + vp.y
  }px) scale(${vp.scale})`;
  return angle === 0 ? t : `${t} rotate(${angle}rad)`;
}

interface Props {
  doc: CanvasDocument;
  renderer: CanvasRenderer;
  objectId: string;
  onFinish: () => void;
}

/**
 * The inline text editor: a single <textarea> positioned over the canvas.
 *
 * Only the box being edited gets a DOM editor - every other text object is
 * drawn by the canvas renderer - so a board with hundreds of text objects
 * never has hundreds of live editors.
 *
 * The overlay is laid out in *world* units and scaled by the viewport, so the
 * textarea wraps exactly where the canvas wraps and stays glued to its box
 * through pans, zooms and pinches.
 */
export function TextEditorOverlay({
  doc,
  renderer,
  objectId,
  onFinish,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const object = doc.get(objectId);
  const openedAt = useRef(0);
  const selectionRelRef = useRef<
    {
      start: Y.RelativePosition;
      end: Y.RelativePosition;
    } | null
  >(null);
  const [, force] = useState(0);

  // Keep the overlay aligned with its world-space box on every viewport change.
  useLayoutEffect(() => {
    const apply = (vp: Viewport) => {
      const host = hostRef.current;
      const o = doc.get(objectId);
      if (!host || o?.type !== "text") return;
      host.style.transform = hostTransform(o, vp);
    };
    apply(renderer.getViewport());
    return renderer.onViewportChanged(apply);
  }, [doc, renderer, objectId]);

  // Re-render when the object's own properties change (font, size, width...).
  useEffect(
    () =>
      doc.onChange((changes) => {
        if (changes.some((c) => c.id === objectId)) force((n) => n + 1);
      }),
    [doc, objectId],
  );

  // Bind the textarea to the Y.Text: local edits become splices, remote edits
  // are merged back in with the caret carried across.
  useEffect(() => {
    const ytext = doc.getTextHandle(objectId);
    const area = areaRef.current;
    if (!ytext || !area) return;
    area.value = ytext.toString();
    const observer = () => {
      const next = ytext.toString();
      if (area.value === next) return;
      const saved = selectionRelRef.current;
      const nextStart = saved
        ? absolutePosition(doc, ytext, saved.start, next.length)
        : Math.min(area.selectionStart, next.length);
      const nextEnd = saved
        ? absolutePosition(doc, ytext, saved.end, next.length)
        : Math.min(area.selectionEnd, next.length);
      area.value = next;
      area.setSelectionRange(nextStart, nextEnd);
      selectionRelRef.current = {
        start: relativePosition(ytext, nextStart),
        end: relativePosition(ytext, nextEnd),
      };
      force((n) => n + 1);
    };
    ytext.observe(observer);
    return () => ytext.unobserve(observer);
  }, [doc, objectId]);

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    openedAt.current = performance.now();
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
    const ytext = doc.getTextHandle(objectId);
    if (ytext) {
      const endPos = relativePosition(ytext, area.value.length);
      selectionRelRef.current = { start: endPos, end: endPos };
    }
    useToolStore.getState().setHasTextSelection(false);
    return () => useToolStore.getState().setHasTextSelection(false);
  }, [objectId]);

  const syncSelectionState = () => {
    const area = areaRef.current;
    const ytext = doc.getTextHandle(objectId);
    if (area && ytext) {
      selectionRelRef.current = {
        start: relativePosition(ytext, area.selectionStart),
        end: relativePosition(ytext, area.selectionEnd),
      };
    }
    const highlighted = !!area && area.selectionStart !== area.selectionEnd;
    const store = useToolStore.getState();
    if (store.hasTextSelection !== highlighted) {
      store.setHasTextSelection(highlighted);
    }
    if (highlighted && area) {
      const ytext = doc.getTextHandle(objectId);
      const runs = ytext ? runsFromDelta(ytext.toDelta()) : undefined;
      const fmt = activeFormatInRange(
        runs,
        area.selectionStart,
        area.selectionEnd,
      );
      const cur = store.activeTextFormat;
      if (
        cur.bold !== fmt.bold
        || cur.italic !== fmt.italic
        || cur.underline !== fmt.underline
      ) {
        store.setActiveTextFormat(fmt);
      }
    } else if (
      store.activeTextFormat.bold
      || store.activeTextFormat.italic
      || store.activeTextFormat.underline
    ) {
      store.setActiveTextFormat(EMPTY_FORMAT);
    }
  };

  const applyInlineFormat = (format: InlineFormatKey) => {
    const area = areaRef.current;
    const ytext = doc.getTextHandle(objectId);
    if (!area || !ytext) return;
    const start = area.selectionStart;
    const end = area.selectionEnd;
    if (end <= start) return;
    const runs = runsFromDelta(ytext.toDelta());
    const current = activeFormatInRange(runs, start, end);
    doc.formatText(objectId, start, end - start, {
      [format]: current[format] ? null : true,
    });
    area.focus({ preventScroll: true });
    area.setSelectionRange(start, end);
    syncSelectionState();
    force((n) => n + 1);
  };

  // Track every selection change (mouse drags releasing outside the textarea,
  // double-click word select, click-to-collapse, and keyboard shortcuts).
  useEffect(() => {
    const onSelectionChange = () => {
      if (document.activeElement === areaRef.current) {
        syncSelectionState();
      }
    };
    const onPointerUp = () => syncSelectionState();
    document.addEventListener("selectionchange", onSelectionChange);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [objectId]);

  // Allow the TextToolbar list buttons to toggle bullets or numbered lists on
  // the active textarea selection while preserving caret position and focus.
  useEffect(() => {
    const applyToggle = (
      fn: typeof toggleBulletList,
    ) => {
      const area = areaRef.current;
      const ytext = doc.getTextHandle(objectId);
      if (!area || !ytext) return;
      const prev = area.value;
      const res = fn(prev, area.selectionStart, area.selectionEnd);
      if (res.text === prev) return;
      area.value = res.text;
      doc.editText(objectId, (t) => applyLinePrefixDiff(t, prev, res.text));
      area.focus({ preventScroll: true });
      area.setSelectionRange(res.selectionStart, res.selectionEnd);
      force((n) => n + 1);
    };
    const onToggleBullet = () => applyToggle(toggleBulletList);
    const onToggleNumbered = () => applyToggle(toggleNumberedList);
    const onToggleFormat = (ev: Event) => {
      const format = (ev as CustomEvent<{ format: InlineFormatKey; }>).detail
        ?.format;
      if (format) applyInlineFormat(format);
    };
    window.addEventListener("inkboard:toggle-bullet", onToggleBullet);
    window.addEventListener("inkboard:toggle-numbered", onToggleNumbered);
    window.addEventListener("inkboard:toggle-format", onToggleFormat);
    return () => {
      window.removeEventListener("inkboard:toggle-bullet", onToggleBullet);
      window.removeEventListener("inkboard:toggle-numbered", onToggleNumbered);
      window.removeEventListener("inkboard:toggle-format", onToggleFormat);
    };
  }, [doc, objectId]);

  if (object?.type !== "text") return null;
  const vp = renderer.getViewport();
  const height = textHeight(object);
  const hasRuns = Boolean(object.runs && object.runs.length > 0);
  const bg = object.backgroundColor && object.backgroundColor !== "transparent"
    ? object.backgroundColor
    : "transparent";
  const radius = bg !== "transparent" ? 4 : 0;

  return (
    <div
      ref={hostRef}
      className="text-editor-host"
      style={{ transform: hostTransform(object, vp) }}
    >
      {hasRuns && object.runs && (
        <div
          className="text-editor-backdrop"
          aria-hidden="true"
          style={{
            width: object.width,
            minHeight: height,
            fontFamily: getFont(object.fontFamily).stack,
            fontSize: object.fontSize,
            lineHeight: TEXT_LINE_HEIGHT,
            color: object.color,
            textAlign: object.textAlign ?? "left",
            backgroundColor: bg,
            borderRadius: radius,
          }}
        >
          {object.runs.map((run, idx) => (
            <span
              key={idx}
              style={{
                fontWeight: run.bold ? 700 : 400,
                fontStyle: run.italic ? "italic" : "normal",
                textDecoration: run.underline ? "underline" : "none",
              }}
            >
              {run.text}
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={areaRef}
        className={"text-editor" + (hasRuns ? " text-editor-rich" : "")}
        aria-label="Text box content"
        spellCheck={false}
        style={{
          width: object.width,
          height,
          fontFamily: getFont(object.fontFamily).stack,
          fontSize: object.fontSize,
          lineHeight: TEXT_LINE_HEIGHT,
          color: hasRuns ? "transparent" : object.color,
          textAlign: object.textAlign ?? "left",
          backgroundColor: hasRuns ? "transparent" : bg,
          borderRadius: radius,
          // Chrome is used only to hint the editable region; the outline is
          // drawn at a constant screen width regardless of zoom.
          outlineWidth: Math.max(0.5, 1 / vp.scale),
        }}
        onInput={(e) => {
          const ytext = doc.getTextHandle(objectId);
          if (!ytext) return;
          const area = e.target as HTMLTextAreaElement;
          const converted = handleBulletInput(area.value, area.selectionStart);
          if (converted) {
            area.value = converted.text;
            spliceText(doc, objectId, ytext, converted.text);
            area.setSelectionRange(converted.cursor, converted.cursor);
          } else {
            spliceText(doc, objectId, ytext, area.value);
          }
          syncSelectionState();
          force((n) => n + 1);
        }}
        onSelect={syncSelectionState}
        onKeyUp={syncSelectionState}
        onMouseUp={syncSelectionState}
        onKeyDown={(e) => {
          // Canvas shortcuts must never fire while typing; only Escape leaves.
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            onFinish();
            return;
          }
          if (e.metaKey || e.ctrlKey) {
            const sizeDir = fontSizeShortcutDirection(e);
            if (sizeDir !== null) {
              e.preventDefault();
              doc.adjustTextFontSizes([objectId], sizeDir);
              force((n) => n + 1);
              return;
            }
            const k = e.key.toLowerCase();
            if (k === "b" || k === "i" || k === "u") {
              e.preventDefault();
              applyInlineFormat(
                k === "b" ? "bold" : k === "i" ? "italic" : "underline",
              );
              return;
            }
          }
          const area = areaRef.current;
          const ytext = doc.getTextHandle(objectId);
          if (!area || !ytext) return;
          if (e.key === "Tab") {
            const prev = area.value;
            const next = handleListTab(
              prev,
              area.selectionStart,
              area.selectionEnd,
              e.shiftKey,
            );
            if (next) {
              e.preventDefault();
              area.value = next.text;
              doc.editText(objectId, (t) =>
                applyLinePrefixDiff(t, prev, next.text));
              area.setSelectionRange(next.selectionStart, next.selectionEnd);
              force((n) =>
                n + 1
              );
            }
            return;
          }
          if (
            e.key === "Enter"
            && !e.shiftKey
            && area.selectionStart === area.selectionEnd
          ) {
            const next = handleListEnter(area.value, area.selectionStart);
            if (next) {
              e.preventDefault();
              area.value = next.text;
              spliceText(doc, objectId, ytext, next.text);
              area.setSelectionRange(next.cursor, next.cursor);
              force((n) => n + 1);
            }
            return;
          }
          if (
            e.key === "Backspace"
            && area.selectionStart === area.selectionEnd
          ) {
            const next = handleListBackspace(area.value, area.selectionStart);
            if (next) {
              e.preventDefault();
              area.value = next.text;
              spliceText(doc, objectId, ytext, next.text);
              area.setSelectionRange(next.cursor, next.cursor);
              force((n) => n + 1);
            }
          }
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={(e) => {
          // Clicking a control inside the floating contextual text toolbar
          // (such as a custom colour input) should not close the text editor.
          const related = e.relatedTarget as HTMLElement | null;
          if (related?.closest(".text-floating-toolbar")) {
            return;
          }
          // The gesture that opened the editor can hand focus back to the page
          // a beat later; take it back rather than reading that as the user
          // clicking away. A real click outside arrives well after the grace
          // period and ends the edit as it should.
          if (performance.now() - openedAt.current < FOCUS_GRACE_MS) {
            areaRef.current?.focus({ preventScroll: true });
            return;
          }
          onFinish();
        }}
      />
    </div>
  );
}

/**
 * Turn a textarea value into a minimal Y.Text splice.
 *
 * Replacing the whole string on every keystroke would work locally but would
 * destroy a concurrent editor's insertions; a prefix/suffix diff produces the
 * insert/delete pair a collaborative text type expects.
 */
function spliceText(
  doc: CanvasDocument,
  objectId: string,
  ytext: Y.Text,
  next: string,
) {
  const prev = ytext.toString();
  if (prev === next) return;
  let start = 0;
  const max = Math.min(prev.length, next.length);
  while (start < max && prev[start] === next[start]) start++;
  let endPrev = prev.length;
  let endNext = next.length;
  while (
    endPrev > start
    && endNext > start
    && prev[endPrev - 1] === next[endNext - 1]
  ) {
    endPrev--;
    endNext--;
  }
  doc.editText(objectId, (t) => {
    if (endPrev > start) t.delete(start, endPrev - start);
    if (endNext > start) t.insert(start, next.slice(start, endNext));
  });
}

function relativePosition(ytext: Y.Text, index: number): Y.RelativePosition {
  return Y.createRelativePositionFromTypeIndex(
    ytext,
    Math.min(index, ytext.length),
  );
}

function absolutePosition(
  doc: CanvasDocument,
  ytext: Y.Text,
  rel: Y.RelativePosition,
  fallback: number,
): number {
  const abs = Y.createAbsolutePositionFromRelativePosition(rel, doc.ydoc);
  return abs && abs.type === ytext ? abs.index : fallback;
}
