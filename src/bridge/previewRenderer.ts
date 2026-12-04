import { strokeAlpha, strokeOutline } from "../canvas/strokeGeometry";
import { cellIndex, tableHeight, tableWidth } from "../canvas/tableGeometry";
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
  const worldW = Math.max(1, boundsWidth(bounds));
  const worldH = Math.max(1, boundsHeight(bounds));
  const scale = Math.min(1, maxDimension / Math.max(worldW, worldH));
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
  for (const stroke of strokes) {
    drawStroke(ctx, stroke);
  }
  for (const table of tables) {
    drawTable(ctx, table);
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
  ctx.fillStyle = stroke.color;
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

  if (table.headerRow && table.rowHeights.length > 0) {
    ctx.fillStyle = table.headerBackground ?? "rgba(128,128,128,0.12)";
    ctx.fillRect(table.x, table.y, totalW, table.rowHeights[0]);
  }

  ctx.strokeStyle = table.borderColor ?? table.color;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(table.x, table.y, totalW, totalH);

  let cx = table.x;
  for (let col = 0; col < table.colWidths.length - 1; col++) {
    cx += table.colWidths[col];
    ctx.beginPath();
    ctx.moveTo(cx, table.y);
    ctx.lineTo(cx, table.y + totalH);
    ctx.stroke();
  }
  let ry = table.y;
  for (let row = 0; row < table.rowHeights.length - 1; row++) {
    ry += table.rowHeights[row];
    ctx.beginPath();
    ctx.moveTo(table.x, ry);
    ctx.lineTo(table.x + totalW, ry);
    ctx.stroke();
  }

  const padX = 8;
  const lineHeight = table.fontSize * 1.3;
  ctx.fillStyle = table.color;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  let cellY = table.y;
  for (let r = 0; r < table.rows; r++) {
    const rh = table.rowHeights[r] ?? 36;
    let cellX = table.x;
    for (let col = 0; col < table.cols; col++) {
      const cw = table.colWidths[col] ?? 120;
      const raw = table.cells[cellIndex(table.cols, r, col)] ?? "";
      if (raw) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(
          cellX + 2,
          cellY + 2,
          Math.max(0, cw - 4),
          Math.max(0, rh - 4),
        );
        ctx.clip();
        ctx.font = canvasFont(
          table.fontFamily,
          table.fontSize,
          table.headerRow && r === 0 ? { bold: true } : undefined,
        );
        const lines = raw.split("\n");
        for (let i = 0; i < lines.length; i++) {
          ctx.fillText(
            lines[i],
            cellX + padX,
            cellY + 8 + table.fontSize + i * lineHeight,
          );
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
