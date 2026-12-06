import {
  getStrokeOutlinePoints,
  type StrokePoint as PFStrokePoint,
} from "perfect-freehand";
import type { Bounds, PenTool, StrokePoint } from "../document/schema";

/**
 * Stroke geometry helpers: outline generation, bounds, simplification and
 * hit testing. All in world units. Pure functions so they can be unit-tested.
 */

export function strokeOptions(
  tool: PenTool,
  width: number,
  _hasPressure = false,
) {
  // Never use perfect-freehand's simulated pressure: it derives width from
  // inter-point spacing, so point density differences would cause strokes to
  // visibly shrink or thicken.
  //
  // Keep `streamline: 0` and `last: false` here: input smoothing is applied
  // causally during pointermove before points enter the stroke buffer, so
  // already-drawn segments never shift retroactively as new points arrive or
  // when the pointer is released.
  const base = {
    size: width,
    smoothing: 0.5,
    streamline: 0,
    last: false,
    simulatePressure: false,
  };
  if (tool === "highlighter") {
    // Constant width: a marker does not taper with speed or pressure.
    return { ...base, thinning: 0 };
  }
  if (tool === "pencil") {
    // Slightly more responsive to pressure than the highlighter, never vanishing.
    return { ...base, thinning: 0.4, smoothing: 0.4 };
  }
  return { ...base, thinning: 0.5 };
}

/**
 * Causal exponential smoothing factor for live pointer input (0..1, higher =
 * tighter tracking of raw pointer position). Applied once per incoming sample
 * during pointermove so stored points are already smoothed and never shift
 * retroactively as subsequent points arrive or when the pointer lifts.
 */
export function liveSmoothingFactor(tool: PenTool): number {
  return tool === "pencil" ? 0.72 : 0.65;
}

/** Highlighter nib is this many times the chosen thickness. */
export const HIGHLIGHTER_WIDTH_FACTOR = 5;

/** Opacity a stroke is painted at; the highlighter also multiplies. */
export function strokeAlpha(tool: PenTool): number {
  return tool === "highlighter" ? 0.4 : tool === "pencil" ? 0.82 : 1;
}

/**
 * Strictly causal conversion from stored stroke points to perfect-freehand
 * StrokePoints. Unlike perfect-freehand's built-in `getStrokePoints`, this:
 *   - never snaps the final point to an un-streamlined position (`last: true`),
 *   - never subdivides 2-point strokes differently from 3+ point strokes, and
 *   - never skips early points while `runningLength < size`.
 * As a result, appending point N+1 leaves StrokePoints [0..N] bit-for-bit
 * unchanged, eliminating both mid-stroke flexing and pointer-up snapping.
 */
function buildCausalStrokePoints(points: StrokePoint[]): PFStrokePoint[] {
  if (points.length === 0) return [];
  const normalized = points.length === 1
    ? [
      points[0],
      {
        x: points[0].x + 0.01,
        y: points[0].y,
        pressure: points[0].pressure ?? 0.5,
      },
    ]
    : points;

  const p0 = normalized[0];
  const first: PFStrokePoint = {
    point: [p0.x, p0.y],
    pressure: p0.pressure ?? 0.5,
    vector: [1, 1],
    distance: 0,
    runningLength: 0,
  };
  const out: PFStrokePoint[] = [first];
  let prev = first;
  let runningLength = 0;

  for (let i = 1; i < normalized.length; i++) {
    const p = normalized[i];
    const dx = prev.point[0] - p.x;
    const dy = prev.point[1] - p.y;
    const dist = Math.hypot(dx, dy);
    if (dist === 0) continue;
    runningLength += dist;
    prev = {
      point: [p.x, p.y],
      pressure: p.pressure ?? 0.5,
      vector: [dx / dist, dy / dist],
      distance: dist,
      runningLength,
    };
    out.push(prev);
  }
  out[0].vector = out[1]?.vector ?? [0, 0];
  return out;
}

/** Outline polygon (world units) for a stroke. */
export function strokeOutline(
  points: StrokePoint[],
  tool: PenTool,
  width: number,
  hasPressure = false,
): number[][] {
  if (points.length === 0) return [];
  const strokePoints = buildCausalStrokePoints(points);
  return getStrokeOutlinePoints(
    strokePoints,
    strokeOptions(tool, width, hasPressure),
  );
}

export function computeBounds(points: StrokePoint[], width: number): Bounds {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const pad = width;
  return {
    minX: minX - pad,
    minY: minY - pad,
    maxX: maxX + pad,
    maxY: maxY + pad,
  };
}

/**
 * Ramer-Douglas-Peucker simplification. `epsilon` is in world units and is
 * kept deliberately small (a fraction of stroke width) so handwriting quality
 * is preserved while long slow strokes lose redundant samples.
 */
export function simplifyPoints(
  points: StrokePoint[],
  epsilon: number,
): StrokePoint[] {
  if (points.length < 3 || epsilon <= 0) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let maxDist = 0;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = pointSegmentDistance(points[i], points[a], points[b]);
      if (d > maxDist) {
        maxDist = d;
        idx = i;
      }
    }
    if (maxDist > epsilon && idx !== -1) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out: StrokePoint[] = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  return out;
}

export function pointSegmentDistance(
  p: StrokePoint,
  a: StrokePoint,
  b: StrokePoint,
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = 0;
  if (len2 > 0) {
    t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
  }
  const cx = a.x + t * dx;
  const cy = a.y + t * dy;
  return Math.hypot(p.x - cx, p.y - cy);
}

/** True if the circle (centre, radius) touches the stroke polyline. */
export function strokeHitTest(
  points: StrokePoint[],
  width: number,
  centre: StrokePoint,
  radius: number,
): boolean {
  const threshold = radius + width / 2;
  if (points.length === 1) {
    return (
      Math.hypot(points[0].x - centre.x, points[0].y - centre.y) <= threshold
    );
  }
  for (let i = 0; i + 1 < points.length; i++) {
    if (pointSegmentDistance(centre, points[i], points[i + 1]) <= threshold) {
      return true;
    }
  }
  return false;
}

/** True if the segment (a, b) swept with `radius` touches the stroke polyline. */
export function strokeSegmentHitTest(
  points: StrokePoint[],
  width: number,
  a: StrokePoint,
  b: StrokePoint,
  radius: number,
): boolean {
  // Sample the eraser path so quick eraser swipes still catch thin strokes.
  const steps = Math.max(
    1,
    Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(radius, 1)),
  );
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const c = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    if (strokeHitTest(points, width, c, radius)) return true;
  }
  return false;
}

/**
 * Cut the parts of a stroke the swept eraser (a to b, `radius`) touches.
 * Returns the surviving pieces (each 2+ points), or null if nothing was hit.
 * Long segments are subdivided first so a cut lands where the eraser is, not
 * at the nearest sample of a simplified stroke.
 */
export function splitStroke(
  points: StrokePoint[],
  width: number,
  a: StrokePoint,
  b: StrokePoint,
  radius: number,
): StrokePoint[][] | null {
  const threshold = radius + width / 2;
  const step = Math.max(threshold / 2, 0.5);
  const minX = Math.min(a.x, b.x) - threshold;
  const minY = Math.min(a.y, b.y) - threshold;
  const maxX = Math.max(a.x, b.x) + threshold;
  const maxY = Math.max(a.y, b.y) + threshold;
  const dense: StrokePoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    dense.push(p);
    const q = points[i + 1];
    if (!q) break;
    // Skip subdividing segments whose bounding box cannot reach the eraser.
    if (
      Math.max(p.x, q.x) < minX
      || Math.min(p.x, q.x) > maxX
      || Math.max(p.y, q.y) < minY
      || Math.min(p.y, q.y) > maxY
    ) {
      continue;
    }
    const n = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / step);
    for (let k = 1; k < n; k++) {
      const t = k / n;
      dense.push({
        x: p.x + (q.x - p.x) * t,
        y: p.y + (q.y - p.y) * t,
        pressure: (p.pressure ?? 0.5) * (1 - t) + (q.pressure ?? 0.5) * t,
      });
    }
  }
  const pieces: StrokePoint[][] = [];
  let run: StrokePoint[] = [];
  let hit = false;
  for (const p of dense) {
    if (pointSegmentDistance(p, a, b) <= threshold) {
      hit = true;
      if (run.length > 1) pieces.push(run);
      run = [];
    } else run.push(p);
  }
  if (!hit) return null;
  if (run.length > 1) pieces.push(run);
  return pieces;
}

/** Bounds from a flat [x,y,p,...] point array. */
export function computeBoundsFlat(flat: number[], width: number): Bounds {
  const pts: StrokePoint[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3) {
    pts.push({ x: flat[i], y: flat[i + 1] });
  }
  return computeBounds(pts, width);
}

export type { Point as XY } from "./coordinates";
import type { Point as XY } from "./coordinates";

/** Ray-casting point-in-polygon. */
export function pointInPolygon(p: XY, poly: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (
      a.y > p.y !== b.y > p.y
      && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

export function polygonBounds(poly: XY[]): Bounds {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function distanceToPolygonEdge(p: XY, poly: XY[]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const d = pointSegmentDistance(p, poly[j], poly[i]);
    if (d < best) best = d;
  }
  return best;
}

/** Fraction of a stroke's sampled points that must be inside the lasso. */
export const LASSO_INSIDE_FRACTION = 0.4;

/**
 * Forgiving lasso test: a stroke is selected when at least
 * LASSO_INSIDE_FRACTION of its points are inside the polygon. A point counts
 * as inside if its centre is inside or within half the stroke width of the
 * polygon edge, so thick handwriting near the boundary still selects.
 */
export function lassoSelectsStroke(
  points: StrokePoint[],
  width: number,
  poly: XY[],
  polyBounds?: Bounds,
): boolean {
  if (poly.length < 3 || points.length === 0) return false;
  const pb = polyBounds ?? polygonBounds(poly);
  const half = width / 2;
  let inside = 0;
  for (const p of points) {
    const nearBox = p.x >= pb.minX - half
      && p.x <= pb.maxX + half
      && p.y >= pb.minY - half
      && p.y <= pb.maxY + half;
    if (!nearBox) continue;
    if (
      pointInPolygon(p, poly)
      || (half > 0 && distanceToPolygonEdge(p, poly) <= half)
    ) {
      inside++;
    }
  }
  return inside / points.length >= LASSO_INSIDE_FRACTION;
}

/** Fraction of a box's sampled area that must be inside the lasso. */
export const LASSO_BOX_FRACTION = 0.5;
const BOX_SAMPLES = 5;

/**
 * Lasso test for quadrilateral objects: text boxes, images and PDF pages.
 *
 * `corners` are the object's four world-space corners in order, already
 * carrying any rotation, so a rotated page is tested as the parallelogram it
 * actually occupies rather than the rectangle it started as.
 *
 * Selected when the centre is inside the polygon, or when a substantial part
 * of the quad overlaps it: sampling a grid keeps the rule intuitive for
 * objects much larger or much smaller than the lasso.
 */
export function lassoSelectsQuad(
  corners: XY[],
  poly: XY[],
  polyBounds?: Bounds,
): boolean {
  if (poly.length < 3 || corners.length < 4) return false;
  const pb = polyBounds ?? polygonBounds(poly);
  const qb = polygonBounds(corners);
  if (
    qb.maxX < pb.minX
    || qb.minX > pb.maxX
    || qb.maxY < pb.minY
    || qb.minY > pb.maxY
  ) {
    return false;
  }
  const [a, b, c, d] = corners;
  const centre = {
    x: (a.x + b.x + c.x + d.x) / 4,
    y: (a.y + b.y + c.y + d.y) / 4,
  };
  if (pointInPolygon(centre, poly)) return true;
  let inside = 0;
  for (let i = 0; i < BOX_SAMPLES; i++) {
    const u = i / (BOX_SAMPLES - 1);
    for (let j = 0; j < BOX_SAMPLES; j++) {
      const v = j / (BOX_SAMPLES - 1);
      // Bilinear interpolation across the quad: corners are top-left,
      // top-right, bottom-right, bottom-left.
      const top = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
      const bottom = { x: d.x + (c.x - d.x) * u, y: d.y + (c.y - d.y) * u };
      if (
        pointInPolygon(
          {
            x: top.x + (bottom.x - top.x) * v,
            y: top.y + (bottom.y - top.y) * v,
          },
          poly,
        )
      ) {
        inside++;
      }
    }
  }
  return inside / (BOX_SAMPLES * BOX_SAMPLES) >= LASSO_BOX_FRACTION;
}

/** Fraction of the lasso's own outline that must fall inside an object. */
export const LASSO_CONTAINMENT_FRACTION = 0.8;

/**
 * Is the lasso itself drawn (essentially) inside this quad?
 *
 * The mirror of lassoSelectsQuad, for objects far bigger than the lasso: a
 * PDF page or an imported image at working zoom cannot be enclosed, so the
 * only gesture available is a loop drawn on top of it.
 */
export function lassoInsideQuad(poly: XY[], corners: XY[]): boolean {
  if (poly.length < 3 || corners.length < 4) return false;
  let inside = 0;
  for (const p of poly) if (pointInPolygon(p, corners)) inside++;
  return inside / poly.length >= LASSO_CONTAINMENT_FRACTION;
}
