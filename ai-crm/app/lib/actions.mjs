// One catalog of actions. The web UI, the REST API (/v1/<name>), the MCP server (/mcp) and the CLI all call
// these, so an outside agent can do what a person can do, and everything lands in the same audit log.
// ctx = { by, member, token }. by: a person's email, or "agent:<token name>". Who is a person is decided by the
// way in (a token = an agent), never by what the name looks like.
import { TIMEZONE, DAILY_LABEL } from "./tz.mjs";
import { createHash, randomBytes } from "node:crypto";
import * as db from "./db.mjs";
import { FIELDS, TABLES, setField, setStage, stageOfKind, lock, unlock, proofOf, locksOf, merge, undoRun, companyForDomain, personForEmail, startRun, endRun } from "./records.mjs";
import { purge, unmark, privacyRules, isPrivateDomain, privateError } from "./privacy.mjs";
import * as conn from "./connect.mjs";
import { backfillEstimate } from "./capture.mjs";
import { touchDeal } from "./organize.mjs";
import { enrichPerson, JOB_LABEL } from "./work.mjs";
import { setOutcomesText, saveOutcomes, outcomes, setBudget, budgetState, todayPlan, plan, OUTCOME_KEYS } from "./planner.mjs";
import { latestBrief } from "./brief.mjs";
import { ask as askCrm, askRecord, SCHEMA_NOTE } from "./ask.mjs";
import { enqueue, KINDS } from "./runner.mjs";
import { lastImport } from "./import.mjs";
import { loadSample, clearSample, hasSample } from "./sample.mjs";
import { low, clip, day, fail, domainOf } from "./util.mjs";

const T = (t) => { if (!TABLES.includes(t)) throw fail(400, `type must be one of ${TABLES.join(", ")}`); return t; };
const int = (v, name) => { const n = Number(v); if (!Number.isInteger(n)) throw fail(400, `${name} must be a number`); return n; };
const sha = (s) => createHash("sha256").update(s).digest("hex");
const actor = (ctx) => (ctx.token ? "agent" : "person");

// ---------- reads used by several actions ----------
async function status() {
  const [s, [c], jobs, budget, outs, sample] = await Promise.all([db.settings(), db.all(`SELECT (SELECT COUNT(*) FROM companies WHERE status <> 'other')::int AS companies, (SELECT COUNT(*) FROM people WHERE NOT is_private)::int AS people, (SELECT COUNT(*) FROM deals WHERE status = 'open')::int AS open_deals,
    (SELECT COUNT(*) FROM activities WHERE kind IN ('email','meeting','transcript'))::int AS activities, (SELECT COUNT(*) FROM activities WHERE organized_at IS NULL AND company_id IS NOT NULL)::int AS unread,
    (SELECT COUNT(*) FROM asks WHERE status = 'open')::int AS asks, (SELECT COUNT(*) FROM connections WHERE status = 'active')::int AS connections`),
    db.all(`SELECT id, kind, status, note, error, created_at, started_at, finished_at FROM jobs ORDER BY id DESC LIMIT 6`), budgetState(), outcomes(), hasSample()]);
  return { company: s.company, setup: { ...s.setup, connected: c.connections > 0 }, schedule: !!s.schedule, counts: c, budget, outcomes: outs, jobs, sample };
}
const DEAL_SQL = `SELECT d.id, d.name, d.status, d.amount, d.close_date, d.next_step, d.next_step_due, d.why, d.health, d.source, d.summary, d.last_activity_at, d.created_at, d.closed_at, d.stage_id, d.owner_id,
  st.name AS stage, st.win_rate, c.id AS company_id, c.name AS company, c.domain, m.name AS owner,
  (SELECT COUNT(*) FROM signals g WHERE g.deal_id = d.id AND g.at > now() - interval '14 days')::int AS signals,
  (SELECT COUNT(*) FROM tasks t WHERE t.deal_id = d.id AND t.status = 'open' AND t.kind = 'promise' AND t.due < CURRENT_DATE)::int AS overdue,
  (SELECT COUNT(*) FROM drafts f WHERE f.deal_id = d.id AND f.status IN ('local','in_mailbox'))::int AS drafts
  FROM deals d JOIN companies c ON c.id = d.company_id LEFT JOIN stages st ON st.id = d.stage_id LEFT JOIN members m ON m.id = d.owner_id`;
async function listRecords({ type = "deals", q = "", filter = "", sort = "", limit = 200, offset = 0 }) {
  T(type);
  const like = `%${low(q)}%`, lim = Math.min(500, Number(limit) || 200), off = Number(offset) || 0;
  if (type === "deals") {
    const where = { open: "d.status = 'open'", won: "d.status = 'won'", lost: "d.status = 'lost'", at_risk: "d.status = 'open' AND d.health IN ('at_risk','stalled')", "": "TRUE" }[filter] ?? "TRUE";
    const order = { amount: "d.amount DESC NULLS LAST", recent: "d.last_activity_at DESC NULLS LAST", stage: "st.pos, d.amount DESC NULLS LAST" }[sort] || "(d.status = 'open') DESC, st.pos DESC, d.amount DESC NULLS LAST";
    return db.all(`${DEAL_SQL} WHERE ${where} AND (? = '%%' OR LOWER(d.name) LIKE ? OR LOWER(c.name) LIKE ?) ORDER BY ${order} LIMIT ? OFFSET ?`, like, like, like, lim, off);
  }
  if (type === "companies") {
    const where = { customers: "c.status = 'customer'", open: "c.status = 'open'", leads: "c.status = 'lead'", other: "c.status = 'other'", "": "c.status <> 'other'" }[filter] ?? "c.status <> 'other'";
    return db.all(`SELECT c.id, c.name, c.domain, c.industry, c.size, c.location, c.status, c.fit, c.fit_reasons, c.last_activity_at, c.data->>'summary' AS summary, c.data->>'relationship' AS relationship,
      (SELECT COUNT(*) FROM people p WHERE p.company_id = c.id)::int AS people, (SELECT COUNT(*) FROM deals d WHERE d.company_id = c.id AND d.status = 'open')::int AS open_deals,
      (SELECT COALESCE(SUM(amount),0) FROM deals d WHERE d.company_id = c.id AND d.status = 'open')::float8 AS open_value, (SELECT COUNT(*) FROM signals g WHERE g.company_id = c.id AND g.at > now() - interval '14 days')::int AS signals
      FROM companies c WHERE ${where} AND (? = '%%' OR LOWER(c.name) LIKE ? OR LOWER(c.domain) LIKE ?) ORDER BY c.last_activity_at DESC NULLS LAST, c.id DESC LIMIT ? OFFSET ?`, like, like, like, lim, off);
  }
  // A person on the Never read list is in no list, whatever the filter.
  const where = { champions: "p.role = 'champion'", deciders: "p.role = 'decision_maker'", gone: "p.gone", "": "TRUE" }[filter] ?? "TRUE";
  return db.all(`SELECT p.id, p.name, p.email, p.title, p.role, p.phone, p.linkedin, p.gone, p.last_activity_at, c.id AS company_id, c.name AS company
    FROM people p LEFT JOIN companies c ON c.id = p.company_id WHERE NOT p.is_private AND ${where} AND COALESCE(c.status, 'lead') <> 'other' AND (? = '%%' OR LOWER(p.name) LIKE ? OR LOWER(p.email) LIKE ? OR LOWER(COALESCE(c.name,'')) LIKE ?)
    ORDER BY p.last_activity_at DESC NULLS LAST, p.id DESC LIMIT ? OFFSET ?`, like, like, like, like, lim, off);
}
// One record with everything around it: the company is the hub.
async function getRecord({ type, id }) {
  T(type); id = int(id, "id");
  const rec = type === "deals" ? await db.one(`${DEAL_SQL} WHERE d.id = ?`, id) : await db.byId(type, id);
  if (!rec || (type === "people" && rec.is_private)) throw fail(404, `No ${type} ${id}`);
  const company_id = type === "companies" ? id : rec.company_id;
  const company = company_id ? await db.byId("companies", company_id) : null;
  const [people, deals, timeline, signals, tasks, drafts, asks] = company_id ? await Promise.all([
    db.all(`SELECT id, name, email, title, role, phone, linkedin, gone, last_activity_at FROM people WHERE company_id = ? AND NOT is_private ORDER BY (role = 'champion') DESC, (role = 'decision_maker') DESC, last_activity_at DESC NULLS LAST LIMIT 40`, company_id),
    db.all(`${DEAL_SQL} WHERE d.company_id = ? ORDER BY (d.status = 'open') DESC, d.id DESC`, company_id),
    db.all(`SELECT a.id, a.kind, a.at, a.direction, a.subject, LEFT(a.body, 1600) AS body, LENGTH(a.body) AS len, a.participants, a.meta, a.person_id, m.name AS member FROM activities a LEFT JOIN members m ON m.id = a.member_id WHERE a.company_id = ? ORDER BY a.at DESC LIMIT 80`, company_id),
    db.all(`SELECT id, type, text, proof, url, source, at, deal_id, person_id, activity_id FROM signals WHERE company_id = ? ORDER BY at DESC LIMIT 40`, company_id),
    db.all(`SELECT id, title, kind, due, status, proof, deal_id, activity_id FROM tasks WHERE company_id = ? ORDER BY (status = 'open') DESC, due NULLS LAST LIMIT 40`, company_id),
    db.all(`SELECT id, kind, to_email, subject, body, status, why, created_at, deal_id, person_id FROM drafts WHERE company_id = ? ORDER BY id DESC LIMIT 10`, company_id),
    db.all(`SELECT id, question, context, options, kind FROM asks WHERE status = 'open' AND ((tbl = 'companies' AND rec_id = ?) OR (tbl = 'deals' AND rec_id IN (SELECT id FROM deals WHERE company_id = ?)))`, company_id, company_id),
  ]) : [[], [], await db.all(`SELECT id, kind, at, direction, subject, LEFT(body, 1600) AS body, participants, meta FROM activities WHERE person_id = ? ORDER BY at DESC LIMIT 40`, id), [], [], [], []];
  return { type, record: rec, company, people, deals, timeline, signals, tasks, drafts, asks, proof: await proofOf(type, id), locks: await locksOf(type, id), fields: FIELDS[type] };
}
// A compact text an agent can read in one go.
async function getContext({ company_id, domain, email }) {
  let co = company_id ? await db.byId("companies", int(company_id, "company_id")) : null;
  if (!co && domain) co = await db.one(`SELECT * FROM companies WHERE domain = ? OR domains @> ?::jsonb`, low(domain), JSON.stringify([low(domain)]));
  if (!co && email) { const p = await db.one(`SELECT company_id FROM people WHERE email = ? AND NOT is_private`, low(email)); co = p?.company_id ? await db.byId("companies", p.company_id) : null; }
  if (!co) throw fail(404, "No such company. Try search first.");
  const r = await getRecord({ type: "companies", id: co.id });
  const L = [`# ${co.name} (${co.domain || "no domain"}) — ${co.status}${co.fit != null ? `, fit ${co.fit}` : ""}`, [co.industry, co.size, co.location].filter(Boolean).join(" · "), co.data?.summary ? `Now: ${co.data.summary}` : "",
    "## Deals", ...r.deals.map((d) => `- [deal ${d.id}] ${d.name}: ${d.status === "open" ? d.stage : d.status}${d.amount ? `, $${d.amount}` : ""}${d.close_date ? `, close ${day(d.close_date)}` : ""}. Next: ${d.next_step || "none"}. Why: ${d.why || "?"}`),
    "## People", ...r.people.map((p) => `- [person ${p.id}] ${p.name} <${p.email}> ${p.title || ""}${p.role ? ` (${p.role})` : ""}${p.gone ? " — LEFT the company" : ""}`),
    "## Open promises and tasks", ...r.tasks.filter((t) => t.status === "open").map((t) => `- [task ${t.id}] ${t.title}${t.due ? ` (due ${day(t.due)})` : ""}`),
    "## Signals", ...r.signals.slice(0, 15).map((g) => `- ${day(g.at)} ${g.type}: ${g.text}`),
    "## Timeline (newest first)", ...r.timeline.slice(0, 20).map((a) => `- ${day(a.at)} ${a.kind}${a.direction ? ` ${a.direction}` : ""} "${a.subject || ""}": ${clip(a.body, 400).replace(/\s+/g, " ")}`)];
  return { company_id: co.id, text: L.filter((x) => x !== "").join("\n") };
}
async function pipeline() {
  const stages = await db.all(`SELECT * FROM stages ORDER BY pos`);
  const deals = await db.all(`${DEAL_SQL} WHERE d.status = 'open' OR d.closed_at > now() - interval '30 days' ORDER BY d.amount DESC NULLS LAST`);
  const weighted = deals.filter((d) => d.status === "open").reduce((s, d) => s + (Number(d.amount) || 0) * (d.win_rate ?? 0.1), 0);
  return { stages: stages.map((s) => ({ ...s, deals: deals.filter((d) => d.stage_id === s.id), value: deals.filter((d) => d.stage_id === s.id).reduce((a, d) => a + (Number(d.amount) || 0), 0) })), weighted,
    learned: (await db.count(`SELECT COUNT(*)::int AS n FROM playbooks`)) > 0 };
}
async function runs({ limit = 60 }) {
  const rows = await db.all(`SELECT r.id, r.job, r.trigger, r.status, r.summary, r.credits, r.started_at, r.ended_at, r.undone_at,
    (SELECT COUNT(*) FROM field_history h WHERE h.run_id = r.id)::int AS changes,
    (SELECT COUNT(*) FROM run_steps s WHERE s.run_id = r.id)::int AS steps FROM runs r ORDER BY r.id DESC LIMIT ?`, Math.min(300, Number(limit) || 60));
  return rows.map((r) => ({ ...r, label: JOB_LABEL[r.job] || { hourly: "Read and organize", daily: "Daily plan", capture: "Read mail and calendar", organize: "Organize", backfill: "Backfill", brief: "Morning brief", weekly: "Weekly learning", import: "Import", sample: "Sample data" }[r.job] || r.job }));
}
async function getRun({ id }) {
  id = int(id, "id");
  const run = await db.byId("runs", id);
  if (!run) throw fail(404, "No such run");
  return { run, steps: await db.all(`SELECT at, text, tbl, rec_id, made FROM run_steps WHERE run_id = ? ORDER BY id LIMIT 300`, id),
    changes: await db.all(`SELECT h.tbl, h.rec_id, h.field, h.old, h.new, h.by, h.by_kind, h.proof, h.undone, h.at FROM field_history h WHERE h.run_id = ? ORDER BY h.id LIMIT 300`, id),
    spend: await db.all(`SELECT what, SUM(credits)::float8 AS credits, COUNT(*)::int AS n FROM ledger WHERE run_id = ? GROUP BY 1 ORDER BY 2 DESC`, id) };
}
async function spendReport() {
  const [byWhat, byDay] = await Promise.all([
    db.all(`SELECT what, floor, SUM(credits)::float8 AS credits, COUNT(*)::int AS n FROM ledger WHERE at >= date_trunc('month', now()) GROUP BY 1, 2 ORDER BY 3 DESC`),
    db.all(`SELECT at::date AS day, COALESCE(SUM(credits) FILTER (WHERE floor),0)::float8 AS floor, COALESCE(SUM(credits) FILTER (WHERE NOT floor),0)::float8 AS ranked FROM ledger WHERE at > now() - interval '30 days' GROUP BY 1 ORDER BY 1`)]);
  return { budget: await budgetState(), by_what: byWhat, by_day: byDay };
}
async function exportRows({ type = "deals" }) {
  T(type);
  if (type === "deals") return db.all(`SELECT d.id, d.name, c.name AS company, c.domain, st.name AS stage, d.status, d.amount, d.close_date, d.next_step, d.next_step_due, d.health, d.source, d.why, d.last_activity_at, d.created_at, d.closed_at FROM deals d JOIN companies c ON c.id = d.company_id LEFT JOIN stages st ON st.id = d.stage_id ORDER BY d.id`);
  if (type === "companies") return db.all(`SELECT id, name, domain, industry, size, location, status, fit, last_activity_at, created_at FROM companies ORDER BY id`);
  return db.all(`SELECT p.id, p.name, p.email, p.title, p.role, p.phone, p.linkedin, p.gone, c.name AS company, c.domain, p.last_activity_at FROM people p LEFT JOIN companies c ON c.id = p.company_id WHERE NOT p.is_private ORDER BY p.id`);
}
export const toCsv = (rows) => { if (!rows.length) return ""; const cols = Object.keys(rows[0]); const cell = (v) => { let s = v == null ? "" : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }; return [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n"); };

// ---------- writes ----------
async function updateRecord({ type, id, fields = {}, proof = null, lock: doLock = null }, ctx) {
  T(type); id = int(id, "id");
  const person = actor(ctx) === "person";
  const rec = await db.byId(type, id);
  if (!rec) throw fail(404, `No ${type} ${id}`);
  // A person on the Never read list: nothing is written, except a person taking the mark off.
  if (type === "people" && rec.is_private && !(person && Object.keys(fields).join() === "is_private")) throw fail(404, `No ${type} ${id}`);
  // The mark itself is the Never read list: putting it on makes a rule for the address and removes what was stored.
  if (type === "people" && "is_private" in fields) {
    if (!person) throw fail(403, "Only a person can change the Never read list.");
    const { is_private: mark, ...others } = fields;
    if (mark) return { ok: true, changed: {}, private: true, ...(await addPrivacy({ kind: "email", value: rec.email }, ctx)) };
    // Every address of the record counts: a rule on an alternate address hides the record too.
    const all = [rec.email, ...(rec.emails || [])].filter(Boolean).map(low);
    for (const rule of await db.all(`SELECT id FROM privacy_rules WHERE kind = 'email' AND value = ANY(?::text[])`, all)) await removePrivacy({ id: rule.id }, ctx);
    const hidden = await privacyRules();
    if (all.some((e) => hidden(e))) throw fail(409, "Their domain is on the Never read list. Take that rule away in Settings first.");
    await db.run(`UPDATE people SET is_private = false WHERE id = ?`, id);
    fields = others;
  }
  const o = { by: ctx.by, kind: actor(ctx), proof: proof || (person ? null : `Set through the API by ${ctx.by}`) };
  // A person who types a value owns it: the field is locked until they unlock it.
  const keep = doLock ?? person;
  const out = {}, rest = { ...fields };
  if (type === "deals" && (rest.stage_id !== undefined || rest.status !== undefined)) {
    // Stage and status are one fact. The stage is the one that is set; a status picks its stage.
    let st;
    if (rest.stage_id !== undefined) st = await db.byId("stages", int(rest.stage_id, "stage_id"));
    else { if (!["open", "won", "lost"].includes(rest.status)) throw fail(400, "status must be open, won or lost"); st = await stageOfKind(rest.status, rec); }
    if (!st) throw fail(400, "No such stage");
    const r = await setStage(id, st, o);
    for (const f of ["stage_id", "status"]) if (rest[f] !== undefined) { out[f] = r; if (r.changed && keep) await lock(type, id, f, ctx.by); }
    delete rest.stage_id; delete rest.status;
  }
  for (const [f, v] of Object.entries(rest)) {
    out[f] = await setField(type, id, f, v, o);
    if (out[f].changed && keep) await lock(type, id, f, ctx.by);
  }
  await db.audit(ctx.by, "update_record", type, id, { fields });
  return { changed: out, record: await db.byId(type, id) };
}
async function createRecord({ type, fields = {} }, ctx) {
  T(type);
  let id;
  if (type === "companies") {
    if (!fields.domain && !fields.name) throw fail(400, "A company needs a name or a domain.");
    if (fields.domain && (await isPrivateDomain(fields.domain))) throw privateError();
    id = fields.domain ? (await companyForDomain(fields.domain, { name: fields.name }))?.id : null;
    id ||= await db.insert("companies", { name: fields.name, domain: low(fields.domain) || null });
  } else if (type === "people") {
    if (!String(fields.email || "").includes("@")) throw fail(400, "A person needs an email.");
    id = (await personForEmail(fields.email, { name: fields.name })).id; // refused for an address on the Never read list
  } else {
    if (fields.domain && (await isPrivateDomain(fields.domain))) throw privateError();
    const company_id = fields.company_id ? int(fields.company_id, "company_id") : fields.domain ? (await companyForDomain(fields.domain))?.id : null;
    if (!company_id || !fields.name) throw fail(400, "A deal needs a name and a company_id (or a domain).");
    // The stage decides the status and the close time: a deal made in Won is a won deal, not open pipeline.
    const st = fields.stage_id ? await db.byId("stages", int(fields.stage_id, "stage_id"))
      : fields.stage ? await db.one(`SELECT * FROM stages WHERE LOWER(name) = LOWER(?)`, fields.stage)
      : ["won", "lost"].includes(fields.status) ? await stageOfKind(fields.status)
      : await db.one(`SELECT * FROM stages ORDER BY pos LIMIT 1`);
    if (!st) throw fail(400, `No such stage. The stages are: ${(await db.all(`SELECT name FROM stages ORDER BY pos`)).map((x) => x.name).join(", ")}.`);
    id = await db.insert("deals", { company_id, name: clip(fields.name, 120), stage_id: st.id, status: st.kind, closed_at: st.kind === "open" ? null : new Date(), owner_id: ctx.member?.id || null, source: fields.source || "manual" });
    await db.insert("field_history", { tbl: "deals", rec_id: id, field: "stage_id", old: "null", new: JSON.stringify(st.id), by: ctx.by, by_kind: actor(ctx), proof: `Created in ${st.name} by ${ctx.by}` });
    await db.run(`UPDATE companies SET status = ? WHERE id = ? AND status IN ('lead','other')`, st.kind === "won" ? "customer" : "open", company_id);
  }
  const rest = Object.fromEntries(Object.entries(fields).filter(([f]) => FIELDS[type].includes(f) && !["domain", "email", "company_id", "stage_id", "status", "source"].includes(f) && !(type !== "deals" && f === "name")));
  if (type === "companies" && fields.status) rest.status = fields.status;
  if (Object.keys(rest).length) await updateRecord({ type, id, fields: rest, lock: false }, ctx);
  await db.audit(ctx.by, "create_record", type, id, { fields });
  return { id, record: await db.byId(type, id) };
}
async function logActivity({ company_id, email, kind = "note", subject = "", body = "", at }, ctx) {
  if (!["note", "call"].includes(kind)) throw fail(400, "kind must be note or call");
  const person = email ? await personForEmail(email) : null; // refused for an address on the Never read list
  const co = company_id ? int(company_id, "company_id") : person?.company_id;
  if (!co && !person) throw fail(400, "Give a company_id or an email.");
  // organized_at stays empty, so the next organize pass reads the note like any other evidence.
  const id = await db.insert("activities", { kind, ext_id: `${kind}:${randomBytes(8).toString("hex")}`, company_id: co || null, person_id: person?.id || null, member_id: ctx.member?.id || null, at: at ? new Date(at) : new Date(), subject: clip(subject || (kind === "call" ? "Call" : "Note"), 200), body: clip(body, 20000), meta: { by: ctx.by } });
  if (co) await db.run(`UPDATE companies SET last_activity_at = GREATEST(COALESCE(last_activity_at, 'epoch'), now()) WHERE id = ?`, co);
  return { id };
}
async function answerAsk({ id, answer }, ctx) {
  const a = await db.byId("asks", int(id, "id"));
  if (!a || a.status !== "open") throw fail(404, "That question is not open.");
  await db.run(`UPDATE asks SET status = 'answered', answer = ?, answered_at = now() WHERE id = ?`, clip(answer, 1000), a.id);
  const yes = /^(y|yes|true|correct)/i.test(String(answer).trim());
  if (a.kind === "set_stage" && yes && a.payload?.stage_id) await updateRecord({ type: "deals", id: a.rec_id, fields: { stage_id: a.payload.stage_id }, proof: `Confirmed by ${ctx.by}: ${a.question}` }, ctx);
  else if (a.tbl && a.rec_id) {
    // The answer becomes evidence on the record's timeline.
    const co = a.tbl === "companies" ? a.rec_id : (await db.byId(a.tbl, a.rec_id))?.company_id;
    if (co) await logActivity({ company_id: co, kind: "note", subject: "Answer to a question", body: `Question: ${a.question}\nAnswer from ${ctx.by}: ${answer}` }, ctx);
  }
  return { ok: true };
}
async function addPrivacy({ kind, value }, ctx) {
  kind = low(kind); value = low(value).replace(/^@/, "");
  if (!["domain", "email"].includes(kind) || !value) throw fail(400, "kind = domain or email, with a value");
  await db.run(`INSERT INTO privacy_rules (kind, value, by) VALUES (?,?,?) ON CONFLICT DO NOTHING`, kind, value, ctx.by);
  // What was already stored for them is removed: every thread and meeting they were on, and what was made from it.
  const r = await purge(kind, value);
  await db.audit(ctx.by, "add_privacy_rule", null, null, { kind, value, removed: r.activities_removed });
  return r;
}
// Taking a rule away lets the CRM read these people again. What was removed does not come back.
async function removePrivacy({ id }, ctx) {
  const rule = await db.byId("privacy_rules", int(id, "id"));
  if (!rule) return { ok: true };
  await db.run(`DELETE FROM privacy_rules WHERE id = ?`, rule.id);
  // The mark comes off a person when no rule that is left covers any of their addresses (main or alternate).
  await unmark(rule);
  await db.audit(ctx.by, "remove_privacy_rule", null, null, { kind: rule.kind, value: rule.value });
  return { ok: true };
}
async function createToken({ name = "agent", scope = "write" }, ctx) {
  const token = `crm_${randomBytes(20).toString("hex")}`;
  await db.insert("tokens", { name: clip(name, 60), prefix: token.slice(0, 10), hash: sha(token), scope: scope === "read" ? "read" : "write" });
  await db.audit(ctx.by, "create_token", null, null, { name, scope });
  return { token, note: "Shown once. Use it as a Bearer token for /mcp and /v1/*." };
}
export async function tokenFor(bearer) {
  const t = String(bearer || "").replace(/^Bearer\s+/i, "").trim();
  if (!/^crm_[a-f0-9]{40}$/.test(t)) return null;
  const row = await db.one(`UPDATE tokens SET last_used_at = now() WHERE hash = ? RETURNING id, name, scope`, sha(t));
  return row || null;
}
async function saveSettings(a, ctx) {
  const s = await db.settings(), patch = {};
  if (a.company) patch.company = { ...s.company, ...Object.fromEntries(Object.entries(a.company).filter(([k]) => ["name", "domain", "pitch"].includes(k)).map(([k, v]) => [k, clip(v, 600)])) };
  if (patch.company?.domain) patch.company.domain = low(patch.company.domain).replace(/^https?:\/\/(www\.)?/, "").split("/")[0];
  if (a.slack_webhook !== undefined) { if (a.slack_webhook && !/^https:\/\/hooks\.slack\.com\//.test(a.slack_webhook)) throw fail(400, "Use a Slack incoming webhook link (https://hooks.slack.com/…)."); patch.slack_webhook = a.slack_webhook; }
  if (a.schedule !== undefined) patch.schedule = !!a.schedule;
  if (a.quiet_days !== undefined) patch.quiet_days = Math.max(2, Math.min(60, Number(a.quiet_days) || 7));
  if (a.backfill_months !== undefined) patch.backfill_months = Math.max(1, Math.min(24, Number(a.backfill_months) || 12));
  if (a.allow_apollo !== undefined) patch.allow_apollo = !!a.allow_apollo;
  if (a.rotate_inbound) patch.inbound_token = randomBytes(12).toString("hex");
  await db.saveSettings(patch);
  await db.audit(ctx.by, "save_settings", null, null, { keys: Object.keys(patch) });
  return publicSettings();
}
async function publicSettings() {
  const s = await db.settings();
  if (!s.inbound_token) { await db.saveSettings({ inbound_token: randomBytes(12).toString("hex") }); return publicSettings(); }
  return { company: s.company, setup: s.setup, schedule: !!s.schedule, timezone: TIMEZONE, daily_at: DAILY_LABEL, quiet_days: s.quiet_days, backfill_months: s.backfill_months, slack_webhook: s.slack_webhook ? "set" : "", inbound_token: s.inbound_token, allow_apollo: !!s.allow_apollo, timezone: s.timezone,
    instructions: await db.all(`SELECT id, text, by, created_at FROM instructions WHERE active ORDER BY id`), privacy: await db.all(`SELECT id, kind, value FROM privacy_rules ORDER BY id`),
    members: await db.all(`SELECT id, email, name, role, last_seen FROM members ORDER BY id`), tokens: await db.all(`SELECT id, name, prefix, scope, created_at, last_used_at FROM tokens ORDER BY id`),
    stages: await db.all(`SELECT id, name, pos, kind, win_rate FROM stages ORDER BY pos`), outcome_keys: OUTCOME_KEYS };
}

// ---------- the catalog ----------
const A = (name, write, description, input, run, extra = {}) => ({ name, write, description, input, run, ...extra });
const S = { str: { type: "string" }, num: { type: "number" }, bool: { type: "boolean" }, obj: { type: "object" }, type: { type: "string", enum: TABLES } };
export const ACTIONS = [
  A("status", false, "Setup state, record counts, budget, outcomes and the last jobs.", {}, () => status()),
  A("describe_schema", false, "Tables and fields, the stages, and the editable fields of each record type.", {}, async () => ({ note: SCHEMA_NOTE, fields: FIELDS, stages: await db.all(`SELECT id, name, kind, win_rate FROM stages ORDER BY pos`) })),
  A("search", false, "Find companies, people and deals by a word (name, email, domain).", { q: S.str }, async ({ q }) => ({ companies: (await listRecords({ type: "companies", q, limit: 8, filter: "all" })), people: await listRecords({ type: "people", q, limit: 8 }), deals: await listRecords({ type: "deals", q, limit: 8 }) }), { required: ["q"] }),
  A("list_records", false, "List companies, people or deals. filter: deals open|won|lost|at_risk; companies customers|open|leads|other; people champions|deciders|gone.", { type: S.type, q: S.str, filter: S.str, sort: S.str, limit: S.num, offset: S.num }, (a) => listRecords(a)),
  A("get_record", false, "One record with its people, deals, timeline, signals, tasks, drafts, and the proof of every field.", { type: S.type, id: S.num }, (a) => getRecord(a), { required: ["type", "id"] }),
  A("get_context", false, "Everything about one account as compact text for an agent: deals, people, promises, signals, timeline.", { company_id: S.num, domain: S.str, email: S.str }, (a) => getContext(a)),
  A("pipeline", false, "Open deals by stage, with the weighted value.", {}, () => pipeline()),
  A("get_brief", false, "The latest morning brief, plus live 'Your 3' and open questions.", {}, () => latestBrief()),
  A("get_plan", false, "Today's ranked work: what ran, what is next, what the budget cut off, and what more budget would buy.", {}, () => todayPlan()),
  A("list_signals", false, "Signals, newest first. Optional company_id or type.", { company_id: S.num, type: S.str, limit: S.num }, ({ company_id = null, type = null, limit = 60 }) => db.all(`SELECT g.id, g.type, g.text, g.proof, g.url, g.source, g.at, g.company_id, g.deal_id, c.name AS company FROM signals g LEFT JOIN companies c ON c.id = g.company_id WHERE (?::int IS NULL OR g.company_id = ?) AND (?::text IS NULL OR g.type = ?) ORDER BY g.at DESC LIMIT ?`, company_id, company_id, type, type, Math.min(300, Number(limit) || 60))),
  A("list_asks", false, "Open questions the CRM has for a person.", {}, () => db.all(`SELECT id, question, context, options, tbl, rec_id, kind, created_at FROM asks WHERE status = 'open' ORDER BY id DESC LIMIT 50`)),
  A("list_drafts", false, "Drafts the CRM wrote (in a mailbox, or local).", { limit: S.num }, ({ limit = 40 }) => db.all(`SELECT f.id, f.kind, f.to_email, f.subject, f.body, f.status, f.why, f.created_at, f.deal_id, f.company_id, c.name AS company FROM drafts f LEFT JOIN companies c ON c.id = f.company_id ORDER BY f.id DESC LIMIT ?`, Math.min(200, Number(limit) || 40))),
  A("list_runs", false, "The work log: every run with its cost and number of changes.", { limit: S.num }, (a) => runs(a)),
  A("get_run", false, "One run: its steps, the field changes, the spend.", { id: S.num }, (a) => getRun(a), { required: ["id"] }),
  A("spend", false, "Credits this month by job, by day, floor vs ranked work, against the budget.", {}, () => spendReport()),
  A("query", false, "Run one read-only SQL SELECT (500 rows at most). Call describe_schema first.", { sql: S.str }, async ({ sql }) => ({ rows: await db.readOnly(sql) }), { required: ["sql"] }),
  A("export", false, "All companies, people or deals as rows.", { type: S.type }, (a) => exportRows(a)),
  A("ask", false, "Ask a question about the pipeline in plain words. Returns an answer, the SQL and the rows. Costs about 1-3 credits.", { question: S.str }, ({ question }) => askCrm(question), { required: ["question"] }),
  A("ask_record", false, "Ask a question about one account; the answer comes from its timeline. About 1-2 credits.", { company_id: S.num, question: S.str }, ({ company_id, question }) => askRecord(int(company_id, "company_id"), question), { required: ["company_id", "question"] }),
  A("list_connections", false, "The connections this CRM reads, and what can be connected.", {}, async () => ({ connections: await conn.list(), apps: Object.entries(conn.APPS).map(([slug, v]) => ({ slug, ...v })) })),

  A("create_record", true, "Create a company (name, domain), a person (email, name) or a deal (name, company_id or domain, stage, amount).", { type: S.type, fields: S.obj }, createRecord, { required: ["type", "fields"] }),
  A("update_record", true, "Set fields on a record. Give `proof` (why you know). A person's change locks the field; an agent's does not unless lock is true.", { type: S.type, id: S.num, fields: S.obj, proof: S.str, lock: S.bool }, updateRecord, { required: ["type", "id", "fields"] }),
  A("lock_field", true, "Lock a field: the CRM will not write over it.", { type: S.type, id: S.num, field: S.str }, async ({ type, id, field }, ctx) => { await lock(T(type), int(id, "id"), field, ctx.by); return { ok: true }; }),
  // People only: a lock is a person's word, so an agent cannot take it off and then write the field.
  A("unlock_field", true, "Unlock a field.", { type: S.type, id: S.num, field: S.str }, async ({ type, id, field }) => { await unlock(T(type), int(id, "id"), field); return { ok: true }; }, { ui: true }),
  A("merge_records", true, "Merge one person or company into another. Can be undone.", { type: S.type, from_id: S.num, into_id: S.num }, async ({ type, from_id, into_id }, ctx) => { const run_id = await startRun("merge", ctx.by); const r = await merge(T(type), int(from_id, "from_id"), int(into_id, "into_id"), { by: ctx.by, kind: actor(ctx), run_id }); await endRun(run_id, `Merged ${type} ${from_id} into ${into_id}`); return { record: r, run_id }; }),
  A("log_activity", true, "Add a note or a call to a timeline. The next organize pass reads it as evidence.", { company_id: S.num, email: S.str, kind: { type: "string", enum: ["note", "call"] }, subject: S.str, body: S.str, at: S.str }, logActivity),
  A("create_task", true, "Add a task to a deal or company.", { title: S.str, due: S.str, deal_id: S.num, company_id: S.num }, async ({ title, due = null, deal_id = null, company_id = null }, ctx) => { if (!title) throw fail(400, "title is needed"); if (deal_id && !company_id) company_id = (await db.byId("deals", deal_id))?.company_id; return { id: await db.insert("tasks", { title: clip(title, 200), due: due || null, deal_id, company_id, owner_id: ctx.member?.id || null }) }; }, { required: ["title"] }),
  A("complete_task", true, "Mark a task or a promise done (or open again).", { id: S.num, open: S.bool }, async ({ id, open = false }) => { await db.run(`UPDATE tasks SET status = ?, done_at = ${open ? "NULL" : "now()"} WHERE id = ?`, open ? "open" : "done", int(id, "id")); return { ok: true }; }),
  A("set_outcomes", true, "Say what you want in plain words (and, optional, a monthly budget in dollars). Or pass outcomes: [{key,label,target,unit}].", { text: S.str, outcomes: { type: "array" } }, async ({ text, outcomes: list }, ctx) => { if (text) return setOutcomesText(text, { by: ctx.by }); if (!Array.isArray(list)) throw fail(400, "Give text or outcomes"); await saveOutcomes(list, ctx.by); return { outcomes: await outcomes() }; }),
  A("set_budget", true, "Set the monthly budget in US dollars. Refused when it is under the floor (the cost of reading and organizing).", { monthly_usd: S.num }, ({ monthly_usd }, ctx) => setBudget(Number(monthly_usd), ctx.by), { required: ["monthly_usd"] }),
  A("add_instruction", true, "Add a standing instruction in plain words, e.g. 'never contact Acme' or 'do not draft to anyone at a bank'.", { text: S.str }, async ({ text }, ctx) => { if (!String(text || "").trim()) throw fail(400, "text is needed"); return { id: await db.insert("instructions", { text: clip(text, 400), by: ctx.by }) }; }, { required: ["text"] }),
  A("remove_instruction", true, "Remove a standing instruction.", { id: S.num }, async ({ id }) => { await db.run(`UPDATE instructions SET active = false WHERE id = ?`, int(id, "id")); return { ok: true }; }),
  A("answer_ask", true, "Answer one of the CRM's questions. The answer is applied or added to the timeline as evidence.", { id: S.num, answer: S.str }, answerAsk, { required: ["id", "answer"] }),
  A("dismiss_ask", true, "Dismiss a question.", { id: S.num }, async ({ id }) => { await db.run(`UPDATE asks SET status = 'dismissed', answered_at = now() WHERE id = ?`, int(id, "id")); return { ok: true }; }),
  A("set_draft_status", true, "Mark a draft sent or dismissed.", { id: S.num, status: { type: "string", enum: ["sent", "dismissed"] } }, async ({ id, status: st }) => { if (!["sent", "dismissed"].includes(st)) throw fail(400, "status = sent or dismissed"); await db.run(`UPDATE drafts SET status = ? WHERE id = ?`, st, int(id, "id")); return { ok: true }; }),
  A("enrich", true, "Fill missing data for one person (cheapest source first; about 0.05 credits).", { person_id: S.num }, async ({ person_id }, ctx) => { const run_id = await startRun("enrich", ctx.by); const r = await enrichPerson(int(person_id, "person_id"), { run_id }); await endRun(run_id, `Enriched person ${person_id}: ${r.filled || 0} fields`); return { ...r, run_id }; }, { required: ["person_id"] }),
  A("run_job", true, `Queue a job: ${["hourly", "daily", "capture", "organize", "plan", "brief", "backfill", "weekly"].join(", ")}. backfill takes months (1-24).`, { kind: S.str, months: S.num }, async ({ kind, months }, ctx) => { if (!KINDS.includes(kind) || kind === "import" || kind === "work") throw fail(400, "Unknown job"); return { job_id: await enqueue({ kind, payload: { trigger: ctx.by, ...(months ? { months: Number(months) } : {}) } }) }; }, { required: ["kind"] }),
  A("run_work", true, "Run pieces of today's ranked work now, by id (from get_plan). Stops at the monthly budget.", { ids: { type: "array", items: S.num } }, async ({ ids }, ctx) => { if (!Array.isArray(ids) || !ids.length) throw fail(400, "ids is needed"); return { job_id: await enqueue({ kind: "work", payload: { ids: ids.map(Number), trigger: ctx.by } }) }; }, { required: ["ids"] }),
  A("job_status", false, "State of a queued job.", { id: S.num }, async ({ id }) => db.one(`SELECT id, kind, status, note, error, created_at, finished_at FROM jobs WHERE id = ?`, int(id, "id")), { required: ["id"] }),
  A("undo_run", true, "Undo one run: its field changes go back, and what it created is removed.", { id: S.num }, ({ id }, ctx) => undoRun(int(id, "id"), ctx.by), { required: ["id"] }),

  // People only (not open to tokens): sign-ins, privacy, settings, tokens, import, sample data.
  A("settings", false, "Settings.", {}, () => publicSettings(), { ui: true }),
  A("save_settings", true, "Save settings.", {}, saveSettings, { ui: true }),
  A("connect", true, "Start a sign-in for an app.", {}, ({ toolkit, kind, scheme, credentials }, ctx) => conn.start({ member_id: ctx.member.id, toolkit, kind, scheme, credentials }), { ui: true }),
  A("adopt_connection", true, "Use a connection that is on the Graphed account.", {}, ({ conn_id, kind }, ctx) => conn.adopt({ member_id: ctx.member.id, conn_id, kind }), { ui: true }),
  A("refresh_connections", true, "Check pending sign-ins.", {}, () => conn.refresh(), { ui: true }),
  A("disconnect", true, "Remove a connection.", {}, ({ id }) => conn.remove(int(id, "id")), { ui: true }),
  A("connection_options", false, "CRMs in the catalog and unused connections on the account.", {}, async () => ({ crms: await conn.crmCatalog().catch((e) => ({ error: e.message })), account: await conn.accountConnections().catch((e) => ({ error: e.message })) }), { ui: true }),
  A("backfill_estimate", false, "Estimate before reading the past.", {}, ({ months = 12 }) => backfillEstimate(Number(months)), { ui: true }),
  A("add_privacy_rule", true, "Never read a domain or an address.", {}, addPrivacy, { ui: true }),
  A("remove_privacy_rule", true, "Remove a privacy rule.", {}, removePrivacy, { ui: true }),
  A("create_token", true, "Make an agent token.", {}, createToken, { ui: true }),
  A("revoke_token", true, "Delete an agent token.", {}, async ({ id }) => { await db.run(`DELETE FROM tokens WHERE id = ?`, int(id, "id")); return { ok: true }; }, { ui: true }),
  A("import", true, "Import from the old CRM (dry run first).", {}, async ({ connection_id, dry = true, limit = 0 }, ctx) => ({ job_id: await enqueue({ kind: "import", payload: { connection_id: int(connection_id, "connection_id"), dry: !!dry, limit: Math.min(20000, Number(limit) || (dry ? 500 : 10000)), trigger: ctx.by, at: Date.now() } }) }), { ui: true }),
  A("last_import", false, "Result of the last import.", {}, () => lastImport(), { ui: true }),
  A("replan", true, "Write today's plan again.", {}, () => plan(), { ui: true }),
  A("load_sample", true, "Load sample data.", {}, (a, ctx) => loadSample({ member: ctx.member }), { ui: true }),
  A("clear_sample", true, "Remove sample data.", {}, () => clearSample(), { ui: true }),
];
const BY_NAME = new Map(ACTIONS.map((a) => [a.name, a]));
export async function act(name, args, ctx) {
  const a = BY_NAME.get(name);
  if (!a || (a.ui && ctx.token)) throw fail(404, `No action ${name}`);
  if (a.write && ctx.token && ctx.token.scope !== "write") throw fail(403, "This token is read-only.");
  for (const r of a.required || []) if (args?.[r] === undefined || args[r] === null || args[r] === "") throw fail(400, `${r} is needed`);
  const out = await a.run(args || {}, ctx);
  if (a.write && ctx.token) await db.audit(ctx.by, name, args?.type || null, Number(args?.id) || null, { via: "token" });
  return out;
}
export const agentActions = () => ACTIONS.filter((a) => !a.ui);
