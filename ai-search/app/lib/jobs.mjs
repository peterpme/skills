// Job queue in Postgres. The web service runs the worker; the CLI can run a job inline.
//   setup  — new brand: read homepage → about + facts, competitors, topics, prompts, GSC/GA4 match
//   run    — every active prompt × every engine, once per day (resumes: skips answers saved today)
//   prompts — write more prompts for a topic
//   brief  — content brief for a prompt you lose
import { pool, q, one } from "./db.mjs";
import { call, chat, chatJson, FAST_MODEL, WRITE_MODEL } from "./tools.mjs";
import { ENGINES, ask, engineFits, countryOf } from "./engines.mjs";
import { checkCode } from "./devtools.mjs";
import { match, enrich, cleanDomain, isBranded } from "./analyze.mjs";
import { detect, searchConsole } from "./warehouse.mjs";
import { opportunities } from "./metrics.mjs";
import { researchKeywords } from "./keywords.mjs";
import { fitToCap, rotateSlot } from "./budget.mjs";
import { mine, variants, profiles, comparePages, traceClaims, buildOutreach, workOutreach, addPromptRows, qtypeOf, funnelOf, readThreads, recheckOutreach, codeSources, researchIdeas, docsAudit } from "./research.mjs";
import { watch } from "./watch.mjs";
import { syncReplies } from "./publish.mjs";
import { siteCheck } from "./site.mjs";
import { buildPlan, draftTask, recheckTask } from "./plan.mjs";
import { runAgentTest, releases, devPrompts } from "./devtools.mjs";

// Free: rebuild the action plan after anything that finds new problems.
const replan = async (id, r) => { try { const b = await brand(id); r.plan = await buildPlan(b); } catch (e) { console.error("plan", e.message); } return r; };

export const brand = async (id) => { const b = await one("SELECT * FROM brands WHERE id = $1", [id]); if (!b) throw new Error("brand not found"); return b; };

export const KINDS = {
  setup: { title: () => "Brand setup", run: (i, ctx, pr) => setupBrand(ctx.brandId, i, ctx, pr) },
  run: { title: (i) => (i.promptIds ? `Run ${i.promptIds.length} prompts` : "Daily run"), run: async (i, ctx, pr) => replan(ctx.brandId, await runPrompts(ctx.brandId, i, ctx, pr)) },
  prompts: { title: (i) => `Prompts: ${i.topic || "new"}`, run: (i, ctx, pr) => writePrompts(ctx.brandId, i, ctx, pr) },
  brief: { title: () => "Content brief", run: (i, ctx, pr) => writeBrief(ctx.brandId, i, ctx, pr) },
  keywords: { title: () => "Keyword research", run: (i, ctx, pr) => keywordPrompts(ctx.brandId, i, ctx, pr) },
  reanalyze: { title: (i) => `Re-read answers (${i.days || 30} days)`, run: (i, ctx, pr) => reanalyze(ctx.brandId, i, ctx, pr) },
  mine: { title: (i) => `Buyer questions from ${i.kind || "text"}`, run: async (i, ctx, pr) => mine(await brand(ctx.brandId), i, ctx, pr) },
  variants: { title: (i) => `Prompt variants (${(i.promptIds || []).length})`, run: async (i, ctx, pr) => variants(await brand(ctx.brandId), i, ctx, pr) },
  dev_prompts: { title: () => "Coding-agent prompts", run: async (i, ctx) => { const b = await brand(ctx.brandId); const ps = await devPrompts(b, i, ctx); return { added: await addPromptRows(b, ps, "dev"), prompts: ps.length }; } },
  profiles: { title: () => "Third-party profiles", run: async (i, ctx, pr) => replan(ctx.brandId, await profiles(await brand(ctx.brandId), i, ctx, pr)) },
  compare: { title: () => "Why their page wins", run: async (i, ctx, pr) => comparePages(await brand(ctx.brandId), i, ctx, pr) },
  trace: { title: () => "Trace wrong claims", run: async (i, ctx, pr) => replan(ctx.brandId, await traceClaims(await brand(ctx.brandId), i, ctx, pr)) },
  outreach_build: { title: () => "Outreach list", run: async (i, ctx) => replan(ctx.brandId, await buildOutreach(await brand(ctx.brandId), i, ctx)) },
  outreach: { title: () => "Outreach: author + pitch", run: async (i, ctx, pr) => workOutreach(await brand(ctx.brandId), i, ctx, pr) },
  site: { title: () => "Site + crawler check", run: async (i, ctx, pr) => replan(ctx.brandId, await siteCheck(await brand(ctx.brandId), i, ctx, pr)) },
  plan: { title: () => "Action plan", run: async (i, ctx) => buildPlan(await brand(ctx.brandId)) },
  draft: { title: () => "Draft a fix", run: async (i, ctx, pr) => draftTask(await brand(ctx.brandId), i, ctx, pr) },
  recheck: { title: () => "Recheck a fix", run: async (i, ctx, pr) => recheckTask(await brand(ctx.brandId), i, ctx, pr, runPrompts, siteCheck) },
  agent_test: { title: (i) => `Coding-agent test (${i.model || "claude"})`, run: async (i, ctx, pr) => replan(ctx.brandId, await runAgentTest(await brand(ctx.brandId), i, ctx, pr)) },
  releases: { title: () => "Release watch", run: async (i, ctx) => releaseWatch(await brand(ctx.brandId), i) },
  threads: { title: () => "Read Reddit / YouTube threads", run: async (i, ctx, pr) => readThreads(await brand(ctx.brandId), i, ctx, pr) },
  outreach_check: { title: () => "Check pages after outreach", run: async (i, ctx, pr) => replan(ctx.brandId, await recheckOutreach(await brand(ctx.brandId), i, ctx, pr)) },
  code_sources: { title: () => "Find pages with old code", run: async (i, ctx, pr) => replan(ctx.brandId, await codeSources(await brand(ctx.brandId), i, ctx, pr)) },
  research_ideas: { title: () => "Research ideas", run: async (i, ctx, pr) => replan(ctx.brandId, await researchIdeas(await brand(ctx.brandId), i, ctx, pr)) },
  docs_audit: { title: () => "Docs audit for coding agents", run: async (i, ctx, pr) => replan(ctx.brandId, await docsAudit(await brand(ctx.brandId), i, ctx, pr)) },
  watch: { title: () => "Watch for changes", run: async (i, ctx, pr) => watch(await brand(ctx.brandId), i, ctx, pr, enqueue) },
  sync_replies: { title: () => "Sync outreach replies", run: async (i, ctx) => syncReplies(await brand(ctx.brandId)) },
};

// New package version → queue the agent tests (and the developer prompts) again.
async function releaseWatch(b, input = {}) {
  const r = await releases(b);
  const queued = [];
  if (r.moved.length && (b.devtool || {}).auto_test) {
    for (const t of await q("SELECT id FROM agent_tests WHERE brand_id = $1 AND active", [b.id])) queued.push((await enqueue("agent_test", { testId: t.id, model: "claude", release: r.moved }, b.id)).id);
    const dev = await q("SELECT id FROM prompts WHERE brand_id = $1 AND active AND audience = 'dev'", [b.id]);
    if (dev.length) queued.push((await enqueue("run", { promptIds: dev.map((x) => x.id), capped: true, release: r.moved }, b.id)).id);
  }
  return { ...r, queued };
}

// Re-read saved answers after brands, competitors or facts change (Haiku pass only, no new answers).
async function reanalyze(id, input, ctx, progress) {
  const b = await brand(id);
  const rows = await q(`SELECT a.id, a.text, a.sources, a.ok, p.prompt FROM answers a JOIN prompts p ON p.id = a.prompt_id WHERE a.brand_id = $1 AND a.ok AND a.day > current_date - $2::int`, [id, Math.max(1, Math.min(Number(input.days) || 30, 365))]);
  let done = 0, me = 0;
  const { lanes } = await import("./tools.mjs");
  await lanes(rows, 6, async (r) => {
    const m = match(b, r);
    const e = await enrich(b, r, m, ctx);
    await pool.query("UPDATE answers SET mentions=$2, others=$3, me=$4, me_position=$5, me_cited=$6, sentiment=$7, facts=$8, recs=$9, me_rec=$10, me_top=$11, confused=$12 WHERE id=$1",
      [r.id, JSON.stringify(e.mentions), JSON.stringify(e.others), e.me, e.me_position, m.me_cited, e.sentiment, JSON.stringify(e.facts), JSON.stringify(e.recs || []), e.me_rec ?? null, e.me_top ?? null, e.confused]);
    if (e.me) me++;
    progress(`answers ${++done} of ${rows.length}`);
  });
  return { answers: rows.length, mentioned: me };
}

async function homepage(domain, ctx) {
  const page = await call("serper:scrape", { url: `https://${domain}/`, includeMarkdown: true }, { ctx, ttlDays: 30 }).catch(() => null);
  return String((page && (page.markdown || page.text)) || "").slice(0, 8000);
}

// DataForSEO keyword research → candidate prompts with search volume. add: true inserts the picks.
async function keywordPrompts(id, input, ctx, progress) {
  const b = await brand(id);
  const topics = input.topics || (await q("SELECT name FROM topics WHERE brand_id = $1", [id])).map((t) => t.name).filter((t) => t !== "From Search Console");
  const r = await researchKeywords(b, { ...input, topics }, ctx, progress);
  const have = new Set((await q("SELECT lower(prompt) AS p FROM prompts WHERE brand_id = $1", [id])).map((x) => x.p));
  for (const c of r.candidates) c.tracked = have.has(c.keyword);
  if (input.add) r.added = await addPrompts(b, r.candidates.filter((c) => c.pick && !c.tracked).map((c) => ({ prompt: c.keyword, topic: c.topic || "Keywords", intent: c.intent, volume: c.volume, cpc: c.cpc, kd: c.kd })), "keywords");
  return r;
}

async function addPrompts(b, list, source) {
  let added = 0;
  for (const p of list) {
    const text = String(p.prompt || p).trim().slice(0, 500);
    if (text.length < 8) continue;
    let topicId = null;
    if (p.topic) {
      const t = await one(`INSERT INTO topics (brand_id, name) VALUES ($1,$2) ON CONFLICT (brand_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [b.id, String(p.topic).slice(0, 80)]);
      topicId = t.id;
    }
    const qt = qtypeOf(text);
    const r = await pool.query(`INSERT INTO prompts (brand_id, topic_id, prompt, persona, intent, source, volume, cpc, kd, qtype, funnel, branded) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
      [b.id, topicId, text, String(p.persona || "").slice(0, 80), String(p.intent || "").slice(0, 30), source, p.volume ?? null, p.cpc ?? null, p.kd ?? null, qt, ["top", "middle", "bottom"].includes(p.funnel) ? p.funnel : funnelOf(qt), isBranded(b, text)]);
    added += r.rowCount || 0;
  }
  return added;
}

const promptRules = `Rules: never name the business or any competitor. Write the way people talk to ChatGPT: full sentences, a real constraint (budget, team size, industry, location, tool they use now). Mix intents: "commercial" (best X for Y), "comparison" (alternatives, X vs Y without names), "problem" (how do I fix …), "informational" (what is …).`;

async function setupBrand(id, input, ctx, progress) {
  let b = await brand(id);
  progress("Search Console + GA4");
  const d = await detect(b.domain);
  await pool.query(`UPDATE brands SET gsc_schema = coalesce(gsc_schema, $2), gsc_site = coalesce(gsc_site, $3), ga4_schema = coalesce(ga4_schema, $4), ga4_property = coalesce(ga4_property, $5) WHERE id = $1`,
    [id, d.gsc_schema, d.gsc_site, d.ga4_schema, d.ga4_property]);
  progress("reading the homepage");
  const text = await homepage(b.domain, ctx);
  progress("about, facts, competitors");
  const j = await chatJson([{ role: "user", content:
`Business: ${b.name} (${b.domain})
Homepage:
"""
${text || "(could not read it; use what you know about the domain)"}
"""
Return JSON only:
{
  "about": "<2 plain sentences: what it sells, to whom>",
  "facts": ["<8-12 short facts an AI assistant should get right: category, main features, pricing model, who it is for, integrations, location>"],
  "aliases": ["<other names people use for the brand or product, max 3>"],
  "competitors": [{ "name": "<company>", "domain": "<domain.com>" }],
  "topics": ["<4-6 buying topics a customer researches before choosing a product like this, 2-4 words each>"],
  "personas": ["<2-3 buyer roles>"]
}
competitors: 5 real companies that sell a similar product to the same buyers.` }], { ctx, max_tokens: 1500, model: FAST_MODEL });
  const about = b.about || String(j.about || "").slice(0, 2000);
  const facts = b.facts || (j.facts || []).map((f) => `- ${f}`).join("\n").slice(0, 4000);
  const aliases = b.aliases.length ? b.aliases : (j.aliases || []).map(String).filter(Boolean).slice(0, 3);
  const competitors = b.competitors.length ? b.competitors : (j.competitors || []).filter((c) => c && c.name).slice(0, 6).map((c) => ({ name: String(c.name).slice(0, 80), domain: cleanDomain(c.domain), aliases: [] }));
  await pool.query("UPDATE brands SET about = $2, facts = $3, aliases = $4, competitors = $5 WHERE id = $1", [id, about, facts, aliases, JSON.stringify(competitors)]);
  b = await brand(id);
  const have = await one("SELECT count(*)::int AS n FROM prompts WHERE brand_id = $1", [id]);
  let added = 0;
  if (!have.n) {
    const topics = (input.topics && input.topics.length ? input.topics : j.topics || []).slice(0, 6);
    // Real search demand first: "best X for Y" keywords with volume (DataForSEO, ≈ 15-25 credits).
    if (input.keywords !== false) {
      const kr = await researchKeywords(b, { count: Number(input.keywordCount) || 20, topics, audiences: j.personas || [] }, ctx, progress).catch((e) => { console.error("keywords", e.message); return { candidates: [] }; });
      added += await addPrompts(b, kr.candidates.filter((c) => c.pick).map((c) => ({ prompt: c.keyword, topic: c.topic || topics[0], intent: c.intent, volume: c.volume, cpc: c.cpc, kd: c.kd })), "keywords");
    }
    // Then a few conversational prompts per topic: the long questions people ask ChatGPT.
    const per = Math.max(2, Math.round((Number(input.prompts) || 10) / Math.max(1, topics.length)));
    progress(`writing prompts for ${topics.length} topics`);
    const w = await chatJson([{ role: "user", content:
`Write ${per} prompts per topic that a real buyer would type into ChatGPT while researching a purchase like this. Keep each under 25 words. No years.
Business: ${b.name} (${b.domain}) — ${about}
Buyers: ${(j.personas || []).join(", ") || "(infer)"}
Topics: ${topics.join(" | ")}
${promptRules}
Return JSON only: {"prompts":[{"topic":"<one of the topics>","prompt":"...","persona":"<buyer role>","intent":"commercial|comparison|problem|informational","funnel":"top|middle|bottom"}]}` }], { ctx, max_tokens: 4000, model: FAST_MODEL });
    added += await addPrompts(b, (w.prompts || []).filter((p) => p && p.prompt), "ai");
    // Real searches from Search Console: long question-style queries with impressions.
    if (b.gsc_schema) {
      progress("Search Console questions");
      const sc = await searchConsole(b, { days: 90 }).catch(() => null);
      const brandTerms = [cleanDomain(b.domain).split(".")[0], b.name.toLowerCase(), ...b.aliases.map((a) => a.toLowerCase())];
      // Drop brand searches and lookups of a specific site (queries with a domain in them), then
      // keep only what a buyer of this product would ask an assistant.
      const cands = ((sc && sc.questions) || []).filter((x) => x.query.split(" ").length >= 5 && !/\b[a-z0-9-]+\.(com|io|ai|co|net|org|app)\b/i.test(x.query) && !brandTerms.some((t) => t && x.query.toLowerCase().includes(t))).slice(0, 60);
      let keep = [];
      if (cands.length) {
        const k = await chatJson([{ role: "user", content:
`Business: ${b.name} (${b.domain}) — ${about}
Google searches that reached its site:
${cands.map((x, i) => `${i}. ${x.query}`).join("\n")}

Pick up to 10 that a potential BUYER of this product would also ask ChatGPT while choosing a tool or service like it: questions about which tool, platform, service or approach to use for the problem this business solves. Skip definitions, how-to questions about other tools, local or one-off lookups, and queries not in the language of the business site. Fewer is fine; return an empty list if none fit.
Return JSON only: {"keep":[<index>, ...]}` }], { ctx, max_tokens: 300 }).catch(() => ({ keep: [] }));
        keep = (k.keep || []).map(Number).filter((i) => cands[i]).slice(0, 10).map((i) => cands[i]);
      }
      added += await addPrompts(b, keep.map((x) => ({ prompt: x.query, topic: "From Search Console", intent: "informational" })), "gsc");
    }
  }
  return { about, facts, aliases, competitors, ...d, promptsAdded: added };
}

async function writePrompts(id, input, ctx) {
  const b = await brand(id);
  const existing = (await q("SELECT prompt FROM prompts WHERE brand_id = $1 ORDER BY id DESC LIMIT 80", [id])).map((r) => r.prompt);
  const w = await chatJson([{ role: "user", content:
`Write ${Math.min(Number(input.count) || 10, 30)} new prompts (under 25 words each, no years) for the topic "${input.topic}" that a real buyer would type into ChatGPT.
Business: ${b.name} (${b.domain}) — ${b.about}
${input.persona ? `Buyer: ${input.persona}` : ""}
Do not repeat these:
${existing.slice(0, 40).join("\n")}
${promptRules}
Return JSON only: {"prompts":[{"prompt":"...","persona":"...","intent":"commercial|comparison|problem|informational","funnel":"top|middle|bottom"}]}` }], { ctx, max_tokens: 2500 });
  const added = await addPrompts(b, (w.prompts || []).map((p) => ({ ...p, topic: input.topic })), "ai");
  return { added };
}

// Today's answers for every active prompt × engine. Answers already saved today are skipped, so a
// retried or interrupted job finishes where it stopped.
export async function runPrompts(id, input, ctx, progress) {
  const b = await brand(id);
  const engines = ENGINES.filter((e) => (input.engines || b.engines).includes(e.id)).map((e) => e.id);
  let ps = await q(`SELECT * FROM prompts WHERE brand_id = $1 AND active ${input.promptIds ? "AND id = ANY($2::int[])" : ""} ORDER BY id`, input.promptIds ? [id, input.promptIds] : [id]);
  if (!ps.length) throw new Error("no active prompts");
  // Rotate schedule: today's seventh of the prompts (each prompt once a week).
  if (input.rotate) ps = ps.filter((p) => p.id % 7 === (input.slot ?? rotateSlot()));
  // Done today = answered, or a real "no answer" (no AI Overview, empty). Errors (batch failures,
  // timeouts) are retried by the next run. retryFailed also retries the real "no answer" ones.
  // Answers THIS job saved count as done on any date, so a run that crosses midnight UTC and then
  // restarts does not start over.
  const done = new Set((await q(`SELECT prompt_id, engine FROM answers WHERE brand_id = $1
    AND (day = current_date OR job_id = $3::bigint)
    AND (ok OR (NOT $2::boolean AND (error ILIKE 'no AI Overview%' OR error ILIKE 'empty answer%')))`, [id, !!input.retryFailed, ctx.jobId || 0])).map((r) => `${r.prompt_id}:${r.engine}`));
  // Batches an earlier attempt of THIS job started (the worker restarted): wait on them again.
  const byId = new Map(ps.map((p) => [p.id, p]));
  // Also batches of earlier runs of this brand that never finished saving (cloro keeps results 24 h).
  const open = await q(`SELECT id, run_id, items FROM batches WHERE status = 'started' AND created_at > now() - interval '20 hours'
    AND (job_id = $1 OR job_id IN (SELECT id FROM jobs WHERE brand_id = $2 AND kind IN ('run','recheck') AND status <> 'running'))
    ORDER BY id`, [ctx.jobId || 0, id]);
  const resume = [], inFlight = new Set();
  for (const r of open) {
    const all = r.items.map((x) => ({ prompt: byId.get(x.prompt_id) || null, engine: x.engine }));
    const chunk = all.filter((x) => x.prompt);
    if (chunk.length !== r.items.length) {
      // Prompts deleted or not in this run: wait on it only from its own job.
      continue;
    }
    if (ctx.jobId) await pool.query("UPDATE batches SET job_id = $2 WHERE id = $1", [r.id, ctx.jobId]);
    for (const x of r.items) inFlight.add(`${x.prompt_id}:${x.engine}`);
    const pend = String(r.run_id).startsWith("pending:");
    resume.push({ runId: pend ? null : r.run_id, key: pend ? r.run_id.slice(8) : null, chunk });
  }
  const items = [];
  for (const p of ps) for (const e of engines) if (engineFits(e, p) && !inFlight.has(`${p.id}:${e}`) && (input.force || !done.has(`${p.id}:${e}`))) items.push({ prompt: p, engine: e });
  // Scheduled and agent-started runs stay inside the brand's daily credit limit (whole prompts only).
  // The limit keeps whole prompts in order, so put the prompts answered longest ago (or never) first: a run cut
  // short today starts tomorrow with the ones left out, not with the same low prompt ids again.
  let dropped = 0;
  if (input.capped) {
    const last = new Map((await q("SELECT prompt_id, max(at) AS at FROM answers WHERE brand_id = $1 AND ok GROUP BY prompt_id", [id])).map((r) => [r.prompt_id, new Date(r.at).getTime()]));
    items.sort((x, y) => (last.get(x.prompt.id) || 0) - (last.get(y.prompt.id) || 0) || x.prompt.id - y.prompt.id);
    const fit = await fitToCap(b, items);
    dropped = fit.dropped;
    items.length = 0; items.push(...fit.items);
    if (dropped) progress(`daily limit: ${dropped} answers left for tomorrow`);
  }
  if (!items.length && !resume.length) return { answers: 0, skipped: ps.length * engines.length, overLimit: dropped };
  let saved = 0, failed = 0, me = 0;
  const pending = [];
  await ask(b, items, ctx, async (item, a) => {
    // Matching is instant; the Haiku pass runs alongside, at most 6 at a time.
    const job = (async () => {
      const m = a.ok ? match(b, a) : { mentions: [], me: false, me_position: null, me_cited: false };
      const e = a.ok ? await enrich(b, { ...a, prompt: item.prompt.prompt }, m, ctx) : { mentions: [], others: [], sentiment: null, facts: [], me: false, me_position: null, recs: [], me_rec: null, me_top: null, confused: null };
      m.me = e.me; m.me_position = e.me_position;
      // Developer prompts: the packages, versions and API calls the answer tells people to use.
      const code = a.ok && item.prompt.audience === "dev" ? await checkCode(b, a.text).catch(() => []) : [];
      await pool.query(`INSERT INTO answers (job_id, brand_id, prompt_id, engine, day, ok, text, sources, fanout, entities, mentions, others, me, me_position, me_cited, sentiment, facts, error, at, recs, me_rec, me_top, confused, code, country, model)
        VALUES ($1,$2,$3,$4,current_date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,now(),$18,$19,$20,$21,$22,$23,$24)
        ON CONFLICT (prompt_id, engine, day) DO UPDATE SET job_id=$1, ok=$5, text=$6, sources=$7, fanout=$8, entities=$9, mentions=$10, others=$11, me=$12, me_position=$13, me_cited=$14, sentiment=$15, facts=$16, error=$17, at=now(), recs=$18, me_rec=$19, me_top=$20, confused=$21, code=$22, country=$23, model=$24`,
        [ctx.jobId, id, item.prompt.id, item.engine, a.ok, String(a.text || "").slice(0, 20000), JSON.stringify(a.sources || []), a.fanout || [], a.entities || [],
         JSON.stringify(e.mentions), JSON.stringify(e.others), m.me, m.me_position, m.me_cited, e.sentiment, JSON.stringify(e.facts), a.error || null,
         JSON.stringify(e.recs || []), e.me_rec ?? null, e.me_top ?? null, e.confused || null, JSON.stringify(code), countryOf(item.prompt, b), String(a.model || "").slice(0, 80)]);
      if (a.ok) saved++; else failed++;
      if (m.me) me++;
    })().catch((err) => { failed++; console.error("save answer", err.message); });
    pending.push(job);
    while (pending.length > 6) await pending.shift();
  }, progress, ctx.stopped, {
    resume,
    saving: (key, chunk) => ctx.jobId && pool.query("INSERT INTO batches (job_id, run_id, items, tasks) VALUES ($1,$2,$3,$4)", [ctx.jobId, `pending:${key}`, JSON.stringify(chunk.map((x) => ({ prompt_id: x.prompt.id, engine: x.engine }))), chunk.length]),
    saved: (runId, chunk, key) => ctx.jobId && pool.query("UPDATE batches SET run_id = $3 WHERE job_id = $1 AND run_id = $2", [ctx.jobId, `pending:${key}`, runId]),
    // Wait for the answers still being saved before a batch counts as done.
    finished: async (runId, status) => { if (status === "done") await Promise.all(pending.slice()); return ctx.jobId && pool.query("UPDATE batches SET status = $3, finished_at = now() WHERE job_id = $1 AND run_id = $2", [ctx.jobId, runId, status]); },
  });
  await Promise.all(pending);
  if (ctx.stopped && (await ctx.stopped())) throw new Error(`stopped by user after ${saved} answers`);
  return { answers: saved, failed, mentioned: me, visibility: saved ? Math.round((me / saved) * 100) : 0, engines, prompts: ps.length, overLimit: dropped };
}

async function writeBrief(id, input, ctx, progress) {
  const b = await brand(id);
  const p = await one("SELECT * FROM prompts WHERE id = $1 AND brand_id = $2", [input.promptId, id]);
  if (!p) throw new Error("prompt not found");
  const opp = (await opportunities(b, { days: 30 })).find((o) => o.id === p.id);
  const ans = await q(`SELECT engine, text, sources FROM answers WHERE prompt_id = $1 AND ok ORDER BY day DESC LIMIT 4`, [p.id]);
  progress("writing the brief");
  const out = await chat(WRITE_MODEL, [{ role: "user", content:
`You are an AEO (answer engine optimization) strategist. AI assistants answer this buyer prompt without naming ${b.name}.

Prompt: ${p.prompt}
${b.name} (${b.domain}): ${b.about}
Facts:
${b.facts}
Brands the answers name instead: ${opp ? opp.lostTo.join(", ") : "(see answers)"}
Pages the answers cite most: ${opp ? opp.topSources.map((s) => s.url).join(", ") : ""}

Recent answers:
${ans.map((a) => `--- ${a.engine}\n${a.text.slice(0, 2500)}`).join("\n")}

Write a short content brief in markdown:
1. Why ${b.name} is missing (one paragraph, from the answers above).
2. The page to create or update on ${b.domain}: title, URL slug, H2 outline, the exact facts and comparisons it must state, FAQ questions (5).
3. Off-site moves: which cited sites to pitch (review sites, lists, Reddit/YouTube threads) and what to ask for.
4. How to check it worked (which prompt + engine to watch).
Plain words. No filler.` }], { ctx, max_tokens: 2500 });
  const r = await one("INSERT INTO briefs (brand_id, prompt_id, title, body) VALUES ($1,$2,$3,$4) RETURNING *", [id, p.id, p.prompt.slice(0, 200), out.text]);
  return { briefId: r.id, body: out.text };
}

export async function enqueue(kind, input, brandId = null) {
  if (!KINDS[kind]) throw new Error(`unknown job kind ${kind}`);
  const title = String(KINDS[kind].title(input) || kind).slice(0, 200);
  return one("INSERT INTO jobs (brand_id, kind, title, input) VALUES ($1,$2,$3,$4) RETURNING *", [brandId, kind, title, JSON.stringify(input)]);
}

export async function runJob(job) {
  // stopped(): the Stop button sets status 'cancelled'; checked at most every 3 s.
  let checkedAt = 0, cancelled = false;
  const stopped = async () => {
    if (cancelled || Date.now() - checkedAt < 3000) return cancelled;
    checkedAt = Date.now();
    const r = await one("SELECT status FROM jobs WHERE id = $1", [job.id]).catch(() => null);
    cancelled = !!r && r.status === "cancelled";
    return cancelled;
  };
  const ctx = { jobId: job.id, brandId: job.brand_id, stopped };
  let last = 0;
  const progress = (s) => { const now = Date.now(); if (now - last < 700) return; last = now; pool.query("UPDATE jobs SET progress = $2, heartbeat_at = now() WHERE id = $1", [job.id, `${s} · ${Math.round(process.memoryUsage().rss / 1e6)} MB`.slice(0, 200)]).catch(() => {}); };
  const beat = setInterval(() => pool.query("UPDATE jobs SET heartbeat_at = now() WHERE id = $1", [job.id]).catch(() => {}), 15000);
  try {
    const result = await KINDS[job.kind].run(job.input, ctx, progress);
    await pool.query("UPDATE jobs SET status = 'done', result = $2, progress = '', finished_at = now() WHERE id = $1 AND status = 'running'", [job.id, JSON.stringify(result)]);
    return result;
  } catch (e) {
    console.error("job", job.id, job.kind, e);
    await pool.query("UPDATE jobs SET status = CASE WHEN status = 'cancelled' THEN 'cancelled' ELSE 'error' END, error = $2, finished_at = now() WHERE id = $1", [job.id, String((e && e.message) || e).slice(0, 1000)]);
    throw e;
  } finally { clearInterval(beat); }
}

// Claim the next queued job (or one whose worker died: no heartbeat for 3 minutes).
// Paid answer runs of one brand go one at a time: two at once would read the same missing answers and the same
// credits left today, then both buy them.
const PAID = "('run','recheck')";
export async function claim() {
  return one(`UPDATE jobs SET status = 'running', started_at = coalesce(started_at, now()), heartbeat_at = now()
    WHERE id = (SELECT j.id FROM jobs j WHERE (j.status = 'queued' OR (j.status = 'running' AND j.heartbeat_at < now() - interval '3 minutes'))
                  AND NOT (j.kind IN ${PAID} AND j.brand_id IS NOT NULL AND EXISTS (SELECT 1 FROM jobs r WHERE r.brand_id = j.brand_id AND r.kind IN ${PAID}
                    AND r.status = 'running' AND r.id <> j.id AND r.heartbeat_at >= now() - interval '3 minutes'))
                ORDER BY j.id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
}

export function startWorker(slots = 3) {
  let active = 0;
  const tick = async () => {
    try {
      while (active < slots) {
        const job = await claim();
        if (!job) break;
        active++;
        runJob(job).catch(() => {}).finally(() => { active--; });
      }
    } catch (e) { console.error("worker", e.message); }
    setTimeout(tick, 1000);
  };
  tick();
}

// The daily cron job: per brand schedule (off | daily | weekly | rotate), at most one scheduled run a
// day, always inside the brand's daily credit limit.
export async function scheduled(now = new Date()) {
  const out = [];
  for (const b of await q("SELECT * FROM brands WHERE schedule <> 'off' ORDER BY id")) {
    if (b.schedule === "weekly" && now.getUTCDay() !== Number(b.weekday)) continue;
    if (!(await one("SELECT 1 FROM prompts WHERE brand_id = $1 AND active LIMIT 1", [b.id]))) continue;
    if (await one("SELECT 1 FROM jobs WHERE brand_id = $1 AND kind = 'run' AND created_at > now() - interval '20 hours' AND (input->>'scheduled')::boolean", [b.id])) continue;
    const input = { scheduled: true, capped: true };
    if (b.schedule === "rotate") Object.assign(input, { rotate: true, slot: rotateSlot(now) });
    out.push(await enqueue("run", input, b.id));
  }
  // The daily watch (alerts, reruns) and reply sync, opt-in per brand. Runs after the day's run has been queued,
  // so a model change seen today reruns tomorrow at the latest.
  for (const b of await q("SELECT * FROM brands WHERE (alerts->>'on')::boolean ORDER BY id")) {
    if (!(await one("SELECT 1 FROM jobs WHERE brand_id = $1 AND kind = 'watch' AND created_at > now() - interval '20 hours'", [b.id]))) out.push(await enqueue("watch", { scheduled: true }, b.id));
    if (process.env.INSTANTLY_API_KEY && (await one("SELECT 1 FROM outreach WHERE brand_id = $1 AND status = 'sent' LIMIT 1", [b.id]))) out.push(await enqueue("sync_replies", { scheduled: true }, b.id));
  }
  // Weekly site + crawler check (Mondays) and the daily release watch, both opt-in per brand.
  for (const b of await q("SELECT * FROM brands WHERE site_weekly OR (devtool->>'watch')::boolean ORDER BY id")) {
    if (b.site_weekly && now.getUTCDay() === 1 && !(await one("SELECT 1 FROM jobs WHERE brand_id = $1 AND kind = 'site' AND created_at > now() - interval '20 hours'", [b.id]))) out.push(await enqueue("site", { scheduled: true, rendered: !!b.site_rendered }, b.id));
    if (b.devtool && b.devtool.watch && (b.devtool.packages || []).length && !(await one("SELECT 1 FROM jobs WHERE brand_id = $1 AND kind = 'releases' AND created_at > now() - interval '20 hours'", [b.id]))) out.push(await enqueue("releases", { scheduled: true }, b.id));
  }
  return out;
}
