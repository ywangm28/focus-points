import test from "node:test";
import assert from "node:assert/strict";
import { activatePowerUp, initializePowerUps, powerUpMultiplier, recordEarnedPoints, POWER_UP_DURATION_MS } from "../powerups.js";

const earn = (state, units) => Object.assign(state, recordEarnedPoints(state, units));

test("positive lifetime gains award a charge per 100,000 points, retaining fractions", () => {
  const state = {};
  // One tick at the base rate earns a tenth of a point.
  for (let i = 0; i < 10; i++) earn(state, 10);
  assert.equal(state.powerUpProgressThousandths, 1000);
  earn(state, 9_999_900);
  assert.equal(state.powerUpCharges, 1);
  assert.equal(state.powerUpProgressThousandths, 0);
  earn(state, 25_000_000);
  assert.equal(state.powerUpCharges, 3);
  assert.equal(state.powerUpProgressThousandths, 50_000_000);
  assert.equal(state.powerUpEarnedThousandths, 350_000_000);
  assert.throws(() => recordEarnedPoints(state, -10));
});

test("each charge doubles rates for one wall-clock hour and extends an active boost", () => {
  const state = { powerUpCharges: 2 };
  Object.assign(state, activatePowerUp(state, 1000));
  assert.equal(state.powerUpCharges, 1);
  assert.equal(powerUpMultiplier(state, 999), 1);
  assert.equal(powerUpMultiplier(state, 1000), 2);
  Object.assign(state, activatePowerUp(state, 2000));
  assert.equal(state.powerUpUntil, 1000 + 2 * POWER_UP_DURATION_MS);
  assert.equal(powerUpMultiplier(state, state.powerUpUntil - 1), 2);
  assert.equal(powerUpMultiplier(state, state.powerUpUntil), 1);
  assert.throws(() => activatePowerUp(state, 3000), /No power-ups/);
});

test("a later activation starts a fresh hour after expiry", () => {
  const state = { powerUpCharges: 2 };
  Object.assign(state, activatePowerUp(state, 1000));
  const nextStart = state.powerUpUntil + 5000;
  Object.assign(state, activatePowerUp(state, nextStart));
  assert.equal(state.powerUpStartedAt, nextStart);
  assert.equal(state.powerUpUntil, nextStart + POWER_UP_DURATION_MS);
  assert.equal(powerUpMultiplier(state, nextStart - 1), 1);
});

test("migration credits only the known minimum of old net balance and runs once", () => {
  const existing = { scoreUnits: 25_000_000 };
  Object.assign(existing, initializePowerUps(existing));
  assert.equal(existing.powerUpCharges, 2);
  assert.equal(existing.powerUpProgressThousandths, 50_000_000);
  Object.assign(existing, activatePowerUp(existing, 1000));
  assert.deepEqual(initializePowerUps(existing), {});
  assert.equal(existing.powerUpCharges, 1);
  assert.equal(initializePowerUps({ scoreUnits: -100 }).powerUpCharges, 0);
});
