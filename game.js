import { powerUpMultiplier, recordEarnedPoints } from "./powerups.js";

export const POINT_SCALE = 100;
export const SCORE_TICK_MS = 100;
export const DEFAULT_DOUBLING_SECONDS = 1800;
// This is the total rate limit, including any active power-up.
export const MAX_MULTIPLIER = 8;

const TICKS_PER_SECOND = 1000 / SCORE_TICK_MS;
const MAX_STORED_THOUSANDTHS = Number.MAX_SAFE_INTEGER;
const boundedScore = (amount) => Math.max(-MAX_STORED_THOUSANDTHS, Math.min(MAX_STORED_THOUSANDTHS, amount));
const DAILY_SCORE_PREFIX = "dailyScore:";
const MAX_SAMPLE_GAP = 2400;
const CLOCK_TOLERANCE = 250;

export function websiteDomain(address) {
  try {
    const url = new URL(address);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.hostname.replace(/\.$/, "");
    }
  } catch {
    // Browser pages and incomplete URLs don't have a website domain.
  }
  return null;
}

function ruleDomain(input) {
  const value = input.trim();
  const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  const domain = websiteDomain(address);
  if (!value || /\s/.test(value) || !domain || !/^[a-z0-9.[\]:-]+$/.test(domain)) {
    throw new Error("Enter a valid website domain or URL.");
  }
  const url = new URL(address);
  if (url.username || url.password || value.includes("\\")) {
    throw new Error("Enter a valid website domain or URL.");
  }
  return domain;
}

export function matchRule(rules, domain) {
  let bestMatch = null;
  for (const rule of rules) {
    const matches = domain === rule.domain || domain?.endsWith(`.${rule.domain}`);
    if (matches && (!bestMatch || rule.domain.length > bestMatch.domain.length)) {
      bestMatch = rule;
    }
  }
  return bestMatch;
}

// Local PDFs are always productive. Keep the filename out of stored snapshots.
const LOCAL_PDF_RULE = Object.freeze({ domain: null, kind: "productive" });

export function siteRule(rules, address) {
  try {
    const url = new URL(address);
    if (url.protocol === "file:" && /\.pdf$/i.test(decodeURIComponent(url.pathname))) {
      return LOCAL_PDF_RULE;
    }
  } catch {
    // Invalid or incomplete URLs do not match a site.
  }
  return matchRule(rules, websiteDomain(address));
}

export function updateRules(rules, message) {
  if (message.type === "remove-rule") {
    return rules.filter((rule) => rule.domain !== message.domain);
  }

  const { previousDomain, rule } = message;
  const domain = ruleDomain(rule.domain);
  if (rule.kind !== "productive" && rule.kind !== "unproductive") {
    throw new Error("Choose whether the site earns or loses points.");
  }
  if (domain !== previousDomain && rules.some((entry) => entry.domain === domain)) {
    throw new Error("This website already has a rule. Open that rule to edit it.");
  }
  const updated = { domain, kind: rule.kind };
  if (previousDomain) {
    if (!rules.some((entry) => entry.domain === previousDomain)) {
      throw new Error("This rule was removed. Close the editor and add it again.");
    }
    return rules.map((entry) => entry.domain === previousDomain ? updated : entry);
  }
  return [...rules, updated];
}

export function multiplierProgress(_rule, seconds, doublingSeconds = DEFAULT_DOUBLING_SECONDS, powerUpFactor = 1) {
  const intervalSeconds = doublingSeconds;
  const steps = Math.floor(seconds / intervalSeconds);
  const factor = Math.min(MAX_MULTIPLIER, 2 ** Math.min(3, steps) * powerUpFactor);
  const hasNext = factor < MAX_MULTIPLIER;
  return {
    factor,
    nextFactor: hasNext ? factor * 2 : null,
    intervalSeconds,
    remainingSeconds: hasNext ? (steps + 1) * intervalSeconds - seconds : null,
  };
}

export function currentRate(rule, seconds, doublingSeconds = DEFAULT_DOUBLING_SECONDS, powerUpFactor = 1) {
  const factor = multiplierProgress(rule, seconds, doublingSeconds, powerUpFactor).factor;
  return rule.kind === "productive" ? factor : -factor;
}

export function elapsedSeconds(milliseconds) {
  return Math.floor(milliseconds / SCORE_TICK_MS) / TICKS_PER_SECOND;
}

export function clockSample() {
  return { monotonic: performance.now(), wall: Date.now() };
}

export function sampleDelta(previous, now) {
  const elapsed = now.monotonic - previous.monotonic;
  const wallElapsed = now.wall - previous.wall;
  if (elapsed < 0 || elapsed > MAX_SAMPLE_GAP || wallElapsed < 0 ||
      wallElapsed > MAX_SAMPLE_GAP || Math.abs(elapsed - wallElapsed) > CLOCK_TOLERANCE) {
    return null;
  }
  return elapsed;
}

export function localDate(timestamp = Date.now()) {
  const date = new Date(timestamp);
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function dailyScoreKey(day) {
  return DAILY_SCORE_PREFIX + day;
}

export function scoreUpdates(scores, rule, previousElapsed, elapsed, sampledAt) {
  const previousTick = Math.floor(previousElapsed / SCORE_TICK_MS);
  const completedTick = Math.floor(elapsed / SCORE_TICK_MS);
  if (previousTick === completedTick) return null;

  // Accumulate whole thousandths of a point and retain the stored cent scale.
  const updates = { scoreUnits: Math.round(scores.scoreUnits * TICKS_PER_SECOND) };
  let earnedThousandths = 0;
  for (let tick = previousTick + 1; tick <= completedTick; tick++) {
    const completedAt = sampledAt - (elapsed - tick * SCORE_TICK_MS);
    const day = dailyScoreKey(localDate(completedAt));
    const tickStart = (tick - 1) / TICKS_PER_SECOND;
    const thousandths = Math.round(currentRate(rule, tickStart, scores.doublingSeconds,
      powerUpMultiplier(scores, completedAt - 1)) * POINT_SCALE);
    if (thousandths > 0) earnedThousandths += thousandths;
    updates[day] = boundedScore((updates[day] ?? Math.round((scores[day] ?? 0) * TICKS_PER_SECOND)) + thousandths);
    updates.scoreUnits = boundedScore(updates.scoreUnits + thousandths);
  }
  for (const key of Object.keys(updates)) updates[key] /= TICKS_PER_SECOND;
  if (earnedThousandths > 0) Object.assign(updates, recordEarnedPoints(scores, earnedThousandths / TICKS_PER_SECOND));
  return updates;
}

export function advanceSession(scores, rule, visitElapsed, delta, sampledAt) {
  const productive = rule.kind === "productive";
  // Each kind has a continuous streak across sites, paused while no rule applies.
  const previousElapsed = productive ? (scores.productiveElapsed ?? 0) : (scores.unproductiveElapsed ?? 0);
  const elapsed = previousElapsed + delta;
  const productiveElapsed = productive ? elapsed : 0;
  const unproductiveElapsed = productive ? 0 : elapsed;
  const totals = scoreUpdates(scores, rule, previousElapsed, elapsed, sampledAt);
  const reset = productive ? scores.unproductiveElapsed > 0 : scores.productiveElapsed > 0;
  const updates = totals || reset ? { ...totals, productiveElapsed, unproductiveElapsed } : null;
  return { elapsed, productiveElapsed, unproductiveElapsed, updates };
}

export function scoreSummary(scores) {
  const day = localDate();
  return {
    day,
    scoreUnits: scores.scoreUnits,
    todayUnits: scores[dailyScoreKey(day)] ?? 0,
    productiveSeconds: elapsedSeconds(scores.productiveElapsed ?? 0),
  };
}

export function previousDailyScores(scores, today) {
  return Object.entries(scores)
    .filter(([key]) => key.startsWith(DAILY_SCORE_PREFIX))
    .map(([key, units]) => ({ day: key.slice(DAILY_SCORE_PREFIX.length), units }))
    .filter(({ day }) => day < today)
    .sort((a, b) => b.day.localeCompare(a.day));
}
