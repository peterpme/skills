// Postgres (Graphed project database) or PGlite locally when DATABASE_URL is not set.
// db({ memory: true }) gives a throwaway in-memory database (offline tests: never touches
// DATABASE_URL or .data/).
import fs from "node:fs";

let impl;

export async function db(opts = {}) {
  if (opts.memory) return memoryDb();
  if (impl) return impl;
  if (process.env.DATABASE_URL) {
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 6 });
    impl = {
      q: (sql, params) => pool.query(sql, params),
      // session-level advisory lock on one pooled client
      async withLock(key, fn) {
        const c = await pool.connect();
        try {
          const { rows } = await c.query("select pg_try_advisory_lock($1) as ok", [key]);
          if (!rows[0].ok) return undefined;
          try {
            return await fn();
          } finally {
            await c.query("select pg_advisory_unlock($1)", [key]);
          }
        } finally {
          c.release();
        }
      },
    };
  } else {
    fs.mkdirSync(".data", { recursive: true });
    impl = await lite(".data/pglite");
  }
  await migrate(impl);
  return impl;
}

async function lite(dir) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = dir ? new PGlite(dir) : new PGlite();
  let chain = Promise.resolve();
  const held = new Set();
  return {
    // one query at a time; a failed query must not block the ones after it
    q: (sql, params) => {
      const run = chain.then(() => pg.query(sql, params));
      chain = run.catch(() => {});
      return run;
    },
    async withLock(key, fn) {
      if (held.has(key)) return undefined;
      held.add(key);
      try {
        return await fn();
      } finally {
        held.delete(key);
      }
    },
  };
}

async function memoryDb() {
  const d = await lite(null);
  await migrate(d);
  return d;
}

async function migrate(d) {
  await d.q(`create table if not exists runs (
    id text primary key,
    token text not null,
    channel text,
    channel_type text,
    thread_ts text,
    msg_ts text,
    thread_key text not null,
    user_id text,
    user_name text,
    prompt text not null,
    files jsonb not null default '[]',
    status text not null default 'queued',
    status_ts text,
    sandbox_id text,
    steps jsonb not null default '[]',
    step_count int not null default 0,
    result text,
    error text,
    out_files jsonb not null default '[]',
    llm jsonb,
    cancel boolean not null default false,
    created_at timestamptz not null default now(),
    started_at timestamptz,
    heartbeat_at timestamptz,
    finished_at timestamptz
  )`);
  await d.q(`create unique index if not exists runs_msg on runs (channel, msg_ts) where msg_ts is not null`);
  await d.q(`create index if not exists runs_status on runs (status, created_at)`);
  await d.q(`create table if not exists threads (
    key text primary key,
    channel text,
    thread_ts text,
    session_id text,
    workspace_bytes bigint not null default 0,
    files jsonb not null default '[]',
    runs int not null default 0,
    updated_at timestamptz not null default now()
  )`);
  await d.q(`create table if not exists sandboxes (
    id text primary key,
    created_at timestamptz not null default now(),
    last_used_at timestamptz not null default now(),
    stopped_at timestamptz,
    note text
  )`);
  // credits: what the run cost (LLM + its share of sandbox time), set when it ends
  await d.q(`alter table runs add column if not exists credits numeric`);
  await d.q(`alter table sandboxes add column if not exists billed_credits numeric not null default 0`);
  // which image the sandbox was made from (null = made before this was recorded)
  await d.q(`alter table sandboxes add column if not exists image_key text`);
  // key/value settings changed from the CLI (site, name, allow list)
  await d.q(`create table if not exists settings (key text primary key, value text not null, updated_at timestamptz not null default now())`);
  // credits Graphed billed for a tool call this app made (modal:sandbox)
  await d.q(`create table if not exists spend (
    id serial primary key,
    at timestamptz not null default now(),
    kind text not null,
    sandbox_id text,
    credits numeric not null,
    note text
  )`);
  await d.q(`create index if not exists spend_at on spend (at)`);
  // LLM cost is stored with the time it was spent (kind 'llm', one row per report from the worker),
  // so a day's total holds what was spent that day whenever the run was queued
  await d.q(`alter table spend add column if not exists run_id text`);
  await d.q(
    `insert into spend (kind, run_id, credits, at)
     select 'llm', r.id, (r.llm->>'cost')::numeric * 100, coalesce(r.finished_at, r.heartbeat_at, r.created_at)
       from (select * from runs where jsonb_typeof(llm->'cost') = 'number') r
      where (r.llm->>'cost')::numeric > 0
        and not exists (select 1 from spend s where s.kind = 'llm' and s.run_id = r.id)`,
  );
  // the storage keys of the thread's last finished run (null = the older threads/<thread>/ keys)
  // the worker's final report, kept until the run's end is fully saved (so the end can be resumed)
  await d.q(`alter table runs add column if not exists ui jsonb`); // the card the run answered with, if any
  await d.q(`alter table runs add column if not exists done_body jsonb`);
  await d.q(`alter table runs add column if not exists done_stage text`);
  await d.q(`alter table runs add column if not exists done_tries int not null default 0`);
  await d.q(`alter table threads add column if not exists workspace_key text`);
  await d.q(`alter table threads add column if not exists session_key text`);
  // Slack tokens pasted on the setup page (used when the project secrets are not set). One row.
  await d.q(`create table if not exists slack_tokens (
    id int primary key default 1 check (id = 1),
    bot_token text,
    app_token text,
    team text,
    team_id text,
    app_id text,
    updated_at timestamptz not null default now()
  )`);
  await d.q(`create table if not exists slack_events (id text primary key, at timestamptz not null default now())`);
  await d.q(`create table if not exists brain_log (
    id serial primary key,
    run_id text,
    changed jsonb not null,
    at timestamptz not null default now()
  )`);
}
