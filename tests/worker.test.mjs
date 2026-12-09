import test from "node:test";
import assert from "node:assert/strict";

test("foreground changes preserve, pause, and reset streaks while accounting for time", async () => {
  let now = 0;
  const wallStart = new Date(2026, 0, 1, 12).getTime();
  const originalPerformance = globalThis.performance;
  const originalDateNow = Date.now;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  globalThis.performance = { now: () => now };
  Date.now = () => wallStart + now;
  globalThis.setTimeout = () => 1;
  globalThis.clearTimeout = () => {};

  const event = () => ({ listener: null, addListener(callback) { this.listener = callback; } });
  const local = {
    scoreUnits: 0,
    productiveElapsed: 0,
    doublingSeconds: 2,
    powerUpCharges: 1,
    powerUpEarnedThousandths: 0,
    powerUpProgressThousandths: 0,
    rules: [
      { domain: "work.test", kind: "productive" },
      { domain: "study.test", kind: "productive" },
      { domain: "games.test", kind: "unproductive" },
      { domain: "video.test", kind: "unproductive" },
    ],
  };
  let active = { id: 1, windowId: 1, url: "https://work.test", active: true };
  let getTab = async () => active;
  const activated = event();
  const updated = event();
  const messages = event();
  globalThis.chrome = {
    storage: {
      local: { get: async () => ({ ...local }), set: async (items) => Object.assign(local, items) },
      session: { set: async () => {} },
    },
    windows: {
      getLastFocused: async () => ({ id: 1, focused: true, state: "normal" }),
      get: async () => ({ focused: true, state: "normal" }),
      onFocusChanged: event(),
    },
    tabs: {
      query: async () => [active],
      get: (id) => getTab(id),
      onActivated: activated, onRemoved: event(), onReplaced: event(), onUpdated: updated,
    },
    idle: { queryState: async () => "active", onStateChanged: event() },
    runtime: { onInstalled: event(), onStartup: event(), onConnect: event(), onMessage: messages },
    alarms: { onAlarm: event() },
  };

  const send = (message) => new Promise((resolve, reject) => {
    messages.listener(message, {}, (response) => response.error ? reject(new Error(response.error)) : resolve(response.snapshot));
  });
  const advance = async (milliseconds) => { now += milliseconds; return send({ type: "get-state" }); };
  const switchToUrl = async (id, url) => {
    active = { id, windowId: 1, url, active: true };
    activated.listener({ tabId: id, windowId: 1 });
    return send({ type: "get-state" });
  };
  const switchTo = (id, domain) => switchToUrl(id, `https://${domain}`);

  try {
    await import("../worker.js");
    await send({ type: "get-state" });
    await advance(1000);
    await switchTo(2, "study.test");
    let snapshot = await advance(1000);
    assert.equal(snapshot.productiveSeconds, 2);
    assert.equal(snapshot.scoreUnits, 200);

    await switchTo(3, "neutral.test");
    await advance(10000);
    snapshot = await switchTo(1, "work.test");
    assert.equal(snapshot.productiveSeconds, 2);
    snapshot = await advance(1000);
    assert.equal(snapshot.productiveSeconds, 3);
    assert.equal(snapshot.scoreUnits, 400);

    snapshot = await switchTo(4, "games.test");
    assert.equal(snapshot.productiveSeconds, 0);


    await advance(1000);
    await switchTo(5, "video.test");
    await advance(1000);
    await switchTo(3, "neutral.test");
    await advance(10000);
    await switchTo(4, "games.test");
    snapshot = await advance(1000);
    assert.equal(snapshot.scoreUnits, 0);
    assert.equal(snapshot.productiveSeconds, 0);

    await switchTo(1, "work.test");
    await advance(1000);
    now += 500;
    snapshot = await send({ type: "save-settings", doublingSeconds: 1 });
    assert.equal(snapshot.scoreUnits, 150);
    assert.equal(local.doublingSeconds, 1);
    snapshot = await advance(500);
    assert.equal(snapshot.scoreUnits, 250);

    // Reproduce a longer work session, including a direct tab switch and a
    // search performed in the active tab before returning to productive work.
    await send({ type: "save-settings", doublingSeconds: 1000 });
    for (let i = 0; i < 178; i++) await advance(1000);
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.productiveSeconds, 180);
    snapshot = await switchTo(2, "study.test");
    assert.equal(snapshot.productiveSeconds, 180);
    snapshot = await advance(1000);
    assert.equal(snapshot.productiveSeconds, 181);

    active = { ...active, url: "https://www.google.com/search?q=focus" };
    updated.listener(active.id, { url: active.url }, { ...active, active: true });
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.productiveSeconds, 181);
    const scoreBeforeSearch = snapshot.scoreUnits;
    for (let i = 0; i < 5; i++) snapshot = await advance(1000);
    assert.equal(snapshot.productiveSeconds, 181);
    assert.equal(snapshot.scoreUnits, scoreBeforeSearch);

    snapshot = await switchTo(1, "work.test");
    assert.equal(snapshot.productiveSeconds, 181);
    snapshot = await advance(1000);
    assert.equal(snapshot.productiveSeconds, 182);
    assert.equal(snapshot.scoreUnits, scoreBeforeSearch + 100);
    snapshot = await switchTo(4, "games.test");
    assert.equal(snapshot.productiveSeconds, 0);

    // A slow lookup for a previously active tab must not let its later
    // background navigation reset the currently active productive streak.
    await switchTo(1, "work.test");
    snapshot = await advance(1000);
    assert.equal(snapshot.productiveSeconds, 1);
    let finishLookup;
    getTab = (id) => id === 2
      ? new Promise((resolve) => { finishLookup = resolve; })
      : Promise.resolve(active);
    active = { id: 2, windowId: 1, url: "https://study.test", active: true };
    activated.listener({ tabId: 2, windowId: 1 });
    active = { id: 1, windowId: 1, url: "https://work.test", active: true };
    activated.listener({ tabId: 1, windowId: 1 });
    finishLookup({ id: 2, windowId: 1, url: "https://games.test", active: false });
    getTab = async () => active;
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.productiveSeconds, 1);

    // Local PDFs earn points and extend the same streak as productive sites.
    const startingScore = snapshot.scoreUnits;
    snapshot = await switchToUrl(6, "file:///Users/example/Downloads/reading.pdf");
    assert.equal(snapshot.activity.status, "scoring");
    assert.equal(snapshot.productiveSeconds, 1);
    snapshot = await advance(1000);
    assert.equal(snapshot.productiveSeconds, 2);
    assert.equal(snapshot.scoreUnits, startingScore + 100);

    // File names are case-insensitive, and viewer page fragments do not alter classification.
    snapshot = await switchToUrl(7, "file:///Users/example/Downloads/notes.PDF#page=2");
    assert.equal(snapshot.productiveSeconds, 2);
    snapshot = await advance(1000);
    assert.equal(snapshot.productiveSeconds, 3);
    assert.equal(snapshot.scoreUnits, startingScore + 200);

    // Other local files remain neutral and pause the streak without earning points.
    snapshot = await switchToUrl(8, "file:///Users/example/Downloads/notes.txt");
    assert.notEqual(snapshot.activity.status, "scoring");
    await advance(1000);
    snapshot = await switchTo(1, "work.test");
    assert.equal(snapshot.productiveSeconds, 3);
    assert.equal(snapshot.scoreUnits, startingScore + 200);
    snapshot = await advance(1000);
    assert.equal(snapshot.productiveSeconds, 4);
    assert.equal(snapshot.scoreUnits, startingScore + 300);

    snapshot = await switchTo(4, "games.test");
    assert.equal(snapshot.productiveSeconds, 0);
    // Navigation within the same tab also starts and pauses PDF scoring.
    active = { ...active, url: "file:///Users/example/Downloads/paper.pdf?download=1#page=2" };
    updated.listener(active.id, { url: active.url }, { ...active });
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.activity.status, "scoring");
    snapshot = await advance(1000);
    assert.equal(snapshot.productiveSeconds, 1);
    const scoreAfterPdf = snapshot.scoreUnits;
    active = { ...active, url: "file:///Users/example/Downloads/paper.pdf.txt" };
    updated.listener(active.id, { url: active.url }, { ...active });
    snapshot = await send({ type: "get-state" });
    assert.notEqual(snapshot.activity.status, "scoring");
    snapshot = await advance(1000);
    assert.equal(snapshot.productiveSeconds, 1);
    assert.equal(snapshot.scoreUnits, scoreAfterPdf);

    // Lookup latency between two verified productive tabs belongs to the
    // continuous streak; the timeline must not contain an artificial hole.
    await switchTo(1, "work.test");
    snapshot = await advance(1000);
    const scoreBeforeDelayedSwitch = snapshot.scoreUnits;
    const switchAt = wallStart + now;
    let resolveDelayedTab;
    getTab = () => new Promise((resolve) => { resolveDelayedTab = resolve; });
    active = { id: 2, windowId: 1, url: "https://study.test", active: true };
    activated.listener({ tabId: 2, windowId: 1 });
    now += 600;
    resolveDelayedTab({ ...active });
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.scoreUnits, scoreBeforeDelayedSwitch + 60);
    const timeline = local[`timeline:${snapshot.day}`];
    assert.ok(timeline.some(([start, end, kind]) => kind === "productive" && start <= switchAt && end >= switchAt + 600));

    // Never backfill a delay leading to a neutral site.
    getTab = () => new Promise((resolve) => { resolveDelayedTab = resolve; });
    const scoreBeforeNeutral = snapshot.scoreUnits;
    active = { id: 3, windowId: 1, url: "https://neutral.test", active: true };
    activated.listener({ tabId: 3, windowId: 1 });
    now += 600;
    resolveDelayedTab({ ...active });
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.scoreUnits, scoreBeforeNeutral);

    // The opposite scoring kind resets the streak without assigning the
    // lookup delay to either side of the transition.
    getTab = async () => active;
    await switchTo(1, "work.test");
    snapshot = await advance(1000);
    const scoreBeforeOpposite = snapshot.scoreUnits;
    getTab = () => new Promise((resolve) => { resolveDelayedTab = resolve; });
    active = { id: 4, windowId: 1, url: "https://games.test", active: true };
    activated.listener({ tabId: 4, windowId: 1 });
    now += 600;
    resolveDelayedTab({ ...active });
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.scoreUnits, scoreBeforeOpposite);
    assert.equal(snapshot.productiveSeconds, 0);

    // If another activation arrives while the lookup is pending, the first
    // event is stale even if that original target later appears active again.
    getTab = async () => active;
    await switchTo(1, "work.test");
    snapshot = await advance(1000);
    const scoreBeforeStale = snapshot.scoreUnits;
    getTab = (id) => id === 2 ? new Promise((resolve) => { resolveDelayedTab = resolve; }) : Promise.resolve(active);
    active = { id: 2, windowId: 1, url: "https://study.test", active: true };
    activated.listener({ tabId: 2, windowId: 1 });
    active = { id: 3, windowId: 1, url: "https://neutral.test", active: true };
    activated.listener({ tabId: 3, windowId: 1 });
    now += 600;
    active = { id: 2, windowId: 1, url: "https://study.test", active: true };
    resolveDelayedTab({ ...active });
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.scoreUnits, scoreBeforeStale);

    // A setting takes effect after its storage write. Time before and after
    // that instant uses the respective interval, even across a streak boundary.
    getTab = async () => active;
    await switchTo(4, "games.test");
    await send({ type: "save-settings", doublingSeconds: 1 });
    await switchTo(1, "work.test");
    snapshot = await advance(600);
    const scoreBeforeSetting = snapshot.scoreUnits;
    const realSetForSetting = chrome.storage.local.set;
    const realForeground = chrome.windows.getLastFocused;
    let releaseSetting, reportSetting, releaseForeground, reportForeground;
    const savingSetting = new Promise((resolve) => { reportSetting = resolve; });
    const checkingForeground = new Promise((resolve) => { reportForeground = resolve; });
    chrome.storage.local.set = async (items) => {
      if (Object.hasOwn(items, "doublingSeconds")) {
        reportSetting();
        await new Promise((resolve) => { releaseSetting = resolve; });
      }
      return realSetForSetting(items);
    };
    chrome.windows.getLastFocused = async () => {
      reportForeground();
      await new Promise((resolve) => { releaseForeground = resolve; });
      return realForeground();
    };
    const setting = send({ type: "save-settings", doublingSeconds: 2 });
    await savingSetting;
    now += 600;
    releaseSetting();
    await checkingForeground;
    now += 300;
    releaseForeground();
    snapshot = await setting;
    chrome.storage.local.set = realSetForSetting;
    chrome.windows.getLastFocused = realForeground;
    assert.equal(snapshot.scoreUnits, scoreBeforeSetting + 110);
    assert.equal(snapshot.productiveSeconds, 1.5);

    // A boost begins at its in-memory change instant, even if its storage
    // write completes after the streak has crossed a doubling boundary.
    getTab = async () => active;
    await switchTo(4, "games.test");
    await send({ type: "save-settings", doublingSeconds: 1 });
    await switchTo(1, "work.test");
    snapshot = await advance(900);
    const scoreBeforeBoost = snapshot.scoreUnits;
    const realSet = chrome.storage.local.set;
    chrome.storage.local.set = async (items) => {
      if (Object.hasOwn(items, "powerUpUntil")) throw new Error("Simulated storage failure");
      return realSet(items);
    };
    await assert.rejects(send({ type: "activate-power-up" }), /Simulated storage failure/);
    chrome.storage.local.set = realSet;
    snapshot = await send({ type: "get-state" });
    assert.equal(snapshot.powerUpCharges, 1);
    assert.equal(snapshot.powerUpUntil, 0);
    assert.equal(snapshot.scoreUnits, scoreBeforeBoost);
    let releaseWrite, reportWrite;
    const writing = new Promise((resolve) => { reportWrite = resolve; });
    chrome.storage.local.set = async (items) => {
      if (Object.hasOwn(items, "powerUpUntil")) {
        reportWrite();
        await new Promise((resolve) => { releaseWrite = resolve; });
      }
      return realSet(items);
    };
    const activation = send({ type: "activate-power-up" });
    await writing;
    now += 600;
    releaseWrite();
    snapshot = await activation;
    chrome.storage.local.set = realSet;
    assert.equal(snapshot.scoreUnits, scoreBeforeBoost + 220);
    assert.equal(snapshot.powerUpCharges, 0);
    assert.equal(snapshot.productiveSeconds, 1.5);

  } finally {
    globalThis.performance = originalPerformance;
    Date.now = originalDateNow;
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    delete globalThis.chrome;
  }
});
