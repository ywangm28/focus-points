import test from 'node:test';
import assert from 'node:assert/strict';

test('worker records online hours and website openings through switches, overrides, midnight, and restart', async () => {
  let elapsed = 0;
  const wallStart = new Date(2026, 11, 7, 12).getTime();
  const savedPerformance = globalThis.performance;
  const savedDateNow = Date.now;
  const savedSetTimeout = globalThis.setTimeout;
  const savedClearTimeout = globalThis.clearTimeout;
  globalThis.performance = { now: () => elapsed };
  Date.now = () => wallStart + elapsed;
  globalThis.setTimeout = () => 1;
  globalThis.clearTimeout = () => {};
  const stored = { rules: [
    { domain: 'work.test', kind: 'productive' },
    { domain: 'reddit.test', kind: 'unproductive' },
  ] };
  const session = {};
  let onStorageSet = null;
  let active = { id: 1, windowId: 1, url: 'https://work.test/', active: true };
  const event = () => ({ listener: null, addListener(fn) { this.listener = fn; } });
  const storage = (data) => ({
    async get(keys) {
      if (keys == null) return structuredClone(data);
      if (typeof keys === 'string') return { [keys]: structuredClone(data[keys]) };
      const names = Array.isArray(keys) ? keys : Object.keys(keys);
      return Object.fromEntries(names.filter((key) => key in data).map((key) => [key, structuredClone(data[key])]));
    },
    async set(items) { Object.assign(data, structuredClone(items)); onStorageSet?.(items); },
  });
  function workerChrome() {
    const activated = event(), updated = event(), messages = event();
    const chrome = {
      storage: { local: storage(stored), session: storage(session) },
      windows: { getLastFocused: async () => ({ id: 1, focused: true, state: 'normal' }),
        get: async () => ({ focused: true, state: 'normal' }), onFocusChanged: event() },
      tabs: { query: async () => [active], get: async () => active,
        onActivated: activated, onUpdated: updated, onRemoved: event(), onReplaced: event() },
      idle: { queryState: async () => 'active', onStateChanged: event() },
      runtime: { onInstalled: event(), onStartup: event(), onConnect: event(), onMessage: messages },
      alarms: { onAlarm: event() },
    };
    const send = (message = { type: 'get-state' }) => new Promise((resolve, reject) => {
      messages.listener(message, {}, (result) => result.error ? reject(new Error(result.error)) : resolve(result.snapshot));
    });
    const switchTo = async (id, url) => {
      elapsed += 1000;
      active = { id, windowId: 1, url, active: true };
      activated.listener({ tabId: id, windowId: 1 });
      await send();
    };
    const navigate = async (url) => {
      elapsed += 1000;
      active = { ...active, url };
      updated.listener(active.id, { url }, active);
      await send();
    };
    return { chrome, send, switchTo, navigate, activated };
  }
  try {
    let mock = workerChrome();
    globalThis.chrome = mock.chrome;
    await import('../worker.js?activity-first');
    await mock.send();
    await mock.switchTo(2, 'https://neutral.test/');
    await mock.switchTo(3, 'https://reddit.test/one');
    const day = '2026-12-07';
    assert.equal(stored[`productiveOnlineHours:${day}`], 1 << 12);
    assert.equal(stored[`unproductiveOpens:${day}`], 1);
    await mock.navigate('https://reddit.test/two');
    assert.equal(stored[`unproductiveOpens:${day}`], 1, 'navigation on same site is not a new opening');
    await mock.send({ type: 'activate-site-override', domain: 'reddit.test', expectedKind: 'unproductive' });
    await mock.send({ type: 'clear-site-override', domain: 'reddit.test' });
    assert.equal(stored[`unproductiveOpens:${day}`], 1, 'changing classification alone is not a new opening');
    await mock.switchTo(2, 'https://neutral.test/');
    await mock.switchTo(3, 'https://reddit.test/two');
    assert.equal(stored[`unproductiveOpens:${day}`], 2, 'returning to site counts a new opening');

    mock = workerChrome();
    globalThis.chrome = mock.chrome;
    await import('../worker.js?activity-restart');
    elapsed += 1000;
    await mock.send();
    assert.equal(stored[`unproductiveOpens:${day}`], 2, 'worker restart does not invent another opening');

    // If the worker stops immediately after a rapid transition, its session
    // identity must never get ahead of the corresponding durable open count.
    await mock.switchTo(2, 'https://neutral.test/');
    active = { id: 3, windowId: 1, url: 'https://reddit.test/two', active: true };
    mock.activated.listener({ tabId: 3, windowId: 1 });
    await mock.send();
    assert.equal(stored[`unproductiveOpens:${day}`], 3, 'new opening is durable before session identity');
    mock = workerChrome();
    globalThis.chrome = mock.chrome;
    await import('../worker.js?activity-restart-immediate');
    await mock.send();
    assert.equal(stored[`unproductiveOpens:${day}`], 3);

    // A productive site is held over midnight, then immediately left for a local
    // PDF: the online hour after midnight belongs to the preceding site.
    elapsed = new Date(2026, 11, 7, 23, 59, 59, 500).getTime() - wallStart - 1000;
    await mock.switchTo(2, 'https://work.test/');
    await mock.switchTo(4, 'file:///tmp/reading.pdf');
    assert.equal(stored['productiveOnlineHours:2026-12-08'] & 1, 1);
    assert.equal(stored['unproductiveOpens:2026-12-08'] ?? 0, 0);

    const nextDay = '2026-12-08';
    const at = (hour, minute = 0, second = 0, ms = 0) => {
      elapsed = new Date(2026, 11, 8, hour, minute, second, ms).getTime() - wallStart;
    };
    // Temporarily productive Reddit stops receiving credit exactly on expiry,
    // even when the worker next observes it on the other side of an hour.
    at(0, 59, 59); await mock.switchTo(3, 'https://reddit.test/');
    await mock.send({ type: 'activate-site-override', domain: 'reddit.test', expectedKind: 'unproductive' });
    const expiry = stored.siteOverrides['reddit.test'].until;
    elapsed = expiry - wallStart - 500; await mock.send();
    elapsed += 1000; await mock.send();
    assert.ok(stored[`productiveOnlineHours:${nextDay}`] & (1 << 1));
    assert.equal(stored[`productiveOnlineHours:${nextDay}`] & (1 << 2), 0);

    // Conversely, an override of a normally productive site can expire just
    // before the hour, crediting both the end of that hour and the next.
    at(2, 59, 59); await mock.switchTo(1, 'https://work.test/');
    await mock.send({ type: 'activate-site-override', domain: 'work.test', expectedKind: 'productive' });
    const workExpiry = stored.siteOverrides['work.test'].until;
    elapsed = workExpiry - wallStart - 500; await mock.send();
    elapsed += 1000; await mock.send();
    assert.ok(stored[`productiveOnlineHours:${nextDay}`] & (1 << 4));

    // Settling before a rule change avoids crediting the old classification
    // across an hour while Chrome persists the settings asynchronously.
    at(5, 59, 58, 500); await mock.switchTo(1, 'https://work.test/');
    onStorageSet = (items) => { if (items.rules) elapsed += 1000; };
    await mock.send({ type: 'save-rule', previousDomain: 'work.test', rule: { domain: 'work.test', kind: 'unproductive' } });
    onStorageSet = null;
    assert.equal(stored[`productiveOnlineHours:${nextDay}`] & (1 << 6), 0);

    at(6, 59, 59); await mock.switchTo(3, 'https://reddit.test/');
    assert.equal(stored[`productiveOnlineHours:${nextDay}`] & (1 << 7), 0);
    await mock.send({ type: 'activate-site-override', domain: 'reddit.test', expectedKind: 'unproductive' });
    assert.ok(stored[`productiveOnlineHours:${nextDay}`] & (1 << 7), 'same-site override makes the current hour eligible');
    await mock.send({ type: 'clear-site-override', domain: 'reddit.test' });
    at(7, 59, 59); await mock.switchTo(3, 'https://reddit.test/');
    await mock.switchTo(2, 'https://neutral.test/');
    await mock.switchTo(4, 'file:///tmp/reading.pdf');
    assert.equal(stored[`productiveOnlineHours:${nextDay}`] & (1 << 8), 0, 'unproductive, neutral, and local PDF do not qualify');


  } finally {
    globalThis.performance = savedPerformance;
    Date.now = savedDateNow;
    globalThis.setTimeout = savedSetTimeout;
    globalThis.clearTimeout = savedClearTimeout;
    delete globalThis.chrome;
  }
});
