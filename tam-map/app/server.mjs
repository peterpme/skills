// TAM Map: UI + JSON API + job worker. Cloud: the Graphed project's web service. The UI and /api sit
// behind the Graphed login; two paths are public and bring their own auth:
//   /v1/*                read-only team API, `Authorization: Bearer tam_…` (keys made in Settings)
//   /api/inbound/<token> write-only webhook for inbound signals (visitor ID, forms, demo requests)
// Local: `node server.mjs` → http://localhost:4360 (embedded PGlite).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as db from "./lib/db.mjs";
import * as runner from "./lib/runner.mjs";
import * as views from "./lib/views.mjs";
import { publicSources, estimate } from "./lib/sources.mjs";
import { inbound, rescoreAll, rescoreAccount } from "./lib/signals.mjs";
import { SIGNAL_TYPES } from "./lib/score.mjs";
import * as outbound from "./lib/outbound.mjs";
import { TIMEZONE, DAILY_LABEL } from "./lib/tz.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4360;
const fail = (code, msg) => Object.assign(new Error(msg), { code });
await db.open();
if (!process.env.NO_WORKER) runner.startWorker();

const routes = [];
const on = (method, pattern, fn) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`), fn });
const slugify = (s) => String(s || "tam").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\.[a-z]+(\/.*)?$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "tam";
async function need(slug) { const w = await db.workspace(slug); if (!w) throw fail(404, `No workspace ${slug}`); return w; }
const job = async (ws, kind, payload = {}) => ({ job: await runner.enqueue({ ws_id: ws.id, kind, payload }) });
const pick = (b, keys) => Object.fromEntries(keys.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
const wsOut = (w) => ({ ...w, inbound_token: undefined, inbound_path: `/api/inbound/${w.inbound_token}` });

// ---------- UI API (behind Graphed login) ----------
on("GET", "/api/meta", async () => ({ sources: publicSources(), signalTypes: SIGNAL_TYPES, collectors: runner.COLLECTORS, testSize: runner.TEST_SIZE, defaultBudget: runner.DEFAULT_BUDGET, timezone: TIMEZONE, daily: DAILY_LABEL }));
on("GET", "/api/workspaces", () => db.all(`SELECT id, slug, name, website, created_at, (SELECT COUNT(*)::int FROM accounts a WHERE a.ws_id = w.id) AS accounts FROM workspaces w ORDER BY id`));
on("POST", "/api/workspaces", async (b) => {
  if (!b.website && !b.notes) throw fail(400, "Give a website or describe the business.");
  let slug = slugify(b.name || b.website || b.notes);
  while (await db.workspace(slug)) slug = `${slug}-2`;
  const id = await db.insert("workspaces", { slug, name: b.name || b.website || slug, website: b.website || "", icp: { notes: b.notes || "" },
    settings: { daily: false, dailyBudget: 200, refreshTiers: ["A", "B"], refreshDays: 7, halfLifeDays: 30, investors: [], champions: [], weights: {} }, inbound_token: crypto.randomBytes(18).toString("base64url") });
  await runner.enqueue({ ws_id: id, kind: "setup", payload: { notes: b.notes || "" } });
  return { slug };
});
on("GET", "/api/w/:slug", async (_, q, m) => {
  const w = await need(m.slug);
  const jobs = await db.all(`SELECT * FROM jobs WHERE ws_id = ? ORDER BY id DESC LIMIT 20`, w.id);
  const segments = await db.all(`SELECT * FROM segments WHERE ws_id = ? ORDER BY id`, w.id);
  return { workspace: wsOut(w), jobs, segments: segments.map((s) => ({ ...s, est: estimate(s.source, s.inputs) })), credits: await db.spent(`ws_id = ?`, w.id) };
});
on("PUT", "/api/w/:slug", async (b, q, m) => {
  const w = await need(m.slug);
  const patch = pick(b, ["name", "website", "icp", "settings"]);
  await db.update("workspaces", w.id, patch);
  if (patch.icp || patch.settings) await rescoreAll(await db.workspace(w.id));
  return wsOut(await db.workspace(w.id));
});
on("POST", "/api/w/:slug/setup", async (b, q, m) => job(await need(m.slug), "setup", { notes: b.notes || "", reset: !!b.reset }));
on("POST", "/api/w/:slug/inbound-token", async (b, q, m) => { const w = await need(m.slug); await db.update("workspaces", w.id, { inbound_token: crypto.randomBytes(18).toString("base64url") }); return wsOut(await db.workspace(w.id)); });
on("GET", "/api/w/:slug/overview", async (_, q, m) => views.overview(await need(m.slug)));
on("GET", "/api/w/:slug/accounts", async (_, q, m) => views.listAccounts(await need(m.slug), Object.fromEntries(q)));
on("GET", "/api/w/:slug/accounts.csv", async (_, q, m) => { const w = await need(m.slug); return { __raw: await views.accountsCsv(w, Object.fromEntries(q)), type: "text/csv", file: `${w.slug}-tam.csv` }; });
on("GET", "/api/w/:slug/buyers.csv", async (_, q, m) => { const w = await need(m.slug); return { __raw: await views.buyersCsv(w, Object.fromEntries(q)), type: "text/csv", file: `${w.slug}-buyers.csv` }; });
on("GET", "/api/w/:slug/accounts/:id", async (_, q, m) => { const r = await views.accountDetail(await need(m.slug), m.id); if (!r) throw fail(404, "No such account"); return r; });
on("PUT", "/api/w/:slug/accounts/:id", async (b, q, m) => {
  const w = await need(m.slug);
  const a = await db.one(`SELECT * FROM accounts WHERE id = ? AND ws_id = ?`, Number(m.id), w.id);
  if (!a) throw fail(404, "No such account");
  const patch = {};
  if (b.status) patch.status = String(b.status).toUpperCase();
  if (b.company) patch.company = { ...a.company, ...b.company };
  await db.update("accounts", a.id, patch);
  await rescoreAccount(w, a.id);
  return views.accountDetail(w, a.id);
});
on("DELETE", "/api/w/:slug/accounts/:id", async (b, q, m) => { const w = await need(m.slug); await db.run(`DELETE FROM accounts WHERE id = ? AND ws_id = ?`, Number(m.id), w.id); return { ok: true }; });
on("GET", "/api/w/:slug/signals", async (_, q, m) => views.listSignals(await need(m.slug), Object.fromEntries(q)));
on("GET", "/api/w/:slug/spend", async (_, q, m) => {
  const w = await need(m.slug);
  return { byWhat: await db.all(`SELECT what, ROUND(SUM(credits)::numeric, 2)::float8 AS credits, COUNT(*)::int AS calls FROM ledger WHERE ws_id = ? GROUP BY 1 ORDER BY 2 DESC`, w.id),
    byDay: await db.all(`SELECT to_char(at, 'YYYY-MM-DD') AS day, ROUND(SUM(credits)::numeric, 2)::float8 AS credits FROM ledger WHERE ws_id = ? AND at > now() - interval '60 days' GROUP BY 1 ORDER BY 1`, w.id) };
});
on("POST", "/api/w/:slug/segments", async (b, q, m) => {
  const w = await need(m.slug);
  if (!b.source) throw fail(400, "Pick a source.");
  const id = await db.insert("segments", { ws_id: w.id, name: b.name || b.source, source: b.source, inputs: b.inputs || {}, status: "new" });
  return db.one(`SELECT * FROM segments WHERE id = ?`, id);
});
on("PUT", "/api/segments/:id", async (b, q, m) => { await db.update("segments", Number(m.id), pick(b, ["name", "inputs"])); return db.one(`SELECT * FROM segments WHERE id = ?`, Number(m.id)); });
on("DELETE", "/api/segments/:id", async (b, q, m) => { await db.run(`DELETE FROM segments WHERE id = ? AND status <> 'running'`, Number(m.id)); return { ok: true }; });
on("POST", "/api/segments/:id/run", async (b, q, m) => {
  const s = await db.one(`SELECT * FROM segments WHERE id = ?`, Number(m.id));
  if (!s) throw fail(404, "No such segment");
  return job({ id: s.ws_id }, "segment", { segment_id: s.id, mode: b.mode === "all" ? "all" : "test", budget: Number(b.budget) || undefined });
});
// enrich | signals | fit | rescore. Body: { ids?, tiers?, segment?, limit?, types?, budget?, force?, all? }
on("POST", "/api/w/:slug/run/:kind", async (b, q, m) => {
  if (!["enrich", "signals", "fit", "rescore"].includes(m.kind)) throw fail(400, "Unknown job kind");
  return job(await need(m.slug), m.kind, pick(b, ["ids", "tiers", "segment", "limit", "types", "budget", "force", "all"]));
});
// ---------- outbound: today's list, touches, offers, warm intros ----------
on("GET", "/api/w/:slug/today", async (_, q, m) => outbound.todayView(await need(m.slug)));
on("POST", "/api/w/:slug/today", async (b, q, m) => job(await need(m.slug), "today", { limit: Number(b.limit) || undefined, budget: Number(b.budget) || 40, day: outbound.todayLocal() }));
on("GET", "/api/w/:slug/today.csv", async (_, q, m) => { const w = await need(m.slug); return { __raw: await outbound.draftsCsv(w, { status: q.get("status") || "approved" }), type: "text/csv", file: `${w.slug}-drafts-${outbound.todayLocal()}.csv` }; });
on("PUT", "/api/w/:slug/outbound", async (b, q, m) => {
  const w = await need(m.slug);
  const cur = outbound.settingsOf(w), n = (v, lo, hi, d) => Math.max(lo, Math.min(hi, Number(v) || d));
  const next = { ...cur, ...pick(b, ["cta", "auto"]), cooldownDays: n(b.cooldownDays ?? cur.cooldownDays, 7, 365, 45), monthlyCapPct: n(b.monthlyCapPct ?? cur.monthlyCapPct, 1, 100, 10), todaySize: n(b.todaySize ?? cur.todaySize, 1, 200, 25) };
  for (const k of ["tiers", "personTiers"]) if (Array.isArray(b[k])) next[k] = b[k].filter((t) => ["A", "B", "C", "D"].includes(t));
  next.auto = !!next.auto;
  await db.update("workspaces", w.id, { settings: { ...(w.settings || {}), outbound: next } });
  return outbound.settingsOf(await db.workspace(w.id));
});
on("PUT", "/api/drafts/:id", async (b, q, m) => {
  const d = await db.one(`SELECT * FROM drafts WHERE id = ?`, Number(m.id));
  if (!d) throw fail(404, "No such draft");
  const patch = pick(b, ["subject", "body", "intro"]);
  if (b.status) { if (!["draft", "approved", "skipped"].includes(b.status)) throw fail(400, "status: draft, approved or skipped"); patch.status = b.status; }
  await db.update("drafts", d.id, patch);
  return db.one(`SELECT * FROM drafts WHERE id = ?`, d.id);
});
on("POST", "/api/drafts/:id/touch", async (b, q, m) => {
  const d = await db.one(`SELECT ws_id FROM drafts WHERE id = ?`, Number(m.id));
  if (!d) throw fail(404, "No such draft");
  return outbound.logTouch(await db.workspace(d.ws_id), { draft_id: Number(m.id), outcome: b.outcome, note: b.note, channel: b.channel });
});
on("GET", "/api/w/:slug/offers", async (_, q, m) => outbound.offersWithStats(await need(m.slug)));
on("POST", "/api/w/:slug/offers", async (b, q, m) => {
  const w = await need(m.slug);
  if (!String(b.line || "").trim()) throw fail(400, "Give the offer line.");
  await db.insert("offers", { ws_id: w.id, name: String(b.name || b.line).trim().slice(0, 80), line: String(b.line).trim().slice(0, 400) });
  return outbound.offersWithStats(w);
});
on("PUT", "/api/offers/:id", async (b, q, m) => {
  const patch = pick(b, ["name", "line", "status"]);
  if (patch.status && !["testing", "winner", "killed"].includes(patch.status)) throw fail(400, "status: testing, winner or killed");
  await db.update("offers", Number(m.id), patch);
  return db.one(`SELECT * FROM offers WHERE id = ?`, Number(m.id));
});
on("GET", "/api/w/:slug/connections", async (_, q, m) => outbound.listConnections(await need(m.slug), { limit: q.get("limit") }));
on("POST", "/api/w/:slug/connections", async (b, q, m) => outbound.importConnections(await need(m.slug), b.owner, b.csv));
on("DELETE", "/api/w/:slug/connections", async (b, q, m) => {
  const w = await need(m.slug), owner = q.get("owner") || "";
  const r = await db.run(`DELETE FROM connections WHERE ws_id = ? AND owner = ?`, w.id, owner);
  const gone = await db.run(`DELETE FROM signals WHERE ws_id = ? AND type = 'warm_path' AND data->>'owner' = ? RETURNING account_id`, w.id, owner);
  for (const id of new Set(gone.rows.map((x) => x.account_id))) await rescoreAccount(w, id);
  return { deleted: r.changes };
});

on("GET", "/api/jobs/:id", async (_, q, m) => db.one(`SELECT * FROM jobs WHERE id = ?`, Number(m.id)));
on("GET", "/api/keys", () => db.all(`SELECT id, name, hint, created_at, last_used, revoked_at FROM api_keys ORDER BY id DESC`));
on("POST", "/api/keys", async (b) => ({ key: await db.createKey(b.name) }));
on("DELETE", "/api/keys/:id", async (b, q, m) => { await db.run(`UPDATE api_keys SET revoked_at = now() WHERE id = ?`, Number(m.id)); return { ok: true }; });

// ---------- inbound webhook (public, token in path) ----------
on("POST", "/api/inbound/:token", async (b, q, m) => {
  const w = await db.one(`SELECT * FROM workspaces WHERE inbound_token = ?`, m.token);
  if (!w || !m.token) throw fail(404, "Unknown inbound token");
  const events = Array.isArray(b) ? b : Array.isArray(b.events) ? b.events : [b];
  const out = [];
  for (const e of events.slice(0, 500)) {
    const isTouch = ["email_sent", "touch"].includes(e.type) || (e.type === "email_reply" && e.outcome);
    out.push(isTouch ? await outbound.touchFromWebhook(w, e) : await inbound(w, e));
  }
  return { ok: true, results: out };
});

// ---------- read-only team API (public, Bearer key) ----------
const V1 = [];
const v1 = (pattern, fn) => V1.push({ re: new RegExp(`^${pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`), fn });
v1("/v1", () => ({
  name: "TAM Map read-only API", auth: "Authorization: Bearer tam_…", methods: "GET only",
  endpoints: {
    "/v1/workspaces": "list workspaces",
    "/v1/workspaces/:slug/overview": "totals, tiers, map bubbles, segment × tier matrix, industries, signal timeline",
    "/v1/workspaces/:slug/accounts": "ranked accounts. Query: tier=A,B heat=Hot,Warm status segment state city industry q quadrant signal=hiring,funding sort=priority|heat|fit|name|movers|recent limit≤5000 offset",
    "/v1/workspaces/:slug/accounts/:id": "one account: firmographics, fit + heat reasons, signals, buyers, custom fields with citations",
    "/v1/workspaces/:slug/accounts.csv": "same filters as accounts, CSV",
    "/v1/workspaces/:slug/buyers.csv": "decision makers, best accounts first. Query: tier=A,B ok=1 (Million Verifier ok emails only)",
    "/v1/workspaces/:slug/signals": "signal feed. Query: type days tier limit≤2000",
    "/v1/workspaces/:slug/segments": "TAM segments",
    "/v1/workspaces/:slug/today": "today's outbound list: market cap stats + drafts (why today, sources, contact, subject, body, offer, motion)",
    "/v1/workspaces/:slug/offers": "offer tests with sends, interested replies, contacts per lead and verdict",
    "/v1/signal-types": "signal types and default weights",
  },
}));
v1("/v1/signal-types", () => SIGNAL_TYPES);
v1("/v1/workspaces", () => db.all(`SELECT slug, name, website, created_at FROM workspaces ORDER BY id`));
v1("/v1/workspaces/:slug/overview", async (q, m) => { const o = await views.overview(await need(m.slug)); delete o.signalTypes; return o; });
v1("/v1/workspaces/:slug/accounts", async (q, m) => views.listAccounts(await need(m.slug), Object.fromEntries(q)));
v1("/v1/workspaces/:slug/accounts.csv", async (q, m) => { const w = await need(m.slug); return { __raw: await views.accountsCsv(w, Object.fromEntries(q)), type: "text/csv", file: `${w.slug}-tam.csv` }; });
v1("/v1/workspaces/:slug/buyers.csv", async (q, m) => { const w = await need(m.slug); return { __raw: await views.buyersCsv(w, Object.fromEntries(q)), type: "text/csv", file: `${w.slug}-buyers.csv` }; });
v1("/v1/workspaces/:slug/accounts/:id", async (q, m) => { const r = await views.accountDetail(await need(m.slug), m.id); if (!r) throw fail(404, "No such account"); return r; });
v1("/v1/workspaces/:slug/signals", async (q, m) => views.listSignals(await need(m.slug), Object.fromEntries(q)));
v1("/v1/workspaces/:slug/today", async (q, m) => outbound.todayView(await need(m.slug)));
v1("/v1/workspaces/:slug/offers", async (q, m) => outbound.offersWithStats(await need(m.slug)));
v1("/v1/workspaces/:slug/segments", async (q, m) => db.all(`SELECT id, name, source, inputs, status, found, last_run FROM segments WHERE ws_id = ? ORDER BY id`, (await need(m.slug)).id));

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body ?? null) : body);
}
async function readBody(req) {
  let raw = "";
  for await (const ch of req) { raw += ch; if (raw.length > 25e6) throw fail(413, "Body too large"); }
  try { return raw ? JSON.parse(raw) : {}; } catch { throw fail(400, "Body must be JSON"); }
}
const out = (res, r) => (r?.__raw !== undefined
  ? (res.writeHead(200, { "content-type": r.type, "content-disposition": `attachment; filename="${r.file}"` }), res.end(r.__raw))
  : send(res, 200, r));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (p === "/health") return send(res, 200, { ok: true });
    if (p === "/v1" || p.startsWith("/v1/")) {
      if (req.method !== "GET") return send(res, 405, { error: "Read-only API: GET only" });
      const key = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      if (!(await db.checkKey(key))) return send(res, 401, { error: "Missing or revoked API key. Send Authorization: Bearer tam_…" });
      const r = V1.find((x) => x.re.test(p.replace(/\/$/, "") || "/v1"));
      if (!r) return send(res, 404, { error: "Not found. GET /v1 lists the endpoints." });
      return out(res, await r.fn(url.searchParams, p.replace(/\/$/, "").match(r.re).groups || {}));
    }
    if (req.method === "GET" && !p.startsWith("/api/")) {
      const f = path.join(here, "public", p === "/" || !path.extname(p) ? "index.html" : path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
      if (!f.startsWith(path.join(here, "public")) || !fs.existsSync(f)) return send(res, 404, "not found", "text/plain");
      const type = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".css": "text/css" }[path.extname(f)] || "application/octet-stream";
      return send(res, 200, fs.readFileSync(f), type);
    }
    const r = routes.find((x) => x.method === req.method && x.re.test(p));
    if (!r) return send(res, 404, { error: "not found" });
    const body = req.method === "GET" ? {} : await readBody(req);
    return out(res, await r.fn(body, url.searchParams, p.match(r.re).groups || {}));
  } catch (e) {
    if (!(e.code >= 400 && e.code < 500)) console.error(req.method, p, e);
    send(res, e.code >= 400 && e.code < 600 ? e.code : 500, { error: String(e.message || e) });
  }
});
server.listen(PORT, () => console.log(`TAM Map on http://localhost:${PORT}`));
