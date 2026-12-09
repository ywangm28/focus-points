// Recorded intervals deliberately contain no domain names or page contents.
// Each value is [start, end, kind, streak tier], in milliseconds since epoch.
export const TIMELINE_PREFIX = "timeline:";

export function timelineKey(day) {
  return TIMELINE_PREFIX + day;
}

export function localDay(timestamp) {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function localDayBounds(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [year, month, date] = day.split("-").map(Number);
  const start = new Date(year, month - 1, date);
  if (localDay(start.getTime()) !== day) return null;
  const end = new Date(year, month - 1, date + 1);
  return [start.getTime(), end.getTime()];
}

/**
 * Build immutable storage updates for an observed scoring interval. startStreak
 * and duration are milliseconds; end is the wall-clock sample. Neutral and
 * unknown periods are not recorded. Midnight and rate changes split segments.
 */
export function activityUpdates(state, kind, startStreak, duration, end, doublingSeconds) {
  if (!['productive', 'unproductive'].includes(kind) || !Number.isFinite(duration) || duration <= 0 ||
      !Number.isFinite(end) || !Number.isFinite(startStreak) || startStreak < 0 ||
      !Number.isFinite(doublingSeconds) || doublingSeconds <= 0) return {};
  const result = {};
  const interval = doublingSeconds * 1000;
  const start = end - duration;
  let cursor = start;
  while (cursor < end) {
    const day = localDay(cursor);
    const key = timelineKey(day);
    const dayEnd = localDayBounds(day)[1];
    const streak = startStreak + (cursor - start);
    const tier = Math.min(3, Math.floor(streak / interval));
    const untilTier = tier === 3 ? Infinity : (tier + 1) * interval - streak;
    const next = Math.min(end, dayEnd, cursor + untilTier);
    if (!(next > cursor)) break;
    const segments = result[key] ??= (state[key] ?? []).map((segment) => [...segment]);
    const last = segments.at(-1);
    // Wall-clock and monotonic samples have sub-millisecond rounding differences.
    // Join matching adjacent samples without swallowing meaningful neutral gaps.
    if (last && last[2] === kind && last[3] === tier && cursor >= last[0] && cursor <= last[1] + 2) {
      last[1] = Math.max(last[1], next);
    } else {
      segments.push([cursor, next, kind, tier]);
    }
    cursor = next;
  }
  return result;
}
