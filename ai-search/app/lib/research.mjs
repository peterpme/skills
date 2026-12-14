// Research jobs for the full AI-search playbook.
//   mine       buyer questions from sales calls, support tickets, chats (pasted text) and Reddit threads
//   variants   one prompt → plain vs jargon, persona, budget, country, use case; best / vs / alternatives / pricing
//   profiles   G2, Capterra, GitHub, Crunchbase, LinkedIn, Wikipedia, Product Hunt...: outdated facts,
//              description consistency, pages about another company with your name
//   compare    why AI cites their page over yours (page signals + backlinks + Sonnet)
//   trace      a wrong claim in an answer → the cited page that says it
//   outreach   list articles + threads + correction targets; author, email (Apollo + Million Verifier), draft
import { pool, q, one } from "./db.mjs";
import { call, chat, chatJson, lanes, FAST_MODEL, WRITE_MODEL } from "./tools.mjs";
import { cleanDomain, siteType, isBranded } from "./analyze.mjs";
import { hostOf } from "./engines.mjs";
import { get, pageFacts, BROWSER_UA } from "./fetch.mjs";

// ---------- question types ----------
export function qtypeOf(p) {
  const s = String(p).toLowerCase();
  if (/\b(vs\.?|versus|compared? (to|with)|or)\b.*\?|\bvs\.?\b|\bversus\b|\bcompare\b/.test(s)) return "vs";
  if (/\balternatives?\b|\binstead of\b|\breplace(ment)? for\b|\bswitch(ing)? from\b/.test(s)) return "alternatives";
  if (/\b(price|pricing|cost|costs|cheap|cheapest|afford|budget|free plan|per month|\$)\b/.test(s)) return "pricing";
  if (/\b(best|top|recommend|which (tool|software|platform|app|service|agency)|what (tool|software|platform))\b/.test(s)) return "best";
  if (/^(how|can i|what's the best way|steps)\b|\bhow (do|to|can)\b/.test(s)) return "howto";
  if (/\b(fix|problem|issue|struggl|not working|why (is|does|are))\b/.test(s)) return "problem";
  return "other";
}

// Funnel stage when the source gives none: choosing questions are bottom, problem / how-to middle, the rest top.
export const funnelOf = (qtype) => (["best", "vs", "alternatives", "pricing"].includes(qtype) ? "bottom" : ["howto", "problem"].includes(qtype) ? "middle" : "top");

// Prompts saved before Nov 29 2026 have no question type: set it once (free, regex only).
export async function backfillQtype() {
  const rows = await q("SELECT id, prompt, funnel FROM prompts WHERE qtype = '' LIMIT 20000");
  for (const r of rows) { const t = qtypeOf(r.prompt); await pool.query("UPDATE prompts SET qtype = $2, funnel = CASE WHEN funnel = '' THEN $3 ELSE funnel END WHERE id = $1", [r.id, t, funnelOf(t)]); }
  return rows.length;
}

async function addPrompts(b, list, source) {
  let added = 0;
  for (const p of list) {
    const text = String(p.prompt || "").trim().slice(0, 500);
    if (text.length < 8) continue;
    let topicId = null;
    if (p.topic) topicId = (await one(`INSERT INTO topics (brand_id, name) VALUES ($1,$2) ON CONFLICT (brand_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [b.id, String(p.topic).slice(0, 80)])).id;
    const r = await pool.query(`INSERT INTO prompts (brand_id, topic_id, prompt, persona, intent, source, country, budget, use_case, lang, qtype, audience, variant_of, quote, branded, funnel, active)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT DO NOTHING`,
      [b.id, topicId, text, String(p.persona || "").slice(0, 80), String(p.intent || "").slice(0, 30), source, String(p.country || "").toUpperCase().slice(0, 2), String(p.budget || "").slice(0, 40), String(p.use_case || "").slice(0, 80),
       ["plain", "jargon"].includes(p.lang) ? p.lang : "", p.qtype || qtypeOf(text), p.audience === "dev" ? "dev" : "", p.variant_of || null, String(p.quote || "").slice(0, 500), p.branded ?? isBranded(b, text),
       ["top", "middle", "bottom"].includes(p.funnel) ? p.funnel : funnelOf(p.qtype || qtypeOf(text)), p.active !== false]);
    added += r.rowCount || 0;
  }
  return added;
}
export { addPrompts as addPromptRows };

// ---------- mine: calls, tickets, chats, Reddit ----------
export async function mine(b, input, ctx, progress = () => {}) {
  const kind = ["calls", "tickets", "chats", "reddit", "reviews", "other"].includes(input.kind) ? input.kind : "other";
  let corpus = String(input.text || "").slice(0, 120_000);
  let threads = [];
  if (kind === "reddit") {
    progress("searching Reddit");
    const qs = (input.queries && input.queries.length ? input.queries : (await chatJson([{ role: "user", content:
`${b.name} (${b.domain}): ${b.about}
Write 6 short Reddit search queries (2-5 words) that find threads where buyers of this kind of product ask what to use, compare options or complain about the problem it solves. No brand names.
Return JSON only: {"queries":["..."]}` }], { ctx, max_tokens: 300 })).queries || []).slice(0, 8);
    const posts = new Map();
    await lanes(qs, 3, async (qq) => {
      const r = await call("scrapecreators:v1/reddit/search", { query: qq, sort: "relevance", timeframe: "year", trim: true }, { ctx, ttlDays: 14 }).catch(() => null);
      for (const p of (r && r.posts) || []) { const id = p.id || p.post_id; if (id && !posts.has(id)) posts.set(id, { id, title: p.title || "", text: String(p.selftext || "").slice(0, 1200), url: p.url || p.permalink || "", sub: p.subreddit || "", comments: Number(p.num_comments || 0) }); }
    });
    threads = [...posts.values()].sort((x, y) => y.comments - x.comments).slice(0, 40);
    corpus = threads.map((t, i) => `[${i}] r/${t.sub}: ${t.title}\n${t.text}`).join("\n\n");
  }
  if (!corpus.trim()) throw new Error(kind === "reddit" ? "Reddit returned no threads" : "paste some text first");
  progress("reading for buyer questions");
  // Long transcripts: read in pieces.
  const pieces = [];
  for (let i = 0; i < corpus.length && pieces.length < 6; i += 20000) pieces.push(corpus.slice(i, i + 20000));
  const found = [];
  await lanes(pieces, 3, async (piece) => {
    const j = await chatJson([{ role: "user", content:
`You read ${kind === "calls" ? "sales call transcripts" : kind === "tickets" ? "support tickets" : kind === "chats" ? "chat conversations" : kind === "reddit" ? "Reddit threads" : kind === "reviews" ? "reviews" : "notes"} for ${b.name} (${b.domain}): ${b.about}

Find the questions buyers have BEFORE they choose a product like this, and turn each into the prompt they would type into ChatGPT. Use THEIR words, not the vendor's jargon. Keep a real constraint they mention (budget, team size, tool they use now, country, industry). Never name ${b.name}. Competitor names are fine for "X vs Y" or "alternatives to X" prompts.
"""
${piece}
"""
Return JSON only: {"prompts":[{"prompt":"<under 30 words>","quote":"<the line it came from, max 25 words>","persona":"<role if clear>","budget":"<if said>","use_case":"<2-4 words>","country":"<2-letter code if said>","topic":"<2-4 words>","funnel":"top|middle|bottom"${kind === "reddit" ? ',"thread":<[index] of the thread>' : ""}}]}
Up to 25 prompts. Skip support how-tos about using ${b.name} itself (those are not buying questions).` }], { ctx, max_tokens: 4000, model: FAST_MODEL }).catch(() => ({ prompts: [] }));
    found.push(...(j.prompts || []).filter((p) => p && p.prompt));
  });
  for (const p of found) if (kind === "reddit" && Number.isInteger(p.thread) && threads[p.thread]) p.quote = `${p.quote || ""} (${threads[p.thread].url})`.trim();
  // Dedupe near-identical prompts.
  const seen = new Set();
  const uniq = found.filter((p) => { const k = p.prompt.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); if (seen.has(k)) return false; seen.add(k); return true; });
  const added = input.add === false ? 0 : await addPrompts(b, uniq.map((p) => ({ ...p, topic: p.topic || `From ${kind}` })), kind);
  return { kind, found: uniq.length, added, prompts: uniq.slice(0, 60), threads: threads.length };
}

// ---------- variants ----------
export async function variants(b, input, ctx, progress = () => {}) {
  const ps = await q(`SELECT * FROM prompts WHERE brand_id = $1 AND id = ANY($2::int[])`, [b.id, (input.promptIds || []).map(Number)]);
  if (!ps.length) throw new Error("pick prompts first");
  const want = input.dims || ["lang", "persona", "budget", "qtype"];
  const countries = (input.countries || []).map((c) => String(c).toUpperCase().slice(0, 2)).filter(Boolean).slice(0, 8);
  const comps = (b.competitors || []).map((c) => c.name).slice(0, 6);
  let added = 0;
  await lanes(ps, 3, async (p) => {
    const rows = [];
    if (want.some((d) => d !== "country")) {
      const j = await chatJson([{ role: "user", content:
`Buyer prompt: "${p.prompt}"
Business (never name it): ${b.name} — ${b.about}
Competitors (may be named in vs / alternatives prompts): ${comps.join(", ") || "(none)"}
Write variants of this prompt:
${want.includes("lang") ? `- lang: one in PLAIN buyer language (no industry terms) and one in INDUSTRY JARGON (the terms vendors and experts use)\n` : ""}${want.includes("persona") ? `- persona: the same need asked by 3 different buyer roles\n` : ""}${want.includes("budget") ? `- budget: the same need with 3 budgets (free / small / enterprise)\n` : ""}${want.includes("use_case") ? `- use_case: 3 different use cases or industries\n` : ""}${want.includes("qtype") ? `- qtype: one "best X for Y", one "X vs Y" (two named competitors), one "alternatives to <competitor>", one pricing question\n` : ""}
Return JSON only: {"variants":[{"dim":"lang|persona|budget|use_case|qtype","prompt":"<under 30 words>","lang":"plain|jargon|","persona":"","budget":"","use_case":"","qtype":"best|vs|alternatives|pricing|"}]}` }], { ctx, max_tokens: 2000, model: FAST_MODEL }).catch(() => ({ variants: [] }));
      // A variant changes one thing; everything else (country included) stays the parent's.
      const keep = (v, dim) => (v.dim === dim ? v[dim] : p[dim]);
      rows.push(...(j.variants || []).filter((v) => v && v.prompt).map((v) => ({ prompt: v.prompt, branded: false, country: p.country,
        lang: keep(v, "lang"), persona: keep(v, "persona"), budget: keep(v, "budget"), use_case: keep(v, "use_case"), qtype: v.dim === "qtype" ? v.qtype : p.qtype })));
    }
    if (countries.length) for (const c of countries) rows.push({ prompt: p.prompt, country: c, lang: p.lang, persona: p.persona, budget: p.budget, use_case: p.use_case, qtype: p.qtype });
    const topic = p.topic_id ? (await one("SELECT name FROM topics WHERE id = $1", [p.topic_id])).name : null;
    added += await addPrompts(b, rows.map((v) => ({ ...v, topic, intent: p.intent, funnel: p.funnel, audience: p.audience, variant_of: p.id })), "variant");
    progress(`variants for ${p.id}`);
  });
  return { prompts: ps.length, added };
}

// ---------- third-party profiles ----------
export const PROFILE_SITES = [
  ["g2.com", "G2"], ["capterra.com", "Capterra"], ["trustradius.com", "TrustRadius"], ["getapp.com", "GetApp"], ["producthunt.com", "Product Hunt"],
  ["github.com", "GitHub"], ["crunchbase.com", "Crunchbase"], ["linkedin.com/company", "LinkedIn"], ["wikipedia.org", "Wikipedia"], ["trustpilot.com", "Trustpilot"],
];
export async function profiles(b, input, ctx, progress = () => {}) {
  const have = await q("SELECT * FROM profiles WHERE brand_id = $1", [b.id]);
  const found = new Map(have.map((p) => [p.url, p]));
  for (const u of input.urls || []) if (/^https?:\/\//.test(u)) found.set(u, { url: u, site: hostOf(u) });
  if (input.find !== false) {
    progress("finding profiles");
    await lanes(PROFILE_SITES, 3, async ([site, label]) => {
      if ([...found.values()].some((p) => p.site === label)) return;
      const r = await call("serper:search", { q: `"${b.name}" site:${site}`, num: 5 }, { ctx, ttlDays: 30 }).catch(() => null);
      const hit = ((r && r.organic) || []).find((o) => o.link && o.link.includes(site.split("/")[0]) && (o.title + " " + o.snippet + " " + o.link).toLowerCase().includes(b.name.toLowerCase().split(" ")[0]));
      if (hit) found.set(hit.link, { url: hit.link, site: label });
    });
  }
  const list = [...found.values()].slice(0, 15);
  const out = [];
  await lanes(list, 3, async (p) => {
    progress(`reading ${p.site}`);
    const page = await call("serper:scrape", { url: p.url, includeMarkdown: true }, { ctx, ttlDays: input.fresh ? 0 : 7 }).catch(() => null);
    const text = String((page && (page.markdown || page.text)) || "").slice(0, 9000);
    let j = { description: "", issues: [], other_company: "" }, readErr = text ? null : "the page could not be fetched";
    if (text) j = await chatJson([{ role: "user", content:
`A third-party profile page (${p.site}) about ${b.name} (${b.domain}).
Ground truth from ${b.name}:
About: ${b.about}
Facts:
${String(b.facts || "").slice(0, 3000)}

Page:
"""
${text}
"""
Return JSON only:
{"description":"<how the page describes ${b.name}, 1-2 sentences, from the page>",
 "other_company":"<if this page is about a DIFFERENT company that shares the name, say which; else empty>",
 "issues":[{"field":"pricing|features|category|integrations|company|description|other","says":"<what the page says>","truth":"<what is true>","severity":"high|medium|low"}]}
issues: only what is wrong or out of date against the ground truth (old prices, missing or removed features, old category, wrong HQ / founders / size). Empty if none.` }], { ctx, max_tokens: 1200, model: FAST_MODEL }).catch((e) => { readErr = `the page could not be read: ${String(e.message || e).slice(0, 150)}`; return j; });
    // A failed refresh never overwrites the last good read (its issues feed the action plan): keep it, mark the failure.
    const prev = have.find((x) => x.url === p.url && x.checked_at);
    if (readErr && prev) { out.push(await one("UPDATE profiles SET read_error = $2, failed_at = now() WHERE id = $1 RETURNING *", [prev.id, readErr])); return; }
    const row = await one(`INSERT INTO profiles (brand_id, site, url, description, issues, other_company, checked_at) VALUES ($1,$2,$3,$4,$5,$6,now())
      ON CONFLICT (brand_id, url) DO UPDATE SET site=$2, description=$4, issues=$5, other_company=$6, checked_at=now(), read_error=$7, failed_at=CASE WHEN $7::text IS NULL THEN NULL ELSE now() END RETURNING *`,
      [b.id, p.site, p.url, String(j.description || (readErr ? "(page could not be read)" : "")).slice(0, 600), JSON.stringify((j.issues || []).slice(0, 10)), j.other_company && String(j.other_company).length > 3 ? String(j.other_company).slice(0, 200) : null, readErr]);
    out.push(row);
  });
  // Consistency: your own site's descriptions (title, meta, Open Graph, Organization schema, About page, llms.txt)
  // and every profile, against your one-liner.
  progress("comparing descriptions");
  const own = [];
  const dom = cleanDomain(b.domain);
  for (const [where, path] of [["homepage", "/"], ["about page", "/about"]]) {
    const r = await get(`https://${dom}${path}`, { ua: BROWSER_UA });
    if (r.status !== 200) continue;
    const f = pageFacts(r.body, r.url);
    if (path === "/") {
      if (f.title) own.push({ site: "Your site: homepage title", description: f.title });
      if (f.description) own.push({ site: "Your site: meta description", description: f.description });
      const org = (String(r.body).match(/"@type"\s*:\s*"Organization"[\s\S]{0,1500}?"description"\s*:\s*"([^"]{20,500})"/) || [])[1];
      if (org) own.push({ site: "Your site: Organization schema", description: org });
    } else own.push({ site: "Your site: about page", description: f.text.slice(0, 400) });
  }
  const lt = await get(`https://${dom}/llms.txt`, { ua: BROWSER_UA });
  if (lt.status === 200 && !/<html/i.test(lt.body.slice(0, 300))) own.push({ site: "Your site: llms.txt", description: lt.body.replace(/^#.*\n/, "").trim().slice(0, 400) });
  const desc = [...own, ...out.filter((p) => p.description && !p.description.startsWith("("))];
  let consistency = null;
  if (desc.length) {
    consistency = await chatJson([{ role: "user", content:
`${b.name}'s own description: ${b.about}
How other sites describe it:
${desc.map((p) => `- ${p.site}: ${p.description}`).join("\n")}
Return JSON only: {"score":<0-100, how consistent the category, buyer and main value are across all of them>,"differences":["<site: what differs>"],"canonical":"<one description, 2 sentences, to use everywhere>"}` }], { ctx, max_tokens: 700, model: FAST_MODEL }).catch(() => null);
  }
  await pool.query("UPDATE brands SET consistency = $2 WHERE id = $1", [b.id, JSON.stringify(consistency || {})]);
  return { profiles: out.length, own: own.length, issues: out.reduce((s, p) => s + (p.issues || []).length, 0), other_company: out.filter((p) => p.other_company).length, consistency };
}

// ---------- why their page wins ----------
async function backlinks(url, ctx) {
  const r = await call("dataforseo:backlinks.summary.live", { target: url, include_subdomains: false }, { ctx, ttlDays: 30 }).catch(() => null);
  const it = r && r.tasks && r.tasks[0] && r.tasks[0].result && r.tasks[0].result[0];
  return it ? { rank: it.rank, backlinks: it.backlinks, referring_domains: it.referring_domains } : null;
}
async function readPage(url, ctx) {
  const raw = await get(url, { ua: BROWSER_UA });
  const f = raw.status === 200 ? pageFacts(raw.body, raw.url) : null;
  let md = "";
  if (!f || f.words < 200) { const s = await call("serper:scrape", { url, includeMarkdown: true }, { ctx, ttlDays: 7 }).catch(() => null); md = String((s && (s.markdown || s.text)) || ""); }
  const { text, ...sig } = f || { text: md };
  return { url, status: raw.status, signals: { ...sig, words: f ? f.words : md.split(/\s+/).length, renderedOnlyWithJs: !!(f && f.words < 150 && md.length > 1500) }, text: (text || md).slice(0, 7000) };
}
export async function comparePages(b, input, ctx, progress = () => {}) {
  const p = input.promptId ? await one("SELECT * FROM prompts WHERE id = $1 AND brand_id = $2", [input.promptId, b.id]) : null;
  let their = input.theirUrl;
  if (!their && p) {
    const src = await q(`SELECT s->>'url' AS url, s->>'domain' AS domain, count(*)::int AS n FROM answers a, jsonb_array_elements(a.sources) s WHERE a.prompt_id = $1 AND a.ok AND a.day > current_date - 30 GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20`, [p.id]);
    const pick = src.find((s) => siteType(s.domain, b) !== "you");
    their = pick && pick.url;
  }
  if (!their) throw new Error("no cited page to compare: run the prompt first or give a URL");
  let yours = input.yourUrl;
  if (!yours) {
    const s = await call("serper:search", { q: `site:${cleanDomain(b.domain)} ${p ? p.prompt : hostOf(their)}`, num: 3 }, { ctx, ttlDays: 14 }).catch(() => null);
    yours = s && s.organic && s.organic[0] && s.organic[0].link;
  }
  progress("reading both pages");
  const [A, B, la, lb] = await Promise.all([readPage(their, ctx), yours ? readPage(yours, ctx) : null, backlinks(their, ctx), yours ? backlinks(yours, ctx) : null]);
  const mentionsA = (b.competitors || []).filter((c) => A.text.toLowerCase().includes(c.name.toLowerCase())).map((c) => c.name);
  const signals = { their: { ...A.signals, backlinks: la, names: mentionsA, namesYou: A.text.toLowerCase().includes(b.name.toLowerCase()) }, yours: B ? { ...B.signals, backlinks: lb } : null };
  progress("writing why");
  const out = await chat(WRITE_MODEL, [{ role: "user", content:
`AI answers ${p ? `to "${p.prompt}" ` : ""}cite THEIR page; ${B ? "not YOURS" : `${b.name} has no matching page`}.
THEIR page ${their}
Signals: ${JSON.stringify(signals.their)}
Text: """${A.text.slice(0, 4500)}"""

${B ? `YOUR page ${yours}\nSignals: ${JSON.stringify(signals.yours)}\nText: """${B.text.slice(0, 4500)}"""` : ""}

${b.name}: ${b.about}
Explain in markdown, plain words:
1. Why the engines trust their page more (be specific: answers the question in the first lines, lists and tables, named options with prices, freshness date, author, schema, backlinks / referring domains, third-party not vendor, works without JavaScript).
2. The 5-8 exact changes to ${B ? "your page" : "a new page"} to beat it (headings, sections, facts, tables, FAQ, schema), most impact first.
3. Whether to get listed ON their page instead (if it is a list or review article), and the pitch in one line.` }], { ctx, max_tokens: 2000 });
  const r = await one("INSERT INTO page_compares (brand_id, prompt_id, their_url, your_url, signals, body) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [b.id, p ? p.id : null, their, yours || null, JSON.stringify(signals), out.text]);
  return { compareId: r.id, their, yours: yours || null, body: out.text };
}

// ---------- trace wrong claims ----------
export async function traceClaims(b, input, ctx, progress = () => {}) {
  const rows = await q(`SELECT a.id, a.facts, a.sources, a.engine, p.prompt FROM answers a JOIN prompts p ON p.id = a.prompt_id
    WHERE a.brand_id = $1 AND a.ok AND jsonb_array_length(a.facts) > 0 AND a.day > current_date - $2::int ${input.answerId ? "AND a.id = $3" : ""} ORDER BY a.day DESC LIMIT 40`,
    input.answerId ? [b.id, Number(input.days) || 30, input.answerId] : [b.id, Number(input.days) || 30]);
  const jobs = [];
  for (const r of rows) for (const f of r.facts) for (const s of (r.sources || []).slice(0, 6)) jobs.push({ a: r, f, s });
  const done = new Set((await q("SELECT answer_id, claim, url FROM claim_traces WHERE brand_id = $1", [b.id])).map((x) => `${x.answer_id}|${x.claim}|${x.url}`));
  const todo = jobs.filter((j) => !done.has(`${j.a.id}|${j.f.claim}|${j.s.url}`)).slice(0, Number(input.max) || 80);
  let found = 0, n = 0;
  await lanes(todo, 4, async ({ a, f, s }) => {
    const page = await call("serper:scrape", { url: s.url, includeMarkdown: true }, { ctx, ttlDays: 14 }).catch(() => null);
    const text = String((page && (page.markdown || page.text)) || "");
    let verdict = "unreadable", quote = "";
    if (text) {
      const j = await chatJson([{ role: "user", content:
`Claim an AI answer made about ${b.name}: "${f.claim}"
What is true: "${f.truth}"
Page ${s.url}:
"""
${text.slice(0, 9000)}
"""
Does this page state the claim (or the wrong fact behind it)? Return JSON only: {"verdict":"states|supports|silent","quote":"<the exact sentence from the page, if any>"}` }], { ctx, max_tokens: 300 }).catch(() => ({}));
      verdict = ["states", "supports", "silent"].includes(j.verdict) ? j.verdict : "silent";
      quote = String(j.quote || "").slice(0, 500);
    }
    if (verdict === "states" || verdict === "supports") found++;
    await pool.query("INSERT INTO claim_traces (brand_id, answer_id, claim, truth, url, verdict, quote) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING", [b.id, a.id, f.claim, f.truth || "", s.url, verdict, quote]);
    // A third-party page that says the wrong thing: ask them to correct it.
    if ((verdict === "states" || verdict === "supports") && siteType(hostOf(s.url), b) !== "you") {
      await pool.query(`INSERT INTO outreach (brand_id, kind, url, domain, title, why, prompt_ids) VALUES ($1,'correction',$2,$3,$4,$5,'{}') ON CONFLICT (brand_id, kind, url) DO UPDATE SET why = EXCLUDED.why, updated_at = now()`,
        [b.id, s.url, hostOf(s.url), s.title || "", `Says "${quote || f.claim}". True: ${f.truth}`.slice(0, 600)]);
    }
    progress(`pages read ${++n} of ${todo.length}`);
  });
  return { answers: rows.length, read: todo.length, sources: found };
}

// ---------- outreach ----------
const LISTICLE = /\b(best|top \d+|top ten|alternatives|vs\.?|versus|compared|comparison|review|tools|software|platforms|apps)\b/i;
// Build the list from citations: list articles and threads cited in answers that name a competitor and not you.
export async function buildOutreach(b, input, ctx) {
  const rows = await q(`SELECT a.prompt_id, a.me, a.mentions, s->>'url' AS url, s->>'domain' AS domain, s->>'title' AS title FROM answers a, jsonb_array_elements(a.sources) s
    WHERE a.brand_id = $1 AND a.ok AND a.day > current_date - $2::int`, [b.id, Number(input.days) || 30]);
  const by = new Map();
  for (const r of rows) {
    const type = siteType(r.domain, b);
    if (type === "you" || type === "competitor") continue;
    const kind = /reddit\.com|youtube\.com|youtu\.be|quora\.com|news\.ycombinator\.com|stackoverflow\.com/.test(r.domain) ? "thread" : LISTICLE.test(`${r.title} ${r.url}`) || type === "review" ? "listicle" : null;
    if (!kind) continue;
    const x = by.get(r.url) || by.set(r.url, { kind, url: r.url, domain: r.domain, title: r.title || "", answers: 0, without: 0, prompts: new Set() }).get(r.url);
    x.answers++; x.prompts.add(r.prompt_id);
    if (!r.me && (r.mentions || []).length) x.without++;
  }
  let added = 0;
  for (const x of [...by.values()].filter((x) => x.without > 0).sort((p, q2) => q2.without - p.without).slice(0, 200)) {
    const r = await pool.query(`INSERT INTO outreach (brand_id, kind, url, domain, title, why, answers, prompt_ids) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (brand_id, kind, url) DO UPDATE SET answers = EXCLUDED.answers, prompt_ids = EXCLUDED.prompt_ids, why = EXCLUDED.why, updated_at = now()`,
      [b.id, x.kind, x.url, x.domain, x.title.slice(0, 300), `Cited in ${x.answers} answers; ${x.without} of them name competitors and not ${b.name}.`, x.answers, [...x.prompts]]);
    added += r.rowCount || 0;
  }
  return { targets: by.size, saved: added };
}

// Find the author + email of one target, then write the pitch. ≈ 1-3 credits.
export async function workOutreach(b, input, ctx, progress = () => {}) {
  const o = await one("SELECT * FROM outreach WHERE id = $1 AND brand_id = $2", [input.id, b.id]);
  if (!o) throw new Error("outreach target not found");
  progress("reading the page");
  const page = await call("serper:scrape", { url: o.url, includeMarkdown: true }, { ctx, ttlDays: 14 }).catch(() => null);
  const text = String((page && (page.markdown || page.text)) || "").slice(0, 9000);
  const raw = o.kind === "thread" ? null : await get(o.url, { ua: BROWSER_UA }).catch(() => null);
  const f = raw && raw.status === 200 ? pageFacts(raw.body, raw.url) : null;
  const j = await chatJson([{ role: "user", content:
`Page ${o.url} (${o.kind}). Find who wrote it and what it lists.
Meta author: ${f ? f.author : ""}
"""
${text}
"""
Return JSON only: {"author":"<full name or empty>","author_url":"<their profile / about link if on the page>","lists":["<products the page recommends>"],"updated":"<date the page says it was updated, if any>"}` }], { ctx, max_tokens: 500 }).catch(() => ({}));
  let email = o.email, status = o.email_status;
  const author = String(j.author || f?.author || "").trim();
  if (author && author.split(" ").length >= 2 && !email && o.kind !== "thread" && input.findEmail !== false) {
    progress("finding the email");
    const [first, ...rest] = author.split(" ");
    const m = await call("apollo:people.match", { firstName: first, lastName: rest.join(" "), domain: cleanDomain(o.domain) }, { ctx, ttlDays: 60 }).catch(() => null);
    email = (m && m.person && m.person.email) || "";
    if (email) { const v = await call("million-verifier:validate", { email }, { ctx, ttlDays: 60 }).catch(() => null); status = String((v && v.result) || "unknown"); }
  }
  progress("writing the pitch");
  const ask = o.kind === "correction" ? `They state something wrong about ${b.name}: ${o.why}. Ask for a correction, give the right fact and a source on ${b.domain}.`
    : o.kind === "thread" ? `This is a public thread (Reddit / YouTube / forum). Write a helpful reply that answers the original question honestly, names 2-3 options including ${b.name} with one line each, and says you work at ${b.name}. No links unless they help.${o.thread ? `\nThe thread: ${o.thread.title}\n${o.thread.body}\nTop comments:\n${(o.thread.top || []).map((c) => `- ${c.text}`).join("\n").slice(0, 3000)}\n${o.thread.you ? `${b.name} is already named in it: add to that, do not repeat it.` : ""}` : ""}`
    : o.kind === "code" ? `This page has an old code example for ${b.name}'s SDK: ${o.why}. Ask the author to update it; give the current install line and code in one short block.`
    : `They recommend ${(j.lists || []).slice(0, 6).join(", ") || "other tools"} and not ${b.name}. Pitch being added: one line on what ${b.name} does better for their readers, one proof point, offer a demo account or data. Short, no flattery.`;
  const d = await chat(FAST_MODEL, [{ role: "user", content:
`Write ${o.kind === "thread" ? "a reply" : "a short email (subject line + 70-120 words)"} from ${b.name}.
${b.name} (${b.domain}): ${b.about}
Facts: ${String(b.facts || "").slice(0, 1500)}
Page: ${o.title || o.url}${author ? ` by ${author}` : ""}
${ask}
Plain words. No "I hope this finds you well".` }], { ctx, max_tokens: 600 });
  return one(`UPDATE outreach SET author=$3, author_url=$4, email=$5, email_status=$6, draft=$7, email_verified = CASE WHEN $6 <> '' AND $5 <> '' THEN $5 ELSE email_verified END, status=CASE WHEN status='new' THEN 'drafted' ELSE status END, updated_at=now() WHERE id=$1 AND brand_id=$2 RETURNING *`,
    [o.id, b.id, author.slice(0, 120), String(j.author_url || "").slice(0, 300), email || "", status || "", d.text]);
}

// ---------- Reddit / YouTube threads: read them ----------
const flat = (cs, out = []) => { for (const c of cs || []) { out.push(c); const kids = (c.replies && (c.replies.items || c.replies)) || c.children || []; if (Array.isArray(kids)) flat(kids, out); } return out; };
const textOf = (c) => String((c && (c.body || c.content || c.text || c.comment || (c.snippet && c.snippet.textDisplay))) || "");
// Is the brand (or a competitor) already in the thread? What do people there say? ≈ 0.2-0.4 credits a thread.
export async function readThreads(b, input, ctx, progress = () => {}) {
  const rows = await q(`SELECT * FROM outreach WHERE brand_id = $1 AND kind = 'thread' ${input.id ? "AND id = $2" : "AND (thread IS NULL OR updated_at < now() - interval '7 days')"} ORDER BY answers DESC LIMIT ${Math.min(Number(input.max) || 25, 60)}`, input.id ? [b.id, input.id] : [b.id]);
  const names = [{ key: "you", name: b.name, terms: [b.name, cleanDomain(b.domain), ...(b.aliases || [])] }, ...(b.competitors || []).map((c) => ({ key: c.name, name: c.name, terms: [c.name, cleanDomain(c.domain || ""), ...(c.aliases || [])] }))];
  const has = (t, terms) => terms.filter((x) => x && x.length > 2).some((x) => new RegExp(`(^|[^a-z0-9])${x.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`).test(t));
  let n = 0, failed = 0;
  for (const o of rows) {
    progress(`threads ${++n} of ${rows.length}`);
    let title = "", body = "", comments = [];
    if (/reddit\.com/.test(o.domain)) {
      const r = await call("scrapecreators:v1/reddit/post/comments", { url: o.url, trim: true }, { ctx, ttlDays: 7 }).catch(() => null);
      // A failed fetch is not an empty thread: keep the last good read and try again next time.
      if (!r) { failed++; continue; }
      const post = (r && (r.post || (r.posts && r.posts[0]))) || {};
      title = post.title || o.title; body = String(post.selftext || post.body || "");
      comments = flat(r && r.comments).map((c) => ({ author: c.author || "", text: textOf(c).slice(0, 600), score: Number(c.score || c.ups || 0) }));
    } else if (/youtube\.com|youtu\.be/.test(o.domain)) {
      const [v, c] = await Promise.all([
        call("scrapecreators:v1/youtube/video", { url: o.url }, { ctx, ttlDays: 7 }).catch(() => null),
        call("scrapecreators:v1/youtube/video/comments", { url: o.url }, { ctx, ttlDays: 7 }).catch(() => null),
      ]);
      // Both parts are needed: a video without its comments is not a full read. Keep the last good one.
      if (!v || !c) { failed++; continue; }
      title = (v && v.title) || o.title; body = String((v && v.description) || "");
      comments = flat(c && (c.comments || c.items)).map((x) => ({ author: (x.author && (x.author.name || x.author.title)) || x.author || "", text: textOf(x).slice(0, 600), score: Number(x.likes || x.likeCount || x.engagement && x.engagement.likes || 0) }));
    } else continue;
    const all = [title, body, ...comments.map((x) => x.text)].join("\n").toLowerCase();
    const named = names.filter((x) => has(all, x.terms)).map((x) => x.key);
    const thread = { title: String(title).slice(0, 300), body: body.slice(0, 1500), comments: comments.length, top: comments.sort((x, y) => y.score - x.score).slice(0, 8), you: named.includes("you"), competitors: named.filter((x) => x !== "you"), read_at: new Date().toISOString() };
    const why = `${o.why.replace(/ In the thread:.*$/, "")} In the thread: ${thread.you ? `${b.name} is already named` : `${b.name} is not named`}${thread.competitors.length ? `; ${thread.competitors.join(", ")} named` : ""}; ${comments.length} comments.`;
    await pool.query("UPDATE outreach SET thread = $2, why = $3, title = coalesce(nullif(title, ''), $4), updated_at = now() WHERE id = $1", [o.id, JSON.stringify(thread), why.slice(0, 600), String(title).slice(0, 300)]);
  }
  return { threads: rows.length, read: rows.length - failed, failed };
}

// ---------- after a send: did the page change? ----------
export async function recheckOutreach(b, input, ctx, progress = () => {}) {
  const rows = await q(`SELECT * FROM outreach WHERE brand_id = $1 AND kind IN ('listicle','correction','code') AND status IN ('sent','replied') ${input.id ? "AND id = $2" : ""} LIMIT 60`, input.id ? [b.id, input.id] : [b.id]);
  let won = 0, n = 0;
  for (const o of rows) {
    progress(`pages ${++n} of ${rows.length}`);
    const page = await call("serper:scrape", { url: o.url, includeMarkdown: true }, { ctx, ttlDays: 0 }).catch(() => null);
    const text = String((page && (page.markdown || page.text)) || "");
    if (!text) continue;
    const j = await chatJson([{ role: "user", content:
`Page ${o.url}. We asked them: ${o.kind === "correction" ? `to correct this: ${o.why}` : o.kind === "code" ? `to update an old code example: ${o.why}` : `to list ${b.name} (${b.domain})`}.
"""
${text.slice(0, 9000)}
"""
Did they do it? Return JSON only: {"done":true|false,"evidence":"<the sentence that shows it, or what the page still says>"}` }], { ctx, max_tokens: 300 }).catch(() => ({}));
    if (j.done) { won++; await pool.query("UPDATE outreach SET status = 'won', why = why || $2, updated_at = now() WHERE id = $1", [o.id, ` Done (${new Date().toISOString().slice(0, 10)}): ${String(j.evidence || "").slice(0, 200)}`]); }
  }
  return { checked: rows.length, won };
}

// ---------- where do the old code examples come from? ----------
export async function codeSources(b, input, ctx, progress = () => {}) {
  const rows = await q(`SELECT a.code FROM answers a JOIN prompts p ON p.id = a.prompt_id WHERE a.brand_id = $1 AND p.audience = 'dev' AND a.day > current_date - 30 AND jsonb_array_length(a.code) > 0`, [b.id]);
  const keys = new Map();
  for (const r of rows) for (const c of r.code || []) {
    if (!c.issue) continue;
    const dep = c.issue.match(/^deprecated: (.+?)( →|$)/);
    const qstr = dep ? `"${dep[1].slice(0, 60)}"` : c.version ? `"${c.pkg}@${c.version}" OR "${c.pkg}==${c.version}" OR "${c.pkg}" "${c.version}"` : `"${c.pkg}"`;
    if (!keys.has(qstr)) keys.set(qstr, c);
  }
  let saved = 0, n = 0;
  for (const [qstr, c] of [...keys.entries()].slice(0, Number(input.max) || 15)) {
    progress(`searches ${++n} of ${Math.min(keys.size, Number(input.max) || 15)}`);
    const r = await call("serper:search", { q: qstr, num: 10 }, { ctx, ttlDays: 14 }).catch(() => null);
    for (const o of ((r && r.organic) || []).slice(0, 8)) {
      const own = cleanDomain(o.link).endsWith(cleanDomain(b.domain)) || ((b.devtool || {}).docs_url && cleanDomain(o.link) === cleanDomain(b.devtool.docs_url));
      const res = await pool.query(`INSERT INTO outreach (brand_id, kind, url, domain, title, why) VALUES ($1,'code',$2,$3,$4,$5) ON CONFLICT (brand_id, kind, url) DO UPDATE SET why = EXCLUDED.why, updated_at = now()`,
        [b.id, o.link, hostOf(o.link), String(o.title || "").slice(0, 300), `${own ? "YOUR page" : "Third-party page"} with the old code agents copy: ${c.pkg ? c.pkg + " " : ""}${c.issue}. ${own ? "Update it." : "Ask them to update it, or answer with the current version."}`.slice(0, 600)]);
      saved += res.rowCount || 0;
    }
  }
  return { issues: keys.size, pages: saved };
}

// ---------- original benchmarks and research ----------
export async function researchIdeas(b, input, ctx, progress = () => {}) {
  const { overview, openQuestions, citations } = await import("./metrics.mjs");
  progress("reading your data");
  const [o, open, ci] = await Promise.all([overview(b, { days: 30 }), openQuestions(b, { days: 30 }), citations(b, { days: 30 })]);
  const researchy = ci.urls.filter((u) => /(study|report|survey|benchmark|data|statistics|research|index|state-of)/i.test(`${u.url} ${u.title}`)).slice(0, 15);
  const out = await chat(WRITE_MODEL, [{ role: "user", content:
`You plan original research that AI answer engines will cite for ${b.name} (${b.domain}): ${b.about}
Topics: ${(await q("SELECT name FROM topics WHERE brand_id = $1", [b.id])).map((t) => t.name).join(", ")}
Questions where no product is recommended: ${open.slice(0, 12).map((x) => `"${x.prompt}"`).join("; ") || "(none yet)"}
Research pages the engines already cite in this space: ${researchy.map((u) => `${u.title || u.url} (${u.answers} answers)`).join("; ") || "(none)"}
Data this app already holds (usable as a study): ${o.kpis.answers} AI answers over 30 days on ${o.engines.length} engines, share of voice for ${o.brands.length} brands, ${ci.domains.length} cited domains.
Write 5 study ideas in markdown, best first. For each: a title an article would quote ("X% of …"), the question it answers, the method and data source (public data, a survey of N customers, your product's anonymized usage, or this app's AI-answer data), sample size and time to run, the 3 stats it will produce, which buyer prompts it should win, and who will cite it. Then for the first idea: an outline of the report page (H2s), the chart list, and the press / newsletter list to pitch. Plain words.` }], { ctx, max_tokens: 3500 });
  // The first idea that runs on this app's own data needs no new data: give its dataset too.
  const dataset = { engines: o.engines.map((e) => ({ engine: e.name, answers: e.answers, visibility: e.visibility, cited: e.cited })), brands: o.brands.map((x) => ({ brand: x.name, visibility: x.visibility, share_of_voice: x.sov, recommended: x.recommended, first_pick: x.top })), cited_domains: ci.domains.slice(0, 50).map((d) => ({ domain: d.domain, type: d.type, answers: d.answers })) };
  const r = await one("INSERT INTO briefs (brand_id, title, body) VALUES ($1,$2,$3) RETURNING id", [b.id, `Research ideas · ${new Date().toISOString().slice(0, 10)}`, out.text + "\n\n## Dataset you already have (AI answers, last 30 days)\n\n```json\n" + JSON.stringify(dataset, null, 1).slice(0, 12000) + "\n```"]);
  return { briefId: r.id, body: out.text };
}

// ---------- docs audit for coding agents ----------
export async function docsAudit(b, input, ctx, progress = () => {}) {
  const dt = b.devtool || {};
  const root = dt.docs_url || `https://${cleanDomain(b.domain)}/docs`;
  const origin = new URL(root).origin;
  progress("finding docs pages");
  const llms = await get(`https://${cleanDomain(b.domain)}/llms.txt`, { ua: BROWSER_UA });
  const links = new Set([root]);
  for (const m of String(llms.status === 200 ? llms.body : "").matchAll(/https?:\/\/[^\s)>\]"']+/g)) if (/quickstart|getting-started|install|auth|api-key|sdk|setup/i.test(m[0])) links.add(m[0]);
  const home = await get(root, { ua: BROWSER_UA });
  for (const m of String(home.body || "").matchAll(/href=["']([^"'#]+)["']/g)) { try { const u = new URL(m[1], root).href; if (u.startsWith(origin) && /quickstart|getting-started|install|auth|api-key|sdk|setup/i.test(u)) links.add(u); } catch {} }
  const pages = [];
  for (const u of [...links].slice(0, 8)) {
    const r = await get(u, { ua: BROWSER_UA });
    const f = r.status === 200 ? pageFacts(r.body, r.url) : null;
    let md = null;
    for (const alt of [u.replace(/\/$/, "") + ".md", u.replace(/\/$/, "") + "/index.md"]) { const m = await get(alt, { ua: BROWSER_UA }); if (m.status === 200 && !/<html/i.test(m.body.slice(0, 300))) { md = alt; break; } }
    pages.push({ url: u, status: r.status, words: f ? f.words : 0, spa: f ? f.spaShell : false, md, text: f ? f.text.slice(0, 5000) : "" });
    progress(`docs pages ${pages.length}`);
  }
  const readable = pages.filter((p) => p.text);
  if (!readable.length) throw new Error(`no docs page could be read at ${root}`);
  const j = await chatJson([{ role: "user", content:
`Audit ${b.name}'s docs for a coding agent that reads raw HTML, follows steps literally and cannot click a dashboard.
Packages: ${(dt.packages || []).map((p) => `${p.registry}:${p.name}@${p.latest || "?"}`).join(", ") || "(unknown)"}
llms.txt: ${llms.status === 200 ? "yes" : "no"}
${readable.map((p) => `--- ${p.url} (${p.words} words without JavaScript${p.md ? `, markdown at ${p.md}` : ""})\n${p.text}`).join("\n\n").slice(0, 26000)}

Score each 0-2 and say why in one line: install command with exact package name + version; env var names stated; how to get an API key without a UI-only step (or a test key / sandbox mode); auth shown in code; one copy-paste example that runs; expected output shown; errors and fixes listed; works without JavaScript; markdown or llms.txt version; versions current.
Return JSON only: {"score":<0-100>,"checks":[{"name":"","score":0,"why":""}],"fixes":[{"page":"<url>","fix":"<what to change, concrete>","severity":"high|medium|low"}]}` }], { ctx, max_tokens: 2500, model: WRITE_MODEL });
  const issues = (j.fixes || []).slice(0, 15).map((x) => ({ kind: "docs", severity: ["high", "medium", "low"].includes(x.severity) ? x.severity : "medium", title: `Docs for agents: ${String(x.fix).slice(0, 140)}`, detail: String(x.fix).slice(0, 600), url: x.page || root }));
  await pool.query("UPDATE brands SET devtool = devtool || jsonb_build_object('docs_audit', $2::jsonb) WHERE id = $1", [b.id, JSON.stringify({ at: new Date().toISOString(), score: j.score, checks: j.checks || [], pages: pages.map(({ text, ...p }) => p), issues })]);
  return { score: j.score, pages: pages.length, fixes: issues.length };
}
