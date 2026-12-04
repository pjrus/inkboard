import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { layoutText } from "../../text/textLayout";
import {
  applyLinePrefixDiff,
  BULLET_PREFIX,
  bulletMarkerForDepth,
  handleBulletBackspace,
  handleBulletEnter,
  handleBulletInput,
  handleListBackspace,
  handleListEnter,
  handleListTab,
  isAllBulleted,
  isAllNumbered,
  isBulletLine,
  isNumberedLine,
  parseListLine,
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

describe("nested lists with Tab and Shift+Tab", () => {
  it("indents and outdents nested bullets with Tab / Shift+Tab and updates markers by depth", () => {
    expect(bulletMarkerForDepth(0)).toBe("• ");
    expect(bulletMarkerForDepth(1)).toBe("◦ ");
    expect(bulletMarkerForDepth(2)).toBe("▪ ");
    expect(bulletMarkerForDepth(3)).toBe("• ");

    const base = "• Parent\n• Child";
    const indented = handleListTab(base, 14, 14, false)!;
    expect(indented.text).toBe("• Parent\n  ◦ Child");
    expect(indented.selectionStart).toBe(16);
    expect(parseListLine("  ◦ Child")?.depth).toBe(1);

    // Tab again nests deeper and switches marker to ▪
    const deeper = handleListTab(indented.text, 16, 16, false)!;
    expect(deeper.text).toBe("• Parent\n    ▪ Child");
    expect(parseListLine("    ▪ Child")?.depth).toBe(2);

    // Shift+Tab outdents one level and switches marker back to ◦
    const outdented = handleListTab(deeper.text, 18, 18, true)!;
    expect(outdented.text).toBe("• Parent\n  ◦ Child");
    expect(outdented.selectionStart).toBe(16);

    // Non-list line ignores Tab
    expect(handleListTab("Plain text", 5, 5, false)).toBeNull();
  });

  it("indents and outdents numbered lists with independent per-depth counters", () => {
    const base = "1. First\n2. Sub A\n3. Sub B\n4. Second";
    // Indent lines 2 and 3 together via range selection
    const indented = handleListTab(base, 10, 22, false)!;
    expect(indented.text).toBe("1. First\n  1. Sub A\n  2. Sub B\n2. Second");

    // Outdent line 3 back to top level
    const line3Pos = indented.text.indexOf("Sub B");
    const outdented = handleListTab(indented.text, line3Pos, line3Pos, true)!;
    expect(outdented.text).toBe("1. First\n  1. Sub A\n2. Sub B\n3. Second");
  });

  it("continues nested items on Enter and outdents empty nested items", () => {
    const contBullet = handleListEnter("• Parent\n  ◦ Child", 18)!;
    expect(contBullet.text).toBe("• Parent\n  ◦ Child\n  ◦ ");

    // Enter on empty nested bullet outdents to depth 0 and restores •
    const outdentBullet = handleListEnter("• Parent\n  ◦ ", 13)!;
    expect(outdentBullet.text).toBe("• Parent\n• ");

    // Enter on nested numbered item continues at same depth
    const contNum = handleListEnter("1. Parent\n  1. Child", 20)!;
    expect(contNum.text).toBe("1. Parent\n  1. Child\n  2. ");

    // Enter on empty nested numbered item outdents and renumbers
    const outdentNum = handleListEnter("1. Parent\n  1. Child\n  2. ", 26)!;
    expect(outdentNum.text).toBe("1. Parent\n  1. Child\n2. ");
  });

  it("outdents nested items on Backspace right after the prefix", () => {
    const outBullet = handleListBackspace("• Parent\n  ◦ Child", 13)!;
    expect(outBullet.text).toBe("• Parent\n• Child");
    expect(outBullet.cursor).toBe(11);

    const outNum = handleListBackspace("1. Parent\n  1. Child", 15)!;
    expect(outNum.text).toBe("1. Parent\n2. Child");
    expect(outNum.cursor).toBe(13);
  });

  it("indents both first line and hanging wraps for nested list items in layoutText", () => {
    const measure = (s: string) => s.length * 10;
    const layout = layoutText(
      "  ◦ Nested item that wraps cleanly",
      { width: 160, fontSize: 16, fontFamily: "open-sans", align: "left" },
      measure,
    );
    expect(layout.lines.length).toBeGreaterThan(1);
    expect(layout.lines[0].text.startsWith("◦ ")).toBe(true);
    expect(layout.lines[0].x).toBe(measure("  "));
    expect(layout.lines[1].x).toBe(measure("  ◦ "));
  });

  it("keeps multi-line toggle and outdent selection ranges within bounds", () => {
    const toggledOff = toggleBulletList("• a\n• b\n• c", 0, 11);
    expect(toggledOff.text).toBe("a\nb\nc");
    expect(toggledOff.selectionStart).toBe(0);
    expect(toggledOff.selectionEnd).toBe(toggledOff.text.length);

    const outdented = handleListTab("  ◦ a\n  ◦ b\n  ◦ c", 0, 17, true)!;
    expect(outdented.text).toBe("• a\n• b\n• c");
    expect(outdented.selectionStart).toBe(0);
    expect(outdented.selectionEnd).toBe(outdented.text.length);
  });

  it("preserves Y.Text inline formatting when toggling lists via applyLinePrefixDiff", () => {
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText("t");
    ytext.insert(0, "Alpha", { bold: true });
    ytext.insert(5, "\n", { bold: null });
    ytext.insert(6, "Beta", { italic: true });

    const prev = ytext.toString();
    const next = toggleBulletList(prev).text;
    applyLinePrefixDiff(ytext, prev, next);

    expect(ytext.toString()).toBe("• Alpha\n• Beta");
    const delta = ytext.toDelta() as Array<{
      insert: string;
      attributes?: Record<string, unknown>;
    }>;
    expect(
      delta.some((op) => op.insert === "Alpha" && op.attributes?.bold === true),
    ).toBe(true);
    expect(
      delta.some((op) =>
        op.insert === "Beta" && op.attributes?.italic === true
      ),
    ).toBe(true);
    ydoc.destroy();
  });
});
