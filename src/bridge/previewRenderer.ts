import { pencilFill } from "../canvas/pencilGrain";
import { strokeAlpha, strokeOutline } from "../canvas/strokeGeometry";
import {
  cellIndex,
  getCellStyle,
  TABLE_CELL_PAD_X,
  TABLE_CELL_PAD_Y,
  tableHeight,
  tableWidth,
} from "../canvas/tableGeometry";
import { objectCenter } from "../canvas/transform";
import type { CanvasDocument } from "../document/crdt";
import {
  type ImageObject,
  type StrokeObject,
  type TableObject,
  type TextObject,
  unpackPoints,
} from "../document/schema";
import {
  boundsHeight,
  boundsWidth,
  contentBounds,
} from "../export/exportBounds";
import { getDB } from "../storage/db";
import { canvasFont } from "../text/fonts";
import { mapLineOffsets, sliceRuns } from "../text/textFormatting";
import { measureText } from "../text/textMeasure";

export interface BoardPreviewResult {
  dataBase64: string;
  mimeType: "image/png";
  width: number;
  height: number;
}

/**
 * Render the board's content bounds to an offscreen PNG for the
 * `inkboard://boards/{boardId}/preview` MCP resource.
 */
export async function renderBoardPreview(
  doc: CanvasDocument,
  maxDimension = 1200,
): Promise<BoardPreviewResult> {
  if (typeof document === "undefined") {
    throw new Error("PNG preview rendering requires a browser DOM context.");
  }

  const all = doc.getAll();
  const bounds = contentBounds(all, 40) ?? {
    minX: -400,
    minY: -300,
    maxX: 400,
    maxY: 300,
  };
  const safeMaxDim = Number.isFinite(maxDimension)
    ? Math.min(4096, Math.max(64, Math.round(maxDimension)))
    : 1200;
  const worldW = Math.max(1, boundsWidth(bounds));
  const worldH = Math.max(1, boundsHeight(bounds));
  const scale = Math.min(1, safeMaxDim / Math.max(worldW, worldH));
  const pxW = Math.max(1, Math.round(worldW * scale));
  const pxH = Math.max(1, Math.round(worldH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = pxW;
  canvas.height = pxH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not acquire 2D canvas context for board preview.");
  }

  ctx.fillStyle = doc.getBackground();
  ctx.fillRect(0, 0, pxW, pxH);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-bounds.minX, -bounds.minY);

  const images: ImageObject[] = [];
  const strokes: StrokeObject[] = [];
  const tables: TableObject[] = [];
  const texts: TextObject[] = [];
  for (const o of all) {
    if (o.type === "image") images.push(o);
    else if (o.type === "stroke") strokes.push(o);
    else if (o.type === "table") tables.push(o);
    else if (o.type === "text") texts.push(o);
  }
  images.sort(
    (a, b) =>
      a.createdAt - b.createdAt || (a.pageNumber ?? 0) - (b.pageNumber ?? 0),
  );
  strokes.sort((a, b) => a.createdAt - b.createdAt);
  tables.sort((a, b) => a.createdAt - b.createdAt);
  texts.sort((a, b) => a.createdAt - b.createdAt);

  for (const img of images) {
    await drawImage(ctx, img);
  }
  for (const table of tables) {
    drawTable(ctx, table);
  }
  for (const stroke of strokes) {
    drawStroke(ctx, stroke);
  }
  for (const text of texts) {
    drawText(ctx, text);
  }

  ctx.restore();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error("Canvas PNG encoding failed."));
    }, "image/png");
  });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return {
    dataBase64: bytesToBase64(bytes),
    mimeType: "image/png",
    width: pxW,
    height: pxH,
  };
}

async function drawImage(
  ctx: CanvasRenderingContext2D,
  obj: ImageObject,
): Promise<void> {
  const rec = await getDB().assets.get(obj.assetId);
  if (!rec) return;
  const bitmap = await createImageBitmap(rec.blob);
  try {
    const angle = obj.rotation ?? 0;
    const c = objectCenter(obj);
    ctx.save();
    if (angle !== 0) {
      ctx.translate(c.x, c.y);
      ctx.rotate(angle);
      ctx.translate(-c.x, -c.y);
    }
    if (obj.crop) {
      ctx.drawImage(
        bitmap,
        obj.crop.x * bitmap.width,
        obj.crop.y * bitmap.height,
        obj.crop.width * bitmap.width,
        obj.crop.height * bitmap.height,
        obj.x,
        obj.y,
        obj.width,
        obj.height,
      );
    } else {
      ctx.drawImage(bitmap, obj.x, obj.y, obj.width, obj.height);
    }
    ctx.restore();
  } finally {
    bitmap.close();
  }
}

function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: StrokeObject,
): void {
  const pts = unpackPoints(stroke.points);
  const outline = strokeOutline(pts, stroke.tool, stroke.width);
  if (outline.length === 0) return;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(outline[0][0], outline[0][1]);
  for (let i = 1; i < outline.length; i++) {
    const [x1, y1] = outline[i];
    const [x2, y2] = outline[(i + 1) % outline.length];
    ctx.quadraticCurveTo(x1, y1, (x1 + x2) / 2, (y1 + y2) / 2);
  }
  ctx.closePath();
  ctx.fillStyle = stroke.tool === "pencil"
    ? pencilFill(ctx, stroke.color)
    : stroke.color;
  ctx.globalAlpha = strokeAlpha(stroke.tool);
  if (stroke.tool === "highlighter") {
    ctx.globalCompositeOperation = "multiply";
  }
  ctx.fill();
  ctx.restore();
}

function drawTable(ctx: CanvasRenderingContext2D, table: TableObject): void {
  const totalW = tableWidth(table);
  const totalH = tableHeight(table);
  const angle = table.rotation ?? 0;
  const c = objectCenter(table);

  ctx.save();
  if (angle !== 0) {
    ctx.translate(c.x, c.y);
    ctx.rotate(angle);
    ctx.translate(-c.x, -c.y);
  }

  if (table.backgroundColor && table.backgroundColor !== "transparent") {
    ctx.fillStyle = table.backgroundColor;
    ctx.fillRect(table.x, table.y, totalW, totalH);
  }

  if (table.headerRow && table.rowHeights.length > 0) {
    ctx.fillStyle = table.headerBackground ?? "rgba(128,128,128,0.14)";
    ctx.fillRect(table.x, table.y, totalW, table.rowHeights[0]);
  }

  if (table.cellStyles) {
    let fy = table.y;
    for (let r = 0; r < table.rows; r++) {
      const rh = table.rowHeights[r] ?? 44;
      let fx = table.x;
      for (let c = 0; c < table.cols; c++) {
        const cw = table.colWidths[c] ?? 140;
        const bg = getCellStyle(table, r, c)?.backgroundColor;
        if (bg && bg !== "transparent") {
          ctx.fillStyle = bg;
          ctx.fillRect(fx, fy, cw, rh);
        }
        fx += cw;
      }
      fy += rh;
    }
  }

  ctx.strokeStyle = table.borderColor ?? table.color;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(table.x, table.y, totalW, totalH);

  let cx = table.x;
  for (let col = 0; col < table.cols - 1; col++) {
    cx += table.colWidths[col] ?? 140;
    ctx.beginPath();
    ctx.moveTo(cx, table.y);
    ctx.lineTo(cx, table.y + totalH);
    ctx.stroke();
  }
  let ry = table.y;
  for (let row = 0; row < table.rows - 1; row++) {
    ry += table.rowHeights[row] ?? 44;
    ctx.beginPath();
    ctx.moveTo(table.x, ry);
    ctx.lineTo(table.x + totalW, ry);
    ctx.stroke();
  }
  if (table.headerRow && table.rows > 1) {
    const headerY = table.y + (table.rowHeights[0] ?? 44);
    ctx.beginPath();
    ctx.lineWidth = 2;
    ctx.moveTo(table.x, headerY);
    ctx.lineTo(table.x + totalW, headerY);
    ctx.stroke();
  }

  ctx.textBaseline = "middle";
  let cellY = table.y;
  for (let r = 0; r < table.rows; r++) {
    const rh = table.rowHeights[r] ?? 44;
    const isHeader = Boolean(table.headerRow && r === 0);
    let cellX = table.x;
    for (let col = 0; col < table.cols; col++) {
      const cw = table.colWidths[col] ?? 140;
      const raw = table.cells[cellIndex(table.cols, r, col)] ?? "";
      if (raw) {
        const style = getCellStyle(table, r, col);
        const cellFontFamily = style?.fontFamily ?? table.fontFamily;
        const cellFontSize = style?.fontSize ?? table.fontSize;
        const cellColor = style?.color ?? table.color;
        const cellAlign = style?.textAlign ?? "left";
        const lines = raw.split("\n");
        const maxFontSize = style?.runs && style.runs.length > 0
          ? Math.max(
            cellFontSize,
            ...style.runs.map((run) => run.fontSize ?? cellFontSize),
          )
          : cellFontSize;
        const lineHeight = maxFontSize * 1.3;
        const totalTextH = lines.length * lineHeight;
        const startY = cellY + Math.max(
          TABLE_CELL_PAD_Y + lineHeight / 2,
          (rh - totalTextH) / 2 + lineHeight / 2,
        );

        ctx.save();
        ctx.beginPath();
        ctx.rect(
          cellX + 2,
          cellY + 2,
          Math.max(0, cw - 4),
          Math.max(0, rh - 4),
        );
        ctx.clip();
        if (style?.runs && style.runs.length > 0) {
          ctx.textAlign = "left";
          const offsets = mapLineOffsets(raw, lines);
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line === "") continue;
            const slices = sliceRuns(style.runs, offsets[i], line.length);
            const widths = slices.map((run) => {
              ctx.font = canvasFont(
                run.fontFamily ?? cellFontFamily,
                run.fontSize ?? cellFontSize,
                { bold: run.bold || isHeader, italic: run.italic },
              );
              return ctx.measureText(run.text).width;
            });
            const actualWidth = widths.reduce((sum, v) => sum + v, 0);
            let drawX = cellX + TABLE_CELL_PAD_X;
            if (cellAlign === "center") {
              drawX = cellX
                + Math.max(TABLE_CELL_PAD_X, (cw - actualWidth) / 2);
            } else if (cellAlign === "right") {
              drawX = cellX + Math.max(
                TABLE_CELL_PAD_X,
                cw - TABLE_CELL_PAD_X - actualWidth,
              );
            }
            const lineY = startY + i * lineHeight;
            for (let j = 0; j < slices.length; j++) {
              const run = slices[j];
              const rw = widths[j];
              const rSize = run.fontSize ?? cellFontSize;
              const rColor = run.color ?? cellColor;
              ctx.font = canvasFont(
                run.fontFamily ?? cellFontFamily,
                rSize,
                { bold: run.bold || isHeader, italic: run.italic },
              );
              ctx.fillStyle = rColor;
              ctx.fillText(run.text, drawX, lineY);
              if (run.underline) {
                const uy = lineY + Math.max(1, rSize * 0.42);
                ctx.strokeStyle = rColor;
                ctx.lineWidth = Math.max(1, rSize * 0.06);
                ctx.beginPath();
                ctx.moveTo(drawX, uy);
                ctx.lineTo(drawX + rw, uy);
                ctx.stroke();
              }
              drawX += rw;
            }
          }
        } else {
          ctx.fillStyle = cellColor;
          ctx.font = canvasFont(cellFontFamily, cellFontSize, {
            bold: Boolean(style?.bold || isHeader),
            italic: Boolean(style?.italic),
          });
          ctx.textAlign = cellAlign;
          const textX = cellAlign === "center"
            ? cellX + cw / 2
            : cellAlign === "right"
            ? cellX + cw - TABLE_CELL_PAD_X
            : cellX + TABLE_CELL_PAD_X;
          for (let i = 0; i < lines.length; i++) {
            const lineY = startY + i * lineHeight;
            ctx.fillText(lines[i], textX, lineY);
            if (style?.underline && lines[i] !== "") {
              const lw = ctx.measureText(lines[i]).width;
              const ux = cellAlign === "center"
                ? textX - lw / 2
                : cellAlign === "right"
                ? textX - lw
                : textX;
              const uy = lineY + Math.max(1, cellFontSize * 0.42);
              ctx.strokeStyle = cellColor;
              ctx.lineWidth = Math.max(1, cellFontSize * 0.06);
              ctx.beginPath();
              ctx.moveTo(ux, uy);
              ctx.lineTo(ux + lw, uy);
              ctx.stroke();
            }
          }
        }
        ctx.restore();
      }
      cellX += cw;
    }
    cellY += rh;
  }
  ctx.restore();
}

function drawText(ctx: CanvasRenderingContext2D, text: TextObject): void {
  const layout = measureText(text);
  const angle = text.rotation ?? 0;
  const c = objectCenter(text);

  ctx.save();
  if (angle !== 0) {
    ctx.translate(c.x, c.y);
    ctx.rotate(angle);
    ctx.translate(-c.x, -c.y);
  }
  if (text.backgroundColor && text.backgroundColor !== "transparent") {
    ctx.fillStyle = text.backgroundColor;
    ctx.fillRect(text.x, text.y, text.width, layout.height);
  }
  ctx.fillStyle = text.color;
  ctx.font = canvasFont(text.fontFamily, text.fontSize);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  const runs = text.runs;
  const lineOffsets = runs && runs.length > 0
    ? mapLineOffsets(text.text, layout.lines.map((l) => l.text))
    : null;

  for (let i = 0; i < layout.lines.length; i++) {
    const line = layout.lines[i];
    if (line.text === "") continue;
    const baseY = text.y + line.baseline;
    if (!runs || !lineOffsets) {
      ctx.fillText(line.text, text.x + line.x, baseY);
      continue;
    }
    const lineRuns = sliceRuns(runs, lineOffsets[i], line.text.length);
    let drawX = text.x + line.x;
    for (const run of lineRuns) {
      ctx.font = canvasFont(text.fontFamily, text.fontSize, {
        bold: run.bold,
        italic: run.italic,
      });
      ctx.fillText(run.text, drawX, baseY);
      const w = ctx.measureText(run.text).width;
      if (run.underline) {
        ctx.save();
        ctx.strokeStyle = text.color;
        ctx.lineWidth = Math.max(1, text.fontSize * 0.06);
        const uy = baseY + Math.max(1.5, text.fontSize * 0.12);
        ctx.beginPath();
        ctx.moveTo(drawX, uy);
        ctx.lineTo(drawX + w, uy);
        ctx.stroke();
        ctx.restore();
      }
      drawX += w;
    }
  }
  ctx.restore();
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(
      String.fromCharCode(...bytes.subarray(i, i + chunkSize)),
    );
  }
  return btoa(parts.join(""));
}
