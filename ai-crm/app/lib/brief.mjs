// The morning brief: what it saw, what it did, what it cost, what changed in the pipeline, its questions, and
// "Your 3" — the three things only a person can do today. The facts come from SQL; one small model call
// writes the headline. The same brief shows on the home page and (optional) goes to Slack.
import * as db from "./db.mjs";
import { chatJson, FAST } from "./tools.mjs";
import { budgetState, scorecard } from "./planner.mjs";
import { day, clip, usd, onlyKnownNumbers } from "./util.mjs";

// Spend is often cents: show them.
const usd2 = (n) => (n >= 100 ? usd(n) : `$${Number(n).toFixed(2)}`);

export async function facts(since = new Date(Date.now() - 864e5)) {
  const [saw, runs, changes, newDeals, pipeline, asks, drafts, meetings, awaiting, b, pb, conns, stalled] = await Promise.all([
    db.all(`SELECT kind, COUNT(*)::int AS n FROM activities WHERE created_at > ? AND kind IN ('email','meeting','transcript') GROUP BY 1`, since),
    db.all(`SELECT job, COUNT(*)::int AS n, COALESCE(SUM(credits),0)::float8 AS credits FROM runs WHERE started_at > ? AND undone_at IS NULL GROUP BY 1`, since),
    db.all(`SELECT h.id, h.field, h.old, h.new, h.proof, h.at, d.id AS deal_id, d.name AS deal, c.name AS company, so.name AS old_stage, sn.name AS new_stage FROM field_history h JOIN deals d ON d.id = h.rec_id AND h.tbl = 'deals' JOIN companies c ON c.id = d.company_id
      LEFT JOIN stages so ON so.id = CASE WHEN h.field = 'stage_id' THEN (h.old #>> '{}')::int END LEFT JOIN stages sn ON sn.id = CASE WHEN h.field = 'stage_id' THEN (h.new #>> '{}')::int END
      WHERE h.at > ? AND NOT h.undone AND h.field = 'stage_id' AND h.by = 'employee' ORDER BY h.id DESC LIMIT 12`, since),
    db.all(`SELECT d.id, d.name, c.name AS company FROM deals d JOIN companies c ON c.id = d.company_id WHERE d.created_at > ? ORDER BY d.id DESC LIMIT 8`, since),
    db.one(`SELECT COUNT(*) FILTER (WHERE status = 'open')::int AS open, COALESCE(SUM(amount) FILTER (WHERE status = 'open'),0)::float8 AS value, COUNT(*) FILTER (WHERE status = 'open' AND health IN ('stalled','at_risk'))::int AS at_risk,
      COUNT(*) FILTER (WHERE status = 'won' AND closed_at > date_trunc('month', now()))::int AS won_month, COALESCE(SUM(amount) FILTER (WHERE status = 'won' AND closed_at > date_trunc('month', now())),0)::float8 AS won_value FROM deals`),
    db.all(`SELECT id, question, context, options, tbl, rec_id, kind FROM asks WHERE status = 'open' ORDER BY id DESC LIMIT 5`),
    db.all(`SELECT f.id, f.kind, f.subject, f.to_email, f.status, f.why, f.deal_id, f.company_id, f.person_id, c.name AS company, d.amount, COALESCE(st.win_rate, 0.1) AS wr FROM drafts f LEFT JOIN companies c ON c.id = f.company_id LEFT JOIN deals d ON d.id = f.deal_id LEFT JOIN stages st ON st.id = d.stage_id
      WHERE f.status IN ('in_mailbox','local') AND f.created_at > now() - interval '5 days' ORDER BY COALESCE(d.amount, 0) * COALESCE(st.win_rate, 0.1) DESC, f.id DESC LIMIT 8`),
    db.all(`SELECT a.id, a.subject, a.at, a.company_id, c.name AS company, p.body AS prep, p.id AS prep_id FROM activities a JOIN companies c ON c.id = a.company_id LEFT JOIN activities p ON p.kind = 'prep' AND p.ext_id = 'prep:' || a.id
      WHERE a.kind = 'meeting' AND a.at BETWEEN now() AND now() + interval '30 hours' AND c.status <> 'other' ORDER BY a.at LIMIT 6`),
    db.all(`SELECT d.id, d.name, d.amount, c.name AS company, g.text FROM signals g JOIN deals d ON d.id = g.deal_id AND d.status = 'open' JOIN companies c ON c.id = d.company_id WHERE g.type = 'awaiting_us' AND g.at > now() - interval '5 days'
      AND NOT EXISTS (SELECT 1 FROM drafts f WHERE f.deal_id = d.id AND f.created_at > g.at) ORDER BY d.amount DESC NULLS LAST LIMIT 4`),
    budgetState(), db.one(`SELECT version, body, created_at FROM playbooks ORDER BY version DESC LIMIT 1`),
    db.count(`SELECT COUNT(*)::int AS n FROM connections WHERE status = 'active'`),
    db.all(`SELECT d.id, d.name, d.amount, c.name AS company, d.why FROM deals d JOIN companies c ON c.id = d.company_id WHERE d.status = 'open' AND d.health = 'stalled' ORDER BY d.amount DESC NULLS LAST LIMIT 5`),
  ]);
  const spent = await db.one(`SELECT COALESCE(SUM(credits),0)::float8 AS c, COALESCE(SUM(credits) FILTER (WHERE floor),0)::float8 AS floor FROM ledger WHERE at > ?`, since);
  return { since, saw: Object.fromEntries(saw.map((r) => [r.kind, r.n])), runs, changes, newDeals, pipeline, asks, drafts, meetings, awaiting, stalled, budget: b, spent, playbook: pb, connections: conns };
}

// The three things only a person can do, most valuable first: answer its questions, send what it drafted,
// walk into a meeting prepared, call the buyer it could not reach by mail.
export function your3(f) {
  const kinds = { draft: [], meeting: [], ask: [], reply: [], stalled: [] };
  for (const d of f.drafts) kinds.draft.push({ score: (Number(d.amount) || 3000) * d.wr, kind: "draft", title: `Send the draft to ${d.company || d.to_email}`, why: d.why || "A reply is ready.", where: d.status === "in_mailbox" ? "It is in your mailbox drafts." : "Open the record to read and copy it.", tbl: d.deal_id ? "deals" : d.person_id ? "people" : "companies", rec_id: d.deal_id || d.person_id || d.company_id, draft_id: d.id });
  for (const m of f.meetings) kinds.meeting.push({ score: -new Date(m.at), kind: "meeting", at: m.at, title: `${m.subject}`, why: m.prep || "No prep yet (it is in today's plan).", where: m.prep_id ? "The prep is on the record." : "", tbl: "companies", rec_id: m.company_id });
  for (const a of f.asks) kinds.ask.push({ score: a.id, kind: "ask", title: a.question, why: a.context || "The records do not decide this.", where: "", ask_id: a.id, options: a.options, tbl: a.tbl, rec_id: a.rec_id });
  for (const d of f.awaiting) kinds.reply.push({ score: Number(d.amount) || 3000, kind: "reply", title: `Answer ${d.company}`, why: d.text, where: "", tbl: "deals", rec_id: d.id });
  for (const d of f.stalled) kinds.stalled.push({ score: Number(d.amount) || 3000, kind: "stalled", title: `Call ${d.company}: the deal is stalled`, why: d.why || "No contact for a long time.", where: "", tbl: "deals", rec_id: d.id });
  for (const k of Object.keys(kinds)) kinds[k].sort((a, b) => b.score - a.score);
  const out = [], seen = new Set();
  for (let round = 0; round < 4 && out.length < 3; round++) for (const k of Object.keys(kinds)) {
    const x = kinds[k][round];
    if (!x || out.length >= 3) continue;
    const key = `${x.tbl}:${x.rec_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push((({ score, ...r }) => r)(x));
  }
  return out;
}

export async function writeBrief({ run_id = null, send = true } = {}) {
  const f = await facts();
  const three = your3(f);
  const did = f.runs.filter((r) => !["hourly", "capture", "organize", "brief", "daily", "weekly", "sample", "merge", "backfill", "import"].includes(r.job));
  const lines = {
    saw: `${f.saw.email || 0} emails, ${f.saw.meeting || 0} meetings and ${f.saw.transcript || 0} meeting notes came in.`,
    did: [...f.newDeals.map((d) => `New deal: ${d.name} (${d.company})`), ...f.changes.filter((c) => c.field === "stage_id").map((c) => `${c.company}: ${c.old_stage || "?"} → ${c.new_stage || "?"}${c.proof ? ` — "${clip(c.proof, 90)}"` : ""}`),
      ...did.map((r) => `${r.n} × ${r.job.replace(/_/g, " ")}`)].slice(0, 10),
    cost: `${usd2(f.spent.c / 100)} since yesterday (${usd2(f.spent.floor / 100)} to read and organize). ${f.budget.monthly_usd ? `${usd2(f.budget.spent_month / 100)} of ${usd(f.budget.monthly_usd)} used this month.` : "No monthly budget is set, so only reading and organizing run."}`,
    pipeline: `${f.pipeline.open} open deals worth ${usd(f.pipeline.value)}; ${f.pipeline.at_risk} at risk; ${f.pipeline.won_month} won this month (${usd(f.pipeline.won_value)}).`,
  };
  let headline = f.pipeline.open ? `${f.pipeline.open} open deals, ${f.pipeline.at_risk} need attention.` : "Connect a mailbox and I will start building your pipeline.";
  if (f.pipeline.open || f.saw.email) {
    const facts = JSON.stringify({ lines, your3: three.map((t) => ({ do: t.title, why: t.why })) });
    try {
      const { data, credits } = await chatJson({ model: FAST, maxTokens: 200, tag: "brief", system: `You are a CRM employee writing the first line of your morning report to your manager. One sentence, plain words, under 22 words: the single most important thing the manager must do or know today. Use only names and numbers that are in the data; do not add, sum or round numbers. No greeting. JSON: {"headline":""}`,
        prompt: facts });
      await db.spend({ run_id, what: "brief", credits, floor: true });
      // A headline with a number that is not in the facts is dropped: the plain one stays.
      if (data.headline && onlyKnownNumbers(data.headline, facts)) headline = clip(data.headline, 200);
    } catch {}
  }
  const body = { day: day(), headline, ...lines, your3: three, asks: f.asks, estimates: !f.budget.floor_measured || (await scorecard()).every((j) => j.estimate), playbook_version: f.playbook?.version || null };
  await db.run(`INSERT INTO briefs (day, body) VALUES (CURRENT_DATE, ?::jsonb) ON CONFLICT (day) DO UPDATE SET body = EXCLUDED.body, created_at = now()`, JSON.stringify(body));
  if (send) await toSlack(body).catch((e) => console.error("slack:", e.message));
  return body;
}
async function toSlack(b) {
  const s = await db.settings();
  if (!/^https:\/\/hooks\.slack\.com\//.test(s.slack_webhook || "")) return;
  const text = [`*${b.headline}*`, b.saw, ...(b.did.length ? ["*What I did*", ...b.did.map((x) => `• ${x}`)] : []), `*Pipeline* ${b.pipeline}`, `*Cost* ${b.cost}`,
    ...(b.your3.length ? ["*Your 3*", ...b.your3.map((t, i) => `${i + 1}. ${t.title} — ${t.why}`)] : [])].join("\n");
  const r = await fetch(s.slack_webhook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  if (r.ok) await db.run(`UPDATE briefs SET sent_at = now() WHERE day = CURRENT_DATE`);
}
export async function latestBrief() {
  const b = await db.one(`SELECT day, body, sent_at, created_at FROM briefs ORDER BY day DESC LIMIT 1`);
  const f = await facts();
  // Your 3 and the questions are live: they change as soon as a person acts.
  return { brief: b?.body || null, written_at: b?.created_at || null, live: { your3: your3(f), asks: f.asks, pipeline: f.pipeline, budget: f.budget, drafts: f.drafts, meetings: f.meetings, connections: f.connections, playbook: f.playbook } };
}
