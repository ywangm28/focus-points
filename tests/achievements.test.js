import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAchievements } from "../achievements.js";
import { activityUpdates } from "../timeline.js";

const hour = 3600000;
const date = new Date(2026, 0, 5);
const key = "timeline:2026-01-05";
const start = date.getTime();
const find = (result, id) => result.achievements.find((entry) => entry.id === id);

test("a clock hour requires continuous productive coverage and can span segments", () => {
  let state = { [key]: [[start, start + hour / 2, "productive", 0], [start + hour / 2, start + hour, "productive", 1]] };
  let result = evaluateAchievements(state, start + hour);
  assert.equal(find(result, "hour:0").unlocked, true);
  state = { [key]: [[start, start + hour / 2, "productive", 0], [start + hour / 2 + 5, start + hour, "productive", 1]] };
  result = evaluateAchievements(state, start + hour);
  assert.equal(find(result, "hour:0").unlocked, false);
});

test("all 24 completed hours unlock the special achievement once", () => {
  const state = { [key]: [[start, start + 24 * hour, "productive", 0]] };
  const result = evaluateAchievements(state, start + 24 * hour);
  assert.equal(result.allHoursCompleted, true);
  assert.equal(find(result, "all-hours").progress, 24);
  assert.equal(evaluateAchievements({ ...state, achievementUnlocks: result.unlocks }, start + 24 * hour).changed, false);
});

test("daily score goals require strictly more than the threshold and remain unlocked", () => {
  const state = { "dailyScore:2026-01-05": 10000 * 100 };
  assert.equal(find(evaluateAchievements(state, start), "daily-score:10000").unlocked, false);
  state["dailyScore:2026-01-05"] += 1;
  const reached = evaluateAchievements(state, start);
  assert.equal(find(reached, "daily-score:10000").unlocked, true);
  assert.equal(find(evaluateAchievements({ "dailyScore:2026-01-05": -1 }, start), "negative-day").unlocked, false);
  const after = evaluateAchievements({ "dailyScore:2026-01-05": -1, achievementUnlocks: reached.unlocks }, start + 24 * hour);
  assert.equal(find(after, "daily-score:10000").unlocked, true);
  assert.equal(find(after, "negative-day").unlocked, true);
});

test("slacking starts with the first full day after tracking and productive time breaks a run", () => {
  const nextWeek = new Date(2026, 0, 13).getTime();
  const state = { trackingStartedAt: start + hour };
  let result = evaluateAchievements(state, nextWeek);
  assert.equal(find(result, "slacking-day").unlocked, true);
  assert.equal(find(result, "slacking-week").unlocked, true);
  state["timeline:2026-01-09"] = [[new Date(2026, 0, 9, 12).getTime(), new Date(2026, 0, 9, 12).getTime() + 1, "productive", 0]];
  result = evaluateAchievements(state, nextWeek);
  assert.equal(find(result, "slacking-week").unlocked, false);
  assert.equal(find(result, "slacking-week").progress, 3);
  assert.equal(find(evaluateAchievements({}, nextWeek), "slacking-day").unlocked, false);
});


test("scoring samples produce a complete-hour achievement despite timestamp rounding", () => {
  const state = {};
  const before = start - 2000;
  let streak = 0;
  for (let i = 1; i <= 3605; i++) {
    const duration = i % 2 ? 999.5 : 1000.5;
    Object.assign(state, activityUpdates(state, "productive", streak, duration, before + i * 1000, 1800));
    streak += duration;
  }
  const result = evaluateAchievements(state, before + 3605 * 1000);
  assert.equal(find(result, "hour:0").unlocked, true);
});

test("cached historical coverage is refreshed for replacement arrays and partial current hours", () => {
  const state = { [key]: [[start, start + hour, "productive", 0]] };
  assert.equal(find(evaluateAchievements(state, start + hour / 2), "hour:0").progress, hour / 2);
  assert.equal(find(evaluateAchievements(state, start + hour), "hour:0").unlocked, true);
  state[key] = [[start, start + hour / 2, "productive", 0]];
  const result = evaluateAchievements(state, start + hour);
  assert.equal(find(result, "hour:0").unlocked, false);
  assert.equal(find(result, "hour:0").progress, hour / 2);
});

test("productive website hours are unlocked by productive browsing, including hours on different days", () => {
  const result = evaluateAchievements({
    "productiveOnlineHours:2026-01-05": (1 << 0) | (1 << 12),
    "productiveOnlineHours:2026-01-06": 1 << 23,
    "onlineHours:2026-01-05": 1 << 1,
    [key]: [[start, start + hour, "productive", 0]],
  }, start + 2 * hour);
  for (const h of [0, 12, 23]) assert.equal(find(result, `online-hour:${h}`).unlocked, true);
  assert.equal(find(result, "online-hour:1").unlocked, false);
  assert.equal(find(result, "all-online-hours").progress, 3);
  const withoutOnlineHistory = evaluateAchievements({ [key]: [[start, start + hour, "productive", 0]] }, start + hour);
  assert.equal(find(withoutOnlineHistory, "online-hour:0").unlocked, false);
});

test("all productive website hours unlock the meta achievement, separately from full productive hours", () => {
  const result = evaluateAchievements({ "productiveOnlineHours:2026-01-05": (1 << 24) - 1 }, start + 24 * hour);
  assert.equal(find(result, "all-online-hours").unlocked, true);
  assert.equal(find(result, "all-hours").unlocked, false);
  assert.equal(evaluateAchievements({ achievementUnlocks: result.unlocks }, start + 24 * hour).changed, false);
});

test("old browsing achievements are reset once while unrelated unlocks are retained", () => {
  const state = {
    achievementUnlocks: { "online-hour:0": 123, "online-hour:1": 123, "all-online-hours": 123, "daily-score:10000": 456 },
    "onlineHours:2026-01-05": (1 << 24) - 1,
    "productiveOnlineHours:2026-01-05": 1 << 1,
  };
  const migrated = evaluateAchievements(state, start + hour);
  assert.equal(find(migrated, "online-hour:0").unlocked, false);
  assert.equal(find(migrated, "online-hour:1").unlocked, true);
  assert.equal(find(migrated, "all-online-hours").unlocked, false);
  assert.equal(migrated.unlocks["daily-score:10000"], 456);
  assert.equal(migrated.changed, true);
  const persisted = evaluateAchievements({ achievementUnlocks: migrated.unlocks }, start + 2 * hour);
  assert.equal(find(persisted, "online-hour:1").unlocked, true);
  assert.equal(persisted.changed, false);
});

test("visit achievements require full tracked days and use strict thresholds", () => {
  const state = { unproductiveOpenTrackingStartedAt: start + hour, "unproductiveOpens:2026-01-06": 3 };
  const nextDay = new Date(2026, 0, 6).getTime();
  let result = evaluateAchievements(state, nextDay + 12 * hour);
  assert.equal(find(result, "unproductive-opens-under:10").unlocked, false);
  result = evaluateAchievements(state, new Date(2026, 0, 7).getTime());
  assert.equal(find(result, "unproductive-opens-under:3").unlocked, false);
  assert.equal(find(result, "unproductive-opens-under:5").unlocked, true);
  assert.equal(find(result, "unproductive-opens-under:10").unlocked, true);
  const emptyFullDay = evaluateAchievements({ unproductiveOpenTrackingStartedAt: start + hour }, new Date(2026, 0, 7).getTime());
  assert.equal(find(emptyFullDay, "unproductive-opens-under:3").unlocked, true);
  assert.equal(find(evaluateAchievements({}, new Date(2026, 0, 7).getTime()), "unproductive-opens-under:10").unlocked, false);
});
