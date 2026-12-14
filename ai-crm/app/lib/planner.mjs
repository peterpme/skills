// The planner: two settings (outcomes, a monthly budget) and one ranked list.
// Each night it lists the possible work, scores each item (value ÷ credits), and does the list from the top
// until the day's share of the budget is used. Capture, organize and the brief are the floor: they always run.
import * as db from "./db.mjs";
import { chatJson, BEST } from "./tools.mjs";
import { startRun, endRun, step } from "./records.mjs";
import { JOBS, JOB_LABEL } from "./work.mjs";
import { day, clip, fail, usd } from "./util.mjs";

// Starting estimates. job_scores replaces `p` with what happened in this account (see learn()).
export const JOB_DEFAULTS = {
  lead_response: { p: 0.25, est: 4, serves: ["meetings"] },
  rescue: { p: 0.15, est: 3, serves: ["velocity", "win_rate"] },
  meeting_prep: { p: 0.08, est: 4, serves: ["win_rate", "velocity"] },
  signals: { p: 0.03, est: 1.5, serves: ["meetings", "retention"] },
  enrich: { p: 0.02, est: 0.3, serves: ["meetings", "win_rate"] },
  winloss: { p: 0.5, est: 15, serves: ["win_rate"] },
};
export const OUTCOME_KEYS = {
  meetings: "More qualified meetings", velocity: "No stalled deals, faster cycles", win_rate: "Higher win rate",
  retention: "Keep and grow customers", attribution: "Know which marketing works",
};

// ---------- outcomes + budget ----------
// "I want 15 qualified meetings a month and no deal stuck for more than 10 days. I am comfortable with $1,500 a month."
export async function setOutcomesText(text, { by = "person", run_id = null } = {}) {
  const { data, credits } = await chatJson({ model: BEST, maxTokens: 800, tag: "outcomes", system: `A person tells their CRM employee what they want. Turn it into outcomes and a monthly budget.
Outcome keys: ${Object.entries(OUTCOME_KEYS).map(([k, v]) => `${k} (${v})`).join("; ")}.
JSON: {"outcomes":[{"key":"","label":"their words, short","target":null,"unit":"meetings/month | days | % | null"}],"monthly_usd":null,"quiet_days":null,"instructions":["any standing rule they said, e.g. never contact Acme"]}
quiet_days = the number of days after which a deal counts as stuck, when they said one.`, prompt: text });
  await db.spend({ run_id, what: "read outcomes", credits, floor: true });
  const out = (data.outcomes || []).filter((o) => OUTCOME_KEYS[o.key]);
  if (out.length) await saveOutcomes(out, by);
  if (Number(data.quiet_days) > 0) await db.saveSettings({ quiet_days: Math.min(60, Number(data.quiet_days)) });
  for (const t of data.instructions || []) if (t) await db.insert("instructions", { text: clip(t, 300), by });
  let budget = null;
  if (Number(data.monthly_usd) > 0) budget = await setBudget(Number(data.monthly_usd), by);
  return { outcomes: await outcomes(), budget, instructions: data.instructions || [] };
}
export async function saveOutcomes(list, by = "person") {
  await db.run(`UPDATE outcomes SET active = false`);
  for (const o of list) await db.run(`INSERT INTO outcomes (key, label, target, unit, active) VALUES (?,?,?,?,true) ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, target = EXCLUDED.target, unit = EXCLUDED.unit, active = true`, o.key, clip(o.label || OUTCOME_KEYS[o.key], 160), o.target ?? null, o.unit || null);
  const s = await db.settings();
  await db.saveSettings({ setup: { ...s.setup, outcomes: true } });
  await db.audit(by, "set_outcomes", null, null, { outcomes: list });
}
export const outcomes = () => db.all(`SELECT key, label, target, unit FROM outcomes WHERE active ORDER BY id`);

// The floor: what observing and organizing costs each day. Measured once there are 3 days of history.
export async function floorPerDay() {
  const s = await db.settings();
  const reps = Math.max(1, await db.count(`SELECT COUNT(DISTINCT member_id)::int AS n FROM connections WHERE status = 'active' AND kind = 'mail'`));
  const m = await db.one(`SELECT COUNT(DISTINCT at::date)::int AS days, COALESCE(SUM(credits),0)::float8 AS c FROM ledger WHERE floor AND at > now() - interval '14 days'`);
  if (m.days >= 3) return { credits: m.c / m.days, measured: true, reps };
  return { credits: reps * (Number(s.budget.floor_per_rep_day) || 30), measured: false, reps };
}
export async function setBudget(monthly_usd, by = "person") {
  const f = await floorPerDay();
  const floorMonth = (f.credits * 30.5) / 100;
  monthly_usd = Math.max(0, Number(monthly_usd) || 0);
  // 0 = no budget: only the floor runs.
  if (monthly_usd > 0 && monthly_usd < floorMonth) throw fail(400, `${usd(monthly_usd)} a month is under the floor. Reading and organizing for ${f.reps} connected ${f.reps === 1 ? "person" : "people"} costs about ${usd(Math.ceil(floorMonth))} a month${f.measured ? "" : " (an estimate until 3 days are measured)"}.`);
  const s = await db.settings();
  await db.saveSettings({ budget: { ...s.budget, monthly_usd }, setup: { ...s.setup, budget: true } });
  await db.audit(by, "set_budget", null, null, { monthly_usd });
  return budgetState();
}
const monthStart = () => `${day().slice(0, 7)}-01`; // day 1 of this month in the app's timezone (the session timezone reads it)
const daysLeft = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate() - d.getUTCDate() + 1; };
export async function budgetState() {
  const s = await db.settings();
  const monthly = (Number(s.budget.monthly_usd) || 0) * 100;
  const f = await floorPerDay();
  const [spentMonth, floorMonth, today, todayRanked] = await Promise.all([db.spent(`at >= ?`, monthStart()), db.spent(`floor AND at >= ?`, monthStart()), db.spent(`at::date = CURRENT_DATE`), db.spent(`NOT floor AND at::date = CURRENT_DATE`)]);
  const left = daysLeft();
  // What is left for ranked work today = (budget − spent − floor still to come) ÷ days left. Unused share rolls on.
  const share = monthly ? Math.max(0, (monthly - spentMonth - f.credits * left) / left) : 0;
  return { monthly_credits: monthly, monthly_usd: Number(s.budget.monthly_usd) || 0, spent_month: spentMonth, floor_month: floorMonth, ranked_month: spentMonth - floorMonth,
    floor_per_day: f.credits, floor_measured: f.measured, reps: f.reps, days_left: left, day_share: share, spent_today: today, ranked_today: todayRanked, left_today: Math.max(0, share - todayRanked) };
}

// ---------- candidates ----------
async function scores() {
  const rows = await db.all(`SELECT * FROM job_scores`);
  const m = {};
  for (const [job, d] of Object.entries(JOB_DEFAULTS)) { const r = rows.find((x) => x.job === job); m[job] = { ...d, p: r?.runs >= 5 && r.p != null ? r.p : d.p, est: r?.runs >= 5 ? Math.max(0.05, r.credits / r.runs) : d.est, learned: r?.runs >= 5 }; }
  return m;
}
// One candidate for each (job, record). worth is in credits (cents): what moving this is worth.
export async function candidates() {
  const s = await db.settings();
  const [S, outs, stages] = [await scores(), (await outcomes()).map((o) => o.key), await db.all(`SELECT * FROM stages`)];
  const boost = (job) => (JOB_DEFAULTS[job].serves.some((k) => outs.includes(k)) ? 1.5 : 1);
  const avg = (await db.one(`SELECT AVG(amount)::float8 AS a FROM deals WHERE amount > 0`))?.a || 5000;
  const wr = (id) => stages.find((x) => x.id === id)?.win_rate ?? 0.1;
  const dealWorth = (d) => (Number(d.amount) || avg) * 100 * Math.max(0.03, wr(d.stage_id));
  const meetingWorth = Math.max(Number(s.meeting_worth) || 400, avg * 100 * (stages.find((x) => x.name === "Meeting held")?.win_rate ?? 0.25) * 0.5);
  const out = [];
  const add = (job, tbl, rec_id, title, reason, worth, pMul = 1) => { const j = S[job]; const p = Math.min(0.95, j.p * pMul * boost(job)); out.push({ job, tbl, rec_id, title, reason, p, worth, est: j.est, score: (p * worth) / j.est, dedupe: `${day()}:${job}:${tbl}:${rec_id}` }); };

  // Deals that need an email from us: they wrote and we did not answer, a promise is overdue, or the deal went quiet.
  for (const d of await db.all(`SELECT d.*, c.name AS company FROM deals d JOIN companies c ON c.id = d.company_id WHERE d.status = 'open'
      AND NOT EXISTS (SELECT 1 FROM drafts f WHERE f.deal_id = d.id AND f.created_at > now() - interval '4 days')`)) {
    const sig = await db.all(`SELECT type, text FROM signals WHERE deal_id = ? AND type IN ('awaiting_us','promise_overdue','stalled','no_next_meeting') AND at > now() - interval '10 days' ORDER BY weight DESC, at DESC`, d.id);
    if (!sig.length) continue;
    const top = sig[0];
    add("rescue", "deals", d.id, `Write the next email for ${d.company}`, top.text, dealWorth(d), top.type === "awaiting_us" ? 2.3 : top.type === "promise_overdue" ? 2 : top.type === "no_next_meeting" ? 1.2 : 0.8);
  }
  // Meetings in the next 36 hours with no prep yet.
  for (const m of await db.all(`SELECT a.id, a.subject, a.at, a.company_id, c.name AS company FROM activities a JOIN companies c ON c.id = a.company_id WHERE a.kind = 'meeting' AND a.at BETWEEN now() AND now() + interval '36 hours'
      AND c.status <> 'other' AND NOT EXISTS (SELECT 1 FROM activities p WHERE p.kind = 'prep' AND p.ext_id = 'prep:' || a.id)`)) {
    const d = await db.one(`SELECT * FROM deals WHERE company_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1`, m.company_id);
    add("meeting_prep", "activities", m.id, `Prepare "${clip(m.subject, 50)}" with ${m.company}`, `The meeting is on ${new Date(m.at).toISOString().slice(0, 16).replace("T", " ")} UTC.`, d ? dealWorth(d) : meetingWorth);
  }
  // New people who wrote to us in the last 3 days and got no answer and no draft.
  for (const p of await db.all(`SELECT p.id, p.name, p.email, c.name AS company, MIN(a.at) AS first FROM people p JOIN activities a ON a.person_id = p.id AND a.kind IN ('email','form') LEFT JOIN companies c ON c.id = p.company_id
      WHERE NOT p.is_private AND COALESCE(c.status, 'lead') IN ('lead','open')
      AND NOT EXISTS (SELECT 1 FROM activities o WHERE o.company_id = p.company_id AND o.at < now() - interval '4 days') GROUP BY p.id, c.name
      HAVING MIN(a.at) > now() - interval '3 days' AND BOOL_AND(a.direction = 'in') AND NOT EXISTS (SELECT 1 FROM drafts f WHERE f.person_id = p.id)`))
    add("lead_response", "people", p.id, `Answer ${p.name}${p.company ? ` (${p.company})` : ""}`, `New person; first wrote ${day(p.first)}; no answer yet.`, meetingWorth);
  // Outside signals: open and lost accounts not checked for 14 days.
  for (const c of await db.all(`SELECT c.id, c.name, MAX(d.amount) AS amount, MAX(d.stage_id) FILTER (WHERE d.status = 'open') AS stage_id, BOOL_OR(d.status = 'open') AS open FROM companies c JOIN deals d ON d.company_id = c.id
      WHERE (c.signals_at IS NULL OR c.signals_at < now() - interval '14 days') GROUP BY c.id LIMIT 300`))
    add("signals", "companies", c.id, `Check ${c.name} for funding, hiring and job changes`, c.open ? "Open deal; not checked in 14 days." : "Closed deal; a signal can reopen it.", c.open ? dealWorth(c) : avg * 100 * 0.05, c.open ? 1 : 0.6);
  // Missing data on people of open deals.
  for (const c of await db.all(`SELECT c.id, c.name, COUNT(*)::int AS n, MAX(d.amount) AS amount, MAX(d.stage_id) AS stage_id FROM companies c JOIN deals d ON d.company_id = c.id AND d.status = 'open' JOIN people p ON p.company_id = c.id AND p.title IS NULL AND p.enriched_at IS NULL AND NOT p.is_private GROUP BY c.id`))
    add("enrich", "companies", c.id, `Fill titles and company facts for ${c.name}`, `${c.n} ${c.n === 1 ? "person" : "people"} with no title on an open deal.`, dealWorth(c));
  // Learn from closed deals that were not read yet.
  const unread = await db.count(`SELECT COUNT(*)::int AS n FROM deals WHERE status IN ('won','lost') AND NOT learned`);
  if (unread >= 1 && (await db.count(`SELECT COUNT(*)::int AS n FROM deals WHERE status IN ('won','lost')`)) >= 2) add("winloss", null, 0, "Learn from won and lost deals", `${unread} closed deal${unread > 1 ? "s" : ""} not read yet.`, avg * 100 * 0.08 * unread);
  return out.sort((a, b) => b.score - a.score);
}

// Write today's plan: every candidate, ranked. Items of earlier days that never ran are dropped.
export async function plan() {
  const list = await candidates();
  await db.run(`DELETE FROM work_items WHERE status IN ('planned','skipped_budget') AND day <= CURRENT_DATE`);
  for (const w of list) await db.run(`INSERT INTO work_items (day, job, tbl, rec_id, title, reason, p, worth, est, score, dedupe) VALUES (CURRENT_DATE,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (dedupe) DO NOTHING`, w.job, w.tbl, w.rec_id, w.title, w.reason, w.p, w.worth, w.est, w.score, w.dedupe);
  return todayPlan();
}
export async function todayPlan() {
  const items = await db.all(`SELECT * FROM work_items WHERE day = CURRENT_DATE ORDER BY score DESC, id`);
  const b = await budgetState();
  // Walk the list the way work() will: an item runs when it fits in what is left of today's share.
  let left = b.left_today;
  for (const w of items) {
    if (w.status !== "planned") continue;
    if (b.monthly_credits && left >= w.est) left -= w.est; else w.cut = true;
  }
  const skipped = items.filter((w) => w.status === "skipped_budget" || w.cut);
  const byJob = {};
  for (const w of skipped) { (byJob[w.job] ||= { n: 0, est: 0 }); byJob[w.job].n++; byJob[w.job].est += w.est; }
  // "What more would buy": the skipped items, as a monthly amount.
  const more = Object.entries(byJob).sort((a, c) => c[1].est - a[1].est).map(([job, v]) => ({ job, label: JOB_LABEL[job], items: v.n, usd_month: Math.ceil((v.est * 30.5) / 100) }));
  return { items, budget: b, more, scores: await scorecard() };
}

// Do the plan from the top until today's share is used. force: run the given items now (a person or an agent asked).
export async function work({ ids = null, trigger = "schedule", note = () => {} } = {}) {
  const s = await db.settings();
  if (!ids && !(Number(s.budget.monthly_usd) > 0)) return { done: 0, skipped: 0, note: "No monthly budget is set, so only the floor runs." };
  // Work that a deploy or a crash cut off. Only one job runs at a time, so an item that still says "running" here
  // was left behind: it goes back in the list and its run is closed. Its outside calls keep the same ids (the
  // work item's id, not the run's), so doing it again does not make a second draft or pay twice.
  for (const w of await db.all(`SELECT id, run_id FROM work_items WHERE status = 'running'`)) {
    await db.update("work_items", w.id, { status: "planned" });
    if (w.run_id) await db.run(`UPDATE runs SET status = 'error', summary = 'Stopped before it ended. The work was started again.', ended_at = now() WHERE id = ? AND status = 'running'`, w.run_id);
  }
  const items = ids ? await db.all(`SELECT * FROM work_items WHERE id = ANY(?::int[]) AND status IN ('planned','skipped_budget','failed')`, ids) : await db.all(`SELECT * FROM work_items WHERE day = CURRENT_DATE AND status = 'planned' ORDER BY score DESC, id`);
  let done = 0, skipped = 0, failed = 0;
  for (const w of items) {
    const b = await budgetState();
    if (!ids && b.left_today < w.est) { await db.update("work_items", w.id, { status: "skipped_budget" }); skipped++; continue; }
    if (ids && b.monthly_credits && b.spent_month + w.est > b.monthly_credits) { await db.update("work_items", w.id, { status: "skipped_budget" }); skipped++; continue; }
    const run_id = await startRun(w.job, trigger);
    await db.update("work_items", w.id, { status: "running", run_id });
    try {
      const result = await JOBS[w.job](w, run_id);
      const r = await db.byId("runs", run_id);
      await db.run(`UPDATE work_items SET status = 'done', result = ?::jsonb, credits = ?, done_at = now() WHERE id = ?`, JSON.stringify(result || {}), r.credits, w.id);
      await endRun(run_id, `${w.title}${result?.skipped ? ` (skipped: ${result.skipped})` : ""}`);
      await db.run(`INSERT INTO job_scores (job, runs, credits) VALUES (?, 1, ?) ON CONFLICT (job) DO UPDATE SET runs = job_scores.runs + 1, credits = job_scores.credits + EXCLUDED.credits, updated_at = now()`, w.job, r.credits);
      done++;
    } catch (e) {
      failed++;
      await db.update("work_items", w.id, { status: "failed", result: { error: clip(e.message, 300) } });
      await step(run_id, `Failed: ${clip(e.message, 200)}`);
      await endRun(run_id, `${w.title}: failed`, "error");
    }
    note(`${done} done · ${skipped} over budget${failed ? ` · ${failed} failed` : ""}`);
  }
  return { done, skipped, failed };
}

// ---------- learning ----------
// What happened after each piece of work: a reply, a meeting, a stage move. The share that paid becomes the job's p.
export async function learn() {
  for (const w of await db.all(`SELECT w.*, d.company_id AS deal_company FROM work_items w LEFT JOIN deals d ON w.tbl = 'deals' AND d.id = w.rec_id WHERE w.status = 'done' AND w.outcome IS NULL AND w.done_at < now() - interval '2 days' AND w.job IN ('rescue','lead_response','meeting_prep')`)) {
    const co = w.tbl === "deals" ? w.deal_company : w.tbl === "people" ? (await db.byId("people", w.rec_id))?.company_id : (await db.byId("activities", w.rec_id))?.company_id;
    let outcome = "none";
    if (co) {
      const reply = await db.one(`SELECT 1 AS x FROM activities WHERE company_id = ? AND kind = 'email' AND direction = 'in' AND at > ? AND at < ?::timestamptz + interval '7 days' LIMIT 1`, co, w.done_at, w.done_at);
      const mtg = await db.one(`SELECT 1 AS x FROM activities WHERE company_id = ? AND kind = 'meeting' AND created_at > ? AND at > ? LIMIT 1`, co, w.done_at, w.done_at);
      const moved = await db.one(`SELECT 1 AS x FROM field_history h JOIN deals d ON d.id = h.rec_id AND h.tbl = 'deals' WHERE d.company_id = ? AND h.field = 'stage_id' AND h.at > ? AND NOT h.undone LIMIT 1`, co, w.done_at);
      outcome = moved ? "stage_moved" : mtg ? "meeting" : reply ? "reply" : Date.now() - new Date(w.done_at) > 7 * 864e5 ? "none" : null;
    }
    if (outcome === null) continue;
    await db.update("work_items", w.id, { outcome });
    if (outcome !== "none") await db.run(`UPDATE job_scores SET wins = wins + 1 WHERE job = ?`, w.job);
  }
  // p = (wins + prior × 5) ÷ (runs + 5): the starting estimate fades as real results come in.
  for (const r of await db.all(`SELECT * FROM job_scores`)) if (JOB_DEFAULTS[r.job]) await db.run(`UPDATE job_scores SET p = ?, updated_at = now() WHERE job = ?`, (r.wins + JOB_DEFAULTS[r.job].p * 5) / (r.runs + 5), r.job);
  return scorecard();
}
export async function scorecard() {
  const rows = await db.all(`SELECT * FROM job_scores`);
  const outc = await db.all(`SELECT job, outcome, COUNT(*)::int AS n FROM work_items WHERE outcome IS NOT NULL AND outcome <> 'none' GROUP BY 1, 2`);
  return Object.keys(JOB_DEFAULTS).map((job) => { const r = rows.find((x) => x.job === job) || {}; return { job, label: JOB_LABEL[job], runs: r.runs || 0, credits: r.credits || 0, wins: r.wins || 0, p: r.runs >= 5 && r.p != null ? r.p : JOB_DEFAULTS[job].p, estimate: !(r.runs >= 5), results: Object.fromEntries(outc.filter((o) => o.job === job).map((o) => [o.outcome, o.n])) }; });
}
