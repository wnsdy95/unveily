import assert from "node:assert/strict";
import test from "node:test";
import { scoreAgreement } from "../scripts/eval-accuracy.mjs";

test("scoreAgreement counts exact, too-high and too-low", () => {
  const out = scoreAgreement(
    { a: { level: "low" }, b: { level: "high" } },
    { a: { level: "low" }, b: { level: "medium" } }
  );
  assert.equal(out.total, 2);
  assert.equal(out.exact, 1);
  assert.equal(out.tooHigh, 1);
  assert.equal(out.tooLow, 0);
  assert.equal(out.matrix.medium.high, 1);
});

test("scoreAgreement skips ids missing from results and counts unknown separately", () => {
  const out = scoreAgreement(
    { a: { level: "unknown" } },
    { a: { level: "low" }, b: { level: "high" }, _rubric: "x" }
  );
  assert.equal(out.total, 1);
  assert.equal(out.exact, 0);
  assert.equal(out.unknown, 1);
  assert.equal(out.tooHigh, 0);
  assert.equal(out.tooLow, 0);
});
