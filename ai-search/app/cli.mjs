// Terminal access (inside the deployed image):
//   graphed exec --project ai-search --account <act> -- node cli.mjs <command>
//     brands                              list brands
//     add <domain> [name] [--competitors "Name, rival.com; Other, other.com"] [--topics "a, b"] [--no-keywords]
//                                         new brand + setup (inline, ≈ 30 credits with keyword research)
//     prompts <brandId>                   prompts with visibility (last 7 days)
//     run <brandId> [--prompts 1,2] [--engines chatgpt,aio] [--force] [--retry-failed]   run now (inline)
//     estimate <brandId>                  credits of a full run + what is left of today's limit
//     schedule <brandId> off|daily|weekly|rotate [dailyCapCredits]
//     token [name]                        make an MCP token (printed one time)
//     keywords <brandId> [--add] [--seeds a,b] [--audiences x,y] [--count 25] [--min-volume 10]
//                                         DataForSEO "best X for Y" research → prompts with volume
//     reanalyze <brandId> [days]          re-read saved answers after competitor / fact changes
//     overview <brandId> [days]           KPIs, engines, brands
//     citations <brandId> [days]          top cited domains + outreach list
//     traffic <brandId> [days]            GA4 AI referrals + Search Console
//     status                              recent jobs + credits (30 days)
//     sql "<select …>"                    read-only query
//   playbook (see `node cli.mjs help`): site, plan, tasks, draft, recheck, profiles, trace, outreach-build, mine,
//     variants, compare, dev-prompts, releases, agent-test, logs, bots, threads, outreach-check, code-sources,
//     research-ideas, docs-audit, watch, sync-replies, publish, send, conversions, alerts
//   --out <key>  also save the output to project storage (exec output often drops), then:
//     graphed storage download <key> . --project ai-search
import { migrate, pool, q, one } from "./lib/db.mjs";
import { enqueue, runJob, brand } from "./lib/jobs.mjs";
import { overview, promptTable, citations } from "./lib/metrics.mjs";
import { aiTraffic, searchConsole } from "./lib/warehouse.mjs";
import { cleanDomain } from "./lib/analyze.mjs";

const [cmd, ...args] = process.argv.slice(2);
const flag = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : null; };
const outKey = flag("out");
let captured = "";
if (outKey) { const w = process.stdout.write.bind(process.stdout); process.stdout.write = (c, ...r) => { captured += c; return w(c, ...r); }; }
const print = (x) => console.log(typeof x === "string" ? x : JSON.stringify(x, null, 2));
// Run a job here and now (not on the worker), so the terminal shows the result.
async function inline(kind, input, brandId) {
  const j = await enqueue(kind, input, brandId);
  await pool.query("UPDATE jobs SET status = 'running', started_at = now(), heartbeat_at = now() WHERE id = $1", [j.id]);
  return runJob(j);
}
await migrate();
try {
  if (cmd === "brands") console.table(await q("SELECT id, name, domain, schedule, daily_cap, array_length(engines,1) AS engines, (SELECT count(*) FROM prompts p WHERE p.brand_id = b.id AND active) AS prompts, gsc_site, ga4_property FROM brands b ORDER BY id"));
  else if (cmd === "add") {
    const d = cleanDomain(args[0]);
    if (!d.includes(".")) throw new Error("add <domain> [name] [--competitors \"Name, rival.com; Other, other.com\"] [--topics \"a, b\"] [--no-keywords]");
    const name = args[1] && !args[1].startsWith("--") ? args[1] : d.split(".")[0];
    const comps = (flag("competitors") || "").split(";").map((l) => l.trim()).filter(Boolean).slice(0, 10).map((l) => {
      const parts = l.split(/\s*,\s*/).filter(Boolean); const dom = parts.find((x) => /\.[a-z]{2,}$/i.test(x)) || "";
      return { name: (parts.find((x) => x !== dom) || dom.split(".")[0]).slice(0, 80), domain: cleanDomain(dom), aliases: [] };
    });
    const b = await one("INSERT INTO brands (name, domain, competitors) VALUES ($1,$2,$3) RETURNING *", [name, d, JSON.stringify(comps)]);
    const topics = (flag("topics") || "").split(",").map((t) => t.trim()).filter(Boolean);
    const j = await enqueue("setup", { topics, keywords: !args.includes("--no-keywords") }, b.id);
    await pool.query("UPDATE jobs SET status = 'running', started_at = now(), heartbeat_at = now() WHERE id = $1", [j.id]);
    print({ brand: b.id, setup: await runJob(j) });
  } else if (cmd === "prompts") console.table((await promptTable(await brand(Number(args[0])), { days: 7 })).map((p) => ({ id: p.id, topic: p.topic, visibility: p.visibility, answers: p.answers, leader: p.leader, prompt: p.prompt.slice(0, 80) })));
  else if (cmd === "run") {
    const input = {};
    if (flag("prompts")) input.promptIds = flag("prompts").split(",").map(Number);
    if (flag("engines")) input.engines = flag("engines").split(",");
    if (args.includes("--force")) input.force = true;
    if (args.includes("--retry-failed")) input.retryFailed = true;
    const j = await enqueue("run", input, Number(args[0]));
    await pool.query("UPDATE jobs SET status = 'running', started_at = now(), heartbeat_at = now() WHERE id = $1", [j.id]);
    print(await runJob(j));
  } else if (cmd === "token") {
    const { createToken } = await import("./lib/mcp.mjs");
    const t = await createToken(args[0] || "Agent");
    console.log(`token (shown one time): ${t.token}`);
  } else if (cmd === "schedule") {
    const [bid, sched, cap] = args;
    if (!["off", "daily", "weekly", "rotate"].includes(sched)) throw new Error("schedule <brandId> off|daily|weekly|rotate [dailyCapCredits]");
    print(await one("UPDATE brands SET schedule = $2, daily = ($2 <> 'off'), daily_cap = coalesce($3::int, daily_cap) WHERE id = $1 RETURNING id, name, schedule, weekday, daily_cap", [Number(bid), sched, cap != null ? Number(cap) : null]));
  } else if (cmd === "estimate") {
    const { runEstimate } = await import("./lib/budget.mjs");
    print(await runEstimate(await brand(Number(args[0]))));
  } else if (cmd === "keywords") {
    const input = { add: args.includes("--add") };
    if (flag("seeds")) input.seeds = flag("seeds").split(",").map((s) => s.trim());
    if (flag("audiences")) input.audiences = flag("audiences").split(",").map((s) => s.trim());
    if (flag("count")) input.count = Number(flag("count"));
    if (flag("min-volume")) input.minVolume = Number(flag("min-volume"));
    const j = await enqueue("keywords", input, Number(args[0]));
    await pool.query("UPDATE jobs SET status = 'running', started_at = now(), heartbeat_at = now() WHERE id = $1", [j.id]);
    const r = await runJob(j);
    console.log(`seeds: ${r.seeds.join(", ")} · ${r.combos} combos · ${r.candidates.length} candidates · ${r.picked} picked${r.added != null ? ` · ${r.added} added` : ""}`);
    console.table(r.candidates.filter((c) => c.pick).map((c) => ({ keyword: c.keyword, volume: c.volume, cpc: c.cpc, kd: c.kd, topic: c.topic, source: c.source, tracked: c.tracked })));
  } else if (cmd === "reanalyze") {
    const j = await enqueue("reanalyze", { days: Number(args[1] || 30) }, Number(args[0]));
    await pool.query("UPDATE jobs SET status = 'running', started_at = now(), heartbeat_at = now() WHERE id = $1", [j.id]);
    print(await runJob(j));
  } else if (cmd === "overview") { const o = await overview(await brand(Number(args[0])), { days: Number(args[1] || 7) }); print({ kpis: o.kpis, prev: o.prev, engines: o.engines.map((e) => ({ engine: e.id, answers: e.answers, visibility: e.visibility, cited: e.cited })), brands: o.brands, discovered: o.discovered.slice(0, 10) }); }
  else if (cmd === "citations") { const c = await citations(await brand(Number(args[0])), { days: Number(args[1] || 7) }); print({ answers: c.answers, types: c.types, top: c.domains.slice(0, 20), outreach: c.outreach.slice(0, 15), yourPages: c.yourPages.slice(0, 15) }); }
  else if (cmd === "traffic") { const b = await brand(Number(args[0])); const d = Number(args[1] || 28); const g = await aiTraffic(b, { days: d }); const s = await searchConsole(b, { days: d }); print({ ga4: g.connected ? { totals: g.totals, assistants: g.assistants, landing: g.landing.slice(0, 10) } : g, gsc: s.connected ? { totals: s.totals, questions: s.questions.slice(0, 15) } : s }); }
  else if (cmd === "status") { console.table(await q("SELECT id, brand_id, kind, status, progress, round(credits::numeric, 2) AS credits, created_at FROM jobs ORDER BY id DESC LIMIT 15")); print(await one("SELECT round(coalesce(sum(credits),0)::numeric, 2) AS credits_30d FROM credit_log WHERE at > now() - interval '30 days'")); }
  else if (cmd === "sql") { if (!/^\s*(select|with)\b/i.test(args[0] || "")) throw new Error("read-only: SELECT or WITH only"); console.table(await q(args[0])); }
  // ---------- playbook ----------
  else if (["site", "plan", "profiles", "trace", "outreach-build", "dev-prompts", "releases", "threads", "outreach-check", "code-sources", "research-ideas", "docs-audit", "watch", "sync-replies"].includes(cmd)) {
    const kind = cmd.replace(/-/g, "_");
    const input = cmd === "site" && flag("limit") ? { limit: Number(flag("limit")) } : cmd === "dev-prompts" ? { count: Number(flag("count") || 15) } : {};
    print(await inline(kind, input, Number(args[0])));
  } else if (cmd === "mine") {
    // mine <id> calls|tickets|chats|reviews|reddit [--file transcript.txt]
    const text = flag("file") ? (await import("node:fs")).readFileSync(flag("file"), "utf8") : "";
    const r = await inline("mine", { kind: args[1] || "reddit", text }, Number(args[0]));
    print({ found: r.found, added: r.added, prompts: r.prompts.slice(0, 20).map((p) => p.prompt) });
  } else if (cmd === "variants") print(await inline("variants", { promptIds: (flag("prompts") || "").split(",").map(Number).filter(Boolean), dims: (flag("dims") || "lang,qtype,persona").split(","), countries: (flag("countries") || "").split(",").filter(Boolean) }, Number(args[0])));
  else if (cmd === "compare") print(await inline("compare", flag("prompt") ? { promptId: Number(flag("prompt")) } : { theirUrl: flag("their"), yourUrl: flag("yours") || undefined }, Number(args[0])));
  else if (cmd === "tasks") console.table((await q("SELECT id, impact, area, kind, status, left(title, 90) AS title FROM tasks WHERE brand_id = $1 AND status NOT IN ('done','dismissed') ORDER BY impact DESC LIMIT $2", [Number(args[0]), Number(args[1] || 30)])));
  else if (cmd === "draft") { const t = await one("SELECT brand_id FROM tasks WHERE id = $1", [Number(args[0])]); print((await inline("draft", { taskId: Number(args[0]) }, t.brand_id)).draft); }
  else if (cmd === "recheck") { const t = await one("SELECT brand_id FROM tasks WHERE id = $1", [Number(args[0])]); print(await inline("recheck", { taskId: Number(args[0]) }, t.brand_id)); }
  else if (cmd === "agent-test") print(await inline("agent_test", { testId: Number(args[1]), model: args[2] || "claude" }, Number(args[0])));
  else if (cmd === "publish") { const t = await one("SELECT brand_id FROM tasks WHERE id = $1", [Number(args[0])]); const { publishTask } = await import("./lib/publish.mjs"); print((await publishTask(await brand(t.brand_id), Number(args[0]), args[1])).published); }
  else if (cmd === "send") { const o = await one("SELECT brand_id FROM outreach WHERE id = $1", [Number(args[0])]); const { sendOutreach } = await import("./lib/publish.mjs"); print((await sendOutreach(await brand(o.brand_id), Number(args[0]))).sent); }
  else if (cmd === "conversions") { const { conversionReport } = await import("./lib/conversions.mjs"); print(await conversionReport(await brand(Number(args[0])), { days: Number(args[1] || 28) })); }
  else if (cmd === "alerts") console.table(await q("SELECT id, kind, left(title, 80) AS title, at, sent_at FROM alerts WHERE brand_id = $1 ORDER BY id DESC LIMIT 30", [Number(args[0])]));
  else if (cmd === "logs") { const { ingest } = await import("./lib/logs.mjs"); print(await ingest(Number(args[0]), (await import("node:fs")).readFileSync(args[1], "utf8"))); }
  else if (cmd === "bots") { const { botReport } = await import("./lib/logs.mjs"); const r = await botReport(await brand(Number(args[0])), { days: Number(args[1] || 30) }); print({ bots: r.bots, errors: r.errors.slice(0, 20), top: r.paths.slice(0, 20) }); }
  else console.log("playbook: site <id> [--limit 150] | plan <id> | tasks <id> [n] | draft <taskId> | recheck <taskId> | profiles <id> | trace <id> | outreach-build <id> | mine <id> calls|tickets|chats|reviews|reddit [--file f] | variants <id> --prompts 1,2 [--dims lang,qtype,persona,budget,use_case] [--countries GB,DE] | compare <id> --prompt <pid> | --their <url> [--yours <url>] | dev-prompts <id> [--count 15] | releases <id> | agent-test <id> <testId> [claude|codex|cursor|gpt|gemini] | logs <id> <file> | bots <id> [days] | threads <id> | outreach-check <id> | code-sources <id> | research-ideas <id> | docs-audit <id> | watch <id> | sync-replies <id> | publish <taskId> webhook|github | send <outreachId> | conversions <id> [days] | alerts <id>");
  if (!cmd || cmd === "help") console.log("commands: brands | add <domain> [name] | estimate <id> | schedule <id> off|daily|weekly|rotate [cap] | token [name] | prompts <id> | run <id> [--prompts 1,2] [--engines a,b] [--force] | overview <id> [days] | citations <id> [days] | traffic <id> [days] | status | sql \"<select>\"");
} finally {
  await pool.end();
  if (outKey) await (await import("./lib/storage.mjs")).putObject(outKey, captured, "text/plain");
}
