import { describe, expect, it } from "vitest";
import {
  computeBounds,
  simplifyPoints,
  splitStroke,
  strokeAlpha,
  strokeHitTest,
  strokeOptions,
  strokeOutline,
  strokeSegmentHitTest,
} from "../../canvas/strokeGeometry";

describe("stroke geometry", () => {
  const line = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
  ];

  it("hit tests against the stroke body plus radius", () => {
    expect(strokeHitTest(line, 4, { x: 50, y: 3 }, 2)).toBe(true);
    expect(strokeHitTest(line, 4, { x: 50, y: 10 }, 2)).toBe(false);
    expect(strokeHitTest(line, 4, { x: -5, y: 0 }, 6)).toBe(true);
  });

  it("sweeps a segment so fast eraser movement still hits", () => {
    expect(
      strokeSegmentHitTest(line, 2, { x: 50, y: -40 }, { x: 50, y: 40 }, 3),
    ).toBe(true);
    expect(
      strokeSegmentHitTest(line, 2, { x: 50, y: 20 }, { x: 50, y: 40 }, 3),
    ).toBe(false);
  });

  it("splits a stroke where the eraser crosses it", () => {
    const pieces = splitStroke(
      line,
      2,
      { x: 50, y: -10 },
      { x: 50, y: 10 },
      3,
    )!;
    expect(pieces.length).toBe(2);
    expect(pieces[0].at(-1)!.x).toBeLessThan(50);
    expect(pieces[1][0].x).toBeGreaterThan(50);
    expect(splitStroke(line, 2, { x: 50, y: 20 }, { x: 50, y: 40 }, 3))
      .toBeNull();
  });

  it("simplifies collinear points but keeps corners", () => {
    const pts = [];
    for (let i = 0; i <= 100; i++) pts.push({ x: i, y: 0 });
    pts.push({ x: 100, y: 100 });
    const out = simplifyPoints(pts, 0.5);
    expect(out.length).toBe(3);
    expect(out[1]).toEqual({ x: 100, y: 0 });
  });

  it("computes padded bounds", () => {
    expect(computeBounds(line, 4)).toEqual({
      minX: -4,
      minY: -4,
      maxX: 104,
      maxY: 4,
    });
  });

  it("produces a closed outline polygon", () => {
    const outline = strokeOutline(
      [
        { x: 0, y: 0, pressure: 0.5 },
        { x: 50, y: 20, pressure: 0.5 },
        { x: 100, y: 0, pressure: 0.5 },
      ],
      "pen",
      4,
      false,
    );
    expect(outline.length).toBeGreaterThan(4);
  });
});

describe("highlighter", () => {
  it("has a constant-width outline and is translucent", () => {
    expect(strokeOptions("highlighter", 10, true)).toMatchObject({
      thinning: 0,
      simulatePressure: false,
    });
    expect(strokeAlpha("highlighter")).toBeLessThan(strokeAlpha("pencil"));
  });
});

function polygonArea(pts: number[][]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) / 2;
}

describe("stroke width consistency before and after commit", () => {
  it("keeps stroke thickness consistent before and after simplification", () => {
    const denseLine = Array.from({ length: 101 }, (_, i) => ({
      x: i * 2,
      y: 0,
      pressure: 0.5,
    }));
    const denseCurve = Array.from({ length: 101 }, (_, i) => ({
      x: i * 2,
      y: Math.sin(i / 15) * 15,
      pressure: 0.5,
    }));

    for (const tool of ["pen", "pencil", "highlighter"] as const) {
      for (const width of [2, 4, 8]) {
        const simplifiedLine = simplifyPoints(denseLine, width * 0.08);
        const liveLineArea = polygonArea(
          strokeOutline(denseLine, tool, width, false),
        );
        const committedLineArea = polygonArea(
          strokeOutline(simplifiedLine, tool, width, false),
        );
        expect(
          Math.abs(committedLineArea - liveLineArea) / liveLineArea,
        ).toBeLessThan(0.02);

        const simplifiedCurve = simplifyPoints(denseCurve, width * 0.08);
        const liveCurveArea = polygonArea(
          strokeOutline(denseCurve, tool, width, false),
        );
        const committedCurveArea = polygonArea(
          strokeOutline(simplifiedCurve, tool, width, false),
        );
        expect(
          Math.abs(committedCurveArea - liveCurveArea) / liveCurveArea,
        ).toBeLessThan(0.05);
      }
    }
  });

  it("produces an identical outline for a single-point tap before and after commit", () => {
    const liveDot = [{ x: 50, y: 50, pressure: 0.5 }];
    const committedDot = [
      { x: 50, y: 50, pressure: 0.5 },
      { x: 50.01, y: 50, pressure: 0.5 },
    ];
    for (const tool of ["pen", "pencil", "highlighter"] as const) {
      expect(strokeOutline(liveDot, tool, 4, false)).toEqual(
        strokeOutline(committedDot, tool, 4, false),
      );
    }
  });
});
