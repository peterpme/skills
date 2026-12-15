// Slack Web API (fetch) and Socket Mode (global WebSocket).
// Every call is a no-op when no bot token is set or the run has no channel (runs started from
// the status page or the CLI).
//
// Tokens come from the project secrets SLACK_BOT_TOKEN / SLACK_APP_TOKEN, or, when those are not
// set, from the setup page (saved in Postgres, handed over with setTokens). Secrets win.
import { addSecret, redact } from "./redact.mjs";
import { appIdOfAppToken } from "./slackapp.mjs";

const unset = (v) => ["", "-", "none", "*"].includes(String(v || "").trim());
const saved = { bot: null, app: null };
export const tokensFromSecrets = () => !unset(process.env.SLACK_BOT_TOKEN) && !unset(process.env.SLACK_APP_TOKEN);
// Both tokens always come from one source, so the service never listens as one Slack app and answers as
// another: the two project secrets when both are set, else the pair saved on the setup page, else (nothing
// saved) whatever single secret there is.
const fromEnv = (k) => (unset(process.env[k]) ? null : process.env[k]);
const BOT = () => (tokensFromSecrets() ? process.env.SLACK_BOT_TOKEN : saved.bot || fromEnv("SLACK_BOT_TOKEN"));
const APP = () => (tokensFromSecrets() ? process.env.SLACK_APP_TOKEN : saved.bot ? saved.app : fromEnv("SLACK_APP_TOKEN"));
export const slackReady = () => Boolean(BOT());
export const slackConfigured = () => Boolean(BOT() && APP());

/** Use tokens saved on the setup page (ignored while the project secrets are set). */
export function setTokens({ bot = null, app = null } = {}) {
  saved.bot = bot || null;
  saved.app = app || null;
  addSecret(bot);
  addSecret(app);
  me = undefined;
  users.clear();
}

/**
 * Check two tokens before they are saved. Returns { ok, team, teamId, userId, botId, appId } or
 * { ok: false, error } with a sentence a person can act on.
 */
// the bot token alone (the setup page saves it as soon as it is pasted)
export async function checkBotToken(bot) {
  bot = String(bot || "").trim();
  if (!/^xoxb-[A-Za-z0-9-]{10,}$/.test(bot)) return { ok: false, error: "The bot token starts with xoxb- (Slack app → OAuth & Permissions → Bot User OAuth Token)." };
  const a = await call("auth.test", {}, bot);
  if (!a.ok) return { ok: false, error: `Slack did not accept the bot token (${a.error}). Copy it again from OAuth & Permissions.` };
  // the app's ID, so the setup page can link to this app's own Slack pages
  const b = a.bot_id ? await call("bots.info", { bot: a.bot_id }, bot) : null;
  return { ok: true, team: a.team, teamId: a.team_id, userId: a.user_id, botId: a.bot_id, botAppId: b?.ok ? b.bot?.app_id || null : null };
}

export async function checkTokens(bot, app) {
  bot = String(bot || "").trim();
  app = String(app || "").trim();
  if (!/^xoxb-[A-Za-z0-9-]{10,}$/.test(bot)) return { ok: false, error: "The bot token starts with xoxb- (Slack app → OAuth & Permissions → Bot User OAuth Token)." };
  if (!/^xapp-[A-Za-z0-9-]{10,}$/.test(app)) return { ok: false, error: "The app-level token starts with xapp- (Slack app → Basic Information → App-Level Tokens)." };
  const a = await checkBotToken(bot);
  if (!a.ok) return a;
  const c = await call("apps.connections.open", {}, app);
  if (!c.ok) {
    const why = c.error === "invalid_auth" ? "copy it again" : c.error === "missing_scope" ? "it needs the scope connections:write" : c.error;
    return { ok: false, error: `Slack did not accept the app-level token (${why}).` };
  }
  // both tokens must belong to the same Slack app
  const appId = appIdOfAppToken(app);
  // Refuse when that cannot be checked (Slack did not say which app the bot token is from): a pair from two
  // apps would listen as one and answer as the other.
  if (!appId || !a.botAppId) return { ok: false, error: "Could not check that the two tokens are from the same Slack app (Slack did not answer). Nothing was saved. Try again in a minute." };
  if (a.botAppId !== appId) return { ok: false, error: "The two tokens are from two different Slack apps. Copy both from the same app." };
  return { ...a, appId };
}

// These methods read their arguments from form fields only; a JSON body is ignored and Slack
// answers user_not_found / channel_not_found.
const FORM_ONLY = new Set(["users.info", "conversations.replies", "conversations.info", "files.getUploadURLExternal", "bots.info", "users.lookupByEmail"]);

export async function call(method, body = {}, token = BOT()) {
  if (!token) return { ok: false, error: "no_token" };
  const form = FORM_ONLY.has(method);
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": form ? "application/x-www-form-urlencoded" : "application/json; charset=utf-8" },
      // secrets are taken out of everything we send (an answer, an error, a card): redact() knows the values
      body: form ? new URLSearchParams(Object.entries(body).map(([k, v]) => [k, redact(typeof v === "object" ? JSON.stringify(v) : String(v))])).toString() : redact(JSON.stringify(body)),
    });
    if (r.status === 429) {
      await new Promise((res) => setTimeout(res, (Number(r.headers.get("retry-after")) || 2) * 1000));
      continue;
    }
    const j = await r.json().catch(() => ({ ok: false, error: `http_${r.status}` }));
    if (!j.ok) console.log(`slack ${method}: ${j.error}`);
    return j;
  }
  return { ok: false, error: "rate_limited" };
}

let me;
export async function whoami() {
  if (me || !BOT()) return me;
  const j = await call("auth.test");
  if (j.ok) me = { userId: j.user_id, botId: j.bot_id, team: j.team, teamId: j.team_id, url: j.url };
  return me;
}

const users = new Map();
const USER_TTL_MS = 10 * 60_000;

/**
 * Who is this Slack user?  { found, name, guest, external, bot, error }
 *   guest    = single- or multi-channel guest of this workspace
 *   external = from another workspace (Slack Connect), or Slack does not show us the user
 * A failed lookup is not cached, so a Slack hiccup does not lock a person out for long.
 */
export async function userInfo(id) {
  if (!id) return { found: false, name: "someone", guest: false, external: false, bot: false, error: "no_user" };
  if (!BOT()) return { found: false, name: id, guest: false, external: false, bot: false, error: "no_token" };
  const hit = users.get(id);
  if (hit && Date.now() - hit.at < USER_TTL_MS) return hit.info;
  const j = await call("users.info", { user: id });
  if (!j.ok) return { found: false, name: id, guest: false, external: j.error === "user_not_found", bot: false, error: j.error || "error" };
  const u = j.user || {};
  const mine = (await whoami())?.teamId;
  const info = {
    found: true,
    name: u.profile?.real_name || u.real_name || u.profile?.display_name || u.name || id,
    guest: Boolean(u.is_restricted || u.is_ultra_restricted),
    external: Boolean(u.is_stranger || (mine && u.team_id && u.team_id !== mine)),
    bot: Boolean(u.is_bot),
    error: null,
  };
  users.set(id, { at: Date.now(), info });
  return info;
}

export async function userName(id) {
  if (!id || !BOT()) return id || "someone";
  return (await userInfo(id)).name;
}

/** Tests only: forget the cached identity and users. */
export function _reset() {
  me = undefined;
  users.clear();
}

/** Slack's markdown block renders normal markdown (12k chars per message). */
export function chunks(md, size = 11000) {
  const out = [];
  let rest = md || "";
  while (rest.length > size) {
    let cut = rest.lastIndexOf("\n\n", size);
    if (cut < size * 0.5) cut = rest.lastIndexOf("\n", size);
    if (cut < size * 0.5) cut = size;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, "");
  }
  if (rest.trim()) out.push(rest);
  return out.length ? out : ["(no answer)"];
}

const plain = (md) => md.replace(/[*_`#>]/g, "").slice(0, 2900);

export async function postMarkdown(channel, threadTs, md) {
  if (!channel) return;
  for (const part of chunks(md)) {
    const j = await call("chat.postMessage", { channel, thread_ts: threadTs, text: plain(part), blocks: [{ type: "markdown", text: part }], unfurl_links: false });
    // older workspaces / clients without the markdown block: send mrkdwn text instead
    if (!j.ok && /invalid_blocks/.test(j.error || "")) await call("chat.postMessage", { channel, thread_ts: threadTs, text: toMrkdwn(part), unfurl_links: false });
  }
}

export function toMrkdwn(md) {
  return md
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "<$2|$1>")
    .replace(/^(\s*)[-*]\s+/gm, "$1• ");
}

/** Post Block Kit blocks (a rendered card). `text` is what notifications and old clients show. */
export async function postBlocks(channel, threadTs, blocks, text) {
  if (!channel) return { ok: false, error: "no_channel" };
  return call("chat.postMessage", { channel, thread_ts: threadTs, text: text || "Result", blocks, unfurl_links: false });
}

/** A message only one person sees (for example why their click was refused). */
export async function postEphemeral(channel, user, threadTs, text) {
  if (!channel || !user) return;
  await call("chat.postEphemeral", { channel, user, thread_ts: threadTs, text });
}

export async function postText(channel, threadTs, text) {
  if (!channel) return null;
  const j = await call("chat.postMessage", { channel, thread_ts: threadTs, text, unfurl_links: false });
  return j.ok ? j.ts : null;
}

export async function updateText(channel, ts, text) {
  if (!channel || !ts) return;
  await call("chat.update", { channel, ts, text });
}

export async function react(channel, ts, name, remove = false) {
  if (!channel || !ts) return;
  await call(remove ? "reactions.remove" : "reactions.add", { channel, timestamp: ts, name });
}

export async function threadHistory(channel, threadTs, limit = 40) {
  if (!channel || !threadTs) return [];
  const j = await call("conversations.replies", { channel, ts: threadTs, limit });
  return j.ok ? j.messages || [] : [];
}

/** A file Slack itself stores. A linked file (Google Drive, Box, a "remote file" of another app) is not: its address is that service's. */
export const hostedBySlack = (f) => !f?.is_external && f?.mode !== "external" && !f?.external_type && slackFileUrl(f?.url_private_download || f?.url_private) !== null;

// The bot token goes to files.slack.com and to no other host. A redirect is followed by hand, without the
// token, and only to Slack's own file hosts.
const TOKEN_HOST = "files.slack.com";
const FILE_HOSTS = /^(?:[a-z0-9-]+\.)*(?:slack\.com|slack-files\.com|slack-edge\.com)$/;
function slackFileUrl(raw, first = true) {
  let u;
  try { u = new URL(String(raw || "")); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return null;
  const host = u.hostname.toLowerCase();
  if (first ? host !== TOKEN_HOST : !FILE_HOSTS.test(host)) return null;
  return u;
}

export async function downloadFile(f, maxBytes = 25 * 1024 * 1024) {
  if (!BOT()) return null;
  let u = slackFileUrl(f.url_private_download || f.url_private);
  for (let hop = 0; u && hop < 4; hop++) {
    const r = await fetch(u, { redirect: "manual", headers: u.hostname.toLowerCase() === TOKEN_HOST ? { authorization: `Bearer ${BOT()}` } : {} });
    if (r.status >= 300 && r.status < 400) {
      u = slackFileUrl(new URL(r.headers.get("location") || "", u).href, false);
      continue;
    }
    if (!r.ok || !r.body) return null;
    // stop at the limit whatever size Slack declared
    const chunks = [];
    let n = 0;
    for await (const c of r.body) {
      n += c.length;
      if (n > maxBytes) return null;
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }
  return null;
}

export async function uploadFile(channel, threadTs, name, buf) {
  if (!channel) return false;
  const a = await call("files.getUploadURLExternal", { filename: name, length: buf.length });
  if (!a.ok) return false;
  const up = await fetch(a.upload_url, { method: "POST", body: buf });
  if (!up.ok) return false;
  const c = await call("files.completeUploadExternal", { files: [{ id: a.file_id, title: name }], channel_id: channel, thread_ts: threadTs });
  return c.ok;
}

/**
 * Socket Mode: no public URL for Slack. onEvent(payload) gets each events_api payload;
 * onAction(payload) gets each interactive payload (a button click).
 */
let socketUp = false;
export const socketConnected = () => socketUp;

/** Returns a function that stops this connection (it does not reconnect after that). */
export function startSocketMode(onEvent, log = console.log, onAction = null) {
  const appToken = APP();
  if (!appToken) return false;
  let stopped = false;
  let ws = null;
  const connect = async () => {
    if (stopped) return;
    try {
      const j = await call("apps.connections.open", {}, appToken);
      if (!j.ok) throw new Error(j.error);
      if (stopped) return;
      ws = new WebSocket(j.url);
      ws.onmessage = (e) => {
        let m;
        try {
          m = JSON.parse(typeof e.data === "string" ? e.data : Buffer.from(e.data).toString());
        } catch {
          return;
        }
        if (m.envelope_id) ws.send(JSON.stringify({ envelope_id: m.envelope_id }));
        if (m.type === "events_api") Promise.resolve(onEvent(m.payload)).catch((err) => log("event error", err));
        if (m.type === "interactive" && onAction) Promise.resolve(onAction(m.payload)).catch((err) => log("action error", err));
        if (m.type === "disconnect") ws.close();
      };
      ws.onopen = () => {
        socketUp = true;
        log("slack socket mode connected");
      };
      ws.onclose = () => {
        socketUp = false;
        setTimeout(connect, 2000);
      };
      ws.onerror = () => {};
    } catch (e) {
      log("socket mode connect failed:", e.message);
      setTimeout(connect, 10_000);
    }
  };
  connect();
  return () => {
    stopped = true;
    socketUp = false;
    try {
      ws?.close();
    } catch {}
  };
}
