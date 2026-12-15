// Action plan. Every finding becomes one task with an impact score (0-100), then:
//   draft   → Sonnet writes the fix (page, comparison, rewrite, robots.txt lines, email, reply, docs change)
//   review  → a person edits and approves it in the app
//   ship    → marked shipped with its URL; the linked prompts' numbers are saved as the baseline
//   recheck → the same prompts run again (or the site check, for technical tasks); before vs after
// buildPlan is free (reads saved data). It runs after site checks, profile checks and runs.
import { pool, q, one } from "./db.mjs";
import { chat, call, WRITE_MODEL } from "./tools.mjs";
import { opportunities, openQuestions, answerRows, kpisOf } from "./metrics.mjs";
import { cleanDomain, siteType } from "./analyze.mjs";
import { hostOf } from "./engines.mjs";
import { get, BROWSER_UA } from "./fetch.mjs";

const FUNNEL_W = { bottom: 1, middle: 0.7, top: 0.4 };
const SEV = { high: 82, medium: 58, low: 32, notice: 15 };
// Demand (Google volume), funnel stage, how badly you lose it, how many rivals win it.
export function promptImpact({ volume, funnel, visibility = 0, lostTo = 0, qtype = "" }) {
  const demand = volume ? Math.min(1, Math.log10(volume + 10) / 4) : 0.25;
  const f = FUNNEL_W[funnel] ?? (["vs", "alternatives", "pricing", "best"].includes(qtype) ? 0.9 : 0.6);
  return Math.round(100 * (0.35 * demand + 0.25 * f + 0.25 * (1 - Math.min(100, visibility) / 100) + 0.15 * Math.min(1, lostTo / 3)));
}
const AREA = { research: "content", page: "content", compare: "content", open_question: "content", fix_cited: "content", update: "facts", correction: "offsite", outreach: "offsite", thread: "offsite", profile: "offsite", confusion: "facts", crawler: "technical", nojs: "technical", index: "technical", dead_url: "technical", pricing: "technical", docs: "devtool", sdk: "devtool", robots: "technical" };
const EFFORT = { research: "large", page: "large", compare: "medium", open_question: "large", fix_cited: "medium", update: "small", correction: "small", outreach: "small", thread: "small", profile: "small", confusion: "medium", crawler: "small", nojs: "large", index: "small", dead_url: "small", pricing: "medium", docs: "medium", sdk: "medium", robots: "small" };

// One task per kind of site problem (its stable code), with every affected URL in it. Titles carry counts and
// change; codes do not, so a recheck can tell "fixed" from "worded differently".
const siteKey = (i) => `site:${i.code || i.kind}`;
// Facts: Haiku words the same fact differently each time, so each flag maps to the closest line of the brand's facts.
const factWords = (t) => new Set(String(t || "").toLowerCase().match(/[a-z0-9$%]{3,}/g) || []);
export function factKeyOf(b, claim, truth) {
  const lines = String(b.facts || "").split("\n").map((l) => l.replace(/^\s*[-*•]\s*/, "").trim()).filter((l) => l.length > 3);
  const w = factWords(`${truth} ${claim}`);
  let best = null, sc = 0;
  for (const l of lines) { const lw = factWords(l); const inter = [...w].filter((y) => lw.has(y)).length; const j = inter / (w.size + lw.size - inter || 1); if (j > sc) { sc = j; best = l; } }
  return sc >= 0.15 ? { key: best.toLowerCase().slice(0, 90), line: best } : { key: "other", line: null };
}
const codeKeyOf = (c) => `${c.pkg || ""}:${String(c.issue || "").replace(/[\d.]+/g, "#")}`;

// Money a prompt gap costs a month: AI asks (Google volume × AI share) × the answers that do not recommend you ×
// visitors from an answer × visitor → customer rate × what a customer is worth. Shown only with a deal value set.
// AI share 25% and 10% click-through are assumptions (no source has real AI query volumes); the rate is yours,
// or AI conversions ÷ AI sessions when both are tracked, or 2%.
export const AI_SHARE = 0.25, CLICK = 0.1;
export function valueOf(b, volume, recPct, rate) {
  if (!b.deal_value || !volume) return null;
  return Math.round(volume * AI_SHARE * (1 - Math.min(100, recPct || 0) / 100) * CLICK * (rate ?? 0.02) * b.deal_value);
}

export async function buildPlan(b) {
  const found = [];
  // A saved 0 is a real answer (no AI customers); only a missing rate takes the 2% default.
  const rate = b.conv_rate == null || b.conv_rate === "" ? 0.02 : Number(b.conv_rate);
  const add = (t) => found.push({ area: AREA[t.kind] || "content", effort: EFFORT[t.kind] || "medium", prompt_ids: [], url: "", detail: "", ...t, title: String(t.title).slice(0, 240), detail: String(t.detail || "").slice(0, 2000), impact: Math.max(0, Math.min(100, Math.round(t.impact))) });

  // Content: prompts you lose to named competitors.
  const opps = await opportunities(b, { days: 30 });
  for (const o of opps.slice(0, 80)) {
    const isCmp = ["vs", "alternatives"].includes(o.qtype);
    add({ key: `page:${o.id}`, kind: "page", title: `Win "${o.prompt}"`, detail: `Named in ${o.visibility}% of answers; ${o.lostTo.join(", ")} win it. Most cited: ${o.topSources.slice(0, 3).map((s) => s.url).join(", ")}`, impact: promptImpact({ ...o, lostTo: o.lostTo.length }) + (isCmp ? 3 : 0), prompt_ids: [o.id], value_usd: valueOf(b, o.volume, o.recommended ?? o.visibility, rate) });
  }
  // Honest comparison pages: vs / alternatives prompts you lose, grouped by competitor.
  const cmp = {};
  for (const o of opps.filter((x) => ["vs", "alternatives"].includes(x.qtype))) for (const c of o.lostTo.slice(0, 2)) (cmp[c] || (cmp[c] = [])).push(o);
  for (const [c, list] of Object.entries(cmp)) add({ key: `compare:${c.toLowerCase()}`, kind: "compare", title: `Write an honest ${b.name} vs ${c} page`, detail: `${list.length} comparison / alternatives prompts go to ${c}: ${list.slice(0, 4).map((o) => `"${o.prompt}"`).join(", ")}`, impact: Math.max(...list.map((o) => promptImpact({ ...o, lostTo: o.lostTo.length }))) + 5, prompt_ids: list.map((o) => o.id), value_usd: list.reduce((s, o) => s + (valueOf(b, o.volume, o.recommended ?? o.visibility, rate) || 0), 0) || null });
  // Questions where nobody is recommended: the first clear answer wins them.
  for (const o of (await openQuestions(b, { days: 30 })).slice(0, 30)) add({ key: `open:${o.id}`, kind: "open_question", title: o.kind === "nobody" ? `Nobody is recommended for "${o.prompt}"` : `No clear winner for "${o.prompt}"`, detail: o.kind === "nobody" ? `${o.noneShare}% of answers name no product. Publish the clear answer (with ${b.name} in it) and get it cited.` : `Top pick ${o.leader || "—"} in only ${o.leaderShare}% of answers. Named: ${o.named.join(", ")}`, impact: promptImpact({ volume: o.volume, funnel: o.funnel, visibility: o.you, lostTo: 1, qtype: o.qtype }) + 6, prompt_ids: [o.id], value_usd: valueOf(b, o.volume, o.you, rate) });

  // Your pages that AI cites without recommending you.
  const rs = await answerRows(b, { days: 30 });
  const citedNoRec = {};
  for (const r of rs) {
    if (r.branded || r.me_rec !== false) continue;
    for (const s of r.sources || []) if (siteType(s.domain, b) === "you") { const x = citedNoRec[s.url] || (citedNoRec[s.url] = { n: 0, prompts: new Set() }); x.n++; x.prompts.add(r.prompt_id); }
  }
  for (const [url, x] of Object.entries(citedNoRec)) add({ key: `cited:${url}`, kind: "fix_cited", title: `Your page is cited but you are not recommended (${x.n} answers)`, detail: `The engines read ${url} and still recommend others. Make the page say plainly who ${b.name} is for, what it does better, and the price.`, impact: 45 + Math.min(30, x.n * 3), url, prompt_ids: [...x.prompts].slice(0, 30) });

  // Wrong facts, grouped by the ground-truth fact they contradict (one task per fact, not per claim).
  // Haiku words the same fact differently each time: map each flag to the closest line of the brand's facts.
  const facts = {};
  for (const r of rs) for (const f of r.facts || []) {
    const { key: k, line } = factKeyOf(b, f.claim, f.truth);
    const x = facts[k] || (facts[k] = { truth: line || "Other claims that do not match a listed fact", claims: {}, n: 0, high: 0, prompts: new Set(), engines: new Set() });
    x.n++; if (f.severity === "high") x.high++; x.prompts.add(r.prompt_id); x.engines.add(r.engine);
    x.claims[f.claim] = (x.claims[f.claim] || 0) + 1;
  }
  for (const [k, f] of Object.entries(facts).sort((a, c) => c[1].n - a[1].n).slice(0, 40)) {
    const top = Object.entries(f.claims).sort((a, c) => c[1] - a[1]).slice(0, 5);
    add({ key: `fact:${k}`, kind: "update", title: `AI gets this wrong: ${f.truth}`, detail: `${f.n} answers on ${[...f.engines].join(", ")} contradict it (${f.high} high severity). What they say:\n${top.map(([c, n]) => `- ${c}${n > 1 ? ` (${n}×)` : ""}`).join("\n")}\nRun "Trace wrong claims" to find the pages it comes from. If the claim is right and the fact is old, fix the fact in Settings.`, impact: Math.min(85, (f.high ? 55 : 35) + Math.round(Math.log2(f.n + 1) * 4)), prompt_ids: [...f.prompts].slice(0, 30) });
  }
  // Confusion with another company.
  const conf = {};
  for (const r of rs) if (r.confused) { const x = conf[r.confused.slice(0, 60).toLowerCase()] || (conf[r.confused.slice(0, 60).toLowerCase()] = { text: r.confused, n: 0, prompts: new Set() }); x.n++; x.prompts.add(r.prompt_id); }
  for (const [k, x] of Object.entries(conf)) add({ key: `confused:${k}`, kind: "confusion", title: `AI mixes you up with another company`, detail: `${x.text} (${x.n} answers). Make the name + category + domain unmistakable: homepage title, Organization schema with sameAs links, consistent profiles.`, impact: 70 + Math.min(15, x.n * 3), prompt_ids: [...x.prompts] });

  // Off-site: outreach targets.
  for (const o of await q("SELECT * FROM outreach WHERE brand_id = $1 AND kind <> 'code' AND status IN ('new','drafted') ORDER BY answers DESC LIMIT 60", [b.id])) {
    const kind = o.kind === "correction" ? "correction" : o.kind === "thread" ? "thread" : "outreach";
    add({ key: `out:${o.id}`, kind, title: kind === "correction" ? `Ask ${o.domain} to correct a wrong fact` : kind === "thread" ? `Answer the thread on ${o.domain}` : `Get listed on ${o.domain}`, detail: `${o.title || o.url}. ${o.why}`, impact: (kind === "correction" ? 70 : 40) + Math.min(30, o.answers * 2), url: o.url, prompt_ids: o.prompt_ids || [] });
  }
  // Profiles.
  for (const p of await q("SELECT * FROM profiles WHERE brand_id = $1", [b.id])) {
    if (p.other_company) add({ key: `profile-other:${p.url}`, kind: "confusion", title: `${p.site} page is about another company`, detail: `${p.other_company}. If it is listed under your name, ask ${p.site} to split them; claim your own profile.`, impact: 60, url: p.url });
    for (const i of p.issues || []) add({ key: `profile:${p.url}:${String(i.field)}:${String(i.says).slice(0, 40)}`, kind: "profile", title: `Update ${p.site}: ${i.field}`, detail: `Says: ${i.says}. True: ${i.truth}`, impact: SEV[i.severity] || 40, url: p.url });
  }
  if (b.consistency && b.consistency.score != null && b.consistency.score < 75) add({ key: "profile:consistency", kind: "profile", title: `Use one company description everywhere (consistency ${b.consistency.score}/100)`, detail: `${(b.consistency.differences || []).join("; ")}\n\nUse: ${b.consistency.canonical || ""}`, impact: 55 });

  // Technical: the latest site check. The same issue on 3+ URLs is one task with the URL list.
  const sc = await one("SELECT * FROM site_checks WHERE brand_id = $1 ORDER BY id DESC LIMIT 1", [b.id]);
  const groups = {};
  for (const i of (sc && sc.issues) || []) (groups[siteKey(i)] || (groups[siteKey(i)] = [])).push(i);
  for (const [g, list] of Object.entries(groups)) {
    const i = list[0];
    if (list.length === 1) { add({ key: g, kind: i.kind, title: i.title, detail: i.detail, impact: SEV[i.severity] || 30, url: i.url }); continue; }
    add({ key: g, kind: i.kind, title: `${i.title.replace(/\s*\(\d+[^)]*\)/, "").replace(/ in \d+ answers/, "")}: ${list.length} URLs`, detail: `${i.detail}\n\n${list.slice(0, 40).map((x) => `- ${x.url}`).join("\n")}${list.length > 40 ? `\n… and ${list.length - 40} more (Site + crawlers page)` : ""}`, impact: Math.min(95, (SEV[i.severity] || 30) + Math.min(10, list.length)), url: i.url });
  }
  // Bot errors from server logs.
  for (const e of await q(`SELECT path, status, sum(hits)::int AS hits, array_agg(DISTINCT bot) AS bots FROM bot_hits WHERE brand_id = $1 AND day > current_date - 30 AND status >= 400 GROUP BY 1, 2 HAVING sum(hits) >= 5 ORDER BY 3 DESC LIMIT 20`, [b.id])) {
    add({ key: `log:${e.path}:${e.status}`, kind: e.status >= 500 ? "index" : "dead_url", title: `AI bots get ${e.status} on ${e.path} (${e.hits} hits)`, detail: `Bots: ${e.bots.join(", ")}. ${e.status === 403 ? "A firewall / bot rule refuses them." : e.status === 404 ? "Bring the page back or redirect it." : "Server error for bots."}`, impact: e.status === 403 ? 75 : 55, url: `https://${cleanDomain(b.domain)}${e.path}` });
  }
  // Devtool: code the agents write, and agent tests that fail.
  const code = {};
  for (const r of rs) for (const c of r.code || []) if (c.issue) { const k = `${c.pkg}:${c.issue.replace(/[\d.]+/g, "#")}`; const x = code[k] || (code[k] = { ...c, n: 0, engines: new Set(), prompts: new Set() }); x.n++; x.engines.add(r.engine); x.prompts.add(r.prompt_id); }
  for (const [k, c] of Object.entries(code)) add({ key: `code:${codeKeyOf(c)}`, kind: "sdk", title: `Agents write ${c.pkg ? c.pkg + ": " : ""}${c.issue}`, detail: `${c.n} answers on ${[...c.engines].join(", ")}. Agents copy old examples: update the docs + README examples, the package's npm/PyPI README, and llms.txt; mark old versions deprecated.`, impact: 60 + Math.min(25, c.n * 3), prompt_ids: [...c.prompts] });
  for (const r of await q(`SELECT DISTINCT ON (t.id) t.id, t.title, r.status, r.stuck, r.model FROM agent_tests t JOIN agent_runs r ON r.test_id = t.id WHERE t.brand_id = $1 AND t.active ORDER BY t.id, r.id DESC`, [b.id])) {
    if (r.status === "fail" || r.status === "error") add({ key: `agent:${r.id}`, kind: "sdk", title: `A coding agent cannot "${r.title}"`, detail: `${r.model}: ${r.stuck}`, impact: 78 });
  }

  // Docs audit for coding agents.
  // One task per docs page (the audit's wording changes run to run; the page does not).
  const byPage = {};
  for (const i of ((b.devtool || {}).docs_audit || {}).issues || []) (byPage[i.url] || (byPage[i.url] = [])).push(i);
  for (const [url, list] of Object.entries(byPage)) add({ key: `docs:${url}`, kind: "docs", title: list.length === 1 ? list[0].title : `Docs for agents: ${list.length} fixes on ${url}`, detail: list.map((i) => `- ${i.detail}`).join("\n"), impact: Math.max(...list.map((i) => SEV[i.severity] || 40)), url });
  // Pages with old code that agents copy (code sources), yours first.
  for (const o of await q("SELECT * FROM outreach WHERE brand_id = $1 AND kind = 'code' AND status IN ('new','drafted') ORDER BY id LIMIT 30", [b.id])) {
    const yours = /^YOUR page/.test(o.why);
    add({ key: `out:${o.id}`, kind: yours ? "sdk" : "outreach", area: "devtool", title: yours ? `Update old code on ${o.url}` : `Ask ${o.domain} to update an old code example`, detail: `${o.title}. ${o.why}`, impact: yours ? 72 : 48, url: o.url });
  }
  // Original research: nothing cites you as a source until you publish data of your own.
  const lastIdeas = await one("SELECT created_at FROM briefs WHERE brand_id = $1 AND title LIKE 'Research ideas%' ORDER BY id DESC LIMIT 1", [b.id]);
  const researchCited = rs.some((r) => (r.sources || []).some((s) => siteType(s.domain, b) === "you" && /(study|report|survey|benchmark|data|statistics|research|index|state-of)/i.test(s.url)));
  if (!researchCited) add({ key: "research", kind: "research", area: "content", title: "Publish original research or a benchmark that AI answers can cite", detail: `None of your pages that AI cites is a study, report or benchmark. ${lastIdeas ? "Research ideas are in Opportunities → Briefs." : "Draft the fix for 5 study ideas (one runs on this app's own AI-answer data)."}`, impact: 62 });

  // Save: new tasks are inserted, open ones refreshed; open tasks no longer found are done.
  const keys = [];
  for (const t of found) {
    keys.push(t.key);
    await pool.query(`INSERT INTO tasks (brand_id, key, kind, area, title, detail, impact, effort, prompt_ids, url, value_usd) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (brand_id, key) DO UPDATE SET title = EXCLUDED.title, detail = EXCLUDED.detail, impact = EXCLUDED.impact, prompt_ids = EXCLUDED.prompt_ids, url = EXCLUDED.url, value_usd = EXCLUDED.value_usd, seen_at = now(),
        status = CASE WHEN tasks.status = 'done' AND tasks.shipped_url = '' THEN 'open' ELSE tasks.status END, updated_at = now()`,
      [b.id, t.key, t.kind, t.area, t.title, t.detail, t.impact, t.effort, t.prompt_ids.map(Number).filter(Boolean), t.url, t.value_usd ?? null]);
  }
  // Gone from the data: untouched tasks are removed; tasks someone drafted or approved are closed as done.
  const dropped = await pool.query(`DELETE FROM tasks WHERE brand_id = $1 AND status = 'open' AND draft = '' AND NOT (key = ANY($2::text[]))`, [b.id, keys]);
  const gone = await pool.query(`UPDATE tasks SET status = 'done', detail = detail || E'\\n\\nNot found in the latest data: fixed or no longer true.', updated_at = now() WHERE brand_id = $1 AND status IN ('open','drafted','approved') AND NOT (key = ANY($2::text[]))`, [b.id, keys]);
  return { found: found.length, closed: gone.rowCount || 0, removed: dropped.rowCount || 0 };
}

// The numbers of a set of prompts over the last N days.
export async function promptStats(b, ids, days = 14) {
  if (!ids || !ids.length) return null;
  const rs = (await answerRows(b, { days })).filter((r) => ids.includes(r.prompt_id));
  const k = kpisOf(rs.map((r) => ({ ...r, branded: false })), b);
  return { at: new Date().toISOString(), days, answers: k.answers, visibility: k.visibility, recommended: k.recommended, cited: k.cited, position: k.position };
}

async function context(b, t, ctx) {
  const parts = [];
  if (t.prompt_ids.length) {
    const ans = await q(`SELECT p.prompt, a.engine, left(a.text, 1800) AS text, a.sources FROM answers a JOIN prompts p ON p.id = a.prompt_id WHERE a.prompt_id = ANY($1::int[]) AND a.ok ORDER BY a.day DESC LIMIT 5`, [t.prompt_ids]);
    parts.push(`Recent AI answers:\n${ans.map((a) => `--- ${a.engine} · "${a.prompt}"\n${a.text}\nSources: ${(a.sources || []).slice(0, 5).map((s) => s.url).join(", ")}`).join("\n")}`);
  }
  if (t.url && ["fix_cited", "pricing", "nojs", "docs", "profile"].includes(t.kind)) {
    const page = await call("serper:scrape", { url: t.url, includeMarkdown: true }, { ctx, ttlDays: 3 }).catch(() => null);
    if (page) parts.push(`Current page ${t.url}:\n"""${String(page.markdown || page.text || "").slice(0, 6000)}"""`);
  }
  if (t.kind === "crawler") {
    const r = await get(`https://${cleanDomain(b.domain)}/robots.txt`, { ua: BROWSER_UA });
    parts.push(`Current robots.txt (HTTP ${r.status}):\n${String(r.body || "").slice(0, 4000)}`);
  }
  if (t.kind === "compare") {
    const name = t.title.replace(/^Write an honest .* vs /, "").replace(/ page$/, "");
    const c = (b.competitors || []).find((x) => x.name === name);
    if (c && c.domain) { const page = await call("serper:scrape", { url: `https://${c.domain}/`, includeMarkdown: true }, { ctx, ttlDays: 14 }).catch(() => null); if (page) parts.push(`${c.name} homepage:\n"""${String(page.markdown || page.text || "").slice(0, 4000)}"""`); }
  }
  return parts.join("\n\n");
}

const HOW = {
  page: "Write the page that should win this prompt: title, URL slug, meta description, then the full page in markdown. Answer the question in the first 2 sentences, give a short ranked list or table with honest trade-offs (include competitors), state prices and limits, add 5 FAQ with direct answers, and the JSON-LD (FAQPage + Organization) at the end.",
  open_question: "Nobody owns this question. Write the definitive page for it: title, slug, then the page in markdown. Lead with a direct answer, define the options, a comparison table, when to pick what (honestly, including when not to pick us), 5 FAQ. End with 3 places to get it cited (sites the answers already use).",
  compare: "Write an honest comparison page (title, slug, page in markdown): who each product is for, a feature + pricing table, where the competitor is better (say it), where we are better, migration steps, FAQ. No trash talk; AI engines trust fair comparisons.",
  fix_cited: "AI cites this page and still recommends others. Give a rewrite plan: the new first paragraph (who it is for + what we do + price), sections to add, the exact sentences to change (before → after), and a short 'Why teams pick us over X' block.",
  update: "This wrong claim spreads. List what to change: the sentences on our own site (with exact new wording), the fact to add to pricing / features pages, structured data to add, and where else the old fact likely lives.",
  confusion: "AI confuses us with another company. Write: a new homepage title + H1 + first sentence that make name, category and domain unmistakable; Organization JSON-LD with sameAs links; a one-line disambiguation for About; and the profiles to claim.",
  correction: "Write a short correction request email to the site owner: subject, the wrong sentence quoted, the correct fact with a source link on our site, a one-line ask. Polite, under 120 words.",
  outreach: "Write a pitch email to the author (subject + 80-120 words): why their readers benefit from us being on the list, one proof point, offer a demo account. No flattery.",
  thread: "Write a helpful public reply to this thread: answer the question honestly, 2-3 options with one line each including us, say we work there. Under 150 words.",
  profile: "Write the exact text to submit to this profile site: corrected description, features, pricing, and integrations, ready to paste.",
  crawler: "Write the fix: the exact robots.txt lines to add or change (show the full new robots.txt), and the Cloudflare / CDN setting to change (name the setting: AI Crawl Control / Block AI bots, Bot Fight Mode, WAF custom rule) with the steps. Explain which bots are search vs training and what we keep blocked on purpose.",
  nojs: "Write the fix for an engineer: why crawlers see an empty page, the options (SSR, static generation, prerender for bots), the smallest change for this stack, and how to test it (curl -A 'GPTBot' URL | grep the key sentence).",
  index: "Write the fix for an engineer: what is wrong, the exact change (canonical tag, redirect rule, robots meta, sitemap entry), and how to test it.",
  dead_url: "Write the fix: where this URL should 301 to (best matching live page) and the redirect rule, or what page to bring back.",
  pricing: "Write the pricing page fix: the plan table in plain HTML text (plans, prices, limits, what is included), the sentences to add, and Product/Offer JSON-LD.",
  docs: "Write the docs fix: the llms.txt file (full content), or the changelog entry / docs update needed, ready to paste.",
  research: "Propose 5 original studies AI answers would cite (title with the stat, the question, method + data source, sample size, time, the 3 stats, which buyer prompts it wins, who will cite it), best first; at least one must run on data the company already has. Then write the full outline of the first one.",
  sdk: "Write the docs fix for coding agents: the corrected install command and code example (latest version), a 'Quickstart for AI agents' section (one-page, copy-paste, env vars named, no JavaScript needed to read), the deprecation notice for the old way, and the README change for npm / PyPI.",
};

export async function draftTask(b, input, ctx, progress = () => {}) {
  const t = await one("SELECT * FROM tasks WHERE id = $1 AND brand_id = $2", [input.taskId, b.id]);
  if (!t) throw new Error("task not found");
  if (["outreach", "correction", "thread"].includes(t.kind) && t.key.startsWith("out:")) {
    const { workOutreach } = await import("./research.mjs");
    const o = await workOutreach(b, { id: Number(t.key.slice(4)), findEmail: input.findEmail !== false }, ctx, progress);
    const draft = `${o.author ? `To: ${o.author}${o.email ? ` <${o.email}> (${o.email_status || "unverified"})` : " (no email found)"}\n` : ""}${o.draft}`;
    return one("UPDATE tasks SET draft = $2, status = 'drafted', updated_at = now() WHERE id = $1 RETURNING *", [t.id, draft]);
  }
  progress("reading the context");
  const c = await context(b, t, ctx);
  progress("writing the fix");
  const out = await chat(WRITE_MODEL, [{ role: "user", content:
`You fix AI search (GEO / AEO) problems for ${b.name} (${b.domain}).
About: ${b.about}
Facts (ground truth):
${String(b.facts || "").slice(0, 3000)}
Competitors: ${(b.competitors || []).map((x) => `${x.name} (${x.domain})`).join(", ")}

Task: ${t.title}
Details: ${t.detail}
${t.url ? `URL: ${t.url}` : ""}

${c}

${HOW[t.kind] || HOW.page}
Use only facts from the ground truth or the pages above; write [CHECK: …] where a fact is missing. Plain words.` }], { ctx, max_tokens: 4000 });
  return one("UPDATE tasks SET draft = $2, status = 'drafted', updated_at = now() WHERE id = $1 RETURNING *", [t.id, out.text]);
}

export async function shipTask(b, id, shippedUrl) {
  const t = await one("SELECT * FROM tasks WHERE id = $1 AND brand_id = $2", [id, b.id]);
  if (!t) throw new Error("task not found");
  const baseline = await promptStats(b, t.prompt_ids);
  return one("UPDATE tasks SET status = 'shipped', shipped_url = $3, baseline = coalesce($4, baseline), updated_at = now() WHERE id = $1 AND brand_id = $2 RETURNING *", [id, b.id, String(shippedUrl || "").slice(0, 500), baseline ? JSON.stringify(baseline) : null]);
}

// Rerun what the task was about and save the after numbers.
// Rerun what the task was about and close it only when ITS problem is gone (score changes are kept as numbers).
//   wrong fact → no rerun answer contradicts that fact line      confusion → no rerun answer confuses the brand
//   code → no rerun answer has that code issue                    page / compare / open question / cited → recommended more
//   site issue → the code is gone from a new site check          docs page → a new docs audit has no fix for that page
//   outreach, corrections, profiles, threads, research → numbers only; a person closes them
// capped: hold the rerun to the brand's daily credit limit (agents always are).
export async function recheckTask(b, input, ctx, progress, runPrompts, siteCheck) {
  const t = await one("SELECT * FROM tasks WHERE id = $1 AND brand_id = $2", [input.taskId, b.id]);
  if (!t) throw new Error("task not found");
  let after, fixed = false;
  if (t.key.startsWith("site:")) {
    progress("running the site check again");
    await siteCheck(b, { rendered: /^site:(js_only|limits_js)/.test(t.key) }, ctx, progress);
    const sc = await one("SELECT issues FROM site_checks WHERE brand_id = $1 ORDER BY id DESC LIMIT 1", [b.id]);
    fixed = !(sc.issues || []).some((i) => siteKey(i) === t.key);
    after = { at: new Date().toISOString(), fixed };
  } else if (t.key.startsWith("docs:")) {
    progress("running the docs audit again");
    const { docsAudit } = await import("./research.mjs");
    await docsAudit(b, {}, ctx, progress);
    const nb = await one("SELECT devtool FROM brands WHERE id = $1", [b.id]);
    fixed = !(((nb.devtool || {}).docs_audit || {}).issues || []).some((i) => `docs:${i.url}` === t.key);
    after = { at: new Date().toISOString(), fixed };
  } else if (t.prompt_ids.length) {
    progress(`running ${t.prompt_ids.length} prompts again`);
    await runPrompts(b.id, { promptIds: t.prompt_ids, force: true, capped: !!input.capped }, ctx, progress);
    after = await promptStats(b, t.prompt_ids, 1);
    const rows = await q("SELECT facts, confused, code FROM answers WHERE brand_id = $1 AND prompt_id = ANY($2::int[]) AND day = current_date AND ok", [b.id, t.prompt_ids]);
    if (!rows.length) fixed = false;
    else if (t.key.startsWith("fact:")) fixed = !rows.some((r) => (r.facts || []).some((f) => `fact:${factKeyOf(b, f.claim, f.truth).key}` === t.key));
    else if (t.key.startsWith("confused:")) fixed = !rows.some((r) => r.confused);
    else if (t.key.startsWith("code:")) fixed = !rows.some((r) => (r.code || []).some((c) => c.issue && `code:${codeKeyOf(c)}` === t.key));
    else if (["page", "compare", "open_question", "fix_cited"].includes(t.kind)) fixed = !!(t.baseline && after.recommended != null && after.recommended > (t.baseline.recommended || 0));
    after.fixed = fixed;
  } else after = { at: new Date().toISOString(), note: "Nothing to rerun for this task type: check the page by hand." };
  await pool.query("UPDATE tasks SET after = $2, status = CASE WHEN $3 THEN 'done' ELSE status END, updated_at = now() WHERE id = $1", [t.id, JSON.stringify(after), !!fixed]);
  return { taskId: t.id, before: t.baseline, after, improved: !!fixed };
}
