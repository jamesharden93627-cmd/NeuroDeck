import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGapAwarePaths,
  findNearestTimePoint,
  inferMaxGapMs,
  maxGapMsForRange,
  splitSeriesByGaps,
} from "../src/utils/historyGaps.ts";

test("maxGapMsForRange uses 2.5x bucket width", () => {
  assert.equal(maxGapMsForRange("24H"), 12.5 * 60_000);
  assert.equal(maxGapMsForRange("7D"), 75 * 60_000);
  assert.equal(maxGapMsForRange("30D"), 5 * 60 * 60_000);
});

test("splitSeriesByGaps breaks line across gaps without interpolating", () => {
  const base = Date.parse("2026-12-29T00:00:00Z");
  const pts = [
    { timeMs: base, value: 10, sourceIndex: 0 },
    { timeMs: base + 5 * 60_000, value: 20, sourceIndex: 1 },
    // 30-minute recording gap (> 12.5 min threshold for 24H)
    { timeMs: base + 35 * 60_000, value: 80, sourceIndex: 2 },
    { timeMs: base + 40 * 60_000, value: 60, sourceIndex: 3 },
  ];

  const segments = splitSeriesByGaps(pts, (p) => p.timeMs, maxGapMsForRange("24H"));
  assert.equal(segments.length, 2);
  assert.equal(segments[0].length, 2);
  assert.equal(segments[1].length, 2);

  const geom = buildGapAwarePaths(pts, {
    width: 400,
    height: 100,
    padX: 0,
    padY: 0,
    minVal: 0,
    maxVal: 100,
    maxGapMs: maxGapMsForRange("24H"),
  });

  assert.equal(geom.segments.length, 2);
  assert.equal(geom.gaps.length, 1);
  // Real-timestamp x placement: 5 min out of 40 min -> x=50, 35 min -> x=350
  assert.equal(Math.round(geom.flatPoints[1].x), 50);
  assert.equal(Math.round(geom.flatPoints[2].x), 350);
  assert.equal(Math.round(geom.gaps[0].x1), 50);
  assert.equal(Math.round(geom.gaps[0].x2), 350);

  // Hover nearest lookup lands on real-time point across the gap
  assert.equal(findNearestTimePoint(geom.flatPoints, 340)?.sourceIndex, 2);
  assert.equal(findNearestTimePoint(geom.flatPoints, 60)?.sourceIndex, 1);
});

test("inferMaxGapMs adapts to regular sampling cadence", () => {
  const base = 1_700_000_000_000;
  const fiveMin = [0, 1, 2, 3, 10].map((m) => base + m * 5 * 60_000);
  assert.equal(inferMaxGapMs(fiveMin), 12.5 * 60_000);
});
