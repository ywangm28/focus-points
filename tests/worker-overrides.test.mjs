import test from "node:test";
import assert from "node:assert/strict";

test("temporary website overrides are isolated, reversible, and expire at the deadline", async () => {
  let now = 0;
  const start = new Date(2026, 0, 1, 12).getTime();
  const oldPerformance = globalThis.performance;
  const oldDateNow = Date.now;
  const oldSetTimeout = globalThis.setTimeout;
  const oldClearTimeout = globalThis.clearTimeout;
  globalThis.performance = { now: () => now };
  Date.now = () => start + now;
  globalThis.setTimeout = () => 1;
  globalThis.clearTimeout = () => {};
  const event = () => ({ listener: null, addListener(callback) { this.listener = callback; } });
  const local = {
    rules: [{ domain: "work.test", kind: "productive" }, { domain: "games.test", kind: "unproductive" }],
    scoreUnits: 0, productiveElapsed: 0, unproductiveElapsed: 0, doublingSeconds: 1800,
    siteOverrides: { "work.test": { until: start + 1500, originalKind: "productive" } },
  };
  let active = { id: 1, windowId: 1, url: "https://work.test", active: true };
  const activated = event();
  const messages = event();
  globalThis.chrome = {
    storage: { local: { get: async () => ({ ...local }), set: async (v) => Object.assign(local, v) }, session: { set: async () => {} } },
    windows: { getLastFocused: async () => ({ id: 1, focused: true, state: "normal" }), get: async () => ({ focused: true }), onFocusChanged: event() },
    tabs: { query: async () => [active], get: async () => active, onActivated: activated, onRemoved: event(), onReplaced: event(), onUpdated: event() },
    idle: { queryState: async () => "active", onStateChanged: event() },
    runtime: { onInstalled: event(), onStartup: event(), onConnect: event(), onMessage: messages },
    alarms: { onAlarm: event() },
  };
  const send = (message) => new Promise((resolve, reject) => messages.listener(message, {},
    (result) => result.error ? reject(new Error(result.error)) : resolve(result.snapshot)));
  const switchTo = async (url, id = 2) => {
    active = { id, windowId: 1, url, active: true };
    activated.listener({ tabId: id, windowId: 1 });
    return send({ type: "get-state" });
  };
  try {
    await import("../worker.js");
    let snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.activity.rule.kind, "unproductive");
    now += 2000;
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.scoreUnits, -100);
    assert.equal(snapshot.activity.rule.kind, "productive");
    assert.equal(snapshot.productiveSeconds, 0.5);
    assert.deepEqual(snapshot.activeOverrides, []);

    await assert.rejects(send({ type: "activate-site-override", domain: "work.test", expectedKind: "unproductive" }), /current website changed/i);
    snapshot = await send({ type: "activate-site-override", domain: "work.test", expectedKind: "productive" });
    assert.equal(snapshot.activity.rule.kind, "unproductive");
    assert.equal(snapshot.activity.override.until, start + now + 3600000);
    assert.equal(snapshot.productiveSeconds, 0);
    assert.equal(local.rules[0].kind, "productive");
    now += 1000;
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.scoreUnits, -200);

    snapshot = await switchTo("https://sub.work.test");
    assert.equal(snapshot.activity.rule.kind, "productive");
    assert.equal(snapshot.activity.override, undefined);
    snapshot = await switchTo("https://games.test", 3);
    snapshot = await send({ type: "activate-site-override", domain: "games.test", expectedKind: "unproductive" });
    assert.equal(snapshot.activity.rule.kind, "productive");
    assert.equal(snapshot.activeOverrides.length, 2);
    // Editing or removing the underlying rule does not invert or cancel the
    // already chosen temporary classification.
    snapshot = await send({ type: "save-rule", previousDomain: "games.test", rule: { domain: "games.test", kind: "productive" } });
    assert.equal(snapshot.activity.rule.kind, "productive");
    assert.equal(snapshot.activity.override.originalKind, "unproductive");
    assert.equal(snapshot.activeOverrides.find((entry) => entry.domain === "games.test").originalKind, "unproductive");
    snapshot = await send({ type: "remove-rule", domain: "games.test" });
    assert.equal(snapshot.activity.rule.kind, "productive");
    snapshot = await send({ type: "save-rule", rule: { domain: "games.test", kind: "unproductive" } });
    assert.equal(snapshot.activity.rule.kind, "productive");
    now += 1000;
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.scoreUnits, -100);
    snapshot = await send({ type: "clear-site-override", domain: "work.test" });
    assert.equal(snapshot.activeOverrides.length, 1);
    snapshot = await send({ type: "clear-site-override", domain: "games.test" });
    assert.equal(snapshot.activity.rule.kind, "unproductive");
    assert.equal(snapshot.productiveSeconds, 0);
    assert.deepEqual(snapshot.activeOverrides, []);
    await switchTo("https://neutral.test", 4);
    await assert.rejects(send({ type: "activate-site-override", domain: "neutral.test", expectedKind: "productive" }), /no productive\/unproductive rule/i);
  } finally {
    globalThis.performance = oldPerformance;
    Date.now = oldDateNow;
    globalThis.setTimeout = oldSetTimeout;
    globalThis.clearTimeout = oldClearTimeout;
    delete globalThis.chrome;
  }
});
