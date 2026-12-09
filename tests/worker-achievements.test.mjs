import test from "node:test";
import assert from "node:assert/strict";

test("worker persists earned achievements and grants the all-hours reward only once, including after restart", async () => {
  const start = new Date(2026, 0, 5).getTime();
  const current = new Date(2026, 0, 6, 1).getTime();
  const originalDateNow = Date.now;
  Date.now = () => current;
  const stored = {
    rules: [], scoreUnits: 0, productiveElapsed: 0,
    trackingStartedAt: start,
    powerUpEarnedThousandths: 0, powerUpProgressThousandths: 0, powerUpCharges: 2,
    "timeline:2026-01-05": [[start, start + 3600000, "productive", 0]],
    "dailyScore:2026-01-05": 1000100,
    "dailyScore:2026-01-04": -100,
    achievementUnlocks: Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`hour:${i + 1}`, start])),
  };
  const event = () => ({ listener: null, addListener(callback) { this.listener = callback; } });
  const makeChrome = () => {
    const messages = event();
    const chrome = {
      storage: {
        local: { get: async () => structuredClone(stored), set: async (items) => Object.assign(stored, structuredClone(items)) },
        session: { set: async () => {} },
      },
      windows: { getLastFocused: async () => ({ focused: false }), get: async () => ({}), onFocusChanged: event() },
      tabs: { query: async () => [], get: async () => null, onActivated: event(), onRemoved: event(), onReplaced: event(), onUpdated: event() },
      idle: { queryState: async () => "active", onStateChanged: event() },
      runtime: { onInstalled: event(), onStartup: event(), onConnect: event(), onMessage: messages },
      alarms: { onAlarm: event() },
    };
    const send = () => new Promise((resolve, reject) => messages.listener({ type: "get-state" }, {}, (response) => response.error ? reject(new Error(response.error)) : resolve(response.snapshot)));
    return { chrome, send };
  };
  try {
    let mock = makeChrome();
    globalThis.chrome = mock.chrome;
    await import("../worker.js?achievement-first");
    let snapshot = await mock.send();
    assert.equal(snapshot.powerUpCharges, 3);
    assert.ok(Object.hasOwn(stored.achievementUnlocks, "hour:0"));
    assert.ok(Object.hasOwn(stored.achievementUnlocks, "all-hours"));
    assert.ok(Object.hasOwn(stored.achievementUnlocks, "daily-score:10000"));
    assert.ok(Object.hasOwn(stored.achievementUnlocks, "negative-day"));
    assert.equal(stored.achievementAllHoursRewarded, true);
    snapshot = await mock.send();
    assert.equal(snapshot.powerUpCharges, 3);
    mock = makeChrome();
    globalThis.chrome = mock.chrome;
    await import("../worker.js?achievement-restart");
    snapshot = await mock.send();
    assert.equal(snapshot.powerUpCharges, 3);
    assert.equal(stored.achievementAllHoursRewarded, true);
  } finally {
    Date.now = originalDateNow;
    delete globalThis.chrome;
  }
});
