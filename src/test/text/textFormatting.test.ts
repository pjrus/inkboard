import { describe, expect, it } from "vitest";
import { CanvasDocument } from "../../document/crdt";
import type { TextObject } from "../../document/schema";
import {
  activeFormatInRange,
  mapLineOffsets,
  runsFromDelta,
  sliceRuns,
} from "../../text/textFormatting";

describe("inline text formatting (bold, italic, underline)", () => {
  it("normalizes Y.Text deltas into runs and detects active formats in ranges", () => {
    expect(runsFromDelta([{ insert: "Plain text" }])).toBeUndefined();

    const runs = runsFromDelta([
      { insert: "Hello " },
      { insert: "bold", attributes: { bold: true } },
      { insert: " " },
      {
        insert: "both",
        attributes: { bold: true, italic: true, underline: true },
      },
    ])!;
    expect(runs).toEqual([
      { text: "Hello " },
      { text: "bold", bold: true },
      { text: " " },
      { text: "both", bold: true, italic: true, underline: true },
    ]);

    // Inside "bold"
    expect(activeFormatInRange(runs, 6, 10)).toEqual({
      bold: true,
      italic: false,
      underline: false,
    });
    // Spanning "Hello " and "bold" -> bold is NOT active across the whole range
    expect(activeFormatInRange(runs, 0, 10)).toEqual({
      bold: false,
      italic: false,
      underline: false,
    });
    // Inside "both"
    expect(activeFormatInRange(runs, 11, 15)).toEqual({
      bold: true,
      italic: true,
      underline: true,
    });
  });

  it("slices runs cleanly across wrapped lines", () => {
    const runs = [
      { text: "Hello " },
      { text: "styled world", bold: true, underline: true },
    ];
    const offsets = mapLineOffsets("Hello styled world", [
      "Hello styled",
      "world",
    ]);
    expect(offsets).toEqual([0, 13]);
    expect(sliceRuns(runs, offsets[0], 12)).toEqual([
      { text: "Hello " },
      { text: "styled", bold: true, underline: true },
    ]);
    expect(sliceRuns(runs, offsets[1], 5)).toEqual([
      { text: "world", bold: true, underline: true },
    ]);
  });

  it("formats ranges in CanvasDocument with undo/redo and preserves runs on clone", () => {
    const doc = new CanvasDocument();
    const obj = doc.addText({
      x: 10,
      y: 20,
      width: 300,
      text: "Hello world",
      fontFamily: "open-sans",
      fontSize: 20,
      color: "#1b1b1f",
    });

    doc.formatText(obj.id, 6, 5, { bold: true, italic: true, underline: true });
    const formatted = doc.get(obj.id) as TextObject;
    expect(formatted.runs).toEqual([
      { text: "Hello " },
      { text: "world", bold: true, italic: true, underline: true },
    ]);

    const [cloneId] = doc.cloneObjects([formatted], 20, 20);
    const cloned = doc.get(cloneId) as TextObject;
    expect(cloned.runs).toEqual(formatted.runs);

    // Undo clone, then undo format
    doc.undo();
    doc.undo();
    expect((doc.get(obj.id) as TextObject).runs).toBeUndefined();
  });
});
