// AI bot activity from server logs. Two ways in:
//   upload  — the page reads a log file in the browser and posts it in pieces (POST /api/brands/:id/logs)
//   drain   — a log drain / Logpush job posts lines to /ingest/<token> (the brand's ingest token)
// Formats: combined / common log format (nginx, Apache), JSON lines (Vercel, Cloudflare Logpush,
// Fastly, Netlify) and CSV with a header row. Only bot lines are kept, rolled up per day x bot x path x status.
import { randomBytes } from "node:crypto";
import { pool, q, one } from "./db.mjs";
import { BOTS } from "./site.mjs";

// Order matters: the more specific names first (Claude-SearchBot before ClaudeBot, ChatGPT-User before GPT).
const MATCH = [...BOTS.filter((b) => b.ua).map((b) => b.id), "Google-CloudVertexBot", "GoogleOther", "YouBot", "MistralAI-User", "Bytespider", "cohere-ai", "Diffbot", "PetalBot", "YandexBot", "Baiduspider"]
  .sort((a, b) => b.length - a.length);
export function botOf(ua) {
  const s = String(ua || "").toLowerCase();
  if (!s) return null;
  for (const id of MATCH) if (s.includes(id.toLowerCase())) return id;
  return null;
}

const COMBINED = /^(\S+) \S+ \S+ \[([^\]]+)\] "(?:[A-Z]+) (\S+)[^"]*" (\d{3}) \S+(?: "[^"]*" "([^"]*)")?/;
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
function clfDate(s) {
  const m = String(s).match(/^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})/);
  return m ? new Date(Date.UTC(+m[3], MONTHS[m[2]], +m[1], +m[4], +m[5], +m[6])) : null;
}
const pick = (o, keys) => { for (const k of keys) { const v = k.split(".").reduce((x, p) => (x == null ? x : x[p]), o); if (v != null && v !== "") return v; } return null; };
function toDate(v) {
  if (v == null) return null;
  // Numbers, and numbers in strings (CSV): ns, ms or s since 1970.
  if (typeof v === "string" && /^\d{9,}$/.test(v.trim())) v = Number(v.trim());
  if (typeof v === "number") return new Date(v > 1e15 ? v / 1e6 : v > 1e12 ? v : v * 1000);
  const d = new Date(v);
  return isNaN(d) ? clfDate(v) : d;
}
const cleanPath = (p) => { try { const u = new URL(String(p || "/"), "http://x"); return (u.pathname || "/").slice(0, 300); } catch { return String(p || "/").split("?")[0].slice(0, 300); } };

// One line → { day, bot, path, status } or null (not a bot, or unreadable).
export function parseLine(line, csvHead = null) {
  const s = String(line || "").trim();
  if (!s) return null;
  let ua, path, status, at;
  if (s.startsWith("{")) {
    let o; try { o = JSON.parse(s); } catch { return null; }
    ua = pick(o, ["ClientRequestUserAgent", "userAgent", "user_agent", "http_user_agent", "request.userAgent", "proxy.userAgent", "headers.user-agent", "request.headers.user-agent", "ua"]);
    if (Array.isArray(ua)) ua = ua[0];
    path = pick(o, ["ClientRequestPath", "ClientRequestURI", "path", "request.path", "proxy.path", "url", "request_uri", "uri", "request.url"]);
    status = Number(pick(o, ["EdgeResponseStatus", "OriginResponseStatus", "status", "statusCode", "proxy.statusCode", "response.status", "status_code"]) || 0);
    at = toDate(pick(o, ["EdgeStartTimestamp", "timestamp", "time", "date", "@timestamp", "ts"]));
  } else if (csvHead) {
    const cols = s.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"'));
    const get = (...names) => { for (const n of names) { const i = csvHead.indexOf(n); if (i >= 0 && cols[i]) return cols[i]; } return null; };
    ua = get("user_agent", "useragent", "user-agent", "clientrequestuseragent", "ua");
    path = get("path", "url", "request_path", "clientrequestpath", "uri", "request");
    status = Number(get("status", "status_code", "edgeresponsestatus", "response_status") || 0);
    at = toDate(get("timestamp", "time", "date", "edgestarttimestamp", "datetime"));
  } else {
    const m = s.match(COMBINED);
    if (!m) return null;
    at = clfDate(m[2]); path = m[3]; status = Number(m[4]); ua = m[5] || "";
  }
  const bot = botOf(ua);
  if (!bot) return null;
  return { day: (at && !isNaN(at) ? at : new Date()).toISOString().slice(0, 10), bot, path: cleanPath(path), status: Number(status) || 0 };
}

// Lines → rollups saved. Returns { lines, bots }.
export async function ingest(brandId, text) {
  const lines = String(text || "").split(/\r?\n/);
  let csvHead = null;
  if (lines[0] && !lines[0].trim().startsWith("{") && !COMBINED.test(lines[0]) && /,/.test(lines[0]) && /agent|ua|path|url/i.test(lines[0])) {
    csvHead = lines.shift().split(",").map((h) => h.trim().replace(/^"|"$/g, "").toLowerCase());
  }
  const roll = new Map();
  let read = 0;
  for (const l of lines) {
    const r = parseLine(l, csvHead);
    if (!r) continue;
    read++;
    const k = `${r.day}\t${r.bot}\t${r.path}\t${r.status}`;
    roll.set(k, (roll.get(k) || 0) + 1);
  }
  const rows = [...roll.entries()];
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const vals = [], params = [brandId];
    for (const [k, hits] of chunk) { const [day, bot, path, status] = k.split("\t"); params.push(day, bot, path, Number(status), hits); const n = params.length; vals.push(`($1, $${n - 4}::date, $${n - 3}, $${n - 2}, $${n - 1}::int, $${n}::int)`); }
    await pool.query(`INSERT INTO bot_hits (brand_id, day, bot, path, status, hits) VALUES ${vals.join(",")}
      ON CONFLICT (brand_id, day, bot, path, status) DO UPDATE SET hits = bot_hits.hits + EXCLUDED.hits`, params);
  }
  return { lines: lines.length, bots: read, rollups: rows.length };
}

export async function ingestToken(brandId, rotate = false) {
  const b = await one("SELECT ingest_token FROM brands WHERE id = $1", [brandId]);
  if (b && b.ingest_token && !rotate) return b.ingest_token;
  const t = "ing_" + randomBytes(24).toString("hex");
  await pool.query("UPDATE brands SET ingest_token = $2 WHERE id = $1", [brandId, t]);
  return t;
}
export const brandByIngest = (token) => (/^ing_[0-9a-f]{48}$/.test(String(token)) ? one("SELECT id FROM brands WHERE ingest_token = $1", [token]) : null);

const USE = Object.fromEntries(BOTS.map((b) => [b.id, b]));
export async function botReport(b, { days = 30 } = {}) {
  const d = Math.max(1, Math.min(Number(days) || 30, 365));
  const [byBot, byDay, paths, errors, total] = await Promise.all([
    q(`SELECT bot, sum(hits)::int AS hits, count(DISTINCT path)::int AS paths, sum(hits) FILTER (WHERE status >= 400)::int AS errors, max(day)::text AS last FROM bot_hits WHERE brand_id = $1 AND day > current_date - $2::int GROUP BY bot ORDER BY 2 DESC`, [b.id, d]),
    q(`SELECT day::text AS day, bot, sum(hits)::int AS hits FROM bot_hits WHERE brand_id = $1 AND day > current_date - $2::int GROUP BY 1, 2 ORDER BY 1`, [b.id, d]),
    q(`SELECT path, sum(hits)::int AS hits, array_agg(DISTINCT bot) AS bots, sum(hits) FILTER (WHERE bot IN ('ChatGPT-User','Claude-User','Perplexity-User','DuckAssistBot','MistralAI-User'))::int AS live FROM bot_hits WHERE brand_id = $1 AND day > current_date - $2::int GROUP BY path ORDER BY 2 DESC LIMIT 300`, [b.id, d]),
    q(`SELECT path, status, sum(hits)::int AS hits, array_agg(DISTINCT bot) AS bots FROM bot_hits WHERE brand_id = $1 AND day > current_date - $2::int AND status >= 400 GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 200`, [b.id, d]),
    one(`SELECT coalesce(sum(hits),0)::int AS hits, min(day)::text AS first, max(day)::text AS last FROM bot_hits WHERE brand_id = $1`, [b.id]),
  ]);
  // Sitemap pages no AI bot fetched in the window (from the latest site check).
  const sc = await one("SELECT data FROM site_checks WHERE brand_id = $1 ORDER BY id DESC LIMIT 1", [b.id]);
  // Every path a bot fetched in the window (not only the busiest ones shown in the table).
  const fetched = new Set((await q(`SELECT DISTINCT path FROM bot_hits WHERE brand_id = $1 AND day > current_date - $2::int`, [b.id, d])).map((p) => p.path.replace(/\/$/, "") || "/"));
  const never = sc && total.hits ? (sc.data.index || []).filter((r) => r.status === 200).map((r) => { try { return new URL(r.url).pathname.replace(/\/$/, "") || "/"; } catch { return null; } }).filter((p) => p && !fetched.has(p)).slice(0, 200) : [];
  return {
    days: d, total, never,
    bots: byBot.map((x) => ({ ...x, owner: USE[x.bot] ? USE[x.bot].owner : "", use: USE[x.bot] ? USE[x.bot].use : "other" })),
    byDay, paths, errors,
  };
}
