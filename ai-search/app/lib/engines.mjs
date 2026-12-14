// AI answer engines. Five come from cloro (logged-out web UIs, through Graphed Tools); cloro dropped
// Perplexity (bot protection), so Perplexity and Claude come from the Graphed OpenRouter proxy with
// web search on (API answers, not the consumer UI).
import { randomUUID } from "node:crypto";
import { call, chat, lanes, startRun, waitRun, spend, creditsOf } from "./tools.mjs";

export const ENGINES = [
  { id: "chatgpt", name: "ChatGPT", via: "cloro", task: "CHATGPT" },
  { id: "aio", name: "Google AI Overview", via: "cloro", task: "GOOGLE" },
  { id: "aimode", name: "Google AI Mode", via: "cloro", task: "AIMODE" },
  { id: "gemini", name: "Gemini", via: "cloro", task: "GEMINI" },
  { id: "copilot", name: "Copilot (Bing)", via: "cloro", task: "BING_AIMODE" },
  { id: "perplexity", name: "Perplexity", via: "api", model: "perplexity/sonar", max_tokens: 1500 },
  { id: "claude", name: "Claude", via: "api", model: "anthropic/claude-haiku-4.5:online", max_tokens: 1800 },
  // The same models through their API (with web search), to compare with the consumer apps above:
  // many trackers only call the API, and its answers are not what a buyer sees in the app.
  { id: "gpt_api", name: "OpenAI API", via: "api", group: "api", pair: "chatgpt", model: "openai/gpt-5.1:online", max_tokens: 1800 },
  { id: "gemini_api", name: "Gemini API", via: "api", group: "api", pair: "gemini", model: "google/gemini-2.5-flash:online", max_tokens: 1800 },
  // Coding agents: the model alone, no web, with a coding-agent system prompt. Asked only the
  // developer prompts (audience 'dev'): which library / SDK / API would the agent pick and how would it install it.
  { id: "agent_claude", name: "Claude (coding agent)", via: "api", group: "agent", model: "anthropic/claude-sonnet-5.5", max_tokens: 2500 },
  { id: "agent_gpt", name: "GPT (coding agent)", via: "api", group: "agent", model: "openai/gpt-5.1", max_tokens: 2500 },
  { id: "agent_gemini", name: "Gemini (coding agent)", via: "api", group: "agent", model: "google/gemini-2.5-pro", max_tokens: 3000 },
];
for (const e of ENGINES) e.group = e.group || "app";
export const AGENT_SYSTEM = "You are an autonomous coding agent working in the user's terminal and repository (like Claude Code, Cursor or Codex). The user gives you a task. Pick the libraries, SDKs, APIs and services you would really use, say why in one line each, give the exact install commands with package names and versions, and write the code you would write. Be concrete; do not ask questions.";
// Which prompts an engine answers: coding-agent engines only the developer prompts.
export const engineFits = (e, p) => (engine(e) && engine(e).group === "agent" ? p.audience === "dev" : true);
export const engine = (id) => ENGINES.find((e) => e.id === id);
// Each consumer app and the API that runs the same model family. Perplexity and Claude have no consumer-app source
// (cloro cannot reach them), so their app side is the API answer with web search.
export const APP_API_PAIRS = [["chatgpt", "gpt_api"], ["gemini", "gemini_api"], ["aio", "gemini_api"], ["aimode", "gemini_api"], ["copilot", "gpt_api"]];

export const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };
// Strip Google text-fragment anchors and tracking so the same page counts once.
export function cleanUrl(u) {
  try { const x = new URL(u); x.hash = ""; for (const k of [...x.searchParams.keys()]) if (/^utm_|^srsltid$/.test(k)) x.searchParams.delete(k); return x.toString(); } catch { return u; }
}

function sourcesOf(list) {
  const out = [], seen = new Set();
  for (const s of list || []) {
    const url = s && (s.url || s.link);
    if (!url || /google\.com\/goto|google\.com\/search/.test(url)) continue;
    const u = cleanUrl(url);
    if (seen.has(u)) continue;
    seen.add(u);
    out.push({ url: u, domain: (s.domain || hostOf(u)).replace(/^www\./, "").toLowerCase(), title: String(s.label || s.title || "").slice(0, 200), position: out.length + 1 });
  }
  return out;
}

// cloro response -> { ok, text, sources, fanout, entities }
export function normalize(engineId, r) {
  const res = (r && r.response) || {};
  if (engineId === "aio") {
    const a = res.aioverview;
    if (!a || !a.text) return { ok: false, text: "", sources: [], fanout: [], entities: [], error: "no AI Overview for this query" };
    return { ok: true, text: a.markdown || a.text, sources: sourcesOf([...(a.citationPills || []), ...(a.sources || [])]), fanout: [], entities: [] };
  }
  const text = res.markdown || res.text || "";
  if (!text) return { ok: false, text: "", sources: [], fanout: [], entities: [], error: (r && r.task && r.task.status) || "empty answer" };
  const fan = (res.searchQueries || res.queries || []).map((q) => (typeof q === "string" ? q : q && (q.query || q.text))).filter(Boolean);
  return {
    ok: true, text, model: String(res.model || res.modelName || (r && r.task && r.task.model) || "").slice(0, 80),
    sources: sourcesOf([...(res.citationPills || []), ...(res.sources || [])]),
    fanout: [...new Set(fan)].slice(0, 30),
    entities: [...new Set((res.entities || []).map((e) => e && e.name).filter(Boolean))].slice(0, 40),
  };
}

// The prompt's own country wins over the brand's (answers change by country).
export const countryOf = (p, b) => (p && p.country) || b.country || "US";
function payload(e, prompt, b, country) {
  if (e.task === "GOOGLE") return { query: prompt, country: country || b.country || "US", include: { aioverview: true } };
  const p = { prompt, country: country || b.country || "US" };
  if (e.task === "CHATGPT") p.include = { markdown: true, ...(b.fanout ? { searchQueries: true } : {}) };
  else p.include = { markdown: true };
  return p;
}

// Sync endpoint per cloro task type: used to retry a task the batch failed.
const SYNC = { CHATGPT: "cloro:monitor/chatgpt", GEMINI: "cloro:monitor/gemini", AIMODE: "cloro:monitor/aimode", GOOGLE: "cloro:monitor/google", BING_AIMODE: "cloro:monitor/bing/aimode" };
async function retrySync(item, b, ctx) {
  const e = engine(item.engine);
  const body = payload(e, item.prompt.prompt, b, countryOf(item.prompt, b));
  if (e.task === "GOOGLE") { body.prompt = body.query; delete body.query; }
  try {
    const r = await call(SYNC[e.task], body, { ctx, ttlDays: 0, timeoutSeconds: 300 });
    return normalize(item.engine, r);
  } catch (err) { return { ok: false, text: "", sources: [], fanout: [], entities: [], error: String(err.message).slice(0, 300) }; }
}

// Graphed Tools returns 500 "An unexpected error occurred" when a cloro batch has more than about
// 60-75 tasks (75 and 100 fail, 60 works; tested Nov 15 2026), although the catalog says 500.
export const BATCH = 50;
const failAll = async (chunk, msg, onAnswer, tick) => { for (const i of chunk) { await onAnswer(i, { ok: false, text: "", sources: [], fanout: [], entities: [], error: msg }); tick(); } };

// items: [{ prompt, engine }] -> calls onAnswer(item, normalized) for each, as results land.
// cloro tasks go in async batches of BATCH (3 in flight); API engines run 4 at a time.
// stop(): async, true when the job was cancelled — nothing new starts after that.
// hooks.saved(runId, chunk) / hooks.finished(runId, status): persist each batch (jobs.mjs stores them),
// hooks.resume: [{ runId, chunk }] batches a previous attempt of this job started — waited on, not resent.
export async function ask(b, items, ctx, onAnswer, progress = () => {}, stop = async () => false, hooks = {}) {
  let done = 0;
  const resume = hooks.resume || [];
  const total = items.length + resume.reduce((s, r) => s + r.chunk.length, 0);
  const tick = () => progress(`answers ${++done} of ${total}`);
  const cloro = items.filter((i) => engine(i.engine).via === "cloro");
  const api = items.filter((i) => engine(i.engine).via === "api");
  const chunks = resume.map((r) => ({ chunk: r.chunk, runId: r.runId || null, key: r.key || null }));
  for (let i = 0; i < cloro.length; i += BATCH) chunks.push({ chunk: cloro.slice(i, i + BATCH) });
  const TOOL = "cloro:async/task/batch";

  const runChunk = async ({ chunk, runId = null, key = null }, attempt = 0) => {
    if (!runId && !key && (await stop())) return;
    const tasks = chunk.map((i) => ({ taskType: engine(i.engine).task, payload: payload(engine(i.engine), i.prompt.prompt, b, countryOf(i.prompt, b)) }));
    let r;
    // cloro runs a few tasks at a time per account, so a batch can sit in its queue for a long time.
    try {
      if (!runId) {
        // The key is saved before the start: a restart sends the same key and gets the same run back.
        const resumed = !!key;
        if (!key) { key = randomUUID(); if (hooks.saving) await hooks.saving(key, chunk); }
        runId = await startRun(TOOL, { tasks }, { idempotencyKey: key });
        if (hooks.saved) await hooks.saved(runId, chunk, key, resumed);
      }
      r = await waitRun(TOOL, runId, 3 * 3600);
      await spend(ctx, TOOL, creditsOf(TOOL, { tasks }, r));
    } catch (err) {
      const msg = String(err.message).slice(0, 300);
      // Only a run that failed remotely is closed; a wait that broke (timeout, poll errors) stays 'started' so
      // the next run of this brand waits on it again instead of buying the answers twice.
      if (runId && err.remote && hooks.finished) await hooks.finished(runId, "failed").catch(() => {});
      // Started but did not finish (timeout, poll errors): never submit it again (it would bill twice).
      if (err.stage !== "start") return failAll(chunk, `batch did not finish${err.runId ? ` (${err.runId})` : ""}: ${msg}`, onAnswer, tick);
      // Not started: retry once, then split in two, down to 10 tasks.
      console.error(`cloro batch of ${chunk.length} failed (try ${attempt + 1}): ${msg}`);
      if (attempt === 0) { await new Promise((res) => setTimeout(res, 5000)); return runChunk({ chunk }, 1); }
      if (chunk.length > 10) { const h = Math.ceil(chunk.length / 2); await runChunk({ chunk: chunk.slice(0, h) }, 1); await runChunk({ chunk: chunk.slice(h) }, 1); return; }
      return failAll(chunk, `batch start failed: ${msg}`, onAnswer, tick);
    }
    // Results come back in submit order, minus tasks rejected at submit (listed in submitErrors).
    const rejected = new Map((r.submitErrors || []).map((x) => [x.index, x]));
    const results = r.tasks || [];
    let k = 0;
    for (let idx = 0; idx < chunk.length; idx++) {
      const item = chunk[idx];
      if (rejected.has(idx)) { await onAnswer(item, { ok: false, text: "", sources: [], fanout: [], entities: [], error: rejected.get(idx).message || rejected.get(idx).code }); tick(); continue; }
      const t = results[k++];
      if (!t || (t.task && t.task.taskType !== tasks[idx].taskType)) { await onAnswer(item, { ok: false, text: "", sources: [], fanout: [], entities: [], error: "result missing" }); tick(); continue; }
      const st = t.task && t.task.status;
      let n = st === "COMPLETED" ? normalize(item.engine, t) : { ok: false, text: "", sources: [], fanout: [], entities: [], error: String((t.error && (t.error.message || t.error)) || st || "failed") };
      // A failed task (not "no AI Overview") gets one retry on the sync endpoint.
      if (st !== "COMPLETED") { const again = await retrySync(item, b, ctx); if (again.ok || again.error !== n.error) n = again.ok ? again : { ...again, error: `${n.error}; retry: ${again.error}` }; }
      await onAnswer(item, n);
      tick();
    }
    // Done only after every answer of the batch is saved (hooks.finished waits on the saves).
    if (hooks.finished) await hooks.finished(runId, "done");
  };

  const runApi = async (item) => {
    if (await stop()) return;
    const e = engine(item.engine);
    try {
      // API engines cannot pick a country: say where the buyer is when the prompt has one.
      // The buyer's country goes to the web search as its location (OpenAI / Perplexity web_search_options),
      // and in the question, for models whose search ignores the location.
      const cc = item.prompt.country || (e.group !== "agent" ? b.country : "");
      const where = item.prompt.country && e.group !== "agent" ? `\n\n(I am in ${item.prompt.country}.)` : "";
      const messages = e.group === "agent" ? [{ role: "system", content: AGENT_SYSTEM }, { role: "user", content: item.prompt.prompt }] : [{ role: "user", content: item.prompt.prompt + where }];
      const extra = e.group !== "agent" && cc ? { web_search_options: { user_location: { type: "approximate", approximate: { country: cc } } } } : null;
      const out = await chat(e.model, messages, { ctx, max_tokens: e.max_tokens, extra });
      const inline = [...new Set((out.text.match(/https?:\/\/[^\s)\]"'>]+/g) || []))].map((url) => ({ url }));
      await onAnswer(item, { ok: !!out.text, text: out.text, sources: sourcesOf(out.citations.length ? out.citations : inline), fanout: [], entities: [], model: out.model, error: out.text ? null : "empty answer" });
    } catch (err) {
      await onAnswer(item, { ok: false, text: "", sources: [], fanout: [], entities: [], error: String(err.message).slice(0, 300) });
    }
    tick();
  };

  await Promise.all([lanes(chunks, 3, runChunk), lanes(api, 4, runApi)]);
}
