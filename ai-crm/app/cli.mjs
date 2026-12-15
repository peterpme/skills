#!/usr/bin/env node
// Terminal access: graphed exec --project ai-crm -- sh -c 'node cli.mjs <command>; sleep 5'
// The CLI runs the same actions as the UI, the API and MCP.
import * as db from "./lib/db.mjs";
import { act, ACTIONS } from "./lib/actions.mjs";
import { member } from "./lib/connect.mjs";
import { enqueue, runInline, waitJob } from "./lib/runner.mjs";
import { usd } from "./lib/util.mjs";

const [cmd, ...rest] = process.argv.slice(2);
const flags = {}, args = [];
for (let i = 0; i < rest.length; i++) { if (rest[i].startsWith("--")) { const k = rest[i].slice(2); flags[k] = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[++i] : true; } else args.push(rest[i]); }
const out = (x) => console.log(typeof x === "string" ? x : JSON.stringify(x, null, 2));
const table = (rows, cols) => { if (!rows.length) return console.log("(none)"); const w = cols.map((c) => Math.min(60, Math.max(c.length, ...rows.map((r) => String(r[c] ?? "").length)))); console.log(cols.map((c, i) => c.padEnd(w[i])).join("  ")); for (const r of rows) console.log(cols.map((c, i) => String(r[c] ?? "").slice(0, 60).padEnd(w[i])).join("  ")); };
const HELP = `AI CRM
  status                              setup, counts, budget
  brief [--write]                     the morning brief (--write makes a new one now)
  plan [--run]                        today's ranked work (--run does it inside the budget)
  pipeline | records <companies|people|deals> [q] | show <type> <id> | context <domain>
  outcomes "<what you want, and a budget>" | budget <usd a month>
  instruct "<standing instruction>"
  connections | adopt <conn_id> [kind] | connect <app>
  job <hourly|daily|capture|organize|backfill|brief|weekly> [--months n] [--wait]
  import <connection id> [--write] [--limit n]     dry run unless --write
  runs | run <id> | undo <run id>
  ask "<question>" | sql "<select>"
  token <name> [--read] | spend | schedule on|off | company "<name>" <domain> "<what we sell>"
  sample load|clear
  act <action> '<json>'               any action (${ACTIONS.length} in all)`;

await db.open();
const me = await member(flags.as || "cli@local", "CLI");
const ctx = { by: me.email, member: me, token: null };
const A = (name, a = {}) => act(name, a, ctx);
const job = async (kind, payload = {}) => { const id = await enqueue({ kind, payload: { trigger: "cli", ...payload } }); if (!flags.wait) return out(`queued job ${id} (${kind}); the web service runs it. --wait runs it here.`); const j = await runInline(id); out(`${j.status}: ${j.note || j.error || ""}`); };
try {
  if (!cmd || cmd === "help") out(HELP);
  else if (cmd === "status") { const s = await A("status"); out({ company: s.company, setup: s.setup, schedule: s.schedule, counts: s.counts, outcomes: s.outcomes.map((o) => o.label), budget: `${usd(s.budget.spent_month / 100)} of ${usd(s.budget.monthly_usd)} this month; floor ${s.budget.floor_per_day.toFixed(1)} credits a day${s.budget.floor_measured ? "" : " (estimate)"}; ${s.budget.left_today.toFixed(1)} credits left for ranked work today`, jobs: s.jobs.map((j) => `${j.id} ${j.kind} ${j.status} ${j.note || j.error || ""}`) }); }
  else if (cmd === "brief") { if (flags.write) { flags.wait = true; await job("brief"); } const b = await A("get_brief"); out(b.brief || "No brief yet."); out({ your3: b.live.your3 }); }
  else if (cmd === "plan") { if (flags.run) { flags.wait = true; await job("plan"); await job("work"); } const p = await (flags.run ? A("get_plan") : A("replan")); table(p.items.map((w) => ({ id: w.id, status: w.cut ? "over budget" : w.status, job: w.job, value: usd((w.p * w.worth) / 100), cost: `${w.est} cr`, title: w.title, why: w.reason })), ["id", "status", "job", "value", "cost", "title", "why"]); out({ left_today: p.budget.left_today, more_budget_would_buy: p.more }); }
  else if (cmd === "pipeline") { const p = await A("pipeline"); for (const s of p.stages) out(`${s.name} (${s.deals.length}, ${usd(s.value)}): ${s.deals.map((d) => `${d.company} ${usd(d.amount)}${d.health && d.health !== "good" ? ` [${d.health}]` : ""}`).join(" · ")}`); out(`weighted: ${usd(p.weighted)}`); }
  else if (cmd === "records") { const type = args[0] || "deals"; const rows = await A("list_records", { type, q: args[1] || "", limit: Number(flags.limit) || 50 }); table(rows, type === "deals" ? ["id", "company", "name", "stage", "status", "amount", "health", "next_step"] : type === "people" ? ["id", "name", "email", "title", "role", "company"] : ["id", "name", "domain", "status", "industry", "size", "fit"]); }
  else if (cmd === "show") out(await A("get_record", { type: args[0], id: Number(args[1]) }));
  else if (cmd === "context") out((await A("get_context", /@/.test(args[0]) ? { email: args[0] } : /^\d+$/.test(args[0]) ? { company_id: Number(args[0]) } : { domain: args[0] })).text);
  else if (cmd === "outcomes") out(args[0] ? await A("set_outcomes", { text: args.join(" ") }) : (await A("status")).outcomes);
  else if (cmd === "budget") out(args[0] ? await A("set_budget", { monthly_usd: Number(args[0]) }) : (await A("spend")).budget);
  else if (cmd === "instruct") out(await A("add_instruction", { text: args.join(" ") }));
  else if (cmd === "connections") { const c = await A("list_connections"); table(c.connections, ["id", "kind", "toolkit", "status", "account_email", "member_email", "last_sync", "last_error"]); const o = await A("connection_options"); out({ on_the_graphed_account: o.account }); }
  else if (cmd === "adopt") out(await A("adopt_connection", { conn_id: args[0], kind: args[1] }));
  else if (cmd === "connect") out(await A("connect", { toolkit: args[0], kind: flags.kind }));
  else if (cmd === "job") await job(args[0], flags.months ? { months: Number(flags.months) } : {});
  else if (cmd === "import") { const id = await enqueue({ kind: "import", payload: { connection_id: Number(args[0]), dry: !flags.write, limit: Number(flags.limit) || (flags.write ? 10000 : 500), trigger: "cli", at: Date.now() } }); const j = await runInline(id); out(`${j.status}: ${j.note || j.error}`); out(await A("last_import")); }
  else if (cmd === "runs") table((await A("list_runs", { limit: Number(flags.limit) || 30 })).map((r) => ({ ...r, credits: r.credits.toFixed(2), undone: r.undone_at ? "undone" : "" })), ["id", "label", "status", "credits", "changes", "undone", "summary"]);
  else if (cmd === "run") out(await A("get_run", { id: Number(args[0]) }));
  else if (cmd === "undo") out(await A("undo_run", { id: Number(args[0]) }));
  else if (cmd === "ask") { const r = await A("ask", { question: args.join(" ") }); out(r.answer); out(r.sql); table(r.rows.slice(0, 20), Object.keys(r.rows[0] || {})); }
  else if (cmd === "sql") { const r = await A("query", { sql: args.join(" ") }); table(r.rows, Object.keys(r.rows[0] || {})); }
  else if (cmd === "token") out(await A("create_token", { name: args[0] || "agent", scope: flags.read ? "read" : "write" }));
  else if (cmd === "spend") { const s = await A("spend"); table(s.by_what.map((r) => ({ ...r, credits: r.credits.toFixed(2), floor: r.floor ? "floor" : "ranked" })), ["what", "floor", "n", "credits"]); out(s.budget); }
  else if (cmd === "schedule") out((await A("save_settings", { schedule: args[0] === "on" })).schedule ? "Schedule is on." : "Schedule is off.");
  else if (cmd === "company") out((await A("save_settings", { company: { name: args[0], domain: args[1], pitch: args[2] } })).company);
  else if (cmd === "sample") out(await A(args[0] === "clear" ? "clear_sample" : "load_sample"));
  else if (cmd === "act") out(await A(args[0], args[1] ? JSON.parse(args[1]) : {}));
  else { out(`Unknown command ${cmd}\n\n${HELP}`); process.exitCode = 1; }
} catch (e) { console.error(`Error: ${e.message}`); process.exitCode = 1; }
await db.close();
