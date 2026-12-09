import test from "node:test";
import assert from "node:assert/strict";
import { permissionFor, serverOrigin, syncFriendsScore, requestServer } from "../leaderboard-client.js";
import { localDate } from "../game.js";

test("only HTTPS servers or local HTTP are accepted, with narrow origin permission", () => {
  assert.equal(serverOrigin("https://friends.example:8443"), "https://friends.example:8443");
  assert.equal(permissionFor("https://friends.example:8443"), "https://friends.example/*");
  assert.equal(serverOrigin("http://localhost:8080"), "http://localhost:8080");
  for (const value of ["http://remote.example", "https://user:pass@host.test", "https://host.test/path", "data:text/plain,x"]) {
    assert.throws(() => serverOrigin(value));
  }
});

test("sync publishes only opted-in daily scores including final previous day, with net negative points", async () => {
  const now = new Date(2026, 5, 2, 0, 1).getTime();
  const today = localDate(now);
  const yesterday = localDate(new Date(2026, 5, 1, 0, 1).getTime());
  const config = { origin: "https://friends.example", token: "private" };
  let storage = { [`dailyScore:${today}`]: -150, [`dailyScore:${yesterday}`]: 12500 };
  const sent = [];
  globalThis.chrome = { storage: { local: { get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => key in storage).map((key) => [key, storage[key]])) } } };
  globalThis.fetch = async (url, options) => { sent.push({ url, options, data: JSON.parse(options.body) }); return { ok: true, json: async () => ({}) }; };
  assert.equal(await syncFriendsScore(), false);
  assert.equal(sent.length, 0);
  await syncFriendsScore(config, now);
  assert.deepEqual(sent.map(({ data: { date, score } }) => ({ date, score })), [{ date: yesterday, score: 125 }, { date: today, score: -2 }]);
  assert.equal(sent[0].options.headers.Authorization, "Bearer private");
  assert.equal(sent[0].options.redirect, "error");
  storage = {};
  sent.length = 0;
  await syncFriendsScore(config, now);
  assert.deepEqual(sent.map(({ data: { date, score } }) => ({ date, score })), [{ date: today, score: 0 }]);
});

test("server errors and unreachable servers are displayed as errors", async () => {
  globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: "Invalid token" }) });
  await assert.rejects(requestServer("https://friends.example", "token", "/v1/leaderboard"), /Invalid token/);
  globalThis.fetch = async () => { throw new Error("network"); };
  await assert.rejects(requestServer("https://friends.example", "token", "/v1/leaderboard"), /Couldn’t reach/);
});

test("overlapping syncs run in order and the later request reads the latest score", async () => {
  const now = new Date(2026, 5, 2, 12).getTime();
  const date = localDate(now);
  let units = 100;
  let finishFirst;
  let notifyFirst;
  const firstStarted = new Promise((resolve) => { notifyFirst = resolve; });
  const firstDone = new Promise((resolve) => { finishFirst = resolve; });
  const bodies = [];
  globalThis.chrome = { storage: { local: { get: async () => ({ [`dailyScore:${date}`]: units }) } } };
  globalThis.fetch = async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    if (bodies.length === 1) { notifyFirst(); await firstDone; }
    return { ok: true, json: async () => ({}) };
  };
  const config = { origin: "https://friends.example", token: "private" };
  const first = syncFriendsScore(config, now);
  await firstStarted;
  units = 200;
  const second = syncFriendsScore(config, now);
  assert.equal(bodies.length, 1);
  finishFirst();
  await Promise.all([first, second]);
  assert.deepEqual(bodies.map((body) => body.score), [1, 2]);
});
