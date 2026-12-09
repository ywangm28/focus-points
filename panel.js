import { MAX_MULTIPLIER, POINT_SCALE, currentRate, multiplierProgress, previousDailyScores } from "./game.js";
import { mountTimeline } from "./timeline-view.js";
import { renderAchievements } from "./achievements-view.js";

const $ = (id) => document.getElementById(id);
const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const scoreFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const signedScoreFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0, signDisplay: "exceptZero" });
const signedFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3, signDisplay: "exceptZero" });
const clockSecondFormat = new Intl.NumberFormat(undefined, {
  minimumIntegerDigits: 2, minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false,
});
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dialog = $("rule-dialog");
const preview = location.protocol !== "chrome-extension:";
let snapshot;
let editingDomain = null;
let displayedPowerUpActive = false;
let displayedOverrideActive = false;
let overrideListSignature = null;
let overrideTarget = null;

// Avoid displaying a negative zero when a small negative score rounds to zero.
function scoreValue(units) {
  const value = units / POINT_SCALE;
  return Math.abs(value) < 0.5 ? 0 : value;
}

function chromeClient() {
  let livePort;
  let reconnectTimer;

  function connectLiveScores() {
    clearTimeout(reconnectTimer);
    if (document.visibilityState !== "visible" || !chrome.runtime?.id) {
      livePort?.disconnect();
      livePort = null;
      return;
    }
    if (livePort) return;

    const port = chrome.runtime.connect({ name: "live-scores" });
    livePort = port;
    port.onDisconnect.addListener(() => {
      // Read Chrome's error, if any, before retrying a disconnected port.
      void chrome.runtime?.lastError;
      if (livePort !== port) return;
      livePort = null;
      reconnectTimer = setTimeout(connectLiveScores, 500);
    });
  }

  return {
    async send(message) {
      const response = await chrome.runtime.sendMessage(message);
      if (!response) throw new Error("Focus Points needs to be reloaded. Open chrome://extensions, click Reload on Focus Points, then try again.");
      if (response.error) throw new Error(response.error);
      return response.snapshot;
    },
    async history(day) {
      return previousDailyScores(await chrome.storage.local.get(null), day);
    },
    subscribe(render) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "session" && changes.snapshot?.newValue) render(changes.snapshot.newValue);
      });
      document.addEventListener("visibilitychange", connectLiveScores);
      connectLiveScores();
    },
  };
}

const client = preview ? (await import("./preview.js")).createPreview() : chromeClient();

function clock(seconds) {
  const tenths = Math.round(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  const hours = Math.floor(minutes / 60);
  const trailingSeconds = clockSecondFormat.format((tenths % 600) / 10);
  return hours
    ? `${hours}:${String(minutes % 60).padStart(2, "0")}:${trailingSeconds}`
    : `${minutes}:${trailingSeconds}`;
}

function durationLabel(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = seconds % 60;
  return [hours && `${hours}h`, minutes && `${minutes}m`, remainder && `${remainder}s`].filter(Boolean).join(" ");
}

function renderRules(rules) {
  const entries = rules.map((rule) => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "rule-button";
    button.dataset.kind = rule.kind;
    button.addEventListener("click", () => editRule(rule));

    const copy = document.createElement("span");
    const domain = document.createElement("span");
    domain.className = "rule-name";
    domain.textContent = rule.domain;
    const description = document.createElement("span");
    description.className = "rule-description";
    const kind = rule.kind === "productive" ? "Productive" : "Unproductive";
    description.textContent = kind;
    copy.append(domain, description);

    const rate = document.createElement("span");
    rate.className = "rule-rate";
    rate.textContent = rule.kind === "productive" ? "+ points" : "− points";
    button.append(copy, rate);
    li.append(button);
    return li;
  });
  $("rule-list").replaceChildren(...entries);
  $("empty-rules").hidden = entries.length > 0;
  if (preview) {
    const picker = $("preview-site");
    const selected = picker.value;
    picker.replaceChildren(new Option("Paused", ""), ...rules.map((rule) => new Option(rule.domain, rule.domain)));
    picker.value = rules.some((rule) => rule.domain === selected) ? selected : "";
  }
}

async function renderHistory() {
  const day = snapshot?.day;
  if (!day || !$("score-history").open) return;

  const list = $("history-list");
  const message = $("history-message");
  try {
    const days = await client.history(day);
    if (day !== snapshot?.day) return;
    const entries = days.map(({ day, units }) => {
      const row = document.createElement("li");
      const date = document.createElement("time");
      date.dateTime = day;
      date.textContent = dateFormat.format(new Date(day));
      const total = document.createElement("span");
      total.className = "daily-total";
      total.dataset.sign = Math.sign(scoreValue(units));
      total.textContent = `${signedScoreFormat.format(scoreValue(units))} pts`;
      row.append(date, total);
      return row;
    });
    list.replaceChildren(...entries);
    list.hidden = entries.length === 0;
    message.textContent = "Scores from previous days will appear here.";
    message.hidden = entries.length > 0;
  } catch {
    if (day !== snapshot?.day) return;
    list.hidden = true;
    message.textContent = "Couldn’t load score history. Reopen it to try again.";
    message.hidden = false;
  }
}

function render(next) {
  if (JSON.stringify(snapshot?.rules) !== JSON.stringify(next.rules)) renderRules(next.rules);
  const dayChanged = snapshot?.day !== next.day;
  if (snapshot?.doublingSeconds !== next.doublingSeconds) {
    $("doubling-seconds").value = next.doublingSeconds;
  }
  snapshot = next;
  const { activity, scoreUnits, todayUnits, productiveSeconds = 0 } = next;
  if (dayChanged) renderHistory();
  const activeRule = activity.rule ?? next.rules.find((rule) => rule.domain === activity.ruleDomain);
  const localPdf = activeRule?.domain === null && activeRule.kind === "productive";
  const powerUpActive = next.powerUpUntil > Date.now();
  displayedPowerUpActive = powerUpActive;
  const rate = activeRule ? currentRate(activeRule, activity.seconds, next.doublingSeconds, powerUpActive ? 2 : 1) : 0;
  const productive = activeRule?.kind === "productive";
  const status = $("status");
  const mood = activeRule ? (productive ? "scoring" : "losing") : "paused";
  if (status.dataset.status !== mood) {
    status.dataset.status = mood;
    $("status-label").textContent = activeRule ? (productive ? "Earning" : "Losing") : "Paused";
  }
  const pauseDetail = {
    locked: "Unlock your device to resume scoring.",
    unfocused: "Bring a Chrome window to the foreground.",
    unlisted: activity.domain ? "Neutral site: your streak is paused." : "Open a site from your rules to start scoring.",
    "preview-paused": "Choose a site to try the live score.",
  };
  $("status-detail").textContent = activeRule
    ? (localPdf ? "Local PDFs count toward your productive streak." : productive ? "Your streak carries across productive sites." : "This site resets your productive streak.")
    : pauseDetail[activity.status];
  if (activity.override) $("status-detail").textContent = `Temporarily ${productive ? "productive" : "unproductive"} until ${timeFormat.format(activity.override.until)}.`;
  $("score").textContent = scoreFormat.format(scoreValue(scoreUnits));
  $("today-score").textContent = scoreFormat.format(scoreValue(todayUnits));
  $("current-domain").textContent = localPdf ? "Local PDF" : activity.domain || "—";
  $("streak").textContent = clock(productiveSeconds);
  $("rate").textContent = signedFormat.format(rate);
  $("rate").dataset.kind = activeRule?.kind ?? "";
  const overrides = (next.activeOverrides ?? []).filter((item) => item.until > Date.now());
  displayedOverrideActive = overrides.length > 0;
  $("override-site").disabled = !activity.domain || !activeRule || Boolean(activity.override);
  $("override-site").textContent = activity.override ? "This site is switched" : "Switch this site for 1 hour";
  $("override-help").textContent = activity.override
    ? "This site’s usual setting will return automatically."
    : activity.domain && activeRule ? "Temporarily reverse whether this site earns or loses points." : "Choose a productive or unproductive website to switch it temporarily.";
  const overrideSignature = JSON.stringify(overrides);
  if (overrideSignature !== overrideListSignature) {
    overrideListSignature = overrideSignature;
    $("override-list").replaceChildren(...overrides.map((item) => {
      const li = document.createElement("li");
      li.className = "override-item";
      const copy = document.createElement("div");
      copy.className = "override-copy";
      const name = document.createElement("strong");
      name.textContent = item.domain;
      const detail = document.createElement("span");
      detail.textContent = `${item.originalKind === "productive" ? "Unproductive" : "Productive"} until ${timeFormat.format(item.until)}`;
      copy.append(name, detail);
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "button override-revert";
      reset.textContent = "Switch back";
      reset.setAttribute("aria-label", `Switch ${item.domain} back`);
      reset.addEventListener("click", async () => {
        reset.disabled = true;
        $("override-error").hidden = true;
        try { render(await client.send({ type: "clear-site-override", domain: item.domain })); }
        catch (error) {
          $("override-error").textContent = error.message;
          $("override-error").hidden = false;
          reset.disabled = false;
        }
      });
      li.append(copy, reset);
      return li;
    }));
  }
  $("power-up-count").textContent = numberFormat.format(next.powerUpCharges ?? 0);
  $("use-power-up").disabled = !(next.powerUpCharges > 0);
  $("use-power-up").textContent = powerUpActive ? "Add another hour" : "Use power-up";
  const alreadyAtCap = activeRule && Math.abs(currentRate(activeRule, activity.seconds, next.doublingSeconds)) >= MAX_MULTIPLIER;
  $("power-up-detail").textContent = powerUpActive
    ? `Double points active · ${durationLabel(Math.ceil((next.powerUpUntil - Date.now()) / 1000))} remaining. The total rate is capped at 8×.`
    : alreadyAtCap ? "This site is already at 8×, so a power-up won't increase its current rate." : "Double points earned and lost for one hour, up to the 8× cap.";
  const earnedProgress = (next.powerUpProgressThousandths ?? 0) / 1000;
  $("power-up-progress").textContent = `${scoreFormat.format(earnedProgress)} / 100,000 points`;

  const multiplier = activeRule && multiplierProgress(activeRule, activity.seconds, next.doublingSeconds, powerUpActive ? 2 : 1);
  $("multiplier-progress").hidden = !multiplier;
  if (multiplier) {
    const { factor, nextFactor, intervalSeconds, remainingSeconds } = multiplier;
    $("progress").max = intervalSeconds;
    $("progress").value = intervalSeconds - (remainingSeconds ?? 0);
    $("progress-label").textContent = nextFactor === null
      ? `${numberFormat.format(factor)}× rate active · maximum`
      : `${numberFormat.format(nextFactor)}× next`;
    $("progress-detail").textContent = remainingSeconds === null ? "" : `${durationLabel(Math.ceil(remainingSeconds))} to go`;
  }
}

function editRule(rule = null) {
  editingDomain = rule?.domain ?? null;
  $("dialog-title").textContent = rule ? "Edit site" : "Add site";
  $("remove-site").hidden = !rule;
  $("form-error").hidden = true;
  $("domain").value = rule?.domain ?? snapshot?.activity.domain ?? "";
  $("kind").value = rule?.kind ?? "productive";
  dialog.showModal();
  $("domain").focus();
  $("domain").select();
}

async function applyEdit(message) {
  $("save-site").disabled = true;
  $("remove-site").disabled = true;
  $("form-error").hidden = true;
  try {
    render(await client.send(message));
    dialog.close();
  } catch (error) {
    $("form-error").textContent = error.message;
    $("form-error").hidden = false;
  } finally {
    $("save-site").disabled = false;
    $("remove-site").disabled = false;
  }
}

$("add-site").addEventListener("click", () => editRule());
$("override-site").addEventListener("click", () => {
  const activity = snapshot?.activity;
  const rule = activity?.rule ?? snapshot?.rules.find((item) => item.domain === activity?.ruleDomain);
  if (!activity?.domain || !rule || activity.override) return;
  overrideTarget = { domain: activity.domain, expectedKind: rule.kind };
  $("override-dialog-detail").textContent = `Treat ${activity.domain} as ${rule.kind === "productive" ? "unproductive" : "productive"} for one hour? You can switch it back at any time.`;
  $("override-dialog-error").hidden = true;
  $("override-dialog").showModal();
});
$("cancel-override").addEventListener("click", () => $("override-dialog").close());
$("confirm-override").addEventListener("click", async () => {
  if (!overrideTarget) return;
  $("confirm-override").disabled = true;
  $("override-dialog-error").hidden = true;
  try {
    render(await client.send({ type: "activate-site-override", ...overrideTarget }));
    $("override-dialog").close();
  } catch (error) {
    $("override-dialog-error").textContent = error.message;
    $("override-dialog-error").hidden = false;
  } finally {
    $("confirm-override").disabled = false;
  }
});
$("use-power-up").addEventListener("click", async () => {
  $("use-power-up").disabled = true;
  $("power-up-error").hidden = true;
  try {
    render(await client.send({ type: "activate-power-up" }));
  } catch (error) {
    $("power-up-error").textContent = error.message;
    $("power-up-error").hidden = false;
    $("use-power-up").disabled = !(snapshot?.powerUpCharges > 0);
  }
});
let achievementStorage;
let achievementChangeVersion = 0;
async function refreshAchievements() {
  if ($("achievements-view").hidden) return;
  try {
    if (!achievementStorage) {
      const version = achievementChangeVersion;
      const stored = globalThis.chrome?.storage?.local ? await chrome.storage.local.get(null) : {};
      if (version !== achievementChangeVersion) return refreshAchievements();
      achievementStorage = stored;
    }
    if (!$("achievements-view").hidden) renderAchievements($("achievements-view"), achievementStorage);
  } catch {
    $("achievements-view").textContent = "Couldn’t load achievements. Try reopening this view.";
  }
}
document.querySelectorAll(".view-button").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll(".view-button").forEach((item) => {
    const selected = item === button;
    item.setAttribute("aria-pressed", String(selected));
    $(`${item.dataset.view}-view`).hidden = !selected;
  });
  if (button.dataset.view === "achievements") refreshAchievements();
}));
mountTimeline($("timeline-view"));
globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
  if (area !== "local") return;
  achievementChangeVersion++;
  if (achievementStorage) {
    for (const [key, change] of Object.entries(changes)) {
      if (change.newValue === undefined) delete achievementStorage[key];
      else achievementStorage[key] = change.newValue;
    }
  }
  refreshAchievements();
});
$("score-history").addEventListener("toggle", renderHistory);
$("close-dialog").addEventListener("click", () => dialog.close());
$("remove-site").addEventListener("click", () => applyEdit({ type: "remove-rule", domain: editingDomain }));
$("rule-form").addEventListener("submit", (event) => {
  event.preventDefault();
  applyEdit({
    type: "save-rule",
    previousDomain: editingDomain,
    rule: { domain: $("domain").value, kind: $("kind").value },
  });
});

$("doubling-seconds").addEventListener("input", () => {
  $("settings-saved").hidden = true;
  $("settings-error").hidden = true;
});
$("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("save-settings").disabled = true;
  $("settings-error").hidden = true;
  $("settings-saved").hidden = true;
  try {
    render(await client.send({ type: "save-settings", doublingSeconds: $("doubling-seconds").valueAsNumber }));
    $("settings-saved").hidden = false;
  } catch (error) {
    $("settings-error").textContent = error.message;
    $("settings-error").hidden = false;
  } finally {
    $("save-settings").disabled = false;
  }
});

if (preview) {
  $("download").hidden = false;
  $("install").hidden = false;
  $("preview-controls").hidden = false;
  $("score-history").open = true;
  $("preview-site").addEventListener("change", (event) => client.select(event.target.value));
}

async function refreshScores() {
  try {
    render(await client.send({ type: "get-state" }));
    $("page-error").hidden = true;
  } catch {
    $("page-error").textContent = "Focus Points couldn’t load. Reopen the panel to try again.";
    $("page-error").hidden = false;
  }
}

function scheduleMidnightRefresh() {
  const midnight = new Date();
  midnight.setHours(24, 0, 0, 0);
  setTimeout(() => {
    refreshScores();
    scheduleMidnightRefresh();
  }, midnight.getTime() - Date.now() + 25);
}

client.subscribe(render);
setInterval(() => {
  if (snapshot && (displayedPowerUpActive || displayedOverrideActive || snapshot.powerUpUntil > Date.now())) render(snapshot);
}, 1000);
scheduleMidnightRefresh();
await refreshScores();
