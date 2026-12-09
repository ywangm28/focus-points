import { localDate, POINT_SCALE } from "./game.js";

export const FRIENDS_CONFIG_KEY = "friendsLeaderboard";
export const DEFAULT_FRIENDS_SERVER = "https://focus-points-leaderboard-production.up.railway.app";

// The permission request is limited to the selected origin. Never send a
// private bearer token to an insecure remote host or a redirected endpoint.
export function serverOrigin(input) {
  let url;
  try { url = new URL(input); } catch { throw new Error("Enter a valid server URL."); }
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Enter an HTTPS server URL without a path, username, or password (HTTP is allowed for localhost only).");
  }
  return url.origin;
}

export function permissionFor(origin) {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

export async function requestServer(origin, token, path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(serverOrigin(origin) + path, {
      method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new Error("Couldn’t reach the friends server. Check its address and try again.");
  }
  let data;
  try { data = await response.json(); } catch { throw new Error("The friends server returned an invalid response."); }
  if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : `Server error (${response.status}).`);
  return data;
}

export async function connectFriends(origin, name) {
  origin = serverOrigin(origin);
  name = name.trim();
  if (!name || name.length > 40) throw new Error("Enter a display name of up to 40 characters.");
  const result = await requestServer(origin, null, "/v1/register", { method: "POST", body: { name } });
  if (typeof result?.id !== "string" || typeof result?.token !== "string" || !result.id || !result.token) {
    throw new Error("The friends server returned an invalid account.");
  }
  const config = { origin, name, id: result.id, token: result.token };
  await chrome.storage.local.set({ [FRIENDS_CONFIG_KEY]: config });
  return config;
}

export async function friendsConfig() {
  const data = await chrome.storage.local.get(FRIENDS_CONFIG_KEY);
  return data[FRIENDS_CONFIG_KEY] || null;
}

let syncQueue = Promise.resolve();
export function syncFriendsScore(config, now) {
  // This queue is separate from score tracking: a slow server never blocks
  // earning points. It orders repeated syncs from the same extension context.
  const task = syncQueue.then(() => performSync(config, now ?? Date.now()));
  syncQueue = task.catch(() => {});
  return task;
}

async function performSync(config, now) {
  config ||= await friendsConfig();
  if (!config) return false;
  const date = localDate(now);
  const previous = new Date(now);
  previous.setDate(previous.getDate() - 1);
  const yesterday = localDate(previous.getTime());
  const dates = [yesterday, date];
  const stored = await chrome.storage.local.get(dates.map((day) => `dailyScore:${day}`));
  for (const day of dates) {
    const units = stored[`dailyScore:${day}`];
    // Only publish yesterday if there was a recorded score. This captures the
    // last minutes before midnight when the next scheduled sync is after it.
    if (day !== date && !Number.isFinite(units)) continue;
    const value = Number.isFinite(units) ? units / POINT_SCALE : 0;
    const score = Math.sign(value) * Math.round(Math.abs(value)) || 0;
    await requestServer(config.origin, config.token, "/v1/score", { method: "PUT", body: { date: day, score } });
  }
  return true;
}

export async function disconnectFriends(config) {
  await requestServer(config.origin, config.token, "/v1/account", { method: "DELETE" });
  await chrome.storage.local.remove(FRIENDS_CONFIG_KEY);
}
