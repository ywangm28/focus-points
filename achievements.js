// Achievement evaluation is derived from local records and preserves unlocks once earned.
// Timeline intervals have exclusive ends; missing intervals are unobserved.
const DAY_PREFIX = "timeline:";
const SCORE_PREFIX = "dailyScore:";
const POINT_SCALE = 100;
const HOUR = 60 * 60 * 1000;
const SCORE_GOALS = [10000, 20000, 30000, 40000, 50000, 60000, 70000, 80000, 90000, 100000];

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function localStart(day) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return parts ? new Date(+parts[1], +parts[2] - 1, +parts[3]) : null;
}

function coverage(intervals, start, end, allowedKind) {
  const spans = intervals
    .filter((segment) => Array.isArray(segment) && segment[2] === allowedKind && Number.isFinite(segment[0]) && Number.isFinite(segment[1]) && segment[1] > start && segment[0] < end)
    .map((segment) => [Math.max(start, segment[0]), Math.min(end, segment[1])])
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let left = start;
  let hasSpan = false;
  for (const [begin, finish] of spans) {
    if (finish > left) {
      // Samples use monotonic elapsed time and wall-clock endpoints. Join the
      // same 2ms rounding gaps as timeline storage, including at boundaries.
      const joined = begin > left && begin - left <= 2;
      total += finish - (joined ? left : Math.max(left, begin));
      left = finish;
      hasSpan = true;
    }
  }
  if (hasSpan && end > left && end - left <= 2) total += end - left;
  return total;
}

function nextDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
}

// activityUpdates creates a new array when a day changes. Cache immutable daily
// arrays by identity so older history is not rescanned on every score sample.
const dayCoverageCache = new WeakMap();
function dayCoverage(intervals, date) {
  const dayStart = date.getTime();
  const cached = dayCoverageCache.get(intervals);
  if (cached && cached.dayStart === dayStart) return cached.hours;
  const hours = Array.from({ length: 24 }, (_, hour) => {
    const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour).getTime();
    const end = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour + 1).getTime();
    return { start, end, productive: end - start === HOUR ? coverage(intervals, start, end, "productive") : 0 };
  });
  dayCoverageCache.set(intervals, { dayStart, hours });
  return hours;
}

/**
 * storage: chrome.storage.local state (including timeline:YYYY-MM-DD and
 * dailyScore:YYYY-MM-DD). Call after recording activity/score; persist unlocks
 * only when changed. now is an epoch timestamp for deterministic testing.
 */
export function evaluateAchievements(storage, now = Date.now()) {
  const unlocks = { ...(storage.achievementUnlocks || {}) };
  let changed = false;
  // Old online-hour unlocks could have come from neutral or unproductive sites.
  // They cannot be verified retrospectively, so reset just these once. Store
  // the migration marker alongside the persisted unlocks to keep this atomic.
  const migrationKey = "__productiveWebsiteHoursV1";
  if (!Object.hasOwn(unlocks, migrationKey)) {
    for (const id of Object.keys(unlocks)) {
      if (id.startsWith("online-hour:") || id === "all-online-hours") delete unlocks[id];
    }
    unlocks[migrationKey] = 1;
    changed = true;
  }
  const unlock = (id) => {
    if (!Object.hasOwn(unlocks, id)) { unlocks[id] = now; changed = true; }
  };
  const achievements = [];
  const add = (id, title, description, progress, goal, progressLabel) => {
    achievements.push({ id, title, description, progress, goal, progressLabel, unlocked: Object.hasOwn(unlocks, id) });
  };
  const days = Object.keys(storage).filter((key) => key.startsWith(DAY_PREFIX)).map((key) => key.slice(DAY_PREFIX.length)).sort();
  const bestHour = Array(24).fill(0);
  for (const day of days) {
    const date = localStart(day);
    if (!date || dateKey(date) !== day) continue;
    const intervals = Array.isArray(storage[DAY_PREFIX + day]) ? storage[DAY_PREFIX + day] : [];
    const hours = dayCoverage(intervals, date);
    for (let hour = 0; hour < 24; hour++) {
      const { start, end, productive } = hours[hour];
      // A daylight-saving transition is not a complete ordinary clock hour.
      if (end - start !== HOUR || start >= now) continue;
      const observed = end <= now ? productive : coverage(intervals, start, now, "productive");
      bestHour[hour] = Math.max(bestHour[hour], observed);
      if (end <= now && observed >= HOUR) unlock(`hour:${hour}`);
    }
  }
  for (let hour = 0; hour < 24; hour++) {
    const id = `hour:${hour}`;
    const label = `${String(hour).padStart(2, "0")}:00–${String((hour + 1) % 24).padStart(2, "0")}:00`;
    add(id, label, "Productive for a complete local clock hour.", bestHour[hour], HOUR,
      Object.hasOwn(unlocks, id) ? "Complete" : `Best: ${Math.floor(bestHour[hour] / 60000)} of 60 min`);
  }
  const completedHours = Array.from({ length: 24 }, (_, hour) => Object.hasOwn(unlocks, `hour:${hour}`)).filter(Boolean).length;
  if (completedHours === 24) unlock("all-hours");
  add("all-hours", "Around the clock", "Complete all 24 productive hour achievements. Reward: one double-points power-up.", completedHours, 24, `${completedHours} of 24 hours`);

  // This record contains productive websites only. Older generic browsing
  // observations and timeline segments cannot identify past website activity.
  let onlineMask = 0;
  for (const [key, value] of Object.entries(storage)) {
    if (key.startsWith("productiveOnlineHours:") && Number.isInteger(value) && value >= 0) onlineMask |= value;
  }
  for (let hour = 0; hour < 24; hour++) {
    const id = `online-hour:${hour}`;
    if (onlineMask & (1 << hour)) unlock(id);
    const label = `${String(hour).padStart(2, "0")}:00–${String((hour + 1) % 24).padStart(2, "0")}:00`;
    add(id, `Productive website at ${label}`, "Visit a productive website for any amount of time during this local clock hour.",
      Object.hasOwn(unlocks, id) ? 1 : 0, 1, Object.hasOwn(unlocks, id) ? "Complete" : "Not yet recorded");
  }
  const onlineHours = Array.from({ length: 24 }, (_, hour) => Object.hasOwn(unlocks, `online-hour:${hour}`)).filter(Boolean).length;
  if (onlineHours === 24) unlock("all-online-hours");
  add("all-online-hours", "Productive websites around the clock", "Visit a productive website during each of the 24 clock hours, on any days.", onlineHours, 24, `${onlineHours} of 24 hours`);

  // Count only complete calendar days after this feature started recording.
  // Missing daily counters represent zero recorded openings, not old history.
  const openTrackingStart = Number(storage.unproductiveOpenTrackingStartedAt);
  let bestOpenCount = Infinity;
  if (Number.isFinite(openTrackingStart) && openTrackingStart > 0 && openTrackingStart <= now) {
    let date = nextDay(new Date(openTrackingStart));
    while (nextDay(date).getTime() <= now) {
      const count = storage[`unproductiveOpens:${dateKey(date)}`];
      bestOpenCount = Math.min(bestOpenCount, Number.isInteger(count) && count >= 0 ? count : 0);
      date = nextDay(date);
    }
  }
  for (const limit of [3, 5, 10]) {
    const id = `unproductive-opens-under:${limit}`;
    if (bestOpenCount < limit) unlock(id);
    const earned = Object.hasOwn(unlocks, id);
    const progressLabel = earned ? "Complete" : Number.isFinite(bestOpenCount)
      ? `Fewest on a completed day: ${bestOpenCount}` : "Waiting for a full tracked day";
    add(id, `Fewer than ${limit} unproductive visits`, `Finish a calendar day with fewer than ${limit} recorded openings of unproductive websites.`, earned ? 1 : 0, 1, progressLabel);
  }

  const dailyScores = Object.entries(storage).filter(([key, value]) => key.startsWith(SCORE_PREFIX) && Number.isFinite(value));
  const bestScore = Math.max(0, ...dailyScores.map(([, value]) => value / POINT_SCALE));
  const today = dateKey(new Date(now));
  const lowestScore = Math.min(0, ...dailyScores.filter(([key]) => key.slice(SCORE_PREFIX.length) < today).map(([, value]) => value / POINT_SCALE));
  const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
  for (const goal of SCORE_GOALS) {
    const id = `daily-score:${goal}`;
    if (bestScore > goal) unlock(id);
    add(id, `${format.format(goal)}-point day`, `Score more than ${format.format(goal)} points in one day.`, Math.max(0, bestScore), goal,
      Object.hasOwn(unlocks, id) ? "Complete" : `Best: ${format.format(bestScore)} points`);
  }
  if (lowestScore < 0) unlock("negative-day");
  add("negative-day", "In the red", "Finish a day with a negative score.", lowestScore < 0 ? 1 : 0, 1,
    Object.hasOwn(unlocks, "negative-day") ? "Complete" : "Not yet earned");

  // A no-activity day means no productive activity was *recorded* on that
  // calendar day. We cannot observe productivity outside the extension.
  let bestRun = 0;
  let run = 0;
  const trackingStart = Number(storage.trackingStartedAt);
  if (Number.isFinite(trackingStart) && trackingStart > 0 && trackingStart <= now) {
    let date = nextDay(new Date(trackingStart));
    while (nextDay(date).getTime() <= now) {
      const start = date.getTime();
      const end = nextDay(date).getTime();
      const intervals = storage[DAY_PREFIX + dateKey(date)];
      const productive = Array.isArray(intervals) && intervals.some((segment) => Array.isArray(segment) &&
        segment[2] === "productive" && segment[1] > start && segment[0] < end);
      run = !productive ? run + 1 : 0;
      bestRun = Math.max(bestRun, run);
      date = nextDay(date);
    }
  }
  if (bestRun >= 1) unlock("slacking-day");
  if (bestRun >= 7) unlock("slacking-week");
  add("slacking-day", "Slacking: one day", "A calendar day with no recorded productive activity.", Math.min(bestRun, 1), 1,
    Object.hasOwn(unlocks, "slacking-day") ? "Complete" : "No qualifying day yet");
  add("slacking-week", "Slacking: one week", "Seven consecutive calendar days with no recorded productive activity.", Math.min(bestRun, 7), 7,
    Object.hasOwn(unlocks, "slacking-week") ? "Complete" : `Best: ${bestRun} of 7 days`);
  return { achievements, unlocks, changed, allHoursCompleted: Object.hasOwn(unlocks, "all-hours") };
}
