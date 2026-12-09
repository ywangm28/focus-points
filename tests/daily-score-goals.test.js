import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAchievements } from "../achievements.js";

test("daily score achievements stop at 100,000, including with old unlocks", () => {
  const state = {
    "dailyScore:2026-01-05": 1000001 * 100,
    achievementUnlocks: { "daily-score:250000": 1, "daily-score:1000000": 1 },
  };
  const result = evaluateAchievements(state, new Date(2026, 0, 6).getTime());
  const daily = result.achievements.filter(({ id }) => id.startsWith("daily-score:"));
  assert.deepEqual(daily.map(({ goal }) => goal),
    [10000, 20000, 30000, 40000, 50000, 60000, 70000, 80000, 90000, 100000]);
  assert.equal(daily.at(-1).unlocked, true);
});
