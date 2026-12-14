// Postgres. In the cloud DATABASE_URL points at the project's database. Locally (no DATABASE_URL) an
// embedded PGlite database in ./.data is used, so the app runs with no server to install.
import pg from "pg";

let impl;
if (process.env.DATABASE_URL) {
  impl = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 6 });
} else {
  const { PGlite } = await import("@electric-sql/pglite");
  const dir = process.env.PGLITE_DIR || "./.data/pglite";
  if (dir !== "memory") (await import("node:fs")).mkdirSync(dir, { recursive: true });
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

export const pool = impl;
export const q = async (sql, params) => (await pool.query(sql, params)).rows;
export const one = async (sql, params) => (await pool.query(sql, params)).rows[0] || null;

export async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ads (
      id          serial PRIMARY KEY,
      title       text NOT NULL DEFAULT 'Untitled ad',
      mode        text NOT NULL DEFAULT 'generate',      -- generate | split | blank
      prompt      text NOT NULL DEFAULT '',
      refs        jsonb NOT NULL DEFAULT '[]',           -- storage keys of the reference images
      source_key  text,                                  -- split: the uploaded flat ad
      aspect      text NOT NULL DEFAULT '1:1',           -- 1:1 | 4:5 | 9:16
      model       text NOT NULL DEFAULT 'nano-banana-2',
      status      text NOT NULL DEFAULT 'queued',        -- queued | running | done | error
      stage       text,
      error       text,
      original_key text,                                 -- what "Compare original" shows
      thumb_key   text,
      doc         jsonb,                                 -- the layered ad (see public/app.js)
      plan        jsonb,                                 -- what the LLM planned / read
      credits     real NOT NULL DEFAULT 0,
      heartbeat_at timestamptz,
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS ads_status ON ads(status);
  `);
}

// One statement in a READ ONLY transaction that is always rolled back: the CLI's `sql` command. A write
// (also one hidden in a WITH, or after a semicolon) fails instead of running.
export async function readOnly(sql) {
  sql = String(sql || "").trim().replace(/;\s*$/, "");
  if (!sql || sql.includes(";")) throw new Error("one statement only");
  if (process.env.DATABASE_URL) {
    const c = await impl.connect();
    try { await c.query("BEGIN READ ONLY"); return (await c.query({ text: sql, queryMode: "extended" })).rows; }
    finally { await c.query("ROLLBACK").catch(() => {}); c.release(); }
  }
  await impl.query("BEGIN READ ONLY");
  try { return (await impl.query(sql)).rows; } finally { await impl.query("ROLLBACK").catch(() => {}); }
}
