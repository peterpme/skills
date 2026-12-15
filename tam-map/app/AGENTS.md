# TAM Map: reference for agents

Monaco-style TAM + signals app on Graphed Cloud. One Node process (`server.mjs`) serves the UI, the JSON API,
the read-only team API and the inbound webhook, and runs the job worker. Postgres holds everything. The cron job
(`cron.mjs daily`) only queues work; the worker runs it.

## Model

- **Workspace** = one company you sell for (website, ICP, settings). Setup reads the website (Exa) and writes the
  ICP, hiring roles, tools to watch, 2-3 custom yes/no signals and 3-5 proposed segments (one Sonnet call, ≈ 3
  credits).
- **Segment** = one search that adds companies to the TAM. **Test** adds the first 25; **Run all** adds the rest.
- **Account** = one company (unique per workspace by domain). Gets firmographics, signals, contacts, a fit score,
  a heat score, a tier, a rank.
- **Job** = queued work (`setup`, `segment`, `enrich`, `signals`, `fit`, `rescore`, `today`, `daily`), each with a
  credit budget. A job stops when it hits its budget. Running jobs heartbeat; a job without a heartbeat for 5 min
  is queued again, and Graphed Tools idempotency keys make the replayed calls free.

## Sources (Build TAM)

| Source | Tool | Credits |
|---|---|---|
| Firmographic search | `apollo:organizations.search` (keyword tags, headcount, HQ) | 0.92 / company |
| AI semantic search | `exa:organizations.search` ("B2B companies that make fasteners") | ≈ 0.08 / company |
| Lookalikes of customers | Exa reads each customer → Haiku writes searches → Exa | ≈ 0.1 / company |
| Import domains | customers, CRM, inbox | free |

## Enrich and signals

`apollo:organizations.enrich` (0.92): industry, headcount, revenue, funding rounds with investors, tech stack,
department headcount, 6/12/24-month headcount growth. Signals are deduped; re-runs add no duplicates.

| Signal | Source | Credits per account | Default weight |
|---|---|---|---|
| Demo request / sign-up / form / email reply / web visit | inbound webhook | free | 60 / 45 / 40 / 35 / 25 |
| Champion job change | `leadmagic:people.job-change-detector`, weekly (not tested in the cloud yet) | 3.45 / champion | 40 |
| Funding round | Apollo enrich + GetLeads funding feed | in enrich / ≈ 0 | 35 |
| Hiring for a role | `apollo:organizations.job_postings`, matched to the hiring roles | 0.92 | 30 |
| M&A | GetLeads acquisitions feed | ≈ 0 | 25 |
| Tech stack change | Apollo technologies, diff vs the last enrich | in enrich | 20 |
| News event | `serper:news` + Haiku (expansion, launch, leadership, partnership …) | ≈ 0.12 | 15 |
| Headcount growth | Apollo 12-month growth ≥ 15% | in enrich | 15 |
| Web traffic growth | Exa company entity, 3-month trend ≥ 30% | free | 10 |
| Uses a watched tool | Apollo technologies ∩ tools to watch | in enrich | 12 |
| Shared investor | Apollo funding events ∩ your investors | in enrich | 15 |
| Custom yes/no | `exa:answer` per question, answer + citations on the account | 0.58 / question | 15 |
| Warm path | LinkedIn `Connections.csv` per owner, matched by email domain then company name | free | 25 |

Buyers: `getleads:contacts.search` by domain + the ICP buyer titles (≈ free), exact-domain matches only, emails
checked with Million Verifier.

## Scores

- **Fit** 0-100 = ICP rules 50% + Haiku fit 50% → tier **A** ≥ 75 · **B** ≥ 55 · **C** ≥ 35 · **D**.
- **Heat** 0-100 = signal points × recency decay (half-life 30 days; static signals count once) → **Hot** ≥ 50 ·
  **Warm** ≥ 20 · Cold.
- **Rank** by 0.55 × fit + 0.45 × heat. Every score keeps its reasons (`fit_reasons`, `heat_reasons`).
- Weights, half-life and growth thresholds are editable per workspace (ICP & signals page).

## Daily refresh

**Off for a new workspace.** Turn it on with ICP & signals → Daily refresh → On, or
`node cli.mjs daily <ws> on`. Then every morning (time in `graphed.yaml`, job `daily`): funding + M&A feeds,
enrich new tier A/B accounts, re-check signals on A/B accounts older than 7 days, rescore, and (when the Today
rules say so) build Today's list. All of it inside `settings.dailyBudget` (default 200 credits a day).

The app's timezone is the `daily` job's `timezone` in `graphed.yaml` (`APP_TIMEZONE` overrides). It sets the day
of Today's list and the time shown in the UI.

## Outbound layer

- **Today** = the morning list. Tier A+B accounts with a why-now signal in the last 30 days (decaying types) or
  a warm path, ranked by signal count, tier, priority. Per account: why today, 2-line summary, sources, best
  contact (Million Verifier `ok` first, then buyer-title order), subject + first email (one Sonnet call per 5
  accounts), motion (warm path → Ask for intro, person tiers → Person, else Automated OK). **Nothing sends.**
  Approve / edit / Copy / Mark sent / Skip; then Interested / Meeting / Not interested. Approved drafts → CSV.
  ≈ 0.5 credits per account. Open drafts expire after 7 days.
- **Touch cap**: every send is a touch. An account stays off Today for `cooldownDays` (45). List size =
  min(`todaySize` 25, cap − accounts sent to in 30 days − open drafts); cap = `monthlyCapPct` (10%) of the tier
  A+B market.
- **Offer tests**: offer lines rotate across drafts (`Hi {first}, {opener} {offer line} {cta}`). Contacts per lead
  = sends ÷ interested people. Too early < 1,000 sends · good < 500 · offer problem ≥ 2,000; after 14 days the
  bottom 60% of offers with 1,000+ sends get a kill flag.
- **Warm intros**: upload a LinkedIn `Connections.csv` per owner → `warm_path` signal + a forwardable intro ask.

## Public paths (own auth)

`graphed.yaml` opens only these; the rest needs a Graphed login.

**Read-only team API** `/v1/*`: `Authorization: Bearer tam_…` (keys on the Team API page or
`node cli.mjs key <name>`; SHA-256 stored, shown once, revocable). GET only, other methods → 405. `GET /v1` lists
the endpoints:

```
/v1/workspaces
/v1/workspaces/:slug/overview
/v1/workspaces/:slug/accounts        ?tier=A,B&heat=Hot,Warm&status&segment&state&city&industry&q&quadrant&signal=hiring,funding&sort=priority|heat|fit|name|movers|recent&limit≤5000&offset
/v1/workspaces/:slug/accounts/:id
/v1/workspaces/:slug/accounts.csv    same filters
/v1/workspaces/:slug/buyers.csv      ?tier=A,B&ok=1
/v1/workspaces/:slug/signals         ?type&days&tier&limit≤2000
/v1/workspaces/:slug/segments
/v1/workspaces/:slug/today
/v1/workspaces/:slug/offers
/v1/signal-types
```

**Inbound webhook** `POST /api/inbound/<token>` (token per workspace, shown and replaced on the Team API page).
Body: one event, an array, or `{ "events": [...] }` (≤ 500).

```json
{ "type": "demo_request|signup|form|email_reply|web_visit", "domain": "acme.com", "email": "a@acme.com",
  "company": "Acme", "detail": "pricing page", "url": "…", "at": "2026-11-20T15:00:00Z", "id": "dedupe-key", "source": "rb2b" }
{ "type": "email_sent", "email": "a@acme.com", "offer": 3, "id": "…" }
{ "type": "email_reply", "email": "a@acme.com", "outcome": "positive|meeting|negative|reply|bounced", "id": "…" }
```

`id` dedupes. A reply takes the offer of the last send to that person or account. Positive → ENGAGED, meeting →
OPPORTUNITY. RB2B, Vector, Cal.com, HubSpot, Zapier or any tool that can POST JSON can feed it.

## Terminal

```
graphed exec --project <slug> -- sh -c 'node cli.mjs <cmd>; sleep 5'
  workspaces | add <website> [--notes "…"] | segments <ws> | run <ws> <segment_id> test|all [--budget n]
  runall <ws> [--budget n] | job <ws> enrich|signals|fit|rescore [--tiers A,B] [--limit 25] [--types hiring,news] [--budget 50]
  top <ws> [n] | signals <ws> [n] | status <ws> | setup <ws> [--website url] [--reset]
  buyers <ws> [--tier A,B] [--ok] | today <ws> [--limit 25] [--budget 40] | drafts <ws> | offers <ws>
  daily <ws> on|off | key <name> | sql "<select …>"   [--out debug/x.txt]
```

`graphed exec` can drop the output of a short command: add `; sleep 5`, or `--out <path>` (writes to project
storage; read it with `graphed storage download`). Without `DATABASE_URL` (local) jobs run inline in the CLI
process on an embedded PGlite.

## Tables

`workspaces` (icp, settings, inbound_token) · `segments` · `accounts` · `signals` · `contacts` · `geo` (geocode
cache) · `api_keys` · `ledger` (every paid call: what, credits, job) · `jobs` · `offers` · `drafts` · `touches` ·
`connections`.

## Files

```
server.mjs        UI, JSON API, /v1, inbound webhook; starts the worker
cron.mjs          daily: queues one job per workspace with the daily refresh on
cli.mjs           terminal access
lib/tools.mjs     Graphed Tools + LLM proxy (Haiku / Sonnet), retries
lib/sources.mjs   TAM sources + cost estimates
lib/icp.mjs       website → ICP, signals, segments
lib/signals.mjs   enrich, signal collectors, inbound, AI fit, rescoring
lib/score.mjs     pure scoring: fit rules, heat decay, priority, offer verdicts
lib/outbound.mjs  Today, touches, offers, warm intros
lib/runner.mjs    job queue, worker, budget guard
lib/views.mjs     read models for the UI and /v1
lib/geo.mjs       city / state → map point (Haiku once, cached)
lib/tz.mjs        timezone + daily time from graphed.yaml
lib/db.mjs        Postgres (PGlite locally) + schema
public/index.html the UI (map shapes from us-atlas on jsDelivr)
test.mjs          offline tests (npm test)     smoke.mjs  cloud check, ≈ 40 credits
```
