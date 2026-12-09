import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('productive website hour unlocks reach the panel on startup and during an initial-load race', async () => {
  const html = await readFile(new URL('../panel.html', import.meta.url), 'utf8');
  const saved = { document: globalThis.document, location: globalThis.location, chrome: globalThis.chrome,
    performance: globalThis.performance, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval };
  const originalNow = Date.now;
  let wall = new Date(2026, 11, 9, 12, 30).getTime(), mono = 1000;
  Date.now = () => wall;
  const events = () => ({ listener: null, addListener(fn) { this.listener = fn; } });
  const listeners = [];
  const local = { rules: [{ domain: 'work.test', kind: 'productive' }], achievementUnlocks: { 'online-hour:5': 1, 'daily-score:10000': 2 } };
  const session = {};
  let delayedGet = false, resolveGet;
  const makeStorage = (data, area) => ({
    async get(keys) {
      const snapshot = structuredClone(data);
      if (area === 'local' && keys == null && delayedGet) {
        delayedGet = false;
        await new Promise((resolve) => { resolveGet = resolve; });
      }
      if (keys == null) return snapshot;
      if (typeof keys === 'string') return { [keys]: snapshot[keys] };
      return Object.fromEntries(keys.filter((key) => key in snapshot).map((key) => [key, snapshot[key]]));
    },
    async set(values) {
      const changes = {};
      for (const [key, value] of Object.entries(structuredClone(values))) {
        changes[key] = { oldValue: data[key], newValue: value };
        data[key] = value;
      }
      for (const listener of listeners) listener(changes, area);
    },
  });
  const messages = events();
  const active = { id: 1, windowId: 1, active: true, url: 'https://work.test/' };
  const chrome = {
    storage: { local: makeStorage(local, 'local'), session: makeStorage(session, 'session'), onChanged: { addListener(fn) { listeners.push(fn); } } },
    windows: { getLastFocused: async () => ({ id: 1, focused: true, state: 'normal' }), get: async () => ({ focused: true, state: 'normal' }), onFocusChanged: events() },
    tabs: { query: async () => [active], get: async () => active, onActivated: events(), onUpdated: events(), onRemoved: events(), onReplaced: events() },
    idle: { queryState: async () => 'active', onStateChanged: events() },
    runtime: { id: 'test-extension', onInstalled: events(), onStartup: events(), onConnect: events(), onMessage: messages,
      sendMessage: (message) => new Promise((resolve) => messages.listener(message, {}, resolve)) },
    alarms: { onAlarm: events() },
  };
  class Element {
    constructor() { this.listeners = {}; this.children = []; this.dataset = {}; this.style = {}; this.hidden = false; this.open = false; }
    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
    click() { for (const listener of this.listeners.click ?? []) listener({ target: this }); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(name, value) { this[name] = value; }
  }
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
  const buttons = ['home', 'activity', 'achievements'].map((view) => { const button = new Element(); button.dataset.view = view; return button; });
  const document = { visibilityState: 'hidden', getElementById: (id) => id === 'timeline-view' ? null : elements.get(id),
    createElement: () => new Element(), querySelectorAll: () => buttons, addEventListener() {} };
  elements.get('achievements-view').hidden = true;
  try {
    Object.assign(globalThis, { document, location: { protocol: 'chrome-extension:' }, chrome,
      performance: { now: () => mono }, setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1 });
    await import('../worker.js?productive-panel-integration');
    await import('../panel.js?productive-panel-integration');
    assert.ok(Object.hasOwn(local.achievementUnlocks, 'online-hour:12'));
    assert.equal(Object.hasOwn(local.achievementUnlocks, 'online-hour:5'), false, 'legacy unverified hours reset');
    assert.equal(local.achievementUnlocks['daily-score:10000'], 2, 'other achievements are retained');

    // The first storage read returns an old snapshot after another hour has
    // been recorded. The panel must retry rather than show the stale result.
    delayedGet = true;
    buttons[2].click();
    assert.equal(typeof resolveGet, 'function');
    wall = new Date(2026, 11, 9, 13, 0).getTime(); mono += 1000;
    await chrome.runtime.sendMessage({ type: 'get-state' });
    assert.ok(Object.hasOwn(local.achievementUnlocks, 'online-hour:13'));
    resolveGet();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const group = elements.get('achievements-view').children.find((section) => section.children?.[0]?.textContent === 'Productive website visits');
    assert.ok(group, 'productive website group is rendered');
    assert.equal(elements.get('achievements-view').children[2], group, 'any-time visits appear before full productive hours');
    assert.match(group.children[1].textContent, /Any amount of time/);
    assert.match(elements.get('achievements-view').children[3].children[1].textContent, /full, continuous/);
    const cards = group.children[2].children;
    assert.equal(cards[12].dataset.unlocked, 'true');
    assert.equal(cards[13].dataset.unlocked, 'true');
    assert.equal(cards[5].dataset.unlocked, 'false');
  } finally {
    Date.now = originalNow;
    Object.assign(globalThis, saved);
  }
});
