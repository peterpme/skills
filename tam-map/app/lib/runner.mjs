// Job queue (same model as Plays): UI, CLI and cron only enqueue; the worker in the web service runs
// jobs. Running jobs heartbeat; after 5 min without one (deploy, crash) they are queued again, and
// tool idempotency keys make the replayed calls free.
//
// Kinds: setup · segment (build TAM) · enrich · signals · fit (AI fit) · rescore · today (outbound list) · daily (cron)
import * as db from "./db.mjs";
import { lanes } from "./tools.mjs";
import { sourceById } from "./sources.mjs";
import { buildIcp } from "./icp.mjs";
import { geocode } from "./geo.mjs";
import * as sig from "./signals.mjs";
import * as outbound from "./outbound.mjs";

export const TEST_SIZE = 25;
export const DEFAULT_BUDGET = 100; // credits per job unless the caller sets one (1 credit = 1¢)
export const COLLECTORS = ["hiring", "news", "custom", "buyers", "feeds", "job_change"];
const LANES = 4;

// One vendor error (one account, one collector) must not stop a job: count it, keep going, report it in the note.
function errorLog() {
  const errs = {};
  return {
    async safe(name, fn) {
      try { return await fn(); }
      catch (e) { const x = (errs[name] ||= { n: 0, msg: "" }); x.n++; x.msg = String(e?.message || e).slice(0, 120); console.error(`${name}:`, x.msg); }
    },
    note: () => Object.entries(errs).map(([k, v]) => ` · ${k} failed ${v.n}× (${v.msg})`).join(""),
  };
}

export async function enqueue({ ws_id, kind, payload = {} }) {
  const busy = await db.one(`SELECT id FROM jobs WHERE ws_id = ? AND kind = ? AND status IN ('queued','running') AND payload::text = ?`, ws_id, kind, JSON.stringify(payload));
  if (busy) return busy.id;
  return db.insert("jobs", { ws_id, kind, payload, status: "queued" });
}

// Accounts a job works on: explicit ids, or the top of the ranked list filtered by tier.
async function scope(ws, p, extraWhere = "TRUE") {
  if (Array.isArray(p.ids) && p.ids.length) return db.all(`SELECT * FROM accounts WHERE ws_id = ? AND id = ANY(?::int[]) AND ${extraWhere}`, ws.id, p.ids.map(Number));
  const where = [`ws_id = ?`, extraWhere], args = [ws.id];
  if (p.tiers?.length) { where.push(`tier = ANY(?::text[])`); args.push(p.tiers); }
  if (p.segment) { where.push(`segments @> ?::jsonb`); args.push(JSON.stringify([Number(p.segment)])); }
  return db.all(`SELECT * FROM accounts WHERE ${where.join(" AND ")} ORDER BY priority DESC, id LIMIT ?`, ...args, Math.min(Number(p.limit) || TEST_SIZE, 5000));
}

const HANDLERS = {
  async setup(job, ws, note) {
    note("Reading the website and writing the ICP…");
    const icp = await buildIcp(ws, { notes: job.payload.notes, reset: !!job.payload.reset, job_id: job.id });
    return `ICP ready: ${icp.business || ""}`;
  },

  // Build TAM from one segment, then score it. Test = first 25 companies.
  async segment(job, ws, note, guard) {
    const seg = await db.one(`SELECT * FROM segments WHERE id = ? AND ws_id = ?`, job.payload.segment_id, ws.id);
    if (!seg) throw new Error("Segment was deleted.");
    const src = sourceById[seg.source];
    await db.update("segments", seg.id, { status: "running" });
    try {
      note(`Searching ${src.name}…`);
      const r = await src.fetch(seg.inputs, { limit: job.payload.mode === "all" ? undefined : TEST_SIZE, key: `seg-${seg.id}-j${job.id}` });
      await db.spend({ ws_id: ws.id, job_id: job.id, what: `source: ${seg.source}`, credits: r.credits });
      let added = 0;
      for (const it of r.items) {
        const u = await db.upsertAccount(ws.id, it, seg.id);
        if (u.created) added++;
        if (it.status && it.status !== "NEW") await db.update("accounts", u.id, { status: it.status });
        await sig.trafficSignal(ws, await db.account(u.id));
      }
      const found = await db.count(`SELECT COUNT(*)::int AS n FROM accounts WHERE ws_id = ? AND segments @> ?::jsonb`, ws.id, JSON.stringify([seg.id]));
      await db.update("segments", seg.id, { status: job.payload.mode === "all" ? "done" : "tested", found, last_run: new Date() });
      note("Placing accounts on the map…");
      await geocode(ws, { job_id: job.id });
      if (job.payload.fit !== false && r.items.length && guard.left() > 2) {
        note("AI fit scoring…");
        const fresh = await db.all(`SELECT * FROM accounts WHERE ws_id = ? AND fit_llm IS NULL AND segments @> ?::jsonb ORDER BY id LIMIT 500`, ws.id, JSON.stringify([seg.id]));
        await sig.llmFit(ws, fresh, { job_id: job.id });
      }
      await sig.rescoreAll(ws);
      return `${r.items.length} companies (${added} new)${r.total ? ` of ${r.total.toLocaleString("en-US")} that match` : ""}`;
    } catch (e) { await db.update("segments", seg.id, { status: "error" }); throw e; }
  },

  async enrich(job, ws, note, guard) {
    const p = job.payload;
    const accts = await scope(ws, p, p.force ? "TRUE" : "(enriched_at IS NULL OR enriched_at < now() - interval '30 days')");
    let n = 0, s = 0;
    const E = errorLog();
    await lanes(accts, LANES, async (a) => {
      if (guard.left() < 1) return;
      const r = await E.safe("enrich", () => sig.enrich(ws, a, { job_id: job.id, key: `enr-${a.id}-${new Date().toISOString().slice(0, 7)}` }));
      if (!r) return;
      n++; s += r.signals || 0;
      note(`${n}/${accts.length} enriched · ${s} signals · ${guard.used().toFixed(1)} credits`);
    });
    await geocode(ws, { job_id: job.id });
    await sig.rescoreAll(ws);
    return `${n} enriched, ${s} new signals${guard.left() < 1 ? " (stopped at budget)" : ""}${E.note()}`;
  },

  async signals(job, ws, note, guard) {
    const p = job.payload;
    const types = (p.types?.length ? p.types : ["hiring", "news", "custom", "buyers", "feeds"]).filter((t) => COLLECTORS.includes(t));
    const out = [], E = errorLog();
    const wk = new Date().toISOString().slice(0, 10);
    if (types.includes("feeds")) { note("Funding + M&A feeds…"); const r = await E.safe("feeds", () => sig.feeds(ws, { job_id: job.id, key: `feeds-${ws.id}-${wk}` })); if (r) out.push(`feeds ${r.signals}`); }
    if (types.includes("job_change") && guard.left() > 4) { note("Champion job changes…"); const r = await E.safe("job changes", () => sig.jobChanges(ws, { job_id: job.id, key: `jc-${wk.slice(0, 7)}` })); if (r) out.push(`job changes ${r.signals}`); }
    const accts = await scope(ws, p);
    if (types.includes("news")) {
      note(`News for ${accts.length} accounts…`);
      const take = accts.slice(0, Math.max(0, Math.floor(guard.left() / 0.15)));
      const r = await E.safe("news", () => sig.news(ws, take, { job_id: job.id, key: `news-${wk}` }));
      if (r) out.push(`news ${r.signals}`);
    }
    let n = 0;
    const qs = types.includes("custom") ? (ws.settings?.custom || []).filter((q) => q.question && q.on !== false) : [];
    await lanes(accts, LANES, async (a) => {
      if (guard.left() < 1) return;
      if (types.includes("hiring")) {
        if (!a.apollo_id && !a.enriched_at) await E.safe("enrich", () => sig.enrich(ws, a, { job_id: job.id, key: `enr-${a.id}-${wk.slice(0, 7)}` }));
        await E.safe("hiring", async () => sig.hiring(ws, await db.account(a.id), { job_id: job.id, key: `hire-${a.id}-${wk}` }));
      }
      for (const q of qs) if (guard.left() >= 1) await E.safe("custom", () => sig.custom(ws, a, q, { job_id: job.id, key: `cq-${a.id}-${q.id}-${wk.slice(0, 7)}` }));
      if (types.includes("buyers")) await E.safe("buyers", () => sig.buyers(ws, a, { job_id: job.id, key: `buy-${a.id}-${wk.slice(0, 7)}` }));
      await db.update("accounts", a.id, { signals_at: new Date() });
      n++;
      note(`${n}/${accts.length} accounts · ${guard.used().toFixed(1)} credits`);
    });
    await sig.rescoreAll(ws);
    return `${n} accounts checked (${types.join(", ")}). ${out.join(" · ")}${guard.left() < 1 ? " · stopped at budget" : ""}${E.note()}`;
  },

  async fit(job, ws, note) {
    const accts = await scope(ws, { ...job.payload, limit: job.payload.limit || 2000 }, job.payload.all ? "TRUE" : "fit_llm IS NULL");
    note(`AI fit for ${accts.length} accounts…`);
    const n = await sig.llmFit(ws, accts, { job_id: job.id });
    await sig.rescoreAll(ws);
    return `${n} accounts scored`;
  },

  // Today's outbound list: picks, contacts, drafts. Sends nothing.
  async today(job, ws, note, guard) {
    const r = await outbound.buildToday(ws, { job_id: job.id, limit: job.payload.limit, guard, note });
    return r.note;
  },

  async rescore(job, ws) { await geocode(ws, { job_id: job.id }); return `${await sig.rescoreAll(ws)} accounts scored`; },

  // Cron (daily, see graphed.yaml): feeds for everyone, then refresh the top tiers inside the daily budget.
  async daily(job, ws, note, guard) {
    const s = ws.settings || {};
    if (s.daily === false) return "daily refresh is off for this workspace (ICP & signals → Daily refresh)";
    note("Feeds…");
    await sig.feeds(ws, { job_id: job.id, key: `feeds-${ws.id}-${new Date().toISOString().slice(0, 10)}` });
    const tiers = s.refreshTiers?.length ? s.refreshTiers : ["A", "B"];
    const days = Number(s.refreshDays) || 7;
    const due = await db.all(`SELECT id FROM accounts WHERE ws_id = ? AND tier = ANY(?::text[]) AND (signals_at IS NULL OR signals_at < now() - (? || ' days')::interval) ORDER BY priority DESC LIMIT 500`, ws.id, tiers, String(days));
    const fresh = await db.all(`SELECT id FROM accounts WHERE ws_id = ? AND enriched_at IS NULL AND tier = ANY(?::text[]) ORDER BY priority DESC LIMIT 200`, ws.id, tiers);
    if (fresh.length && guard.left() > 1) await HANDLERS.enrich({ ...job, payload: { ids: fresh.map((x) => x.id) } }, ws, note, guard);
    if (due.length && guard.left() > 1) await HANDLERS.signals({ ...job, payload: { ids: due.map((x) => x.id), types: (s.dailyTypes || ["hiring", "news", "custom"]) } }, ws, note, guard);
    if (s.champions?.length && new Date().getDay() === 1) await sig.jobChanges(ws, { job_id: job.id, key: `jc-${new Date().toISOString().slice(0, 10)}` });
    await sig.rescoreAll(ws);
    let today = "";
    if (outbound.settingsOf(ws).auto && guard.left() > 5) { note("Today's list…"); today = ` · today: ${(await outbound.buildToday(ws, { job_id: job.id, guard, note })).note}`; }
    return `daily: ${fresh.length} enriched, ${due.length} refreshed${today}, ${guard.used().toFixed(1)} credits`;
  },
};

async function runJob(job) {
  const note = (n) => db.update("jobs", job.id, { note: String(n).slice(0, 300), heartbeat_at: new Date() }).catch(() => {});
  const beat = setInterval(() => db.update("jobs", job.id, { heartbeat_at: new Date() }).catch(() => {}), 30_000);
  const ws = await db.workspace(job.ws_id);
  const cap = Number(job.payload.budget) || (job.kind === "daily" ? Number(ws?.settings?.dailyBudget) || 200 : DEFAULT_BUDGET);
  const base = await db.spent(`job_id = ?`, job.id); // a resumed job keeps its spend
  db.jobSpend.set(job.id, 0);
  const used = () => base + (db.jobSpend.get(job.id) || 0);
  const guard = { used, left: () => cap - used() };
  try {
    if (!ws) throw new Error("Workspace was deleted.");
    const out = await HANDLERS[job.kind](job, ws, note, guard);
    await db.update("jobs", job.id, { status: "done", finished_at: new Date(), note: typeof out === "string" ? out : null });
  } catch (e) {
    console.error(`job ${job.id} ${job.kind}:`, e);
    await db.update("jobs", job.id, { status: "error", error: String(e.message || e).slice(0, 500), finished_at: new Date() });
  } finally {
    clearInterval(beat); db.jobSpend.delete(job.id);
    await db.update("jobs", job.id, { credits: await db.spent(`job_id = ?`, job.id) });
  }
}

const CLAIM = `UPDATE jobs SET status = 'running', started_at = COALESCE(started_at, now()), heartbeat_at = now()
  WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND (?::int IS NULL OR id = ?::int) ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`;
export const requeueStale = () => db.run(`UPDATE jobs SET status = 'queued' WHERE status = 'running' AND heartbeat_at < now() - interval '5 minutes'`);

export function startWorker({ concurrency = 2, pollMs = 2000 } = {}) {
  let active = 0, stopped = false;
  const loop = async () => {
    if (stopped) return;
    try {
      await requeueStale();
      while (active < concurrency) {
        const job = await db.one(CLAIM, null, null);
        if (!job) break;
        active++;
        runJob(job).finally(() => { active--; });
      }
    } catch (e) { console.error("worker:", e.message); }
    setTimeout(loop, pollMs);
  };
  loop();
  return { stop: () => { stopped = true; } };
}

export async function runInline(id) { const job = await db.one(CLAIM, id, id); if (job) await runJob(job); }
export async function waitJob(id, { onNote, timeoutMs = 60 * 60_000 } = {}) {
  const t0 = Date.now();
  let last = "";
  for (;;) {
    const j = await db.one(`SELECT * FROM jobs WHERE id = ?`, id);
    if (j.note && j.note !== last && onNote) { last = j.note; onNote(j.note); }
    if (["done", "error"].includes(j.status) || Date.now() - t0 > timeoutMs) return j;
    await new Promise((r) => setTimeout(r, 2000));
  }
}
