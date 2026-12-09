import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const defaultServer = 'https://focus-points-leaderboard-production.up.railway.app';
const oldGlobals = () => ({ document: globalThis.document, chrome: globalThis.chrome, fetch: globalThis.fetch, FormData: globalThis.FormData });

async function mount(initialConfig = null) {
  const html = await readFile(new URL('../panel.html', import.meta.url), 'utf8');
  class Element {
    constructor() { this.listeners = {}; this.children = []; this.hidden = false; this.textContent = ''; this.fields = {}; this.dataset = {}; }
    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
    async fire(type) { for (const fn of this.listeners[type] ?? []) await fn({ preventDefault() {}, currentTarget: this, target: this }); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(name, value) { this[name] = value; }
    reset() { this.fields = {}; }
  }
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
  const tab = new Element();
  const document = {
    getElementById: (id) => elements.get(id),
    createElement: () => new Element(),
    querySelectorAll: () => [],
    querySelector: (selector) => selector === '[data-view="leaderboard"]' ? tab : null,
  };
  const store = initialConfig ? { friendsLeaderboard: structuredClone(initialConfig) } : {};
  const permissions = [];
  const calls = [];
  let allowPermission = true;
  const chrome = {
    storage: { local: {
      async get(key) { return { [key]: structuredClone(store[key]) }; },
      async set(updates) { Object.assign(store, structuredClone(updates)); },
      async remove(key) { delete store[key]; },
    } },
    permissions: { async request(request) { permissions.push(request); return allowPermission; } },
    runtime: { async sendMessage() { return { ok: true }; } },
  };
  const fetch = async (url, options) => {
    const path = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ url, method: options.method, body });
    let status = 200;
    let payload = {};
    if (path === '/v1/register') payload = { id: 'test-id', token: 'test-secret' };
    else if (path === '/v1/friends/accept') {
      if (body.code === 'invalid') { status = 404; payload = { error: 'Invitation expired or was already used.' }; }
      else payload = { id: 'friend-id', name: 'Friend' };
    } else if (path === '/v1/leaderboard') payload = { entries: [] };
    return { ok: status < 400, status, async json() { return payload; } };
  };
  class TestFormData {
    constructor(form) { this.form = form; }
    get(name) { return this.form.fields[name] ?? null; }
  }
  Object.assign(globalThis, { document, chrome, fetch, FormData: TestFormData });
  await import(`../leaderboard-view.js?test=${Math.random()}`);
  return { elements, tab, store, permissions, calls, setPermission(value) { allowPermission = value; } };
}

test('join uses the built-in server, requires opt-in, and accepts a friend code', async () => {
  const previous = oldGlobals();
  try {
    const app = await mount();
    await app.tab.fire('click');
    assert.equal(app.calls.length, 0, 'opening Friends does not send data');
    const form = app.elements.get('friends-setup');
    form.fields = { name: 'Alex', invite: 'friend-code', url: '' };
    app.setPermission(false);
    await form.fire('submit');
    assert.equal(app.calls.length, 0, 'denied permission does not register or publish');
    assert.equal(app.store.friendsLeaderboard, undefined);
    app.setPermission(true);
    await form.fire('submit');
    assert.deepEqual(app.permissions.at(-1).origins, [`${defaultServer}/*`]);
    const register = app.calls.filter(({ url }) => url.endsWith('/v1/register'));
    assert.equal(register.length, 1);
    assert.equal(register[0].url, `${defaultServer}/v1/register`);
    assert.deepEqual(register[0].body, { name: 'Alex' });
    const accept = app.calls.find(({ url }) => url.endsWith('/v1/friends/accept'));
    assert.deepEqual(accept.body, { code: 'friend-code' });
    assert.equal(app.store.friendsLeaderboard.origin, defaultServer);
    assert.equal(app.elements.get('friends-connected').hidden, false);
  } finally { Object.assign(globalThis, previous); }
});

test('failed invite keeps the new account and allows retry without registering again', async () => {
  const previous = oldGlobals();
  try {
    const app = await mount();
    await app.tab.fire('click');
    const setup = app.elements.get('friends-setup');
    setup.fields = { name: 'Alex', invite: 'invalid', url: '' };
    await setup.fire('submit');
    assert.ok(app.store.friendsLeaderboard, 'the successfully registered account is retained');
    assert.equal(app.elements.get('friends-connected').hidden, false);
    assert.match(app.elements.get('friends-error').textContent, /expired|used/i);
    const accept = app.elements.get('friends-accept');
    accept.fields = { code: 'valid' };
    await accept.fire('submit');
    assert.equal(app.calls.filter(({ url }) => url.endsWith('/v1/register')).length, 1);
    assert.deepEqual(app.calls.filter(({ url }) => url.endsWith('/v1/friends/accept')).map(({ body }) => body.code), ['invalid', 'valid']);
  } finally { Object.assign(globalThis, previous); }
});

test('an existing account keeps its configured server and does not register again', async () => {
  const previous = oldGlobals();
  const existing = { origin: 'https://custom.example', name: 'Alex', id: 'old-id', token: 'old-token' };
  try {
    const app = await mount(existing);
    await app.tab.fire('click');
    assert.deepEqual(app.store.friendsLeaderboard, existing);
    assert.equal(app.permissions.length, 0);
    assert.equal(app.calls.some(({ url }) => url.endsWith('/v1/register')), false);
    assert.ok(app.calls.some(({ url }) => url.startsWith(`${existing.origin}/v1/leaderboard`)));
    assert.equal(app.elements.get('friends-connected').hidden, false);
  } finally { Object.assign(globalThis, previous); }
});

test('the optional custom server is honored when joining', async () => {
  const previous = oldGlobals();
  try {
    const app = await mount();
    await app.tab.fire('click');
    const form = app.elements.get('friends-setup');
    form.fields = { name: 'Alex', invite: '', url: 'https://custom.example' };
    await form.fire('submit');
    assert.deepEqual(app.permissions[0].origins, ['https://custom.example/*']);
    assert.equal(app.store.friendsLeaderboard.origin, 'https://custom.example');
    assert.ok(app.calls.some(({ url }) => url === 'https://custom.example/v1/register'));
    assert.equal(app.calls.some(({ url }) => url.endsWith('/v1/friends/accept')), false);
  } finally { Object.assign(globalThis, previous); }
});
