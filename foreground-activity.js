import { localDay } from './timeline.js';
import { websiteDomain } from './game.js';

// Only the daily aggregate is kept in local storage. The ephemeral foreground
// identity belongs in chrome.storage.session so service-worker restarts do not
// count the same visit twice, and it disappears when the browser closes.
export function observeForeground(state, previous, target, now = Date.now()) {
  if (!Number.isFinite(now)) return { updates: {}, current: previous ?? null };
  const domain = websiteDomain(target?.address);
  if (!domain || !Number.isInteger(target?.tabId) || !Number.isInteger(target?.windowId)) {
    return { updates: {}, current: null };
  }

  const current = { tabId: target.tabId, windowId: target.windowId, domain };
  const sameVisit = previous?.tabId === current.tabId &&
    previous?.windowId === current.windowId && previous?.domain === domain;
  const updates = {};
  const day = localDay(now);
  if (target.rule?.kind === 'productive') {
    const onlineKey = `productiveOnlineHours:${day}`;
    const savedHours = Number.isInteger(state[onlineKey]) ? state[onlineKey] : 0;
    const hours = savedHours | (1 << new Date(now).getHours());
    if (hours !== savedHours) updates[onlineKey] = hours;
  }

  if (!sameVisit && target.rule?.kind === 'unproductive') {
    const countKey = `unproductiveOpens:${day}`;
    const count = Number.isSafeInteger(state[countKey]) && state[countKey] >= 0 ? state[countKey] : 0;
    updates[countKey] = Math.min(Number.MAX_SAFE_INTEGER, count + 1);
  }
  return { updates, current };
}

// Record clock-hour boundaries inside a short verified productive website interval. The
// worker must only pass intervals validated with its monotonic/wall clock check;
// the cap also avoids crediting time while the service worker was suspended.
export function onlineIntervalUpdates(state, start, end) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 2400) return {};
  const result = {};
  // A validated interval is short enough to touch at most two clock hours,
  // including the local midnight and daylight-saving boundaries. Its end is
  // exclusive: leaving exactly on the hour does not count as being there after.
  for (const at of [start, Math.max(start, end - 1)]) {
    const key = `productiveOnlineHours:${localDay(at)}`;
    const saved = Number.isInteger(result[key]) ? result[key] :
      (Number.isInteger(state[key]) ? state[key] : 0);
    const hours = saved | (1 << new Date(at).getHours());
    if (hours !== (state[key] ?? 0)) result[key] = hours;
  }
  return result;
}
