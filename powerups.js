// The game stores a point as 100 score units; one scoring tick can earn a
// fractional score unit. Keep progress in thousandths of a point so repeated
// small ticks cannot accumulate floating-point error.
export const POWER_UP_POINTS = 100_000;
export const POWER_UP_DURATION_MS = 60 * 60 * 1000;
const THOUSANDTHS_PER_SCORE_UNIT = 10;
const THRESHOLD_THOUSANDTHS = POWER_UP_POINTS * 1000;
const MAX = Number.MAX_SAFE_INTEGER;

function nonnegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

// Return storage updates. Earned progress is separate from the spendable count:
// spending a charge and losing points never erase progress toward the next one.
// Missing fields start at zero. Initialize existing profiles separately below.
export function recordEarnedPoints(state, scoreUnits) {
  if (!Number.isFinite(scoreUnits) || scoreUnits < 0) {
    throw new Error("Earned points must be a nonnegative finite number.");
  }
  const earned = Math.min(MAX, Math.round(scoreUnits * THOUSANDTHS_PER_SCORE_UNIT));
  const progress = nonnegativeInteger(state.powerUpProgressThousandths) % THRESHOLD_THOUSANDTHS;
  // Divide before adding the remainder, keeping intermediate values exact even
  // when a single award is close to Number.MAX_SAFE_INTEGER.
  const earnedCharges = Math.floor(earned / THRESHOLD_THOUSANDTHS);
  const remainder = progress + earned % THRESHOLD_THOUSANDTHS;
  const charges = Math.min(MAX, nonnegativeInteger(state.powerUpCharges) + earnedCharges +
    Math.floor(remainder / THRESHOLD_THOUSANDTHS));
  const total = nonnegativeInteger(state.powerUpEarnedThousandths);
  return {
    powerUpEarnedThousandths: Math.min(MAX, total + earned),
    powerUpProgressThousandths: remainder % THRESHOLD_THOUSANDTHS,
    powerUpCharges: charges,
  };
}

// Older versions kept only net score, so its positive part is the minimum we
// can establish as earned. Historical gains offset by losses are unrecoverable.
// The earned-total field acts as a migration marker and prevents repeat awards.
export function initializePowerUps(state) {
  if (Object.hasOwn(state, "powerUpEarnedThousandths")) return {};
  const oldBalance = Number.isFinite(state.scoreUnits) ? Math.max(0, state.scoreUnits) : 0;
  return recordEarnedPoints(state, oldBalance);
}

// A charge lasts an hour of wall-clock time, even if the extension is asleep.
// Activating again while active queues another hour at the end.
export function activatePowerUp(state, now = Date.now()) {
  if (!Number.isFinite(now) || now < 0) throw new Error("Invalid activation time.");
  const charges = nonnegativeInteger(state.powerUpCharges);
  if (!charges) throw new Error("No power-ups available.");
  const oldEnd = Number.isFinite(state.powerUpUntil) ? state.powerUpUntil : 0;
  const active = oldEnd > now;
  return {
    powerUpCharges: charges - 1,
    powerUpStartedAt: active && Number.isFinite(state.powerUpStartedAt) ? state.powerUpStartedAt : now,
    powerUpUntil: Math.max(oldEnd, now) + POWER_UP_DURATION_MS,
  };
}

export function powerUpMultiplier(state, timestamp = Date.now()) {
  return Number.isFinite(state.powerUpStartedAt) && Number.isFinite(state.powerUpUntil) &&
    timestamp >= state.powerUpStartedAt && timestamp < state.powerUpUntil ? 2 : 1;
}
