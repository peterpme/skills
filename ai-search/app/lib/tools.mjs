// Every paid call goes through here: Graphed Tools (cloro, Serper), the Graphed OpenRouter LLM
// proxy and the warehouse. Cacheable tool results are kept in `lookups`.
import { createHash, randomUUID } from "node:crypto";
import OpenAI from "openai";
import { Graphed } from "@graphed-inc/sdk";
import { pool, one } from "./db.mjs";

export const graphed = new Graphed();

// Tests swap in fakes. Never set in production.
let fake = null, fakeLlm = null, fakeWh = null;
export const setFake = (tools, llm, wh) => { fake = tools; fakeLlm = llm; fakeWh = wh; };

// Credits (1 credit = 1 cent), from the Graphed Tools catalog.
export const CLORO_CREDITS = { CHATGPT: 0.23, GEMINI: 0.184, AIMODE: 0.184, GOOGLE: 0.23, BING_AIMODE: 0.184 };
const FLAT = { "serper:": 0.115, "apollo:": 0.92, "million-verifier:": 0.046, "scrapecreators:": 0.2162 };
export function creditsOf(id, input, result) {
  for (const [p, c] of Object.entries(FLAT)) if (id.startsWith(p)) return c;
  if (id === "cloro:async/task/batch") {
    return (result && result.tasks || []).reduce((s, t) => s + (t.task && t.task.status === "COMPLETED" ? (CLORO_CREDITS[t.task.taskType] || 0.184) : 0), 0);
  }
  if (id.startsWith("cloro:")) return 0.23;
  // DataForSEO reports its own USD cost.
  if (id.startsWith("dataforseo:") && result && typeof result.cost === "number") return Math.round(result.cost * 115 * 1000) / 1000;
  return 0.5;
}

const keyOf = (id, input) => createHash("sha1").update(id + JSON.stringify(input)).digest("hex");

// ctx: { brandId, jobId } — attributes spend to a job and brand. ttlDays 0 = never cache.
export async function call(id, input, { ttlDays = 7, ctx = {}, fresh = false, timeoutSeconds = 600 } = {}) {
  const key = keyOf(id, input);
  if (ttlDays && !fresh) {
    const hit = await one(`SELECT result FROM lookups WHERE key = $1 AND fetched_at > now() - ($2 || ' days')::interval`, [key, String(ttlDays)]);
    if (hit) return hit.result;
  }
  const result = await waitRun(id, await startRun(id, input), timeoutSeconds);
  const credits = creditsOf(id, input, result);
  if (ttlDays) {
    await pool.query(
      `INSERT INTO lookups (key, tool, input, result, credits, fetched_at) VALUES ($1,$2,$3,$4,$5,now())
       ON CONFLICT (key) DO UPDATE SET result = $4, credits = $5, fetched_at = now()`,
      [key, id, JSON.stringify(input), JSON.stringify(result), credits]);
  }
  await spend(ctx, id, credits);
  return result;
}

export async function spend(ctx, tool, credits) {
  if (!credits) return;
  await pool.query("INSERT INTO credit_log (brand_id, job_id, tool, credits) VALUES ($1,$2,$3,$4)", [ctx.brandId || null, ctx.jobId || null, tool, credits]);
  if (ctx.jobId) await pool.query("UPDATE jobs SET credits = credits + $2 WHERE id = $1", [ctx.jobId, credits]);
}

const isTransient = (e) => /\b(429|50[0-4])\b|ECONNRESET|ETIMEDOUT|fetch failed|socket|request failed with status/i.test(String(e && e.message) + " " + String(e && e.name));
const nap = (ms) => new Promise((r) => setTimeout(r, ms));

// startRun (retrying only the start) returns a run id; waitRun waits on THAT run. A poll error or
// a slow run never starts the tool again, so a paid batch is never submitted twice.
// Errors carry e.stage: "start" (nothing was submitted, safe to retry) or "wait" (it was).
const fakeRuns = new Map();
let fakeSeq = 0;
// The same idempotency key goes with every retry, so a start whose reply was lost cannot buy a second run.
// Pass opts.idempotencyKey (saved before the call) to make a restart find the same run again.
export async function startRun(id, input, opts = {}) {
  const idempotencyKey = opts.idempotencyKey || randomUUID();
  if (fake) {
    const runId = `fake_${++fakeSeq}`;
    try { fakeRuns.set(runId, { ok: true, v: await fake(id, input, { idempotencyKey }) }); }
    catch (e) { if (e.stage === "start") throw e; fakeRuns.set(runId, { ok: false, e }); }
    return runId;
  }
  for (let attempt = 0; ; attempt++) {
    try { return (await graphed.tools.start(id, input, { idempotencyKey })).id; }
    catch (e) {
      if (!isTransient(e) || attempt >= 2) { e.stage = "start"; throw e; }
      await nap(2500 * (attempt + 1) + Math.random() * 1500);
    }
  }
}
export async function waitRun(id, runId, timeoutSeconds = 600) {
  if (fake) {
    const f = fakeRuns.get(runId);
    if (!f) { const e = new Error(`unknown run ${runId}`); e.stage = "wait"; throw e; }
    if (!f.ok) { f.e.stage = f.e.stage || "wait"; f.e.runId = runId; throw f.e; }
    return f.v;
  }
  const started = { id: runId };
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (let fails = 0; ; ) {
    try {
      const left = Math.max(30, Math.round((deadline - Date.now()) / 1000));
      const r = await graphed.tools.wait(started.id, { timeoutSeconds: left, pollMs: 5000 });
      // remote: the run itself failed (not our wait), so it will never have a result.
      if (r.status !== "ready") { const e = new Error(`${id} ${r.status}: ${r.statusMessage || "no result"}`); e.stage = "wait"; e.remote = true; e.runId = started.id; throw e; }
      return await graphed.tools.downloadResult(started.id, { timeoutMs: 5 * 60_000 });
    } catch (e) {
      if (e.stage === "wait") throw e;
      if (!isTransient(e) || ++fails > 20 || Date.now() > deadline) { e.stage = "wait"; e.runId = started.id; throw e; }
      await nap(5000 * Math.min(fails, 6));
    }
  }
}

// ---------- LLM (OpenRouter via Graphed) ----------
let openai;
const client = () => openai || (openai = new OpenAI({ baseURL: graphed.openRouter.baseUrl(), apiKey: graphed.token }));
export const FAST_MODEL = "anthropic/claude-haiku-4.5";
export const WRITE_MODEL = "anthropic/claude-sonnet-4.5";

// extra: more request fields (web_search_options with the buyer's location for API engines).
export async function chat(model, messages, { ctx = {}, max_tokens = 1500, extra = null } = {}) {
  let r;
  if (fakeLlm) r = await fakeLlm(model, messages, extra);
  else r = await client().chat.completions.create({ model, messages, max_tokens, ...(extra || {}) });
  const credits = r.usage && typeof r.usage.cost === "number" ? r.usage.cost * 100 : 0;
  await spend(ctx, `llm:${model}`, credits);
  const msg = (r.choices && r.choices[0] && r.choices[0].message) || {};
  const cites = (msg.annotations || []).filter((a) => a.type === "url_citation").map((a) => a.url_citation && { url: a.url_citation.url, title: a.url_citation.title || "" }).filter((x) => x && x.url);
  // model: the model that really answered (the provider's own id), to see when an engine changes model.
  return { text: msg.content || "", citations: cites, credits, model: r.model || model };
}

export async function chatJson(messages, opts = {}) {
  const { text } = await chat(opts.model || FAST_MODEL, messages, opts);
  const m = String(text).match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  if (!m) throw new Error("model did not return JSON");
  return JSON.parse(m[0]);
}

// ---------- Warehouse (free, read-only ClickHouse) ----------
export async function wh(sql, params = {}) {
  if (fakeWh) return fakeWh(sql, params);
  const r = await graphed.warehouse.query(sql, params, { timeoutMs: 90_000 });
  return r.results || [];
}

// Run fn over items with at most n in flight.
export async function lanes(items, n, fn) {
  let next = 0;
  const lane = async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, lane));
}
