// AI Search on Graphed Cloud (Profound-style): HTTP API + the UI (public/index.html) + the job worker.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { pool, q, one, migrate } from "./lib/db.mjs";
import { enqueue, startWorker, brand } from "./lib/jobs.mjs";
import { ENGINES } from "./lib/engines.mjs";
import { cleanDomain, isBranded } from "./lib/analyze.mjs";
import { overview, promptTable, citations, sentimentReport, opportunities } from "./lib/metrics.mjs";
import { sources, aiTraffic, searchConsole, joinPages, AI_SOURCES } from "./lib/warehouse.mjs";
import { mcpRoute, createToken, listTokens, revokeToken, TOOLS } from "./lib/mcp.mjs";
import { runEstimate, ENGINE_CREDITS, READ_CREDITS } from "./lib/budget.mjs";
import { dimensions, openQuestions, apiVsApp, changes, codeReport } from "./lib/metrics.mjs";
import { botReport, ingest, ingestToken, brandByIngest } from "./lib/logs.mjs";
import { BOTS } from "./lib/site.mjs";
import { shipTask } from "./lib/plan.mjs";
import { suggestTests, AGENT_MODELS } from "./lib/devtools.mjs";
import { qtypeOf, funnelOf } from "./lib/research.mjs";
import zlib from "node:zlib";
import { sendOutreach, publishTask } from "./lib/publish.mjs";
import { addConversion, conversionReport, snippet, trackToken, brandByTrack } from "./lib/conversions.mjs";

const PORT = Number(process.env.PORT || 3000);
const html = new URL("./public/index.html", import.meta.url);

const routes = [];
const route = (method, pattern, fn) => {
  const keys = [];
  const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return "([^/]+)"; }) + "$");
  routes.push({ method, re, keys, fn });
};
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = (msg) => { throw new HttpError(400, msg); };
async function body(req) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 5 * 1024 * 1024) throw new HttpError(413, "body too large"); chunks.push(c); }
  const s = Buffer.concat(chunks).toString("utf8");
  if (!s) return {};
  try { return JSON.parse(s); } catch { bad("body must be JSON"); }
}
const list = (v) => (Array.isArray(v) ? v : String(v || "").split(/[\n,]+/)).map((s) => String(s).trim()).filter(Boolean);
const opts = (url) => ({ days: Number(url.searchParams.get("days") || 7), engine: url.searchParams.get("engine") || null, topic: url.searchParams.get("topic") || null });
// Competitors arrive as [{name, domain}] or lines like "Name, domain.com" / "domain.com".
function comps(v) {
  if (Array.isArray(v) && v.length && typeof v[0] === "object") return v.filter((c) => c.name || c.domain).slice(0, 10).map((c) => ({ name: String(c.name || cleanDomain(c.domain)).slice(0, 80), domain: cleanDomain(c.domain || ""), aliases: list(c.aliases || []) }));
  return String(Array.isArray(v) ? v.join("\n") : v || "").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 10).map((l) => {
    const parts = l.split(/\s*[,|]\s*/).filter(Boolean);
    const dom = parts.find((x) => /\.[a-z]{2,}$/i.test(x)) || "";
    const name = parts.find((x) => x !== dom) || cleanDomain(dom).split(".")[0];
    return { name: name.slice(0, 80), domain: cleanDomain(dom), aliases: parts.filter((x) => x !== dom && x !== name) };
  });
}

// Devtool settings: packages "npm:name" / "pypi:name" per line, docs URL, deprecated "pattern => fix" per line.
function devtoolOf(x, old = {}) {
  const pk = x.packages != null ? (Array.isArray(x.packages) ? x.packages : String(x.packages).split(/[\n,]+/)).map((l) => (typeof l === "object" ? l : (() => { const t = String(l).trim(); if (!t) return null; const m = t.match(/^(npm|pypi)\s*:\s*(.+)$/i); return { registry: m ? m[1].toLowerCase() : "npm", name: (m ? m[2] : t).trim() }; })())).filter((p) => p && p.name).slice(0, 10) : old.packages || [];
  const keep = Object.fromEntries((old.packages || []).map((p) => [`${p.registry}:${p.name}`, p]));
  const dep = x.deprecated != null ? (Array.isArray(x.deprecated) ? x.deprecated : String(x.deprecated).split("\n")).map((l) => (typeof l === "object" ? l : (() => { const [pattern, fix = ""] = String(l).split("=>").map((s) => s.trim()); return pattern ? { pattern, fix } : null; })())).filter(Boolean).slice(0, 30) : old.deprecated || [];
  for (const d of dep) { try { new RegExp(d.pattern); } catch { bad(`not a valid pattern: ${d.pattern}`); } }
  return { ...old, packages: pk.map((p) => ({ ...(keep[`${p.registry}:${p.name}`] || {}), ...p })), docs_url: x.docs_url != null ? String(x.docs_url).slice(0, 300) : old.docs_url || "", deprecated: dep, auto_test: x.auto_test != null ? !!x.auto_test : !!old.auto_test, watch: x.watch != null ? !!x.watch : !!old.watch };
}

const httpsUrl = (v, what) => { const s = String(v || "").trim(); if (!s) return ""; if (!/^https:\/\/[^\s]+$/.test(s)) bad(`${what} must be an https:// URL`); return s.slice(0, 500); };
function publishOf(x, old = {}) {
  const g = x.github || old.github || {};
  const repo = String(g.repo || "").trim();
  if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) bad("GitHub repo must look like owner/name");
  return { webhook: x.webhook !== undefined ? httpsUrl(x.webhook, "Publish webhook") : old.webhook || "", github: { repo, branch: String(g.branch || "main").trim().slice(0, 100), dir: String(g.dir || "ai-search-fixes").trim().replace(/\.\./g, "").slice(0, 120) },
    instantly_campaign: x.instantly_campaign !== undefined ? String(x.instantly_campaign || "").trim().slice(0, 80) : old.instantly_campaign || "" };
}
function alertsOf(x, old = {}) {
  const slack = x.slack !== undefined ? httpsUrl(x.slack, "Slack webhook") : old.slack || "";
  if (slack && !/^https:\/\/hooks\.slack\.com\//.test(slack)) bad("Slack webhook must start with https://hooks.slack.com/");
  return { on: x.on !== undefined ? !!x.on : !!old.on, slack, webhook: x.webhook !== undefined ? httpsUrl(x.webhook, "Alert webhook") : old.webhook || "", rerun: x.rerun !== undefined ? !!x.rerun : !!old.rerun };
}

route("GET", "/health", async () => ({ ok: true }));
route("GET", "/api/meta", async () => ({ engines: ENGINES.map(({ id, name, via, group }) => ({ id, name, via, group, credits: ENGINE_CREDITS[id] })), readCredits: READ_CREDITS, assistants: AI_SOURCES.map(({ id, name }) => ({ id, name })), bots: BOTS.map(({ id, owner, use }) => ({ id, owner, use })), agentModels: Object.entries(AGENT_MODELS).map(([id, m]) => ({ id, name: m.name })) }));
route("GET", "/api/brands/:id/estimate", async ({ id }, _, url) => runEstimate(await brand(Number(id)), url.searchParams.get("prompts") ? Number(url.searchParams.get("prompts")) : null));

// ---------- agent access (MCP tokens) ----------
route("GET", "/api/tokens", async () => ({ tokens: await listTokens(), tools: TOOLS.map((t) => ({ name: t.name, description: t.description })) }));
route("POST", "/api/tokens", async (_, b) => createToken(b.name));
route("DELETE", "/api/tokens/:id", async ({ id }) => { await revokeToken(Number(id)); return { ok: true }; });

// ---------- brands ----------
route("GET", "/api/brands", async () => q(`SELECT b.*,
  (SELECT count(*)::int FROM prompts p WHERE p.brand_id = b.id AND p.active) AS prompts,
  (SELECT max(day)::text FROM answers a WHERE a.brand_id = b.id) AS last_day
  FROM brands b ORDER BY b.name`));
route("POST", "/api/brands", async (_, b) => {
  const domain = cleanDomain(b.domain);
  if (!domain.includes(".")) bad("enter a domain, like example.com");
  const name = String(b.name || domain.split(".")[0].replace(/^./, (c) => c.toUpperCase())).slice(0, 120);
  const r = await one(`INSERT INTO brands (name, domain, competitors, country) VALUES ($1,$2,$3,$4) RETURNING *`, [name, domain, JSON.stringify(comps(b.competitors)), String(b.country || "US").toUpperCase().slice(0, 2)]);
  const job = await enqueue("setup", { topics: list(b.topics), prompts: Number(b.prompts) || 25 }, r.id);
  return { ...r, setupJob: job.id };
});
route("GET", "/api/brands/:id", async ({ id }) => brand(Number(id)));
route("PATCH", "/api/brands/:id", async ({ id }, x) => {
  const b = await brand(Number(id));
  const f = {
    name: x.name != null ? String(x.name).slice(0, 120) : b.name,
    aliases: x.aliases != null ? list(x.aliases).slice(0, 10) : b.aliases,
    about: x.about != null ? String(x.about).slice(0, 2000) : b.about,
    facts: x.facts != null ? String(x.facts).slice(0, 6000) : b.facts,
    competitors: x.competitors != null ? comps(x.competitors) : b.competitors,
    engines: x.engines != null ? list(x.engines).filter((e) => ENGINES.some((g) => g.id === e)) : b.engines,
    country: x.country != null ? String(x.country).toUpperCase().slice(0, 2) : b.country,
    fanout: x.fanout != null ? !!x.fanout : b.fanout,
    schedule: x.schedule != null ? (["off", "daily", "weekly", "rotate"].includes(x.schedule) ? x.schedule : bad("schedule must be off, daily, weekly or rotate")) : (x.daily != null ? (x.daily ? "daily" : "off") : b.schedule),
    weekday: x.weekday != null ? Math.max(0, Math.min(6, Number(x.weekday) || 0)) : b.weekday,
    daily_cap: x.dailyCap != null ? Math.max(0, Math.min(100000, Math.round(Number(x.dailyCap) || 0))) : b.daily_cap,
    gsc: x.gsc !== undefined ? x.gsc : (b.gsc_schema ? { schema: b.gsc_schema, site: b.gsc_site } : null),
    ga4: x.ga4 !== undefined ? x.ga4 : (b.ga4_schema ? { schema: b.ga4_schema, property: b.ga4_property } : null),
    countries: x.countries != null ? list(x.countries).map((c) => c.toUpperCase().slice(0, 2)).filter((c) => /^[A-Z]{2}$/.test(c)).slice(0, 12) : b.countries,
    site_weekly: x.siteWeekly != null ? !!x.siteWeekly : b.site_weekly,
    site_rendered: x.siteRendered != null ? !!x.siteRendered : b.site_rendered,
    devtool: x.devtool != null ? devtoolOf(x.devtool, b.devtool) : b.devtool,
    deal_value: x.dealValue !== undefined ? (x.dealValue === "" || x.dealValue == null ? null : Math.max(0, Number(x.dealValue) || 0)) : b.deal_value,
    conv_rate: x.convRate !== undefined ? (x.convRate === "" || x.convRate == null ? null : Math.max(0, Math.min(1, Number(x.convRate) || 0))) : b.conv_rate,
    publish: x.publish != null ? publishOf(x.publish, b.publish) : b.publish,
    alerts: x.alerts != null ? alertsOf(x.alerts, b.alerts) : b.alerts,
    agent_env: x.agentEnv != null ? list(x.agentEnv).map((s) => s.toUpperCase()).filter((s) => /^[A-Z][A-Z0-9_]{1,60}$/.test(s) && !/^(GRAPHED_|DATABASE_URL$|PORT$|HOME$|PATH$)/.test(s)).slice(0, 10) : b.agent_env,
  };
  await pool.query("UPDATE brands SET countries = $2, site_weekly = $3, devtool = $4, deal_value = $5, conv_rate = $6, publish = $7, alerts = $8, agent_env = $9, site_rendered = $10 WHERE id = $1",
    [b.id, f.countries, f.site_weekly, JSON.stringify(f.devtool), f.deal_value, f.conv_rate, JSON.stringify(f.publish), JSON.stringify(f.alerts), f.agent_env, f.site_rendered]);
  return one(`UPDATE brands SET name=$2, aliases=$3, about=$4, facts=$5, competitors=$6, engines=$7, country=$8, fanout=$9, schedule=$10, daily=($10 <> 'off'), gsc_schema=$11, gsc_site=$12, ga4_schema=$13, ga4_property=$14, weekday=$15, daily_cap=$16 WHERE id=$1 RETURNING *`,
    [b.id, f.name, f.aliases, f.about, f.facts, JSON.stringify(f.competitors), f.engines, f.country, f.fanout, f.schedule, f.gsc && f.gsc.schema, f.gsc && f.gsc.site, f.ga4 && f.ga4.schema, f.ga4 && f.ga4.property, f.weekday, f.daily_cap]);
});
route("DELETE", "/api/brands/:id", async ({ id }) => { await pool.query("DELETE FROM brands WHERE id = $1", [id]); return { ok: true }; });

// ---------- reports ----------
route("GET", "/api/brands/:id/overview", async ({ id }, _, url) => overview(await brand(Number(id)), opts(url)));
route("GET", "/api/brands/:id/prompts", async ({ id }, _, url) => promptTable(await brand(Number(id)), opts(url)));
route("GET", "/api/brands/:id/citations", async ({ id }, _, url) => citations(await brand(Number(id)), opts(url)));
route("GET", "/api/brands/:id/sentiment", async ({ id }, _, url) => sentimentReport(await brand(Number(id)), { days: Number(url.searchParams.get("days") || 30) }));
route("GET", "/api/brands/:id/opportunities", async ({ id }, _, url) => {
  const b = await brand(Number(id));
  const [opps, briefs] = await Promise.all([opportunities(b, opts(url)), q("SELECT id, prompt_id, title, created_at FROM briefs WHERE brand_id = $1 ORDER BY id DESC", [b.id])]);
  return { opportunities: opps, briefs };
});
route("GET", "/api/briefs/:id", async ({ id }) => one("SELECT * FROM briefs WHERE id = $1", [Number(id)]));
route("GET", "/api/brands/:id/traffic", async ({ id }, _, url) => {
  const b = await brand(Number(id));
  const days = Number(url.searchParams.get("days") || 28);
  const [ga4, gsc, cites] = await Promise.all([
    aiTraffic(b, { days }).catch((e) => ({ connected: false, error: e.message })),
    searchConsole(b, { days }).catch((e) => ({ connected: false, error: e.message })),
    citations(b, { days: Math.min(days, 90) }),
  ]);
  const tracked = new Set((await q("SELECT lower(prompt) AS p FROM prompts WHERE brand_id = $1", [b.id])).map((r) => r.p));
  if (gsc.questions) for (const x of gsc.questions) x.tracked = tracked.has(x.query.toLowerCase());
  return { ga4, gsc, pages: joinPages(cites.yourPages, ga4, gsc).slice(0, 300) };
});

// ---------- prompts + answers ----------
route("POST", "/api/brands/:id/prompts", async ({ id }, x) => {
  const b = await brand(Number(id));
  let topicId = null;
  if (x.topic) topicId = (await one(`INSERT INTO topics (brand_id, name) VALUES ($1,$2) ON CONFLICT (brand_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [b.id, String(x.topic).slice(0, 80)])).id;
  let added = 0;
  if (Array.isArray(x.items)) {
    for (const it of x.items.slice(0, 200)) {
      let tid = topicId;
      if (it.topic) tid = (await one(`INSERT INTO topics (brand_id, name) VALUES ($1,$2) ON CONFLICT (brand_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [b.id, String(it.topic).slice(0, 80)])).id;
      const text = String(it.prompt || it.keyword || "").slice(0, 500), qt = qtypeOf(text);
      const r = await pool.query(`INSERT INTO prompts (brand_id, topic_id, prompt, intent, source, volume, cpc, kd, qtype, funnel, branded) VALUES ($1,$2,$3,$4,'keywords',$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
        [b.id, tid, text, String(it.intent || "").slice(0, 30), it.volume ?? null, it.cpc ?? null, it.kd ?? null, qt, funnelOf(qt), isBranded(b, text)]);
      added += r.rowCount || 0;
    }
    return { added };
  }
  for (const p of list(x.prompts)) {
    const qt = qtypeOf(p);
    const r = await pool.query(`INSERT INTO prompts (brand_id, topic_id, prompt, source, country, persona, audience, qtype, branded, funnel) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
      [b.id, topicId, p.slice(0, 500), x.source === "gsc" ? "gsc" : "manual", String(x.country || "").toUpperCase().slice(0, 2), String(x.persona || "").slice(0, 80), x.audience === "dev" ? "dev" : "", qt, x.branded != null ? !!x.branded : isBranded(b, p), funnelOf(qt)]);
    added += r.rowCount || 0;
  }
  return { added };
});
route("PATCH", "/api/prompts/:id", async ({ id }, x) => {
  const p = await one("SELECT * FROM prompts WHERE id = $1", [Number(id)]);
  if (!p) throw new HttpError(404, "prompt not found");
  let topicId = p.topic_id;
  if (x.topic !== undefined) topicId = x.topic ? (await one(`INSERT INTO topics (brand_id, name) VALUES ($1,$2) ON CONFLICT (brand_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [p.brand_id, String(x.topic).slice(0, 80)])).id : null;
  const v = (k, max = 80) => (x[k] != null ? String(x[k]).slice(0, max) : p[k]);
  return one("UPDATE prompts SET active = $2, topic_id = $3, branded = $4, audience = $5, country = $6, persona = $7, qtype = $8, lang = $9, funnel = $10, budget = $11, use_case = $12 WHERE id = $1 RETURNING *",
    [p.id, x.active != null ? !!x.active : p.active, topicId, x.branded != null ? !!x.branded : p.branded, x.audience != null ? (x.audience === "dev" ? "dev" : "") : p.audience, v("country", 2).toUpperCase(), v("persona"), v("qtype", 20), v("lang", 10), v("funnel", 10), v("budget", 40), v("use_case")]);
});
route("POST", "/api/prompts/bulk", async (_, x) => {
  const ids = (x.ids || []).map(Number).filter(Boolean);
  if (x.action === "delete") await pool.query("DELETE FROM prompts WHERE id = ANY($1::int[])", [ids]);
  else await pool.query("UPDATE prompts SET active = $2 WHERE id = ANY($1::int[])", [ids, x.action === "activate"]);
  return { ok: true, n: ids.length };
});
route("GET", "/api/prompts/:id/answers", async ({ id }, _, url) => {
  const p = await one("SELECT p.*, t.name AS topic FROM prompts p LEFT JOIN topics t ON t.id = p.topic_id WHERE p.id = $1", [Number(id)]);
  if (!p) throw new HttpError(404, "prompt not found");
  const day = url.searchParams.get("day");
  const answers = await q(`SELECT id, engine, day::text AS day, ok, text, sources, fanout, entities, mentions, others, me, me_position, me_cited, sentiment, facts, error, me_rec, me_top, recs, confused, code, model, country FROM answers
    WHERE prompt_id = $1 AND ${day ? "day = $2::date" : "day = (SELECT max(day) FROM answers WHERE prompt_id = $1)"} ORDER BY engine`, day ? [p.id, day] : [p.id]);
  const history = await q(`SELECT day::text AS day, count(*) FILTER (WHERE ok)::int AS n, count(*) FILTER (WHERE me)::int AS me FROM answers WHERE prompt_id = $1 GROUP BY day ORDER BY day DESC LIMIT 60`, [p.id]);
  return { prompt: p, answers, history };
});
route("GET", "/api/brands/:id/topics", async ({ id }) => q("SELECT t.*, (SELECT count(*)::int FROM prompts p WHERE p.topic_id = t.id) AS prompts FROM topics t WHERE brand_id = $1 ORDER BY name", [Number(id)]));

// ---------- playbook pages ----------
const B = async (id) => brand(Number(id));
const daysOf = (url, d) => ({ days: Number(url.searchParams.get("days") || d) });
route("GET", "/api/brands/:id/dimensions", async ({ id }, _, url) => dimensions(await B(id), daysOf(url, 30)));
route("GET", "/api/brands/:id/open", async ({ id }, _, url) => openQuestions(await B(id), daysOf(url, 30)));
route("GET", "/api/brands/:id/apivsapp", async ({ id }, _, url) => apiVsApp(await B(id), daysOf(url, 30)));
route("GET", "/api/brands/:id/changes", async ({ id }, _, url) => changes(await B(id), daysOf(url, 7)));
route("GET", "/api/brands/:id/code", async ({ id }, _, url) => codeReport(await B(id), daysOf(url, 30)));
route("GET", "/api/brands/:id/site", async ({ id }) => {
  const b = await B(id);
  const [latest, history] = await Promise.all([one("SELECT * FROM site_checks WHERE brand_id = $1 ORDER BY id DESC LIMIT 1", [b.id]), q("SELECT id, at, jsonb_array_length(issues)::int AS issues FROM site_checks WHERE brand_id = $1 ORDER BY id DESC LIMIT 20", [b.id])]);
  return { latest, history };
});
route("GET", "/api/brands/:id/bots", async ({ id }, _, url) => { const b = await B(id); return { ...(await botReport(b, daysOf(url, 30))), token: b.ingest_token || null }; });
route("POST", "/api/brands/:id/logs", async ({ id }, x) => ingest((await B(id)).id, String(x.text || "")));
route("POST", "/api/brands/:id/track-token", async ({ id }, x) => ({ token: await trackToken((await B(id)).id, !!x.rotate) }));
route("POST", "/api/brands/:id/ingest-token", async ({ id }, x) => ({ token: await ingestToken((await B(id)).id, !!x.rotate) }));
route("DELETE", "/api/brands/:id/bots", async ({ id }) => { await pool.query("DELETE FROM bot_hits WHERE brand_id = $1", [(await B(id)).id]); return { ok: true }; });
route("GET", "/api/brands/:id/profiles", async ({ id }) => { const b = await B(id); return { profiles: await q("SELECT * FROM profiles WHERE brand_id = $1 ORDER BY site", [b.id]), consistency: b.consistency }; });
route("DELETE", "/api/profiles/:id", async ({ id }) => { await pool.query("DELETE FROM profiles WHERE id = $1", [Number(id)]); return { ok: true }; });
route("GET", "/api/brands/:id/outreach", async ({ id }) => q("SELECT * FROM outreach WHERE brand_id = $1 ORDER BY (status = 'new') DESC, answers DESC, id DESC LIMIT 500", [(await B(id)).id]));
route("PATCH", "/api/outreach/:id", async ({ id }, x) => {
  const o = await one("SELECT * FROM outreach WHERE id = $1", [Number(id)]);
  if (!o) throw new HttpError(404, "not found");
  const st = x.status != null ? (["new", "drafted", "sent", "replied", "won", "lost"].includes(x.status) ? x.status : bad("bad status")) : o.status;
  const email = x.email != null ? String(x.email).trim().slice(0, 200) : o.email;
  // A changed address has not been checked: clear the check so a send verifies it first.
  const changed = email !== o.email;
  return one("UPDATE outreach SET status = $2, draft = $3, email = $4, author = $5, email_status = CASE WHEN $6 THEN '' ELSE email_status END, email_verified = CASE WHEN $6 THEN '' ELSE email_verified END, updated_at = now() WHERE id = $1 RETURNING *",
    [o.id, st, x.draft != null ? String(x.draft).slice(0, 8000) : o.draft, email, x.author != null ? String(x.author).slice(0, 120) : o.author, changed]);
});
route("GET", "/api/brands/:id/traces", async ({ id }) => q(`SELECT t.*, a.engine, p.prompt FROM claim_traces t LEFT JOIN answers a ON a.id = t.answer_id LEFT JOIN prompts p ON p.id = a.prompt_id WHERE t.brand_id = $1 ORDER BY (t.verdict IN ('states','supports')) DESC, t.id DESC LIMIT 500`, [(await B(id)).id]));
route("GET", "/api/brands/:id/compares", async ({ id }) => q("SELECT c.id, c.prompt_id, c.their_url, c.your_url, c.created_at, p.prompt FROM page_compares c LEFT JOIN prompts p ON p.id = c.prompt_id WHERE c.brand_id = $1 ORDER BY c.id DESC", [(await B(id)).id]));
route("GET", "/api/compares/:id", async ({ id }) => one("SELECT * FROM page_compares WHERE id = $1", [Number(id)]));
route("GET", "/api/brands/:id/tasks", async ({ id }, _, url) => {
  const b = await B(id);
  const st = url.searchParams.get("status");
  const rows = await q(`SELECT * FROM tasks WHERE brand_id = $1 ${st === "all" ? "" : st ? "AND status = $2" : "AND status NOT IN ('done','dismissed')"} ORDER BY impact DESC, id`, st && st !== "all" ? [b.id, st] : [b.id]);
  const counts = await q("SELECT status, count(*)::int AS n FROM tasks WHERE brand_id = $1 GROUP BY 1", [b.id]);
  return { tasks: rows, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) };
});
route("PATCH", "/api/tasks/:id", async ({ id }, x) => {
  const t = await one("SELECT * FROM tasks WHERE id = $1", [Number(id)]);
  if (!t) throw new HttpError(404, "task not found");
  const st = x.status != null ? (["open", "drafted", "approved", "shipped", "done", "dismissed"].includes(x.status) ? x.status : bad("bad status")) : t.status;
  return one("UPDATE tasks SET status = $2, draft = $3, updated_at = now() WHERE id = $1 RETURNING *", [t.id, st, x.draft != null ? String(x.draft).slice(0, 60000) : t.draft]);
});
route("POST", "/api/tasks/:id/ship", async ({ id }, x) => { const t = await one("SELECT brand_id FROM tasks WHERE id = $1", [Number(id)]); if (!t) throw new HttpError(404, "task not found"); return shipTask(await B(t.brand_id), Number(id), x.url); });
route("GET", "/api/brands/:id/agent", async ({ id }) => {
  const b = await B(id);
  const [tests, runs] = await Promise.all([q("SELECT * FROM agent_tests WHERE brand_id = $1 ORDER BY id", [b.id]), q("SELECT id, test_id, model, version, status, turns, seconds, stuck, credits, at, finished_at, array_length(fetched, 1) AS pages FROM agent_runs WHERE brand_id = $1 ORDER BY id DESC LIMIT 200", [b.id])]);
  return { devtool: b.devtool || {}, tests, runs };
});
route("POST", "/api/brands/:id/agent-tests", async ({ id }, x) => {
  const b = await B(id);
  const items = Array.isArray(x.items) ? x.items : [x];
  const out = [];
  for (const t of items.slice(0, 10)) { if (!t.task || String(t.task).trim().length < 10) bad("describe the task (10+ characters)"); out.push(await one("INSERT INTO agent_tests (brand_id, title, task, check_cmd, docs_only) VALUES ($1,$2,$3,$4,$5) RETURNING *", [b.id, String(t.title || t.task).slice(0, 120), String(t.task).slice(0, 4000), String(t.check_cmd || "").slice(0, 2000), t.docs_only !== false])); }
  return out;
});
route("POST", "/api/brands/:id/agent-tests/suggest", async ({ id }) => suggestTests(await B(id), { brandId: Number(id) }));
route("PATCH", "/api/agent-tests/:id", async ({ id }, x) => {
  const t = await one("SELECT * FROM agent_tests WHERE id = $1", [Number(id)]);
  if (!t) throw new HttpError(404, "not found");
  return one("UPDATE agent_tests SET title=$2, task=$3, check_cmd=$4, docs_only=$5, active=$6 WHERE id=$1 RETURNING *", [t.id, x.title != null ? String(x.title).slice(0, 120) : t.title, x.task != null ? String(x.task).slice(0, 4000) : t.task, x.check_cmd != null ? String(x.check_cmd).slice(0, 2000) : t.check_cmd, x.docs_only != null ? !!x.docs_only : t.docs_only, x.active != null ? !!x.active : t.active]);
});
route("DELETE", "/api/agent-tests/:id", async ({ id }) => { await pool.query("DELETE FROM agent_tests WHERE id = $1", [Number(id)]); return { ok: true }; });
route("GET", "/api/agent-runs/:id", async ({ id }) => one("SELECT * FROM agent_runs WHERE id = $1", [Number(id)]));

route("POST", "/api/outreach/:id/send", async ({ id }, x) => { const o = await one("SELECT brand_id FROM outreach WHERE id = $1", [Number(id)]); if (!o) throw new HttpError(404, "not found"); return sendOutreach(await B(o.brand_id), Number(id), { campaign: x.campaign }); });
route("POST", "/api/tasks/:id/publish", async ({ id }, x) => { const t = await one("SELECT brand_id FROM tasks WHERE id = $1", [Number(id)]); if (!t) throw new HttpError(404, "task not found"); return publishTask(await B(t.brand_id), Number(id), x.via); });
route("GET", "/api/brands/:id/conversions", async ({ id }, _, url) => conversionReport(await B(id), daysOf(url, 28)));
route("POST", "/api/brands/:id/conversions", async ({ id }, x) => addConversion((await B(id)).id, x));
route("GET", "/api/brands/:id/alerts", async ({ id }) => q("SELECT * FROM alerts WHERE brand_id = $1 ORDER BY id DESC LIMIT 200", [(await B(id)).id]));

// ---------- jobs ----------
route("POST", "/api/jobs", async (_, x) => {
  const bid = x.brandId ? Number(x.brandId) : null;
  if (bid) await brand(bid);
  return enqueue(x.kind, x.input || {}, bid);
});
route("GET", "/api/jobs", async (_, __, url) => {
  const kind = url.searchParams.get("kind"), bid = url.searchParams.get("brand");
  const params = [], where = [];
  if (kind) { params.push(kind); where.push(`kind = $${params.length}`); }
  if (bid) { params.push(Number(bid)); where.push(`brand_id = $${params.length}`); }
  params.push(Math.min(Number(url.searchParams.get("limit") || 30), 200));
  return q(`SELECT id, brand_id, kind, title, status, progress, error, credits, created_at, finished_at FROM jobs ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT $${params.length}`, params);
});
route("POST", "/api/jobs/:id/cancel", async ({ id }) => {
  const j = await one("UPDATE jobs SET status = 'cancelled', progress = 'stopping…' WHERE id = $1 AND status IN ('queued', 'running') RETURNING id, status", [Number(id)]);
  return j || { ok: false, error: "job is not running" };
});
route("GET", "/api/jobs/:id", async ({ id }) => { const j = await one("SELECT * FROM jobs WHERE id = $1", [Number(id)]); if (!j) throw new HttpError(404, "job not found"); return j; });

// ---------- warehouse + credits ----------
route("GET", "/api/warehouse/sources", async () => sources());
route("GET", "/api/credits", async () => {
  const [d30, byTool, byDay, byBrand] = await Promise.all([
    one("SELECT coalesce(sum(credits), 0)::float AS c FROM credit_log WHERE at > now() - interval '30 days'"),
    q("SELECT split_part(tool, '/', 1) AS tool, sum(credits)::float AS credits, count(*)::int AS calls FROM credit_log WHERE at > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC"),
    q("SELECT to_char(at::date, 'YYYY-MM-DD') AS day, sum(credits)::float AS credits FROM credit_log WHERE at > now() - interval '30 days' GROUP BY 1 ORDER BY 1"),
    q("SELECT b.name, sum(c.credits)::float AS credits FROM credit_log c JOIN brands b ON b.id = c.brand_id WHERE c.at > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC"),
  ]);
  return { d30: d30.c, byTool, byDay, byBrand };
});

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    // The gateway opens /mcp without a login (graphed.yaml public.paths). Match the raw path exactly: a path that
    // only reads as /mcp after normalizing gets no route. mcpRoute refuses every request without a valid token.
    if (req.url.split("?")[0] === "/mcp") return await mcpRoute(req, res, body);
    // The site snippet for AI-referred signups / demos (public; it only reads data-k from its own tag).
    if (req.method === "GET" && req.url.split("?")[0] === "/t.js") {
      const origin = `https://${String(req.headers["x-forwarded-host"] || req.headers.host || "").replace(/[^\w.:-]/g, "")}`;
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" });
      return res.end(snippet(origin));
    }
    const conv = req.url.split("?")[0].match(/^\/ingest\/conv\/(trk_[0-9a-f]{48})$/);
    if (conv) {
      const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" };
      if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
      const bb = await brandByTrack(conv[1]);
      if (!bb || req.method !== "POST") { res.writeHead(bb ? 405 : 401, { "content-type": "application/json", ...cors }); return res.end(JSON.stringify({ error: bb ? "POST only" : "unknown token" })); }
      let n = 0; const parts = [];
      for await (const c of req) { n += c.length; if (n > 64 * 1024) throw new HttpError(413, "body too large"); parts.push(c); }
      let x = {}; try { x = JSON.parse(Buffer.concat(parts).toString("utf8") || "{}"); } catch { x = {}; }
      const r = await addConversion(bb.id, x);
      res.writeHead(200, { "content-type": "application/json", ...cors });
      return res.end(JSON.stringify(r));
    }
    // Log drains (Cloudflare Logpush HTTP, Vercel, Fastly, nginx shippers): public, checked by the brand's ingest token.
    const ing = req.url.split("?")[0].match(/^\/ingest\/(ing_[0-9a-f]{48})$/);
    if (ing) {
      const b = await brandByIngest(ing[1]);
      if (!b) { res.writeHead(401, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "unknown ingest token" })); }
      if (req.method !== "POST") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, note: "POST log lines here" })); }
      const chunks = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > 20 * 1024 * 1024) throw new HttpError(413, "body too large"); chunks.push(c); }
      let buf = Buffer.concat(chunks);
      if (/gzip/.test(req.headers["content-encoding"] || "") || (buf[0] === 0x1f && buf[1] === 0x8b)) buf = zlib.gunzipSync(buf, { maxOutputLength: 200 * 1024 * 1024 });
      let text = buf.toString("utf8");
      if (text.trim().startsWith("[")) { try { text = JSON.parse(text).map((x) => JSON.stringify(x)).join("\n"); } catch {} }
      const r = await ingest(b.id, text);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(r));
    }
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
      return res.end(await readFile(html));
    }
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const b = ["POST", "PATCH", "PUT"].includes(req.method) ? await body(req) : {};
      const out = await r.fn(params, b, url);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(out ?? null));
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  } catch (e) {
    const code = e.code && Number.isInteger(e.code) ? e.code : 500;
    if (code === 500) console.error(req.method, url.pathname, e);
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: e.message || String(e) }));
  }
});

await migrate();
(await import("./lib/research.mjs")).backfillQtype().then((n) => n && console.log(`question type set on ${n} prompts`)).catch((e) => console.error("qtype backfill", e.message));
if (!process.env.NO_WORKER) startWorker(Number(process.env.WORKER_SLOTS || 3));
server.listen(PORT, () => console.log(`ai-search on :${PORT}`));
