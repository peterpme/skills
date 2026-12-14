---
name: ai-search
description: "When the user wants to be named and cited in AI answers, or asks whether ChatGPT, Google AI Overviews, AI Mode, Gemini, Copilot, Perplexity or Claude recommend them, who AI names instead, or which pages AI cites: AI search visibility, GEO / AEO, AI share of voice, AI referral traffic, a Profound / Peec / Otterly alternative. Deploys a hosted AI Search app on Graphed (plus an MCP server) that runs real buyer prompts on every engine, reads each answer for mentions, position, sentiment, citations and wrong facts, joins GA4 and Search Console, checks the site and AI crawlers, and turns it into a ranked action plan with drafted fixes, outreach and a recheck. By default ask for the domain and competitors, deploy, say the cost, and run the first check. For classic keyword and backlink research, see ai-seo-tool. Also /graphed:ai-search."
argument-hint: "[the brand's domain and competitors, e.g. \"acme.com vs rival.com, other.com\"]"
---

# AI Search

The whole AI-search job in one app the agent deploys into the user's own Graphed project: research what buyers ask,
measure every engine, find what is wrong (content, off-site, technical, facts, developer docs), draft the fixes,
and recheck after they ship. One Node process serves the page,
the JSON API, an MCP server and the job worker. Postgres holds brands, prompts, every answer, cited sources,
jobs and the credit log. The app is private behind the Graphed gateway (Graphed login), except `/mcp`, which
refuses every request without a bearer token.

The deeper reference (engines, how an answer is read, metrics, schedules, MCP tools, CLI, limits) is
`app/AGENTS.md`.

```bash
<skill-dir>/scripts/deploy.sh --account <act_…> --timezone <IANA zone>   # deploy or update (apps/ai-search in the cwd)
graphed exec --project ai-search --account <act_…> -- node cli.mjs brands
graphed exec --project ai-search --account <act_…> -- node smoke.mjs   # cloud check, read-only, free
```

Find the account id with `graphed --format json accounts list`. `deploy.sh` copies `<skill-dir>/app/` to
`apps/<slug>/`, builds the page, runs the offline tests, and deploys. Re-running it updates the same project; the
data stays. Flags: `--slug`, `--name`, `--dir`, `--timezone` (for the daily job; default America/New_York, kept on
later deploys), `--secrets NAME,NAME` (optional project secrets the app may use: `GITHUB_TOKEN` for GitHub
pull requests, `INSTANTLY_API_KEY` for sending outreach, `CURSOR_API_KEY` for Cursor agent tests, `AIV_WEBHOOK_SECRET`
for signed webhooks, and test API keys for agent tests; set each first with `graphed secrets set NAME --project <slug>
--account <act_…>`, because a declared secret that is not set holds the deploy; kept on later deploys), `--dry-run`.

## Where the data comes from

| Data | Source | Cost |
|---|---|---|
| ChatGPT, Google AI Overview, Google AI Mode, Gemini, Copilot answers | cloro through Graphed Tools (logged-out web answers) | 0.18–0.23 credits per answer |
| Perplexity, Claude answers | Graphed LLM proxy (OpenRouter) with web search; cloro has no Perplexity | ≈ 0.65 / ≈ 1.6 per answer |
| Reading each answer (sentiment, other brands, fact check) | Haiku through the Graphed LLM proxy | ≈ 0.3 per answer |
| "best X for Y" keyword prompts with volume | DataForSEO Labs through Graphed Tools | ≈ 25–30 per research |
| Homepage read for setup | Serper through Graphed Tools | ≈ 0.1 |
| OpenAI API, Gemini API answers (to compare with the apps) | Graphed LLM proxy with web search | ≈ 0.9 / ≈ 0.6 per answer |
| Coding-agent answers (developer prompts only) | Graphed LLM proxy: Claude Sonnet 5.5, GPT-5.1, Gemini 2.5 Pro, no web | ≈ 1.5–2.5 per answer |
| Buyer questions from calls / tickets / chats / reviews (pasted) or Reddit | Haiku; Reddit through ScrapeCreators (Graphed Tools) | ≈ 1–4 per batch |
| Prompt variants (wording, persona, budget, use case, question type, country) | Haiku | ≈ 0.3 per prompt |
| Site + crawler check, bot logs, npm / PyPI versions | the app's own fetches | free |
| Third-party profiles, description consistency | Serper search + scrape, Haiku | ≈ 3–6 per check |
| Why their page wins | own fetch + Serper scrape, DataForSEO backlinks, Sonnet | ≈ 4 per compare |
| Trace wrong claims to their source | Serper scrape + Haiku | ≈ 0.4 per page read |
| Outreach: author email + pitch | Apollo people match, Million Verifier, Haiku | ≈ 1–3 per target |
| Drafted fix for a task | Sonnet | ≈ 3–6 per draft |
| Coding-agent install test (Claude Code, Codex or Cursor) | Modal sandbox (Graphed Tools) + the model's calls | ≈ 20–80 per run |
| What needs JavaScript (site check) | Serper scrape of 6 key pages | ≈ 0.7 per check |
| Reddit / YouTube threads read | ScrapeCreators | ≈ 0.2–0.4 per thread |
| Docs audit for agents / research ideas | Sonnet | ≈ 3 / ≈ 4 |
| Pages with old code | Serper search | ≈ 0.1 per search |
| Pages rechecked after outreach | Serper scrape + Haiku | ≈ 0.4 per page |
| Watch, alerts, conversions, publish, Instantly sync | the app's own fetches | free |
| AI-assistant sessions, key events, revenue, landing pages | GA4 in the Graphed warehouse | free |
| Google clicks, impressions, question queries, clicks per page | Search Console in the Graphed warehouse | free |

GA4 and Search Console need the user's sources connected in Graphed and synced once. Without them every other
page works and the AI traffic page says "not connected".

## Default run

1. **Ask first.**
   - The brand's domain, and 3–6 real competitors (businesses that sell the same thing to the same buyers). If
     they have none, setup suggests some; check them with the user, because a guess from the homepage can be wrong.
   - The country they sell in (default US) and their timezone, for the daily job.
   - Is GA4 / Search Console connected in Graphed? If not, say it is free data they should add.
2. **Deploy** (once per account) with `--timezone`. Give the user the URL.
3. **Set up the brand** (≈ 30 credits; say so first):
   `node cli.mjs add <domain> "<Brand name>" --competitors "Rival, rival.com; Other, other.com" [--topics "a, b"]`.
   It writes the about text and facts, picks topics, researches about 20 keyword prompts with Google volume,
   writes about 10 conversational prompts, adds buyer-style Search Console questions, and finds the GA4 property
   and Search Console site. Say what it found. Ask the user to check the facts (Settings), because the fact check
   compares every answer against them.
4. **Say the cost, then run the first check:** `node cli.mjs estimate <brandId>` (about 3.5 credits per prompt
   on the default 6 engines; 30 prompts ≈ 105 credits). On a yes: `node cli.mjs run <brandId>`. A full run takes
   from a few minutes to an hour; it keeps going in the cloud.
5. **Report.** The app URL, visibility and share of voice per engine, the prompts where competitors are named and
   the brand is not, the sites those answers cite (the outreach list), any wrong claims, and AI-assistant sessions
   from GA4.
6. **Run the free checks:** the site + crawler check (`node cli.mjs site <brandId>`) and the action plan
   (`node cli.mjs plan <brandId>`). Report the top 5 tasks.
7. **Offer, do not start:** profile check, outreach drafts, buyer questions from their calls or tickets, variants
   by country / persona, coding-agent tests (devtools only), a schedule (Settings or `node cli.mjs schedule <brandId> rotate 100`), with its cost a
   day and a month; keyword research for more prompts; a content brief for a lost prompt; an MCP token so their
   coding agent can read the results.

## What the user sees

- **Brands** (sidebar), each with: Overview · **Action plan** · Measure (Prompts · Breakdown · Competitors ·
  Citations · Sentiment + facts · API vs apps · Changes · AI traffic) · Fix (Opportunities · Outreach · Profiles ·
  Site + crawlers · Bot logs · Coding agents) · Settings.
- **Action plan**: every finding as a task with impact 0-100 (Google demand, funnel stage, how badly the prompts
  are lost, how many rivals win them; severity for technical issues). Open one → Draft the fix (Sonnet) → edit →
  Approve → Mark shipped (saves the prompts' numbers as the baseline) → Recheck (runs the same prompts, or the
  site check) → before / after. Tasks that are no longer found close themselves.
- **Prompts**: a grid of every prompt × engine (named and position / not named / no answer), Google volume,
  topic, funnel stage; click a row for the full answers with the brand and competitors highlighted. Buttons:
  Research keywords, Write prompts, Add prompts, Run now; bulk run, pause, delete.
- **Agent access**: make or revoke MCP tokens, with the `claude mcp add` line. **Credits**: spend by tool, day and brand.

## MCP

`claude mcp add --transport http ai-search <app url>/mcp --header "Authorization: Bearer <aiv_…>"`

Make the token on the Agent access page, or `node cli.mjs token "<name>"` (printed one time). 34 tools:
list_brands, create_brand, overview, prompts, answers, add_prompts, keyword_research, estimate_run, run_prompts,
citations, sentiment, opportunities, ai_traffic, action_plan, task, draft_fix, update_task, recheck_task,
start_job (site, profiles, trace, outreach_build, outreach, compare, mine, variants, dev_prompts, agent_test,
releases, reanalyze, plan, threads, outreach_check, code_sources, research_ideas, docs_audit, watch, sync_replies),
site_report, bot_logs, breakdown, open_questions, api_vs_app, changes, coding_agents, outreach_list, profiles,
send_outreach, publish_fix, conversions, alerts, get_job, credits. Reading is free. `run_prompts` stops at the
brand's daily credit limit. A long run returns a `job_id`; call `get_job` until it is done.

## Costs

| Run | Credits (1 credit = 1¢) |
|---|---|
| New brand (with keyword research) | ≈ 30 |
| Keyword research | ≈ 25–30 |
| One prompt on the 6 default engines (+ Haiku reads) | ≈ 3.5 |
| One prompt on all 7 engines (Claude on) | ≈ 5.4 |
| ChatGPT query fan-out | +2 per ChatGPT answer |
| Content brief | ≈ 3 |
| Re-read saved answers | ≈ 0.3 per answer |
| Site + crawler check, action plan, bot logs, release watch | free |
| Profile check / page compare / drafted fix | ≈ 3–6 / ≈ 4 / ≈ 3–6 |
| Outreach target (author + email + pitch) | ≈ 1–3 |
| Coding-agent install test (one model) | ≈ 20–80 |
| GA4 + Search Console, every page and MCP read | free |

Schedules: daily = the full run every day; weekly and rotate = the full run once a week (rotate spreads it over 7
days). Example: 100 prompts on 6 engines ≈ 350 credits per full run: daily ≈ $104 a month, weekly or rotate ≈ $15.

## Rules

- **Money first.** Say the cost before setup, keyword research, a run, and any schedule (per day and per month).
  Get a yes. Reading saved results is free; do not run again to read.
- **Recurring costs are opt-in.** A new brand has schedule off, Claude off and a 200-credit daily limit. Change
  them only after the user says yes.
- **Small first.** Start with 20–50 prompts. Use rotate for more than about 200: each prompt still runs once a week.
- **Competitors are businesses.** Not marketplaces, review sites or big generic sites; those belong in citations.
- **Facts matter.** Wrong facts in Settings make false "wrong claim" flags. Check them with the user.
- **Nothing goes out on its own.** Outreach is sent (Instantly) and fixes are published (webhook, GitHub PR) only
  when a person presses the button or asks the agent; ask the user before `send_outreach` or `publish_fix`. Only
  `ok` emails are sent. A GitHub fix is a pull request for review, never merged.
- **Agent tests run code from the docs.** Run them only on the user's own docs. The sandbox holds the project's
  runtime token for the model proxy.
- **Tokens are secrets.** Keep MCP tokens out of commits, logs and chat. Revoke one the user no longer needs.
- **Say which number comes from where.** Visibility comes from sampled AI answers (they change run to run);
  sessions and clicks come from GA4 and Search Console.

## Limits

- cloro has no Perplexity (its bot protection blocks logged-out sessions); Perplexity and Claude are API answers
  with web search, not the consumer apps.
- Graphed Tools returns 500 for cloro batches over about 60 tasks; the app sends batches of 50.
- cloro runs a fixed number of tasks at once per plan, shared by everyone on the account; a 1,000-prompt run took
  about 4 hours. cloro deletes task results 24 hours after creation.
- Not built: prompt volumes from real AI chat logs, ChatGPT Shopping, Bing Webmaster Tools (no Graphed source).
- The site check fetches from Graphed Cloud with each bot's user agent, not from the bots' IP ranges: a firewall
  rule that allows "verified bots" by IP can differ. Server logs (Bot logs page) show what the real bots got.
- Coding-agent tests run Claude Code, OpenAI's Codex CLI (both on the Graphed LLM proxy) or Cursor's CLI (needs the
  user's `CURSOR_API_KEY` secret). Codex's model calls go straight to the proxy, so a Codex run's credits are not
  split out per run.
- Revenue at stake uses two assumptions (25% of Google volume asked to AI, 10% of answer readers click); say so.
- Answers read before Nov 29 2026 have no recommended / first-pick data: re-read them (Settings or
  `node cli.mjs reanalyze <brandId> 30`, ≈ 0.3 per answer).
- No WebSockets at the gateway: the page polls jobs. `graphed exec` can drop the output of a short command: add
  `--out debug/x.txt` to a CLI command and `graphed storage download debug/x.txt . --project <slug>`.

## Files

```
app/server.mjs          page, JSON API, /mcp, job worker
app/lib/engines.mjs     cloro batches + sync retry, Perplexity / Claude, answer normalizing
app/lib/analyze.mjs     brand matching, Haiku read (sentiment, other brands, fact check), site types
app/lib/metrics.mjs     every dashboard number
app/lib/keywords.mjs    "best X for Y" keyword research (DataForSEO)
app/lib/warehouse.mjs   GA4 + Search Console from the warehouse, the page join
app/lib/budget.mjs      cost estimate, daily credit limit, rotate slots
app/lib/jobs.mjs        setup, run, keywords, prompts, brief, reanalyze, queue, schedules, every playbook job
app/lib/research.mjs    buyer questions (calls, tickets, Reddit), variants, profiles, why-them compare, claim trace, outreach
app/lib/site.mjs        robots.txt per bot, bot user agents (CDN blocks), no-JS text, llms.txt, pricing, sitemap, dead cited URLs
app/lib/logs.mjs        server / CDN log parsing and the log drain
app/lib/plan.mjs        action plan: tasks, impact, drafts, ship, recheck
app/lib/devtools.mjs    code checks, npm / PyPI release watch, coding-agent tests
app/lib/sandbox.mjs     Modal sandboxes through Graphed Tools
app/lib/fetch.mjs       public-only fetcher (every redirect hop checked) + HTML reading
app/lib/publish.mjs     Instantly send + reply sync, publish by webhook or GitHub PR, Slack / webhook alerts
app/lib/watch.mjs       the daily watch: model changes, moves, new brands, competitor pages, reruns
app/lib/conversions.mjs signups / demos from AI: site snippet, ingest endpoint, report
app/agent/              runner.mjs (Claude Code, Codex or Cursor in the sandbox), events.mjs (reads Codex / Cursor JSON), shim.mjs (Anthropic → Graphed LLM proxy)
app/lib/mcp.mjs         MCP server and tokens
app/lib/tools.mjs       Graphed Tools (start once, wait), LLM proxy, warehouse, credit log
app/lib/db.mjs          the app's database setup
app/ui/                 page source (run node build-ui.mjs after a change)
app/cli.mjs             terminal access
app/cron.mjs            the daily job (queues scheduled runs for the worker)
app/test.mjs            offline tests with fixtures (npm test)
app/smoke.mjs           cloud check
app/AGENTS.md           the full reference
```

## Done

Reply with the app URL, the brand id, the top 5 action-plan tasks, what setup found (competitors, topics, prompt count, GA4 property, Search
Console site), visibility and share of voice per engine, the top 5 prompts competitors win with the sites those
answers cite, the credits spent, and what you offered to set up next.

## About Graphed

Graphed is a marketing cloud. It includes the infrastructure for an agent to do marketing: a data warehouse, data pipelines, a Postgres database, cron jobs, runtime servers, a tool catalog, custom domains, and internal app tooling.
