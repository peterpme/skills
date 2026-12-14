// Postgres. Cloud: DATABASE_URL = the project's database. Local (no DATABASE_URL): embedded PGlite
// in ./.data/pglite, tests use PGLITE_DIR=memory. Same pattern as the Plays app.
// SQL here uses `?` placeholders; they become $1, $2… below.
import pg from "pg";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.TAM_DATA || path.join(here, "..", ".data");

let impl;
async function connect() {
  if (impl) return impl;
  if (process.env.DATABASE_URL) {
    impl = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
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
      end: () => db.close(),
    };
  }
  await impl.query(SCHEMA);
  return impl;
}
export const open = connect;
export const close = async () => { if (impl) await impl.end(); impl = null; };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS workspaces (
  id serial PRIMARY KEY, slug text UNIQUE NOT NULL, name text, website text,
  icp jsonb NOT NULL DEFAULT '{}', settings jsonb NOT NULL DEFAULT '{}', inbound_token text,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS segments (
  id serial PRIMARY KEY, ws_id int NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text, source text NOT NULL, inputs jsonb NOT NULL DEFAULT '{}', status text NOT NULL DEFAULT 'new',
  found int NOT NULL DEFAULT 0, last_run timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS accounts (
  id serial PRIMARY KEY, ws_id int NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  domain text NOT NULL, name text, company jsonb NOT NULL DEFAULT '{}', segments jsonb NOT NULL DEFAULT '[]',
  apollo_id text, status text NOT NULL DEFAULT 'NEW', tech jsonb NOT NULL DEFAULT '[]',
  fit int, fit_llm int, fit_llm_reason text, fit_reasons jsonb NOT NULL DEFAULT '[]', tier text,
  heat int NOT NULL DEFAULT 0, heat_label text NOT NULL DEFAULT 'Cold', heat_reasons jsonb NOT NULL DEFAULT '[]',
  priority int NOT NULL DEFAULT 0, rank int, prev_rank int, lat double precision, lng double precision,
  enriched_at timestamptz, signals_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ws_id, domain));
CREATE INDEX IF NOT EXISTS accounts_rank ON accounts(ws_id, priority DESC);
CREATE TABLE IF NOT EXISTS signals (
  id serial PRIMARY KEY, ws_id int NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  account_id int NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type text NOT NULL, point text NOT NULL, url text, occurred_at timestamptz NOT NULL DEFAULT now(),
  dedupe text NOT NULL, data jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ws_id, dedupe));
CREATE INDEX IF NOT EXISTS signals_account ON signals(account_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS signals_ws ON signals(ws_id, occurred_at DESC);
CREATE TABLE IF NOT EXISTS contacts (
  id serial PRIMARY KEY, ws_id int NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  account_id int NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name text, title text, email text, email_status text, linkedin text, source text, ukey text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (account_id, ukey));
CREATE TABLE IF NOT EXISTS geo (place text PRIMARY KEY, lat double precision, lng double precision);
CREATE TABLE IF NOT EXISTS api_keys (
  id serial PRIMARY KEY, name text NOT NULL, hash text UNIQUE NOT NULL, hint text,
  created_at timestamptz NOT NULL DEFAULT now(), last_used timestamptz, revoked_at timestamptz);
CREATE TABLE IF NOT EXISTS ledger (
  id bigserial PRIMARY KEY, ws_id int, job_id int, what text, credits double precision, at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS ledger_ws ON ledger(ws_id, at);
CREATE INDEX IF NOT EXISTS ledger_job ON ledger(job_id);
CREATE TABLE IF NOT EXISTS jobs (
  id serial PRIMARY KEY, ws_id int, kind text, payload jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued', note text, error text, credits double precision NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), started_at timestamptz, heartbeat_at timestamptz, finished_at timestamptz);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status) WHERE status IN ('queued', 'running');
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS last_touched_at timestamptz;
CREATE TABLE IF NOT EXISTS offers (
  id serial PRIMARY KEY, ws_id int NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL, line text NOT NULL, status text NOT NULL DEFAULT 'testing',
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS drafts (
  id serial PRIMARY KEY, ws_id int NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  account_id int NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, contact_id int REFERENCES contacts(id) ON DELETE SET NULL,
  day date NOT NULL, pos int, motion text, why text, summary text, sources jsonb NOT NULL DEFAULT '[]', warm jsonb NOT NULL DEFAULT '[]',
  intro text, subject text, body text, offer_id int REFERENCES offers(id) ON DELETE SET NULL, status text NOT NULL DEFAULT 'draft',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE (ws_id, account_id, day));
CREATE INDEX IF NOT EXISTS drafts_ws ON drafts(ws_id, status, day);
CREATE TABLE IF NOT EXISTS touches (
  id bigserial PRIMARY KEY, ws_id int NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  account_id int REFERENCES accounts(id) ON DELETE CASCADE, contact_id int REFERENCES contacts(id) ON DELETE SET NULL,
  draft_id int REFERENCES drafts(id) ON DELETE SET NULL, offer_id int REFERENCES offers(id) ON DELETE SET NULL,
  email text, channel text NOT NULL DEFAULT 'email', outcome text NOT NULL, note text, ext_id text, at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS touches_ws ON touches(ws_id, at);
CREATE INDEX IF NOT EXISTS touches_offer ON touches(offer_id);
CREATE UNIQUE INDEX IF NOT EXISTS touches_ext ON touches(ws_id, ext_id) WHERE ext_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS connections (
  id serial PRIMARY KEY, ws_id int NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  owner text NOT NULL, name text, title text, company text, email text, linkedin text, connected_on text, ukey text NOT NULL,
  account_id int REFERENCES accounts(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (ws_id, owner, ukey));
CREATE INDEX IF NOT EXISTS connections_account ON connections(account_id);
`;

// Query params: plain objects → JSON (jsonb); arrays stay arrays (for ANY(?::text[])).
// insert/update write columns, where every object or array column is jsonb → JSON.
const enc = (v) => (v !== null && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v) ? JSON.stringify(v) : v);
const encCol = (v) => (v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v);
const sql$ = (sql) => { let n = 0; return sql.replace(/\?/g, () => `$${++n}`); };

export async function query(sql, ...a) { return (await connect()).query(sql$(sql), a.map(enc)); }
const queryCols = async (sql, ...a) => (await connect()).query(sql$(sql), a.map(encCol));
export const all = async (sql, ...a) => (await query(sql, ...a)).rows;
export const one = async (sql, ...a) => (await query(sql, ...a)).rows[0];
export const run = async (sql, ...a) => { const r = await query(sql, ...a); return { changes: r.rowCount ?? r.affectedRows ?? 0, rows: r.rows }; };
export const count = async (sql, ...a) => Number((await one(sql, ...a))?.n || 0);

export async function insert(table, obj) {
  const keys = Object.keys(obj);
  const r = await queryCols(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")}) RETURNING id`, ...keys.map((k) => obj[k]));
  return r.rows[0].id;
}
export async function update(table, id, obj) {
  const keys = Object.keys(obj);
  if (!keys.length) return;
  const extra = table === "accounts" || table === "drafts" ? ", updated_at = now()" : "";
  await queryCols(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(", ")}${extra} WHERE id = ?`, ...keys.map((k) => obj[k]), id);
}

export const workspace = (slugOrId) => one(`SELECT * FROM workspaces WHERE slug = ? OR id = ?`, String(slugOrId), Number(slugOrId) || -1);
export const account = (id) => one(`SELECT * FROM accounts WHERE id = ?`, Number(id));

// Spend is written per call, so the UI shows a live total and budget stops are exact.
// jobSpend: live in-process total per job, so budget guards stop at once (not after a DB poll).
export const jobSpend = new Map();
export async function spend({ ws_id, job_id = null, what, credits }) {
  if (!credits) return;
  if (job_id) jobSpend.set(job_id, (jobSpend.get(job_id) || 0) + credits);
  await insert("ledger", { ws_id, job_id, what, credits });
}
export const spent = async (where, ...a) => Number((await one(`SELECT COALESCE(SUM(credits),0)::float8 AS c FROM ledger WHERE ${where}`, ...a)).c);

// Upsert one account by domain. New fields merge into company; segments are a set.
export async function upsertAccount(ws_id, a, segment_id = null) {
  const prev = await one(`SELECT * FROM accounts WHERE ws_id = ? AND domain = ?`, ws_id, a.domain);
  if (!prev) {
    const id = await insert("accounts", {
      ws_id, domain: a.domain, name: a.name || a.domain, company: clean(a.company || {}),
      segments: segment_id ? [segment_id] : [], apollo_id: a.apollo_id || null, tech: a.tech || [],
    });
    return { id, created: true };
  }
  const segs = new Set(prev.segments || []);
  if (segment_id) segs.add(segment_id);
  await update("accounts", prev.id, {
    name: prev.name && prev.name !== prev.domain ? prev.name : a.name || prev.name,
    company: { ...clean(a.company || {}), ...clean(prev.company || {}), ...clean(a.companyOverride || {}) },
    segments: [...segs], apollo_id: prev.apollo_id || a.apollo_id || null,
  });
  return { id: prev.id, created: false };
}
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length)));

// Insert a signal once (dedupe key). Returns true when it is new.
export async function addSignal({ ws_id, account_id, type, point, url = null, occurred_at = new Date(), dedupe, data = {} }) {
  const r = await run(`INSERT INTO signals (ws_id, account_id, type, point, url, occurred_at, dedupe, data) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (ws_id, dedupe) DO NOTHING`,
    ws_id, account_id, type, String(point).slice(0, 500), url, new Date(occurred_at), dedupe, data);
  return r.changes === 1;
}

// Read-only API keys: only a SHA-256 hash is stored; the key is shown once.
export const hashKey = (k) => crypto.createHash("sha256").update(String(k)).digest("hex");
export async function createKey(name) {
  const key = `tam_${crypto.randomBytes(24).toString("base64url")}`;
  await insert("api_keys", { name: String(name || "team").slice(0, 80), hash: hashKey(key), hint: key.slice(-4) });
  return key;
}
export async function checkKey(key) {
  if (!key) return null;
  const k = await one(`SELECT * FROM api_keys WHERE hash = ? AND revoked_at IS NULL`, hashKey(key));
  if (k) run(`UPDATE api_keys SET last_used = now() WHERE id = ?`, k.id).catch(() => {});
  return k || null;
}
