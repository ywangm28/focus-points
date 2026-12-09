import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLeaderboardServer } from './server.mjs';

test('friends can share scores privately, revoke access, and persist through restart', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'focus-leaderboard-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const dataFile = path.join(directory, 'data.json');
  let currentTime = 1000000000;
  let server;
  let base;
  async function start() {
    server = await createLeaderboardServer({ dataFile, now: () => currentTime });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() { await new Promise((resolve) => server.close(resolve)); }
  async function call(route, { method = 'GET', token, body } = {}) {
    const res = await fetch(base + route, { method, headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, ...(await res.json()) };
  }
  await start();
  t.after(async () => { if (server.listening) await stop(); });
  const [alice, bob, charlie] = await Promise.all(['Alice', 'Bob', 'Charlie'].map((name) =>
    call('/v1/register', { method: 'POST', body: { name } })));
  assert.equal(alice.status, 201);
  assert.equal(new Set([alice.id, bob.id, charlie.id]).size, 3);
  await Promise.all([alice, bob, charlie].map((user, index) => call('/v1/score', {
    method: 'PUT', token: user.token, body: { date: '2026-12-09', score: [25, -5, 100][index] },
  })));
  const invite = await call('/v1/invites', { method: 'POST', token: alice.token });
  assert.equal(invite.status, 201);
  assert.equal((await call('/v1/friends/accept', { method: 'POST', token: bob.token, body: { code: invite.code } })).name, 'Alice');
  assert.equal((await call('/v1/friends/accept', { method: 'POST', token: charlie.token, body: { code: invite.code } })).status, 404);
  let board = await call('/v1/leaderboard?date=2026-12-09', { token: alice.token });
  assert.deepEqual(board.entries.map(({ name, score }) => [name, score]), [['Alice', 25], ['Bob', -5]]);
  board = await call('/v1/leaderboard?date=2026-12-09', { token: charlie.token });
  assert.deepEqual(board.entries.map(({ name }) => name), ['Charlie']);
  const saved = await fs.readFile(dataFile, 'utf8');
  assert.equal(saved.includes(alice.token), false);
  assert.equal(saved.includes(invite.code), false);
  await stop();
  await start();
  board = await call('/v1/leaderboard?date=2026-12-09', { token: bob.token });
  assert.deepEqual(board.entries.map(({ name }) => name), ['Alice', 'Bob']);
  assert.equal((await call(`/v1/friends/${alice.id}`, { method: 'DELETE', token: bob.token })).status, 200);
  board = await call('/v1/leaderboard?date=2026-12-09', { token: alice.token });
  assert.deepEqual(board.entries.map(({ name }) => name), ['Alice']);
  const expiring = await call('/v1/invites', { method: 'POST', token: alice.token });
  currentTime = expiring.expiresAt;
  assert.equal((await call('/v1/friends/accept', { method: 'POST', token: bob.token, body: { code: expiring.code } })).status, 404);
  assert.equal((await call('/v1/account', { method: 'DELETE', token: alice.token })).status, 200);
  assert.equal((await call('/v1/me', { token: alice.token })).status, 401);
});

test('rejects unauthenticated access and invalid or oversized inputs', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'focus-leaderboard-'));
  const server = await createLeaderboardServer({ dataFile: path.join(directory, 'data.json') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); await fs.rm(directory, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/v1/leaderboard?date=2026-12-09`)).status, 401);
  assert.equal((await fetch(`${base}/v1/register`, { method: 'POST', body: JSON.stringify({ name: 'a'.repeat(3000) }) })).status, 413);
  assert.equal((await fetch(`${base}/v1/register`, { method: 'POST', body: JSON.stringify({ name: '' }) })).status, 400);
});
