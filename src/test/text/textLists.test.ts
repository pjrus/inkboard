import { describe, expect, it } from "vitest";
import { layoutText } from "../../text/textLayout";
import {
  BULLET_PREFIX,
  handleBulletBackspace,
  handleBulletEnter,
  handleBulletInput,
  isAllBulleted,
  isBulletLine,
  toggleBulletList,
} from "../../text/textLists";

describe("bullet-point list helpers", () => {
  it("toggles bullet prefixes across whole text and preserves selection ranges", () => {
    const added = toggleBulletList("First\nSecond");
    expect(added.text).toBe("• First\n• Second");
    expect(isAllBulleted(added.text)).toBe(true);

    const removed = toggleBulletList(added.text);
    expect(removed.text).toBe("First\nSecond");
    expect(isAllBulleted(removed.text)).toBe(false);

    // Partial selection: only line 2
    const partial = toggleBulletList("Keep plain\nMake bullet", 12, 16);
    expect(partial.text).toBe("Keep plain\n• Make bullet");
    expect(partial.selectionStart).toBe(14);
    expect(partial.selectionEnd).toBe(18);
  });

  it("converts markdown - and * prefixes at line start into bullets", () => {
    expect(handleBulletInput("- ", 2)).toEqual({ text: "• ", cursor: 2 });
    expect(handleBulletInput("Line 1\n* ", 9)).toEqual({
      text: "Line 1\n• ",
      cursor: 9,
    });
    // Mid-line "- " is untouched
    expect(handleBulletInput("a - ", 4)).toBeNull();
  });

  it("continues bullet list on Enter and exits on an empty bullet", () => {
    const cont = handleBulletEnter("• First item", 12);
    expect(cont).toEqual({
      text: "• First item\n• ",
      cursor: 15,
    });

    const exited = handleBulletEnter("• First item\n• ", 15);
    expect(exited).toEqual({
      text: "• First item\n",
      cursor: 13,
    });

    expect(handleBulletEnter("Plain line", 10)).toBeNull();
  });

  it("removes the full bullet prefix on Backspace right after it", () => {
    expect(handleBulletBackspace("• Hello", 2)).toEqual({
      text: "Hello",
      cursor: 0,
    });
    expect(handleBulletBackspace("• Hello", 3)).toBeNull();
    expect(isBulletLine("• Item")).toBe(true);
    expect(isBulletLine("Plain")).toBe(false);
  });

  it("applies hanging indent to wrapped continuation lines of bullet items", () => {
    const measure = (s: string) => s.length * 10;
    const layout = layoutText(
      `${BULLET_PREFIX}One two three four five`,
      { width: 120, fontSize: 16, fontFamily: "open-sans", align: "left" },
      measure,
    );
    expect(layout.lines.length).toBeGreaterThan(1);
    expect(layout.lines[0].x).toBe(0);
    expect(layout.lines[1].x).toBe(measure(BULLET_PREFIX));
  });
});
