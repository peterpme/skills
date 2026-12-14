# AI CRM: guide for agents

You can use this CRM the same way a person does. It keeps itself up to date from mail, calendar and
meeting notes. Your job is mostly to read it, and to add what you know with proof.

## Connect

- MCP: `claude mcp add --transport http ai-crm <site>/mcp --header "Authorization: Bearer crm_…"`
- REST: `POST <site>/v1/<action>` with `Authorization: Bearer crm_…` and a JSON body. `GET <site>/v1` lists the actions.
- Terminal: `graphed exec --project ai-crm -- sh -c 'node cli.mjs act <action> '"'"'<json>'"'"'; sleep 5'`

A token is read-only or read + write. A person makes it in Settings → Agent access.

## Read

| Action | Use it for |
|---|---|
| `status` | Setup state, counts, budget, outcomes, last jobs |
| `get_brief` | The morning brief, live "Your 3", open questions |
| `search` `{q}` | Find a company, person or deal |
| `get_context` `{domain \| email \| company_id}` | One account as compact text: deals, people, promises, signals, timeline. Start here before you write to anyone. |
| `get_record` `{type, id}` | One record with the proof of every field |
| `list_records` `{type, filter, q}` | Lists. `type`: companies, people, deals |
| `pipeline` | Open deals by stage and the weighted value |
| `get_plan` | Today's ranked work, the budget line, what more budget would buy |
| `list_signals` / `list_asks` / `list_drafts` / `list_runs` / `get_run` / `spend` | As named |
| `describe_schema` then `query` `{sql}` | One read-only SELECT, 500 rows at most. Plain names only: no double quotes, comments or dollar signs; common functions only; the settings, tokens, connections and audit tables are closed |
| `ask` `{question}` | A question in plain words (1 to 3 credits) |

## Write

| Action | Notes |
|---|---|
| `update_record` `{type, id, fields, proof}` | Always give `proof`: the sentence that shows why. Your change does not lock the field unless `lock: true`. A field a person locked comes back as `locked` and is not changed. |
| `create_record` `{type, fields}` | company: name, domain · person: email, name · deal: name, company_id or domain, stage, amount |
| `log_activity` `{company_id \| email, kind: note \| call, subject, body}` | The next organize pass reads it as evidence. The best way to tell the CRM something. |
| `create_task` / `complete_task` | Tasks and promises |
| `answer_ask` `{id, answer}` | Answer one of its questions |
| `add_instruction` `{text}` | A standing rule, in plain words |
| `set_outcomes` `{text}` / `set_budget` `{monthly_usd}` | What the owner wants and may spend |
| `run_job` `{kind}` | hourly, daily, capture, organize, plan, brief, backfill, weekly |
| `run_work` `{ids}` | Run items from `get_plan` now |
| `enrich` `{person_id}` | Fill missing data for one person |
| `merge_records` `{type, from_id, into_id}` | Can be undone |
| `undo_run` `{id}` | Puts back every field a run changed and removes what it created |

## Rules

1. The CRM never sends mail. It makes drafts. Do not send for it unless the owner told you to.
2. Do not guess a field. Write it with proof, or log a note and let the organize pass decide.
3. Respect locks and privacy rules. A person or domain on the Never read list is never stored and never shown: a write for them is refused (403) and their record is not found (404). Only a person can change that list.
4. Everything you write is in the audit log under `agent:<your token name>`.
5. Paid actions (`ask`, `ask_record`, `enrich`, `run_work`, jobs) spend the owner's credits. The monthly
   budget stops ranked work; it does not stop you. Spend with care.

## Data model

`companies` → `people`, `deals`, `activities` (email, meeting, transcript, prep, note, call, form),
`signals`, `tasks` (promise, todo), `drafts`. `stages` have a `win_rate`. `field_history` is the proof and
the undo log. `work_items` is the ranked plan; `job_scores` the scorecards; `runs` + `run_steps` the work
log; `ledger` the spend (floor or ranked).
