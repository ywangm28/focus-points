import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("an unanswered override request gives a useful error without closing the dialog", async () => {
  const html = await readFile(new URL("../panel.html", import.meta.url), "utf8");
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
  const document = {
    visibilityState: "hidden",
    getElementById: (id) => id === "timeline-view" ? null : elements.get(id),
    createElement: () => new Element(), querySelectorAll: () => [], addEventListener: () => {},
  };
  elements.get("achievements-view").hidden = true;
  const rule = { domain: "youtube.com", kind: "unproductive" };
  const base = {
    rules: [rule], day: "2026-12-07", doublingSeconds: 1800, scoreUnits: 0, todayUnits: 0,
    activity: { domain: "www.youtube.com", ruleDomain: "youtube.com", rule, seconds: 10 }, activeOverrides: [],
  };
  const messages = [];
  const chrome = {
    runtime: { id: "test-extension", async sendMessage(message) {
      messages.push(message);
      return message.type === "activate-site-override" ? undefined : { snapshot: base };
    } },
    storage: { local: { async get() { return {}; } }, onChanged: { addListener() {} } },
  };
  const old = { document: globalThis.document, location: globalThis.location, chrome: globalThis.chrome, setInterval: globalThis.setInterval, setTimeout: globalThis.setTimeout };
  try {
    Object.assign(globalThis, { document, location: { protocol: "chrome-extension:" }, chrome, setInterval: () => 1, setTimeout: () => 1 });
    await import("../panel.js");
    await elements.get("override-site").click();
    await elements.get("confirm-override").click();
    assert.deepEqual(messages.at(-1), { type: "activate-site-override", domain: "www.youtube.com", expectedKind: "unproductive" });
    assert.equal(elements.get("override-dialog").open, true);
    assert.equal(elements.get("confirm-override").disabled, false);
    assert.equal(elements.get("override-dialog-error").hidden, false);
    assert.match(elements.get("override-dialog-error").textContent, /reload/i);
    assert.doesNotMatch(elements.get("override-dialog-error").textContent, /cannot read properties/i);
  } finally {
    Object.assign(globalThis, old);
  }
});
