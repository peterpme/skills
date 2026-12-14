// Offline test: in-memory database, fake mail / calendar / model. No network, no credits.
//   node test.mjs            KEEP=1 node test.mjs leaves the server up on :4391
process.env.PGLITE_DIR = "memory";
process.env.PORT = "4391";
process.env.CRM_WORKER = "off";
process.env.APP_TIMEZONE = "America/Chicago";
const { setFakeLlm, setFakeTool, setFakeConnections } = await import("./lib/tools.mjs");
const db = await import("./lib/db.mjs");

let pass = 0, fail = 0;
const ok = (cond, name, extra = "") => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fail++; console.log(`FAIL  ${name} ${extra}`); } };
const iso = (daysAgo, h = 10) => new Date(Date.now() - daysAgo * 864e5 + h * 60e3).toISOString();

// ---------- the fake world: one rep at acme.test, one buyer at buyer.test ----------
const mail = (id, thread, from, to, subject, text, daysAgo, extra = {}) => ({ messageId: id, threadId: thread, sender: from, to, subject, messageText: text, messageTimestamp: iso(daysAgo), labelIds: from.includes("acme.test") ? ["SENT"] : ["INBOX"], ...extra });
let INBOX = [
  mail("m1", "t1", "Dana Reyes <dana@buyer.test>", "rep@acme.test", "Pricing for 3 sites", "Hi, we run 3 warehouses and want a quote. Budget is around $25k. Can you send a proposal?", 5),
  mail("m2", "t1", "Rep <rep@acme.test>", "Dana Reyes <dana@buyer.test>", "Re: Pricing for 3 sites", "Dana, attached is the proposal at $24,000 for three sites. I will send the security answers by Friday.", 4),
  mail("m3", "t2", "Boss <boss@acme.test>", "rep@acme.test", "Internal forecast", "Internal only. Do not store.", 3),
  mail("m4", "t3", "Deals <noreply@saas-news.test>", "rep@acme.test", "50% off", "A newsletter.", 3),
  mail("m5", "t4", "Lists <hello@vendorlist.test>", "rep@acme.test", "Weekly digest", "A list mail.", 2, { payload: { headers: [{ name: "List-Unsubscribe", value: "<mailto:x@vendorlist.test>" }] } }),
  mail("m6", "t5", "Pat Law <pat@lawfirm.test>", "rep@acme.test", "Contract dispute", "Privileged.", 2),
];
const EVENTS = [{ id: "e1", status: "confirmed", summary: "Buyer + Acme: proposal review", start: { dateTime: new Date(Date.now() + 20 * 3600e3).toISOString() }, end: { dateTime: new Date(Date.now() + 21 * 3600e3).toISOString() }, attendees: [{ email: "rep@acme.test" }, { email: "dana@buyer.test", displayName: "Dana Reyes" }] }];
const calls = [];
let BUSY = null, NOTES = [];
const draftInputs = [];
setFakeTool(async (id, input) => {
  calls.push(id);
  if (id === "gmail:GMAIL_GET_PROFILE") return { successful: true, data: { emailAddress: "rep@acme.test" } };
  if (id === "gmail:GMAIL_FETCH_EMAILS" && BUSY) {
    // A busy mailbox: newest first, 50 a page, the search window is honoured.
    const after = Number(/after:(\d+)/.exec(input.query)?.[1] || 0) * 1000, before = Number(/before:(\d+)/.exec(input.query)?.[1] || 0) * 1000 || Infinity;
    const all = BUSY.filter((m) => +new Date(m.messageTimestamp) >= after && +new Date(m.messageTimestamp) < before).sort((a, b) => new Date(b.messageTimestamp) - new Date(a.messageTimestamp));
    const from = Number(input.page_token || 0);
    return { successful: true, data: { messages: all.slice(from, from + 50), nextPageToken: from + 50 < all.length ? String(from + 50) : null } };
  }
  if (id === "gmail:GMAIL_FETCH_EMAILS") return { successful: true, data: { messages: INBOX, nextPageToken: null } };
  if (id === "fireflies:FIREFLIES_GET_TRANSCRIPTS") return { successful: true, data: { transcripts: NOTES.slice(Number(input.skip) || 0, (Number(input.skip) || 0) + input.limit) } };
  if (id === "googlecalendar:GOOGLECALENDAR_EVENTS_LIST") return { successful: true, data: { items: EVENTS } };
  if (id === "gmail:GMAIL_CREATE_EMAIL_DRAFT") draftInputs.push(input);
  if (id === "gmail:GMAIL_CREATE_EMAIL_DRAFT") return { successful: true, data: { id: "draft-1", message: { id: "dm1" } } };
  if (id === "describe") return { inputSchema: String(input.id).startsWith("fireflies:") ? { properties: { from_date: {}, limit: {}, skip: {} } } : {} };
  if (id.startsWith("oldcrm:")) return { successful: true, data: { data: OLD[id.split("_").pop().toLowerCase()] } };
  throw new Error(`404 not found (${id})`);
});
const v = (x) => [{ active_from: "2026-01-01", value: x }];
const OLD = {
  companies: [{ id: { record_id: "c1" }, values: { name: v("Globex"), domains: [{ domain: "https://www.globex.test/" }], categories: [{ option: { title: "Logistics" } }] } },
    { id: { record_id: "c2" }, values: { name: v("No Site Inc"), domains: [] } }],
  people: [{ id: { record_id: "p1" }, values: { name: [{ full_name: "Ann Lee" }], email_addresses: [{ email_address: "ann@globex.test" }], job_title: v("COO"), company: [{ target_record_id: "c1" }] } },
    { id: { record_id: "p2" }, values: { name: [{ full_name: "Bo Free" }], email_addresses: [{ email_address: "bo@gmail.com" }], company: [] } },
    { id: { record_id: "p3" }, values: { name: [{ full_name: "Cy Solo" }], email_addresses: [{ email_address: "cy@initrode.test" }], company: [] } }],
  deals: [{ id: { record_id: "d1" }, values: { name: v("Globex expansion"), stage: [{ status: { title: "Demo done" } }], value: [{ currency_value: 12000, currency_code: "USD" }], close_date: v("2027-01-15"), associated_company: [{ target_record_id: "c1" }], associated_people: [] } },
    { id: { record_id: "d2" }, values: { name: v("Cy Solo"), stage: [{ status: { title: "Paying" } }], value: [], close_date: [], associated_company: [], associated_people: [{ target_record_id: "p3" }] } },
    { id: { record_id: "d3" }, values: { name: v("Bo Free"), stage: [{ status: { title: "Signup" } }], value: [], close_date: [], associated_company: [], associated_people: [{ target_record_id: "p2" }] } },
    { id: { record_id: "d4" }, values: { name: v("Orphan"), stage: [{ status: { title: "Signup" } }], value: [], close_date: [], associated_company: [], associated_people: [] } }],
};
const OLD_PATHS = {
  companies: { id: "id.record_id", name: "values.name", domain: "values.domains.0.domain", industry: "values.categories", size: "", location: "" },
  people: { id: "id.record_id", name: "values.name.0.full_name", email: "values.email_addresses", title: "values.job_title", company_id: "values.company" },
  deals: { id: "id.record_id", name: "values.name", stage: "values.stage.0.status.title", amount: "values.value", close_date: "values.close_date", company_id: "values.associated_company", person_id: "values.associated_people", created_at: "created_at", closed_at: "closed_at" },
};
let importCalls = 0;
let organizeCalls = 0, badHeadline = false;
setFakeLlm(async ({ tag, prompt, system = "" }) => {
  if (tag === "organize") {
    organizeCalls++;
    if (!prompt.includes("buyer.test")) return { data: { relationship: "other", summary: "Not a sales thread.", confidence: 0.9 }, credits: 0.4 };
    const second = prompt.includes("$30,000");
    return { credits: 0.6, data: { relationship: "prospect", summary: second ? "Buyer asked to add a fourth site." : "Proposal out at $24k; security answers promised.", confidence: 0.85,
      deal: { name: "Buyer: 3 sites", stage: "Proposal", status: "open", amount: second ? 30000 : 24000, next_step: "Send the security answers", why: "They asked for a quote and we sent a proposal.", health: "good", needs_reply: false,
        proof: { stage: { item: second ? 0 : 1, quote: "attached is the proposal at $24,000 for three sites" }, amount: { item: second ? 0 : 1, quote: second ? "that would be $30,000" : "$24,000 for three sites" }, next_step: { item: 0, quote: "I will send the security answers by Friday" } } },
      people: [{ email: "dana@buyer.test", title: "VP Operations", role: "champion", proof: "we run 3 warehouses" }],
      promises: second ? [] : [{ text: "Send the security answers", due: null, item: 1, proof: "I will send the security answers by Friday" }],
      signals: second ? [] : [{ type: "budget", text: "Budget is around $25k", item: 0, proof: "Budget is around $25k" }] } };
  }
  if (tag === "brief") return { data: { headline: badHeadline ? "Won $79,000 today; Buyer has the proposal." : "Buyer has the proposal; you meet them tomorrow." }, credits: 0.1 };
  if (tag === "meeting_prep") return { data: { headline: "Proposal review with Dana", where_we_are: "Proposal out at $24k.", people: [{ name: "Dana Reyes", note: "Champion" }], open_objections: [], ask_them: ["Who signs?"], news: [], watch_out: "" }, credits: 1.2 };
  if (tag === "rescue" || tag === "lead_response") return { data: { subject: "Re: Pricing for 3 sites", body: "Dana, the security answers are attached.", why: "We promised them.", skip: false }, credits: 1.1 };
  if (tag === "outcomes") return { data: { outcomes: [{ key: "meetings", label: "10 meetings a month", target: 10, unit: "meetings/month" }, { key: "bogus", label: "x" }], monthly_usd: null, instructions: ["Never contact Globex"] }, credits: 0.5 };
  if (tag === "ask_sql") return { data: { sql: "SELECT st.name AS stage, COUNT(*)::int AS deals FROM deals d JOIN stages st ON st.id = d.stage_id GROUP BY 1", chart: { type: "bar", x: "stage", y: "deals" }, title: "Deals by stage" }, credits: 1 };
  if (tag === "ask_answer") return { data: { answer: "One deal is at Proposal." }, credits: 0.2 };
  if (tag === "import") {
    importCalls++;
    if (system.includes("Pick the ONE tool")) return { data: { companies: "oldcrm:LIST_COMPANIES", people: "oldcrm:LIST_PEOPLE", deals: "oldcrm:LIST_DEALS" }, credits: 0.5 };
    if (system.includes("Write the input")) return { data: { input: { limit: 50 }, next: null }, credits: 0.3 };
    const kind = ["companies", "people", "deals"].find((k) => system.includes(`sample ${k} records`));
    return { data: { paths: OLD_PATHS[kind], ...(kind === "deals" ? { stages: { "Demo done": "Meeting held" } } : {}) }, credits: 1 };
  }
  if (tag === "import_stages") return { data: { stages: { Paying: "Won", Signup: "New" } }, credits: 0.05 };
  return { data: {}, credits: 0.1 };
});
setFakeConnections({
  start: async ({ slug }) => ({ connectionId: `con_${slug}`, status: "active" }), get: async (id) => ({ id, status: "ACTIVE", toolkit: id.replace("con_", "") }),
  list: async () => ({ connections: [{ id: "con_other", toolkit: "slack", name: "Slack", status: "ACTIVE" }] }), catalog: async () => ({ toolkits: [] }), tools: async ({ toolkit }) => ({ tools: toolkit === "oldcrm" ? ["LIST_COMPANIES", "LIST_PEOPLE", "LIST_DEALS", "GET_NOTE"].map((n) => ({ id: `oldcrm:${n}`, description: n, sideEffect: "read" })) : [] }), disconnect: async () => ({}),
});

await db.open();
const { act, toCsv } = await import("./lib/actions.mjs");
const { member } = await import("./lib/connect.mjs");
const { enqueue, runInline } = await import("./lib/runner.mjs");
const me = await member("rep@acme.test", "Rep");
const ctx = { by: me.email, member: me, token: null };
const job = async (kind, payload = {}) => runInline(await enqueue({ kind, payload: { trigger: me.email, ...payload } }));
const n = (sql, ...a) => db.count(sql, ...a);

console.log("\n# setup");
await act("save_settings", { company: { name: "Acme", domain: "https://www.acme.test/", pitch: "Warehouse software" } }, ctx);
ok((await db.settings()).company.domain === "acme.test", "company domain is cleaned");
const g1 = await act("connect", { toolkit: "gmail" }, ctx), c1 = await act("connect", { toolkit: "googlecalendar" }, ctx);
ok(g1.active && c1.active, "mail and calendar connect");
ok((await act("list_connections", {}, ctx)).connections.find((c) => c.toolkit === "gmail").account_email === "rep@acme.test", "the mailbox address is read from the profile");
const pr = await act("add_privacy_rule", { kind: "domain", value: "lawfirm.test" }, ctx);
ok(pr.people === 0, "privacy rule saved");

const tz = await import("./lib/tz.mjs");
ok(tz.TIMEZONE === "America/Chicago" && (await db.one(`SELECT current_setting('TimeZone') AS z`)).z === tz.TIMEZONE, "the database follows the app's timezone", tz.TIMEZONE);
ok(tz.localDay(new Date("2027-01-15T00:00:00.000Z")) === "2027-01-15", "a date with no time is not moved a day");
ok(tz.localDay(new Date("2027-01-15T02:30:00.000Z")) === "2027-01-14" && (await act("settings", {}, ctx)).daily_at.startsWith("6am"), "a time is shown in the app's timezone; the daily run time is known");

console.log("\n# capture (no model)");
let j = await job("capture");
ok(j.status === "done", "capture job runs", j.error || "");
ok((await n(`SELECT COUNT(*)::int AS n FROM activities WHERE kind = 'email'`)) === 2, "2 buyer emails kept; internal, robot, list and private mail skipped", String(await n(`SELECT COUNT(*)::int AS n FROM activities WHERE kind = 'email'`)));
ok((await n(`SELECT COUNT(*)::int AS n FROM people WHERE email LIKE '%lawfirm.test' OR email LIKE '%acme.test' OR email LIKE '%saas-news.test'`)) === 0, "no person made for private, internal or robot senders");
ok((await db.one(`SELECT direction FROM activities WHERE ext_id = 'm2'`)).direction === "out", "our reply is outbound");
ok((await n(`SELECT COUNT(*)::int AS n FROM activities WHERE kind = 'meeting'`)) === 1, "the meeting with an outside person is kept");
ok((await n(`SELECT COUNT(*)::int AS n FROM deals`)) === 0, "capture alone makes no deal");
j = await job("capture");
ok((await n(`SELECT COUNT(*)::int AS n FROM activities`)) === 3, "a second capture adds nothing (dedupe)");

console.log("\n# organize (the model reads, the code applies with proof)");
j = await job("organize");
ok(j.status === "done", "organize job runs", j.error || "");
const deal = await db.one(`SELECT d.*, st.name AS stage FROM deals d JOIN stages st ON st.id = d.stage_id`);
ok(deal && deal.stage === "Proposal" && Number(deal.amount) === 24000, "one deal, at Proposal, $24,000", JSON.stringify(deal));
ok(deal.source === "inbound", "source = inbound (they wrote first)");
const rec = await act("get_record", { type: "deals", id: deal.id }, ctx);
const stageProof = rec.proof.find((p) => p.field === "stage_id");
ok(stageProof?.proof?.includes("$24,000") && stageProof.by === "employee" && stageProof.activity_subject, "the stage has a quote and points at the email");
ok(rec.tasks.some((t) => t.kind === "promise" && /security/.test(t.title)), "our promise became a task");
ok(rec.signals.some((s) => s.type === "budget"), "the budget signal is saved with proof");
ok(rec.people[0].role === "champion" && rec.people[0].title === "VP Operations", "the person has a title and a role");
ok((await db.one(`SELECT status FROM companies WHERE domain = 'buyer.test'`)).status === "open", "company status = open");
ok((await n(`SELECT COUNT(*)::int AS n FROM activities WHERE organized_at IS NULL`)) === 0, "every item is marked read");
const before = organizeCalls;
await job("organize");
ok(organizeCalls === before, "nothing new → no model call");

console.log("\n# a person's edit wins");
const up = await act("update_record", { type: "deals", id: deal.id, fields: { amount: 27500 } }, ctx);
ok(up.changed.amount.changed && (await act("get_record", { type: "deals", id: deal.id }, ctx)).locks.includes("amount"), "a person's edit locks the field");
INBOX = [...INBOX, mail("m7", "t1", "Dana Reyes <dana@buyer.test>", "rep@acme.test", "Re: Pricing for 3 sites", "Can we add a fourth site? I think that would be $30,000.", 0)];
await db.run(`UPDATE connections SET last_sync = now() - interval '2 days'`);
await job("hourly");
const d2 = await db.byId("deals", deal.id);
ok(Number(d2.amount) === 27500, "the model does not write over a locked field", String(d2.amount));
ok((await n(`SELECT COUNT(*)::int AS n FROM activities WHERE kind = 'email'`)) === 3, "the new email is on the timeline");
await act("unlock_field", { type: "deals", id: deal.id, field: "amount" }, ctx);
ok(!(await act("get_record", { type: "deals", id: deal.id }, ctx)).locks.includes("amount"), "unlock works");

console.log("\n# outcomes, budget, ranked work");
const oc = await act("set_outcomes", { text: "10 meetings a month. Never contact Globex." }, ctx);
ok(oc.outcomes.length === 1 && oc.outcomes[0].key === "meetings", "outcomes are read; an unknown key is dropped");
ok((await act("settings", {}, ctx)).instructions.some((i) => /Globex/.test(i.text)), "a rule in the sentence becomes a standing instruction");
let refused = false; try { await act("set_budget", { monthly_usd: 1 }, ctx); } catch (e) { refused = /floor/.test(e.message); }
ok(refused, "a budget under the floor is refused, with the reason");
const bs = await act("set_budget", { monthly_usd: 300 }, ctx);
ok(bs.monthly_credits === 30000 && bs.left_today > 0, "budget saved; today has a share");
ok((await act("set_budget", { monthly_usd: 0 }, ctx)).monthly_usd === 0, "0 turns ranked work off");
await act("set_budget", { monthly_usd: 300 }, ctx);
await job("plan");
let plan = await act("get_plan", {}, ctx);
ok(plan.items.some((w) => w.job === "meeting_prep"), "the plan has the prep for tomorrow's meeting", plan.items.map((w) => w.job).join(","));
ok(plan.items.every((w, i) => !i || plan.items[i - 1].score >= w.score), "the plan is ranked by score");
j = await job("work");
ok(j.status === "done", "work job runs", j.error || "");
plan = await act("get_plan", {}, ctx);
ok(plan.items.some((w) => w.job === "meeting_prep" && w.status === "done" && w.credits > 0), "meeting prep ran and its cost is on the item");
ok((await n(`SELECT COUNT(*)::int AS n FROM activities WHERE kind = 'prep'`)) === 1, "the prep is on the timeline");
const drafts = await act("list_drafts", {}, ctx);
ok(drafts.every((d) => ["in_mailbox", "local"].includes(d.status)) && !calls.some((c) => /SEND_EMAIL/.test(c)), "it drafts; it never sends");
ok((await act("spend", {}, ctx)).by_what.some((w) => w.floor) && (await act("spend", {}, ctx)).by_what.some((w) => !w.floor), "the ledger splits floor and ranked spend");

console.log("\n# brief, ask");
j = await job("brief");
const b = await act("get_brief", {}, ctx);
ok(b.brief.headline.includes("Buyer") && b.live.your3.length >= 1, "the brief has a headline and Your 3");
ok(b.live.your3.some((t) => t.kind === "meeting"), "Your 3 has tomorrow's meeting");
badHeadline = true;
await job("brief");
ok(!(await act("get_brief", {}, ctx)).brief.headline.includes("79,000"), "a headline with a number that is not in the facts is dropped");
badHeadline = false;
const a = await act("ask", { question: "How many deals by stage?" }, ctx);
ok(a.rows.length === 1 && a.rows[0].stage === "Proposal" && a.chart.type === "bar", "ask runs read-only SQL and answers");
let blocked = false; try { await act("query", { sql: "DELETE FROM deals" }, ctx); } catch { blocked = true; }
ok(blocked && (await n(`SELECT COUNT(*)::int AS n FROM deals`)) === 1, "query refuses a write");

console.log("\n# undo");
const p1 = await act("create_record", { type: "people", fields: { email: "d.reyes@buyer.test", name: "Dana Reyes" } }, ctx);
const dana = await db.one(`SELECT id FROM people WHERE email = 'dana@buyer.test'`);
const mg = await act("merge_records", { type: "people", from_id: p1.id, into_id: dana.id }, ctx);
ok(!(await db.byId("people", p1.id)), "merge removes the duplicate");
await act("undo_run", { id: mg.run_id }, ctx);
ok(!!(await db.byId("people", p1.id)), "undo brings the merged person back");
const firstOrganize = await db.one(`SELECT id FROM runs WHERE job = 'organize' ORDER BY id LIMIT 1`);
const u = await act("undo_run", { id: firstOrganize.id }, ctx);
ok(u.fields > 0 && (await n(`SELECT COUNT(*)::int AS n FROM deals`)) === 0, "undo of the organize run removes the deal it made", JSON.stringify(u));
ok((await n(`SELECT COUNT(*)::int AS n FROM activities WHERE kind = 'email'`)) === 3, "undo keeps the captured mail");
let twice = false; try { await act("undo_run", { id: firstOrganize.id }, ctx); } catch { twice = true; }
ok(twice, "a run cannot be undone twice");

console.log("\n# HTTP, MCP, REST, webhook");
await import("./server.mjs");
const base = "http://127.0.0.1:4391";
const H = { "content-type": "application/json" };
const post = (path, body, headers = {}) => fetch(base + path, { method: "POST", headers: { ...H, ...headers }, body: JSON.stringify(body) });
ok((await fetch(`${base}/health`)).status === 200, "/health");
ok((await (await fetch(`${base}/`)).text()).includes("AI CRM"), "the page is served");
ok((await fetch(`${base}/..%2f..%2fpackage.json`)).status === 404 && (await fetch(`${base}/%2e%2e/package.json`)).status === 404, "no file outside public/");
const boot = await (await fetch(`${base}/api/boot`, { headers: { "x-graphed-user-email": "rep@acme.test" } })).json();
ok(boot.me.email === "rep@acme.test" && boot.stages.length === 7 && boot.status.counts, "/api/boot");
ok((await post("/api/a/status", {}, { origin: "https://evil.test" })).status === 403, "a cross-site POST is refused");
ok((await post("/api/a/nope", {})).status === 404, "an unknown action is 404");
const tok = await (await post("/api/a/create_token", { name: "t-write" }, { "x-graphed-user-email": "rep@acme.test" })).json();
const ro = await (await post("/api/a/create_token", { name: "t-read", scope: "read" }, { "x-graphed-user-email": "rep@acme.test" })).json();
ok(/^crm_[a-f0-9]{40}$/.test(tok.token), "a token is made");
ok((await post("/mcp", { jsonrpc: "2.0", id: 1, method: "initialize" })).status === 401, "MCP without a token = 401");
const rpc = async (token, method, params) => (await post("/mcp", { jsonrpc: "2.0", id: 1, method, params }, { authorization: `Bearer ${token}` })).json();
ok((await rpc(tok.token, "initialize")).result.serverInfo.name === "ai-crm", "MCP initialize");
const tl = (await rpc(tok.token, "tools/list")).result.tools.map((t) => t.name);
ok(tl.includes("get_context") && tl.includes("update_record") && !tl.includes("create_token") && !tl.includes("connect") && !tl.includes("load_sample"), "MCP lists the agent actions, not the people-only ones");
ok(!(await rpc(ro.token, "tools/list")).result.tools.some((t) => t.name === "update_record"), "a read-only token sees no write tools");
const call = await rpc(tok.token, "tools/call", { name: "status", arguments: {} });
ok(JSON.parse(call.result.content[0].text).company.name === "Acme", "MCP tools/call status");
ok((await rpc(ro.token, "tools/call", { name: "add_instruction", arguments: { text: "x" } })).result.isError, "a read-only token cannot write");
ok((await rpc(tok.token, "tools/call", { name: "create_token", arguments: {} })).result.isError, "a token cannot make tokens");
const agentNote = await rpc(tok.token, "tools/call", { name: "create_record", arguments: { type: "companies", fields: { name: "Initech", domain: "initech.test" } } });
ok(!agentNote.result.isError && (await db.one(`SELECT actor FROM audit_log ORDER BY id DESC LIMIT 1`)).actor === "agent:t-write", "an agent's write is in the audit log under its name");
ok((await (await fetch(`${base}/v1`, { headers: { authorization: `Bearer ${tok.token}` } })).json()).actions.length > 20, "REST lists the actions");
ok((await fetch(`${base}/v1/status`)).status === 401, "REST without a token = 401");
ok((await (await fetch(`${base}/v1/pipeline`, { headers: { authorization: `Bearer ${ro.token}` } })).json()).stages.length === 7, "REST GET /v1/pipeline");
const hook = (await act("settings", {}, ctx)).inbound_token;
ok((await post(`/in/${hook}`, { email: "lee@newlead.test", name: "Lee Park", message: "Do you integrate with SAP?" })).status === 200, "the lead webhook takes a form");
ok((await post("/in/wrong", { email: "x@y.test" })).status === 404, "a wrong webhook token is 404");
ok((await n(`SELECT COUNT(*)::int AS n FROM activities WHERE kind = 'form'`)) === 1 && !!(await db.one(`SELECT 1 AS x FROM people WHERE email = 'lee@newlead.test'`)), "the form is on a new person's timeline");
ok(toCsv([{ a: "=SUM(1)", b: 'x "y"' }]).includes("'=SUM(1)") && toCsv([{ a: 1, b: 'x "y"' }]).includes('"x ""y"""'), "CSV cells are safe");

console.log("\n# move in from an old CRM");
const old = await act("adopt_connection", { conn_id: "con_oldcrm", kind: "crm" }, ctx);
const dealsBefore = await n(`SELECT COUNT(*)::int AS n FROM deals`);
j = await job("import", { connection_id: old.id, dry: true, limit: 200 });
let imp = await act("last_import", {}, ctx);
ok(j.status === "done" && imp.dry && imp.would.companies === 1 && imp.would.people === 3 && imp.would.deals === 3 && imp.solo === 1, "dry run counts what an import would bring in", j.error || JSON.stringify(imp.would));
ok((await n(`SELECT COUNT(*)::int AS n FROM deals`)) === dealsBefore && !(await db.one(`SELECT 1 AS x FROM companies WHERE domain = 'globex.test'`)), "a dry run writes nothing");
ok(imp.skipped["companies with no website"] === 1 && imp.skipped["deals with no company and no person"] === 1, "the dry run says what is left out and why", JSON.stringify(imp.skipped));
ok(imp.stage_map.Paying === "Won" && imp.stage_map["Demo done"] === "Meeting held" && imp.stage_map.Signup === "New", "every old stage is mapped to one of ours", JSON.stringify(imp.stage_map));
const callsAfterDry = importCalls;
j = await job("import", { connection_id: old.id, dry: false, limit: 200 });
imp = await act("last_import", {}, ctx);
ok(j.status === "done" && imp.written.companies === 1 && imp.written.people === 3 && imp.written.deals === 3, "the import writes the records", j.error || JSON.stringify(imp.written));
ok(importCalls === callsAfterDry, "the second run reuses the saved field map (no model call)");
const gx = await db.one(`SELECT d.*, st.name AS stage, c.domain, c.industry FROM deals d JOIN stages st ON st.id = d.stage_id JOIN companies c ON c.id = d.company_id WHERE d.name = 'Globex expansion'`);
ok(gx && gx.stage === "Meeting held" && Number(gx.amount) === 12000 && gx.domain === "globex.test" && gx.industry === "Logistics" && String(gx.close_date).includes("2027"), "nested values are read: stage, amount, close date, company", JSON.stringify(gx));
const cy = await db.one(`SELECT d.status, c.domain, c.status AS co_status FROM deals d JOIN companies c ON c.id = d.company_id WHERE d.name = 'Cy Solo'`);
ok(cy && cy.domain === "initrode.test" && cy.status === "won" && cy.co_status === "customer", "a deal linked to a person only lands on the person's company", JSON.stringify(cy));
ok((await db.one(`SELECT p.title, c.domain FROM people p JOIN companies c ON c.id = p.company_id WHERE p.email = 'ann@globex.test'`))?.title === "COO", "people come with title and company");
const bo = await db.one(`SELECT c.name, c.domain, c.data, p.email FROM deals d JOIN companies c ON c.id = d.company_id JOIN people p ON p.company_id = c.id WHERE d.name = 'Bo Free'`);
ok(bo && bo.domain === null && bo.name === "Bo Free" && bo.email === "bo@gmail.com" && bo.data.solo, "a deal on a person with a personal email gets an account of one person", JSON.stringify(bo));
ok(!(await db.one(`SELECT 1 AS x FROM deals WHERE name = 'Orphan'`)), "a deal with no company and no person is left out, not guessed");
const impRun = await db.one(`SELECT id FROM runs WHERE job = 'import' ORDER BY id DESC LIMIT 1`);
await act("undo_run", { id: impRun.id }, ctx);
ok((await n(`SELECT COUNT(*)::int AS n FROM deals`)) === dealsBefore && !(await db.one(`SELECT 1 AS x FROM companies WHERE domain = 'globex.test' OR name = 'Bo Free'`)), "the import can be undone");

console.log("\n# sample data");
const pre = (await act("status", {}, ctx)).counts;
await act("load_sample", {}, ctx);
const mid = await act("status", {}, ctx);
ok(mid.sample && mid.counts.open_deals >= 8, "sample data loads", JSON.stringify(mid.counts));
const sb = await act("get_brief", {}, ctx);
ok(sb.live.your3.length === 3 && new Set(sb.live.your3.map((t) => t.kind)).size >= 2, "Your 3 has three items of different kinds", sb.live.your3.map((t) => t.kind).join(","));
await act("set_budget", { monthly_usd: 20 }, ctx);
const sp = await act("get_plan", {}, ctx);
ok(sp.items.some((w) => w.cut) && sp.more.length > 0, "with a small budget the plan shows the cut and what more would buy");
ok((await act("pipeline", {}, ctx)).weighted > 0, "the pipeline has a weighted value");
await act("clear_sample", {}, ctx);
const post2 = await act("status", {}, ctx);
ok(!post2.sample && post2.counts.open_deals === pre.open_deals && post2.counts.people === pre.people, "clearing sample data leaves the real records", JSON.stringify([pre, post2.counts]));

// ---------------------------------------------------------------------------------------------------------
// Review round 1 (the checks below each name the rule they hold).
const { setField, startRun, endRun } = await import("./lib/records.mjs");
const { organizeCompany } = await import("./lib/organize.mjs");
const { work } = await import("./lib/planner.mjs");
const { mailDraft } = await import("./lib/work.mjs");
const { ours } = await import("./lib/connect.mjs");
const agent = { by: "agent:sales@example.com", token: { name: "sales@example.com", scope: "write" }, member: null };
const throws = async (fn, code) => { try { await fn(); return false; } catch (e) { return code ? e.code === code : true; } };
const stageId = async (name) => (await db.one(`SELECT id FROM stages WHERE name = ?`, name)).id;

console.log("\n# read-only SQL is a strict gate");
const refusedSql = (sql) => throws(() => act("query", { sql }, { by: "agent:t-read", token: { name: "t-read", scope: "read" }, member: null }), 400);
ok(await refusedSql(`SELECT value FROM U&"sett\\0069ngs"`), "a table name written with a Unicode escape is refused");
ok((await refusedSql(`SELECT value FROM "settings"`)) && (await refusedSql(`SELECT * FROM settings`)) && (await refusedSql(`SELECT * FROM public.tokens`)) && (await refusedSql(`SELECT * FROM connections`)), "the tables with secrets and sign-in links are closed, quoted or not");
ok((await refusedSql(`SELECT query_to_xml('select * from settings', true, true, '')`)) && (await refusedSql(`SELECT set_config('a.b', 'c', false)`)) && (await refusedSql(`SELECT current_setting('server_version')`)), "a function that could run a second query is refused");
ok((await refusedSql(`SELECT relname FROM pg_catalog.pg_class`)) && (await refusedSql(`SELECT table_name FROM information_schema.tables`)), "the system catalog is closed");
ok((await refusedSql(`SELECT 1; DROP TABLE deals`)) && (await refusedSql(`WITH x AS (DELETE FROM deals RETURNING id) SELECT * FROM x`)) && (await refusedSql(`SELECT * INTO t2 FROM deals`)) && (await refusedSql(`SELECT 1 /* x */`)) && (await refusedSql(`SELECT $$a$$`)), "writes, second statements, comments and dollar quotes are refused");
const fine = await db.readOnly(`WITH t(a) AS (SELECT COUNT(*) FROM companies WHERE name <> 'settings; drop table') SELECT a, COALESCE(SUM(a) OVER (ORDER BY a), 0) AS s, date_trunc('month', now()) AS m FROM t WHERE a IN (SELECT COUNT(*) FROM companies)`);
ok(fine.length === 1 && Number(fine[0].a) >= 1, "a normal query runs, and a word inside a text value is no false alarm");
const txt = await db.readOnly(`SELECT COUNT(*)::int AS n FROM activities WHERE body LIKE '%$%' OR subject = 'say "hi" -- it''s /* fine */ \\ ok'`);
ok(txt.length === 1 && txt[0].n >= 1, "a dollar sign, a double quote or a comment mark inside a text value is data, and the search runs", JSON.stringify(txt));
ok((await refusedSql(`SELECT E'\\'' || (SELECT value::text FROM settings LIMIT 1) || E'\\''`)) && (await refusedSql(`SELECT U&'\\0073' FROM deals`)) && (await refusedSql(`SELECT 'a' FROM "settings"`)) && (await refusedSql(`SELECT 'it''s' || 'x`)), "an escape-style text value (E, U&), a quoted name after a text value, and an open text value are refused");

console.log("\n# Never read holds on every path");
BUSY = null;
INBOX = [mail("s1", "ts1", "Vic Private <vic@secretco.test>", "rep@acme.test", "Quote for 9 docks", "We need a quote for 9 docks.", 1),
  mail("s2", "ts2", "Olga Open <olga@openco.test>", "rep@acme.test", "Intro", "Olga here. Vic told me you price by the dock. We have 4 docks.", 1, { cc: "Vic Private <vic@secretco.test>" })];
await db.run(`UPDATE connections SET last_sync = now() - interval '2 days'`);
await job("capture");
const vic = await db.one(`SELECT * FROM people WHERE email = 'vic@secretco.test'`), olga = await db.one(`SELECT * FROM people WHERE email = 'olga@openco.test'`);
const s2 = await db.one(`SELECT id FROM activities WHERE ext_id = 's2'`);
ok(vic && olga && s2, "two threads are in: one from Vic, one where Vic is only copied");
await act("update_record", { type: "people", id: vic.id, fields: { role: "champion", title: "Buyer" }, proof: "He said so" }, ctx);
await db.insert("signals", { company_id: olga.company_id, type: "need", text: "Vic told Olga we price by the dock", proof: "Vic told me you price by the dock", activity_id: s2.id, dedupe: "t:sig-vic" });
await db.insert("tasks", { title: "Send Olga the price", kind: "promise", company_id: olga.company_id, proof: "Vic told me you price by the dock", activity_id: s2.id, dedupe: "t:task-vic" });
await db.insert("drafts", { kind: "rescue", company_id: vic.company_id, person_id: vic.id, to_email: "vic@secretco.test", subject: "Quote", body: "Vic, the quote." });
await db.insert("field_history", { tbl: "companies", rec_id: olga.company_id, field: "size", old: "null", new: JSON.stringify("4 docks"), by: "employee", by_kind: "employee", proof: "Vic told me you price by the dock. We have 4 docks.", activity_id: s2.id });
const pv = await act("add_privacy_rule", { kind: "email", value: "vic@secretco.test" }, ctx);
ok(pv.people === 1 && pv.activities_removed === 2, "the rule removes every thread he was on, also where he was only copied", JSON.stringify(pv));
ok((await n(`SELECT COUNT(*)::int AS n FROM activities WHERE participants::text LIKE '%vic@secretco.test%' OR body LIKE '%Vic told me%'`)) === 0, "no stored body or participant list names him");
ok((await n(`SELECT (SELECT COUNT(*) FROM signals WHERE dedupe = 't:sig-vic') + (SELECT COUNT(*) FROM tasks WHERE dedupe = 't:task-vic') + (SELECT COUNT(*) FROM drafts WHERE to_email = 'vic@secretco.test') + (SELECT COUNT(*) FROM field_history WHERE proof LIKE '%Vic told me%') AS n`)) === 0, "the saved copies are cleared: signal, promise, draft, the quote kept as proof");
const vic2 = await db.byId("people", vic.id);
ok(vic2.is_private && vic2.name === null && vic2.title === null && vic2.role === null, "his record keeps the address and nothing else");
ok(!(await act("list_records", { type: "people", filter: "champions" }, ctx)).some((x) => x.id === vic.id) && !(await act("list_records", { type: "people", q: "secretco" }, ctx)).length, "he is in no people list, whatever the filter");
ok((await throws(() => act("get_record", { type: "people", id: vic.id }, ctx), 404)) && !(await act("get_record", { type: "companies", id: vic.company_id }, ctx)).people.length && (await throws(() => act("get_context", { email: "vic@secretco.test" }, ctx), 404)), "his record and his company's people list do not show him");
INBOX = [mail("s3", "ts3", "Vic Private <vic@secretco.test>", "rep@acme.test", "Again", "Still need that quote.", 0),
  mail("s4", "ts4", "Mail Delivery <mailer-daemon@mx.test>", "rep@acme.test", "Undeliverable: Quote", "Address not found: vic@secretco.test. The user unknown.", 0)];
await job("capture");
ok(!(await db.one(`SELECT 1 AS x FROM activities WHERE ext_id = 's3'`)) && (await n(`SELECT COUNT(*)::int AS n FROM signals WHERE person_id = ? OR text LIKE '%vic@secretco.test%'`, vic.id)) === 0, "new mail from him is not stored, and a bounce writes no signal about him");
const formsBefore = await n(`SELECT COUNT(*)::int AS n FROM activities WHERE kind = 'form'`);
ok((await post(`/in/${hook}`, { email: "vic@secretco.test", name: "Vic Private", message: "Call me" })).status === 200 && (await n(`SELECT COUNT(*)::int AS n FROM activities WHERE kind = 'form'`)) === formsBefore && (await db.byId("people", vic.id)).name === null, "the lead form stores nothing for him (and answers the same)");
ok((await throws(() => act("create_record", { type: "people", fields: { email: "vic@secretco.test", name: "Vic" } }, ctx), 403)) && (await throws(() => act("log_activity", { email: "vic@secretco.test", body: "note" }, agent), 403)) && (await throws(() => act("update_record", { type: "people", id: vic.id, fields: { title: "x" } }, agent), 404)), "a person or an agent cannot make or change his record");
// A rule on an alternate address of a merged contact: on, then off again.
const alt1 = await act("create_record", { type: "people", fields: { email: "ana@altco.test", name: "Ana Alt" } }, ctx), alt2 = await act("create_record", { type: "people", fields: { email: "a.alt@oldco.test", name: "Ana Alt" } }, ctx);
await act("merge_records", { type: "people", from_id: alt2.id, into_id: alt1.id }, ctx);
const altRule = await act("add_privacy_rule", { kind: "email", value: "a.alt@oldco.test" }, ctx);
ok(altRule.people === 1 && (await db.byId("people", alt1.id)).is_private, "a rule on an alternate address hides the merged contact");
await act("remove_privacy_rule", { id: (await db.one(`SELECT id FROM privacy_rules WHERE value = 'a.alt@oldco.test'`)).id }, ctx);
ok(!(await db.byId("people", alt1.id)).is_private && !!(await act("log_activity", { email: "a.alt@oldco.test", body: "She called again." }, ctx)), "taking that rule away shows the contact again, and their mail is read again");
await act("add_privacy_rule", { kind: "email", value: "a.alt@oldco.test" }, ctx);
await act("add_privacy_rule", { kind: "domain", value: "altco.test" }, ctx);
await act("remove_privacy_rule", { id: (await db.one(`SELECT id FROM privacy_rules WHERE value = 'a.alt@oldco.test'`)).id }, ctx);
ok((await db.byId("people", alt1.id)).is_private, "the mark stays while another rule still covers one of their addresses");
await act("remove_privacy_rule", { id: (await db.one(`SELECT id FROM privacy_rules WHERE value = 'altco.test'`)).id }, ctx);
ok(!(await db.byId("people", alt1.id)).is_private, "and comes off with the last rule");
// Text that names a private person in rows with no link to a removed item.
const tex = await act("create_record", { type: "people", fields: { email: "tess@textco.test", name: "Tess Quill" } }, ctx);
const texCo = (await db.byId("people", tex.id)).company_id, texRun = await startRun("organize", "test");
const texDeal = await db.insert("deals", { company_id: texCo, name: "Textco", stage_id: await stageId("New"), next_step: "Tess Quill sends the forecast", why: "Budget is there" });
await db.insert("run_steps", { run_id: texRun, text: `Textco: stage → New ("Tess Quill said the forecast is late")`, tbl: "deals", rec_id: texDeal });
await db.insert("asks", { question: "Is the Textco deal at Won?", context: "tess@textco.test wrote: we will sign", tbl: "deals", rec_id: texDeal, dedupe: "t:ask-tess" });
await db.run(`UPDATE companies SET data = data || '{"summary":"Tess Quill is the buyer; forecast is late."}'::jsonb WHERE id = ?`, texCo);
await act("add_privacy_rule", { kind: "email", value: "tess@textco.test" }, ctx);
const texAfter = await db.byId("deals", texDeal);
ok(texAfter.next_step === null && texAfter.why === "Budget is there" && !(await db.one(`SELECT 1 AS x FROM run_steps WHERE text LIKE '%Tess Quill%'`)) && !(await db.one(`SELECT 1 AS x FROM asks WHERE dedupe = 't:ask-tess'`)) && !(await db.byId("companies", texCo)).data.summary,
  "text that names them is cleared where it has no link to a removed item: work log, question, next step, summary", JSON.stringify(texAfter.next_step));
const gil = await act("create_record", { type: "people", fields: { email: "gil@markco.test", name: "Gil Mark" } }, ctx);
await act("log_activity", { email: "gil@markco.test", body: "Gil called about a quote." }, ctx);
ok(await throws(() => act("update_record", { type: "people", id: gil.id, fields: { is_private: true } }, agent), 403), "an agent cannot put a person on the Never read list");
const marked = await act("update_record", { type: "people", id: gil.id, fields: { is_private: true } }, ctx);
ok(marked.private && marked.activities_removed === 1 && (await db.byId("people", gil.id)).name === null && !!(await db.one(`SELECT 1 AS x FROM privacy_rules WHERE kind = 'email' AND value = 'gil@markco.test'`)), "the private mark on a record is the same as a rule: stored items go, the rule is saved", JSON.stringify(marked));
await act("update_record", { type: "people", id: gil.id, fields: { is_private: false } }, ctx);
ok(!(await db.byId("people", gil.id)).is_private && !(await db.one(`SELECT 1 AS x FROM privacy_rules WHERE value = 'gil@markco.test'`)), "a person can take the mark off again");
OLD.people.push({ id: { record_id: "p9" }, values: { name: [{ full_name: "Vic Private" }], email_addresses: [{ email_address: "vic@secretco.test" }], job_title: v("Head of Buying"), company: [] } });
j = await job("import", { connection_id: old.id, dry: false, limit: 200 });
imp = await act("last_import", {}, ctx);
ok(j.status === "done" && imp.skipped["people on the Never read list"] === 1 && (await db.byId("people", vic.id)).title === null, "the import leaves him out and says so", j.error || JSON.stringify(imp.skipped));
OLD.people.pop();
await act("undo_run", { id: (await db.one(`SELECT id FROM runs WHERE job = 'import' ORDER BY id DESC LIMIT 1`)).id }, ctx);

console.log("\n# a transcript needs a real meeting match");
const e1 = await db.one(`SELECT * FROM activities WHERE kind = 'meeting' AND ext_id = 'e1'`);
await act("connect", { toolkit: "fireflies" }, ctx);
const t0 = +new Date(e1.at), long = "Rep: thanks for joining. ".repeat(12);
NOTES = [
  { id: "n-private", title: "Buyer + Acme: proposal review", date: new Date(t0).toISOString(), sentences: [{ speaker_name: "Vic", text: long }], attendees: [{ email: "vic@secretco.test" }, { email: "rep@acme.test" }] },
  { id: "n-internal", title: "Team standup", date: new Date(t0 + 60 * 60e3).toISOString(), sentences: [{ speaker_name: "Boss", text: `Internal numbers. ${long}` }] },
  ...Array.from({ length: 24 }, (_, i) => ({ id: `n-old-${i}`, title: "Hiring loop", date: new Date(t0 - (30 + i) * 864e5).toISOString(), sentences: [{ speaker_name: "Boss", text: long }] })),
  { id: "n-real", title: "Buyer + Acme proposal review", date: new Date(t0 + 2 * 60e3).toISOString(), sentences: [{ speaker_name: "Dana", text: `We will sign in March. ${long}` }] },
];
j = await job("capture");
const trs = await db.all(`SELECT ext_id, company_id, meta FROM activities WHERE kind = 'transcript'`);
ok(j.status === "done" && trs.length === 1 && trs[0].ext_id === "fireflies:n-real" && trs[0].company_id === e1.company_id && trs[0].meta.meeting_activity === e1.id, "only the transcript of the real meeting is stored: not the private call, not the internal call an hour later", j.error || JSON.stringify(trs));
ok(calls.filter((c) => c === "fireflies:FIREFLIES_GET_TRANSCRIPTS").length === 2, "the list is read to its last page (the match was on page 2)");

const { notesWindow, context: capCtx } = await import("./lib/capture.mjs");
const ff = await db.one(`SELECT * FROM connections WHERE toolkit = 'fireflies'`);
NOTES = [...NOTES, ...Array.from({ length: 30 }, (_, i) => ({ id: `n-more-${i}`, title: "Hiring loop", date: new Date(t0 - (90 + i) * 864e5).toISOString(), sentences: [{ speaker_name: "Boss", text: long }] })),
  { id: "n-deep", title: "Renewal talk", date: new Date(t0 - 200 * 864e5).toISOString(), sentences: [{ speaker_name: "Dana", text: `We renew in spring. ${long}` }], attendees: [{ email: "dana@buyer.test" }, { email: "rep@acme.test" }] }];
const cut = await notesWindow(ff, { since: new Date(0), ctx: await capCtx(), maxPages: 1 });
ok(!cut.complete && cut.next && Number(cut.next.skip) === 25, "a notes pass that stops at its page limit says where to go on", JSON.stringify(cut.next));
await db.update("connections", ff.id, { cursor: { notes_backlog: [cut.next] } });
await job("capture");
ok(!!(await db.one(`SELECT 1 AS x FROM activities WHERE ext_id = 'fireflies:n-deep'`)) && (await db.byId("connections", ff.id)).cursor.notes_backlog.length === 0, "the next run goes on from there: the older transcript is in and nothing is left over");

console.log("\n# a busy mailbox is read to the end before the window closes");
const robot = (i) => mail(`r${i}`, `tr${i}`, "Alerts <noreply@alerts.test>", "rep@acme.test", `Alert ${i}`, "x", 0, { messageTimestamp: new Date(Date.now() - 2 * 3600e3 - i * 5 * 60e3).toISOString() });
BUSY = [...Array.from({ length: 2200 }, (_, i) => robot(i)), mail("old1", "told1", "Nia Late <nia@lateco.test>", "rep@acme.test", "Docks", "We want 6 docks.", 0, { messageTimestamp: new Date(Date.now() - 12 * 864e5).toISOString() })];
await db.run(`UPDATE connections SET last_sync = NULL, cursor = '{}' WHERE toolkit = 'gmail'`);
await job("capture");
let box = await db.one(`SELECT cursor, last_sync FROM connections WHERE toolkit = 'gmail'`);
ok(box.last_sync && box.cursor.mail_backlog?.length === 1 && !(await db.one(`SELECT 1 AS x FROM activities WHERE ext_id = 'old1'`)), "a pass stops at its limit and keeps the rest of the window on the connection", JSON.stringify(box.cursor));
await job("capture");
box = await db.one(`SELECT cursor FROM connections WHERE toolkit = 'gmail'`);
ok(box.cursor.mail_backlog.length === 0 && !!(await db.one(`SELECT 1 AS x FROM activities WHERE ext_id = 'old1'`)), "the next run goes on with it: the oldest mail of the window is in");
BUSY = null;

console.log("\n# a personal mailbox does not make its provider internal");
await member("rep.home@gmail.com", "Rep at home");
const isUs = await ours();
ok(isUs("rep.home@gmail.com") && !isUs("gail.buyer@gmail.com") && isUs("anyone@acme.test"), "us = the business domain and the exact personal address, not all of gmail.com");
INBOX = [mail("g1", "tg1", "Gail Buyer <gail.buyer@gmail.com>", "rep@acme.test", "Two docks", "Hi, I run a small shop with two docks.", 0)];
await db.run(`UPDATE connections SET last_sync = now() - interval '2 days'`);
await job("capture");
ok((await db.one(`SELECT direction FROM activities WHERE ext_id = 'g1'`))?.direction === "in", "a buyer on the same provider is still a buyer");

console.log("\n# cancelled meetings stop making work");
const ev = (id, h) => ({ id, status: "confirmed", summary: `Review ${id}`, start: { dateTime: new Date(Date.now() + h * 3600e3).toISOString() }, end: { dateTime: new Date(Date.now() + (h + 1) * 3600e3).toISOString() }, attendees: [{ email: "rep@acme.test" }, { email: "dana@buyer.test" }] });
EVENTS.push(ev("e2", 30), ev("e3", 40));
await job("capture");
const m2 = await db.one(`SELECT id FROM activities WHERE kind = 'meeting' AND ext_id = 'e2'`), m3 = await db.one(`SELECT id FROM activities WHERE kind = 'meeting' AND ext_id = 'e3'`);
await db.insert("activities", { kind: "prep", ext_id: `prep:${m2.id}`, company_id: e1.company_id, at: new Date(), subject: "Prep", body: "x" });
await db.insert("work_items", { day: new Date().toISOString().slice(0, 10), job: "meeting_prep", tbl: "activities", rec_id: m3.id, title: "Prepare e3", dedupe: "t:prep-e3" });
EVENTS.find((e) => e.id === "e2").status = "cancelled";
EVENTS.splice(EVENTS.findIndex((e) => e.id === "e3"), 1);
await job("capture");
ok(!(await db.byId("activities", m2.id)) && !(await db.one(`SELECT 1 AS x FROM activities WHERE ext_id = ?`, `prep:${m2.id}`)), "a cancelled meeting and its prep page are removed");
ok(!(await db.byId("activities", m3.id)) && !(await db.one(`SELECT 1 AS x FROM work_items WHERE dedupe = 't:prep-e3'`)), "a meeting that is gone from the calendar is removed, with its planned prep");
ok(!!(await db.one(`SELECT 1 AS x FROM activities WHERE kind = 'meeting' AND ext_id = 'e1'`)), "a meeting that is still on the calendar stays");

console.log("\n# jobs: one at a time everywhere, and waiting means waiting");
const blocker = await db.insert("jobs", { kind: "brief", payload: { t: "blocker" }, status: "running", heartbeat_at: new Date() });
ok(await throws(() => db.insert("jobs", { kind: "plan", payload: { t: "second" }, status: "running", heartbeat_at: new Date() })), "the database refuses a second running job");
const ja = await enqueue({ kind: "plan", payload: { t: "a" } });
ok((await runInline(ja, { timeoutMs: 300, pollMs: 50 })).status === "queued", "a job does not start while another one runs");
await db.run(`UPDATE jobs SET status = 'done' WHERE id = ?`, blocker);
ok((await runInline(ja)).status === "done", "it runs when the other one has ended");
const jb = await enqueue({ kind: "plan", payload: { t: "b" } });
await db.run(`UPDATE jobs SET status = 'running', heartbeat_at = now() WHERE id = ?`, jb); // the web worker won the claim
setTimeout(() => db.run(`UPDATE jobs SET status = 'done', note = 'by the worker' WHERE id = ?`, jb), 200);
const waited = await runInline(jb, { pollMs: 50 });
ok(waited.status === "done" && waited.note === "by the worker", "--wait comes back only when the job has ended, also when the worker ran it");
const stale = await db.insert("jobs", { kind: "brief", payload: { t: "stale" }, status: "running", heartbeat_at: new Date(Date.now() - 10 * 60e3) });
const jc = await enqueue({ kind: "plan", payload: { t: "c" } });
ok((await runInline(jc, { timeoutMs: 2000, pollMs: 50 })).status === "done" && (await db.byId("jobs", stale)).status === "queued", "a job whose process died is put back in the queue and does not block the rest");
await db.run(`DELETE FROM jobs WHERE id = ?`, stale);

console.log("\n# interrupted work is picked up again");
const deadRun = await startRun("winloss", "schedule");
const wi = await db.insert("work_items", { day: new Date().toISOString().slice(0, 10), job: "winloss", title: "Learn from closed deals", est: 1, status: "running", run_id: deadRun, dedupe: "t:dead-work" });
const wr = await work({ ids: [wi] });
ok(wr.done === 1 && (await db.byId("work_items", wi)).status === "done" && (await db.byId("runs", deadRun)).status === "error", "an item a crash left running is run again, and its old run is closed", JSON.stringify(wr));
const draftCalls = () => calls.filter((c) => c === "gmail:GMAIL_CREATE_EMAIL_DRAFT").length, dc = draftCalls();
const dr1 = await mailDraft({ kind: "rescue", to: "dana@buyer.test", subject: "A", body: "first", work_item_id: wi, run_id: deadRun });
const dr2 = await mailDraft({ kind: "rescue", to: "dana@buyer.test", subject: "A", body: "second", work_item_id: wi, run_id: deadRun + 1 });
ok(dr1 === dr2 && draftCalls() === dc + 1 && (await db.byId("drafts", dr1)).body === "first", "the same piece of work done again keeps its one draft, with the text the mailbox has");
const wi2 = await db.insert("work_items", { day: new Date().toISOString().slice(0, 10), job: "rescue", title: "Half-done draft", est: 1, dedupe: "t:half-draft" });
const half = await db.insert("drafts", { kind: "rescue", to_email: "dana@buyer.test", subject: "A", body: "saved before the crash", status: "local", work_item_id: wi2 });
await mailDraft({ kind: "rescue", to: "dana@buyer.test", subject: "B", body: "new text after the crash", work_item_id: wi2, run_id: deadRun });
const sent = draftInputs[draftInputs.length - 1], halfNow = await db.byId("drafts", half);
ok(halfNow.status === "in_mailbox" && halfNow.body === "saved before the crash" && sent.body === "saved before the crash" && sent.subject === "A", "a draft saved before a crash goes to the mailbox with its saved text, not with new text", JSON.stringify([halfNow.status, sent]));
const { undoRun } = await import("./lib/records.mjs");
const crashRun = await startRun("work", "test"), doneRun = await startRun("work", "test");
const wi3 = await db.insert("work_items", { day: new Date().toISOString().slice(0, 10), job: "rescue", title: "Draft after a crash", est: 1, dedupe: "t:crash-draft" });
const keptDraft = await db.insert("drafts", { kind: "rescue", to_email: "dana@buyer.test", subject: "C", body: "from the run that crashed", status: "local", work_item_id: wi3, run_id: crashRun });
await mailDraft({ kind: "rescue", to: "dana@buyer.test", subject: "D", body: "new", work_item_id: wi3, run_id: doneRun });
ok((await db.byId("drafts", keptDraft)).run_id === doneRun, "a reused draft moves to the run that finishes the work");
await undoRun(doneRun, "test");
ok(!(await db.byId("drafts", keptDraft)), "so undo of that run takes the draft away");

console.log("\n# stage, status and close time are one fact");
const lowco = await act("create_record", { type: "companies", fields: { name: "Lowconf", domain: "lowconf.test" } }, ctx);
const wonNew = await act("create_record", { type: "deals", fields: { name: "Born won", company_id: lowco.id, stage: "Won" } }, ctx);
ok(wonNew.record.status === "won" && wonNew.record.closed_at && (await db.byId("companies", lowco.id)).status === "customer", "a deal made in Won is a won deal with a close time", JSON.stringify(wonNew.record.status));
ok(await throws(() => act("create_record", { type: "deals", fields: { name: "x", company_id: lowco.id, stage: "No such stage" } }, ctx), 400), "an unknown stage is refused, not put in the open pipeline");
const dl = (await act("create_record", { type: "deals", fields: { name: "Lowconf: 5 docks", company_id: lowco.id, stage: "Proposal" } }, agent)).record;
await act("log_activity", { company_id: lowco.id, body: "Their buyer said: we will go with you if legal agrees. Also: the price is $9,000." }, ctx);
const read = (over, conf = 0.95) => ({ relationship: "prospect", summary: "They lean yes.", confidence: conf, deal: { deal_id: dl.id, name: dl.name, stage: "Won", status: "won", proof: { stage: { item: 0, quote: "we will go with you if legal agrees" } }, ...over } });
let rid = await startRun("organize", "test");
await organizeCompany(lowco.id, { run_id: rid, scripted: read({}, 0.4) });
let dnow = await db.byId("deals", dl.id);
const setAsk = await db.one(`SELECT * FROM asks WHERE kind = 'set_stage' AND rec_id = ? AND status = 'open'`, dl.id);
ok(dnow.status === "open" && dnow.closed_at === null && dnow.stage_id === dl.stage_id && !!setAsk, "a low-confidence Won asks a person and closes nothing", JSON.stringify([dnow.status, dnow.closed_at]));
await act("answer_ask", { id: setAsk.id, answer: "Yes" }, ctx);
dnow = await db.byId("deals", dl.id);
ok(dnow.status === "won" && dnow.closed_at && dnow.stage_id === (await stageId("Won")), "the person's yes moves stage, status and close time together");
await act("update_record", { type: "deals", id: dl.id, fields: { status: "open" } }, ctx);
dnow = await db.byId("deals", dl.id);
ok(dnow.status === "open" && dnow.closed_at === null && (await db.byId("stages", dnow.stage_id)).kind === "open", "setting the status picks a stage of that kind");
await act("update_record", { type: "deals", id: dl.id, fields: { stage_id: await stageId("Negotiation") } }, ctx); // a person's value: locked
await act("log_activity", { company_id: lowco.id, body: "Their buyer said: we will go with you if legal agrees. It is done." }, ctx);
await organizeCompany(lowco.id, { run_id: rid, scripted: read({}, 0.95) });
dnow = await db.byId("deals", dl.id);
ok(dnow.status === "open" && dnow.closed_at === null && dnow.stage_id === (await stageId("Negotiation")), "a stage a person locked holds: the status and the close time do not move without it");

console.log("\n# who is a person is not read from a name");
const agentTry = await act("update_record", { type: "deals", id: dl.id, fields: { stage_id: await stageId("Lost"), next_step: "Agent says: call them" } }, agent);
dnow = await db.byId("deals", dl.id);
const locksNow = (await act("get_record", { type: "deals", id: dl.id }, ctx)).locks;
ok(!agentTry.changed.stage_id.changed && dnow.status === "open" && dnow.next_step === "Agent says: call them" && !locksNow.includes("next_step"), "an agent whose name looks like an email cannot write a locked field, and its own change makes no lock", JSON.stringify([agentTry.changed, locksNow]));
ok((await db.one(`SELECT by_kind FROM field_history WHERE tbl = 'deals' AND rec_id = ? AND field = 'next_step' ORDER BY id DESC LIMIT 1`, dl.id)).by_kind === "agent", "the history says it was an agent");

console.log("\n# proof or nothing");
ok((await setField("deals", dl.id, "amount", 1, { by: "employee" })).unproven && (await db.byId("deals", dl.id)).amount === null, "the CRM cannot write a value with no proof");
await act("unlock_field", { type: "deals", id: dl.id, field: "stage_id" }, ctx);
await act("unlock_field", { type: "deals", id: dl.id, field: "status" }, ctx);
const promise = await db.insert("tasks", { title: "Send the order form", kind: "promise", company_id: lowco.id, deal_id: dl.id, dedupe: "t:promise-low" });
await act("log_activity", { company_id: lowco.id, body: "Their buyer said: we will go with you if legal agrees. The order form arrived, thanks. The price is $9,000." }, ctx);
const sumBefore = (await db.byId("companies", lowco.id)).data.summary;
rid = await startRun("organize", "test");
await organizeCompany(lowco.id, { run_id: rid, scripted: { ...read({ amount: 9000, close_date: "2027-03-01", next_step: "Legal signs", proof: { stage: { item: 0, quote: "we will go with you if legal agrees" }, amount: { item: 0, quote: "" }, close_date: { item: 0, quote: "they said they sign on March 1" }, next_step: { item: 0, quote: "The order form arrived" } } }), summary: "Won at $9k.", kept_promises: [promise],
  people: [], signals: [{ type: "budget", text: "They have budget", proof: "a quote that is not in the text", item: 0 }] } });
await endRun(rid, "test read");
dnow = await db.byId("deals", dl.id);
ok(dnow.status === "won" && dnow.next_step === "Legal signs" && dnow.amount === null && dnow.close_date === null, "a fact with a missing quote, or a quote that is not in the text, is not written; the proven ones are", JSON.stringify([dnow.status, dnow.next_step, dnow.amount, dnow.close_date]));
ok((await n(`SELECT COUNT(*)::int AS n FROM signals WHERE company_id = ? AND type = 'budget'`, lowco.id)) === 0 && /left out/.test((await db.all(`SELECT text FROM run_steps WHERE run_id = ?`, rid)).map((x) => x.text).join(" ")), "a signal with an invented quote is dropped, and the run says what it left out");

console.log("\n# undo puts back everything a run changed");
ok((await db.byId("tasks", promise)).status === "done" && (await db.byId("companies", lowco.id)).data.summary === "Won at $9k.", "the run closed the deal, marked a promise kept and wrote a summary");
await act("undo_run", { id: rid }, ctx);
dnow = await db.byId("deals", dl.id);
ok(dnow.status === "open" && dnow.closed_at === null && (await db.byId("tasks", promise)).status === "open" && (await db.byId("companies", lowco.id)).data.summary === sumBefore, "undo: the deal is open with no close time, the promise is open, the summary is the old one", JSON.stringify([dnow.status, dnow.closed_at, (await db.byId("companies", lowco.id)).data.summary]));
await act("create_record", { type: "deals", fields: { name: "Born lost", company_id: lowco.id, stage: "Lost" } }, ctx);
const pbBefore = await n(`SELECT COUNT(*)::int AS n FROM playbooks`);
const wl = await db.insert("work_items", { day: new Date().toISOString().slice(0, 10), job: "winloss", title: "Learn from closed deals", est: 1, dedupe: "t:winloss-2" });
await work({ ids: [wl] });
const wlRun = (await db.byId("work_items", wl)).run_id;
ok((await n(`SELECT COUNT(*)::int AS n FROM playbooks`)) === pbBefore + 1 && (await n(`SELECT COUNT(*)::int AS n FROM deals WHERE status IN ('won','lost') AND NOT learned`)) === 0, "win / loss learning wrote a playbook and marked the closed deals");
await act("undo_run", { id: wlRun }, ctx);
ok((await n(`SELECT COUNT(*)::int AS n FROM playbooks`)) === pbBefore && (await n(`SELECT COUNT(*)::int AS n FROM deals WHERE status IN ('won','lost') AND learned`)) === 0, "undo takes the playbook and the learned marks back");

console.log("\n# a merge carries proof and locks, and undo takes the facts back");
const pa = await act("create_record", { type: "people", fields: { email: "pat.a@mergeco.test", name: "Pat Ames" } }, ctx), pb2 = await act("create_record", { type: "people", fields: { email: "pat@mergeco.test", name: "Pat Ames" } }, ctx);
await act("update_record", { type: "people", id: pa.id, fields: { title: "CFO", phone: "555-0100" }, proof: "She said it on the call" }, ctx);
await act("lock_field", { type: "people", id: pb2.id, field: "phone" }, ctx);
const mg2 = await act("merge_records", { type: "people", from_id: pa.id, into_id: pb2.id }, ctx);
const kept = await act("get_record", { type: "people", id: pb2.id }, ctx);
const titleProof = kept.proof.find((h) => h.field === "title");
ok(kept.record.title === "CFO" && kept.locks.includes("title") && titleProof?.proof === "She said it on the call" && titleProof.by === "rep@acme.test", "the moved title keeps its quote, its author and its lock", JSON.stringify([kept.record.title, kept.locks, titleProof]));
ok(kept.record.phone === null, "a field the surviving record has locked is not filled");
await act("undo_run", { id: mg2.run_id }, ctx);
const back = await db.byId("people", pb2.id);
ok(back.title === null && !(await act("get_record", { type: "people", id: pb2.id }, ctx)).locks.includes("title") && (await db.byId("people", pa.id))?.title === "CFO", "undo of the merge takes the copied title and its lock back, and the other person is back");

const pc = await act("create_record", { type: "people", fields: { email: "lee.c@lockco.test", name: "Lee Carr" } }, ctx), pd = await act("create_record", { type: "people", fields: { email: "lee@lockco.test", name: "Lee Carr" } }, ctx);
await act("update_record", { type: "people", id: pc.id, fields: { title: "COO" }, proof: "On the call" }, ctx);
const mg3 = await act("merge_records", { type: "people", from_id: pc.id, into_id: pd.id }, ctx);
await act("update_record", { type: "people", id: pd.id, fields: { title: "Chief Operating Officer" } }, ctx); // the user's own value and lock, after the merge
await act("undo_run", { id: mg3.run_id }, ctx);
const pdNow = await act("get_record", { type: "people", id: pd.id }, ctx);
ok(pdNow.record.title === "Chief Operating Officer" && pdNow.locks.includes("title"), "a value and a lock the user made after the merge stay when the merge is undone", JSON.stringify([pdNow.record.title, pdNow.locks]));
ok(await throws(() => act("unlock_field", { type: "people", id: pd.id, field: "title" }, agent)) || (await act("get_record", { type: "people", id: pd.id }, ctx)).locks.includes("title"), "an agent cannot take a person's lock off");

console.log("\n# the import keeps the old CRM's links and dates");
OLD.companies.push({ id: { record_id: "c3" }, values: { name: v("Parent Corp"), domains: [{ domain: "parentcorp.test" }] } });
OLD.people.push({ id: { record_id: "p4" }, values: { name: [{ full_name: "Zed Sub" }], email_addresses: [{ email_address: "zed@subsidiary.test" }], company: [{ target_record_id: "c3" }] } });
OLD.deals.push({ id: { record_id: "d5" }, created_at: "2023-02-01T00:00:00Z", closed_at: "2023-05-10T00:00:00Z", values: { name: v("Old win"), stage: [{ status: { title: "Paying" } }], value: [], close_date: [], associated_company: [{ target_record_id: "c3" }], associated_people: [] } });
j = await job("import", { connection_id: old.id, dry: false, limit: 200 });
const zed = await db.one(`SELECT p.id, c.domain FROM people p LEFT JOIN companies c ON c.id = p.company_id WHERE p.email = 'zed@subsidiary.test'`);
ok(j.status === "done" && zed?.domain === "parentcorp.test" && !(await db.one(`SELECT 1 AS x FROM companies WHERE domain = 'subsidiary.test'`)) && /linked/.test((await db.one(`SELECT proof FROM field_history WHERE tbl = 'people' AND rec_id = ? AND field = 'company_id'`, zed.id))?.proof || ""), "a person is under the company the old CRM links, not the one guessed from the email domain", j.error || JSON.stringify(zed));
const oldWin = await db.one(`SELECT status, created_at, closed_at FROM deals WHERE name = 'Old win'`), cyWin = await db.one(`SELECT status, closed_at FROM deals WHERE name = 'Cy Solo'`);
ok(oldWin.status === "won" && new Date(oldWin.closed_at).getUTCFullYear() === 2023 && new Date(oldWin.created_at).getUTCFullYear() === 2023, "an old win keeps its real creation and close times", JSON.stringify(oldWin));
ok(cyWin.status === "won" && cyWin.closed_at === null, "a closed deal with no date in the old CRM has no close time (never the import time)");
await act("undo_run", { id: (await db.one(`SELECT id FROM runs WHERE job = 'import' ORDER BY id DESC LIMIT 1`)).id }, ctx);

console.log("\n# clearing the sample keeps what the user saved after loading it");
await db.run(`DELETE FROM outcomes`);
await db.saveSettings({ setup: { outcomes: false, budget: false }, budget: { ...(await db.settings()).budget, monthly_usd: 0 } });
await act("load_sample", {}, ctx);
ok((await db.settings()).budget.monthly_usd === 20 && (await act("status", {}, ctx)).outcomes.length === 2, "the sample fills an empty budget and empty outcomes");
await act("set_budget", { monthly_usd: 300 }, ctx);
await act("set_outcomes", { outcomes: [{ key: "meetings", label: "30 meetings a month", target: 30, unit: "meetings/month" }] }, ctx);
await act("clear_sample", {}, ctx);
const after = await act("status", {}, ctx);
ok((await db.settings()).budget.monthly_usd === 300 && after.outcomes.length === 1 && after.outcomes[0].label === "30 meetings a month" && after.setup.budget && after.setup.outcomes, "the budget and outcomes the user saved are still there", JSON.stringify([after.outcomes, after.setup]));

console.log("\n# remove a connection");
{
  const { connections } = await import("./lib/tools.mjs");
  const base = connections(), signedOut = [];
  setFakeConnections({ ...base, disconnect: async (id) => { signedOut.push(id); return {}; }, get: async (id) => ({ id, status: "ACTIVE", toolkit: "slack", name: id === "con_legacy_ours" ? "AI CRM · rep@acme.test · slack" : "Team Slack" }) });
  const made = await act("connect", { toolkit: "fathom" }, ctx);
  const borrowed = await act("adopt_connection", { conn_id: "con_borrowed", kind: "crm" }, ctx);
  const legacyOurs = await db.insert("connections", { kind: "crm", toolkit: "slack", conn_id: "con_legacy_ours", status: "active" });
  const legacyOther = await db.insert("connections", { kind: "crm", toolkit: "slack", conn_id: "con_legacy_other", status: "active" });
  const r1 = await act("disconnect", { id: made.id }, ctx);
  ok(r1.signed_out && signedOut.includes("con_fathom") && !(await db.byId("connections", made.id)), "a connection this app made is removed and signed out on Graphed");
  const r2 = await act("disconnect", { id: borrowed.id }, ctx);
  ok(!r2.signed_out && !signedOut.includes("con_borrowed") && /stays on your Graphed account/.test(r2.note) && !(await db.byId("connections", borrowed.id)), "a borrowed connection is removed here but stays on the account");
  await act("disconnect", { id: legacyOurs }, ctx); await act("disconnect", { id: legacyOther }, ctx);
  ok(signedOut.includes("con_legacy_ours") && !signedOut.includes("con_legacy_other"), "an older row is signed out only when Graphed has it under this app's name");
  ok((await act("disconnect", { id: made.id }, ctx)).ok, "a second Remove on the same row is not an error");
  setFakeConnections({ ...base, disconnect: async (id) => { signedOut.push(id); return {}; }, get: async () => { throw new Error("upstream 503"); } });
  const unknown = await db.insert("connections", { kind: "crm", toolkit: "slack", conn_id: "con_legacy_unknown", status: "active" });
  const r4 = await act("disconnect", { id: unknown }, ctx);
  ok(!r4.signed_out && !signedOut.includes("con_legacy_unknown") && /could not be checked/.test(r4.note) && !/made outside/.test(r4.note), "a lookup that fails is reported as unknown, not as made elsewhere");
  setFakeConnections({ ...base, disconnect: async () => { throw new Error("upstream 502"); } });
  const flaky = await act("connect", { toolkit: "granola_mcp" }, ctx);
  const r3 = await act("disconnect", { id: flaky.id }, ctx);
  ok(!r3.signed_out && /did not confirm the sign-out/.test(r3.note) && !(await db.byId("connections", flaky.id)), "a failed sign-out is reported, not hidden");
  setFakeConnections(base);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (process.env.KEEP) console.log(`UI on ${base}`); else process.exit(fail ? 1 : 0);
