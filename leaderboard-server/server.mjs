import http from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const random = (bytes = 24) => randomBytes(bytes).toString('base64url');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (date) => typeof date === 'string' && datePattern.test(date) &&
  Number.isFinite(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
const idPattern = /^[A-Za-z0-9_-]{24}$/;
const MAX_BODY = 2048;
const INVITE_LIFETIME_MS = 24 * 60 * 60 * 1000;

function fail(status, message) { return Object.assign(new Error(message), { status }); }

async function bodyOf(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw fail(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
    return value;
  } catch { throw fail(400, 'Expected a JSON object.'); }
}

// One process owns the data file. Atomic rename protects committed data from a
// partial write; the serialized queue prevents simultaneous requests overwriting
// one another. Deploy behind an HTTPS reverse proxy with persistent storage.
export async function createLeaderboardServer({ dataFile, now = Date.now, rateLimit = 300 } = {}) {
  if (!dataFile) throw new Error('A persistent data file path is required.');
  let database;
  try { database = JSON.parse(await fs.readFile(dataFile, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    database = { users: {}, invites: {} };
  }
  if (!database.users || !database.invites) throw new Error('Invalid leaderboard data file.');
  await fs.mkdir(path.dirname(dataFile), { recursive: true });
  let queue = Promise.resolve();
  const counters = new Map();

  async function save(next) {
    const temporary = `${dataFile}.${random(12)}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, dataFile);
    } catch (error) {
      await fs.unlink(temporary).catch(() => {});
      throw error;
    }
    database = next;
  }

  function authenticate(req, db) {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '');
    if (!match) throw fail(401, 'Sign in to your leaderboard account.');
    const tokenHash = hash(match[1]);
    const user = Object.values(db.users).find((candidate) => candidate.tokenHash === tokenHash);
    if (!user) throw fail(401, 'Sign in to your leaderboard account.');
    return user;
  }

  async function handle(req, payload) {
    const url = new URL(req.url, 'http://localhost');
    const method = req.method;
    if (method === 'OPTIONS') return [204, null];
    if (url.pathname === '/v1/register' && method === 'POST') {
      const { name } = payload;
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) throw fail(400, 'Enter a name of 1–40 characters.');
      const next = structuredClone(database);
      if (Object.keys(next.users).length >= 10000) throw fail(503, 'Server account limit reached.');
      const id = random(18);
      const token = random(32);
      next.users[id] = { id, name: name.trim(), tokenHash: hash(token), friends: [], scores: {} };
      await save(next);
      return [201, { id, token }];
    }
    const user = authenticate(req, database);
    if (url.pathname === '/v1/leaderboard' && method === 'GET') {
      const date = url.searchParams.get('date');
      if (!validDate(date)) throw fail(400, 'Enter a valid date in YYYY-MM-DD format.');
      const ids = [user.id, ...user.friends];
      const entries = ids.map((id) => database.users[id]).filter(Boolean).map((entry) => ({
        id: entry.id, name: entry.name, score: Object.hasOwn(entry.scores, date) ? entry.scores[date] : null,
      })).sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || a.name.localeCompare(b.name));
      return [200, { date, entries }];
    }
    if (url.pathname === '/v1/me' && method === 'GET') return [200, { id: user.id, name: user.name }];
    if (url.pathname === '/v1/invites' && method === 'POST') {
      const next = structuredClone(database);
      for (const [key, entry] of Object.entries(next.invites)) if (entry.expiresAt <= now() || entry.owner === user.id) delete next.invites[key];
      const code = random(24);
      const expiresAt = now() + INVITE_LIFETIME_MS;
      next.invites[hash(code)] = { owner: user.id, expiresAt };
      await save(next);
      return [201, { code, expiresAt }];
    }
    if (url.pathname === '/v1/friends/accept' && method === 'POST') {
      const { code } = payload;
      if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(code)) throw fail(400, 'Invalid invitation.');
      const invite = database.invites[hash(code)];
      const friend = invite && database.users[invite.owner];
      if (!friend || invite.expiresAt <= now()) throw fail(404, 'Invitation expired or was already used.');
      if (friend.id === user.id) throw fail(400, 'You cannot add yourself.');
      if (user.friends.length >= 500 || friend.friends.length >= 500) throw fail(400, 'Friend limit reached.');
      const next = structuredClone(database);
      if (!next.users[user.id].friends.includes(friend.id)) next.users[user.id].friends.push(friend.id);
      if (!next.users[friend.id].friends.includes(user.id)) next.users[friend.id].friends.push(user.id);
      delete next.invites[hash(code)];
      await save(next);
      return [200, { id: friend.id, name: friend.name }];
    }
    if (url.pathname === '/v1/score' && method === 'PUT') {
      const { date, score } = payload;
      if (!validDate(date) || !Number.isSafeInteger(score) || Math.abs(score) > 1000000000) throw fail(400, 'Enter a valid day and whole-point score.');
      const next = structuredClone(database);
      next.users[user.id].scores[date] = score;
      // Bound per-account storage to approximately one year; older scores expire.
      const dates = Object.keys(next.users[user.id].scores).sort();
      for (const oldDate of dates.slice(0, Math.max(0, dates.length - 400))) delete next.users[user.id].scores[oldDate];
      await save(next);
      return [200, { date, score }];
    }
    if (url.pathname.startsWith('/v1/friends/') && method === 'DELETE') {
      const id = url.pathname.slice('/v1/friends/'.length);
      if (!idPattern.test(id) || !user.friends.includes(id)) throw fail(404, 'Friend not found.');
      const next = structuredClone(database);
      next.users[user.id].friends = user.friends.filter((friendId) => friendId !== id);
      if (next.users[id]) next.users[id].friends = next.users[id].friends.filter((friendId) => friendId !== user.id);
      await save(next);
      return [200, { removed: true }];
    }
    if (url.pathname === '/v1/account' && method === 'DELETE') {
      const next = structuredClone(database);
      delete next.users[user.id];
      for (const other of Object.values(next.users)) other.friends = other.friends.filter((id) => id !== user.id);
      for (const [key, invite] of Object.entries(next.invites)) if (invite.owner === user.id) delete next.invites[key];
      await save(next);
      return [200, { deleted: true }];
    }
    throw fail(404, 'Not found.');
  }

  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Cache-Control', 'no-store');
    const key = req.socket.remoteAddress ?? 'unknown';
    const timestamp = now();
    if (counters.size > 10000) for (const [address, counter] of counters) if (counter.until <= timestamp) counters.delete(address);
    const counter = counters.get(key);
    if (!counter || counter.until <= timestamp) counters.set(key, { count: 1, until: timestamp + 60000 });
    else if (++counter.count > rateLimit) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Too many requests. Try again later.' }));
    }
    // Read bounded request bodies before entering the transaction queue so a
    // slow client cannot block every other user while it uploads.
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const hasBody = (req.method === 'POST' && ['/v1/register', '/v1/friends/accept'].includes(pathname)) ||
      (req.method === 'PUT' && pathname === '/v1/score');
    const result = (hasBody ? bodyOf(req) : Promise.resolve({})).then((payload) => {
      const transaction = queue.then(() => handle(req, payload));
      queue = transaction.catch(() => {});
      return transaction;
    });
    result.then(([status, data]) => {
      res.writeHead(status, data === null ? {} : { 'Content-Type': 'application/json' });
      res.end(data === null ? undefined : JSON.stringify(data));
    }, (error) => {
      if (!error.status) console.error('Leaderboard server error:', error);
      res.writeHead(error.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.status ? error.message : 'Server error.' }));
    });
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dataFile = path.resolve(process.env.LEADERBOARD_DATA_FILE || './leaderboard-data/data.json');
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '127.0.0.1';
  const server = await createLeaderboardServer({ dataFile });
  server.listen(port, host, () => console.log(`Leaderboard listening on ${host}:${port}`));
}
