import test from 'node:test';
import assert from 'node:assert/strict';
import { activityUpdates, localDay, localDayBounds, timelineKey } from '../timeline.js';

function record(state, kind, streakMs, durationMs, endMs, interval = 1800) {
  const updates = activityUpdates(state, kind, streakMs, durationMs, endMs, interval);
  Object.assign(state, updates);
  return updates;
}

test('adjacent same-streak samples merge, while neutral gaps and kinds stay distinct', () => {
  const state = {};
  const end = new Date(2026, 0, 3, 14, 0).getTime();
  record(state, 'productive', 0, 1000, end);
  record(state, 'productive', 1000, 1000, end + 1000);
  record(state, 'productive', 2000, 1000, end + 4000);
  record(state, 'unproductive', 0, 1000, end + 5000);
  assert.deepEqual(state[timelineKey(localDay(end))], [
    [end - 1000, end + 1000, 'productive', 0],
    [end + 3000, end + 4000, 'productive', 0],
    [end + 4000, end + 5000, 'unproductive', 0],
  ]);
});

test('splits at multiplier and local midnight boundaries and preserves existing state', () => {
  const midnight = new Date(2026, 0, 4).getTime();
  const previous = timelineKey(localDay(midnight - 1));
  const today = timelineKey(localDay(midnight));
  const state = {};
  const updates = record(state, 'productive', 1799000, 3000, midnight + 1000);
  assert.deepEqual(updates[previous], [[midnight - 2000, midnight - 1000, 'productive', 0], [midnight - 1000, midnight, 'productive', 1]]);
  assert.deepEqual(updates[today], [[midnight, midnight + 1000, 'productive', 1]]);
  const before = structuredClone(state);
  const more = activityUpdates(state, 'productive', 1802000, 1000, midnight + 2000, 1800);
  assert.deepEqual(state, before);
  assert.equal(more[today][0][1], midnight + 2000);
});

test('rejects invalid intervals and date bounds use local midnights', () => {
  assert.deepEqual(activityUpdates({}, 'neutral', 0, 1000, Date.now(), 1800), {});
  assert.deepEqual(activityUpdates({}, 'productive', 0, 1000, Date.now(), 0), {});
  assert.equal(localDayBounds('2026-02-31'), null);
  const [start, end] = localDayBounds('2026-03-08');
  assert.equal(localDay(start), '2026-03-08');
  assert.equal(localDay(end), '2026-03-09');
});

test('new activity stays at the 8× tier while preserving older recorded tiers', () => {
  const end = new Date(2026, 0, 3, 14).getTime();
  const key = timelineKey(localDay(end));
  const state = { [key]: [[end - 10000, end - 9000, 'productive', 5]] };
  const updates = record(state, 'productive', 3500, 5000, end, 1);
  assert.deepEqual(updates[key], [
    [end - 10000, end - 9000, 'productive', 5],
    [end - 5000, end, 'productive', 3],
  ]);
});

test('timeline view mounts, loads intervals, and positions local clock labels on a daylight-saving day', async () => {
  process.env.TZ = 'America/Detroit';
  const { mountTimeline } = await import('../timeline-view.js');
  class Element {
    constructor() { this.children = []; this.classList = { add() {} }; this.style = { setProperty(name, value) { this[name] = value; } }; this.handlers = {}; }
    setAttribute() {}
    addEventListener(name, fn) { this.handlers[name] = fn; }
    replaceChildren() { this.children = []; }
    append(child) { this.children.push(child); }
  }
  const elements = Object.fromEntries(['#timeline-date', '.timeline-bar', '.timeline-axis', '.timeline-summary', '.timeline-intervals'].map((selector) => [selector, new Element()]));
  const container = new Element();
  container.querySelector = (selector) => elements[selector];
  const initialDocument = globalThis.document;
  const initialChrome = globalThis.chrome;
  const [start] = localDayBounds('2026-03-08');
  globalThis.document = { createElement: () => new Element() };
  globalThis.chrome = { storage: { local: { async get(key) {
    return key === 'timeline:2026-03-08' ? { [key]: [[start, start + 1800000, 'productive', 0]] } : {};
  } }, onChanged: { addListener() {} } } };
  try {
    mountTimeline(container);
    await new Promise((resolve) => setImmediate(resolve));
    elements['#timeline-date'].value = '2026-03-08';
    await elements['#timeline-date'].handlers.change();
    assert.equal(elements['.timeline-bar'].children.length, 1);
    assert.match(elements['.timeline-summary'].textContent, /0h 30m productive/);
    assert.equal(elements['.timeline-intervals'].children.length, 1);
    const axis = elements['.timeline-axis'].children;
    assert.equal(axis[1].textContent, '6am');
    assert.ok(Math.abs(parseFloat(axis[1].style.left) - 5 / 23 * 100) < 1e-9);
    assert.ok(Math.abs(parseFloat(axis[2].style.left) - 11 / 23 * 100) < 1e-9);
  } finally {
    globalThis.document = initialDocument;
    globalThis.chrome = initialChrome;
  }
});
