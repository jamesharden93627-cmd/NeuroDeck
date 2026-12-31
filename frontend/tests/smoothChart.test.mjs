import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMonotoneAreaPath,
  buildMonotoneSmoothPath,
  formatBitRateFromMb,
  formatByteRateMb,
  niceRateCeilingMb,
} from "../src/utils/smoothChart.ts";

test("buildMonotoneSmoothPath emits valid cubic Bezier commands without NaN", () => {
  const pts = [
    { x: 0, y: 100 },
    { x: 25, y: 100 },
    { x: 50, y: 10 },
    { x: 75, y: 100 },
    { x: 100, y: 100 },
  ];
  const d = buildMonotoneSmoothPath(pts);
  assert.ok(d.startsWith("M 0.00 100.00"));
  assert.ok(d.includes(" C "));
  assert.ok(!d.includes("NaN"));
  // Area closes cleanly to baseY
  const area = buildMonotoneAreaPath(pts, 100);
  assert.ok(area.endsWith("L 100.00 100.00 L 0.00 100.00 Z"));
});

test("niceRateCeilingMb picks stable preset tiers", () => {
  assert.equal(niceRateCeilingMb(0), 1);
  assert.equal(niceRateCeilingMb(0.3, 0.5), 0.5);
  assert.equal(niceRateCeilingMb(12), 20);
  assert.equal(niceRateCeilingMb(460), 1000);
});

test("byte and bit rate formatters switch units cleanly", () => {
  assert.equal(formatByteRateMb(0), "0 KB/s");
  assert.equal(formatByteRateMb(0.5), "512 KB/s");
  assert.equal(formatByteRateMb(12.34), "12.3 MB/s");
  assert.equal(formatBitRateFromMb(0), "0 Kbps");
  assert.ok(formatBitRateFromMb(10).endsWith("Mbps"));
});
