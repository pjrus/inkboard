import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { boardRepository } from "../../boards/BoardRepository";
import { CanvasDocument } from "../../document/crdt";
import { DocumentPersistence } from "../../document/persistence";
import type { StrokeObject } from "../../document/schema";
import { nextWidthStep, summarise } from "../../document/strokeCommands";
import { InkboardDB, setDB } from "../../storage/db";
import {
  fontSizeShortcutDirection,
  nextFontSizeStep,
} from "../../text/textCommands";

const stroke = (width: number, color = "#000") => ({
  tool: "pen" as const,
  color,
  width,
  points: [0, 0, 0.7, 10, 10, 0.3],
  bounds: { minX: -width, minY: -width, maxX: 10 + width, maxY: 10 + width },
});

describe("width steps", () => {
  it("steps relative to each width and clamps", () => {
    expect(nextWidthStep(2, 1)).toBe(2.5);
    expect(nextWidthStep(5, 1)).toBe(7);
    expect(nextWidthStep(2.5, -1)).toBe(1.5);
    expect(nextWidthStep(40, 1)).toBe(40);
    expect(nextWidthStep(1, -1)).toBe(0.5);
    expect(nextWidthStep(0.5, -1)).toBe(0.5);
  });

  it("font sizes step through presets, then scale by 1.25 within limits", () => {
    expect(nextFontSizeStep(16, 1)).toBe(18);
    expect(nextFontSizeStep(17, -1)).toBe(16);
    expect(nextFontSizeStep(64, 1)).toBe(80);
    expect(nextFontSizeStep(12, -1)).toBeCloseTo(9.6);
    expect(nextFontSizeStep(200, 1)).toBe(200);
  });

  it("maps Cmd/Ctrl+Shift+. and Cmd/Ctrl+Shift+, to font size directions", () => {
    const base = {
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      key: "",
      code: "",
    };
    expect(
      fontSizeShortcutDirection({
        ...base,
        metaKey: true,
        shiftKey: true,
        key: ">",
        code: "Period",
      }),
    ).toBe(1);
    expect(
      fontSizeShortcutDirection({
        ...base,
        ctrlKey: true,
        shiftKey: true,
        key: "<",
        code: "Comma",
      }),
    ).toBe(-1);
    expect(
      fontSizeShortcutDirection({
        ...base,
        metaKey: true,
        shiftKey: true,
        key: ".",
        code: "Period",
      }),
    ).toBe(1);
    expect(
      fontSizeShortcutDirection({
        ...base,
        metaKey: true,
        shiftKey: false,
        key: ".",
        code: "Period",
      }),
    ).toBeNull();
    expect(
      fontSizeShortcutDirection({
        ...base,
        metaKey: true,
        shiftKey: true,
        altKey: true,
        key: ">",
        code: "Period",
      }),
    ).toBeNull();
  });
  it("summarises mixed values", () => {
    expect(summarise([4, 4])).toEqual({ value: 4, mixed: false });
    expect(summarise([4, 7])).toEqual({ value: null, mixed: true });
  });
});

describe("stroke property commands", () => {
  it("changes width 2 -> 6 for all selected strokes as one undo step, keeping pressure", () => {
    const d = new CanvasDocument();
    const ids = [d.addStroke(stroke(2)).id, d.addStroke(stroke(2)).id];
    d.setStrokeWidth(ids, 6);
    for (const id of ids) {
      const s = d.get(id) as StrokeObject;
      expect(s.width).toBe(6);
      expect(s.points).toEqual([0, 0, 0.7, 10, 10, 0.3]);
      expect(s.bounds.maxX).toBe(16);
      expect(s.color).toBe("#000");
    }
    d.undo();
    expect((d.get(ids[0]) as StrokeObject).width).toBe(2);
    expect((d.get(ids[1]) as StrokeObject).width).toBe(2);
    d.redo();
    expect((d.get(ids[0]) as StrokeObject).width).toBe(6);
  });

  it("adjusts mixed widths relative to each stroke", () => {
    const d = new CanvasDocument();
    const a = d.addStroke(stroke(2)).id;
    const b = d.addStroke(stroke(5)).id;
    d.adjustStrokeWidths([a, b], 1);
    expect((d.get(a) as StrokeObject).width).toBe(2.5);
    expect((d.get(b) as StrokeObject).width).toBe(7);
    d.adjustStrokeWidths([a, b], -1);
    // Steps land on the shared scale, so 2.5 -> 1.5 and 7 -> 4.
    expect((d.get(a) as StrokeObject).width).toBe(1.5);
    expect((d.get(b) as StrokeObject).width).toBe(4);
  });

  it("moves strokes as a group and undoes in one step", () => {
    const d = new CanvasDocument();
    const ids = [
      d.addStroke(stroke(2)).id,
      d.addStroke(stroke(2)).id,
      d.addStroke(stroke(2)).id,
    ];
    d.translateObjects(ids, 100, -50);
    for (const id of ids) {
      const s = d.get(id) as StrokeObject;
      expect(s.points).toEqual([100, -50, 0.7, 110, -40, 0.3]);
      expect(s.bounds.minX).toBe(98);
    }
    d.undo();
    for (const id of ids) expect((d.get(id) as StrokeObject).points[0]).toBe(0);
  });

  it("changes colour and syncs property edits to a remote replica", () => {
    const a = new CanvasDocument();
    const b = new CanvasDocument();
    const id = a.addStroke(stroke(2)).id;
    b.applyUpdate(Y.encodeStateAsUpdate(a.ydoc));
    a.setStrokeWidth([id], 8);
    a.updateObjects([id], { color: "#f00" });
    b.applyUpdate(Y.encodeStateAsUpdate(a.ydoc));
    const remote = b.get(id) as StrokeObject;
    expect(remote.width).toBe(8);
    expect(remote.color).toBe("#f00");
  });
});

describe("edited widths persist", () => {
  let n = 0;
  beforeEach(() => setDB(new InkboardDB(`lasso-${Date.now()}-${n++}`)));

  it("survives reload", async () => {
    const board = await boardRepository.create("W");
    const d1 = new CanvasDocument();
    const p1 = new DocumentPersistence(board.id, d1);
    p1.start();
    const id = d1.addStroke(stroke(2)).id;
    d1.setStrokeWidth([id], 8);
    await p1.destroy();

    const d2 = new CanvasDocument();
    await new DocumentPersistence(board.id, d2).load();
    expect((d2.get(id) as StrokeObject).width).toBe(8);
  });
});
