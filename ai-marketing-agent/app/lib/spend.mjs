// What the agent costs, in Graphed credits (1 credit = 1 US cent).
//   LLM:      the cost OpenRouter reports for each call (the shim adds it up per run). Each report
//             from the worker stores the new part with the time, so a day holds what was spent that day.
//   Sandbox:  what Graphed billed for modal:sandbox calls when the tools API reports it
//             (spend table), else an estimate from sandbox running time.
// Nothing here limits spend: the numbers are for the status page, the CLI and the "Done" line in
// Slack. A run's own number is its LLM cost + its share of sandbox time.
const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : d);

export const CREDITS_PER_USD = 100;

/** Estimate for one sandbox hour. Measured Nov 2026: about 24 credits for 2 vCPU + 4 GB. */
export function sandboxCreditsPerHour() {
  const set = num(process.env.SANDBOX_CREDITS_PER_HOUR, null);
  if (set != null) return set;
  const cpu = num(process.env.SANDBOX_CPU, 2);
  const mem = num(process.env.SANDBOX_MEMORY_GB, 4);
  return cpu * 9.5 + mem * 1.25;
}

export const llmCredits = (llm) => Math.max(0, Number(llm?.cost) || 0) * CREDITS_PER_USD;

/** Credits for one finished (or running) run. */
export function runCredits(run, now = Date.now()) {
  const start = run.started_at ? new Date(run.started_at).getTime() : null;
  const end = run.finished_at ? new Date(run.finished_at).getTime() : now;
  const hours = start && run.sandbox_id !== "local" ? Math.max(0, end - start) / 3_600_000 : 0;
  return llmCredits(run.llm) + hours * sandboxCreditsPerHour();
}

/** Tools API billedMicros (millionths of a US dollar) -> credits. */
export const microsToCredits = (micros) => (Number.isFinite(Number(micros)) && micros != null ? Number(micros) / 10_000 : null);

export async function recordBilled(d, { sandboxId = null, micros, note = null }) {
  const credits = microsToCredits(micros);
  if (!credits || credits <= 0) return 0;
  await d.q("insert into spend (kind, sandbox_id, credits, note) values ('modal', $1, $2, $3)", [sandboxId, credits, note]);
  if (sandboxId) await d.q("update sandboxes set billed_credits = billed_credits + $2 where id = $1", [sandboxId, credits]);
  return credits;
}

/**
 * Store a run's LLM usage so far (the worker reports running totals). The part that is new since
 * the last report becomes a dated spend row. It is ONE statement: the old total is read under a
 * row lock, the new total is written and the spend row is inserted together, or none of it is.
 * So a failure cannot leave the total moved without its spend row (the day's total reads the rows),
 * and two reports at the same time cannot count the same part twice.
 */
export async function recordLlm(d, runId, llm) {
  // a real number only: anything else (true, [5], "5") would be stored and later break every cast of llm->>'cost'
  const cost = llm?.cost;
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return 0;
  const { rows } = await d.q(
    `with o as (
       select id, coalesce((llm->>'cost')::numeric, 0) as old from runs where id = $1::text for update
     ), u as (
       update runs r set llm = $2::jsonb from o where r.id = o.id and o.old <= $3::numeric returning o.old
     ), i as (
       insert into spend (kind, run_id, credits)
       select 'llm', $1::text, ($3::numeric - u.old) * ${CREDITS_PER_USD} from u where $3::numeric > u.old
       returning credits
     )
     select coalesce((select sum(credits) from i), 0) as added`,
    [runId, JSON.stringify(llm), cost],
  );
  return Number(rows[0]?.added) || 0; // 0: unknown run, nothing new, or an older report that arrived late
}

const dayStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/** { llm, sandbox, total } credits since 00:00 UTC. */
export async function spentToday(d, now = new Date()) {
  const from = dayStart(now).toISOString();
  const { rows: l } = await d.q(`select coalesce(sum(credits), 0) as c from spend where kind = 'llm' and at >= $1 and at <= $2`, [from, now.toISOString()]);
  const { rows: b } = await d.q(`select coalesce(sum(credits), 0) as c from spend where kind = 'modal' and at >= $1`, [from]);
  // sandbox hours inside today (a sandbox that never got a stop time is counted for 60 minutes at most)
  const { rows: s } = await d.q(
    `select coalesce(sum(extract(epoch from (
        least(coalesce(stopped_at, $2::timestamptz), created_at + interval '60 minutes', $2::timestamptz) - greatest(created_at, $1::timestamptz)
      ))), 0) as secs
       from sandboxes
      where id <> 'local' and created_at < $2::timestamptz and coalesce(stopped_at, $2::timestamptz) > $1::timestamptz`,
    [from, now.toISOString()],
  );
  const llm = Number(l[0].c);
  const estimate = (Math.max(0, Number(s[0].secs)) / 3600) * sandboxCreditsPerHour();
  const sandbox = Math.max(Number(b[0].c), estimate);
  return { llm, sandbox, total: llm + sandbox };
}

export const fmtCredits = (c) => {
  const n = Number(c) || 0;
  if (n < 1) return "under 1 credit";
  return `about ${Math.round(n)} credit${Math.round(n) === 1 ? "" : "s"}`;
};

/** Rows for the status page: spend per day and per person, last 7 days. */
export async function spendReport(d) {
  const rate = sandboxCreditsPerHour();
  const cred = `(coalesce(credits, coalesce((llm->>'cost')::numeric, 0) * ${CREDITS_PER_USD}))`;
  const { rows: days } = await d.q(
    `select to_char(date_trunc('day', created_at at time zone 'UTC'), 'YYYY-MM-DD') as day, count(*)::int as runs, round(sum(${cred})::numeric, 1) as credits
       from runs where created_at > now() - interval '7 days' group by 1 order by 1 desc`,
  );
  const { rows: people } = await d.q(
    `select coalesce(user_name, 'someone') as who, count(*)::int as runs, round(sum(${cred})::numeric, 1) as credits
       from runs where created_at > now() - interval '7 days' group by 1 order by 3 desc nulls last limit 20`,
  );
  return { days, people, sandboxCreditsPerHour: rate };
}
