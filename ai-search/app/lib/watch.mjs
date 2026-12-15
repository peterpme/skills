// The daily watch (opt-in per brand: Settings → Alerts). Free, except the reruns it may queue.
//   model            an engine answered with a different model than before
//   engine / prompts the Changes numbers: an engine moved 5+ points, prompts gained or lost
//   brand / sov      a new brand the engines started naming, a competitor's share of voice moved 3+ points
//   competitor_page  a competitor's homepage or pricing page changed (own fetch, text hash)
// With alerts.rerun on, a model change reruns that engine's prompts and a competitor page change reruns the
// prompts that name that competitor, both held to the brand's daily credit limit. Then alerts go to Slack / webhook.
import { createHash } from "node:crypto";
import { pool, q, one } from "./db.mjs";
import { changes } from "./metrics.mjs";
import { get, pageFacts, BROWSER_UA } from "./fetch.mjs";
import { cleanDomain } from "./analyze.mjs";
import { deliverAlerts } from "./publish.mjs";

const day = () => new Date().toISOString().slice(0, 10);
const NUM = /[$€£]\s?\d[\d,.]*|\b\d[\d,.]*\s?(?:%|k\b|seats?|users?|credits?|contacts?|\/mo|\/month|\/yr|\/year)/gi;
// What changed on a competitor page: any price / number / limit, or 5+ words added or removed. Same page length
// with a new price still counts ($99 → $199). null = only noise (a timestamp, a counter).
export function pageChange(old, text) {
  const nums = (t) => new Set((String(t || "").match(NUM) || []).map((x) => x.replace(/\s+/g, "").toLowerCase()));
  const words = (t) => new Set(String(t || "").toLowerCase().match(/[a-z][a-z'-]{2,}/g) || []);
  if (old.text == null) return Math.abs((old.words || 0) - text.split(" ").length) > 5 ? `${old.words} → ${text.split(" ").length} words.` : null;
  const n0 = nums(old.text), n1 = nums(text);
  const gone = [...n0].filter((x) => !n1.has(x)), added = [...n1].filter((x) => !n0.has(x));
  if (gone.length || added.length) return `Numbers changed: ${gone.slice(0, 6).join(", ") || "—"} → ${added.slice(0, 6).join(", ") || "—"}.`;
  const w0 = words(old.text), w1 = words(text);
  const wa = [...w1].filter((x) => !w0.has(x)), wg = [...w0].filter((x) => !w1.has(x));
  if (wa.length + wg.length >= 5) return `New words: ${wa.slice(0, 10).join(", ") || "—"}. Gone: ${wg.slice(0, 10).join(", ") || "—"}.`;
  return null;
}
async function alert(b, kind, key, title, detail = "") {
  const r = await pool.query("INSERT INTO alerts (brand_id, kind, key, title, detail) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (brand_id, key) DO NOTHING RETURNING id", [b.id, kind, key.slice(0, 300), title.slice(0, 300), String(detail).slice(0, 1000)]);
  return r.rows[0] ? r.rows[0].id : null;
}

export async function watch(b, input = {}, ctx = {}, progress = () => {}, enqueue = null) {
  const w = b.watch || {};
  const out = { alerts: 0, reruns: [] };
  const add = async (...a) => { if (await alert(b, ...a)) out.alerts++; };

  // 1. Models: the latest model string per engine vs the one saved last time.
  progress("models");
  const models = Object.fromEntries((await q(`SELECT DISTINCT ON (engine) engine, model FROM answers WHERE brand_id = $1 AND ok AND model <> '' AND day > current_date - 3 ORDER BY engine, at DESC`, [b.id])).map((r) => [r.engine, r.model]));
  const before = w.models || {};
  const changedEngines = [];
  for (const [e, m] of Object.entries(models)) if (before[e] && before[e] !== m) { changedEngines.push(e); await add("model", `model:${e}:${m}`, `${e} now answers with ${m}`, `Was ${before[e]}. Answers can change: rerun the prompts on ${e} and compare.`); }

  // 2. Week over week.
  progress("changes");
  const c = await changes(b, { days: 7 });
  for (const e of c.engines) await add("engine", `engine:${e.id}:${day()}`, `${e.name} visibility ${e.delta > 0 ? "up" : "down"} ${Math.abs(e.delta)} points`, `${e.before}% → ${e.now}% (this week vs last)`);
  const lost = c.moves.filter((m) => m.kind === "lost"), gained = c.moves.filter((m) => m.kind === "gained");
  if (lost.length) await add("prompts", `lost:${day()}`, `Lost ${lost.length} prompt${lost.length > 1 ? "s" : ""} on some engines`, lost.slice(0, 5).map((m) => `"${m.prompt}" on ${m.engine}`).join("; "));
  if (gained.length) await add("prompts", `gained:${day()}`, `Won ${gained.length} prompt${gained.length > 1 ? "s" : ""}`, gained.slice(0, 5).map((m) => `"${m.prompt}" on ${m.engine}`).join("; "));
  for (const n of c.newBrands.filter((x) => x.answers >= 3).slice(0, 5)) await add("brand", `brand:${n.name.toLowerCase()}`, `New brand in answers: ${n.name}`, `${n.answers} answers on ${n.prompts} prompts this week. Track it on Competitors if it is a rival.`);
  for (const s of c.competitors.filter((x) => !x.you)) await add("sov", `sov:${s.name}:${day()}`, `${s.name} share of voice ${s.delta > 0 ? "up" : "down"} ${Math.abs(s.delta)} points`, `${s.before}% → ${s.sov}%`);

  // 3. Competitor homepage + pricing page text.
  progress("competitor pages");
  const pages = { ...(w.pages || {}) };
  const changedComps = [];
  for (const comp of (b.competitors || []).filter((x) => x.domain).slice(0, 10)) {
    for (const path of ["/", "/pricing"]) {
      const url = `https://${cleanDomain(comp.domain)}${path}`;
      const r = await get(url, { ua: BROWSER_UA });
      if (r.status !== 200) continue;
      const text = pageFacts(r.body, r.url).text.replace(/\d{1,2}:\d{2}|\b20\d\d\b/g, "");
      const hash = createHash("sha1").update(text).digest("hex");
      const old = pages[url];
      const ch = old && old.hash !== hash ? pageChange(old, text) : null;
      if (ch) {
        changedComps.push(comp.name);
        await add("competitor_page", `page:${url}:${hash.slice(0, 10)}`, `${comp.name} changed its ${path === "/" ? "homepage" : "pricing page"}`, `${ch} ${url}`);
      }
      // The text is kept (≤ 20,000 characters) so the next look can say what changed.
      pages[url] = { hash, words: text.split(" ").length, text: text.slice(0, 20000), at: new Date().toISOString() };
    }
  }
  await pool.query("UPDATE brands SET watch = $2 WHERE id = $1", [b.id, JSON.stringify({ ...w, models: { ...before, ...models }, pages, at: new Date().toISOString() })]);

  // 4. Reruns (opt-in), always inside the daily credit limit.
  const a = b.alerts || {};
  if (a.rerun && enqueue) {
    if (changedEngines.length) out.reruns.push((await enqueue("run", { engines: changedEngines, capped: true, force: true, reason: "model change" }, b.id)).id);
    if (changedComps.length) {
      const ids = (await q(`SELECT DISTINCT a.prompt_id FROM answers a, jsonb_array_elements(a.mentions) m WHERE a.brand_id = $1 AND a.day > current_date - 14 AND m->>'name' = ANY($2::text[]) LIMIT 40`, [b.id, changedComps])).map((r) => r.prompt_id);
      if (ids.length) out.reruns.push((await enqueue("run", { promptIds: ids, capped: true, force: true, reason: "competitor page change" }, b.id)).id);
    }
  }
  if (a.slack || a.webhook) { try { Object.assign(out, { delivered: await deliverAlerts(b) }); } catch (e) { out.deliveryError = e.message; } }
  return out;
}
