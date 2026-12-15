// Postgres. In the cloud DATABASE_URL points at the project's database. Locally (no
// DATABASE_URL) an embedded PGlite database in ./.data is used, so the app and tests run with
// no server to install.
import pg from "pg";

let impl;
if (process.env.DATABASE_URL) {
  impl = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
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
    -- One brand = one tracked company (yours or a client's).
    CREATE TABLE IF NOT EXISTS brands (
      id           serial PRIMARY KEY,
      name         text NOT NULL,
      domain       text NOT NULL,
      aliases      text[] NOT NULL DEFAULT '{}',
      about        text NOT NULL DEFAULT '',
      facts        text NOT NULL DEFAULT '',           -- ground truth for the fact check
      competitors  jsonb NOT NULL DEFAULT '[]',         -- [{ name, domain, aliases: [] }]
      engines      text[] NOT NULL DEFAULT '{chatgpt,gemini,aimode,aio,copilot,perplexity,claude}',
      country      text NOT NULL DEFAULT 'US',
      fanout       boolean NOT NULL DEFAULT false,      -- ChatGPT query fan-out (paid add-on)
      daily        boolean NOT NULL DEFAULT true,
      gsc_schema   text, gsc_site text,
      ga4_schema   text, ga4_property text,
      created_at   timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS topics (
      id         serial PRIMARY KEY,
      brand_id   int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      name       text NOT NULL,
      UNIQUE (brand_id, name)
    );
    CREATE TABLE IF NOT EXISTS prompts (
      id         serial PRIMARY KEY,
      brand_id   int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      topic_id   int REFERENCES topics(id) ON DELETE SET NULL,
      prompt     text NOT NULL,
      persona    text NOT NULL DEFAULT '',
      intent     text NOT NULL DEFAULT '',             -- informational | commercial | comparison | problem
      source     text NOT NULL DEFAULT 'manual',       -- ai | gsc | manual
      active     boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (brand_id, prompt)
    );
    -- One row per prompt x engine x day.
    CREATE TABLE IF NOT EXISTS answers (
      id          bigserial PRIMARY KEY,
      job_id      bigint,
      brand_id    int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      prompt_id   int NOT NULL REFERENCES prompts(id) ON DELETE CASCADE,
      engine      text NOT NULL,
      day         date NOT NULL DEFAULT current_date,
      ok          boolean NOT NULL DEFAULT true,       -- false = engine gave no answer (no AI Overview, error)
      text        text NOT NULL DEFAULT '',
      sources     jsonb NOT NULL DEFAULT '[]',          -- [{ url, domain, title, position }]
      fanout      text[] NOT NULL DEFAULT '{}',
      entities    text[] NOT NULL DEFAULT '{}',
      mentions    jsonb NOT NULL DEFAULT '[]',          -- [{ key, name, position, sentiment, why }]
      others      jsonb NOT NULL DEFAULT '[]',          -- untracked brands the answer names
      me          boolean NOT NULL DEFAULT false,
      me_position int,
      me_cited    boolean NOT NULL DEFAULT false,
      sentiment   text,                                 -- positive | neutral | negative (yours)
      facts       jsonb NOT NULL DEFAULT '[]',          -- [{ claim, truth, severity }]
      error       text,
      at          timestamptz NOT NULL DEFAULT now(),
      UNIQUE (prompt_id, engine, day)
    );
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS volume int;          -- Google monthly searches (keyword prompts)
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS cpc double precision;
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS kd int;
    -- Branded prompts name you ("Graphed pricing"): kept for sentiment + fact check, left out of
    -- visibility and share of voice (they would name you by definition).
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS branded boolean NOT NULL DEFAULT false;
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS funnel text NOT NULL DEFAULT '';   -- top | middle | bottom
    -- Schedules (Nov 2026). Recurring runs are opt-in: a new brand starts with schedule 'off'.
    --   daily  = every active prompt every day     weekly = every prompt on one weekday (0 = Sunday)
    --   rotate = 1/7 of the prompts each day, so each prompt runs once a week and the charts move daily
    -- daily_cap = credits a scheduled or agent-started run may spend for this brand per UTC day (0 = no limit).
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS schedule text;
    UPDATE brands SET schedule = CASE WHEN daily THEN 'daily' ELSE 'off' END WHERE schedule IS NULL;
    ALTER TABLE brands ALTER COLUMN schedule SET DEFAULT 'off';
    ALTER TABLE brands ALTER COLUMN schedule SET NOT NULL;
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS weekday int NOT NULL DEFAULT 1;
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS daily_cap int NOT NULL DEFAULT 200;
    ALTER TABLE brands ALTER COLUMN daily SET DEFAULT false;
    -- Claude (API answers with web search) costs ~1.6 credits each: off for new brands.
    ALTER TABLE brands ALTER COLUMN engines SET DEFAULT '{chatgpt,aio,aimode,gemini,copilot,perplexity}';
    -- Bearer tokens for the MCP endpoint (/mcp). Only the hash is stored.
    CREATE TABLE IF NOT EXISTS api_tokens (
      id           serial PRIMARY KEY,
      name         text NOT NULL,
      prefix       text NOT NULL,
      hash         text NOT NULL UNIQUE,
      created_at   timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS answers_brand_day ON answers(brand_id, day DESC);
    -- Every cloro batch the worker started. A restarted job waits on these runs again instead of
    -- submitting the same tasks twice.
    CREATE TABLE IF NOT EXISTS batches (
      id         bigserial PRIMARY KEY,
      job_id     bigint NOT NULL,
      run_id     text NOT NULL,
      items      jsonb NOT NULL,                       -- [{ prompt_id, engine }] in submit order
      tasks      int NOT NULL,
      status     text NOT NULL DEFAULT 'started',      -- started | done | failed
      created_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS batches_job ON batches(job_id, status);
    CREATE TABLE IF NOT EXISTS briefs (
      id         serial PRIMARY KEY,
      brand_id   int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      prompt_id  int REFERENCES prompts(id) ON DELETE CASCADE,
      title      text NOT NULL,
      body       text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS lookups (
      key        text PRIMARY KEY,
      tool       text NOT NULL,
      input      jsonb NOT NULL,
      result     jsonb,
      credits    double precision NOT NULL DEFAULT 0,
      fetched_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS credit_log (
      id         bigserial PRIMARY KEY,
      brand_id   int,
      job_id     bigint,
      tool       text NOT NULL,
      credits    double precision NOT NULL,
      at         timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS credit_log_at ON credit_log(at);
    CREATE TABLE IF NOT EXISTS jobs (
      id           bigserial PRIMARY KEY,
      brand_id     int REFERENCES brands(id) ON DELETE CASCADE,
      kind         text NOT NULL,
      title        text NOT NULL DEFAULT '',
      input        jsonb NOT NULL DEFAULT '{}',
      status       text NOT NULL DEFAULT 'queued',     -- queued | running | done | error
      progress     text NOT NULL DEFAULT '',
      result       jsonb,
      error        text,
      credits      double precision NOT NULL DEFAULT 0,
      created_at   timestamptz NOT NULL DEFAULT now(),
      started_at   timestamptz,
      finished_at  timestamptz,
      heartbeat_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status) WHERE status IN ('queued', 'running');
  `);
  await migrateGeo();
}

// The full AI-search playbook (Nov 29 2026): prompt dimensions, recommendations, site + crawler checks,
// bot logs, third-party profiles, outreach, claim traces, coding-agent tests and the action plan.
async function migrateGeo() {
  await pool.query(`
    -- Prompt dimensions. country '' = the brand's country. The same text may run in several countries.
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT '';
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS budget text NOT NULL DEFAULT '';
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS use_case text NOT NULL DEFAULT '';
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS lang text NOT NULL DEFAULT '';        -- plain | jargon
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS qtype text NOT NULL DEFAULT '';       -- best | vs | alternatives | pricing | howto | problem | other
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT '';    -- '' buyers | dev (coding-agent prompts)
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS variant_of int REFERENCES prompts(id) ON DELETE SET NULL;
    ALTER TABLE prompts ADD COLUMN IF NOT EXISTS quote text NOT NULL DEFAULT '';       -- the call / ticket / thread line it came from
    ALTER TABLE prompts DROP CONSTRAINT IF EXISTS prompts_brand_id_prompt_key;
    CREATE UNIQUE INDEX IF NOT EXISTS prompts_uniq ON prompts(brand_id, prompt, country);

    -- Mentioned is not recommended. recs = every brand the answer actually recommends (tracked or not).
    ALTER TABLE answers ADD COLUMN IF NOT EXISTS me_rec boolean;                       -- null = read before Nov 29 2026
    ALTER TABLE answers ADD COLUMN IF NOT EXISTS me_top boolean;                       -- you are the first pick
    ALTER TABLE answers ADD COLUMN IF NOT EXISTS recs jsonb NOT NULL DEFAULT '[]';
    ALTER TABLE answers ADD COLUMN IF NOT EXISTS confused text;                        -- the answer mixes you up with another company
    ALTER TABLE answers ADD COLUMN IF NOT EXISTS code jsonb NOT NULL DEFAULT '[]';     -- coding agents: [{ pkg, registry, version, issue }]
    ALTER TABLE answers ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT '';
    ALTER TABLE answers ADD COLUMN IF NOT EXISTS model text NOT NULL DEFAULT '';           -- the model that answered (API id, or cloro's)

    -- Devtool settings: { packages: [{ registry, name, latest }], docs_url, deprecated: [{ pattern, fix }], auto_test }
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS devtool jsonb NOT NULL DEFAULT '{}';
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS ingest_token text;
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS countries text[] NOT NULL DEFAULT '{}';
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS consistency jsonb;
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS site_weekly boolean NOT NULL DEFAULT false;
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS site_rendered boolean NOT NULL DEFAULT false;  -- weekly check also reads rendered pages (paid)                    -- descriptions across profiles

    -- Site checks: one row per check run (robots, crawlers, nojs, llms, index, cited, pricing, docs).
    CREATE TABLE IF NOT EXISTS site_checks (
      id        bigserial PRIMARY KEY,
      brand_id  int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      job_id    bigint,
      data      jsonb NOT NULL,
      issues    jsonb NOT NULL DEFAULT '[]',
      at        timestamptz NOT NULL DEFAULT now()
    );
    -- Bot hits from uploaded or shipped server logs, rolled up per day x bot x path x status.
    CREATE TABLE IF NOT EXISTS bot_hits (
      brand_id  int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      day       date NOT NULL,
      bot       text NOT NULL,
      path      text NOT NULL,
      status    int NOT NULL DEFAULT 0,
      hits      int NOT NULL DEFAULT 0,
      PRIMARY KEY (brand_id, day, bot, path, status)
    );
    -- Third-party profiles (G2, Capterra, GitHub, Crunchbase, LinkedIn, Wikipedia, ...).
    CREATE TABLE IF NOT EXISTS profiles (
      id          serial PRIMARY KEY,
      brand_id    int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      site        text NOT NULL,
      url         text NOT NULL,
      description text NOT NULL DEFAULT '',
      issues      jsonb NOT NULL DEFAULT '[]',          -- [{ field, says, truth, severity }]
      other_company text,                               -- the page is about a different company
      checked_at  timestamptz,
      UNIQUE (brand_id, url)
    );
    ALTER TABLE profiles ADD COLUMN IF NOT EXISTS read_error text;   -- the last refresh failed (the last good read is kept)
    ALTER TABLE profiles ADD COLUMN IF NOT EXISTS failed_at timestamptz;
    -- People to contact: list-article authors, sites to correct, threads to answer.
    CREATE TABLE IF NOT EXISTS outreach (
      id          serial PRIMARY KEY,
      brand_id    int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      kind        text NOT NULL,                        -- listicle | correction | thread | profile
      url         text NOT NULL,
      domain      text NOT NULL DEFAULT '',
      title       text NOT NULL DEFAULT '',
      why         text NOT NULL DEFAULT '',
      author      text NOT NULL DEFAULT '',
      author_url  text NOT NULL DEFAULT '',
      email       text NOT NULL DEFAULT '',
      email_status text NOT NULL DEFAULT '',
      draft       text NOT NULL DEFAULT '',
      status      text NOT NULL DEFAULT 'new',          -- new | drafted | sent | replied | won | lost
      answers     int NOT NULL DEFAULT 0,
      prompt_ids  int[] NOT NULL DEFAULT '{}',
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now(),
      UNIQUE (brand_id, kind, url)
    );
    -- A wrong claim traced back to the page an engine took it from.
    CREATE TABLE IF NOT EXISTS claim_traces (
      id          bigserial PRIMARY KEY,
      brand_id    int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      answer_id   bigint REFERENCES answers(id) ON DELETE CASCADE,
      claim       text NOT NULL,
      truth       text NOT NULL DEFAULT '',
      url         text NOT NULL,
      verdict     text NOT NULL,                        -- states | supports | silent | unreadable
      quote       text NOT NULL DEFAULT '',
      at          timestamptz NOT NULL DEFAULT now(),
      UNIQUE (answer_id, claim, url)
    );
    -- Why AI trusts their page over yours: one row per comparison.
    CREATE TABLE IF NOT EXISTS page_compares (
      id          serial PRIMARY KEY,
      brand_id    int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      prompt_id   int REFERENCES prompts(id) ON DELETE CASCADE,
      their_url   text NOT NULL,
      your_url    text,
      signals     jsonb NOT NULL DEFAULT '{}',
      body        text NOT NULL DEFAULT '',
      created_at  timestamptz NOT NULL DEFAULT now()
    );
    -- Coding agents: one task (install the SDK, call the API) run by Claude Code in a sandbox.
    CREATE TABLE IF NOT EXISTS agent_tests (
      id          serial PRIMARY KEY,
      brand_id    int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      title       text NOT NULL,
      task        text NOT NULL,                        -- what the agent is asked to do
      check_cmd   text NOT NULL DEFAULT '',             -- shell command; exit 0 = pass
      docs_only   boolean NOT NULL DEFAULT true,        -- only the docs site may be read
      active      boolean NOT NULL DEFAULT true,
      created_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS agent_runs (
      id          bigserial PRIMARY KEY,
      test_id     int NOT NULL REFERENCES agent_tests(id) ON DELETE CASCADE,
      brand_id    int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      job_id      bigint,
      model       text NOT NULL,
      version     text NOT NULL DEFAULT '',             -- package version under test
      status      text NOT NULL DEFAULT 'running',      -- running | pass | fail | error
      turns       int, seconds int,
      steps       jsonb NOT NULL DEFAULT '[]',          -- [{ tool, text, error }]
      fetched     text[] NOT NULL DEFAULT '{}',         -- URLs the agent read
      stuck       text NOT NULL DEFAULT '',             -- where it failed, in plain words
      check_out   text NOT NULL DEFAULT '',
      answer      text NOT NULL DEFAULT '',
      credits     double precision NOT NULL DEFAULT 0,
      sandbox_id  text,
      at          timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz
    );
    -- Action plan: every finding becomes a task with an impact score; a task gets a draft fix,
    -- review, ship, then a recheck of the same prompts.
    CREATE TABLE IF NOT EXISTS tasks (
      id          serial PRIMARY KEY,
      brand_id    int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      key         text NOT NULL,                        -- dedupe: kind + target
      kind        text NOT NULL,                        -- page | compare | update | correction | outreach | thread | crawler | nojs | index | dead_url | pricing | docs | profile | confusion | sdk | open_question
      area        text NOT NULL DEFAULT '',             -- content | offsite | technical | facts | devtool
      title       text NOT NULL,
      detail      text NOT NULL DEFAULT '',
      impact      int NOT NULL DEFAULT 0,               -- 0-100
      effort      text NOT NULL DEFAULT 'medium',       -- small | medium | large
      prompt_ids  int[] NOT NULL DEFAULT '{}',
      url         text NOT NULL DEFAULT '',
      status      text NOT NULL DEFAULT 'open',         -- open | drafted | approved | shipped | done | dismissed
      draft       text NOT NULL DEFAULT '',
      shipped_url text NOT NULL DEFAULT '',
      baseline    jsonb,                                -- the prompts' numbers when it shipped
      after       jsonb,                                -- the numbers after the recheck
      seen_at     timestamptz NOT NULL DEFAULT now(),
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now(),
      UNIQUE (brand_id, key)
    );
    CREATE INDEX IF NOT EXISTS tasks_brand ON tasks(brand_id, status, impact DESC);

    -- Nov 30 2026: threads read, sending, publishing, alerts, conversions, value at stake.
    ALTER TABLE outreach ADD COLUMN IF NOT EXISTS thread jsonb;                 -- what the Reddit / YouTube thread says
    ALTER TABLE outreach ADD COLUMN IF NOT EXISTS sent jsonb;                   -- { via, at, campaign, replies }
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS value_usd double precision;      -- est. revenue a month the gap costs
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS published jsonb;                 -- { via, url, at }
    -- deal_value: what one customer is worth (USD); publish: { webhook, github: { repo, branch, dir } };
    -- alerts: { slack, webhook, rerun }; agent_env: names of project secrets the agent sandbox gets.
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS deal_value double precision;
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS conv_rate double precision;         -- AI visitor → customer (default 2%)
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS publish jsonb NOT NULL DEFAULT '{}';
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS alerts jsonb NOT NULL DEFAULT '{}';
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS agent_env text[] NOT NULL DEFAULT '{}';
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS watch jsonb NOT NULL DEFAULT '{}';
    -- The browser tracking key: public by design (it sits in the site snippet), so it can only add conversions,
    -- never server logs (those use ingest_token, which stays private).
    ALTER TABLE brands ADD COLUMN IF NOT EXISTS track_token text;
    -- The exact address Million Verifier checked; a send needs email = email_verified and status ok.
    ALTER TABLE outreach ADD COLUMN IF NOT EXISTS email_verified text NOT NULL DEFAULT '';
    ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS dir text;                     -- the run folder in the sandbox (to resume)   -- competitor page hashes, last models
    -- Signups / demos / purchases with the AI assistant that sent them (site snippet or server webhook).
    CREATE TABLE IF NOT EXISTS conversions (
      id        bigserial PRIMARY KEY,
      brand_id  int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      at        timestamptz NOT NULL DEFAULT now(),
      kind      text NOT NULL,                       -- signup | demo | purchase | lead | other
      source    text NOT NULL DEFAULT '',            -- chatgpt | perplexity | gemini | claude | copilot | … | '' (not AI)
      referrer  text NOT NULL DEFAULT '',
      landing   text NOT NULL DEFAULT '',
      value     double precision,
      ref       text                                 -- your own id for the event (deduped)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS conversions_ref ON conversions(brand_id, ref) WHERE ref IS NOT NULL;
    CREATE INDEX IF NOT EXISTS conversions_brand ON conversions(brand_id, at DESC);
    -- Everything worth telling someone: engine model changed, visibility moved, new brand, competitor page changed.
    CREATE TABLE IF NOT EXISTS alerts (
      id        bigserial PRIMARY KEY,
      brand_id  int NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      kind      text NOT NULL,                       -- model | engine | prompts | brand | competitor_page | sov
      title     text NOT NULL,
      detail    text NOT NULL DEFAULT '',
      key       text NOT NULL,
      at        timestamptz NOT NULL DEFAULT now(),
      sent_at   timestamptz,
      rerun_job bigint,
      UNIQUE (brand_id, key)
    );
  `);
}
