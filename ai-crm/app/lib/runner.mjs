// Job queue: UI, CLI, MCP and cron only enqueue; the worker in the web service runs jobs, one at a time.
// One at a time holds for the whole system, not for one process: the database lets only one job row be
// 'running' (unique index jobs_one_running), so a job run from the CLI and a job of the web worker never read
// the same unread mail or pick the same planned work together. The one that cannot start waits its turn.
// A running job heartbeats; after 5 minutes without one (deploy, crash) it is queued again.
//
// Kinds: hourly (capture + organize) · daily (capture, organize, plan, work, brief, learn) · weekly (learn, win/loss)
//        capture · organize · backfill · plan · work · brief · import
import * as db from "./db.mjs";
import { captureAll, backfill } from "./capture.mjs";
import { organizeAll } from "./organize.mjs";
import { plan, work, learn } from "./planner.mjs";
import { writeBrief } from "./brief.mjs";
import { startRun, endRun, step } from "./records.mjs";
import { refresh } from "./connect.mjs";
import { importCrm } from "./import.mjs";

export async function enqueue({ kind, payload = {} }) {
  const r = await db.run(`INSERT INTO jobs (kind, payload, status) VALUES (?, ?::jsonb, 'queued') ON CONFLICT (kind, md5(payload::text)) WHERE status IN ('queued', 'running') DO NOTHING RETURNING id`, kind, JSON.stringify(payload));
  if (r.rows[0]) return r.rows[0].id;
  const busy = await db.one(`SELECT id FROM jobs WHERE kind = ? AND status IN ('queued','running') AND payload = ?::jsonb ORDER BY id LIMIT 1`, kind, JSON.stringify(payload));
  return busy ? busy.id : enqueue({ kind, payload });
}

const HANDLERS = {
  async capture(job, note, run_id) { await refresh(); const c = await captureAll({ run_id, note }); return `${c.mail} emails, ${c.meetings} meetings, ${c.notes} meeting notes${c.errors.length ? ` · ${c.errors.join("; ")}` : ""}`; },
  async organize(job, note, run_id) { const o = await organizeAll({ run_id, note, max: Number(job.payload.max) || 60 }); return `${o.companies} companies read${o.left ? `, ${o.left} left` : ""}`; },
  async hourly(job, note, run_id) {
    await refresh();
    const c = await captureAll({ run_id, note });
    const o = await organizeAll({ run_id, note });
    return `${c.mail} emails, ${c.meetings} meetings, ${c.notes} notes · ${o.companies} companies read${c.errors.length ? ` · ${c.errors.join("; ")}` : ""}`;
  },
  async backfill(job, note, run_id) {
    await refresh();
    const months = Math.max(1, Math.min(24, Number(job.payload.months) || (await db.settings()).backfill_months));
    const c = await backfill({ months, max: Number(job.payload.max) || 600, run_id, note });
    let read = 0, left = 1;
    // Read everything that came in, newest companies first.
    for (let i = 0; i < 40 && left; i++) { const o = await organizeAll({ run_id, max: 80, note: (t) => note(`organizing · ${t}`) }); read += o.companies; left = o.left; if (!o.companies) break; }
    await writeBrief({ run_id, send: false });
    return `${months} months: ${c.mail} emails, ${c.meetings} meetings, ${c.notes} notes · ${read} companies read${c.errors.length ? ` · ${c.errors.join("; ")}` : ""}`;
  },
  async plan() { const p = await plan(); return `${p.items.length} possible pieces of work today`; },
  async work(job, note) { const w = await work({ ids: job.payload.ids || null, trigger: job.payload.trigger || "person", note }); return `${w.done} done, ${w.skipped} over budget${w.failed ? `, ${w.failed} failed` : ""}`; },
  async brief(job, note, run_id) { const b = await writeBrief({ run_id }); return b.headline; },
  async daily(job, note, run_id) {
    await refresh();
    const c = await captureAll({ run_id, note });
    const o = await organizeAll({ run_id, note });
    await learn();
    const p = await plan();
    const w = await work({ trigger: "schedule", note });
    const b = await writeBrief({ run_id });
    return `${c.mail} emails · ${o.companies} companies read · ${p.items.length} ranked, ${w.done} done, ${w.skipped} over budget · brief: ${b.headline}`;
  },
  async weekly(job, note, run_id) {
    const s = await learn();
    const n = await db.count(`SELECT COUNT(*)::int AS n FROM deals WHERE status IN ('won','lost') AND NOT learned`);
    await step(run_id, `Scorecards updated for ${s.filter((x) => x.runs).length} jobs; ${n} closed deals to learn from`);
    return `scorecards updated`;
  },
  async import(job, note, run_id) { const r = await importCrm({ connection_id: job.payload.connection_id, dry: !!job.payload.dry, limit: Number(job.payload.limit) || 200, run_id, note }); return r.summary; },
};
export const KINDS = Object.keys(HANDLERS);

async function runJob(job) {
  let last = 0;
  const note = (t) => { if (Date.now() - last > 1500) { last = Date.now(); db.run(`UPDATE jobs SET note = ?, heartbeat_at = now() WHERE id = ?`, String(t).slice(0, 300), job.id).catch(() => {}); } };
  const beat = setInterval(() => db.run(`UPDATE jobs SET heartbeat_at = now() WHERE id = ?`, job.id).catch(() => {}), 20_000);
  const run_id = ["plan", "work"].includes(job.kind) ? null : await startRun(job.kind, job.payload.trigger || "schedule");
  try {
    const summary = await HANDLERS[job.kind](job, note, run_id);
    if (run_id) await endRun(run_id, summary);
    await db.run(`UPDATE jobs SET status = 'done', note = ?, finished_at = now() WHERE id = ?`, String(summary).slice(0, 500), job.id);
  } catch (e) {
    console.error(`job ${job.id} ${job.kind}:`, e);
    if (run_id) await endRun(run_id, String(e.message), "error");
    await db.run(`UPDATE jobs SET status = 'error', error = ?, finished_at = now() WHERE id = ?`, String(e.message).slice(0, 800), job.id);
  } finally { clearInterval(beat); }
}
const CLAIM = `UPDATE jobs SET status = 'running', started_at = now(), heartbeat_at = now() WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND (?::int IS NULL OR id = ?) ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`;
const CLAIM_LITE = `UPDATE jobs SET status = 'running', started_at = now(), heartbeat_at = now() WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND (?::int IS NULL OR id = ?) ORDER BY id LIMIT 1) RETURNING *`;
const STALE = `UPDATE jobs SET status = 'queued', note = 'restarted' WHERE status = 'running' AND heartbeat_at < now() - interval '5 minutes'`;
// Take one queued job (a given one, or the oldest). Returns null when there is none, or when another job is
// running anywhere: the database refuses a second 'running' row.
async function claim(id = null) {
  await db.run(STALE);
  try { return (await db.one(db.isPool() ? CLAIM : CLAIM_LITE, id, id)) || null; }
  catch (e) { if (e.code === "23505" || /jobs_one_running/.test(String(e.message))) return null; throw e; }
}
export function startWorker({ pollMs = 2000 } = {}) {
  let busy = false, stopped = false;
  const loop = async () => {
    if (stopped) return;
    try { if (!busy) { const job = await claim(); if (job) { busy = true; runJob(job).finally(() => { busy = false; }); } } }
    catch (e) { console.error("worker:", e.message); }
    setTimeout(loop, pollMs);
  };
  loop();
  return { stop: () => { stopped = true; } };
}
// Run one job in this process and come back when it has ended. When the job cannot start here (the web worker
// took it, or another job is running), wait for it: the caller always gets the finished job, never a running one.
export async function runInline(id, { timeoutMs = 60 * 60_000, pollMs = 2000 } = {}) {
  const t0 = Date.now();
  for (;;) {
    const job = await claim(id);
    if (job) { await runJob(job); return db.byId("jobs", id); }
    const j = await db.byId("jobs", id);
    if (!j || ["done", "error"].includes(j.status) || Date.now() - t0 > timeoutMs) return j;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
export async function waitJob(id, { onNote, timeoutMs = 60 * 60_000 } = {}) {
  const t0 = Date.now();
  let last = "";
  for (;;) {
    const j = await db.byId("jobs", id);
    if (j.note && j.note !== last && onNote) { last = j.note; onNote(j.note); }
    if (["done", "error"].includes(j.status) || Date.now() - t0 > timeoutMs) return j;
    await new Promise((r) => setTimeout(r, 2000));
  }
}
