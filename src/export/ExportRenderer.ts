import {
  BlendMode,
  clip,
  degrees,
  endPath,
  lineTo,
  moveTo,
  type PDFDocument,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  popGraphicsState,
  pushGraphicsState,
  rgb,
} from "pdf-lib";
import { fullImageLocalRect } from "../canvas/imageCrop";
import { strokeAlpha, strokeOutline } from "../canvas/strokeGeometry";
import {
  cellIndex,
  getCellStyle,
  TABLE_CELL_PAD_X,
  tableHeight,
  tableWidth,
} from "../canvas/tableGeometry";
import {
  objectCenter,
  objectCorners,
  rotatePoint,
  transformedBounds,
} from "../canvas/transform";
import {
  type CanvasObject,
  type FontFamilyId,
  type ImageObject,
  type StrokeObject,
  type TableObject,
  type TextObject,
  unpackPoints,
} from "../document/schema";
import { getDB } from "../storage/db";
import { fontVariantKey, loadFontBytes } from "../text/fontLoader";
import { type FontStyleOptions, getFont } from "../text/fonts";
import { mapLineOffsets, sliceRuns } from "../text/textFormatting";
import { layoutText } from "../text/textLayout";
import { overlaps } from "./exportBounds";
import {
  contentRect,
  contentX,
  contentY,
  type PageGeometry,
  svgAnchor,
  toPdf,
} from "./exportCoordinates";

/**
 * Draws persistent canvas objects onto a PDF page.
 *
 * Nothing here knows about the application UI: toolbars, selection outlines,
 * lasso paths, handles, cursors and the zoom chip simply do not exist in this
 * pipeline, which is why exports can never contain them.
 *
 * Output stays vector wherever it can - handwriting as filled paths from the
 * same perfect-freehand geometry the screen uses, text as real embedded text -
 * with images (imported PDF pages included) placed as their stored bitmaps. That
 * keeps exports sharp, small and searchable rather than one giant bitmap.
 */
export class ExportResources {
  private fonts = new Map<string, PDFFont>();
  private images = new Map<string, PDFImage | null>();

  constructor(private readonly pdf: PDFDocument) {}

  async font(id: FontFamilyId, style?: FontStyleOptions): Promise<PDFFont> {
    const family = getFont(id).id;
    const key = `${family}:${fontVariantKey(style)}`;
    const hit = this.fonts.get(key);
    if (hit) return hit;
    // Subsetting keeps a four-font export in the tens of kilobytes; the bytes
    // are the same self-hosted files the canvas renders with, so the exported
    // PDF looks right on a machine that has none of these fonts installed.
    const font = await this.pdf.embedFont(await loadFontBytes(family, style), {
      subset: true,
    });
    this.fonts.set(key, font);
    return font;
  }

  /** Embedded image bitmap, or null when its asset is missing. */
  async image(assetId: string): Promise<PDFImage | null> {
    if (this.images.has(assetId)) return this.images.get(assetId)!;
    let image: PDFImage | null = null;
    try {
      const rec = await getDB().assets.get(assetId);
      if (rec) {
        const bytes = new Uint8Array(await rec.blob.arrayBuffer());
        image = rec.mimeType === "image/png"
          ? await this.pdf.embedPng(bytes)
          : await this.pdf.embedJpg(bytes);
      }
    } catch (err) {
      console.error("Could not embed page image", assetId, err);
    }
    this.images.set(assetId, image);
    return image;
  }
}

/** Objects that touch this page's world rectangle, in draw order. */
export function objectsOnPage(
  objects: CanvasObject[],
  geometry: PageGeometry,
): CanvasObject[] {
  const order = { image: 0, table: 1, stroke: 2, text: 3 } as const;
  return objects
    .filter((o) => overlaps(transformedBounds(o), geometry.source))
    .sort((a, b) => order[a.type] - order[b.type] || a.createdAt - b.createdAt);
}

export async function renderPage(
  page: PDFPage,
  objects: CanvasObject[],
  geometry: PageGeometry,
  resources: ExportResources,
): Promise<void> {
  const rect = contentRect(geometry);
  // Clip to the page's slice of the world so an object spanning a page break
  // is cut cleanly instead of bleeding into the margins.
  page.pushOperators(
    pushGraphicsState(),
    moveTo(rect.x, rect.y),
    lineTo(rect.x + rect.width, rect.y),
    lineTo(rect.x + rect.width, rect.y + rect.height),
    lineTo(rect.x, rect.y + rect.height),
    clip(),
    endPath(),
  );

  for (const object of objectsOnPage(objects, geometry)) {
    if (object.type === "image") {
      await drawImage(page, object, geometry, resources);
    } else if (object.type === "table") {
      await drawTable(page, object, geometry, resources);
    } else if (object.type === "stroke") drawStroke(page, object, geometry);
    else await drawText(page, object, geometry, resources);
  }

  page.pushOperators(popGraphicsState());
}

/**
 * World rotation to a pdf-lib angle.
 *
 * The canvas turns clockwise about a y-down axis; PDF measures anticlockwise
 * about a y-up one, so the same visual rotation is the negated angle here.
 */
function pdfRotation(radians: number) {
  return degrees((-radians * 180) / Math.PI);
}

async function drawImage(
  page: PDFPage,
  obj: ImageObject,
  g: PageGeometry,
  resources: ExportResources,
) {
  const image = await resources.image(obj.assetId);
  if (!image) return;
  const angle = obj.rotation ?? 0;
  const center = objectCenter(obj);
  const full = fullImageLocalRect(obj);
  const cropped = Boolean(obj.crop);

  if (cropped) {
    const [c0, c1, c2, c3] = objectCorners(obj).map((c) => toPdf(g, c.x, c.y));
    page.pushOperators(
      pushGraphicsState(),
      moveTo(c0.x, c0.y),
      lineTo(c1.x, c1.y),
      lineTo(c2.x, c2.y),
      lineTo(c3.x, c3.y),
      clip(),
      endPath(),
    );
  }

  // drawImage anchors at the image's bottom-left corner and rotates about it,
  // so the corner is rotated into place first and the angle applied there.
  // The stored bitmap is never re-rendered: rotation and crop are transforms.
  const corner = rotatePoint(
    { x: full.x, y: full.y + full.height },
    center,
    angle,
  );
  const bottomLeft = toPdf(g, corner.x, corner.y);
  page.drawImage(image, {
    x: bottomLeft.x,
    y: bottomLeft.y,
    width: full.width * g.scale,
    height: full.height * g.scale,
    rotate: pdfRotation(angle),
  });

  if (cropped) {
    page.pushOperators(popGraphicsState());
  }
}

function drawStroke(page: PDFPage, stroke: StrokeObject, g: PageGeometry) {
  const points = unpackPoints(stroke.points);
  const outline = strokeOutline(points, stroke.tool, stroke.width);
  if (outline.length < 3) return;
  const anchor = svgAnchor(g);
  page.drawSvgPath(outlineToSvgPath(outline, g), {
    x: anchor.x,
    y: anchor.y,
    scale: 1,
    color: pdfColor(stroke.color),
    // Matches the on-screen translucency so pen, pencil and highlighter stay
    // visibly different in the export.
    opacity: strokeAlpha(stroke.tool),
    blendMode: stroke.tool === "highlighter"
      ? BlendMode.Multiply
      : BlendMode.Normal,
  });
}

/**
 * Export a table as vector grid lines, optional fills, and embedded searchable
 * cell text, preserving rotation to match the canvas renderer.
 */
async function drawTable(
  page: PDFPage,
  table: TableObject,
  g: PageGeometry,
  resources: ExportResources,
) {
  const w = tableWidth(table);
  const h = tableHeight(table);
  const angle = table.rotation ?? 0;
  const centre = objectCenter(table);
  const mapPt = (wx: number, wy: number) => {
    const p = angle === 0
      ? { x: wx, y: wy }
      : rotatePoint({ x: wx, y: wy }, centre, angle);
    return toPdf(g, p.x, p.y);
  };

  if (table.backgroundColor && table.backgroundColor !== "transparent") {
    const bl = mapPt(table.x, table.y + h);
    page.drawRectangle({
      x: bl.x,
      y: bl.y,
      width: w * g.scale,
      height: h * g.scale,
      color: pdfColor(table.backgroundColor),
      rotate: pdfRotation(angle),
    });
  }

  if (table.headerRow && table.rows > 0) {
    const hh = table.rowHeights[0] ?? 44;
    const bl = mapPt(table.x, table.y + hh);
    page.drawRectangle({
      x: bl.x,
      y: bl.y,
      width: w * g.scale,
      height: hh * g.scale,
      color: pdfColor(table.headerBackground ?? "#e5e7eb"),
      opacity: table.headerBackground ? 1 : 0.45,
      rotate: pdfRotation(angle),
    });
  }

  // Per-cell background fills
  if (table.cellStyles) {
    let fy = table.y;
    for (let r = 0; r < table.rows; r++) {
      const rh = table.rowHeights[r] ?? 44;
      let fx = table.x;
      for (let c = 0; c < table.cols; c++) {
        const cw = table.colWidths[c] ?? 140;
        const bg = getCellStyle(table, r, c)?.backgroundColor;
        if (bg && bg !== "transparent") {
          const bl = mapPt(fx, fy + rh);
          page.drawRectangle({
            x: bl.x,
            y: bl.y,
            width: cw * g.scale,
            height: rh * g.scale,
            color: pdfColor(bg),
            rotate: pdfRotation(angle),
          });
        }
        fx += cw;
      }
      fy += rh;
    }
  }

  const border = pdfColor(table.borderColor);
  const thickness = Math.max(0.75, 1.5 * g.scale);

  // Horizontal grid lines (including top & bottom borders)
  let accY = table.y;
  for (let r = 0; r <= table.rows; r++) {
    page.drawLine({
      start: mapPt(table.x, accY),
      end: mapPt(table.x + w, accY),
      thickness: table.headerRow && r === 1 ? thickness * 1.3 : thickness,
      color: border,
    });
    if (r < table.rows) accY += table.rowHeights[r] ?? 44;
  }

  // Vertical grid lines (including left & right borders)
  let accX = table.x;
  for (let c = 0; c <= table.cols; c++) {
    page.drawLine({
      start: mapPt(accX, table.y),
      end: mapPt(accX, table.y + h),
      thickness,
      color: border,
    });
    if (c < table.cols) accX += table.colWidths[c] ?? 140;
  }

  // Cell text
  let cy = table.y;
  for (let r = 0; r < table.rows; r++) {
    const rh = table.rowHeights[r] ?? 44;
    const isHeader = Boolean(table.headerRow && r === 0);
    let cx = table.x;
    for (let c = 0; c < table.cols; c++) {
      const cw = table.colWidths[c] ?? 140;
      const raw = table.cells[cellIndex(table.cols, r, c)] ?? "";
      if (raw !== "") {
        const style = getCellStyle(table, r, c);
        const cellFontFamily = style?.fontFamily ?? table.fontFamily;
        const cellFontSize = style?.fontSize ?? table.fontSize;
        const cellColor = pdfColor(style?.color ?? table.color);
        const cellAlign = style?.textAlign ?? "left";
        const size = cellFontSize * g.scale;
        const effectiveLineFontSize = style?.runs && style.runs.length > 0
          ? Math.max(
            cellFontSize,
            ...style.runs.map((run) => run.fontSize ?? cellFontSize),
          )
          : cellFontSize;
        const lineHeight = effectiveLineFontSize * 1.3;

        const p0 = mapPt(cx + 2, cy + 2);
        const p1 = mapPt(cx + cw - 2, cy + 2);
        const p2 = mapPt(cx + cw - 2, cy + rh - 2);
        const p3 = mapPt(cx + 2, cy + rh - 2);
        page.pushOperators(
          pushGraphicsState(),
          moveTo(p0.x, p0.y),
          lineTo(p1.x, p1.y),
          lineTo(p2.x, p2.y),
          lineTo(p3.x, p3.y),
          clip(),
          endPath(),
        );
        const lines = raw.split("\n");
        const totalTextH = lines.length * lineHeight;
        const startY = lines.length === 1
          ? cy + rh / 2 + cellFontSize * 0.32
          : cy
            + Math.max(
              8 + cellFontSize,
              (rh - totalTextH) / 2 + cellFontSize,
            );

        if (style?.runs && style.runs.length > 0) {
          const offsets = mapLineOffsets(raw, lines);
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line === "") continue;
            const slices = sliceRuns(style.runs, offsets[i], line.length);
            const resolved = await Promise.all(
              slices.map(async (run) => {
                const runFontFamily = run.fontFamily ?? cellFontFamily;
                const runFontSize = run.fontSize ?? cellFontSize;
                const runSize = runFontSize * g.scale;
                const runColor = run.color ? pdfColor(run.color) : cellColor;
                const font = await resources.font(runFontFamily, {
                  bold: Boolean(run.bold || isHeader),
                  italic: Boolean(run.italic),
                });
                const text = safeText(font, run.text);
                const worldW = safeWidth(font, text, runSize) / g.scale;
                return {
                  run,
                  font,
                  text,
                  worldW,
                  runSize,
                  runFontSize,
                  runColor,
                };
              }),
            );
            const totalWorldW = resolved.reduce((s, x) => s + x.worldW, 0);
            let cursorX = cx + TABLE_CELL_PAD_X;
            if (cellAlign === "center") {
              cursorX = cx + Math.max(TABLE_CELL_PAD_X, (cw - totalWorldW) / 2);
            } else if (cellAlign === "right") {
              cursorX = cx + Math.max(
                TABLE_CELL_PAD_X,
                cw - TABLE_CELL_PAD_X - totalWorldW,
              );
            }
            const baseY = startY + i * lineHeight;
            for (const item of resolved) {
              const pos = mapPt(cursorX, baseY);
              page.drawText(item.text, {
                x: pos.x,
                y: pos.y,
                size: item.runSize,
                font: item.font,
                color: item.runColor,
                rotate: pdfRotation(angle),
              });
              if (item.run.underline) {
                const uOffset = Math.max(1, item.runFontSize * 0.12);
                const uThick = Math.max(
                  0.75,
                  item.runFontSize * 0.06 * g.scale,
                );
                page.drawLine({
                  start: mapPt(cursorX, baseY + uOffset),
                  end: mapPt(cursorX + item.worldW, baseY + uOffset),
                  thickness: uThick,
                  color: item.runColor,
                });
              }
              cursorX += item.worldW;
            }
          }
        } else {
          const cellFont = await resources.font(cellFontFamily, {
            bold: Boolean(style?.bold || isHeader),
            italic: Boolean(style?.italic),
          });
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line === "") continue;
            const safe = safeText(cellFont, line);
            const worldW = safeWidth(cellFont, safe, size) / g.scale;
            let textX = cx + TABLE_CELL_PAD_X;
            if (cellAlign === "center") {
              textX = cx + Math.max(TABLE_CELL_PAD_X, (cw - worldW) / 2);
            } else if (cellAlign === "right") {
              textX = cx + Math.max(
                TABLE_CELL_PAD_X,
                cw - TABLE_CELL_PAD_X - worldW,
              );
            }
            const baseY = startY + i * lineHeight;
            const pos = mapPt(textX, baseY);
            page.drawText(safe, {
              x: pos.x,
              y: pos.y,
              size,
              font: cellFont,
              color: cellColor,
              rotate: pdfRotation(angle),
            });
            if (style?.underline) {
              const uOffset = Math.max(1, cellFontSize * 0.12);
              const uThick = Math.max(0.75, cellFontSize * 0.06 * g.scale);
              page.drawLine({
                start: mapPt(textX, baseY + uOffset),
                end: mapPt(textX + worldW, baseY + uOffset),
                thickness: uThick,
                color: cellColor,
              });
            }
          }
        }
        page.pushOperators(popGraphicsState());
      }
      cx += cw;
    }
    cy += rh;
  }
}

async function drawText(
  page: PDFPage,
  text: TextObject,
  g: PageGeometry,
  resources: ExportResources,
) {
  if (text.text === "") return;
  const font = await resources.font(text.fontFamily);
  const size = text.fontSize * g.scale;
  const width = text.width * g.scale;
  // Wrapping uses the embedded font's own metrics, running the same algorithm
  // the canvas uses, so exported lines break where the screen broke them.
  const measure = (t: string) => safeWidth(font, t, size);
  const layout = layoutText(
    text.text,
    {
      width,
      fontSize: size,
      fontFamily: text.fontFamily,
      align: text.textAlign,
    },
    measure,
  );
  const left = contentX(g, text.x);
  const top = contentY(g, text.y);
  const color = pdfColor(text.color);
  const angle = text.rotation ?? 0;
  // The box turns as a unit: each line keeps its wrapped position and is
  // rotated about the box's centre, so the exported text reads exactly as the
  // canvas draws it.
  const centre = objectCenter(text);
  const pivot = { x: contentX(g, centre.x), y: contentY(g, centre.y) };

  if (text.backgroundColor && text.backgroundColor !== "transparent") {
    const worldHeight = layout.height / g.scale;
    const corner = rotatePoint(
      { x: text.x, y: text.y + worldHeight },
      centre,
      angle,
    );
    const bottomLeft = toPdf(g, corner.x, corner.y);
    page.drawRectangle({
      x: bottomLeft.x,
      y: bottomLeft.y,
      width,
      height: layout.height,
      color: pdfColor(text.backgroundColor),
      rotate: pdfRotation(angle),
    });
  }
  if (text.runs && text.runs.length > 0) {
    const offsets = mapLineOffsets(
      text.text,
      layout.lines.map((l) => l.text),
    );
    const underlineThickness = Math.max(0.75, size * 0.06);
    const underlineOffset = Math.max(1, size * 0.12);
    const align = text.textAlign ?? "left";
    for (let i = 0; i < layout.lines.length; i++) {
      const line = layout.lines[i];
      if (line.text === "") continue;
      const slices = sliceRuns(text.runs, offsets[i], line.text.length);
      const resolved = await Promise.all(
        slices.map(async (run) => {
          const runFont = await resources.font(text.fontFamily, run);
          const safe = safeText(runFont, run.text);
          const w = safeWidth(runFont, safe, size);
          return { run, runFont, safe, w };
        }),
      );
      let cursorX = left + line.x;
      if (align === "center" || align === "right") {
        const actualWidth = resolved.reduce((acc, r) => acc + r.w, 0);
        cursorX = align === "center"
          ? left + Math.max(0, (width - actualWidth) / 2)
          : left + Math.max(0, width - actualWidth);
      }
      for (const { run, runFont, safe, w } of resolved) {
        const anchor = rotatePoint(
          { x: cursorX, y: top + line.baseline },
          pivot,
          angle,
        );
        page.drawText(safe, {
          x: anchor.x,
          y: g.pageHeight - anchor.y,
          size,
          font: runFont,
          color,
          rotate: pdfRotation(angle),
        });
        if (run.underline) {
          const startPt = rotatePoint(
            { x: cursorX, y: top + line.baseline + underlineOffset },
            pivot,
            angle,
          );
          const endPt = rotatePoint(
            { x: cursorX + w, y: top + line.baseline + underlineOffset },
            pivot,
            angle,
          );
          page.drawLine({
            start: { x: startPt.x, y: g.pageHeight - startPt.y },
            end: { x: endPt.x, y: g.pageHeight - endPt.y },
            thickness: underlineThickness,
            color,
          });
        }
        cursorX += w;
      }
    }
  } else {
    for (const line of layout.lines) {
      if (line.text === "") continue;
      const anchor = rotatePoint(
        { x: left + line.x, y: top + line.baseline },
        pivot,
        angle,
      );
      page.drawText(safeText(font, line.text), {
        x: anchor.x,
        y: g.pageHeight - anchor.y,
        size,
        font,
        color,
        rotate: pdfRotation(angle),
      });
    }
  }
}

/**
 * The perfect-freehand outline, smoothed through midpoints exactly as the
 * canvas renderer does, expressed as an SVG path in content space.
 */
function outlineToSvgPath(outline: number[][], g: PageGeometry): string {
  const px = (x: number) => contentX(g, x).toFixed(2);
  const py = (y: number) => contentY(g, y).toFixed(2);
  const parts: string[] = [`M ${px(outline[0][0])} ${py(outline[0][1])}`];
  for (let i = 1; i < outline.length; i++) {
    const [x1, y1] = outline[i];
    const [x2, y2] = outline[(i + 1) % outline.length];
    parts.push(
      `Q ${px(x1)} ${py(y1)} ${px((x1 + x2) / 2)} ${py((y1 + y2) / 2)}`,
    );
  }
  parts.push("Z");
  return parts.join(" ");
}

/** Characters outside the embedded subset must not abort a whole export. */
function safeText(font: PDFFont, text: string): string {
  try {
    font.widthOfTextAtSize(text, 12);
    return text;
  } catch {
    // Fall back nested bullet glyphs (◦, ▪) to ASCII/bullet when a font subset
    // lacks them, then replace any remaining unsupported glyphs with "?".
    const normalized = text.replace(/◦/g, "o").replace(/▪/g, "-");
    try {
      font.widthOfTextAtSize(normalized, 12);
      return normalized;
    } catch {
      // Latin-1 plus Latin Extended-A/B, which the bundled subsets cover.
      const latin = normalized.replace(/[^\u0020-\u007E\u00A0-\u024F]/g, "?");
      try {
        font.widthOfTextAtSize(latin, 12);
        return latin;
      } catch {
        return normalized.replace(/[^\u0020-\u007E]/g, "?");
      }
    }
  }
}

function safeWidth(font: PDFFont, text: string, size: number): number {
  try {
    return font.widthOfTextAtSize(text, size);
  } catch {
    return font.widthOfTextAtSize(safeText(font, text), size);
  }
}

/** #rgb / #rrggbb / #rrggbbaa / rgb() to a pdf-lib colour. Unknown formats render black. */
export function pdfColor(css: string) {
  const c = css.trim();
  let r = 0,
    gr = 0,
    b = 0;
  if (/^#[0-9a-f]{3,4}$/i.test(c)) {
    r = parseInt(c[1] + c[1], 16);
    gr = parseInt(c[2] + c[2], 16);
    b = parseInt(c[3] + c[3], 16);
  } else if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(c)) {
    r = parseInt(c.slice(1, 3), 16);
    gr = parseInt(c.slice(3, 5), 16);
    b = parseInt(c.slice(5, 7), 16);
  } else {
    const m = c.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
    if (m) {
      r = Math.min(255, Math.max(0, Number(m[1])));
      gr = Math.min(255, Math.max(0, Number(m[2])));
      b = Math.min(255, Math.max(0, Number(m[3])));
    }
  }
  return rgb(r / 255, gr / 255, b / 255);
}
