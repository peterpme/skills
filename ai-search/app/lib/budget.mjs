// What a run costs, and the per-brand daily credit limit.
// Measured Nov 2026 (credits, 1 credit = 1 cent): cloro answers from the Graphed Tools catalog;
// Perplexity and Claude from the first live runs (web search is most of Claude's cost); every
// answer that comes back also gets one Haiku read (≈ 0.3).
import { one } from "./db.mjs";

export const ENGINE_CREDITS = { chatgpt: 0.23, aio: 0.23, aimode: 0.184, gemini: 0.184, copilot: 0.184, perplexity: 0.65, claude: 1.6, gpt_api: 0.9, gemini_api: 0.6, agent_claude: 2.5, agent_gpt: 1.5, agent_gemini: 2.5 };
export const READ_CREDITS = 0.3;
export const FANOUT_CREDITS = 2;

export const answerCredits = (b, engine) => (ENGINE_CREDITS[engine] ?? 0.5) + READ_CREDITS + (engine === "chatgpt" && b.fanout ? FANOUT_CREDITS : 0);
export const promptCredits = (b, engines = b.engines, p = null) => engines.filter((e) => !p || !/^agent_/.test(e) || p.audience === "dev").reduce((s, e) => s + answerCredits(b, e), 0);

export async function spentToday(brandId) {
  const r = await one("SELECT coalesce(sum(credits), 0)::float AS c FROM credit_log WHERE brand_id = $1 AND at > date_trunc('day', now())", [brandId]);
  return r ? r.c : 0;
}

// Estimate for a run of all active prompts (or `prompts` of them) on the brand's engines.
export async function runEstimate(b, prompts = null) {
  const c = await one("SELECT count(*)::int AS n, count(*) FILTER (WHERE audience = 'dev')::int AS dev FROM prompts WHERE brand_id = $1 AND active", [b.id]);
  const n = prompts ?? c.n;
  // Coding-agent engines answer only the developer prompts.
  const agentEngines = b.engines.filter((e) => /^agent_/.test(e));
  const devShare = c.n ? c.dev / c.n : 0;
  const per = promptCredits(b, b.engines.filter((e) => !/^agent_/.test(e))) + devShare * promptCredits(b, agentEngines);
  const spent = await spentToday(b.id);
  const cap = Number(b.daily_cap) || 0;
  const r2 = (x) => Math.round(x * 100) / 100;
  const perRun = { daily: 1, weekly: 1 / 7, rotate: 1 / 7, off: 0 }[b.schedule || "off"] ?? 0;
  return {
    prompts: n, engines: b.engines, per_prompt: r2(per), credits: r2(n * per),
    schedule: b.schedule || "off", per_day_on_schedule: r2(n * per * perRun),
    daily_cap: cap || null, spent_today: r2(spent), left_today: cap ? r2(Math.max(0, cap - spent)) : null,
  };
}

// Keep whole prompts (all their engines) in order while they fit in what is left of today's limit.
export async function fitToCap(b, items) {
  const cap = Number(b.daily_cap) || 0;
  if (!cap) return { items, dropped: 0, left: null };
  let left = cap - (await spentToday(b.id));
  if (left <= 0) return { items: [], dropped: items.length, left: 0 };
  const byPrompt = new Map();
  for (const it of items) (byPrompt.get(it.prompt.id) || byPrompt.set(it.prompt.id, []).get(it.prompt.id)).push(it);
  const kept = [];
  for (const group of byPrompt.values()) {
    const cost = group.reduce((s, it) => s + answerCredits(b, it.engine), 0);
    if (cost > left) break;
    left -= cost;
    kept.push(...group);
  }
  return { items: kept, dropped: items.length - kept.length, left: Math.round(left * 100) / 100 };
}

// Which prompts a "rotate" run asks today: each prompt once every 7 days, spread evenly.
export const rotateSlot = (date = new Date()) => Math.floor(date.getTime() / 864e5) % 7;
