// MCP server at POST /mcp (JSON-RPC, streamable HTTP, plain JSON replies, no sessions).
// The gateway lets /mcp through without a Graphed login, so every request needs a bearer token
// made on the Agent access page. Only the token's hash is stored.
import { createHash, randomBytes } from "node:crypto";
import { pool, q, one } from "./db.mjs";
import { enqueue, brand as brandById } from "./jobs.mjs";
import { cleanDomain, isBranded } from "./analyze.mjs";
import { overview, promptTable, citations, sentimentReport, opportunities } from "./metrics.mjs";
import { aiTraffic, searchConsole, joinPages } from "./warehouse.mjs";
import { runEstimate } from "./budget.mjs";
import { dimensions, openQuestions, apiVsApp, changes, codeReport } from "./metrics.mjs";
import { botReport } from "./logs.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
export async function createToken(name) {
  const token = "aiv_" + randomBytes(24).toString("hex");
  const row = await one("INSERT INTO api_tokens (name, prefix, hash) VALUES ($1, $2, $3) RETURNING id, name, prefix, created_at", [String(name || "Agent").slice(0, 80), token.slice(0, 10), sha(token)]);
  return { ...row, token };
}
export const listTokens = () => q("SELECT id, name, prefix, created_at, last_used_at FROM api_tokens ORDER BY id");
export const revokeToken = (id) => pool.query("DELETE FROM api_tokens WHERE id = $1", [id]);
async function tokenOf(req) {
  const m = String(req.headers.authorization || "").match(/^Bearer\s+(aiv_[0-9a-f]{48})$/);
  if (!m) return null;
  return one("UPDATE api_tokens SET last_used_at = now() WHERE hash = $1 RETURNING id, name", [sha(m[1])]);
}

// Wait up to waitMs for a job; return it as it is then (the agent polls get_job for the rest).
async function runAndWait(kind, input, brandId, waitMs = 45000) {
  const j = await enqueue(kind, input, brandId);
  const t0 = Date.now();
  for (;;) {
    const cur = await one("SELECT * FROM jobs WHERE id = $1", [j.id]);
    if (!cur || ["done", "error", "cancelled"].includes(cur.status) || Date.now() - t0 > waitMs) return cur;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
const head = (rows, n = 25) => (rows || []).slice(0, n);
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));
const jobOut = (j) => {
  if (!j) return { error: "job not found" };
  const base = { job_id: Number(j.id), kind: j.kind, status: j.status, credits: Math.round(j.credits * 100) / 100 };
  if (j.status === "done") return { ...base, result: j.result };
  if (j.status === "error" || j.status === "cancelled") return { ...base, error: j.error };
  return { ...base, progress: j.progress, note: "Still running. Call get_job with this job_id in a little while (a full run can take minutes to hours)." };
};
const brandOf = async (a) => { if (!a.brand_id) throw new Error("brand_id is required (list_brands shows the ids)"); return brandById(Number(a.brand_id)); };
const S = (props, required = []) => ({ type: "object", properties: props, required });
const str = (d) => ({ type: "string", description: d }), int = (d) => ({ type: "integer", description: d });
const DAYS = { days: int("Window in days, default 7") };

export const TOOLS = [
  { name: "list_brands", description: "Tracked brands with their domain, schedule, daily credit limit, engines and active prompt count. Free.", input: S({}),
    run: () => q("SELECT b.id, b.name, b.domain, b.schedule, b.daily_cap, b.engines, b.country, (SELECT count(*)::int FROM prompts p WHERE p.brand_id = b.id AND p.active) AS prompts, (SELECT max(day)::text FROM answers a WHERE a.brand_id = b.id) AS last_day FROM brands b ORDER BY b.id") },
  { name: "create_brand", description: "Add a brand to track. Setup reads the homepage, writes about + facts, picks competitors and topics, researches 'best X for Y' keywords with volume (DataForSEO), writes conversational prompts and finds Search Console + GA4 in the warehouse (≈ 30 credits). Nothing runs on a schedule until you set one.", input: S({ domain: str("example.com"), name: str("Brand name (optional)"), competitors: { type: "array", items: { type: "string" }, description: "Lines like 'Name, domain.com' (optional; setup suggests some)" }, topics: { type: "array", items: { type: "string" }, description: "Buying topics (optional)" } }, ["domain"]),
    run: async (a) => {
      const d = cleanDomain(a.domain);
      if (!d.includes(".")) throw new Error("domain must look like example.com");
      const comps = (a.competitors || []).map((l) => { const parts = String(l).split(/\s*[,|]\s*/).filter(Boolean); const dom = parts.find((x) => /\.[a-z]{2,}$/i.test(x)) || ""; return { name: (parts.find((x) => x !== dom) || dom.split(".")[0]).slice(0, 80), domain: cleanDomain(dom), aliases: [] }; }).slice(0, 10);
      const b = await one("INSERT INTO brands (name, domain, competitors) VALUES ($1, $2, $3) RETURNING *", [String(a.name || d.split(".")[0]).slice(0, 120), d, JSON.stringify(comps)]);
      const j = await runAndWait("setup", { topics: a.topics || [] }, b.id, 50000);
      return { brand_id: b.id, setup: jobOut(j) };
    } },
  { name: "overview", description: "Visibility (% of unbranded answers that name the brand), share of voice, average position, sentiment, cited %, demand-weighted visibility, per engine, per topic, competitors, and untracked brands the engines name. Free.", input: S({ brand_id: int("Brand id"), ...DAYS, engine: str("chatgpt | aio | aimode | gemini | copilot | perplexity | claude (optional)") }, ["brand_id"]),
    run: async (a) => { const o = await overview(await brandOf(a), { days: a.days || 7, engine: a.engine || null }); return { days: o.days, last_run: o.lastRun, kpis: o.kpis, previous: o.prev, engines: o.engines.map((e) => pick(e, ["id", "name", "answers", "visibility", "sov", "position", "cited"])), brands: o.brands, topics: o.topics.filter((t) => t.answers).map((t) => pick(t, ["name", "prompts", "answers", "visibility", "cited"])), untracked_brands: head(o.discovered, 15) }; } },
  { name: "prompts", description: "Every prompt with topic, source (keywords | gsc | ai | manual), Google volume, visibility over the window, the brand named most instead, and the latest result per engine (position, 0 = not named, null = no answer). Free.", input: S({ brand_id: int("Brand id"), ...DAYS, worst_first: { type: "boolean", description: "Sort by lowest visibility first (default true)" }, limit: int("Default 100") }, ["brand_id"]),
    run: async (a) => { const rows = await promptTable(await brandOf(a), { days: a.days || 7 }); rows.sort((x, y) => (a.worst_first === false ? y.visibility - x.visibility : x.visibility - y.visibility)); return { total: rows.length, prompts: head(rows, Math.min(a.limit || 100, 1000)).map((p) => pick(p, ["id", "prompt", "topic", "source", "branded", "funnel", "qtype", "country", "audience", "lang", "volume", "answers", "visibility", "recommended", "position", "leader", "lostTo", "latest", "active"])) }; } },
  { name: "answers", description: "The saved answers of one prompt on one day (default: latest), per engine: text, sources, named brands with position and sentiment, wrong claims. Free.", input: S({ prompt_id: int("Prompt id"), day: str("YYYY-MM-DD (optional)"), max_chars: int("Answer text per engine, default 3000") }, ["prompt_id"]),
    run: async (a) => {
      const p = await one("SELECT * FROM prompts WHERE id = $1", [a.prompt_id]);
      if (!p) throw new Error("prompt not found");
      const rows = await q(`SELECT engine, day::text AS day, ok, left(text, $3) AS text, sources, mentions, me, me_position, me_cited, sentiment, facts, error FROM answers WHERE prompt_id = $1 AND ${a.day ? "day = $2::date" : "day = (SELECT max(day) FROM answers WHERE prompt_id = $1) AND $2::text IS NULL"} ORDER BY engine`, [p.id, a.day || null, Math.min(a.max_chars || 3000, 20000)]);
      return { prompt: p.prompt, answers: rows.map((r) => ({ ...r, sources: head(r.sources, 12).map((s) => s.url) })) };
    } },
  { name: "add_prompts", description: "Add prompts to track (one per item). They run on the next scheduled or manual run.", input: S({ brand_id: int("Brand id"), prompts: { type: "array", items: { type: "string" } }, topic: str("Topic name (optional)") }, ["brand_id", "prompts"]),
    run: async (a) => {
      const b = await brandOf(a);
      const t = a.topic ? await one(`INSERT INTO topics (brand_id, name) VALUES ($1,$2) ON CONFLICT (brand_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [b.id, String(a.topic).slice(0, 80)]) : null;
      let added = 0;
      const { qtypeOf, funnelOf } = await import("./research.mjs");
      for (const s of (a.prompts || []).map((x) => String(x).trim()).filter((x) => x.length >= 8).slice(0, 500)) { const qt = qtypeOf(s); added += (await pool.query("INSERT INTO prompts (brand_id, topic_id, prompt, source, qtype, funnel, branded) VALUES ($1,$2,$3,'manual',$4,$5,$6) ON CONFLICT DO NOTHING", [b.id, t && t.id, s.slice(0, 500), qt, funnelOf(qt), isBranded(b, s)])).rowCount || 0; }
      return { added };
    } },
  { name: "keyword_research", description: "Find real 'best X for Y' / 'X for Y' Google searches with monthly volume (DataForSEO) and pick the ones the brand's buyers type (≈ 25-30 credits). add = true tracks the picks as prompts.", input: S({ brand_id: int("Brand id"), seeds: { type: "array", items: { type: "string" }, description: "Category terms (optional)" }, audiences: { type: "array", items: { type: "string" }, description: "Industries / roles for the 'for Y' part (optional)" }, count: int("Picks, default 25"), add: { type: "boolean" } }, ["brand_id"]),
    run: async (a) => { const b = await brandOf(a); const j = await runAndWait("keywords", { seeds: a.seeds || [], audiences: a.audiences || [], count: a.count || 25, add: !!a.add }, b.id, 50000); const o = jobOut(j); if (o.result) o.result = { seeds: o.result.seeds, picked: o.result.picked, added: o.result.added, picks: o.result.candidates.filter((c) => c.pick).map((c) => pick(c, ["keyword", "volume", "cpc", "topic", "tracked"])) }; return o; } },
  { name: "estimate_run", description: "Credits a run of all active prompts would cost on the brand's engines, and what is left of today's credit limit. Free.", input: S({ brand_id: int("Brand id") }, ["brand_id"]),
    run: async (a) => runEstimate(await brandOf(a)) },
  { name: "run_prompts", description: "Ask every active prompt (or prompt_ids) on the brand's engines now. Costs ≈ the estimate_run figure and stops at the brand's daily credit limit (whole prompts; the rest waits for the next run). Answers already saved today are skipped. Returns a job_id; a full run can take minutes to hours, so poll get_job.", input: S({ brand_id: int("Brand id"), prompt_ids: { type: "array", items: { type: "integer" } }, engines: { type: "array", items: { type: "string" } } }, ["brand_id"]),
    run: async (a) => { const b = await brandOf(a); const input = { capped: true }; if (a.prompt_ids && a.prompt_ids.length) input.promptIds = a.prompt_ids.map(Number); if (a.engines && a.engines.length) input.engines = a.engines; const j = await enqueue("run", input, b.id); return { job_id: Number(j.id), status: j.status, estimate: await runEstimate(b, input.promptIds ? input.promptIds.length : null) }; } },
  { name: "citations", description: "Domains and pages the engines cite, by type (you, competitor, editorial, ugc, review, reference); outreach = sites cited in answers that name a competitor and not the brand; the brand's own cited pages. Free.", input: S({ brand_id: int("Brand id"), ...DAYS }, ["brand_id"]),
    run: async (a) => { const c = await citations(await brandOf(a), { days: a.days || 7 }); return { answers: c.answers, types: c.types, top_domains: head(c.domains, 30), outreach: head(c.outreach, 30), your_pages: head(c.yourPages, 30).map((u) => pick(u, ["url", "answers", "engines"])) }; } },
  { name: "sentiment", description: "What answers that name the brand say about it (positive / neutral / negative with a reason) and claims that contradict its ground-truth facts. Free.", input: S({ brand_id: int("Brand id"), days: int("Default 30") }, ["brand_id"]),
    run: async (a) => { const s = await sentimentReport(await brandOf(a), { days: a.days || 30 }); return { mentions: s.mentions, positive: s.positive, neutral: s.neutral, negative: s.negative, wrong_claims: head(s.facts, 30), negative_examples: head(s.why.filter((w) => w.sentiment === "negative"), 15) }; } },
  { name: "opportunities", description: "Prompts where competitors are named and the brand is named in under a third of answers, with the pages those answers cite. Free.", input: S({ brand_id: int("Brand id"), days: int("Default 14") }, ["brand_id"]),
    run: async (a) => (await opportunities(await brandOf(a), { days: a.days || 14 })).slice(0, 40).map((o) => ({ ...pick(o, ["id", "prompt", "topic", "volume", "visibility", "lostTo"]), cited: o.topSources.map((s) => s.url) })) },
  { name: "ai_traffic", description: "From the Graphed warehouse (free): GA4 sessions, key events and revenue from AI assistants, AI landing pages; Search Console clicks / impressions and question queries; and the brand's pages joined three ways: times cited in AI answers, AI sessions (GA4) and Google clicks (Search Console).", input: S({ brand_id: int("Brand id"), days: int("Default 28") }, ["brand_id"]),
    run: async (a) => {
      const b = await brandOf(a), days = a.days || 28;
      const [ga, sc, ci] = await Promise.all([aiTraffic(b, { days }).catch((e) => ({ connected: false, error: e.message })), searchConsole(b, { days }).catch((e) => ({ connected: false, error: e.message })), citations(b, { days: Math.min(days, 90) })]);
      return { ga4: ga.connected ? { totals: ga.totals, assistants: ga.assistants, landing: head(ga.landing, 20) } : ga, search_console: sc.connected ? { totals: sc.totals, questions: head(sc.questions, 25) } : pick(sc, ["connected", "error"]), pages: head(joinPages(ci.yourPages, ga, sc), 40) };
    } },
  { name: "action_plan", description: "The ranked action plan: every finding (prompts lost, open questions, wrong facts, AI confusing the brand with another company, cited-but-not-recommended pages, outreach, profiles, blocked crawlers, no-JS pages, dead cited URLs, pricing, docs, coding-agent failures) as a task with impact 0-100, status and draft. rebuild = true recomputes it first (free).", input: S({ brand_id: int("Brand id"), status: str("open | drafted | approved | shipped | done | dismissed | all (default: not done)"), rebuild: { type: "boolean" }, limit: int("Default 40") }, ["brand_id"]),
    run: async (a) => { const b = await brandOf(a); if (a.rebuild) { const { buildPlan } = await import("./plan.mjs"); await buildPlan(b); } const st = a.status || null; const rows = await q(`SELECT id, kind, area, title, detail, impact, effort, status, url, prompt_ids, left(draft, 400) AS draft_start, baseline, after FROM tasks WHERE brand_id = $1 ${st === "all" ? "" : st ? "AND status = $2" : "AND status NOT IN ('done','dismissed')"} ORDER BY impact DESC LIMIT ${Math.min(a.limit || 40, 300)}`, st && st !== "all" ? [b.id, st] : [b.id]); return { tasks: rows }; } },
  { name: "task", description: "One task in full, with its draft fix. Free.", input: S({ task_id: int("Task id") }, ["task_id"]), run: async (a) => one("SELECT * FROM tasks WHERE id = $1", [a.task_id]) },
  { name: "draft_fix", description: "Have Sonnet write the fix for a task (page, comparison, rewrite, robots.txt + CDN steps, correction email, pitch, reply, docs change). ≈ 3-6 credits. Returns a job_id.", input: S({ task_id: int("Task id") }, ["task_id"]),
    run: async (a) => { const t = await one("SELECT brand_id FROM tasks WHERE id = $1", [a.task_id]); if (!t) throw new Error("task not found"); return jobOut(await runAndWait("draft", { taskId: a.task_id }, t.brand_id, 50000)); } },
  { name: "update_task", description: "Change a task: status (approved after review, shipped with shipped_url, dismissed, open) or the draft text. Shipping saves the linked prompts' numbers as the baseline for a recheck.", input: S({ task_id: int("Task id"), status: str("open | drafted | approved | shipped | done | dismissed"), draft: str("New draft text (optional)"), shipped_url: str("Where it went live (with status shipped)") }, ["task_id"]),
    run: async (a) => { const t = await one("SELECT * FROM tasks WHERE id = $1", [a.task_id]); if (!t) throw new Error("task not found"); if (a.status === "shipped") { const { shipTask } = await import("./plan.mjs"); return shipTask(await brandById(t.brand_id), t.id, a.shipped_url); } return one("UPDATE tasks SET status = coalesce($2, status), draft = coalesce($3, draft), updated_at = now() WHERE id = $1 RETURNING id, status", [t.id, a.status || null, a.draft ?? null]); } },
  { name: "recheck_task", description: "Run a shipped task's prompts again (costs like run_prompts for those prompts, held to the brand's daily credit limit) or the site check (free) and compare with the baseline. Returns a job_id.", input: S({ task_id: int("Task id") }, ["task_id"]),
    run: async (a) => { const t = await one("SELECT brand_id FROM tasks WHERE id = $1", [a.task_id]); if (!t) throw new Error("task not found"); const j = await enqueue("recheck", { taskId: a.task_id, capped: true }, t.brand_id); return { job_id: Number(j.id) }; } },
  { name: "start_job", description: "Start a research job (returns a job_id; poll get_job). kinds: site (robots.txt + AI-bot user agents + Cloudflare blocks + no-JS text + llms.txt + pricing + sitemap / canonicals / noindex + dead cited URLs + docs freshness; free), profiles (G2/Capterra/GitHub/Crunchbase/... outdated facts + description consistency; ≈ 3-6 credits), trace (wrong claims → the cited page that says them; ≈ 0.4 per page), outreach_build (list articles + threads cited without the brand; free), outreach {id} (author + email + pitch; ≈ 1-3), compare {promptId | theirUrl, yourUrl} (why their page wins; ≈ 4), mine {kind: calls|tickets|chats|reviews|reddit, text?} (buyer questions → prompts; ≈ 1-4), variants {promptIds, dims: [lang, persona, budget, use_case, qtype], countries} (≈ 0.3 per prompt), dev_prompts (coding-agent prompts; ≈ 1), agent_test {testId, model: claude|gpt|gemini} (Claude Code in a sandbox does the task from the docs; ≈ 20-80 credits), releases (npm/PyPI versions; free), reanalyze {days}, threads (read Reddit / YouTube threads; ≈ 0.3 each), outreach_check (did pages change after a send; ≈ 0.4 each), code_sources (pages with the old code agents copy; ≈ 0.1 a search), research_ideas (original studies AI will cite; ≈ 4), docs_audit (docs scored for coding agents; ≈ 3), watch (alerts: model changes, moves, new brands, competitor pages; free), sync_replies (Instantly replies; free). agent_test models: claude, codex, cursor, gpt, gemini.", input: S({ brand_id: int("Brand id"), kind: str("Job kind"), input: { type: "object", description: "Job input" } }, ["brand_id", "kind"]),
    run: async (a) => { const b = await brandOf(a); const ok = ["site", "profiles", "trace", "outreach_build", "outreach", "compare", "mine", "variants", "dev_prompts", "agent_test", "releases", "reanalyze", "plan", "threads", "outreach_check", "code_sources", "research_ideas", "docs_audit", "watch", "sync_replies"]; if (!ok.includes(a.kind)) throw new Error(`kind must be one of ${ok.join(", ")}`); const j = await enqueue(a.kind, a.input || {}, b.id); return { job_id: Number(j.id), status: j.status }; } },
  { name: "site_report", description: "The latest site + crawler check: robots.txt per AI bot, which bots the server / CDN refuses, words without JavaScript, llms.txt, pricing in the HTML, sitemap URL problems, dead cited URLs, freshness, and the issue list. Free.", input: S({ brand_id: int("Brand id") }, ["brand_id"]),
    run: async (a) => { const b = await brandOf(a); const r = await one("SELECT id, at, data, issues FROM site_checks WHERE brand_id = $1 ORDER BY id DESC LIMIT 1", [b.id]); if (!r) return { note: "No check yet: start_job kind site (free)." }; const d = r.data; return { at: r.at, issues: r.issues, robots: d.robots && d.robots.bots.map((x) => ({ bot: x.bot, use: x.use, root: x.paths[0].allowed })), blocked: (d.crawlers || []).filter((c) => c.blocked), llms: d.llms, pricing: d.pricing, pages: d.pages, fresh: d.fresh, sitemap: d.sitemap, dead_cited: (d.cited || []).filter((c) => c.status !== 200) }; } },
  { name: "bot_logs", description: "AI bot hits from uploaded / shipped server logs: per bot (training, search, live fetch), per day, top paths, error paths, sitemap pages no bot fetched. Free.", input: S({ brand_id: int("Brand id"), days: int("Default 30") }, ["brand_id"]),
    run: async (a) => { const r = await botReport(await brandOf(a), { days: a.days || 30 }); return { ...r, paths: head(r.paths, 40), errors: head(r.errors, 30), never: head(r.never, 40), byDay: undefined }; } },
  { name: "breakdown", description: "Visibility, recommended % and first-pick % split by question type (best / vs / alternatives / pricing / howto), plain vs jargon wording (with pairs), persona, budget, country, use case, funnel, audience and engine. Free.", input: S({ brand_id: int("Brand id"), days: int("Default 30") }, ["brand_id"]),
    run: async (a) => dimensions(await brandOf(a), { days: a.days || 30 }) },
  { name: "open_questions", description: "Prompts where no product is recommended, or no brand wins a third of answers: the easiest to own. Free.", input: S({ brand_id: int("Brand id"), days: int("Default 30") }, ["brand_id"]),
    run: async (a) => head(await openQuestions(await brandOf(a), { days: a.days || 30 }), 50) },
  { name: "api_vs_app", description: "ChatGPT app vs OpenAI API and Gemini app vs Gemini API on the same prompt and day: how often they agree on the brand, brand and source overlap, prompts where they differ. Free (needs gpt_api / gemini_api engines on).", input: S({ brand_id: int("Brand id"), days: int("Default 30") }, ["brand_id"]),
    run: async (a) => apiVsApp(await brandOf(a), { days: a.days || 30 }) },
  { name: "changes", description: "This week vs last week: prompts gained / lost per engine, brands the engines started naming, share-of-voice moves, engine-level shifts (a model change shows here). Free.", input: S({ brand_id: int("Brand id"), days: int("Window, default 7") }, ["brand_id"]),
    run: async (a) => changes(await brandOf(a), { days: a.days || 7 }) },
  { name: "coding_agents", description: "Developer prompts on the coding-agent engines: who gets picked, plus code issues (old versions, made-up packages, deprecated calls), and the latest agent test runs with where they got stuck. Free.", input: S({ brand_id: int("Brand id"), days: int("Default 30") }, ["brand_id"]),
    run: async (a) => { const b = await brandOf(a); const r = await codeReport(b, { days: a.days || 30 }); const runs = await q("SELECT r.id, t.title, r.model, r.version, r.status, r.turns, r.seconds, r.stuck, r.at FROM agent_runs r JOIN agent_tests t ON t.id = r.test_id WHERE r.brand_id = $1 ORDER BY r.id DESC LIMIT 20", [b.id]); return { ...r, issues: head(r.issues, 40), tests: await q("SELECT id, title, task, check_cmd, active FROM agent_tests WHERE brand_id = $1", [b.id]), runs }; } },
  { name: "outreach_list", description: "People to contact: list articles cited without the brand, threads, sites that state wrong facts; with author, email (verified status) and draft. Free.", input: S({ brand_id: int("Brand id"), status: str("new | drafted | sent | replied | won | lost (optional)") }, ["brand_id"]),
    run: async (a) => { const b = await brandOf(a); return q(`SELECT id, kind, url, title, why, author, email, email_status, status, answers, left(draft, 600) AS draft FROM outreach WHERE brand_id = $1 ${a.status ? "AND status = $2" : ""} ORDER BY answers DESC LIMIT 100`, a.status ? [b.id, a.status] : [b.id]); } },
  { name: "profiles", description: "Third-party profiles (G2, Capterra, GitHub, Crunchbase, LinkedIn, Wikipedia...): how each describes the brand, outdated facts, pages about another company with the same name, and the description consistency score. Free (start_job kind profiles to refresh).", input: S({ brand_id: int("Brand id") }, ["brand_id"]),
    run: async (a) => { const b = await brandOf(a); return { profiles: await q("SELECT site, url, description, issues, other_company, checked_at FROM profiles WHERE brand_id = $1", [b.id]), consistency: b.consistency }; } },
  { name: "send_outreach", description: "Send one outreach draft as a lead in the brand's Instantly campaign (needs the project secret INSTANTLY_API_KEY and the campaign id in settings; the campaign email uses {{subject}} and {{body}}). Only an ok email is sent. Ask the user before you call this.", input: S({ outreach_id: int("Outreach id (outreach_list)") }, ["outreach_id"]),
    run: async (a) => { const o = await one("SELECT brand_id FROM outreach WHERE id = $1", [a.outreach_id]); if (!o) throw new Error("outreach target not found"); const { sendOutreach } = await import("./publish.mjs"); const r = await sendOutreach(await brandById(o.brand_id), a.outreach_id); return { id: r.id, status: r.status, sent: r.sent }; } },
  { name: "publish_fix", description: "Publish an approved task's draft: via webhook (POST JSON to the brand's publish webhook) or github (a branch + markdown file + pull request in the brand's repo; needs the project secret GITHUB_TOKEN). Ask the user before you call this.", input: S({ task_id: int("Task id"), via: str("webhook | github") }, ["task_id", "via"]),
    run: async (a) => { const t = await one("SELECT brand_id FROM tasks WHERE id = $1", [a.task_id]); if (!t) throw new Error("task not found"); const { publishTask } = await import("./publish.mjs"); const r = await publishTask(await brandById(t.brand_id), a.task_id, a.via); return { id: r.id, published: r.published }; } },
  { name: "conversions", description: "Signups, demos and purchases with the AI assistant that sent them (site snippet /t.js or POST /ingest/conv/<token>): totals, by assistant, AI landing pages. Free.", input: S({ brand_id: int("Brand id"), days: int("Default 28") }, ["brand_id"]),
    run: async (a) => { const { conversionReport } = await import("./conversions.mjs"); return conversionReport(await brandOf(a), { days: a.days || 28 }); } },
  { name: "alerts", description: "Alerts from the daily watch: engine model changes, engine moves, prompts won / lost, new brands, competitor share-of-voice moves, competitor homepage / pricing page changes. Free.", input: S({ brand_id: int("Brand id"), limit: int("Default 30") }, ["brand_id"]),
    run: async (a) => { const b = await brandOf(a); return q("SELECT kind, title, detail, at, sent_at FROM alerts WHERE brand_id = $1 ORDER BY id DESC LIMIT $2", [b.id, Math.min(a.limit || 30, 200)]); } },
  { name: "get_job", description: "Status or result of a job (setup, run, keywords, prompts, brief, reanalyze).", input: S({ job_id: int("Job id") }, ["job_id"]),
    run: async (a) => jobOut(await one("SELECT * FROM jobs WHERE id = $1", [a.job_id])) },
  { name: "credits", description: "Graphed credits this app spent (1 credit = 1 cent): today, 7 and 30 days, by tool and by brand. Free.", input: S({}),
    run: async () => ({ ...(await one(`SELECT round(coalesce(sum(credits) FILTER (WHERE at > now() - interval '1 day'),0)::numeric,2) AS today, round(coalesce(sum(credits) FILTER (WHERE at > now() - interval '7 days'),0)::numeric,2) AS d7, round(coalesce(sum(credits) FILTER (WHERE at > now() - interval '30 days'),0)::numeric,2) AS d30 FROM credit_log`)),
      by_tool: await q(`SELECT split_part(tool, '/', 1) AS tool, count(*)::int AS calls, round(sum(credits)::numeric, 2) AS credits FROM credit_log WHERE at > now() - interval '30 days' GROUP BY 1 ORDER BY 3 DESC LIMIT 15`),
      by_brand: await q(`SELECT b.name, round(sum(c.credits)::numeric, 2) AS credits FROM credit_log c JOIN brands b ON b.id = c.brand_id WHERE c.at > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC`) }) },
];

const INFO = { name: "ai-search", version: "1.0.0" };
const INSTRUCTIONS = "AI Search on Graphed Cloud: the full AI-search playbook. Tracks how ChatGPT, Google AI Overview, Google AI Mode, Gemini, Copilot, Perplexity, Claude, the OpenAI / Gemini APIs and coding agents answer a brand's prompts (mentioned vs recommended vs first pick, position, sentiment, cited pages, wrong claims, confusion with another company), checks the site for AI crawlers (robots.txt, Cloudflare blocks, no-JS text, llms.txt, pricing, canonicals, dead cited URLs), reads bot logs, third-party profiles and outreach targets, runs coding-agent install tests, and turns it all into a ranked action plan with drafted fixes and rechecks (action_plan, draft_fix, update_task, recheck_task). Joins GA4 + Search Console from the Graphed warehouse. Reading saved results is free. create_brand, keyword_research and run_prompts cost Graphed credits (1 credit = 1 cent): call estimate_run and tell the user the cost before run_prompts. Start with list_brands. Long jobs return a job_id: call get_job until it is done.";

async function rpc(method, params) {
  if (method === "initialize") return { protocolVersion: params.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: INFO, instructions: INSTRUCTIONS };
  if (method === "ping") return {};
  if (method === "tools/list") return { tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input })) };
  if (method === "tools/call") {
    const t = TOOLS.find((x) => x.name === (params && params.name));
    if (!t) throw Object.assign(new Error(`unknown tool ${params && params.name}`), { code: -32602 });
    try { const r = await t.run((params && params.arguments) || {}); return { content: [{ type: "text", text: typeof r === "string" ? r : JSON.stringify(r, null, 1) }] }; }
    catch (e) { return { content: [{ type: "text", text: String((e && e.message) || e) }], isError: true }; }
  }
  throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 });
}

export async function mcpRoute(req, res, readBody) {
  const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(obj)); };
  if (!(await tokenOf(req))) { res.setHeader("www-authenticate", "Bearer"); return send(401, { error: "Send Authorization: Bearer <token>. Make a token on the Agent access page of AI Search." }); }
  if (req.method !== "POST") { res.writeHead(405, { allow: "POST" }); return res.end(); }
  const body = await readBody(req);
  const one1 = async (m) => {
    if (!m || m.id === undefined) return null; // notification
    try { return { jsonrpc: "2.0", id: m.id, result: await rpc(m.method, m.params || {}) }; }
    catch (e) { return { jsonrpc: "2.0", id: m.id, error: { code: e.code || -32603, message: e.message } }; }
  };
  const out = Array.isArray(body) ? (await Promise.all(body.map(one1))).filter(Boolean) : await one1(body);
  if (!out || (Array.isArray(out) && !out.length)) { res.writeHead(202); return res.end(); }
  return send(200, out);
}
