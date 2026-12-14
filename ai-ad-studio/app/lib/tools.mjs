// Every paid call goes through here: Graphed Tools (fal TTS / whisper / voice clone, kie Seedance / Kling,
// ScrapeCreators Reddit) and the Graphed OpenRouter LLM proxy. Billed to the Graphed account's credits.
import { Graphed } from "@graphed-inc/sdk";
import { createHash } from "node:crypto";

export const graphed = new Graphed();
export const DEFAULT_MODEL = process.env.LLM_MODEL || "anthropic/claude-sonnet-5.5";

// Tests swap in fakes. Never set in production.
let fakeTool = null, fakeLlm = null;
export const setFake = (t, l) => { fakeTool = t; fakeLlm = l; };

// start (idempotency key) → wait → download. A replayed key returns the finished run for free, so a
// worker restart mid-run does not pay twice. A dropped connection retries the same step: start with the same
// key, wait and download with the accepted run id, so a network error never starts a second paid run. Only a
// run the vendor itself failed with 429 / 5xx is started again, with a fresh key.
// Keys like "clip-v1-tx" repeat in every install (video 1 exists everywhere), so each key starts with a short
// hash of this project's own database (host + database name, not the password): two installs on one account
// never get each other's results. (The storage bucket name is the same in every project: not usable.)
const dbId = (() => { try { const u = new URL(process.env.DATABASE_URL); return `${u.hostname}:${u.port}${u.pathname}`; } catch { return "local"; } })();
export const KEY_SCOPE = createHash("sha1").update(dbId).digest("hex").slice(0, 8);
export async function tool(id, input, key, { timeoutSeconds = 900 } = {}) {
  if (fakeTool) return fakeTool(id, input, key);
  for (let attempt = 0; ; attempt++) {
    const k = key ? `${KEY_SCOPE}-${attempt ? `${key}-r${attempt}` : key}`.slice(0, 200) : undefined;
    // without a key a resent start could run twice: then only a 429 (refused before it started) is resent
    const started = await again(() => graphed.tools.start(id, input, k ? { idempotencyKey: k } : {}), k ? transient : (e) => /\b429\b/.test(msg(e)));
    const run = await again(() => graphed.tools.wait(started.id, { timeoutSeconds, pollMs: 3000 }), transient);
    if (run.status === "ready") return await again(() => graphed.tools.downloadResult(started.id, { timeoutMs: 5 * 60_000 }), transient);
    const err = new Error(`${id} ${run.status}: ${run.statusMessage || "no result"}`);
    if (!transient(err) || attempt >= 2) throw err;
    await sleep(4000 * (attempt + 1));
  }
}
const msg = (e) => String((e && e.message) || e);
const transient = (e) => /\b(429|50[0-4])\b|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg(e));
async function again(fn, retryable) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (!retryable(e) || i >= 2) throw e; await sleep(4000 * (i + 1)); }
  }
}

export const SPEND = { llm: 0 };

// Chat completion through the Graphed LLM proxy. Returns { text, credits }.
export async function llm(messages, { model = DEFAULT_MODEL, maxTokens = 8000, temperature = 0.8 } = {}) {
  if (fakeLlm) return fakeLlm(messages);
  const url = graphed.openRouter.baseUrl().replace(/\/$/, "") + "/chat/completions";
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${graphed.token}`, "content-type": "application/json", "user-agent": "graphed-ai-ad-studio" },
      body: JSON.stringify({ model, max_tokens: maxTokens, temperature, messages }),
      signal: AbortSignal.timeout(300_000),
    });
    if (r.ok) {
      const d = await r.json();
      const credits = ((d.usage && d.usage.cost) || 0) * 100;
      SPEND.llm += credits;
      const ch = (d.choices && d.choices[0]) || {};
      return { text: (ch.message && ch.message.content) || "", credits, finish: ch.finish_reason || "" };
    }
    if (![429, 500, 502, 503, 504].includes(r.status) || attempt >= 2) throw new Error(`LLM ${r.status}: ${(await r.text()).slice(0, 300)}`);
    await sleep(5000 * (attempt + 1));
  }
}

// llm() that must return JSON; one repair turn if it does not parse.
export async function llmJson(messages, opts) {
  let { text, credits } = await llm(messages, opts);
  for (let attempt = 0; attempt < 2; attempt++) {
    const parsed = parseJson(text);
    if (parsed) return { data: parsed, credits };
    if (attempt === 0) {
      const r = await llm([...messages, { role: "assistant", content: text }, { role: "user", content: "That was not valid JSON. Reply with the JSON only." }], opts);
      text = r.text; credits += r.credits;
    }
  }
  throw new Error("LLM did not return JSON: " + text.slice(0, 300));
}

export function parseJson(text) {
  text = String(text || "");
  const fence = text.match(/```(?:json)?\s*([\s\S]+?)```/);
  let raw = fence ? fence[1] : text;
  const i = raw.search(/[{[]/);
  if (i < 0) return null;
  raw = raw.slice(i, Math.max(raw.lastIndexOf("}"), raw.lastIndexOf("]")) + 1);
  try { return JSON.parse(raw); } catch { return null; }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Run fn over items with at most n in flight.
export async function lanes(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// One heavy local job at a time (ffmpeg / python fixer): the container has 0.5 CPU and 512 MB.
export function semaphore(n) {
  let active = 0; const waiting = [];
  const run = async (fn) => {
    if (active >= n) await new Promise((r) => waiting.push(r));
    active++;
    try { return await fn(); } finally { active--; const w = waiting.shift(); if (w) w(); }
  };
  run.busy = () => active >= n || waiting.length > 0;   // true = a new job would have to wait
  return run;
}
