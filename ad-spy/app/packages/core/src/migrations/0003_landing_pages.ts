import { sql, type Kysely } from "kysely";

// Landing pages: one row per (brand, normalized destination URL) that competitor ads send
// traffic to. Each page gets a full-page screenshot (project storage), its text, and a Gemini
// read of what the page looks like and how it sells. lp_reports holds the market-level
// takeaways written across every analyzed page. Idempotent, like 0001.
const STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS landing_pages (
      id              serial PRIMARY KEY,
      brand_id        int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      url             text NOT NULL,              -- normalized: no tracking params, no fragment
      domain          text,
      path            text,
      status          text NOT NULL DEFAULT 'queued', -- queued | running | done | error
      error           text,
      final_url       text,                       -- after redirects
      title           text,
      screenshot_key  text,                       -- full-page PNG in project storage
      shot_width      int,
      shot_height     int,
      markdown        text,                       -- page text (serper scrape)
      analysis        jsonb,                      -- full Gemini JSON
      page_type       text,
      headline        text,
      subheadline     text,
      primary_cta     text,
      offer           text,
      has_form        boolean,
      length          text,                       -- short | medium | long
      score           int,                        -- 0-100 conversion readiness
      message_match   int,                        -- 0-100 ad promise → page
      summary         text,
      credits         double precision NOT NULL DEFAULT 0,
      heartbeat_at    timestamptz,
      analyzed_at     timestamptz,
      created_at      timestamptz NOT NULL DEFAULT now(),
      UNIQUE (brand_id, url)
    )`,
  `CREATE INDEX IF NOT EXISTS landing_pages_queue ON landing_pages(status) WHERE status IN ('queued', 'running')`,
  `ALTER TABLE ads ADD COLUMN IF NOT EXISTS landing_page_id int REFERENCES landing_pages(id) ON DELETE SET NULL`,
  `CREATE INDEX IF NOT EXISTS ads_landing_page ON ads(landing_page_id)`,
  `CREATE TABLE IF NOT EXISTS lp_reports (
      id          serial PRIMARY KEY,
      status      text NOT NULL DEFAULT 'running', -- running | done | error
      pages       int NOT NULL DEFAULT 0,
      content     jsonb,
      error       text,
      credits     double precision NOT NULL DEFAULT 0,
      created_at  timestamptz NOT NULL DEFAULT now()
    )`,
];

export async function ensureLandingSchema(db: Kysely<any>): Promise<void> {
  for (const text of STATEMENTS) await sql.raw(text).execute(db);
}

export async function up(db: Kysely<any>): Promise<void> {
  await ensureLandingSchema(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql.raw("ALTER TABLE ads DROP COLUMN IF EXISTS landing_page_id").execute(db);
  for (const t of ["lp_reports", "landing_pages"]) await sql.raw(`DROP TABLE IF EXISTS ${t} CASCADE`).execute(db);
}
