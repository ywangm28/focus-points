import {
  DEFAULT_DOUBLING_SECONDS,
  SCORE_TICK_MS,
  advanceSession,
  clockSample,
  elapsedSeconds,
  sampleDelta,
  scoreSummary,
  siteRule,
  updateRules,
  websiteDomain,
} from "./game.js";
import { activityUpdates } from "./timeline.js";
import { activatePowerUp, initializePowerUps } from "./powerups.js";
import { evaluateAchievements } from "./achievements.js";
import { observeForeground, onlineIntervalUpdates } from "./foreground-activity.js";
import { syncFriendsScore } from "./leaderboard-client.js";

const RECOVERY_ALARM = "check-foreground";
const SECOND = 1000;
const OVERRIDE_MS = 60 * 60 * SECOND;

let state;
let visit = null;
let timer;
let livePanels = 0;
let pendingScores = {};
let lastSavedAt = 0;
let publishedDay;
let lastAchievementCheck = 0;
let transitionSerial = 0;
let observedForeground = null;
let onlineVisit = null;
let queue = Promise.resolve();
let friendsSyncQueue = Promise.resolve();

// Keep uploads in order without making the scoring queue wait for the network.
function syncFriends() {
  const result = friendsSyncQueue.then(() => syncFriendsScore());
  friendsSyncQueue = result.catch(() => {});
  return result;
}

function enqueue(action) {
  const result = queue.then(async () => {
    if (!state) {
      state = { rules: [], scoreUnits: 0, productiveElapsed: 0, unproductiveElapsed: 0,
        doublingSeconds: DEFAULT_DOUBLING_SECONDS, ...await chrome.storage.local.get(null) };
      const initial = initializePowerUps(state);
      if (!Number.isFinite(state.trackingStartedAt)) initial.trackingStartedAt = Date.now();
      if (!Number.isFinite(state.unproductiveOpenTrackingStartedAt)) initial.unproductiveOpenTrackingStartedAt = Date.now();
      const session = await chrome.storage.session.get?.("observedForeground") ?? {};
      observedForeground = session.observedForeground ?? null;
      Object.assign(state, initial);
      if (Object.keys(initial).length) await chrome.storage.local.set(initial);
    }
    return action();
  });
  queue = result.catch((error) => console.error("Focus Points", error));
  return result;
}

async function foreground() {
  const window = await chrome.windows.getLastFocused({ windowTypes: ["normal", "popup"] })
    .catch(() => null);
  if (!window?.focused || window.state === "minimized") {
    return { status: "unfocused", domain: null };
  }
  const [[tab], idle] = await Promise.all([
    chrome.tabs.query({ active: true, windowId: window.id }),
    chrome.idle.queryState(15),
  ]);
  if (idle === "locked") return { status: "locked", domain: null };
  const domain = websiteDomain(tab?.url);
  return { status: "unlisted", domain, address: tab?.url, rule: effectiveRule(tab?.url), tabId: tab?.id, windowId: window.id };
}

function effectiveRule(address, now = Date.now()) {
  const rule = siteRule(state.rules, address);
  const domain = websiteDomain(address);
  const override = domain && Object.hasOwn(state.siteOverrides ?? {}, domain) && state.siteOverrides[domain];
  if (!override || override.until <= now || !["productive", "unproductive"].includes(override.originalKind)) return rule;
  return { domain: rule?.domain ?? domain, kind: override.originalKind === "productive" ? "unproductive" : "productive",
    override: { domain, until: override.until, originalKind: override.originalKind } };
}

function sameRule(a, b) {
  return a === b || Boolean(a && b && a.domain === b.domain && a.kind === b.kind &&
    a.override?.domain === b.override?.domain && a.override?.until === b.override?.until);
}

async function observedSite(windowId, address) {
  try {
    const [window, url, idle] = await Promise.all([
      chrome.windows.get(windowId),
      address,
      chrome.idle.queryState(15),
    ]);
    if (window.focused && window.state !== "minimized" && idle !== "locked") {
      return url;
    }
  } catch {
    // The tab or window can close before Chrome returns its details.
  }
  return null;
}

function accountForTime(rule, visitElapsed, delta, sample) {
  const startStreak = rule.kind === "productive" ? state.productiveElapsed : state.unproductiveElapsed;
  const timeline = activityUpdates(state, rule.kind, startStreak ?? 0, delta, sample.wall, state.doublingSeconds);
  const { elapsed, productiveElapsed, unproductiveElapsed, updates } = advanceSession(state, rule, visitElapsed, delta, sample.wall);
  Object.assign(pendingScores, updates, timeline);
  if (productiveElapsed !== state.productiveElapsed) pendingScores.productiveElapsed = productiveElapsed;
  if (unproductiveElapsed !== state.unproductiveElapsed) pendingScores.unproductiveElapsed = unproductiveElapsed;
  Object.assign(state, updates, timeline, { productiveElapsed, unproductiveElapsed });
  return elapsed;
}

async function persistScores(force) {
  if (!Object.keys(pendingScores).length || (!force && performance.now() - lastSavedAt < SECOND)) return;
  await chrome.storage.local.set(pendingScores);
  pendingScores = {};
  lastSavedAt = performance.now();
}

// Split an active visit at the wall-clock expiry so neither side is scored at
// the wrong rate, even when the next tick arrives slightly after the deadline.
function expireVisit(sample) {
  const until = visit?.rule?.override?.until;
  if (!until || sample.wall < until) return;
  const total = sampleDelta(visit.sample, sample);
  if (total === null) return;
  const before = Math.max(0, Math.min(total, until - visit.sample.wall));
  accountForTime(visit.rule, visit.elapsed, before, { wall: until });
  const rule = effectiveRule(visit.address, sample.wall);
  const elapsed = rule ? accountForTime(rule, 0, total - before, sample) : 0;
  visit = rule ? { ...visit, rule, sample, elapsed } : null;
}

function finishVisit(sample) {
  if (!visit) return;
  expireVisit(sample);
  if (!visit) return;
  const delta = sampleDelta(visit.sample, sample);
  if (delta !== null) accountForTime(visit.rule, visit.elapsed, delta, sample);
  visit = null;
}

function finishOnline(sample) {
  if (!onlineVisit) return;
  const delta = sampleDelta(onlineVisit.sample, sample);
  if (delta !== null) {
    const start = onlineVisit.sample.wall;
    const end = sample.wall;
    // The effective classification changes at the override deadline, even if
    // the next worker tick happens after it (possibly in a different hour).
    const split = Math.max(start, Math.min(end, onlineVisit.overrideUntil ?? end));
    const credit = (from, to) => {
      const updates = onlineIntervalUpdates(state, from, to);
      Object.assign(state, updates);
      Object.assign(pendingScores, updates);
    };
    if (onlineVisit.productive) credit(start, split);
    if (onlineVisit.productiveAfterExpiry) credit(split, end);
  }
  onlineVisit = null;
}

function scheduleTick() {
  if (!visit && !onlineVisit) return;
  const interval = livePanels ? SCORE_TICK_MS : SECOND;
  const sample = visit?.sample ?? onlineVisit.sample;
  const timeSinceSample = performance.now() - sample.monotonic;
  const untilNextTick = visit ? interval - visit.elapsed % interval : interval;
  timer = setTimeout(requestRefresh, Math.max(15, Math.ceil(untilNextTick - timeSinceSample)));
}

async function refresh(endedAt = null, openedSite = null, forceSave = false, eventTarget = null, transition = null, continuation = null, onlineEndedAt = null) {
  clearTimeout(timer);

  try {
    if (onlineEndedAt) finishOnline(onlineEndedAt);
    if (!endedAt && visit) expireVisit(clockSample());
    const previousKind = endedAt && visit && sampleDelta(visit.sample, endedAt) !== null ? visit.rule.kind : null;
    if (endedAt) {
      finishVisit(endedAt);
      forceSave = true;
    }
    const openedUrl = openedSite ? await openedSite : null;
    if (openedUrl && (state.productiveElapsed > 0 || state.unproductiveElapsed > 0)) {
      // An activation or navigation can end before the next foreground sample.
      const openedRule = effectiveRule(openedUrl);
      if ((openedRule?.kind === "unproductive" && state.productiveElapsed > 0) ||
          (openedRule?.kind === "productive" && state.unproductiveElapsed > 0)) {
        accountForTime(openedRule, 0, 0, clockSample());
        forceSave = true;
        visit = null;
      }
    }

    const target = await foreground();
    const rule = target.rule;
    const activity = { status: target.status, domain: target.domain, ruleDomain: null, rule: null, seconds: 0 };
    const observedSample = clockSample();
    if (onlineVisit && onlineVisit.tabId === target.tabId && onlineVisit.windowId === target.windowId && onlineVisit.domain === target.domain) {
      finishOnline(observedSample);
    } else {
      onlineVisit = null;
    }
    const observation = observeForeground(state, observedForeground, target, observedSample.wall);
    const observationChanged = JSON.stringify(observation.current) !== JSON.stringify(observedForeground);
    observedForeground = observation.current;
    Object.assign(state, observation.updates);
    Object.assign(pendingScores, observation.updates);
    // Persist an opening before its session identity, so a worker restart
    // cannot remember the visit while losing its count.
    forceSave ||= observationChanged || Object.keys(observation.updates).length > 0;
    if (target.domain) {
      onlineVisit = { tabId: target.tabId, windowId: target.windowId, domain: target.domain,
        productive: rule?.kind === "productive", overrideUntil: rule?.override?.until,
        productiveAfterExpiry: Boolean(rule?.override && siteRule(state.rules, target.address)?.kind === "productive"),
        sample: observedSample };
    }

    if (rule) {
      const sample = clockSample();
      const sameVisit = visit && visit.tabId === target.tabId && sameRule(visit.rule, rule);
      let delta = sameVisit ? sampleDelta(visit.sample, sample) : null;
      // Settings and power-up changes settle the prior sample first. If the
      // original tab is still verified, account for both sides of the exact
      // change instant under the corresponding scoring configuration.
      if (delta === null && continuation && continuation.serial === transitionSerial &&
          target.tabId === continuation.tabId && target.windowId === continuation.windowId &&
          target.address === continuation.address && (continuation.allowKindChange || rule.kind === continuation.rule.kind) &&
          sampleDelta(continuation.settledAt, sample) !== null) {
        const before = sampleDelta(continuation.settledAt, continuation.changedAt);
        const after = sampleDelta(continuation.changedAt, sample);
        if (before !== null && after !== null) {
          const currentSettings = {
            doublingSeconds: state.doublingSeconds,
            powerUpStartedAt: state.powerUpStartedAt,
            powerUpUntil: state.powerUpUntil,
          };
          try {
            Object.assign(state, continuation.settings);
            accountForTime(continuation.rule, 0, before, continuation.changedAt);
          } finally {
            Object.assign(state, currentSettings);
          }
          delta = after;
        }
      }
      // A direct, confirmed same-kind transition is continuous from the event
      // time, not from when Chrome finished the asynchronous foreground lookup.
      // Never infer the missing interval after another intervening event.
      if (delta === null && previousKind === rule.kind && eventTarget && openedUrl &&
          transition === transitionSerial && target.tabId === eventTarget.tabId &&
          target.windowId === eventTarget.windowId && target.address === openedUrl) {
        delta = sampleDelta(endedAt, sample);
      }
      forceSave ||= Boolean(visit && delta === null) ||
        (rule.kind === "unproductive" && state.productiveElapsed > 0) ||
        (rule.kind === "productive" && state.unproductiveElapsed > 0);
      const elapsed = accountForTime(rule, sameVisit && delta !== null ? visit.elapsed : 0, delta ?? 0, sample);
      visit = { tabId: target.tabId, windowId: target.windowId, address: target.address, rule, sample, elapsed };
      Object.assign(activity, { status: "scoring", ruleDomain: rule.domain, rule, seconds: elapsedSeconds(elapsed) });
    } else {
      forceSave ||= Boolean(visit);
      visit = null;
    }

    const summary = scoreSummary(state);
    const now = Date.now();
    if (forceSave || !lastAchievementCheck || now - lastAchievementCheck >= SECOND || summary.day !== publishedDay) {
      const result = evaluateAchievements(state, now);
      if (result.changed) {
        state.achievementUnlocks = result.unlocks;
        pendingScores.achievementUnlocks = result.unlocks;
        forceSave = true;
      }
      if (result.allHoursCompleted && !state.achievementAllHoursRewarded) {
        state.powerUpCharges = Math.min(Number.MAX_SAFE_INTEGER, (state.powerUpCharges ?? 0) + 1);
        state.achievementAllHoursRewarded = true;
        Object.assign(pendingScores, { powerUpCharges: state.powerUpCharges, achievementAllHoursRewarded: true });
        forceSave = true;
      }
      lastAchievementCheck = now;
    }
    await persistScores(forceSave || (publishedDay && summary.day !== publishedDay));
    const activeOverrides = Object.entries(state.siteOverrides ?? {})
      .filter(([, override]) => override.until > now)
      .map(([domain, override]) => ({ domain, until: override.until, originalKind: override.originalKind }));
    if (rule?.override) activity.override = rule.override;
    const snapshot = { rules: state.rules, doublingSeconds: state.doublingSeconds, ...summary, activity, activeOverrides,
      powerUpCharges: state.powerUpCharges ?? 0, powerUpUntil: state.powerUpUntil ?? 0,
      powerUpProgressThousandths: state.powerUpProgressThousandths ?? 0 };
    await chrome.storage.session.set({ snapshot, ...(observationChanged ? { observedForeground } : {}) });
    publishedDay = summary.day;
    return snapshot;
  } finally {
    scheduleTick();
  }
}

function requestRefresh(endsVisit = null, openedSite = null, eventTarget = null) {
  const sample = clockSample();
  const transition = endsVisit ? ++transitionSerial : null;
  return enqueue(() => refresh(endsVisit?.(visit) ? sample : null, openedSite, false, eventTarget, transition, null, endsVisit ? sample : null));
}

async function configureChrome() {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  if (!await chrome.alarms.get(RECOVERY_ALARM)) {
    await chrome.alarms.create(RECOVERY_ALARM, { periodInMinutes: 1 });
  }
}

function start() {
  configureChrome().catch((error) => console.error("Focus Points setup", error));
  requestRefresh();
}

chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECOVERY_ALARM) {
    // Scoring is settled and persisted first. Network failures must never stop
    // tracking, and syncFriendsScore is a no-op until the user opts in.
    requestRefresh().then(syncFriends).catch(() => {});
  }
});
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  requestRefresh(
    (current) => current?.windowId === windowId && current.tabId !== tabId,
    // The lookup can finish after another tab is selected or this tab has
    // navigated in the background. Do not classify that later background URL.
    observedSite(windowId, chrome.tabs.get(tabId).then((tab) =>
      tab.active && tab.windowId === windowId ? tab.url : null)),
    { tabId, windowId },
  );
});
chrome.tabs.onRemoved.addListener((tabId) => {
  requestRefresh((current) => current?.tabId === tabId);
});
chrome.tabs.onReplaced.addListener((_addedTabId, removedTabId) => {
  requestRefresh((current) => current?.tabId === removedTabId);
});
chrome.tabs.onUpdated.addListener((tabId, changes, tab) => {
  if (changes.url === undefined || !tab.active) return;
  requestRefresh(
    (current) => current?.tabId === tabId && !sameRule(effectiveRule(changes.url), current.rule),
    observedSite(tab.windowId, changes.url),
    { tabId, windowId: tab.windowId },
  );
});
chrome.windows.onFocusChanged.addListener((windowId) => {
  requestRefresh((current) => current?.windowId !== windowId);
});
chrome.idle.onStateChanged.addListener((status) => {
  requestRefresh(() => status === "locked");
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "live-scores") return;
  livePanels++;
  requestRefresh();
  port.onDisconnect.addListener(() => {
    livePanels--;
    enqueue(() => refresh(null, null, true));
  });
});

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message?.type === "sync-leaderboard") {
    requestRefresh().then(syncFriends).then(
      () => respond({ ok: true }),
      (error) => respond({ error: error.message }),
    );
    return true;
  }
  if (!["get-state", "save-rule", "remove-rule", "save-settings", "activate-power-up", "activate-site-override", "clear-site-override"].includes(message?.type)) return false;

  enqueue(async () => {
    let continuation = null;
    if (message.type !== "get-state") {
      if (message.type === "save-settings" &&
          (!Number.isSafeInteger(message.doublingSeconds) || message.doublingSeconds < 1)) {
        throw new Error("Enter a doubling interval of at least one whole second.");
      }
      const isOverride = ["activate-site-override", "clear-site-override"].includes(message.type);
      let target;
      if (message.type === "activate-site-override") {
        target = await foreground();
        if (!target.domain || !target.rule || target.domain !== message.domain || target.rule.kind !== message.expectedKind) {
          throw new Error("The current website changed or has no productive/unproductive rule.");
        }
        if (target.rule.override) throw new Error("This website already has an active override.");
      }
      if (message.type === "clear-site-override" && (!message.domain || !Object.hasOwn(state.siteOverrides ?? {}, message.domain) || state.siteOverrides[message.domain].until <= Date.now())) {
        throw new Error("This website does not have an active override.");
      }
      const rules = ["save-settings", "activate-power-up", "activate-site-override", "clear-site-override"].includes(message.type) ? null : updateRules(state.rules, message);
      // Settle the active visit using its old rule and interval before changing either.
      const settledAt = clockSample();
      if (visit) expireVisit(settledAt);
      const previousVisit = visit;
      const serial = transitionSerial;
      const canContinue = previousVisit && sampleDelta(previousVisit.sample, settledAt) !== null;
      const settings = { doublingSeconds: state.doublingSeconds, powerUpStartedAt: state.powerUpStartedAt, powerUpUntil: state.powerUpUntil };
      finishVisit(settledAt);
      finishOnline(settledAt);
      await persistScores(true);
      let changedAt;
      if (rules) {
        await chrome.storage.local.set({ rules });
        changedAt = clockSample();
        state.rules = rules;
      } else if (isOverride) {
        const siteOverrides = Object.fromEntries(Object.entries(state.siteOverrides ?? {}).filter(([, entry]) => entry.until > Date.now()));
        changedAt = clockSample();
        if (message.type === "activate-site-override") {
          siteOverrides[target.domain] = { until: changedAt.wall + OVERRIDE_MS, originalKind: target.rule.kind };
        } else {
          delete siteOverrides[message.domain];
        }
        await chrome.storage.local.set({ siteOverrides });
        state.siteOverrides = siteOverrides;
      } else if (message.type === "activate-power-up") {
        changedAt = clockSample();
        const updates = activatePowerUp(state, changedAt.wall);
        const prior = Object.keys(updates).map((key) => [key, Object.hasOwn(state, key), state[key]]);
        // The boost takes effect in memory at changedAt; rollback if saving it fails.
        Object.assign(state, updates);
        try {
          await chrome.storage.local.set(updates);
        } catch (error) {
          for (const [key, exists, value] of prior) {
            if (exists) state[key] = value;
            else delete state[key];
          }
          throw error;
        }
      } else {
        await chrome.storage.local.set({ doublingSeconds: message.doublingSeconds });
        changedAt = clockSample();
        state.doublingSeconds = message.doublingSeconds;
      }
      if (canContinue) continuation = { ...previousVisit, settledAt, changedAt, settings, serial, allowKindChange: isOverride };
    }
    return refresh(null, null, false, null, null, continuation);
  }).then(
    (snapshot) => respond({ snapshot }),
    (error) => respond({ error: error.message }),
  );
  return true;
});
