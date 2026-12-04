import { describe, expect, it } from "vitest";
import { layoutText } from "../../text/textLayout";
import {
  BULLET_PREFIX,
  handleBulletBackspace,
  handleBulletEnter,
  handleBulletInput,
  handleListBackspace,
  handleListEnter,
  isAllBulleted,
  isAllNumbered,
  isBulletLine,
  isNumberedLine,
  renumberLists,
  toggleBulletList,
  toggleNumberedList,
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

describe("numbered list helpers", () => {
  it("toggles numbered prefixes, converts from bullets, and toggles off", () => {
    const added = toggleNumberedList("Alpha\nBeta\nGamma");
    expect(added.text).toBe("1. Alpha\n2. Beta\n3. Gamma");
    expect(isAllNumbered(added.text)).toBe(true);
    expect(isNumberedLine("1. Alpha")).toBe(true);

    // Converting bullets to numbered replaces "• " with "1. ", "2. "
    const fromBullets = toggleNumberedList("• One\n• Two");
    expect(fromBullets.text).toBe("1. One\n2. Two");

    // Converting numbered back to bullets replaces "1. " with "• "
    const backToBullets = toggleBulletList(fromBullets.text);
    expect(backToBullets.text).toBe("• One\n• Two");

    // Toggling off numbered list strips prefixes
    const removed = toggleNumberedList(added.text);
    expect(removed.text).toBe("Alpha\nBeta\nGamma");
  });

  it("auto-increments on Enter, renumbers subsequent items, and exits on empty item", () => {
    const cont = handleListEnter("1. First", 8);
    expect(cont).toEqual({
      text: "1. First\n2. ",
      cursor: 12,
    });

    // Inserting in the middle of a numbered list renumbers following lines
    const inserted = handleListEnter("1. First\n2. Second", 8);
    expect(inserted).toEqual({
      text: "1. First\n2. \n3. Second",
      cursor: 12,
    });

    // Pressing Enter on an empty numbered item exits the list
    const exited = handleListEnter("1. First\n2. ", 12);
    expect(exited).toEqual({
      text: "1. First\n",
      cursor: 9,
    });
  });

  it("removes numbered prefix on Backspace and renumbers following items", () => {
    const res = handleListBackspace("1. First\n2. Second\n3. Third", 12);
    expect(res).toEqual({
      text: "1. First\nSecond\n1. Third",
      cursor: 9,
    });
    expect(renumberLists("3. A\n7. B").text).toBe("1. A\n2. B");
  });

  it("applies hanging indent to wrapped continuation lines of numbered items", () => {
    const measure = (s: string) => s.length * 10;
    const layout = layoutText(
      "1. One two three four five",
      { width: 120, fontSize: 16, fontFamily: "open-sans", align: "left" },
      measure,
    );
    expect(layout.lines.length).toBeGreaterThan(1);
    expect(layout.lines[0].x).toBe(0);
    expect(layout.lines[1].x).toBe(measure("1. "));
  });
});
