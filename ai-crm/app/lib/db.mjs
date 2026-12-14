// Postgres. Cloud: DATABASE_URL = the project's database. Local (no DATABASE_URL): embedded PGlite in
// ./.data/pglite; tests use PGLITE_DIR=memory. SQL here uses `?` placeholders; they become $1, $2… below.
// One install = one company (the seller).
import pg from "pg";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TIMEZONE } from "./tz.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.CRM_DATA || path.join(here, "..", ".data");

let impl;
async function connect() {
  if (impl) return impl;
  if (process.env.DATABASE_URL) {
    // A new connection to the managed database can take 4-7 s; a query on an open one takes milliseconds.
    // So connections stay open (no idle timeout, TCP keepalive) and the server keeps a few warm (keepWarm).
    impl = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10, idleTimeoutMillis: 0, keepAlive: true, keepAliveInitialDelayMillis: 10000 });
    impl.on("error", (e) => console.error("database connection dropped:", e.message)); // an idle connection the server closed; the pool replaces it
    // Each new connection gets the app's timezone before its first query, so CURRENT_DATE is the local day.
    const ready = new WeakSet(), connect = impl.connect.bind(impl);
    const prepared = () => connect().then(async (c) => { if (!ready.has(c)) { try { await c.query(`SET TIME ZONE '${TIMEZONE}'`); ready.add(c); } catch (e) { c.release(e); throw e; } } return c; });
    impl.connect = (cb) => { const p = prepared(); if (!cb) return p; p.then((c) => cb(undefined, c, c.release), (e) => cb(e)); };
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const dir = process.env.PGLITE_DIR || path.join(DATA_DIR, "pglite");
    if (dir !== "memory") fs.mkdirSync(dir, { recursive: true });
    const db = dir === "memory" ? new PGlite() : new PGlite(dir);
    let chain = Promise.resolve();
    impl = {
      query: (sql, params = []) => {
        const run = chain.then(() => (params.length || !sql.includes(";") ? db.query(sql, params) : db.exec(sql).then((r) => r[r.length - 1] || { rows: [] })));
        chain = run.catch(() => {});
        return run;
      },
      // One query inside a read-only transaction that is always rolled back.
      readOnly: (sql) => {
        const run = chain.then(() => db.transaction(async (tx) => { await tx.query("SET TRANSACTION READ ONLY"); await tx.query("SET LOCAL standard_conforming_strings = on"); const r = await tx.query(sql); await tx.rollback(); return r; }));
        chain = run.catch(() => {});
        return run;
      },
      end: () => db.close(),
    };
  }
  if (!process.env.DATABASE_URL) await impl.query(`SET TIME ZONE '${TIMEZONE}'`);
  await impl.query(SCHEMA);
  await seed();
  return impl;
}
export const open = connect;
export const close = async () => { if (impl) await impl.end(); impl = null; };
export const isPool = () => typeof impl?.connect === "function";
export const raw = () => impl;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS members (
  id serial PRIMARY KEY, email text UNIQUE NOT NULL, name text, role text NOT NULL DEFAULT 'member',
  created_at timestamptz NOT NULL DEFAULT now(), last_seen timestamptz);
CREATE TABLE IF NOT EXISTS connections (
  id serial PRIMARY KEY, member_id int REFERENCES members(id) ON DELETE SET NULL, kind text NOT NULL, toolkit text NOT NULL,
  conn_id text UNIQUE, attempt_id text, auth_url text, name text, status text NOT NULL DEFAULT 'pending', account_email text,
  cursor jsonb NOT NULL DEFAULT '{}', last_sync timestamptz, last_error text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS privacy_rules (
  id serial PRIMARY KEY, kind text NOT NULL, value text NOT NULL, by text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (kind, value));
CREATE TABLE IF NOT EXISTS instructions (
  id serial PRIMARY KEY, text text NOT NULL, active boolean NOT NULL DEFAULT true, by text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS stages (
  id serial PRIMARY KEY, name text NOT NULL, pos int NOT NULL DEFAULT 0, kind text NOT NULL DEFAULT 'open', win_rate double precision NOT NULL DEFAULT 0.2);
CREATE TABLE IF NOT EXISTS companies (
  id serial PRIMARY KEY, name text, domain text UNIQUE, domains jsonb NOT NULL DEFAULT '[]', industry text, size text, location text,
  description text, status text NOT NULL DEFAULT 'lead', fit int, fit_reasons jsonb NOT NULL DEFAULT '[]', owner_id int,
  data jsonb NOT NULL DEFAULT '{}', last_activity_at timestamptz, signals_at timestamptz, enriched_at timestamptz, created_run int,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS people (
  id serial PRIMARY KEY, company_id int REFERENCES companies(id) ON DELETE SET NULL, name text, email text UNIQUE,
  emails jsonb NOT NULL DEFAULT '[]', title text, phone text, linkedin text, role text, is_private boolean NOT NULL DEFAULT false,
  gone boolean NOT NULL DEFAULT false, data jsonb NOT NULL DEFAULT '{}', last_activity_at timestamptz, enriched_at timestamptz,
  created_run int, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS people_company ON people(company_id);
CREATE TABLE IF NOT EXISTS deals (
  id serial PRIMARY KEY, company_id int REFERENCES companies(id) ON DELETE CASCADE, name text, stage_id int, status text NOT NULL DEFAULT 'open',
  amount double precision, currency text NOT NULL DEFAULT 'USD', close_date date, next_step text, next_step_due date, owner_id int,
  why text, health text, source text, summary text, last_activity_at timestamptz, last_inbound_at timestamptz, last_outbound_at timestamptz,
  learned boolean NOT NULL DEFAULT false, closed_at timestamptz, data jsonb NOT NULL DEFAULT '{}', created_run int,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS deals_company ON deals(company_id);
CREATE TABLE IF NOT EXISTS activities (
  id serial PRIMARY KEY, kind text NOT NULL, ext_id text NOT NULL, thread_id text, member_id int, connection_id int,
  company_id int, person_id int, deal_id int, at timestamptz NOT NULL, direction text, subject text, body text,
  participants jsonb NOT NULL DEFAULT '[]', meta jsonb NOT NULL DEFAULT '{}', organized_at timestamptz, created_run int,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (kind, ext_id));
CREATE INDEX IF NOT EXISTS activities_company ON activities(company_id, at DESC);
CREATE INDEX IF NOT EXISTS activities_todo ON activities(organized_at) WHERE organized_at IS NULL;
CREATE TABLE IF NOT EXISTS field_history (
  id serial PRIMARY KEY, tbl text NOT NULL, rec_id int NOT NULL, field text NOT NULL, old jsonb, new jsonb, by text NOT NULL,
  activity_id int, proof text, confidence double precision, run_id int, undone boolean NOT NULL DEFAULT false,
  at timestamptz NOT NULL DEFAULT now());
ALTER TABLE field_history ADD COLUMN IF NOT EXISTS by_kind text;
-- true = this app started the sign-in (Remove signs it out on Graphed); false = borrowed from the account (Remove only lets go).
ALTER TABLE connections ADD COLUMN IF NOT EXISTS made_here boolean;
CREATE INDEX IF NOT EXISTS field_history_rec ON field_history(tbl, rec_id, field, id DESC);
CREATE INDEX IF NOT EXISTS field_history_run ON field_history(run_id);
CREATE TABLE IF NOT EXISTS field_locks (
  tbl text NOT NULL, rec_id int NOT NULL, field text NOT NULL, by text, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tbl, rec_id, field));
CREATE TABLE IF NOT EXISTS tasks (
  id serial PRIMARY KEY, title text NOT NULL, kind text NOT NULL DEFAULT 'todo', deal_id int, company_id int, person_id int, due date,
  status text NOT NULL DEFAULT 'open', proof text, activity_id int, owner_id int, run_id int, dedupe text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz);
CREATE TABLE IF NOT EXISTS signals (
  id serial PRIMARY KEY, company_id int, deal_id int, person_id int, type text NOT NULL, text text NOT NULL, url text, proof text,
  activity_id int, source text, weight double precision NOT NULL DEFAULT 1, dedupe text UNIQUE, run_id int, at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS signals_company ON signals(company_id, at DESC);
CREATE TABLE IF NOT EXISTS outcomes (
  id serial PRIMARY KEY, key text UNIQUE NOT NULL, label text NOT NULL, target double precision, unit text, worth double precision,
  active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS work_items (
  id serial PRIMARY KEY, day date NOT NULL, job text NOT NULL, tbl text, rec_id int, title text NOT NULL, reason text,
  p double precision, worth double precision, est double precision, score double precision, status text NOT NULL DEFAULT 'planned',
  result jsonb NOT NULL DEFAULT '{}', credits double precision NOT NULL DEFAULT 0, run_id int, outcome text, dedupe text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz);
CREATE INDEX IF NOT EXISTS work_items_day ON work_items(day, score DESC);
CREATE TABLE IF NOT EXISTS job_scores (
  job text PRIMARY KEY, runs int NOT NULL DEFAULT 0, credits double precision NOT NULL DEFAULT 0, wins int NOT NULL DEFAULT 0,
  p double precision, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS runs (
  id serial PRIMARY KEY, job text NOT NULL, trigger text, status text NOT NULL DEFAULT 'running', summary text,
  credits double precision NOT NULL DEFAULT 0, started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz, undone_at timestamptz);
CREATE TABLE IF NOT EXISTS run_steps (
  id serial PRIMARY KEY, run_id int NOT NULL, at timestamptz NOT NULL DEFAULT now(), text text NOT NULL, tbl text, rec_id int, made boolean NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS run_steps_run ON run_steps(run_id, id);
CREATE TABLE IF NOT EXISTS asks (
  id serial PRIMARY KEY, question text NOT NULL, context text, tbl text, rec_id int, options jsonb NOT NULL DEFAULT '[]', kind text NOT NULL DEFAULT 'note',
  payload jsonb NOT NULL DEFAULT '{}', status text NOT NULL DEFAULT 'open', answer text, run_id int, dedupe text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(), answered_at timestamptz);
CREATE TABLE IF NOT EXISTS playbooks (
  id serial PRIMARY KEY, version int NOT NULL, body jsonb NOT NULL, run_id int, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS briefs (
  id serial PRIMARY KEY, day date UNIQUE NOT NULL, body jsonb NOT NULL, sent_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS drafts (
  id serial PRIMARY KEY, kind text NOT NULL, deal_id int, company_id int, person_id int, member_id int, to_email text, subject text, body text,
  thread_id text, ext_id text, status text NOT NULL DEFAULT 'local', why text, work_item_id int, run_id int,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS jobs (
  id serial PRIMARY KEY, kind text, payload jsonb NOT NULL DEFAULT '{}', status text NOT NULL DEFAULT 'queued', note text, error text,
  created_at timestamptz NOT NULL DEFAULT now(), started_at timestamptz, heartbeat_at timestamptz, finished_at timestamptz);
CREATE UNIQUE INDEX IF NOT EXISTS jobs_open_once ON jobs(kind, md5(payload::text)) WHERE status IN ('queued', 'running');
UPDATE jobs SET status = 'queued', note = 'restarted' WHERE status = 'running' AND id <> (SELECT MIN(id) FROM jobs WHERE status = 'running');
CREATE UNIQUE INDEX IF NOT EXISTS jobs_one_running ON jobs ((1)) WHERE status = 'running';
CREATE TABLE IF NOT EXISTS tokens (
  id serial PRIMARY KEY, name text, prefix text, hash text UNIQUE NOT NULL, scope text NOT NULL DEFAULT 'write',
  created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz);
CREATE TABLE IF NOT EXISTS ledger (
  id serial PRIMARY KEY, run_id int, what text NOT NULL, credits double precision NOT NULL, ref text, floor boolean NOT NULL DEFAULT false,
  at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS ledger_at ON ledger(at);
CREATE UNIQUE INDEX IF NOT EXISTS ledger_ref ON ledger(ref) WHERE ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS audit_log (
  id serial PRIMARY KEY, actor text NOT NULL, action text NOT NULL, tbl text, rec_id int, detail jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL DEFAULT now());
-- Lookups the pages make on every click: the counts on each deal row, a record's tasks and drafts, the lists' order.
CREATE INDEX IF NOT EXISTS signals_deal ON signals(deal_id, at DESC);
CREATE INDEX IF NOT EXISTS tasks_deal ON tasks(deal_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS tasks_company ON tasks(company_id);
CREATE INDEX IF NOT EXISTS drafts_deal ON drafts(deal_id);
CREATE INDEX IF NOT EXISTS drafts_company ON drafts(company_id);
CREATE INDEX IF NOT EXISTS drafts_work ON drafts(work_item_id);
CREATE INDEX IF NOT EXISTS activities_person ON activities(person_id);
CREATE INDEX IF NOT EXISTS deals_status ON deals(status, stage_id);
CREATE INDEX IF NOT EXISTS companies_recent ON companies(last_activity_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS people_recent ON people(last_activity_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS asks_open ON asks(status);
`;

// Stage win rates are starting estimates. Win / loss learning replaces them with this company's own numbers.
export const DEFAULT_STAGES = [
  ["New", "open", 0.05], ["Talking", "open", 0.12], ["Meeting held", "open", 0.25], ["Proposal", "open", 0.45],
  ["Negotiation", "open", 0.7], ["Won", "won", 1], ["Lost", "lost", 0],
];
async function seed() {
  const n = (await impl.query(`SELECT COUNT(*)::int AS n FROM stages`)).rows[0].n;
  if (!n) for (const [i, [name, kind, wr]] of DEFAULT_STAGES.entries()) await impl.query(`INSERT INTO stages (name, pos, kind, win_rate) VALUES ($1,$2,$3,$4)`, [name, i, kind, wr]);
}

const enc = (v) => (v !== null && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v) ? JSON.stringify(v) : v);
const encCol = (v) => (v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v);
const sql$ = (sql) => { let n = 0; return sql.replace(/\?/g, () => `$${++n}`); };

export async function query(sql, ...a) { return (await connect()).query(sql$(sql), a.map(enc)); }
const queryCols = async (sql, ...a) => (await connect()).query(sql$(sql), a.map(encCol));
export const all = async (sql, ...a) => (await query(sql, ...a)).rows;
export const one = async (sql, ...a) => (await query(sql, ...a)).rows[0];
export const run = async (sql, ...a) => { const r = await query(sql, ...a); return { changes: r.rowCount ?? r.affectedRows ?? 0, rows: r.rows }; };
export const count = async (sql, ...a) => Number((await one(sql, ...a))?.n || 0);

const STAMPED = new Set(["companies", "people", "deals"]);
export async function insert(table, obj) {
  const keys = Object.keys(obj);
  const r = await queryCols(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")}) RETURNING id`, ...keys.map((k) => obj[k]));
  return r.rows[0].id;
}
export async function update(table, id, obj) {
  const keys = Object.keys(obj);
  if (!keys.length) return;
  await queryCols(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(", ")}${STAMPED.has(table) ? ", updated_at = now()" : ""} WHERE id = ?`, ...keys.map((k) => obj[k]), id);
}
export const byId = (table, id) => one(`SELECT * FROM ${table} WHERE id = ?`, Number(id));

// Read-only SQL for Ask, the API and MCP: one SELECT, in a read-only transaction, 500 rows at most.
// The query runs as the app's own database user, so the text is the gate. It is strict on purpose:
//  - no quoted names, escapes, dollar quotes or comments, so a table name can be written in one way only
//    and the word check below cannot be passed with another spelling of it;
//  - text in '...' is taken out before the checks, so a word inside a value is not a false alarm;
//  - tables that hold secrets or sign-in links are closed, and so is the system catalog;
//  - only known functions may be called, so no function can run a second query from a string.
const CLOSED = /\b(tokens|settings|connections|audit_log)\b|\bpg_|\binformation_schema\b/i;
const WRITES = /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|copy|vacuum|into|call|do|execute|prepare|listen|notify|lock|set|reset|refresh|reindex|cluster|comment|security|analyze|explain)\b/i;
const CALLS_OK = new Set(`select from where and or not in exists any all some on join as over values when then else case filter group by order having union except intersect
  distinct lateral array row limit offset between like ilike is using with partition recursive within interval cast extract
  date time timestamp timestamptz numeric decimal varchar char int integer bigint float text boolean
  count sum avg min max coalesce nullif greatest least round floor ceil ceiling abs trunc sign mod power sqrt ln log exp random
  lower upper initcap length char_length trim ltrim rtrim btrim substring substr left right position strpos replace concat concat_ws
  split_part lpad rpad repeat reverse to_char to_date to_timestamp to_number date_trunc date_part age now make_date make_interval
  string_agg array_agg json_agg jsonb_agg json_build_object jsonb_build_object json_build_array jsonb_build_array jsonb_array_elements
  jsonb_array_elements_text jsonb_array_length jsonb_object_keys jsonb_typeof to_json to_jsonb bool_and bool_or every
  row_number rank dense_rank percent_rank cume_dist ntile lag lead first_value last_value nth_value percentile_cont percentile_disc mode
  stddev stddev_pop stddev_samp variance var_pop var_samp corr generate_series unnest array_length cardinality array_to_string
  string_to_array array_position array_remove array_cat array_append regexp_replace regexp_match width_bucket grouping`.split(/\s+/).filter(Boolean));
export function safeSelect(sql) {
  const no = (m) => Object.assign(new Error(m), { code: 400 });
  const s = String(sql || "").trim().replace(/;+\s*$/, "");
  if (!/^(select|with)\b/i.test(s)) throw no("Only one SELECT statement is allowed.");
  // Text values come out first: what is inside '...' is data, so a dollar sign, a double quote or "--" is fine
  // there. Only the plain form is read as a text value. E'...', U&'...', B'...', X'...' and N'...' follow other
  // rules for what the text means (backslash escapes, Unicode escapes), so they are refused.
  let bare = "";
  for (let i = 0; i < s.length;) {
    if (s[i] !== "'") { bare += s[i++]; continue; }
    if (/[A-Za-z0-9_&]/.test(s[i - 1] || "")) throw no("Write a text value as plain '...' with a space before it (no E, U&, B, X or N in front of the quote).");
    let j = i + 1;
    for (;;) {
      const k = s.indexOf("'", j);
      if (k < 0) throw no("A text value is not closed.");
      if (s[k + 1] === "'") { j = k + 2; continue; } // '' = a quote inside the text
      j = k + 1; break;
    }
    bare += "''"; i = j;
  }
  if (/["`\\$]|--|\/\*/.test(bare)) throw no("Read-only SQL: no double quotes, backslashes, dollar signs or comments outside a text value. Write plain names (for a column name use AS deal_name).");
  if (/;/.test(bare)) throw no("One statement only.");
  if (WRITES.test(bare)) throw no("Read-only SQL only.");
  if (CLOSED.test(bare)) throw no("That table is not open to queries.");
  for (const m of bare.matchAll(/([a-z_][a-z0-9_]*)\s*\(/gi)) {
    if (CALLS_OK.has(m[1].toLowerCase())) continue;
    // A name with a column list: "WITH t(a, b) AS (...)" or "... AS t(a, b)".
    if (/\b(as|with)\s+$/i.test(bare.slice(0, m.index))) continue;
    throw no(`The function ${m[1]} is not open to queries.`);
  }
  return s;
}
export async function readOnly(sql) {
  const s = safeSelect(sql);
  await connect();
  const q = `SELECT * FROM (${s}) t LIMIT 500`;
  if (!isPool()) return (await impl.readOnly(q)).rows;
  const c = await impl.connect();
  try { await c.query("BEGIN READ ONLY"); await c.query("SET LOCAL statement_timeout = 10000"); await c.query("SET LOCAL standard_conforming_strings = on"); return (await c.query(q)).rows; }
  finally { await c.query("ROLLBACK").catch(() => {}); c.release(); }
}

// ---------- settings ----------
export const DEFAULTS = {
  company: { name: "", domain: "", pitch: "" }, // the seller: what we sell, to whom
  setup: { outcomes: false, budget: false },
  budget: { monthly_usd: 0, floor_per_rep_day: 30 }, // credits (1 credit = 1 cent); the floor is an estimate until measured
  backfill_months: 12,
  quiet_days: 7, // an open deal with no activity for this long is "stalled"
  meeting_worth: 400, // credits of value for one qualified meeting, until the outcomes say otherwise
  conn_rate: 0.1, // estimated credits for one connection tool call (the platform does not report it)
  slack_webhook: "", // incoming webhook for the morning brief (optional)
  schedule: false, // hourly capture + daily plan from cron; off until setup is done
  may_send: {}, // kinds of message the employee may send by itself (v1: drafts only)
  inbound_token: "",
};
// Open n connections now and touch them every 45 s, so a click never waits for a new connection.
export async function keepWarm(n = 10) { // = the pool size: every connection the pages use stays open
  const pool = await connect();
  if (!process.env.DATABASE_URL) return;
  // n short pings at once: each takes a free connection (opening one if the pool has fewer) and gives it back at
  // once, so a page never waits behind this, even while a long job holds a connection.
  const touch = () => Promise.all(Array.from({ length: n }, () => pool.query("SELECT pg_sleep(0.05)"))).catch((e) => console.error("keepWarm:", e.message));
  await touch();
  setInterval(touch, 45000).unref();
}
export async function settings() {
  const v = (await one(`SELECT value FROM settings WHERE key = 'main'`))?.value || {};
  return { ...DEFAULTS, ...v, company: { ...DEFAULTS.company, ...(v.company || {}) }, setup: { ...DEFAULTS.setup, ...(v.setup || {}) }, budget: { ...DEFAULTS.budget, ...(v.budget || {}) } };
}
export async function saveSettings(patch) {
  const cur = (await one(`SELECT value FROM settings WHERE key = 'main'`))?.value || {};
  const next = { ...cur, ...patch };
  await run(`INSERT INTO settings (key, value) VALUES ('main', ?::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, JSON.stringify(next));
  return settings();
}

// ---------- spend ----------
// Every credit goes through here. `floor` = capture, organize and the brief (always run). ref makes a replay free.
export async function spend({ run_id = null, what, credits, ref = null, floor = false }) {
  if (!(credits > 0)) return;
  const r = await run(`INSERT INTO ledger (run_id, what, credits, ref, floor) VALUES (?,?,?,?,?) ON CONFLICT (ref) WHERE ref IS NOT NULL DO NOTHING`, run_id, what, credits, ref, floor);
  if (r.changes && run_id) await run(`UPDATE runs SET credits = credits + ? WHERE id = ?`, credits, run_id);
}
export const spent = async (where = "TRUE", ...a) => Number((await one(`SELECT COALESCE(SUM(credits),0)::float8 AS c FROM ledger WHERE ${where}`, ...a)).c);
export const audit = (actor, action, tbl = null, rec_id = null, detail = {}) => insert("audit_log", { actor, action, tbl, rec_id, detail });
