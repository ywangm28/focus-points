import { localDate } from "./game.js";
import { connectFriends, DEFAULT_FRIENDS_SERVER, disconnectFriends, friendsConfig, permissionFor, requestServer, serverOrigin } from "./leaderboard-client.js";

const $ = (id) => document.getElementById(id);
const setup = $("friends-setup");
const connected = $("friends-connected");
const status = $("friends-status");
const error = $("friends-error");
const list = $("friends-list");
let config = null;
let busy = false;

function report(message = "") {
  error.hidden = !message;
  error.textContent = message;
}
function working(value) {
  busy = value;
  for (const button of document.querySelectorAll("#leaderboard-view button")) button.disabled = value;
}
function accountView() {
  setup.hidden = Boolean(config);
  connected.hidden = !config;
  $("friends-identity").textContent = config ? `Connected as ${config.name} to ${config.origin}` : "";
}
function showEntries(entries) {
  list.replaceChildren();
  for (const entry of entries) {
    if (!entry || typeof entry.id !== "string" || typeof entry.name !== "string") continue;
    const row = document.createElement("li");
    const content = document.createElement("div");
    content.className = "friend-row";
    const name = document.createElement("span");
    name.textContent = entry.id === config.id ? `${entry.name} (you)` : entry.name;
    const score = document.createElement("span");
    score.className = "friend-score";
    score.textContent = Number.isFinite(entry.score) ? `${new Intl.NumberFormat().format(entry.score)} pts` : "No score yet";
    content.append(name, score);
    if (entry.id !== config.id) {
      const remove = document.createElement("button");
      remove.className = "button";
      remove.type = "button";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${entry.name}`);
      remove.addEventListener("click", () => removeFriend(entry.id));
      content.append(remove);
    }
    row.append(content);
    list.append(row);
  }
}
async function refresh() {
  if (!config || busy) return;
  working(true);
  report();
  status.textContent = "Updating leaderboard…";
  try {
    const sync = await chrome.runtime.sendMessage({ type: "sync-leaderboard" });
    if (!sync?.ok) throw new Error(sync?.error || "Reload Focus Points in chrome://extensions and try again.");
    const result = await requestServer(config.origin, config.token, `/v1/leaderboard?date=${encodeURIComponent(localDate())}`);
    if (!Array.isArray(result?.entries)) throw new Error("The friends server returned an invalid leaderboard.");
    showEntries(result.entries);
    status.textContent = "Leaderboard updated.";
  } catch (err) {
    status.textContent = "Couldn’t update the leaderboard.";
    report(err.message);
  } finally { working(false); }
}
async function removeFriend(id) {
  if (busy || !config) return;
  working(true);
  report();
  try {
    await requestServer(config.origin, config.token, `/v1/friends/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (err) { report(err.message); return; }
  finally { working(false); }
  await refresh();
}
setup.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  let origin;
  const input = new FormData(setup);
  const name = String(input.get("name") || "").trim();
  const code = String(input.get("invite") || "").trim();
  try {
    origin = serverOrigin(String(input.get("url") || "").trim() || DEFAULT_FRIENDS_SERVER);
    if (!name || name.length > 40) throw new Error("Enter a display name of up to 40 characters.");
  }
  catch (err) { report(err.message); return; }
  // Chrome requires this permission request to be initiated by the click.
  let permission;
  try { permission = chrome.permissions.request({ origins: [permissionFor(origin)] }); }
  catch (err) { report(err.message); return; }
  working(true);
  report();
  try {
    if (!await permission) throw new Error("Permission to connect to this server was not granted.");
    // Loading the Friends tab and submitting Join can overlap. Recheck durable
    // state after the permission prompt so an already connected account always
    // wins and its token and friendships are never replaced by a new account.
    const saved = await friendsConfig();
    if (saved) {
      config = saved;
      accountView();
      status.textContent = "You’re already connected.";
    } else {
      config = await connectFriends(origin, name);
      accountView();
      status.textContent = "Connected.";
      if (code) {
        await requestServer(config.origin, config.token, "/v1/friends/accept", { method: "POST", body: { code } });
      }
    }
  } catch (err) {
    if (config) status.textContent = "You joined, but the invite could not be added. Try the code again below.";
    report(err.message);
    return;
  }
  finally { working(false); }
  await refresh();
});
$("friends-refresh").addEventListener("click", refresh);
$("friends-invite").addEventListener("click", async () => {
  if (!config || busy) return;
  working(true); report();
  try {
    const result = await requestServer(config.origin, config.token, "/v1/invites", { method: "POST" });
    if (typeof result?.code !== "string") throw new Error("The friends server returned an invalid invite.");
    const output = $("friends-invite-result");
    output.textContent = `Give this one-use code to a friend: ${result.code}${result.expiresAt ? ` (expires ${new Date(result.expiresAt).toLocaleString()})` : ""}`;
    output.hidden = false;
  } catch (err) { report(err.message); }
  finally { working(false); }
});
$("friends-accept").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!config || busy) return;
  const form = event.currentTarget;
  const input = new FormData(form);
  working(true); report();
  try {
    await requestServer(config.origin, config.token, "/v1/friends/accept", { method: "POST", body: { code: String(input.get("code")).trim() } });
    form.reset();
  } catch (err) { report(err.message); return; }
  finally { working(false); }
  await refresh();
});
$("friends-disconnect").addEventListener("click", async () => {
  if (!config || busy || !confirm("Delete your friends account, shared scores, and friendships from this server? This cannot be undone.")) return;
  working(true); report();
  try {
    await disconnectFriends(config);
    config = null;
    accountView();
    $("friends-invite-result").hidden = true;
    list.replaceChildren();
    status.textContent = "Account deleted and disconnected.";
  } catch (err) { report(err.message); }
  finally { working(false); }
});
document.querySelector('[data-view="leaderboard"]').addEventListener("click", async () => {
  if (!globalThis.chrome?.storage?.local) { status.textContent = "Friends are available in the Chrome extension."; return; }
  try {
    config = await friendsConfig();
    accountView();
    if (config) await refresh();
    else status.textContent = "Join to start sharing scores with friends.";
  } catch (err) { report(err.message); }
});
