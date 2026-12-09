import test from "node:test";
import assert from "node:assert/strict";

// Exercise the actual worker message flow and game scoring with a simulated
// clock and Chrome storage. Restarts load the same persisted local storage.
test("power-ups migrate, accrue, activate, persist, and double gains and losses until expiry", async () => {
  let now = 0;
  const wallStart = new Date(2026, 0, 1, 12).getTime();
  const old = { performance: globalThis.performance, dateNow: Date.now,
    setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, chrome: globalThis.chrome };
  globalThis.performance = { now: () => now };
  Date.now = () => wallStart + now;
  globalThis.setTimeout = () => 1;
  globalThis.clearTimeout = () => {};

  const event = () => ({ listener: null, addListener(callback) { this.listener = callback; } });
  const local = { scoreUnits: 9_999_900, rules: [
    { domain: "work.test", kind: "productive" },
    { domain: "games.test", kind: "unproductive" },
  ] };
  let active = { id: 1, windowId: 1, url: "https://work.test", active: true };
  const makeChrome = () => ({
    storage: {
      local: { get: async () => structuredClone(local), set: async (items) => Object.assign(local, structuredClone(items)) },
      session: { set: async () => {} },
    },
    windows: { getLastFocused: async () => ({ id: 1, focused: true, state: "normal" }),
      get: async () => ({ focused: true, state: "normal" }), onFocusChanged: event() },
    tabs: { query: async () => [active], get: async () => active,
      onActivated: event(), onRemoved: event(), onReplaced: event(), onUpdated: event() },
    idle: { queryState: async () => "active", onStateChanged: event() },
    runtime: { onInstalled: event(), onStartup: event(), onConnect: event(), onMessage: event() },
    alarms: { onAlarm: event() },
  });
  let chrome = makeChrome();
  globalThis.chrome = chrome;
  const send = (message) => new Promise((resolve, reject) =>
    chrome.runtime.onMessage.listener(message, {}, (response) => response.error ? reject(new Error(response.error)) : resolve(response.snapshot)));
  const advance = async (ms) => { now += ms; return send({ type: "get-state" }); };
  const switchTo = async (id, domain) => {
    active = { id, windowId: 1, url: `https://${domain}`, active: true };
    chrome.tabs.onActivated.listener({ tabId: id, windowId: 1 });
    return send({ type: "get-state" });
  };

  try {
    await import("../worker.js?powerup-integration");
    let snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.powerUpCharges, 0);
    assert.equal(local.powerUpEarnedThousandths, 99_999_000);
    snapshot = await advance(1000);
    assert.equal(snapshot.scoreUnits, 10_000_000);
    assert.equal(snapshot.powerUpCharges, 1);
    assert.equal(local.powerUpCharges, 1);
    snapshot = await send({ type: "activate-power-up" });
    const expiry = wallStart + now + 3_600_000;
    assert.equal(snapshot.powerUpCharges, 0);
    assert.equal(snapshot.powerUpUntil, expiry);
    assert.equal(local.powerUpUntil, expiry);

    snapshot = await advance(1000);
    assert.equal(snapshot.scoreUnits, 10_000_200);
    await switchTo(2, "games.test");
    snapshot = await advance(1000);
    assert.equal(snapshot.scoreUnits, 10_000_000);
    assert.equal(local.powerUpEarnedThousandths, 100_002_000);
    assert.equal(local.powerUpProgressThousandths, 2000);

    await switchTo(3, "neutral.test");
    // The boost uses wall-clock time even while scoring is paused or the worker
    // is stopped. Recreate the worker from the persisted storage at that time.
    now = expiry - wallStart - 500;
    chrome = makeChrome();
    globalThis.chrome = chrome;
    await import("../worker.js?powerup-integration-restart");
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.powerUpUntil, expiry);
    assert.equal(snapshot.powerUpCharges, 0);
    await switchTo(1, "work.test");
    const beforeExpiry = (await send({ type: "get-state" })).scoreUnits;
    snapshot = await advance(1000);
    assert.equal(snapshot.scoreUnits - beforeExpiry, 150);
    assert.equal(local.powerUpEarnedThousandths, 100_003_500);
    snapshot = await advance(1000);
    assert.equal(snapshot.scoreUnits - beforeExpiry, 250);
    await assert.rejects(send({ type: "activate-power-up" }), /No power-ups/);
  } finally {
    globalThis.performance = old.performance;
    Date.now = old.dateNow;
    globalThis.setTimeout = old.setTimeout;
    globalThis.clearTimeout = old.clearTimeout;
    if (old.chrome === undefined) delete globalThis.chrome; else globalThis.chrome = old.chrome;
  }
});
