import test from "node:test";
import assert from "node:assert/strict";
import { advanceSession, currentRate, MAX_MULTIPLIER, multiplierProgress, scoreUpdates, updateRules } from "../game.js";

const productive = { domain: "work.example", kind: "productive" };
const anotherProductive = { domain: "study.example", kind: "productive" };
const unproductive = { domain: "games.example", kind: "unproductive" };

function advance(state, rule, ms) {
  const result = advanceSession(state, rule, 0, ms, Date.now());
  Object.assign(state, result.updates, {
    productiveElapsed: result.productiveElapsed,
    unproductiveElapsed: result.unproductiveElapsed,
  });
  return result;
}

test("doubling applies at each interval for gains and losses", () => {
  const scores = { scoreUnits: 0, productiveElapsed: 0, unproductiveElapsed: 0, doublingSeconds: 1 };
  advance(scores, productive, 3000);
  assert.equal(scores.scoreUnits, 700);
  assert.equal(currentRate(productive, 3, 1), 8);
  advance(scores, unproductive, 3000);
  assert.equal(scores.scoreUnits, 0);
  assert.equal(currentRate(unproductive, 3, 1), -8);
  assert.equal(multiplierProgress(productive, 1500, 1000).remainingSeconds, 500);
  assert.equal(currentRate(productive, 1799.9), 1);
  assert.equal(currentRate(productive, 1800), 2);
});

test("streaks carry between same-kind sites, pause without scoring, and reset on the opposite kind", () => {
  const scores = { scoreUnits: 0, productiveElapsed: 0, unproductiveElapsed: 0, doublingSeconds: 1 };
  advance(scores, productive, 600);
  // A neutral site makes no call to advanceSession; elapsed time and score are unchanged.
  assert.equal(scores.productiveElapsed, 600);
  const resumed = advance(scores, anotherProductive, 500);
  assert.equal(resumed.elapsed, 1100);
  assert.equal(scores.scoreUnits, 120);
  advance(scores, unproductive, 0);
  assert.equal(scores.productiveElapsed, 0);
  advance(scores, unproductive, 600);
  advance(scores, { domain: "video.example", kind: "unproductive" }, 500);
  assert.equal(scores.unproductiveElapsed, 1100);
  assert.equal(scores.scoreUnits, 0);
  advance(scores, productive, 0);
  assert.equal(scores.unproductiveElapsed, 0);
  assert.equal(scores.productiveElapsed, 0);
});

test("site rules store only their domain and kind", () => {
  const rules = updateRules([], { type: "save-rule", rule: { ...productive, multiplier: { afterSeconds: 5 } } });
  assert.deepEqual(rules, [productive]);
});

test("the complete multiplier caps at eight, including power-ups", () => {
  assert.equal(MAX_MULTIPLIER, 8);
  for (const [rule, sign] of [[productive, 1], [unproductive, -1]]) {
    assert.deepEqual([0, 1, 2, 3, 4, 2000].map((s) => currentRate(rule, s, 1)),
      [1, 2, 4, 8, 8, 8].map((rate) => rate * sign));
    assert.deepEqual([0, 1, 2, 3, 2000].map((s) => currentRate(rule, s, 1, 2)),
      [2, 4, 8, 8, 8].map((rate) => rate * sign));
    assert.deepEqual(multiplierProgress(rule, 1.5, 1, 2), {
      factor: 4, nextFactor: 8, intervalSeconds: 1, remainingSeconds: 0.5,
    });
    assert.deepEqual(multiplierProgress(rule, 2, 1, 2), {
      factor: 8, nextFactor: null, intervalSeconds: 1, remainingSeconds: null,
    });
  }
});

test("scoring and earned progress use the cap across a power-up expiry", () => {
  // At a 2s streak, the base rate is 4. The boost expires after half a
  // second; the streak then reaches 3s and its base rate becomes 8.
  const base = { scoreUnits: 0, doublingSeconds: 1, powerUpStartedAt: 0, powerUpUntil: 500 };
  const earned = scoreUpdates(base, productive, 2000, 4000, 2000);
  assert.equal(earned.scoreUnits, 1400); // 0.5*8 + 0.5*4 + 1*8 points
  assert.equal(earned.powerUpEarnedThousandths, 14000);
  assert.equal(earned.powerUpProgressThousandths, 14000);
  const lost = scoreUpdates(base, unproductive, 2000, 4000, 2000);
  assert.equal(lost.scoreUnits, -1400);
  assert.equal(lost.powerUpEarnedThousandths, undefined);

  // A persisted streak already beyond the old threshold also takes effect
  // immediately after updating, with and without a boost.
  for (const powerUpUntil of [0, 1000]) {
    const updated = scoreUpdates({ ...base, powerUpUntil }, productive, 2000000, 2001000, 1000);
    assert.equal(updated.scoreUnits, 800);
    assert.equal(updated.powerUpEarnedThousandths, 8000);
  }
});

test("extreme streaks and scores stay finite and bounded", () => {
  assert.equal(currentRate(productive, 2000, 1), MAX_MULTIPLIER);
  assert.equal(multiplierProgress(productive, 2000, 1).nextFactor, null);
  const scores = { scoreUnits: Number.MAX_SAFE_INTEGER / 10 - 1, productiveElapsed: 2000000,
    unproductiveElapsed: 0, doublingSeconds: 1 };
  advance(scores, productive, 100);
  assert.equal(scores.scoreUnits, Number.MAX_SAFE_INTEGER / 10);
  assert.ok(Number.isFinite(scores.scoreUnits));
  const cappedScore = scores.scoreUnits;
  advance(scores, unproductive, 100);
  assert.ok(scores.scoreUnits < cappedScore, "opposing points can move a capped score back into range");
});
