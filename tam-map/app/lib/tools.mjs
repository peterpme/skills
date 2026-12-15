// Graphed SDK wrapper. Every paid call goes through here: Graphed Tools (vendor APIs) and the
// OpenRouter LLM proxy, both billed to the Graphed account's credits (1 credit = 1¢).
// Same pattern as clay-tables/app/lib/tools.mjs.
import OpenAI from "openai";
import { Graphed } from "@graphed-inc/sdk";

let graphed;
const g = () => (graphed ||= new Graphed());
const WAIT_SECONDS = 15 * 60;

// Tests swap in fakes. Never set in production.
let fakeTool = null;
let fakeLlm = null;
export const setFakeTool = (fn) => { fakeTool = fn; };
export const setFakeLlm = (fn) => { fakeLlm = fn; };

// start (idempotency key) → wait → download. A replayed key returns the finished run for free.
// Vendor 429 / 5xx are retried twice with a fresh key.
export async function tool(id, input, key) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await tool1(id, input, key && attempt ? `${key}-r${attempt}` : key);
    } catch (e) {
      const transient = /\b(429|50[0-4])\b|ECONNRESET|ETIMEDOUT|fetch failed/i.test(String(e?.message || e));
      if (!transient || attempt >= 2) throw e;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1) + Math.random() * 1000));
    }
  }
}

async function tool1(id, input, key) {
  if (fakeTool) return fakeTool(id, input, key);
  const started = await g().tools.start(id, input, key ? { idempotencyKey: key.slice(0, 200) } : {});
  const run = await g().tools.wait(started.id, { timeoutSeconds: WAIT_SECONDS, pollMs: 1500 });
  if (run.status !== "ready") throw new Error(`${id} ${run.status}: ${run.statusMessage || "no result"}`);
  return g().tools.downloadResult(started.id, { timeoutMs: 5 * 60_000 });
}

// Vendor "no match" comes back as 404 / 422: an empty result, not a failure.
export function isNoMatch(e) {
  return /\b(404|422)\b|not found|no match|no results/i.test(String(e?.message || e));
}

export const FAST = "anthropic/claude-haiku-4.5";
export const BEST = "anthropic/claude-sonnet-5.5";

let openai;
function client() {
  if (!openai) openai = new OpenAI({ baseURL: g().openRouter.baseUrl(), apiKey: g().token });
  return openai;
}

// OpenRouter reports usage.cost in dollars → credits.
const usageCredits = (u) => (u && typeof u.cost === "number" ? u.cost * 100 : 0);

// One chat call that must return JSON. Returns { data, credits }.
export async function chatJson({ system, prompt, model = FAST, maxTokens = 2000, temperature = 0.3 }) {
  if (fakeLlm) return fakeLlm({ system, prompt, model });
  const res = await client().chat.completions.create({
    model, max_tokens: maxTokens, temperature,
    messages: [
      { role: "system", content: `${system}\n\nReply with ONE JSON object only. No prose, no code fence.` },
      { role: "user", content: prompt },
    ],
  });
  const text = res.choices[0]?.message?.content || "";
  if (res.choices[0]?.finish_reason === "length") throw new Error(`LLM hit max_tokens (${maxTokens}); raise it for this step.`);
  return { data: parseJson(text), credits: usageCredits(res.usage) };
}

export function parseJson(text) {
  const s = String(text || "");
  const start = s.search(/[[{]/);
  if (start < 0) throw new Error(`LLM gave no JSON: ${s.slice(0, 200)}`);
  // Take the longest balanced prefix that parses.
  for (let end = s.length; end > start; end--) {
    const ch = s[end - 1];
    if (ch !== "}" && ch !== "]") continue;
    try { return JSON.parse(s.slice(start, end)); } catch {}
  }
  throw new Error(`LLM JSON did not parse: ${s.slice(0, 200)}`);
}

// Run fn over items with at most n in flight.
export async function lanes(items, n, fn) {
  let next = 0;
  const lane = async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, lane));
}
