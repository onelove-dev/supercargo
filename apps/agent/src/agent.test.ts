import assert from "node:assert/strict";
import { test } from "node:test";
import type { Candidate } from "@supercargo/sdk";
import { shortlist } from "./advisor.ts";

const plan = (ltvBps: number, apr: number): Candidate => ({
  plan: {
    weightsBps: [5_000, 5_000],
    carry: ltvBps ? { borrowFrom: 0, lendTo: 1, ltvBps } : null,
  },
  apr,
});

test("the model gets one plan of each shape, best first", () => {
  const list = shortlist([plan(4_000, 0.3), plan(4_000, 0.29), plan(0, 0.2), plan(500, 0.1)], 2);
  assert.deepEqual(
    list.map((c) => c.apr),
    [0.3, 0.2],
  );
});
