// Graphed SDK wrapper. Every paid call goes through here: Graphed Tools (vendor APIs), tools run with a
// Graphed connection (a rep's mailbox, calendar, meeting notes, the old CRM), and the OpenRouter LLM proxy.
// All are billed to the Graphed account's credits (1 credit = 1 cent).
import OpenAI from "openai";
import { Graphed } from "@graphed-inc/sdk";

let graphed;
export const g = () => (graphed ||= new Graphed());
const WAIT_SECONDS = 10 * 60;

// Tests and the offline demo swap in fakes. Never set in production.
let fakeTool = null, fakeLlm = null, fakeConn = null;
export const setFakeTool = (fn) => { fakeTool = fn; };
export const setFakeLlm = (fn) => { fakeLlm = fn; };
export const setFakeConnections = (o) => { fakeConn = o; };
export const faked = () => !!fakeTool;

// Credits for one call. The platform does not report the cost of a run, so these are the catalog prices
// (Dec 11 2026). A tool that is not listed costs 0 here; connection tools use settings.conn_rate.
export const PRICE = {
  "getleads:enrich.from-email": 0.000115, "getleads:enrich.from-linkedin": 0.000115, "getleads:enrich.from-person": 0.000115,
  "getleads:funding.signals": 0.000115, "getleads:acquisitions.signals": 0.000115, "getleads:contacts.search": 0.000115,
  "moltsets:email_to_linkedin": 0.14375, "moltsets:search_business_email_by_name": 0.14375, "moltsets:ip_to_company": 0.14375,
  "million-verifier:validate": 0.046, "scrapecreators:v1/linkedin/company": 0.2162, "scrapecreators:v1/linkedin/profile": 0.2162,
  "apollo:organizations.enrich": 0.92, "apollo:people.match": 0.92, "apollo:organizations.job_postings": 0.92,
  "leadmagic:people.b2b-profile": 3.45, "leadmagic:people.job-change-detector": 3.45, "leadmagic:people.email-finder": 3.45,
  "serper:news": 0.115, "serper:search": 0.115, "serper:scrape": 0.115, "exa:answer": 0.575, "exa:news.search": 0.805,
};
export const priceOf = (id) => PRICE[id] || 0;

// start (idempotency key) → wait → download. A replayed key returns the finished run for free.
// Vendor 429 / 5xx are retried twice with a fresh key. `connection` = a Graphed connection id.
export async function tool(id, input, key, { connection } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await tool1(id, input, key && attempt ? `${key}-r${attempt}` : key, connection);
    } catch (e) {
      const transient = /\b(429|50[0-4])\b|ECONNRESET|ETIMEDOUT|fetch failed/i.test(String(e?.message || e));
      if (!transient || attempt >= 2) throw e;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1) + Math.random() * 1000));
    }
  }
}
async function tool1(id, input, key, connection) {
  if (fakeTool) return fakeTool(id, input, key, connection);
  const opts = { ...(key ? { idempotencyKey: key.slice(0, 200) } : {}), ...(connection ? { connection } : {}) };
  const started = await g().tools.start(id, input, opts);
  const run = await g().tools.wait(started.id, { timeoutSeconds: WAIT_SECONDS, pollMs: 1200 });
  if (run.status !== "ready") throw new Error(`${id} ${run.status}: ${run.statusMessage || "no result"}`);
  return g().tools.downloadResult(started.id, { timeoutMs: 5 * 60_000 });
}
// Connection tools answer { data, error, successful }. Return the data, or throw the error.
export async function connTool(id, input, connection, key) {
  const r = await tool(id, input, key, { connection });
  if (r && r.successful === false) throw new Error(`${id}: ${r.error || "failed"}`);
  const d = r?.data ?? r;
  return d?.response_data ?? d;
}
export const describeTool = (id) => (fakeTool ? fakeTool("describe", { id }) : g().tools.describe(id));
export function isNoMatch(e) { return /\b(404|422)\b|not found|no match|no results/i.test(String(e?.message || e)); }

// Connections API (sign-in links, the catalog, the tools of one app).
export const connections = () => fakeConn || g().connections;

export const FAST = "anthropic/claude-haiku-4.5";
export const BEST = "anthropic/claude-sonnet-5.5";
let openai;
function client() {
  if (!openai) openai = new OpenAI({ baseURL: g().openRouter.baseUrl(), apiKey: g().token });
  return openai;
}
const usageCredits = (u) => (u && typeof u.cost === "number" ? u.cost * 100 : 0);

// One chat call that must return JSON. Returns { data, credits }.
export async function chatJson({ system, prompt, model = FAST, maxTokens = 2500, temperature = 0.2, tag = "" }) {
  if (fakeLlm) return fakeLlm({ system, prompt, model, tag });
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
