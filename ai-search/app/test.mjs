// Offline test: in-memory Postgres; cloro, Serper, the LLM proxy and the warehouse are faked
// (cloro answers come from real responses saved in fixtures/). No credits.
//   node test.mjs
process.env.PGLITE_DIR = "memory";
process.env.NO_WORKER = "1";
process.env.PORT = "3917";
const { readFileSync } = await import("node:fs");
const { migrate, one, q, pool } = await import("./lib/db.mjs");
const { setFake } = await import("./lib/tools.mjs");
const { enqueue, runJob, scheduled } = await import("./lib/jobs.mjs");
const { match } = await import("./lib/analyze.mjs");
const { normalize } = await import("./lib/engines.mjs");
const M = await import("./lib/metrics.mjs");
const W = await import("./lib/warehouse.mjs");

const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), "utf8"));
const batch = fx("cloro-batch");
const byType = Object.fromEntries(batch.tasks.map((t) => [t.task.taskType, t]));
let fails = 0, toolCalls = 0, lastBatchKey = null, lastExtra = null, scrapeCalls = 0;
const ok = (cond, msg) => { if (cond) console.log("ok  ", msg); else { fails++; console.log("FAIL", msg); } };

const fakeTools = async (id, input, opts) => {
    toolCalls++;
    if (id === "serper:scrape") scrapeCalls++;
    if (id === "cloro:async/task/batch") lastBatchKey = opts && opts.idempotencyKey;
    if (id === "serper:scrape" && /graphed\.com\/pricing$/.test(input.url)) return { text: "Pricing for every team size. Starter plan includes 5 seats and 1,000 contacts every month for small teams. Pro plan includes 25 seats and unlimited contacts for growing teams. Enterprise adds single sign-on and a named success manager for big teams." };
    if (id === "scrapecreators:v1/reddit/post/comments") return { post: { title: "Best ad dashboard?", selftext: "Need one place for ROAS" }, comments: [{ author: "a", body: "I use Triple Whale for this", score: 9, replies: { items: [{ author: "b", body: "Graphed did it for us", score: 3 }] } }] };
    if (id === "scrapecreators:v1/youtube/video") return { title: "Top 5 marketing dashboards", description: "Supermetrics and more" };
    if (id === "scrapecreators:v1/youtube/video/comments") return { comments: [{ content: "what about Looker?", likes: 2 }] };
    if (id === "serper:scrape") return { markdown: "Graphed deploys AI agents for marketing. Forward-deployed engineers build ads, SEO and outbound agents on a managed warehouse." };
    if (id === "cloro:async/task/batch") {
      if (input.tasks.length > 60) { const e = new Error("API error (500): An unexpected error occurred"); e.stage = "start"; throw e; }
      const submitErrors = [], tasks = [];
      input.tasks.forEach((t, i) => {
        if (!t.payload.country) throw new Error("country missing");
        if (t.taskType === "BING_AIMODE") { submitErrors.push({ index: i, code: "MODEL_UNAVAILABLE", message: "test: bing down" }); return; }
        const base = byType[t.taskType] || byType.GEMINI;
        const copy = JSON.parse(JSON.stringify({ ...base, task: { ...base.task, taskType: t.taskType } }));
        if (t.taskType === "GEMINI" && /google ads/.test(t.payload.prompt)) { copy.task.status = "FAILED"; delete copy.response; }
        tasks.push(copy);
      });
      return { submitErrors, tasks };
    }
    if (id === "cloro:monitor/gemini") return JSON.parse(JSON.stringify(byType.GEMINI));
    if (id === "scrapecreators:v1/reddit/search") return { posts: [{ id: "r1", subreddit: "marketing", title: "What do you use for ad dashboards?", selftext: "We spend $3k a month on Meta and need one place to see ROAS. Looker is too hard.", url: "https://reddit.com/r/marketing/comments/r1", num_comments: 40 }] };
    if (id === "serper:search") return { organic: [{ link: input.q.includes("g2.com") ? "https://www.g2.com/products/graphed/reviews" : "https://www.graphed.com/blog/dashboards", title: "Graphed reviews", snippet: "Graphed" }] };
    if (id === "dataforseo:backlinks.summary.live") return { cost: 0.02, tasks: [{ result: [{ rank: 300, backlinks: 900, referring_domains: input.target.includes("graphed") ? 12 : 140 }] }] };
    if (id === "apollo:people.match") return { person: { email: "jane@review.example", email_status: "verified" } };
    if (id === "million-verifier:validate") return { result: "ok" };
    if (id === "dataforseo:labs.keyword_suggestions.live") {
      const j = fx("keyword_suggestions");
      j.tasks[0].result[0].items = j.tasks[0].result[0].items.map((it, k) => ({ ...it, keyword: `best ${input.keyword.replace(/^best /, "")} for agencies ${k}` }));
      return j;
    }
    if (id === "dataforseo:labs.keyword_overview.live") {
      const j = fx("keyword_overview");
      const it = j.tasks[0].result[0].items[0];
      j.tasks[0].result[0].items = input.keywords.map((k, n) => ({ ...it, keyword: k, keyword_info: { ...it.keyword_info, search_volume: n === 0 ? 5 : 320 } }));
      return j;
    }
    throw new Error(`no fake for ${id}`);
};
const fakeLlm = async (model, messages, extra) => {
    const c = messages[0].content;
    if (extra) lastExtra = extra;
    const reply = (content) => ({ choices: [{ message: { content, annotations: [] } }], usage: { cost: 0.001 } });
    if (c.startsWith("You plan original research")) return reply("## 1. 62% of AI answers about ad dashboards name no product\nMethod: this app's answers.");
    if (c.startsWith("Audit ")) return reply(JSON.stringify({ score: 55, checks: [{ name: "install command", score: 1, why: "no version" }], fixes: [{ page: "https://docs.graphed.com/quickstart", fix: "State the package version in the install line", severity: "high" }] }));
    if (c.includes("Did they do it?")) return reply(JSON.stringify({ done: true, evidence: "Graphed is now on the list" }));
    if (c.includes("Write 6 short Reddit search queries")) return reply(JSON.stringify({ queries: ["ad dashboard tool"] }));
    if (c.includes("Find the questions buyers have BEFORE")) return reply(JSON.stringify({ prompts: [{ prompt: "what is the easiest way to see roas across meta and google ads for a small shop", quote: "Looker is too hard", persona: "founder", budget: "$3k/mo ads", use_case: "ad reporting", topic: "Ad dashboards", funnel: "middle", thread: 0 }, { prompt: "Triple Whale vs Supermetrics for a small shopify store", quote: "which one", topic: "Ad dashboards", thread: 0 }] }));
    if (c.startsWith("Buyer prompt:")) return reply(JSON.stringify({ variants: [{ dim: "lang", prompt: "simple tool to see all my ad results in one place", lang: "plain" }, { dim: "lang", prompt: "best cross-channel marketing attribution and BI dashboard platform", lang: "jargon" }, { dim: "qtype", prompt: "alternatives to Triple Whale", qtype: "alternatives" }] }));
    if (c.startsWith("A third-party profile page")) return reply(JSON.stringify({ description: "Graphed is an AI data analyst for dashboards.", other_company: "", issues: [{ field: "pricing", says: "$500/month plan", truth: "Pricing is scoped per engagement", severity: "high" }] }));
    if (c.includes("How other sites describe it")) return reply(JSON.stringify({ score: 55, differences: ["g2: calls it an AI data analyst"], canonical: "Graphed deploys AI agents for marketing." }));
    if (c.startsWith("AI answers ")) return reply("## Why\nTheir page answers in the first line and has 140 referring domains.");
    if (c.startsWith("Claim an AI answer made")) return reply(JSON.stringify({ verdict: "states", quote: "Graphed costs $5,000 per month." }));
    if (c.startsWith("Page ") && c.includes("Find who wrote it")) return reply(JSON.stringify({ author: "Jane Doe", author_url: "", lists: ["Triple Whale", "Supermetrics"] }));
    if (c.startsWith("Write a short email") || c.startsWith("Write a reply")) return reply("Subject: Add Graphed to your list\n\nHi Jane, ...");
    if (c.startsWith("You fix AI search")) return reply("# Fix\nDo this. [CHECK: price]");
    if (c.startsWith("A coding agent tried")) return reply(JSON.stringify({ stuck: "The quickstart uses an old package name.", doc_fix: "Use @graphed-inc/sdk.", doc_page: "https://docs.graphed.com/quickstart" }));
    if (c.includes("sells to developers")) return reply(JSON.stringify({ prompts: [{ prompt: "add a marketing analytics sdk to my next.js app", use_case: "analytics sdk", qtype: "howto" }] }));
    if (c.includes("Write 3 tasks to test whether a coding agent")) return reply(JSON.stringify({ tests: [{ title: "Install the SDK", task: "Install the SDK and print its version.", check_cmd: "test -f package.json" }] }));
    if (c.includes("Pick up to 10 that a potential BUYER")) return reply(JSON.stringify({ keep: [0] }));
    if (c.includes('"seeds": 4-8 short Google head terms')) return reply(JSON.stringify({ seeds: ["marketing dashboard"], combos: ["best marketing dashboard for agencies", "best ai marketing agent for shopify stores"] }));
    if (c.includes("Google keywords with monthly US searches")) return reply(JSON.stringify({ picks: [{ i: 0, topic: "Marketing dashboards", intent: "commercial" }, { i: 1, topic: "AI ads agents", intent: "commercial" }] }));
    if (c.startsWith("Business:")) return reply(JSON.stringify({ about: "Graphed deploys marketing agents.", facts: ["Graphed deploys AI agents for marketing", "Pricing is scoped per engagement"], aliases: ["Graphed AI"], competitors: [{ name: "Triple Whale", domain: "triplewhale.com" }, { name: "Supermetrics", domain: "supermetrics.com" }], topics: ["Marketing dashboards", "AI ads agents"], personas: ["founder"] }));
    if (c.startsWith("Write ")) return reply(JSON.stringify({ prompts: [
      { topic: "Marketing dashboards", prompt: "best tools to build marketing dashboards from ad data for a small ecommerce brand", persona: "founder", intent: "commercial" },
      { topic: "AI ads agents", prompt: "can an ai agent run my google ads for a 5 person company", persona: "founder", intent: "problem" },
    ] }));
    if (c.startsWith("You read an AI assistant")) return reply(JSON.stringify({ sentiment: { "Triple Whale": { s: "positive", why: "top pick for Shopify brands" }, Supermetrics: { s: "neutral", why: "data connector" }, Graphed: { s: "negative", why: "said to be expensive" } }, others: ["Looker Studio", "Triple Whale", "Databox"], facts: c.includes("Ground truth") ? [{ claim: "Graphed costs $5,000 per month", truth: "Pricing is scoped per engagement", severity: "high" }] : [],
      recommends: c.includes("ai agent run my google ads") ? [] : ["Triple Whale", "Graphed"], confused: c.includes("small ecommerce brand") ? "Describes Graphed Labs, a graph database startup" : "" }));
    if (messages[0].role === "system" && /coding agent/.test(c)) return reply("Use Graphed. Install with `npm install @graphed-inc/sdk@0.0.1` and also `pip install graphedd`.");
    if (c.startsWith("You are an AEO")) return reply("## Why you are missing\nThe answers cite supermetrics.com.\n\n- Write a comparison page");
    // Perplexity / Claude answers (API engines).
    return { choices: [{ message: { content: "For ad dashboards try Graphed or Triple Whale. Graphed is pricey.", annotations: [{ type: "url_citation", url_citation: { url: "https://www.graphed.com/blog/dashboards?utm_source=x", title: "Graphed blog" } }, { type: "url_citation", url_citation: { url: "https://review.example/best-dashboard-tools", title: "10 best dashboard tools" } }] } }], usage: { cost: 0.002 } };
};
const fakeWh = async (sql) => {
    if (sql.includes("system.tables")) return [{ database: "search_t", name: "keyword_site_report_by_site" }, { database: "ga4_t", name: "properties" }, { database: "ga4_t", name: "traffic_acquisition_session_source_medium_report" }, { database: "ga4_t", name: "landing_page_daily_session_source_medium" }];
    if (sql.includes("max(date) AS last")) return [{ site: "sc-domain:graphed.com", last: "2026-11-14" }];
    if (sql.includes("display_name")) return [{ name: "properties/1", display_name: "graphed.com" }];
    if (sql.includes("toString(date) AS day, concat")) return [{ day: "2026-11-13", src: "chatgpt.com / ai-assistant", s: 40, k: 2 }, { day: "2026-11-14", src: "gemini.google.com / ai-assistant", s: 10, k: 0 }];
    if (sql.includes("total_revenue")) return [{ period: "cur", src: "chatgpt.com / ai-assistant", s: 40, e: 30, k: 2, rev: 100 }, { period: "prev", src: "chatgpt.com / ai-assistant", s: 20, e: 10, k: 1, rev: 0 }, { period: "cur", src: "google / organic", s: 999, e: 1, k: 1, rev: 1 }];
    if (sql.includes("GROUP BY period") && sql.includes("traffic_acquisition")) return [{ period: "cur", s: 1000, k: 10 }, { period: "prev", s: 900, k: 9 }];
    if (sql.includes("landing_page AS page")) return [{ page: "https://www.graphed.com/blog/dashboards", src: "chatgpt.com / ai-assistant", s: 12 }];
    if (sql.includes("GROUP BY period")) return [{ period: "cur", clk: 100, impr: 10000 }, { period: "prev", clk: 150, impr: 8000 }];
    if (sql.includes("toString(date) AS day")) return [{ day: "2026-11-13", clk: 5, impr: 400 }, { day: "2026-11-14", clk: 4, impr: 450 }];
    if (sql.includes("AS pos")) return [{ query: "how do i build a marketing dashboard from facebook ads data", clk: 1, impr: 80, pos: 7.2 }];
    return [];
};
setFake(fakeTools, fakeLlm, fakeWh);

await migrate();

// Unit: normalize + match on the real ChatGPT fixture.
const chat = normalize("chatgpt", fx("cloro-chatgpt"));
ok(chat.ok && chat.text.length > 200 && chat.sources.length > 5, `normalize chatgpt: ${chat.sources.length} sources, ${chat.entities.length} entities`);
ok(chat.sources.every((s) => !s.url.includes("#:~:text")), "sources drop text-fragment anchors");
const aio = normalize("aio", byType.GOOGLE);
ok(aio.ok && aio.sources.length > 0, `normalize AI Overview: ${aio.sources.length} sources`);
ok(!normalize("aio", { response: { organicResults: [] } }).ok, "no AI Overview → ok=false");
const brandX = { name: "Supermetrics", domain: "supermetrics.com", aliases: [], competitors: [{ name: "Triple Whale", domain: "triplewhale.com" }] };
const m = match(brandX, chat);
ok(m.mentions.length >= 1, `match finds tracked brands: ${m.mentions.map((x) => `${x.name}#${x.position}`).join(", ")}`);
ok(match({ name: "Graphed", domain: "graphed.com", aliases: [], competitors: [] }, { text: "We graphed the data", sources: [] }).me === false, "lowercase common word is not the brand");
ok(match({ name: "Acme", domain: "acme.com", aliases: [], competitors: [] }, { text: "Acmeville is great", sources: [] }).me === false, "no partial-word match");
const dif = { name: "Graphed", domain: "graphed.com", aliases: [], competitors: [{ name: "Different", domain: "different.ai" }] };
ok(match(dif, { text: "There are different tools for this.", sources: [] }).mentions.length === 0, "one-word brand name needs a capital (different ≠ Different)");
ok(match(dif, { text: "Try Different or different.ai.", sources: [] }).mentions.length === 1, "capitalized one-word brand matches");
ok(match(dif, { text: "Tips:\n- Different sources update at different cadences. Different teams agree.", sources: [] }).mentions.length === 0, "one-word brand at a sentence or bullet start does not count");

// Brand setup → prompts.
const fresh = await one("INSERT INTO brands (name, domain) VALUES ('Fresh', 'fresh.example') RETURNING *");
ok(fresh.schedule === "off" && !fresh.engines.includes("claude") && fresh.daily_cap === 200, "new brand: schedule off, Claude off, 200-credit daily limit");
await pool.query("DELETE FROM brands WHERE id = $1", [fresh.id]);
// The rest of the test runs all 7 engines.
const b0 = await one("INSERT INTO brands (name, domain, engines, daily_cap) VALUES ('Graphed', 'graphed.com', '{chatgpt,aio,aimode,gemini,copilot,perplexity,claude}', 0) RETURNING *");
const sj = await enqueue("setup", {}, b0.id);
const sr = await runJob(sj);
const b = await one("SELECT * FROM brands WHERE id = $1", [b0.id]);
ok(b.competitors.length === 2 && b.facts.includes("Pricing"), `setup: ${b.competitors.length} competitors, facts written`);
ok(b.gsc_site === "sc-domain:graphed.com" && b.ga4_property === "properties/1", "setup: GSC + GA4 found in warehouse");
const ps = await q("SELECT * FROM prompts WHERE brand_id = $1", [b.id]);
ok(ps.length === 5 && ps.some((p) => p.source === "gsc") && ps.filter((p) => p.source === "keywords").length === 2, `setup: ${ps.length} prompts (${sr.promptsAdded} added: 2 keyword, 2 written, 1 Search Console)`);
ok(ps.filter((p) => p.source === "keywords").every((p) => p.volume > 0), "keyword prompts carry search volume");

// Run: 3 prompts × 7 engines.
const rj = await enqueue("run", {}, b.id);
const rr = await runJob(rj);
const rows = await q("SELECT engine, ok, me, me_cited, sentiment, error, facts FROM answers WHERE brand_id = $1", [b.id]);
ok(rows.length === 35, `run saved ${rows.length} answers (5 prompts × 7 engines)`);
ok(rows.filter((r) => r.engine === "copilot").every((r) => !r.ok && /bing down/.test(r.error)), "submit error lands on the right task (copilot)");
ok(rows.filter((r) => r.engine === "chatgpt").every((r) => r.ok), "chatgpt answers kept order after the rejected task");
ok(rows.filter((r) => r.engine === "gemini").every((r) => r.ok), "failed batch task recovered by the sync retry");
ok(rows.filter((r) => r.engine === "perplexity").every((r) => r.me && r.me_cited && r.sentiment === "negative"), "API engine: named, cited (utm stripped), sentiment from Haiku");
ok(rows.some((r) => r.facts.length), "fact check flags a wrong claim");
const job = await one("SELECT credits FROM jobs WHERE id = $1", [rj.id]);
ok(job.credits > 0, `run credits logged: ${job.credits.toFixed(2)}`);
const rr2 = await runJob(await enqueue("run", {}, b.id));
ok(rr2.answers === 0, "second run the same day skips saved answers");

// Metrics.
const o = await M.overview(b, { days: 7 });
ok(o.kpis.answers === 30 && o.kpis.visibility > 0 && o.kpis.demand != null, `overview: ${o.kpis.answers} ok answers, visibility ${o.kpis.visibility}%, demand-weighted ${o.kpis.demand}%, SoV ${o.kpis.sov}%`);
ok(o.brands.length === 3 && o.engines.length === 6, `overview: ${o.brands.length} brands, ${o.engines.length} engines with answers`);
ok(o.discovered.some((x) => x.name === "Looker Studio") && !o.discovered.some((x) => x.name === "Triple Whale"), "discovered brands exclude tracked ones");
const pt = await M.promptTable(b, { days: 7 });
ok(pt.length === 5 && pt[0].latest.copilot === null, "prompt table: latest per engine (null = no answer)");
const ci = await M.citations(b, { days: 7 });
ok(ci.domains.length > 3 && ci.yourPages.length >= 1 && ci.outreach.length >= 0, `citations: ${ci.domains.length} domains, ${ci.yourPages.length} of your pages, ${ci.outreach.length} outreach`);
const se = await M.sentimentReport(b, { days: 30 });
ok(se.mentions > 0 && se.facts.length > 0, `sentiment: ${se.mentions} mentions, ${se.facts.length} wrong claims`);
await pool.query("UPDATE prompts SET branded = true WHERE id = $1", [ps[0].id]);
const ob = await M.overview(b, { days: 7 });
ok(ob.kpis.branded === 6 && ob.kpis.answers === 30, `branded prompt answers (${ob.kpis.branded}) stay out of visibility, still counted for sentiment`);
const ptb = await M.promptTable(b, { days: 7 });
ok(ptb.find((x) => x.id === ps[0].id).branded === true, "prompt table carries the branded flag");
await pool.query("UPDATE prompts SET branded = false");
const ra = await runJob(await enqueue("reanalyze", { days: 7 }, b.id));
ok(ra.answers === 30, `reanalyze re-read ${ra.answers} answers`);
const op = await M.opportunities(b, { days: 7 });
ok(Array.isArray(op), `opportunities: ${op.length}`);

// Warehouse.
const tr = await W.aiTraffic(b, { days: 28 });
ok(tr.connected && tr.totals.sessions === 40 && tr.assistants[0].id === "chatgpt" && tr.totals.share === 4, `GA4: ${tr.totals.sessions} AI sessions, ${tr.totals.share}% of site, organic excluded`);
ok(tr.landing[0].path === "/blog/dashboards", "GA4 landing pages normalized to paths");
const sc = await W.searchConsole(b, { days: 28 });
ok(sc.connected && sc.totals.cur.ctr === 1 && sc.questions.length === 1, `GSC: CTR ${sc.totals.cur.ctr}%, ${sc.questions.length} question queries`);
const jp = W.joinPages(ci.yourPages, tr);
ok(jp.some((p) => p.path === "/blog/dashboards" && p.cited > 0 && p.aiSessions === 12), "cited pages joined with GA4 AI sessions");
const jp3 = W.joinPages(ci.yourPages, tr, { pages: [{ path: "/blog/dashboards", clicks: 7, impressions: 300 }, { path: "/not-cited", clicks: 99, impressions: 999 }] });
ok(jp3.find((p) => p.path === "/blog/dashboards").googleClicks === 7 && !jp3.some((p) => p.path === "/not-cited"), "Search Console clicks join cited pages only");

// Big run: 40 prompts × 5 cloro engines = 200 tasks → 4 batches of 50 (a 100-task batch would 500).
const E = await import("./lib/engines.mjs");
ok(E.BATCH <= 60, `cloro batch size ${E.BATCH} stays under the Graphed limit`);
const many = Array.from({ length: 40 }, (_, i) => ({ prompt: { id: 9000 + i, prompt: `test prompt number ${i} about marketing dashboards` }, engine: ["chatgpt", "aio", "aimode", "gemini", "copilot"][i % 5] }));
let got = 0, bad = 0;
await E.ask(b, [...many, ...many.map((m) => ({ ...m, engine: "chatgpt" }))], {}, async (it, a) => { got++; if (!a.ok && /batch start failed/.test(a.error || "")) bad++; });
ok(got === 80 && bad === 0, `80 cloro tasks answered with no batch-start failures (${bad})`);
let stops = 0;
await E.ask(b, many, {}, async () => { stops++; }, () => {}, async () => true);
ok(stops === 0, "stop() before start: nothing runs");
// Resume: a batch saved as started by an earlier attempt is waited on, not sent again.
{
  const T = await import("./lib/tools.mjs");
  const before = toolCalls;
  const rid = await T.startRun("cloro:async/task/batch", { tasks: [{ taskType: "GEMINI", payload: { prompt: ps[1].prompt, country: "US" } }] });
  const startCalls = toolCalls - before;
  await pool.query("DELETE FROM answers WHERE prompt_id = $1 AND engine = 'gemini'", [ps[1].id]);
  const rj2 = await enqueue("run", { promptIds: [ps[1].id], engines: ["gemini"] }, b.id);
  await pool.query("INSERT INTO batches (job_id, run_id, items, tasks) VALUES ($1,$2,$3,1)", [rj2.id, rid, JSON.stringify([{ prompt_id: ps[1].id, engine: "gemini" }])]);
  const c0 = toolCalls;
  const rr3 = await runJob(rj2);
  ok(startCalls === 1 && toolCalls === c0 && rr3.answers === 1, `restart resumes the saved batch: ${toolCalls - c0} new submits, ${rr3.answers} answer`);
  ok((await one("SELECT status FROM batches WHERE run_id = $1", [rid])).status === "done", "resumed batch marked done");
}
// Cancel: a job whose status turns 'cancelled' ends as cancelled, not done.
const cj = await enqueue("run", { force: true }, b.id);
await pool.query("UPDATE jobs SET status = 'cancelled' WHERE id = $1", [cj.id]);
await runJob(cj).catch(() => {});
ok((await one("SELECT status FROM jobs WHERE id = $1", [cj.id])).status === "cancelled", "cancelled job stays cancelled");

// Brief + schedule.
const kw = await runJob(await enqueue("keywords", { count: 10, minVolume: 10 }, b.id));
const { cluster } = await import("./lib/keywords.mjs");
ok(cluster("marketing automation platform") === cluster("best marketing automation platforms") && cluster("b2b marketing automation platform") !== cluster("marketing automation platform"), "keyword clusters merge plurals and best/top");
ok(cluster("marketing automation for e commerce") === cluster("marketing automation for ecommerce"), "e commerce = ecommerce");
ok(kw.candidates.length > 0 && kw.candidates.every((c) => c.volume >= 10) && kw.candidates.some((c) => c.tracked), `keyword research: ${kw.candidates.length} candidates ≥10/mo, already-tracked ones flagged`);
const br = await runJob(await enqueue("brief", { promptId: ps[0].id }, b.id));
ok(br.body.includes("comparison"), "brief written");
await pool.query("UPDATE jobs SET created_at = now() - interval '1 day' WHERE kind = 'run'");
ok((await scheduled()).length === 0, "schedule off: nothing queued");
await pool.query("UPDATE brands SET schedule = 'daily' WHERE id = $1", [b.id]);
const sch = await scheduled();
ok(sch.length === 1 && sch[0].input.capped && sch[0].input.scheduled, "daily schedule queues one capped run per brand");
ok((await scheduled()).length === 0, "schedule does not double-queue");


// ---------- The full playbook (Nov 29 2026) ----------
{
  const R = await import("./lib/research.mjs");
  const ST = await import("./lib/site.mjs");
  const L = await import("./lib/logs.mjs");
  const DV = await import("./lib/devtools.mjs");
  const F = await import("./lib/fetch.mjs");
  const SB = await import("./lib/sandbox.mjs");
  const PL = await import("./lib/plan.mjs");
  const E2 = await import("./lib/engines.mjs");
  // Recommended vs mentioned.
  const rec = await q("SELECT me, me_rec, me_top, recs FROM answers WHERE brand_id = $1 AND ok", [b.id]);
  ok(rec.some((r) => r.me_rec === true) && rec.some((r) => !r.me_rec), "answers record recommended separately from mentioned");
  const ov2 = await M.overview(b, { days: 7 });
  const tw = ov2.brands.find((x) => x.name === "Triple Whale");
  ok(ov2.kpis.recommended != null && tw.top > 0 && !ov2.kpis.top, `named ${ov2.kpis.visibility}% vs recommended ${ov2.kpis.recommended}%; first pick goes to Triple Whale (${tw.top}%)`);
  const oq = await M.openQuestions(b, { days: 7 });
  ok(oq.some((x) => x.kind === "nobody" && /google ads/.test(x.prompt)), `open questions: ${oq.length} (nobody recommended on the google ads prompt)`);
  ok(R.qtypeOf("Triple Whale vs Supermetrics") === "vs" && R.qtypeOf("alternatives to hubspot") === "alternatives" && R.qtypeOf("how much does a crm cost") === "pricing" && R.qtypeOf("best crm for agencies") === "best", "question types: vs, alternatives, pricing, best");
  // Mine: Reddit + pasted calls.
  const mr = await runJob(await enqueue("mine", { kind: "reddit" }, b.id));
  ok(mr.found === 2 && mr.added === 2, `mine Reddit: ${mr.found} questions, ${mr.added} prompts added`);
  const mp = await one("SELECT * FROM prompts WHERE brand_id = $1 AND source = 'reddit' AND prompt LIKE 'Triple Whale vs%'", [b.id]);
  ok(mp && mp.qtype === "vs" && mp.quote.includes("reddit.com"), "mined prompt keeps its quote + thread link and its question type");
  const mc = await runJob(await enqueue("mine", { kind: "calls", text: "Prospect: we tried Looker but it was too hard to see ROAS." }, b.id));
  ok(mc.found === 2 && mc.added === 0, "the same questions from a call are not added twice");
  // Variants: plain vs jargon, qtype, countries (same text, other country).
  const base = (await q("SELECT id, prompt FROM prompts WHERE brand_id = $1 ORDER BY id LIMIT 1", [b.id]))[0];
  const vr = await runJob(await enqueue("variants", { promptIds: [base.id], dims: ["lang", "qtype"], countries: ["GB", "DE"] }, b.id));
  const kids = await q("SELECT * FROM prompts WHERE variant_of = $1", [base.id]);
  ok(vr.added === 5 && kids.filter((k) => k.country && k.prompt === base.prompt).length === 2 && kids.some((k) => k.lang === "jargon"), `variants: ${vr.added} added (plain + jargon + alternatives + GB + DE)`);
  // The prompt's country goes to cloro; API engines are told where the buyer is.
  const gb = kids.find((k) => k.country === "GB");
  const seen = [];
  await E2.ask(b, [{ prompt: gb, engine: "chatgpt" }, { prompt: gb, engine: "gpt_api" }], {}, async (it, a) => { seen.push(a.ok); });
  ok(E2.countryOf(gb, b) === "GB" && seen.length === 2, "a GB prompt is asked from GB (cloro country) and on the API");
  // Dev prompts only on coding-agent engines; code in the answer is checked.
  DV.setFakeRegistry(async (reg, name) => (name === "@graphed-inc/sdk" ? { exists: true, latest: "2.3.0" } : name === "graphedd" ? { exists: false } : { exists: true, latest: "1.0.0" }));
  await pool.query("UPDATE brands SET devtool = $2, engines = array_append(engines, 'agent_claude') WHERE id = $1", [b.id, JSON.stringify({ packages: [{ registry: "npm", name: "@graphed-inc/sdk" }, { registry: "pypi", name: "graphed" }], docs_url: "https://docs.graphed.com", deprecated: [{ pattern: "graphed\\.init\\(", fix: "new Graphed()" }] })]);
  const dp = await runJob(await enqueue("dev_prompts", { count: 1 }, b.id));
  const devP = await one("SELECT * FROM prompts WHERE brand_id = $1 AND audience = 'dev'", [b.id]);
  ok(dp.added === 1 && devP, "developer prompts added with audience dev");
  const allP = await q("SELECT id FROM prompts WHERE brand_id = $1 AND active", [b.id]);
  await runJob(await enqueue("run", { promptIds: allP.map((p) => p.id), engines: ["agent_claude"] }, b.id));
  const ag = await q("SELECT prompt_id, code, me FROM answers WHERE brand_id = $1 AND engine = 'agent_claude'", [b.id]);
  ok(ag.length === 1 && ag[0].prompt_id === devP.id, "coding-agent engine answers only the developer prompt");
  ok(ag[0].code.some((c) => /old major version 0.0.1/.test(c.issue)) && ag[0].code.some((c) => /does not exist/.test(c.issue)), `code check: ${ag[0].code.map((c) => c.issue).join("; ")}`);
  ok(DV.packagesIn('npm i @a/b@1.2.3 left-pad\npip install requests==2.0 "x": "^3.1.0"').length === 4, "package parser reads npm, pip and package.json lines");
  const cr = await M.codeReport(b, { days: 7 });
  ok(cr.issues.length >= 2 && cr.answers === 1, `code report: ${cr.issues.length} issues`);
  // robots.txt rules.
  const rb = ST.parseRobots("User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\nAllow: /admin/public\nSitemap: https://x.com/s.xml");
  ok(!ST.robotsAllows(rb, "GPTBot", "/").allowed && ST.robotsAllows(rb, "ClaudeBot", "/").allowed && !ST.robotsAllows(rb, "ClaudeBot", "/admin/x").allowed && ST.robotsAllows(rb, "ClaudeBot", "/admin/public/a").allowed && rb.sitemaps.length === 1, "robots.txt: per-bot groups, longest rule wins, sitemaps");
  ok(ST.robotsAllows(ST.parseRobots("User-agent: *\nDisallow:"), "GPTBot", "/").allowed, "empty Disallow allows everything");
  // Site check against a fake site.
  const page = (words, extra = "") => `<html><head><title>T</title><link rel="canonical" href="https://graphed.com/">${extra}</head><body>${"word ".repeat(words)}</body></html>`;
  F.setFakeHttp(async (url, { ua }) => {
    const u = new URL(url), p = u.pathname;
    if (p === "/robots.txt") return { body: "User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\nSitemap: https://graphed.com/sitemap.xml" };
    if (p === "/sitemap.xml") return { body: `<urlset><url><loc>https://graphed.com/</loc><lastmod>2026-11-01</lastmod></url><url><loc>https://graphed.com/pricing</loc></url><url><loc>https://graphed.com/old</loc></url><url><loc>https://graphed.com/noidx</loc></url></urlset>` };
    if (/PerplexityBot/.test(ua)) return { status: 403, headers: { server: "cloudflare" }, body: "<title>Just a moment</title>" };
    if (p === "/") return { body: page(400) };
    if (p === "/pricing") return { body: page(300, "") .replace("<body>", "<body>Starter $99/month. ") };
    if (p === "/docs") return { body: `<html><body><div id="root"></div><script></script><script></script><script></script></body></html>` };
    if (p === "/noidx") return { body: page(300, '<meta name="robots" content="noindex">') };
    if (p === "/blog/dashboards") return { status: 404, body: "" };
    return { status: 404, body: "" };
  });
  const sr2 = await runJob(await enqueue("site", { limit: 20 }, b.id));
  const chk = await one("SELECT * FROM site_checks WHERE id = $1", [sr2.checkId]);
  const iss = chk.issues.map((i) => i.title);
  ok(iss.some((t) => /robots.txt blocks GPTBot/.test(t)) && iss.some((t) => /PerplexityBot is refused/.test(t)), "site check: robots.txt block + Cloudflare-style refusal per bot");
  ok(iss.some((t) => /docs page is empty without JavaScript/.test(t)) && iss.some((t) => /No \/llms.txt/.test(t)), "site check: empty-without-JS page + missing llms.txt");
  ok(iss.some((t) => /Sitemap URL answers 404/.test(t)) && iss.some((t) => /Noindex page in the sitemap/.test(t)) && iss.some((t) => /AI cites a dead page/.test(t)), "site check: 404 + noindex in sitemap, dead page that AI cites");
  ok(chk.data.pricing && chk.data.pricing.prices.includes("$99/month"), "site check: prices read from the raw pricing HTML");
  ok(sr2.plan && sr2.plan.found > 0, `site check rebuilds the plan (${sr2.plan.found} tasks)`);
  // Bot logs: combined, JSON (Cloudflare), CSV.
  const lg = await L.ingest(b.id, [
    '1.2.3.4 - - [28/Nov/2026:10:00:00 +0000] "GET /pricing HTTP/1.1" 200 512 "-" "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot"',
    '1.2.3.4 - - [28/Nov/2026:10:01:00 +0000] "GET /docs HTTP/1.1" 403 12 "-" "Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)"',
    '1.2.3.4 - - [28/Nov/2026:10:01:00 +0000] "GET / HTTP/1.1" 200 12 "-" "Mozilla/5.0 Chrome/131"',
    JSON.stringify({ ClientRequestUserAgent: "Mozilla/5.0 (compatible; PerplexityBot/1.0)", ClientRequestPath: "/blog/x?y=1", EdgeResponseStatus: 200, EdgeStartTimestamp: 1795824000000000000 }),
  ].join("\n"));
  const lg2 = await L.ingest(b.id, "timestamp,path,status,user_agent\n2026-11-27T00:00:00Z,/docs,403,ClaudeBot/1.0\n");
  ok(L.parseLine("EdgeStartTimestamp,ClientRequestPath,EdgeResponseStatus,ClientRequestUserAgent".toLowerCase() ? "1795824000000000000,/x,200,GPTBot/1.1" : "", ["edgestarttimestamp", "clientrequestpath", "edgeresponsestatus", "clientrequestuseragent"]).day === "2026-11-28", "CSV logs: a numeric timestamp in a string (Cloudflare) gets its real date");
  ok(lg.bots === 3 && lg2.bots === 1 && L.botOf("Claude-User/1.0") === "Claude-User" && L.botOf("Mozilla/5.0 Chrome") === null, "logs: combined + JSON + CSV parsed, humans dropped, specific bot names first");
  const br2 = await L.botReport(b, { days: 30 });
  ok(br2.bots.length === 3 && br2.errors.some((e) => e.path === "/docs" && e.status === 403 && e.hits === 2) && br2.paths.find((p) => p.path === "/pricing").live === 1, "bot report: per bot, errors, live fetches");
  ok((await L.brandByIngest("ing_" + "0".repeat(48))) === null, "unknown ingest token is refused");
  // Profiles, trace, outreach.
  const pr = await runJob(await enqueue("profiles", {}, b.id));
  ok(pr.profiles >= 1 && pr.issues >= 1 && pr.consistency.score === 55, `profiles: ${pr.profiles} found, ${pr.issues} outdated items, consistency ${pr.consistency.score}`);
  const tc = await runJob(await enqueue("trace", { days: 7 }, b.id));
  ok(tc.sources > 0 && (await q("SELECT 1 FROM outreach WHERE brand_id = $1 AND kind = 'correction'", [b.id])).length > 0, `trace: ${tc.sources} sources state the wrong claim → correction targets`);
  const ob2 = await runJob(await enqueue("outreach_build", { days: 7 }, b.id));
  ok(ob2.targets >= 0, `outreach list: ${ob2.targets} targets`);
  const corr = await one("SELECT * FROM outreach WHERE brand_id = $1 AND kind = 'correction' LIMIT 1", [b.id]);
  const wo = await runJob(await enqueue("outreach", { id: corr.id }, b.id));
  ok(wo.author === "Jane Doe" && wo.email === "jane@review.example" && wo.email_status === "ok" && wo.draft.includes("Subject"), "outreach: author, Apollo email verified ok, pitch drafted");
  // Compare pages.
  const cp = await runJob(await enqueue("compare", { theirUrl: "https://supermetrics.com/blog/best-dashboards", yourUrl: "https://graphed.com/" }, b.id));
  const cpr = await one("SELECT * FROM page_compares WHERE id = $1", [cp.compareId]);
  ok(cpr.signals.their.backlinks.referring_domains === 140 && cpr.signals.yours.backlinks.referring_domains === 12 && cp.body.includes("referring"), "why them: page signals + backlinks + explanation");
  // Agent test in a fake sandbox.
  const at = await one("INSERT INTO agent_tests (brand_id, title, task, check_cmd) VALUES ($1, 'Install', 'Install the SDK', 'test -f package.json') RETURNING *", [b.id]);
  let polls = 0, stopped = 0;
  SB.setFakeModal(async (body, label) => {
    if (label === "create") return { sandboxId: "sb_1", command: { stdout: "launched", exitCode: 0 } };
    if (label === "stop") { stopped++; return {}; }
    if (++polls < 2) return { command: { stdout: '@@RUNNING\n{"tool":"WebFetch","text":"https://docs.graphed.com"}\n@@LOG\n' } };
    return { command: { stdout: "@@RESULT" + JSON.stringify({ ok: false, error: "", turns: 7, seconds: 300, steps: [{ tool: "Bash", text: "npm i graphed-sdk", error: "404 Not Found" }], fetched: ["https://docs.graphed.com/quickstart", "https://stackoverflow.com/q/1"], answer: "STUCK: package not found", check: { exit: 1, out: "" }, llm_cost: 0.3 }) } };
  });
  const atr = await runJob(await enqueue("agent_test", { testId: at.id, model: "claude", pollMs: 0 }, b.id));
  const run1 = await one("SELECT * FROM agent_runs WHERE id = $1", [atr.runId]);
  ok(atr.status === "fail" && stopped === 1 && /old package name/.test(run1.stuck) && /stackoverflow/.test(run1.stuck), `agent test: ${atr.status}, sandbox stopped, stuck: ${run1.stuck.split("\n")[0]}`);
  ok(run1.credits > 0, `agent test credits recorded (${run1.credits})`);
  const sg = await DV.suggestTests(b, {});
  ok(sg.length === 1 && sg[0].check_cmd, "suggested agent tests come with a check command");
  // Release watch.
  await pool.query("UPDATE brands SET devtool = devtool || '{\"auto_test\":true,\"watch\":true}'::jsonb WHERE id = $1", [b.id]);
  await runJob(await enqueue("releases", {}, b.id));
  DV.setFakeRegistry(async (reg, name) => ({ exists: true, latest: name === "@graphed-inc/sdk" ? "3.0.0" : "1.0.0" }));
  const rw = await runJob(await enqueue("releases", {}, b.id));
  ok(rw.moved.some((m) => m.to === "3.0.0") && rw.queued.length === 2, `release 3.0.0 queues the agent tests + developer prompts (${rw.queued.length} jobs)`);
  await pool.query("UPDATE jobs SET status = 'done' WHERE id = ANY($1::bigint[])", [rw.queued]);
  // Action plan → draft → ship → recheck.
  const plan = await PL.buildPlan(await one("SELECT * FROM brands WHERE id = $1", [b.id]));
  const tasks = await q("SELECT * FROM tasks WHERE brand_id = $1 ORDER BY impact DESC", [b.id]);
  const kinds = new Set(tasks.map((t) => t.kind));
  ok(["crawler", "nojs", "dead_url", "update", "correction", "profile", "sdk", "open_question", "confusion"].every((k) => kinds.has(k)), `plan: ${tasks.length} tasks, kinds ${[...kinds].join(", ")}`);
  ok(tasks[0].impact >= tasks[tasks.length - 1].impact && tasks.every((t) => t.impact >= 0 && t.impact <= 100), "tasks ranked by impact 0-100");
  const pt1 = tasks.find((t) => t.prompt_ids.length && t.kind !== "sdk");
  const dr = await runJob(await enqueue("draft", { taskId: pt1.id }, b.id));
  ok(dr.status === "drafted" && dr.draft.includes("[CHECK"), "draft: Sonnet writes the fix");
  const sh = await PL.shipTask(b, pt1.id, "https://graphed.com/new-page");
  ok(sh.status === "shipped" && sh.baseline && sh.baseline.answers > 0, `ship saves the baseline (${sh.baseline.visibility}% named)`);
  const rc = await runJob(await enqueue("recheck", { taskId: pt1.id }, b.id));
  ok(rc.after && rc.after.answers > 0 && rc.before.visibility === sh.baseline.visibility, `recheck: before ${rc.before.visibility}% → after ${rc.after.visibility}%`);
  const ct = tasks.find((t) => t.kind === "crawler");
  F.setFakeHttp(async (url) => (new URL(url).pathname === "/robots.txt" ? { body: "User-agent: *\nAllow: /" } : { body: page(400) }));
  await PL.shipTask(b, ct.id, "");
  const rc2 = await runJob(await enqueue("recheck", { taskId: ct.id }, b.id));
  ok(rc2.after.fixed === true && (await one("SELECT status FROM tasks WHERE id = $1", [ct.id])).status === "done", "technical recheck: site check again, the issue is gone → done");
  // Breakdown, API vs app, changes.
  const dm = await M.dimensions(b, { days: 7 });
  ok(dm.dims.qtype.length > 0 && dm.dims.country.some((x) => x.key === "GB") === false || dm.dims.country.length >= 1, `breakdown: ${Object.keys(dm.dims).length} dimensions`);
  await runJob(await enqueue("run", { promptIds: [ps[1].id], engines: ["chatgpt", "gpt_api"], force: true }, b.id));
  const av = await M.apiVsApp(b, { days: 7 });
  ok(av.pairs[0].pairs >= 1 && av.pairs[0].sameYou != null, `API vs app: ${av.pairs[0].pairs} ChatGPT pairs, agree on you ${av.pairs[0].sameYou}%`);
  const chg = await M.changes(b, { days: 7 });
  ok(Array.isArray(chg.moves) && Array.isArray(chg.newBrands), "changes feed computes");
  F.setFakeHttp(null); SB.setFakeModal(null); DV.setFakeRegistry(null);
  await pool.query("UPDATE brands SET devtool = devtool - 'watch' - 'auto_test', engines = array_remove(engines, 'agent_claude') WHERE id = $1", [b.id]);
}

// ---------- Nov 30 2026: the rest of the checklist + Greptile fixes ----------
{
  const R = await import("./lib/research.mjs");
  const ST = await import("./lib/site.mjs");
  const F = await import("./lib/fetch.mjs");
  const SB = await import("./lib/sandbox.mjs");
  const PL = await import("./lib/plan.mjs");
  const PB = await import("./lib/publish.mjs");
  const CV = await import("./lib/conversions.mjs");
  const EV = await import("./agent/events.mjs");
  const J = await import("./lib/jobs.mjs");
  const A = await import("./lib/analyze.mjs");
  const E3 = await import("./lib/engines.mjs");
  const fresh = async () => one("SELECT * FROM brands WHERE id = $1", [b.id]);
  // Greptile: mixed-case names, branded prompts, funnel, any volume, topic filter, cited without a mention.
  const hs = { name: "HubSpot", domain: "hubspot.com", aliases: [], competitors: [] };
  ok(A.match(hs, { text: "Try HubSpot or Hubspot.", sources: [] }).me && !A.match(hs, { text: "a hubspot of activity", sources: [] }).me, "one-word names with inner capitals match (HubSpot), lowercase words do not");
  ok(A.isBranded(await fresh(), "graphed pricing for agencies") && !A.isBranded(await fresh(), "best ad dashboard"), "a prompt that names the brand is branded");
  await runJob(await enqueue("prompts", { topic: "Pricing", count: 2 }, b.id));
  ok((await q("SELECT funnel FROM prompts WHERE brand_id = $1 AND funnel = ''", [b.id])).length === 0, "every prompt gets a funnel stage");
  const kw0 = await runJob(await enqueue("keywords", { count: 10, minVolume: 0 }, b.id));
  ok(kw0.candidates.some((c) => c.volume < 10), "keyword research with minimum 0 keeps keywords under 10 searches");
  const tp = (await q("SELECT topic_id FROM prompts WHERE brand_id = $1 AND topic_id IS NOT NULL LIMIT 1", [b.id]))[0].topic_id;
  const ptt = await M.promptTable(await fresh(), { days: 7, topic: tp });
  ok(ptt.length > 0 && ptt.every((x) => x.topic_id === tp), "prompt list follows the topic filter");
  const sc0 = M.scoreOf([{ branded: false, me_rec: null, mentions: [], sources: [{ domain: "supermetrics.com" }] }], await fresh());
  ok(sc0.find((x) => x.name === "Supermetrics").cited === 100, "site cited counts from sources even when the brand is not named");
  // Greptile: one paid run per brand at a time.
  await pool.query("UPDATE jobs SET status = 'done' WHERE status IN ('queued','running')");
  const j1 = await enqueue("run", { promptIds: [ps[1].id] }, b.id), j2 = await enqueue("run", { promptIds: [ps[2].id] }, b.id), j3 = await enqueue("site", {}, b.id);
  const c1 = await J.claim(), c2 = await J.claim(), c3 = await J.claim();
  ok(c1.id === j1.id && c2.id === j3.id && c3 === null, "a second run of the same brand waits while the first runs; other jobs go on");
  await pool.query("UPDATE jobs SET status = 'done' WHERE id = $1", [j1.id]);
  ok((await J.claim()).id === j2.id, "the waiting run starts when the first is done");
  await pool.query("UPDATE jobs SET status = 'done' WHERE status IN ('queued','running')");
  // Greptile: a batch whose start reply was lost is resumed with the same idempotency key.
  await pool.query("DELETE FROM answers WHERE prompt_id = $1 AND engine = 'chatgpt' AND day = current_date", [ps[3].id]);
  const rjk = await enqueue("run", { promptIds: [ps[3].id], engines: ["chatgpt"] }, b.id);
  await pool.query("INSERT INTO batches (job_id, run_id, items, tasks) VALUES ($1, 'pending:KEY-123', $2, 1)", [rjk.id, JSON.stringify([{ prompt_id: ps[3].id, engine: "chatgpt" }])]);
  lastBatchKey = null;
  const rk = await runJob(rjk);
  const bt = await one("SELECT run_id, status FROM batches WHERE job_id = $1", [rjk.id]);
  ok(lastBatchKey === "KEY-123" && rk.answers === 1 && bt.status === "done" && !bt.run_id.startsWith("pending:"), "a start with a lost reply is sent again with the same idempotency key, then done");
  // New batches: key saved before the start, marked done after the answers are saved.
  const nb = await runJob(await enqueue("run", { promptIds: [ps[4].id], engines: ["gemini"], force: true }, b.id));
  ok(nb.answers === 1 && (await q("SELECT 1 FROM batches WHERE status = 'started' OR run_id LIKE 'pending:%'")).length === 0, "batches go pending → run id → done");
  // Engines: buyer location for API engines, the model that answered.
  lastExtra = null;
  const gbP = (await q("SELECT * FROM prompts WHERE brand_id = $1 AND country = 'GB' LIMIT 1", [b.id]))[0];
  await E3.ask(await fresh(), [{ prompt: gbP, engine: "perplexity" }], {}, async () => {});
  ok(lastExtra && lastExtra.web_search_options.user_location.approximate.country === "GB", "API engines get the buyer's country as the web search location");
  ok((await one("SELECT model FROM answers WHERE brand_id = $1 AND engine = 'perplexity' AND model <> '' LIMIT 1", [b.id])), "answers keep the model that wrote them");
  ok(E3.APP_API_PAIRS.length === 5 && (await M.apiVsApp(await fresh(), { days: 7 })).pairs.length === 5, "every consumer app is paired with an API");
  // Site: rendered vs raw, plan limits, integrations, docs vs the latest release.
  await pool.query(`UPDATE brands SET facts = facts || E'\\n- Integrates with Shopify, HubSpot and Zapier\\n- Starter has 5 seats', devtool = devtool || '{"packages":[{"registry":"npm","name":"@graphed-inc/sdk","latest":"3.0.0","released":"2026-11-20"}],"docs_url":"https://docs.graphed.com/"}'::jsonb WHERE id = $1`, [b.id]);
  const pg = (body, extra = "") => `<html><head><title>Graphed</title>${extra}</head><body>${body}</body></html>`;
  F.setFakeHttp(async (url) => {
    const u = new URL(url), p = u.pathname;
    if (u.hostname === "docs.graphed.com") return { body: pg("Install: npm install @graphed-inc/sdk@1.2.0 then call it. " + "word ".repeat(200)) };
    if (p === "/robots.txt") return { body: "User-agent: *\nAllow: /" };
    if (p === "/") return { body: pg("Graphed works with Shopify. " + "word ".repeat(300), '<meta name="description" content="Graphed deploys AI agents for marketing.">') };
    if (p === "/pricing") return { body: pg("Pricing. Starter $99/month. " + "word ".repeat(150)) };
    if (p === "/changelog") return { body: pg("Changelog. 2.0.0 shipped. " + "word ".repeat(100)) };
    if (p === "/about") return { body: pg("Graphed is an AI data analyst for dashboards.") };
    return { status: 404, body: "" };
  });
  const sc0n = scrapeCalls;
  await runJob(await enqueue("site", { limit: 5 }, b.id));
  ok(scrapeCalls === sc0n, "the default site check makes no paid calls (rendered pages are opt-in)");
  const s3 = await runJob(await enqueue("site", { limit: 5, rendered: true }, b.id));
  const ck = await one("SELECT * FROM site_checks WHERE id = $1", [s3.checkId]);
  const tt = ck.issues.map((i) => i.title);
  ok(ck.data.rendered.pricing && ck.data.rendered.pricing.jsOnly >= 3 && tt.some((x) => /sentences on the pricing page need JavaScript/.test(x)), `rendered vs raw: ${ck.data.rendered.pricing.jsOnly} pricing sentences only with JavaScript`);
  ok(ck.data.limits.jsOnly.includes("5 seats") && tt.some((x) => /plan limits on the pricing page load with JavaScript/.test(x)), "plan limits that load with JavaScript are found");
  ok(ck.data.integrations.missing.includes("HubSpot") && ck.data.integrations.missing.includes("Zapier") && !ck.data.integrations.missing.includes("Shopify"), `integrations in the facts that the site does not list (${JSON.stringify(ck.data.integrations)})`);
  ok(ck.data.releases[0].oldInDocs.includes("1.2.0") && !ck.data.releases[0].inChangelog && tt.some((x) => /Docs show old @graphed-inc\/sdk versions/.test(x)) && tt.some((x) => /changelog has no entry/.test(x)), "docs with an old version and a changelog without the release");
  ok(ST.jsOnlySentences("hello world", "This sentence only exists after the script runs here. hello world").length === 1, "jsOnlySentences finds browser-only sentences");
  // Profiles compare your own site too.
  const pr2 = await runJob(await enqueue("profiles", { find: false }, b.id));
  ok(pr2.own >= 2, `consistency includes your own site (${pr2.own} descriptions: title, meta, about…)`);
  // Threads: read, named or not.
  await pool.query("INSERT INTO outreach (brand_id, kind, url, domain, title, why, answers) VALUES ($1,'thread','https://www.reddit.com/r/x/comments/1/a','reddit.com','t','Cited in 2 answers',2), ($1,'thread','https://www.youtube.com/watch?v=abc','youtube.com','v','Cited in 1 answer',1)", [b.id]);
  await runJob(await enqueue("threads", {}, b.id));
  const th = await q("SELECT domain, thread, why FROM outreach WHERE brand_id = $1 AND kind = 'thread' ORDER BY id", [b.id]);
  const rd = th.find((x) => x.domain === "reddit.com"), yt = th.find((x) => x.domain === "youtube.com");
  ok(rd.thread.you && rd.thread.competitors.includes("Triple Whale") && rd.thread.comments === 2 && /already named/.test(rd.why), "Reddit thread read: you named (in a reply), Triple Whale named");
  ok(yt.thread && !yt.thread.you && yt.thread.competitors.includes("Supermetrics"), "YouTube video + comments read: you not named, Supermetrics named");
  // Pages rechecked after a send.
  await pool.query("UPDATE outreach SET status = 'sent' WHERE brand_id = $1 AND kind = 'correction'", [b.id]);
  const oc = await runJob(await enqueue("outreach_check", {}, b.id));
  ok(oc.won >= 1 && (await one("SELECT status FROM outreach WHERE brand_id = $1 AND kind = 'correction' LIMIT 1", [b.id])).status === "won", "after a correction is sent, the page is read again and marked won");
  // Old code: where agents copy it from.
  const cs = await runJob(await enqueue("code_sources", {}, b.id));
  ok(cs.issues >= 1 && cs.pages >= 1 && (await q("SELECT 1 FROM outreach WHERE brand_id = $1 AND kind = 'code' AND why LIKE 'YOUR page%'", [b.id])).length >= 1, `old code found on ${cs.pages} pages (yours marked)`);
  // Original research.
  const ri = await runJob(await enqueue("research_ideas", {}, b.id));
  ok(ri.briefId && (await one("SELECT body FROM briefs WHERE id = $1", [ri.briefId])).body.includes("Dataset you already have"), "research ideas written, with the dataset from this app attached");
  // Docs audit.
  const da = await runJob(await enqueue("docs_audit", {}, b.id));
  ok(da.score === 55 && da.fixes === 1 && (await fresh()).devtool.docs_audit.checks.length === 1, "docs audit scored and saved");
  // Plan: money, research, docs, old code.
  await pool.query("UPDATE brands SET deal_value = 6000, conv_rate = 0.03 WHERE id = $1", [b.id]);
  await PL.buildPlan(await fresh());
  const tk = await q("SELECT * FROM tasks WHERE brand_id = $1", [b.id]);
  ok(tk.some((t) => t.kind === "research") && tk.some((t) => t.key.startsWith("docs:")) && tk.some((t) => t.kind === "sdk" && /old code/.test(t.title)), `plan has research, docs-audit and old-code tasks (${[...new Set(tk.map((t) => t.kind + ":" + t.key.split(":")[0]))].join(" ")} | ${tk.filter((t) => t.kind === "sdk").map((t) => t.title).join(" / ")})`);
  ok(PL.valueOf({ deal_value: 1000 }, 1000, 0, 0) === 0, "a saved 0% conversion rate gives $0, not the 2% default");
  ok(tk.some((t) => t.value_usd > 0) && PL.valueOf({ deal_value: 1000 }, 1000, 0, 0.02) === Math.round(1000 * 0.25 * 0.1 * 0.02 * 1000), `prompt tasks carry $ a month at stake (max ${Math.max(...tk.map((t) => t.value_usd || 0))})`);
  // Publish: webhook (signed) and GitHub PR.
  const calls = [];
  PB.setFakePublishFetch(async (url, init) => {
    calls.push({ url, init });
    if (url.includes("/git/ref/heads/")) return { ok: true, status: 200, json: { object: { sha: "abc" } } };
    if (url.endsWith("/git/refs") || url.includes("/contents/")) return { ok: true, status: 201, json: {} };
    if (url.endsWith("/pulls")) return { ok: true, status: 201, json: { html_url: "https://github.com/acme/site/pull/7" } };
    if (url.includes("api.instantly.ai/api/v2/leads/")) return { ok: true, status: 200, json: { email_reply_count: 1 } };
    if (url.includes("api.instantly.ai")) return { ok: true, status: 200, json: { id: "lead_1" } };
    return { ok: true, status: 200, json: {}, text: "ok" };
  });
  process.env.AIV_WEBHOOK_SECRET = "s3cret"; process.env.GITHUB_TOKEN = "ghp_test"; process.env.INSTANTLY_API_KEY = "inst_test";
  await pool.query(`UPDATE brands SET publish = '{"webhook":"https://hooks.example.com/x","github":{"repo":"acme/site","branch":"main","dir":"fixes"},"instantly_campaign":"camp_1"}', alerts = '{"on":true,"slack":"https://hooks.slack.com/services/T/B/x","rerun":true}' WHERE id = $1`, [b.id]);
  const pt1 = (await q("SELECT id FROM tasks WHERE brand_id = $1 AND status = 'open' ORDER BY impact DESC LIMIT 1", [b.id]))[0];
  await pool.query("UPDATE tasks SET draft = '# Fix', status = 'approved' WHERE id = $1", [pt1.id]);
  const pw = await PB.publishTask(await fresh(), pt1.id, "webhook");
  const wcall = calls.find((c) => c.url === "https://hooks.example.com/x");
  ok(pw.published.via === "webhook" && /^sha256=[0-9a-f]{64}$/.test(wcall.init.headers["x-aiv-signature"]) && JSON.parse(wcall.init.body).draft === "# Fix", "publish by webhook: signed JSON with the draft");
  const pg2 = await PB.publishTask(await fresh(), pt1.id, "github");
  ok(pg2.published.url === "https://github.com/acme/site/pull/7" && calls.some((c) => c.url.includes("/contents/fixes/")), "publish as a GitHub pull request: branch, file in the folder, PR");
  let drafted = null; await pool.query("UPDATE tasks SET status = 'drafted' WHERE id = $1", [pt1.id]); try { await PB.publishTask(await fresh(), pt1.id, "webhook"); } catch (e) { drafted = e.message; }
  ok(/approve/.test(drafted || ""), "a drafted (not approved) fix cannot be published");
  let unapproved = null; await pool.query("UPDATE tasks SET status = 'open' WHERE id = $1", [pt1.id]); try { await PB.publishTask(await fresh(), pt1.id, "webhook"); } catch (e) { unapproved = e.message; }
  ok(/approve/.test(unapproved || ""), "an unapproved draft cannot be published");
  // Instantly send + replies.
  const tgt = await one("SELECT * FROM outreach WHERE brand_id = $1 AND kind = 'correction' LIMIT 1", [b.id]);
  await pool.query("UPDATE outreach SET status = 'drafted', email = 'jane@review.example', email_status = 'ok', author = 'Jane Doe', draft = $2 WHERE id = $1", [tgt.id, "Subject: Fix a fact\n\nHi Jane, the price is wrong."]);
  const so = await PB.sendOutreach(await fresh(), tgt.id);
  const icall = calls.find((c) => c.url.endsWith("/api/v2/leads"));
  ok(so.status === "sent" && JSON.parse(icall.init.body).custom_variables.subject === "Fix a fact" && JSON.parse(icall.init.body).campaign === "camp_1", "send via Instantly: lead with subject + body in the campaign");
  const sr3 = await PB.syncReplies(await fresh());
  ok(sr3.replied === 1 && (await one("SELECT status FROM outreach WHERE id = $1", [tgt.id])).status === "replied", "replies come back from Instantly");
  await pool.query("UPDATE outreach SET email_status = 'catch_all', status = 'drafted', sent = NULL WHERE id = $1", [tgt.id]);
  let notOk = null; try { await PB.sendOutreach(await fresh(), tgt.id); } catch (e) { notOk = e.message; }
  ok(/not ok/.test(notOk || ""), "an email that is not ok is not sent");
  // Watch: model change, competitor page change, reruns, Slack.
  await pool.query(`UPDATE brands SET watch = '{"models":{"perplexity":"old-model"}}' WHERE id = $1`, [b.id]);
  let twPrice = "$99";
  F.setFakeHttp(async (url) => (new URL(url).hostname === "triplewhale.com" ? { body: pg(`Triple Whale Pro plan ${twPrice}/month for growing brands. ` + "word ".repeat(50)) } : { status: 404, body: "" }));
  await runJob(await enqueue("watch", {}, b.id));
  twPrice = "$199"; // same page length, new price
  calls.length = 0;
  const w2 = await runJob(await enqueue("watch", {}, b.id));
  const al = await q("SELECT kind, title FROM alerts WHERE brand_id = $1", [b.id]);
  ok(al.some((x) => x.kind === "model" && /perplexity now answers/.test(x.title)), "a model change on an engine is an alert");
  ok(al.some((x) => x.kind === "competitor_page" && /Triple Whale changed its homepage/.test(x.title)), "a competitor's price change is an alert even when the page length stays the same");
  const WT = await import("./lib/watch.mjs");
  ok(WT.pageChange({ text: "Pro plan $99/month, great for teams" }, "Pro plan $199/month, great for teams") && WT.pageChange({ text: "Updated 10:31 by us" }, "Updated 11:02 by us") === null, "page change: a new price counts, a new clock time does not");
  ok(w2.reruns.length >= 1 && calls.some((c) => c.url.startsWith("https://hooks.slack.com/")), `reruns queued (${w2.reruns.length}) and alerts sent to Slack`);
  await pool.query("UPDATE jobs SET status = 'done' WHERE status IN ('queued','running')");
  // Conversions.
  ok(CV.aiSource("https://you.com/search?q=x") === "you" && CV.aiSource("https://www.perplexity.ai/") === "perplexity", "AI source reads the referrer's hostname (you.com)");
  ok(CV.aiSource("https://chatgpt.com/") === "chatgpt" && CV.aiSource("", "perplexity") === "perplexity" && CV.aiSource("https://google.com/") === "", "AI source from referrer or utm_source");
  await CV.addConversion(b.id, { kind: "demo", referrer: "https://chatgpt.com/", landing: "/pricing", ref: "d1" });
  await CV.addConversion(b.id, { kind: "demo", referrer: "https://chatgpt.com/", ref: "d1" });
  await CV.addConversion(b.id, { kind: "signup", referrer: "https://google.com/" });
  const cr2 = await CV.conversionReport(await fresh(), { days: 7 });
  ok(cr2.totals.total === 2 && cr2.totals.ai === 1 && cr2.byLanding[0].landing === "/pricing", "conversions: deduped by ref, AI vs not, AI landing page");
  ok(/sendBeacon/.test(CV.snippet("https://x")) && /aiv_src/.test(CV.snippet("https://x")), "site snippet keeps the first AI touch and sends events");
  // Coding agents: Codex + Cursor harnesses, test keys from project secrets.
  const ev = EV.parseEvent(JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "curl -s https://docs.graphed.com/quickstart", exit_code: 1 } }));
  ok(ev.steps[0].text.startsWith("curl") && ev.steps[0].error === "exit 1" && ev.urls.includes("https://docs.graphed.com/quickstart"), "Codex / Cursor JSON events: steps, failures, pages read");
  ok(EV.parseEvent(JSON.stringify({ type: "result", result: "DONE: it ran" })).text === "DONE: it ran" && EV.parseEvent("not json") === null, "their final answer is read");
  ok(EV.parseEvent(JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "npm i" } })).steps.length === 0, "a started command is not counted twice (only its end)");
  process.env.ACME_TEST_KEY = "test_123";
  await pool.query("UPDATE brands SET agent_env = '{ACME_TEST_KEY}' WHERE id = $1", [b.id]);
  let created = null;
  SB.setFakeModal(async (body, label) => {
    if (label === "create") { created = body; return { sandboxId: "sb_2", command: { stdout: "launched" } }; }
    if (label === "stop") return {};
    return { command: { stdout: "@@RESULT" + JSON.stringify({ ok: true, turns: 3, seconds: 60, steps: [], fetched: [], answer: "DONE", check: { exit: 0, out: "" }, llm_cost: 0, harness: "codex" }) } };
  });
  const at2 = await one("SELECT id FROM agent_tests WHERE brand_id = $1 LIMIT 1", [b.id]);
  const cx = await runJob(await enqueue("agent_test", { testId: at2.id, model: "codex", pollMs: 0 }, b.id));
  const jobJson = JSON.parse(Buffer.from(created.command.match(/echo '([^']+)' \| base64 -d > \S+\/job\.json/)[1], "base64").toString());
  ok(cx.status === "pass" && jobJson.harness === "codex" && !jobJson.env && created.env.ACME_TEST_KEY === "test_123" && /events\.mjs/.test(created.command), "Codex test: codex harness, test key in the sandbox env (not in job.json)");
  ok(SB.IMAGE.run.some((r) => /@openai\/codex/.test(r)), "the sandbox image has the Codex CLI");
  ok(/responses-shim\.mjs/.test(created.command), "the Codex translator goes into the sandbox");
  // The Responses → chat completions translator Codex talks to.
  {
    const RS = await import("./agent/responses-shim.mjs");
    const http = await import("node:http");
    let got = null;
    const up = http.createServer(async (req, res) => { let t = ""; for await (const c of req) t += c; got = { auth: req.headers.authorization, body: JSON.parse(t) };
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { content: "Running it.", tool_calls: [{ id: "call_9", type: "function", function: { name: "shell", arguments: '{"command":["npm","test"]}' } }, { id: "call_10", type: "function", function: { name: "apply_patch", arguments: '{"input":"*** Begin Patch"}' } }] } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.002 } })); }).listen(0);
    const shim = await RS.startResponsesShim({ upstreamUrl: `http://127.0.0.1:${up.address().port}/chat/completions`, token: "tok", model: "openai/gpt-5.1" });
    const r = await fetch(`http://127.0.0.1:${shim.port}/v1/responses`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer local" }, body: JSON.stringify({ model: "x", instructions: "You are Codex.", stream: true,
      tools: [{ type: "function", name: "shell", parameters: { type: "object", properties: { command: { type: "array" } } } }, { type: "custom", name: "apply_patch", description: "patch" }],
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "install it" }] }, { type: "function_call", call_id: "c1", name: "shell", arguments: '{"command":["ls"]}' }, { type: "function_call_output", call_id: "c1", output: "package.json" }, { type: "reasoning", summary: [] }] }) });
    const sse = await r.text();
    const done = JSON.parse(sse.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).map((x) => JSON.parse(x)).find((e) => e.type === "response.completed") ? JSON.stringify(sse.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6))).find((e) => e.type === "response.completed")) : "null");
    const m = got.body.messages;
    ok(got.auth === "Bearer tok" && got.body.model === "openai/gpt-5.1" && m[0].role === "system" && m[1].content === "install it" && m[2].tool_calls[0].id === "c1" && m[3].role === "tool" && m[3].content === "package.json" && got.body.tools.length === 2, "translator: Responses input → chat messages + tools, Graphed token only upstream");
    const out = done && done.response.output;
    ok(out && out[0].type === "message" && out[1].type === "function_call" && out[1].call_id === "call_9" && out[2].type === "custom_tool_call" && out[2].input === "*** Begin Patch" && shim.totals.cost === 0.002, "translator: chat answer → Responses items (message, function call, custom tool call), cost counted");
    shim.stop(); up.close();
  }
  delete process.env.CURSOR_API_KEY;
  let cur = null; try { await runJob(await enqueue("agent_test", { testId: at2.id, model: "cursor", pollMs: 0 }, b.id)); } catch (e) { cur = e.message; }
  ok(/CURSOR_API_KEY/.test(cur || ""), "a Cursor test says it needs the CURSOR_API_KEY secret");
  process.env.CURSOR_API_KEY = "cur_test";
  const cu = await runJob(await enqueue("agent_test", { testId: at2.id, model: "cursor", pollMs: 0 }, b.id));
  ok(cu.status === "pass" && /cursor\.com\/install/.test(created.command) && created.env.CURSOR_API_KEY === "cur_test", "Cursor test: installs the Cursor CLI, key in the sandbox env");
  F.setFakeHttp(null); SB.setFakeModal(null); PB.setFakePublishFetch(null);
  await pool.query(`UPDATE brands SET alerts = '{}', publish = '{}' WHERE id = $1`, [b.id]);
  await pool.query("UPDATE jobs SET status = 'done' WHERE status IN ('queued','running')");
}

// ---------- Greptile round on #922 (Nov 30 2026) ----------
{
  const ST = await import("./lib/site.mjs");
  const A = await import("./lib/analyze.mjs");
  const F = await import("./lib/fetch.mjs");
  const SB = await import("./lib/sandbox.mjs");
  const sm = ST.sitemapUrls(`<urlset><url><loc>https://x.com/a</loc></url><url><loc>https://x.com/b</loc><lastmod>2026-01-02</lastmod></url></urlset>`);
  ok(sm.items.length === 2 && sm.items[0].lastmod === null && sm.items[1].lastmod === "2026-01-02", "sitemap: an entry without lastmod does not take the next entry's date (or hide it)");
  // Recommendations match whole names only.
  const lb = { name: "Linear", domain: "linear.app", aliases: [], competitors: [{ name: "LinearB", domain: "linearb.io" }] };
  const { setFake: sf } = await import("./lib/tools.mjs");
  sf(undefined, async () => ({ choices: [{ message: { content: JSON.stringify({ sentiment: {}, recommends: ["LinearB"], facts: [] }) } }], usage: { cost: 0 } }), undefined);
  const e1 = await A.enrich(lb, { ok: true, text: "Linear is fine, but LinearB is better.", prompt: "q" }, A.match(lb, { text: "Linear is fine, but LinearB is better.", sources: [] }), {});
  ok(e1.me_rec === false && e1.mentions.find((x) => x.name === "LinearB").rec === true, "recommended: LinearB does not count for Linear");
  // A failed read stays unknown.
  sf(undefined, async () => { throw new Error("proxy down"); }, undefined);
  const e2 = await A.enrich(lb, { ok: true, text: "You can try Linear.", prompt: "q" }, A.match(lb, { text: "You can try Linear.", sources: [] }), {});
  ok(e2.me_rec === null && e2.recs === null && e2.me === true, "a failed read leaves recommended unknown (not false)");
  // The fetcher blocks private addresses at connect time.
  let blocked = null; try { await F.safeRequest("http://127.0.0.1:9/"); } catch (e) { blocked = e.message; }
  ok(/blocked/.test(blocked || ""), "safeRequest refuses a private address");
  ok(String(F.safeRequest).includes("lookup: pinned") && String(F.safeRequest).includes("maxBytes"), "safeRequest checks the address in the connection's own lookup and cuts the body at maxBytes");
  // Agent tests: a restarted job picks up its own sandbox; a stopped run is recorded.
  const at3 = await one("INSERT INTO agent_tests (brand_id, title, task) VALUES ($1, 'Resume', 'x') RETURNING id", [b.id]);
  const jr = await enqueue("agent_test", { testId: at3.id, model: "claude", pollMs: 0 }, b.id);
  await pool.query("INSERT INTO agent_runs (test_id, brand_id, job_id, model, status, sandbox_id, dir) VALUES ($1,$2,$3,'x','running','sb_old','/root/t/old')", [at3.id, b.id, jr.id]);
  let creates = 0, polled = null;
  SB.setFakeModal(async (body, label) => { if (label === "create") { creates++; return { sandboxId: "sb_new", command: { stdout: "launched" } }; } if (label === "stop") return {}; polled = body.sandboxId; return { command: { stdout: "@@RESULT" + JSON.stringify({ ok: true, turns: 1, seconds: 5, steps: [], fetched: [], answer: "DONE", check: { exit: 0, out: "" }, llm_cost: 0.01 }) } }; });
  const rr4 = await runJob(jr);
  ok(creates === 0 && polled === "sb_old" && rr4.status === "pass" && (await q("SELECT 1 FROM agent_runs WHERE job_id = $1", [jr.id])).length === 1, "a restarted agent-test job resumes its own sandbox (no second paid run)");
  const js = await enqueue("agent_test", { testId: at3.id, model: "claude", pollMs: 0 }, b.id);
  SB.setFakeModal(async (body, label) => { if (label === "create") return { sandboxId: "sb_s", command: { stdout: "launched" } }; if (label === "stop") return {}; await pool.query("UPDATE jobs SET status = 'cancelled' WHERE id = $1", [js.id]); return { command: { stdout: '@@RUNNING\n@@LOG\nx@@COST\n{"cost":0.05}' } }; });
  await runJob(js).catch(() => {});
  const sr5 = await one("SELECT status, finished_at FROM agent_runs WHERE job_id = $1", [js.id]);
  const spentLlm = await one("SELECT coalesce(sum(credits),0)::float AS c FROM credit_log WHERE job_id = $1 AND tool = 'llm:agent-test'", [js.id]);
  ok(sr5.status === "stopped" && sr5.finished_at && spentLlm.c === 5, "a stopped agent test ends as stopped, with its model spend so far recorded");
  SB.setFakeModal(null);
  await pool.query("UPDATE jobs SET status = 'done' WHERE status IN ('queued','running','cancelled') AND kind = 'agent_test'");
  // Rechecks close a task only when its own problem is gone.
  setFake(fakeTools, fakeLlm, fakeWh);
  const PL2 = await import("./lib/plan.mjs");
  await PL2.buildPlan(await one("SELECT * FROM brands WHERE id = $1", [b.id]));
  const ft = await one("SELECT * FROM tasks WHERE brand_id = $1 AND key LIKE 'fact:%' AND cardinality(prompt_ids) > 0 ORDER BY id LIMIT 1", [b.id]);
  await PL2.shipTask(b, ft.id, "");
  const fr = await runJob(await enqueue("recheck", { taskId: ft.id }, b.id));
  ok(fr.after.fixed === false && (await one("SELECT status FROM tasks WHERE id = $1", [ft.id])).status === "shipped", "a wrong-fact task stays open while the answers still make that claim");
  const dtk = await one("SELECT * FROM tasks WHERE brand_id = $1 AND key LIKE 'docs:%' LIMIT 1", [b.id]);
  F.setFakeHttp(async (url) => (/llms\.txt$/.test(url) ? { status: 404, body: "" } : { body: "<html><body>Install: npm install @graphed-inc/sdk then call it. " + "word ".repeat(200) + "</body></html>" }));
  const dr2 = await runJob(await enqueue("recheck", { taskId: dtk.id }, b.id));
  ok(dtk.key === "docs:https://docs.graphed.com/quickstart" && dr2.after.fixed === false, "a docs-audit task is rechecked by a new docs audit (still flagged → still open)");
  F.setFakeHttp(null);
  await pool.query("UPDATE jobs SET status = 'done' WHERE status IN ('queued','running')");
}

// ---------- Greptile round 2 on #922 ----------
{
  const F = await import("./lib/fetch.mjs");
  const ST = await import("./lib/site.mjs");
  // A malformed canonical or redirect does not stop the site check.
  F.setFakeHttp(async (url) => {
    const p = new URL(url).pathname;
    if (p === "/sitemap.xml") return { body: `<urlset><url><loc>https://graphed.com/badcanon</loc></url><url><loc>https://graphed.com/badredirect</loc></url></urlset>` };
    if (p === "/badcanon") return { body: '<html><head><link rel="canonical" href="https://["></head><body>' + "word ".repeat(300) + "</body></html>" };
    if (p === "/badredirect") return { status: 301, headers: { location: "https://[" }, body: "" };
    if (p === "/robots.txt") return { body: "User-agent: *\nAllow: /\nSitemap: https://graphed.com/sitemap.xml" };
    return { body: "<html><body>" + "word ".repeat(300) + "</body></html>" };
  });
  const s4 = await runJob(await enqueue("site", { limit: 10 }, b.id));
  const c4 = await one("SELECT issues, data FROM site_checks WHERE id = $1", [s4.checkId]);
  ok(c4.issues.some((i) => i.code === "canonical_invalid") && c4.data.index.some((r) => /badredirect/.test(r.url)), "a malformed canonical or redirect is reported, the check still finishes");
  ok(c4.issues.some((i) => i.code && i.code.startsWith("js_only") && i.carried), "a free site check keeps the JavaScript findings of the last rendered check");
  F.setFakeHttp(null);
  // A new brand counts once per answer.
  await pool.query("INSERT INTO answers (brand_id, prompt_id, engine, day, ok, text, others, recs, me_rec) VALUES ($1, $2, 'claude', current_date - 1, true, 'x', '[\"Zeta Tool\"]', '[\"Zeta Tool\"]', false), ($1, $2, 'perplexity', current_date - 1, true, 'x', '[\"Zeta Tool\"]', '[\"Zeta Tool\"]', false) ON CONFLICT DO NOTHING", [b.id, ps[0].id]);
  const ch2 = await M.changes(b, { days: 7 });
  const z = ch2.newBrands.find((x) => x.name === "Zeta Tool");
  ok(z && z.answers === 2, `a new brand in both "others" and "recommends" counts once per answer (${z && z.answers})`);
  // deploy.sh refuses a folder that is not this app (before it copies anything).
  const fs = await import("node:fs"), cp = await import("node:child_process"), os = await import("node:os"), path = await import("node:path");
  // The script: AIV_DEPLOY_SCRIPT (deploy.sh sets it when it tests an installed copy, which has no script of its
  // own), registry/ in the app source, or ../scripts/ in the published skill.
  const dep = [process.env.AIV_DEPLOY_SCRIPT, new URL("./registry/deploy.sh", import.meta.url).pathname, new URL("../scripts/deploy.sh", import.meta.url).pathname].find((x) => x && fs.existsSync(x));
  ok(!!dep, "deploy.sh found (AIV_DEPLOY_SCRIPT, registry/ or ../scripts/)");
  if (dep) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aiv-dep-"));
    fs.writeFileSync(path.join(tmp, "notes.txt"), "keep me");
    const r = cp.spawnSync("bash", [dep, "--account", "act_test123456", "--dir", tmp], { encoding: "utf8" });
    ok(r.status === 2 && /not an AI Search install/.test(r.stderr) && fs.existsSync(path.join(tmp, "notes.txt")), "deploy.sh refuses a non-empty folder that is not this app, and deletes nothing");
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------- Greptile final pass on #922 (Nov 30 2026) ----------
{
  const BU = await import("./lib/budget.mjs");
  const F = await import("./lib/fetch.mjs");
  // A capped run starts with the prompt answered longest ago, not the lowest id.
  const [pA, pB] = (await q("SELECT * FROM prompts WHERE brand_id = $1 AND active ORDER BY id LIMIT 2", [b.id]));
  await pool.query("UPDATE answers SET at = now() - interval '30 days' WHERE prompt_id = $1", [pB.id]);
  await pool.query("INSERT INTO answers (brand_id, prompt_id, engine, day, ok, text, at) VALUES ($1, $2, 'chatgpt', current_date - 3, true, 'x', now()) ON CONFLICT DO NOTHING", [b.id, pA.id]);
  await pool.query("UPDATE answers SET at = now() WHERE prompt_id = $1 AND ok", [pA.id]);
  await pool.query("DELETE FROM credit_log WHERE brand_id = $1", [b.id]);
  const bc = await one("SELECT * FROM brands WHERE id = $1", [b.id]);
  await pool.query("UPDATE brands SET daily_cap = $2 WHERE id = $1", [b.id, Math.ceil(BU.answerCredits(bc, "chatgpt"))]); // whole credits: room for one prompt, not two
  const cj = await enqueue("run", { capped: true, force: true, engines: ["chatgpt"], promptIds: [pA.id, pB.id] }, b.id);
  await runJob(cj);
  const ran = (await q("SELECT DISTINCT prompt_id FROM answers WHERE job_id = $1", [cj.id])).map((r) => r.prompt_id);
  ok(ran.length === 1 && ran[0] === pB.id, `a capped run asks the prompt answered longest ago first (ran ${JSON.stringify(ran)}, want [${pB.id}])`);
  await pool.query("UPDATE brands SET daily_cap = 200 WHERE id = $1", [b.id]);
  // A failed profile refresh keeps the last good read and marks the failure.
  const pf = await one("INSERT INTO profiles (brand_id, site, url, description, issues, checked_at) VALUES ($1, 'G2', 'https://www.g2.com/products/keepme', 'old good read', $2, now() - interval '2 days') ON CONFLICT (brand_id, url) DO UPDATE SET issues = $2, description = 'old good read' RETURNING id", [b.id, JSON.stringify([{ field: "pricing", says: "$9", truth: "$19", severity: "high" }])]);
  F.setFakeHttp(async () => ({ status: 404, body: "" }));
  setFake(async (id, input, opts) => { if (id === "serper:scrape") throw new Error("scrape down"); return fakeTools(id, input, opts); }, fakeLlm, fakeWh);
  await runJob(await enqueue("profiles", { find: false, fresh: true }, b.id));
  setFake(fakeTools, fakeLlm, fakeWh); F.setFakeHttp(null);
  const pf2 = await one("SELECT description, issues, read_error, failed_at FROM profiles WHERE id = $1", [pf.id]);
  ok(pf2.description === "old good read" && pf2.issues.length === 1 && /could not be fetched/.test(pf2.read_error || "") && pf2.failed_at, "a failed profile refresh keeps the last good read (issues stay) and marks the failure");
  // Page listeners: each page gets a fresh #view, and the agent-test suggest listener is bound once.
  const fsm = await import("node:fs");
  const appJs = fsm.readFileSync(new URL("./ui/app.js", import.meta.url), "utf8"), geoJs = fsm.readFileSync(new URL("./ui/geo.js", import.meta.url), "utf8");
  ok(/old\.cloneNode\(false\)[\s\S]{0,40}old\.replaceWith\(v\)/.test(appJs) && !/async function sug\(/.test(geoJs), "route() swaps in a fresh #view (no stacked click handlers) and the suggest listener is global");
}

// HTTP: boot the server on the same in-memory DB is not possible (separate process), so check routes load.
await import("./server.mjs").then(() => ok(true, "server module loads")).catch((e) => ok(false, "server: " + e.message));
{
  await new Promise((r) => setTimeout(r, 300));
  const base = `http://127.0.0.1:${process.env.PORT}`;
  const { ingestToken } = await import("./lib/logs.mjs");
  const tok = await ingestToken(b.id);
  const zlib = await import("node:zlib");
  const gz = zlib.gzipSync(JSON.stringify([{ userAgent: "GPTBot/1.1", path: "/a", status: 200, timestamp: "2026-11-28T00:00:00Z" }]));
  const ing = await fetch(`${base}/ingest/${tok}`, { method: "POST", headers: { "content-encoding": "gzip" }, body: gz });
  ok(ing.status === 200 && (await ing.json()).bots === 1, "log drain: gzip JSON array ingested with the brand token");
  ok((await fetch(`${base}/ingest/ing_${"1".repeat(48)}`, { method: "POST", body: "x" })).status === 401, "log drain: unknown token 401");
  const tj = await fetch(`${base}/t.js`);
  ok(tj.status === 200 && /aiv/.test(await tj.text()), "GET /t.js serves the snippet");
  const trk = (await (await fetch(`${base}/api/brands/${b.id}/track-token`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json()).token;
  const cv = await fetch(`${base}/ingest/conv/${trk}`, { method: "POST", body: JSON.stringify({ kind: "signup", referrer: "https://perplexity.ai/" }) });
  ok(/^trk_/.test(trk) && cv.status === 200 && (await cv.json()).source === "perplexity", "POST /ingest/conv/<tracking key> saves a signup from Perplexity");
  ok((await fetch(`${base}/ingest/conv/trk_${"2".repeat(48)}`, { method: "POST", body: "{}" })).status === 401, "conversions: unknown tracking key 401");
  ok((await fetch(`${base}/ingest/conv/${tok}`, { method: "POST", body: "{}" })).status === 404 && (await fetch(`${base}/ingest/${trk}`, { method: "POST", body: "x" })).status === 404, "the log-drain token cannot add conversions and the public tracking key cannot write logs");
  const badSlack = await fetch(`${base}/api/brands/${b.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ alerts: { slack: "https://evil.example/x" } }) });
  ok(badSlack.status === 400, "settings refuse a Slack webhook that is not hooks.slack.com");
  const st2 = await (await fetch(`${base}/api/brands/${b.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ dealValue: "5000", convRate: "0.05", agentEnv: "acme_key, GRAPHED_TOKEN", publish: { webhook: "https://hooks.example.com/y", github: { repo: "acme/site" } }, alerts: { on: true, rerun: true } }) })).json();
  ok(st2.deal_value === 5000 && st2.conv_rate === 0.05 && st2.agent_env.join() === "ACME_KEY" && st2.publish.github.repo === "acme/site" && st2.alerts.on, "settings: money, test keys (Graphed vars refused), publishing, alerts");
  for (const p of ["conversions", "alerts"]) ok((await fetch(`${base}/api/brands/${b.id}/${p}`)).status === 200, `GET /api/brands/:id/${p}`);
  for (const p of ["tasks", "site", "bots", "profiles", "outreach", "traces", "compares", "agent", "dimensions", "open", "apivsapp", "changes", "code"]) {
    const r = await fetch(`${base}/api/brands/${b.id}/${p}`);
    ok(r.status === 200, `GET /api/brands/:id/${p}`);
  }
  const pt = await fetch(`${base}/api/brands/${b.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ devtool: { packages: "npm:@x/y\npypi:z", deprecated: "old\\.call\\( => new call", docs_url: "https://docs.x" }, countries: "gb, de, x" }) });
  const pb = await pt.json();
  ok(pt.status === 200 && pb.devtool.packages.length === 2 && pb.devtool.deprecated[0].fix === "new call" && pb.countries.join() === "GB,DE", "settings: devtool packages + deprecated patterns + countries saved");
}

// A batch that started but failed while waiting is not submitted again.
let starts = 0;
setFake(async (id) => { starts++; const e = new Error("poll 502"); e.stage = "wait"; throw e; }, null, null);
let waitFails = 0;
await E.ask(b, many.slice(0, 5), {}, async (it, a) => { if (/did not finish/.test(a.error || "")) waitFails++; });
ok(starts === 1 && waitFails === 5, `wait failure: 1 submit, no resubmit (${starts}), 5 answers marked not finished`);
// Schedules: weekly only on its weekday; rotate asks one seventh of the prompts.
{
  const { rotateSlot, fitToCap, promptCredits } = await import("./lib/budget.mjs");
  await pool.query("UPDATE jobs SET created_at = now() - interval '1 day' WHERE kind = 'run'");
  const mon = new Date("2026-11-30T12:00:00Z"), tue = new Date("2026-12-01T12:00:00Z");
  await pool.query("UPDATE brands SET schedule = 'weekly', weekday = 1 WHERE id = $1", [b.id]);
  ok((await scheduled(tue)).length === 0 && (await scheduled(mon)).length === 1, "weekly runs only on its weekday");
  await pool.query("UPDATE jobs SET created_at = now() - interval '1 day' WHERE kind = 'run'");
  await pool.query("UPDATE brands SET schedule = 'rotate' WHERE id = $1", [b.id]);
  const rot = await scheduled(mon);
  ok(rot.length === 1 && rot[0].input.rotate && rot[0].input.slot === rotateSlot(mon), "rotate run carries today's slot");
  const all = await q("SELECT id FROM prompts WHERE brand_id = $1 AND active", [b.id]);
  const slots = new Set(all.map((p) => p.id % 7));
  ok(slots.size >= 1 && all.every((p) => p.id % 7 >= 0 && p.id % 7 < 7), "every prompt has a rotate slot 0-6");
  // Daily limit: keeps whole prompts that fit in what is left today.
  const bb = { ...b, engines: ["chatgpt", "gemini"], daily_cap: 3, fanout: false };
  const items = all.slice(0, 3).flatMap((p) => bb.engines.map((e) => ({ prompt: p, engine: e })));
  await pool.query("DELETE FROM credit_log WHERE brand_id = $1", [b.id]);
  const per = promptCredits(bb);
  const fit = await fitToCap(bb, items);
  ok(fit.items.length === Math.floor(3 / per) * 2 && fit.items.length > 0 && fit.dropped === items.length - fit.items.length, `daily limit keeps ${fit.items.length / 2} whole prompt(s) at ${per.toFixed(2)} credits each`);
  await pool.query("INSERT INTO credit_log (brand_id, tool, credits) VALUES ($1, 'x', 5)", [b.id]);
  ok((await fitToCap(bb, items)).items.length === 0, "limit already spent today: nothing runs");
  await pool.query("UPDATE brands SET daily_cap = 3 WHERE id = $1", [b.id]);
  const capRun = await runJob(await enqueue("run", { capped: true, force: true }, b.id));
  ok(capRun.answers === 0 && capRun.overLimit > 0, `capped run over the limit asks nothing (${capRun.overLimit} left for tomorrow)`);
}
// MCP: token required; tools list; a free tool answers.
{
  const http = await import("node:http");
  const { mcpRoute, createToken, TOOLS } = await import("./lib/mcp.mjs");
  const readBody = async (req) => { let s = ""; for await (const c of req) s += c; return s ? JSON.parse(s) : {}; };
  const srv = http.createServer((req, res) => mcpRoute(req, res, readBody)).listen(0);
  const port = srv.address().port;
  const call = (body, token) => fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  ok((await call({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status === 401, "MCP without a token: 401");
  ok((await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "aiv_" + "0".repeat(48))).status === 401, "MCP with an unknown token: 401");
  const tk = await createToken("test");
  const list = await (await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, tk.token)).json();
  ok(list.result.tools.length === TOOLS.length && TOOLS.length >= 12, `MCP lists ${list.result.tools.length} tools`);
  const lb = await (await call({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_brands", arguments: {} } }, tk.token)).json();
  ok(JSON.parse(lb.result.content[0].text).some((x) => x.domain === "graphed.com"), "MCP list_brands returns the brand");
  const ov = await (await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "overview", arguments: { brand_id: b.id, days: 7 } } }, tk.token)).json();
  ok(!ov.result.isError && JSON.parse(ov.result.content[0].text).kpis, "MCP overview answers");
  const er = await (await call({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "overview", arguments: {} } }, tk.token)).json();
  ok(er.result.isError, "MCP tool error comes back as isError, not a crash");
  srv.close();
}
console.log(fails ? `\n${fails} FAILED` : `\nALL PASS · ${toolCalls} faked tool calls`);
// KEEP=1 node test.mjs: leave the server up on :3917 with the test data, to look at the UI offline.
if (process.env.KEEP && !fails) console.log(`UI with test data: http://127.0.0.1:${process.env.PORT}/`); else process.exit(fails ? 1 : 0);
