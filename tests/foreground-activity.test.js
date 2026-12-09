import test from 'node:test';
import assert from 'node:assert/strict';
import { observeForeground } from '../foreground-activity.js';
import { localDay } from '../timeline.js';

const time = new Date(2026, 11, 7, 15, 5).getTime();
const day = localDay(time);
const productive = { kind: 'productive' };
const unproductive = { kind: 'unproductive' };
const site = (address, tabId, rule = null, windowId = 1) => ({ address, tabId, windowId, rule });

function sample(state, previous, target, now = time) {
  const result = observeForeground(state, previous, target, now);
  Object.assign(state, result.updates);
  return result.current;
}

test('online hours require a productive website and ignore local PDFs and Chrome pages', () => {
  const state = {};
  let previous = sample(state, null, site('https://example.com/', 1, productive));
  previous = sample(state, previous, site('https://neutral.test/', 2), time + 3600000);
  previous = sample(state, previous, site('https://reddit.com/', 3, unproductive), time + 7200000);
  assert.equal(state[`productiveOnlineHours:${day}`], (1 << 15));
  previous = sample(state, previous, site('file:///tmp/paper.pdf', 4, productive), time + 10800000);
  previous = sample(state, previous, site('chrome://extensions/', 5), time + 14400000);
  assert.equal(previous, null);
  assert.equal(state[`productiveOnlineHours:${day}`], (1 << 15));
});

test('unproductive opens count transitions, not same-domain navigation, reload, or rule changes', () => {
  const state = {};
  let previous = sample(state, null, site('https://reddit.com/a', 1, unproductive));
  previous = sample(state, previous, site('https://reddit.com/b', 1, unproductive));
  previous = sample(state, previous, site('https://reddit.com/b', 1, productive));
  previous = sample(state, previous, site('https://reddit.com/b', 1, unproductive));
  assert.equal(state[`unproductiveOpens:${day}`], 1);
  previous = sample(state, previous, site('https://reddit.com/b', 2, unproductive));
  previous = sample(state, previous, site('https://reddit.com/b', 1, unproductive));
  previous = sample(state, previous, site('https://example.com/', 1));
  previous = sample(state, previous, site('https://reddit.com/', 1, unproductive));
  previous = sample(state, previous, null);
  previous = sample(state, previous, site('https://reddit.com/', 1, unproductive));
  assert.equal(state[`unproductiveOpens:${day}`], 5);
});

test('restored session identity prevents duplicate count and tracks days separately', () => {
  const state = {};
  const target = site('https://reddit.com/', 1, unproductive);
  const previous = sample(state, null, target);
  const restored = JSON.parse(JSON.stringify(previous));
  const tomorrow = new Date(2026, 11, 8, 0, 1).getTime();
  sample(state, restored, target, tomorrow);
  assert.equal(state[`unproductiveOpens:${day}`], 1);
  assert.equal(state[`unproductiveOpens:${localDay(tomorrow)}`], undefined);
  assert.equal(state[`productiveOnlineHours:${localDay(tomorrow)}`], undefined);
  sample(state, restored, { ...target, rule: productive }, tomorrow);
  assert.equal(state[`productiveOnlineHours:${localDay(tomorrow)}`], 1);
});

test('verified intervals record both sides of a local hour or midnight without inventing long gaps', async () => {
  const { onlineIntervalUpdates } = await import('../foreground-activity.js');
  const midnight = new Date(2026, 11, 8).getTime();
  assert.deepEqual(onlineIntervalUpdates({}, midnight - 500, midnight + 500), {
    [`productiveOnlineHours:${localDay(midnight - 1)}`]: 1 << 23,
    [`productiveOnlineHours:${localDay(midnight)}`]: 1,
  });
  assert.deepEqual(onlineIntervalUpdates({}, midnight - 1000, midnight), {
    [`productiveOnlineHours:${localDay(midnight - 1)}`]: 1 << 23,
  });
  assert.deepEqual(onlineIntervalUpdates({}, midnight - 3000, midnight), {});
});
