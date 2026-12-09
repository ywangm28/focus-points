import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Exercise the actual panel module with only the browser APIs it needs.
test("site override requires confirmation and can be switched back", async () => {
  const html = await readFile(new URL("../panel.html", import.meta.url), "utf8");
  assert.match(html, /<h2 id="override-dialog-title">Are you sure\? 🧐<\/h2>/u);

  class Element {
    constructor() { this.listeners = {}; this.children = []; this.dataset = {}; this.style = {}; this.hidden = false; this.open = false; }
    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
    async click() { for (const listener of this.listeners.click ?? []) await listener({ target: this }); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(name, value) { this[name] = value; }
    showModal() { this.open = true; }
    close() { this.open = false; }
  }
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
  const doc = {
    visibilityState: "hidden",
    // Skip the unrelated timeline component in this test.
    getElementById: (id) => id === "timeline-view" ? null : elements.get(id),
    createElement: () => new Element(),
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  elements.get("achievements-view").hidden = true;
  const rule = { domain: "example.com", kind: "productive" };
  const base = {
    rules: [rule], day: "2026-12-07", doublingSeconds: 1800, scoreUnits: 0, todayUnits: 0,
    activity: { domain: "example.com", ruleDomain: "example.com", rule, seconds: 10 },
    activeOverrides: [],
  };
  const messages = [];
  const changeListeners = [];
  const onChanged = { addListener(listener) { changeListeners.push(listener); } };
  const chromeMock = {
    runtime: {
      id: "test-extension",
      async sendMessage(message) {
        messages.push(message);
        if (message.type === "activate-site-override") {
          const override = { domain: "example.com", originalKind: "productive", until: Date.now() + 3600000 };
          return { snapshot: { ...base, activeOverrides: [override], activity: { ...base.activity, rule: { ...rule, kind: "unproductive" }, override } } };
        }
        return { snapshot: base };
      },
    },
    storage: { local: { async get() { return {}; } }, onChanged },
  };
  const old = { document: globalThis.document, location: globalThis.location, chrome: globalThis.chrome, setInterval: globalThis.setInterval, setTimeout: globalThis.setTimeout };
  try {
    Object.assign(globalThis, { document: doc, location: { protocol: "chrome-extension:" }, chrome: chromeMock, setInterval: () => 1, setTimeout: () => 1 });
    await import("../panel.js");
    const button = elements.get("override-site");
    const dialog = elements.get("override-dialog");
    const actions = () => messages.filter(({ type }) => type !== "get-state");
    await button.click();
    assert.equal(dialog.open, true);
    assert.match(elements.get("override-dialog-detail").textContent, /example\.com as unproductive/);
    assert.deepEqual(actions(), []);
    await elements.get("cancel-override").click();
    assert.equal(dialog.open, false);
    assert.deepEqual(actions(), []);
    await button.click();
    await elements.get("confirm-override").click();
    assert.deepEqual(actions(), [{ type: "activate-site-override", domain: "example.com", expectedKind: "productive" }]);
    assert.equal(dialog.open, false);
    const rows = elements.get("override-list").children;
    assert.equal(rows.length, 1);
    await rows[0].children[1].click();
    assert.deepEqual(actions()[1], { type: "clear-site-override", domain: "example.com" });
    assert.equal(elements.get("override-list").children.length, 0);

    // The displayed rate and next milestone include the active power-up and
    // cannot exceed the shared 8× cap. When it expires, progression resumes.
    const boosted = { ...base, powerUpUntil: Date.now() + 3600000, activity: { ...base.activity, seconds: 3600 } };
    for (const listener of changeListeners) listener({ snapshot: { newValue: boosted } }, "session");
    assert.equal(elements.get("rate").textContent, "+8");
    assert.match(elements.get("progress-label").textContent, /8×.*maximum/);
    const expired = { ...boosted, powerUpUntil: Date.now() - 1 };
    for (const listener of changeListeners) listener({ snapshot: { newValue: expired } }, "session");
    assert.equal(elements.get("rate").textContent, "+4");
    assert.equal(elements.get("progress-label").textContent, "8× next");
  } finally {
    Object.assign(globalThis, old);
  }
});
