import assert from "node:assert/strict";
import test from "node:test";
import { reconcileFrozenRows } from "../src/utils/hoverFreeze.ts";

test("reconcileFrozenRows passes through live items when unfrozen", () => {
  const live = [
    { id: "a", val: 1 },
    { id: "b", val: 2 },
  ];
  const res = reconcileFrozenRows(live, null, new Map(), (item) => item.id);
  assert.deepEqual(res.rows, live);
  assert.equal(res.pendingCount, 0);
});

test("reconcileFrozenRows preserves order, updates values in place, keeps vanished rows, and counts new rows", () => {
  const initial = [
    { id: "a", val: 10 },
    { id: "b", val: 20 },
  ];
  const frozenOrder = initial.map((x) => x.id);
  const frozenSnapshots = new Map(initial.map((x) => [x.id, x]));

  // Live update: "b" vanished, "a" updated to 99, two brand-new rows "c" & "d" appeared ahead of "a"
  const live = [
    { id: "c", val: 1 },
    { id: "d", val: 2 },
    { id: "a", val: 99 },
  ];

  const res = reconcileFrozenRows(live, frozenOrder, frozenSnapshots, (item) => item.id);
  assert.deepEqual(res.rows, [
    { id: "a", val: 99 },
    { id: "b", val: 20 },
  ]);
  assert.equal(res.pendingCount, 2);
});
