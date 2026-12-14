# AI Search: reference for coding agents

AI Search tracks how AI answer engines answer a brand's buyer prompts, and joins that with what
the brand's own Google Search Console and GA4 data say. One Node process (`server.mjs`) serves the
page, the JSON API, the MCP server (`/mcp`) and the job worker. Postgres keeps everything.

## Engines

| id | Engine | Source | Credits per answer (+ 0.3 Haiku read) |
|---|---|---|---|
| `chatgpt` | ChatGPT | cloro `CHATGPT` (logged-out web UI) | 0.23 (+2 with query fan-out) |
| `aio` | Google AI Overview | cloro `GOOGLE` with `include.aioverview` | 0.23 |
| `aimode` | Google AI Mode | cloro `AIMODE` | 0.184 |
| `gemini` | Gemini | cloro `GEMINI` | 0.184 |
| `copilot` | Copilot (Bing) | cloro `BING_AIMODE` | 0.184 |
| `perplexity` | Perplexity | Graphed OpenRouter `perplexity/sonar` (cloro dropped Perplexity) | ≈ 0.65 |
| `claude` | Claude | Graphed OpenRouter `anthropic/claude-haiku-4.5:online` | ≈ 1.6 (off for new brands) |

cloro tasks go out through `cloro:async/task/batch` in batches of **50** (Graphed Tools returns 500 for
batches over about 60), 3 batches in flight. Results come back in submit order minus `submitErrors`.
A task that fails gets one retry on its sync endpoint (`cloro:monitor/...`). Each batch's run id is
saved before the start (with its idempotency key), so a worker that restarts waits on the same run and never submits it twice.

## How an answer is read

1. **Match** (`lib/analyze.mjs`): the brand and each competitor match by name, other names and domain.
   Domains and multi-word names match in any case. A one-word name must be capitalized and does not
   count at the start of a sentence or bullet (so "Different" the company is not "different" the word).
   Position = order of first mention among tracked brands.
2. **Cited**: the answer's sources (citation pills + source list), Google redirect links removed,
   text-fragment anchors and `utm_*` removed.
3. **Haiku read** (one call per answer): sentiment per tracked brand with a reason, untracked brands the
   answer names, tracked names used as ordinary words (dropped), and claims about the brand that
   contradict its ground-truth facts.

## Metrics (`lib/metrics.mjs`)

All count answers that came back. Branded prompts (they name the brand; marked on save, editable on the
Prompts page) count for sentiment and the fact check only.

- **Visibility**: % of unbranded answers that name the brand.
- **Share of voice**: the brand's mentions / all tracked-brand mentions.
- **Position**: average rank among tracked brands in answers that name the brand (1 = first).
- **Cited**: % of answers that link to the brand's site.
- **Demand-weighted visibility**: visibility where each answer counts by its prompt's Google volume.
- **Opportunities**: prompts where competitors are named and the brand is named in under 1/3 of answers.

## Prompts

A brand has topics; a prompt has a topic, a source and tags (`funnel` top | middle | bottom, `intent`,
`persona`, `branded`, `volume`).

| Source | How it is made |
|---|---|
| `keywords` | DataForSEO Labs (`lib/keywords.mjs`): Haiku seeds + "best X for Y" combos → suggestions for each seed and for "best <seed> for" → volume for the combos → commercial, 3+ words, volume ≥ 10, clusters merged → Haiku picks. ≈ 25-30 credits per research. |
| `ai` | Haiku writes conversational prompts per topic (under 25 words, no brand names, no years). |
| `gsc` | Long question-style Search Console queries; Haiku keeps the ones a buyer would ask. |
| `manual` | Typed in the page, `add_prompts` (MCP) or `POST /api/brands/:id/prompts`. |

New brand setup (`setup` job, ≈ 30 credits): homepage (Serper) → about, facts, other names,
competitors, topics, personas (Haiku) → ~20 keyword prompts → ~10 conversational prompts → up to 10
Search Console prompts → Search Console site + GA4 property found in the warehouse.

## Schedules and the daily limit (`lib/budget.mjs`)

| Schedule (Settings) | What the daily cron job does |
|---|---|
| `off` (default) | nothing |
| `daily` | runs every active prompt |
| `weekly` | runs every active prompt on the chosen weekday (UTC) |
| `rotate` | runs a seventh of the prompts each day: each prompt once a week, charts move daily |

The daily credit limit (Settings, default 200 credits, 0 = no limit): runs started by the schedule or by an
agent, and agent rechecks, keep whole prompts while they fit in what is left of the brand's spend today (UTC). The rest
waits for the next run. A run started with **Run now** in the page shows the cost and the limit and is
not held to it.

## Warehouse (`lib/warehouse.mjs`, free)

- **GA4** `traffic_acquisition_session_source_medium_report`: sessions, engaged sessions, key events and
  revenue where the source is an AI assistant (chatgpt / openai, gemini, copilot, perplexity, claude,
  meta.ai, deepseek, grok, you.com). `landing_page_daily_session_source_medium`: AI landing pages.
- **Search Console** `site_report_by_site` (totals, daily; falls back to `keyword_site_report_by_site`),
  `keyword_site_report_by_site` (question-style queries), `site_report_by_page` (clicks per page).
- **Join** (`joinPages`): each of the brand's pages that answers cite or AI assistants send visits to,
  with times cited, AI sessions (GA4) and Google clicks + impressions (Search Console), on the URL path.

The brand's Search Console site and GA4 property are found by domain at setup; change them in Settings.

## Pages

Overview · Prompts (prompt × engine grid, answer viewer, bulk run / pause / delete, keyword research,
write prompts) · Competitors (+ untracked brands, Track) · Citations (domains, outreach, pages, your
pages) · Sentiment + facts · AI traffic (GA4 + Search Console + the join) · Opportunities (+ Sonnet
briefs, ≈ 3 credits) · Settings (names, facts, competitors, engines, country, fan-out, warehouse,
schedule, weekday, daily limit) · Agent access (MCP tokens) · Credits.

## MCP (`lib/mcp.mjs`)

`claude mcp add --transport http ai-search <app url>/mcp --header "Authorization: Bearer <aiv_…>"`

Tokens: Agent access page, or `node cli.mjs token "<name>"` (printed one time; only the hash is stored).

| Tool | Cost |
|---|---|
| `list_brands`, `overview`, `prompts`, `answers`, `citations`, `sentiment`, `opportunities`, `ai_traffic`, `estimate_run`, `get_job`, `credits` | free |
| `add_prompts` | free (runs cost later) |
| `create_brand` | ≈ 30 |
| `keyword_research` | ≈ 25-30 |
| `run_prompts` | the `estimate_run` figure, held to the daily limit |

Long jobs return a `job_id`: poll `get_job`.

## CLI (inside the image)

```bash
graphed exec --project <slug> --account <act_…> -- node cli.mjs <command>
  brands
  add <domain> [name] [--competitors "Name, rival.com; Other, other.com"] [--topics "a, b"] [--no-keywords]
  estimate <brandId>
  schedule <brandId> off|daily|weekly|rotate [dailyCapCredits]
  prompts <brandId>
  keywords <brandId> [--add] [--seeds a,b] [--audiences x,y] [--count 25] [--min-volume 10]
  run <brandId> [--prompts 1,2] [--engines chatgpt,aio] [--force] [--retry-failed]
  reanalyze <brandId> [days]          re-read saved answers after competitor / fact changes (Haiku only)
  overview <brandId> [days] | citations <brandId> [days] | traffic <brandId> [days]
  token [name] | status | sql "<select …>"
  any command + --out debug/x.txt      also save the output to project storage
```

## Limits

- Graphed Tools 500s on cloro batches over about 60 tasks (batches here are 50).
- cloro runs a fixed number of tasks at once per plan, shared by all of Graphed's calls; a 1,000-prompt
  run (≈ 5,000 tasks) took about 4 hours in Nov 2026. Use `rotate` for large prompt sets.
- cloro deletes task results 24 hours after creation.
- No prompt volumes from AI chat logs, no ChatGPT Shopping, no Bing Webmaster Tools.
- No WebSockets at the gateway: the page polls jobs.
- `graphed exec` output can drop; add `--out debug/x.txt` and `graphed storage download`.

## Run, test, deploy

```bash
npm test                                      # offline: fixtures (real cloro answers), fake LLM + warehouse
node build-ui.mjs                             # after any change in ui/
graphed deploy --account <act_…>              # from the app folder
graphed exec --project <slug> --account <act_…> -- node smoke.mjs   # cloud check, read-only, free
```

## The full playbook (Nov 29 2026)

Everything an AI-search (GEO / AEO) program needs, in this one app. Each line is where it lives.

| Job | Where | How |
|---|---|---|
| What buyers really ask (not what they google) | Prompts → From calls, tickets, Reddit (`mine`) | Haiku reads pasted calls / tickets / chats / reviews, or Reddit threads (ScrapeCreators), and writes the pre-purchase questions in the buyer's words; each prompt keeps the line it came from (shown on the Prompts page) |
| Plain words vs jargon; persona, budget, country, use case; best X / X vs Y / alternatives / pricing | Prompts → select → Variants (`variants`) → Breakdown | Variants link to their parent (`variant_of`); `qtype` is set on every prompt; a country variant is the same text asked from that country (cloro `country`; API engines are told "I am in GB") |
| Branded prompts out of the score; wrong prices / made-up features | Prompts → Mark branded; Sentiment + facts | unchanged: branded answers count only for sentiment + the fact check |
| Consumer apps vs APIs | Engines `gpt_api`, `gemini_api` → API vs apps | same prompt + day on the app (cloro) and the API (OpenRouter `:online`): agreement on you, brand + source overlap, prompts where they differ |
| Mentions vs recommendations vs first pick vs citations | every metric | the answer read lists the products each answer recommends; a brand is recommended when its name, domain or alias is one of them (whole words); first pick = the first one. A failed read stays unknown and is left out of the rates |
| Questions nobody wins | Breakdown → Open questions | ≥ 50% of answers recommend nothing, or no brand wins a third |
| New competitors, model changes | Competitors (discovered), Changes | this window vs the one before: engines that moved 5+ points, prompts gained / lost, brands first seen |
| Domains AI trusts, and why | Citations → Why them (`compare`) | raw HTML signals (words, headings, tables, FAQ, schema, date, author), backlinks (DataForSEO), Sonnet writes the gap + changes |
| "Best X tools" articles, Reddit / YouTube threads, emailing authors | Citations → Reddit + YouTube tab; Outreach (`outreach_build`, `outreach`) | targets = pages cited in answers that name competitors and not you; Draft finds the author, Apollo email, Million Verifier, writes the pitch / reply. Nothing is sent |
| G2, Capterra, GitHub, Crunchbase, LinkedIn, Wikipedia…; one description everywhere; namesake confusion | Profiles (`profiles`); the answer viewer flags confusion | each profile vs your facts; consistency score + a canonical description; pages about another company |
| robots.txt + Cloudflare per AI bot; works without JavaScript; llms.txt; canonicals, noindex, dead URLs; prices readable; docs + changelog age | Site + crawlers (`site`, free, Mondays when on) | robots.txt per bot and path; key pages fetched with 15 bot user agents (403 / challenge / tiny page = blocked); raw-HTML words + empty-shell check; sitemap crawl (≤ 500); your URLs that AI cites; lastmod / page dates |
| Server logs | Bot logs (upload, or a log drain to `/ingest/<token>`) | combined log format, JSON lines (Vercel, Cloudflare Logpush, Netlify, Fastly), CSV; rolled up per day × bot × path × status; live fetches vs crawlers; errors bots get; sitemap pages no bot read |
| Trace wrong claims to the source; get third parties to correct them | Sentiment + facts → Trace (`trace`) → Outreach (correction) | every page the wrong answer cites is read for the claim |
| Track AI referrals, signups, demos | AI traffic | GA4 sessions / key events / revenue from AI assistants (warehouse, free) |
| Prioritize, write the fix, review, ship, rerun | Action plan (`plan`, `draft`, ship, `recheck`) | impact 0-100 = Google demand, funnel, how badly lost, rivals winning (severity for technical); Sonnet drafts per task kind (page, comparison, rewrite, robots.txt + CDN steps, pricing table, llms.txt, correction, pitch, reply, docs fix); ship saves a baseline; recheck reruns the prompts (or the site check) |
| Devtools: do coding agents pick you; old code examples; deprecated calls; wrong versions; can an agent install from the docs | Coding agents; engines `agent_claude`, `agent_gpt`, `agent_gemini`; Settings → Developers | developer prompts (`audience = 'dev'`) run on the coding-agent engines; every install line + package.json in the answer is checked against npm / PyPI (old major, made-up package) and your deprecated-call patterns; agent tests: Claude Code in a Modal sandbox (`modal:sandbox`) with only the docs, then a check command; where it got stuck, pages read off the docs; GPT / Gemini run in the same harness |
| Repeat after every release | Settings → Developers → Watch releases / Test again after each release | daily npm / PyPI check; a new major / minor queues the agent tests + developer prompts |


Limits: the site check fetches from Graphed Cloud with bot user agents, not from the bots' IPs; Cursor and Codex
cannot run headless (their models run in the Claude Code harness); the sandbox holds the project's runtime token
for the model proxy, so run agent tests only on docs you trust; no Bing Webmaster Tools source in Graphed.

## The rest of the checklist (Nov 30 2026)

| Job | Where | How |
|---|---|---|
| API vs app for every consumer app | API vs apps | ChatGPT + Copilot ↔ OpenAI API; Gemini, AI Overview, AI Mode ↔ Gemini API. Perplexity and Claude have no consumer-app source (cloro cannot reach them) |
| Countries on the API engines | engines | the prompt's country goes to the API web search as `web_search_options.user_location`, and in the question |
| Model changes | every answer, the watch | every answer keeps the model id that wrote it; a new id on an engine is an alert |
| Works without JavaScript (rendered vs raw) | Site + crawlers → What needs JavaScript | Serper's scraper runs JavaScript; sentences only the browser shows are listed per key page (≈ 0.1 credits a page) |
| Plan limits readable | Site + crawlers | seats / contacts / credits / requests… in the raw HTML vs only with JavaScript vs in your facts |
| Integrations current | Site + crawlers | integrations named in your facts that your site (/integrations, home, pricing) does not list |
| Docs + changelog vs releases | Site + crawlers | old package versions in the docs and llms.txt; the latest npm / PyPI release missing from the changelog |
| One description everywhere | Profiles | your own title, meta description, Organization schema, About page and llms.txt are compared with every profile |
| Reddit / YouTube threads | Outreach → Read threads (`threads`) | thread + comments (ScrapeCreators): already named or not, which rivals, top comments; replies use them |
| Email the authors | Outreach → Send via Instantly | the draft goes to your Instantly campaign as a lead (`{{subject}}`, `{{body}}`); only `ok` emails; Sync replies reads replies back |
| Convince third parties | Outreach → Check pages after sending (`outreach_check`) | pages you pitched or asked to correct are read again; done ones turn to won |
| Old code agents copy | Coding agents → Find pages with old code (`code_sources`) | each old version / deprecated call is searched; your pages → action plan, others → Outreach |
| Agent-readable docs | Coding agents → Audit docs (`docs_audit`) | quickstart / auth / install pages as an agent reads them, markdown versions, 10 checks scored; fixes → action plan |
| Real APIs in agent tests | Settings → Developers → Test keys | names of project secrets, declared at deploy (`deploy.sh --secrets`); the sandbox gets them as environment variables (never saved by the app) |
| Codex and Cursor | agent tests | OpenAI's Codex CLI on the Graphed LLM proxy; Cursor's CLI with the project secret `CURSOR_API_KEY`; plus Claude Code (also with GPT or Gemini as the model) |
| Original research | Opportunities → Research ideas (`research_ideas`); a `research` task | 5 studies AI would cite, one on this app's own AI-answer data (dataset attached) |
| Signups and demos from AI | AI traffic → Signups, demos and purchases | site snippet `/t.js` (first AI touch, 90 days, `aiv.track("demo")`) or `POST /ingest/conv/<trk_ key>` from a backend / CRM / booking tool |
| Gaps that cost customers | Settings → Money; action plan $ / month | Google volume × 25% AI share × answers without you × 10% visits × your rate (default 2%) × deal value. The two percentages are assumptions; no source has real AI query volumes |
| Ship the fix | task → Publish | webhook (JSON, signed with `AIV_WEBHOOK_SECRET`) or a GitHub pull request (`GITHUB_TOKEN`): branch + markdown file + PR, never merged |
| Repeat when models or rivals change | Settings → Alerts; Changes → Alerts (`watch`, daily) | model changes, engine moves, prompts won / lost, new brands, share-of-voice moves, competitor homepage / pricing page changes → Slack / webhook; optional reruns inside the daily limit |

Optional secrets: `INSTANTLY_API_KEY`, `GITHUB_TOKEN`, `CURSOR_API_KEY`, `AIV_WEBHOOK_SECRET`, plus your own test
keys. Set each with `graphed secrets set`, then deploy with `deploy.sh --secrets NAME,NAME` (a secret reaches the
app only when the deploy declares it). Public paths: `/mcp` (bearer token), `/ingest/<ing_ token>` (log drain,
private token), `/ingest/conv/<trk_ key>` and `/t.js` (conversions; the tracking key is public and can only add
conversions).
