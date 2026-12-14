// Dashboard numbers, computed from `answers`. Every metric counts answers that came back (ok).
//   visibility    = % of answers that name you
//   share of voice = your mentions / all tracked-brand mentions
//   position      = your rank among tracked brands in the answer (1 = named first)
//   cited         = % of answers that link to your site
import { q } from "./db.mjs";
import { ENGINES, hostOf, APP_API_PAIRS } from "./engines.mjs";
import { brandList, siteType, cleanDomain } from "./analyze.mjs";

const clampDays = (d) => Math.max(1, Math.min(Number(d) || 7, 365));
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const avg = (xs) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null);

async function rows(b, opts0) {
  const { days, engine, topic, offset = 0 } = opts0;
  const params = [b.id, clampDays(days), offset];
  let where = `a.brand_id = $1 AND a.ok AND a.day > current_date - ($2::int + $3::int) AND a.day <= current_date - $3::int`;
  if (engine) { params.push(engine); where += ` AND a.engine = $${params.length}`; }
  if (topic) { params.push(Number(topic)); where += ` AND p.topic_id = $${params.length}`; }
  if (opts0.audience != null) { params.push(opts0.audience); where += ` AND p.audience = $${params.length}`; }
  return q(`SELECT a.id, a.prompt_id, a.engine, a.day::text AS day, a.me, a.me_position, a.me_cited, a.sentiment, a.mentions, a.others, a.sources, a.facts, p.topic_id, p.volume, p.branded,
    a.me_rec, a.me_top, a.recs, a.confused, a.code, a.country, p.lang, p.persona, p.budget, p.use_case, p.qtype, p.funnel, p.audience, p.variant_of, p.prompt
    FROM answers a JOIN prompts p ON p.id = a.prompt_id WHERE ${where}`, params);
}

function score(rows0, b) {
  const rs = rows0.filter((r) => !r.branded);
  const list = brandList(b);
  const by = Object.fromEntries(list.map((x) => [x.key, { key: x.key, name: x.name, domain: x.domain, you: x.key === "me", mentions: 0, pos: [], positive: 0, neutral: 0, negative: 0, cited: 0, rec: 0, top: 0 }]));
  let read = 0, allRec = 0;
  let all = 0;
  for (const r of rs) {
    for (const m of r.mentions || []) {
      const x = by[m.key]; if (!x) continue;
      x.mentions++; all++; x.pos.push(m.position);
      x[m.sentiment || "neutral"]++;
      if (m.rec) { x.rec++; allRec++; }
      if (m.top) x.top++; // first pick: the answer's first recommendation
    }
    if (r.me_rec != null) read++;
    // Site cited: the answer links to the brand's domain, named in the text or not (same rule as the overview).
    for (const x of Object.values(by)) if (x.domain && (r.sources || []).some((s) => s.domain === x.domain || String(s.domain).endsWith("." + x.domain))) x.cited++;
  }
  const n = rs.length;
  return Object.values(by).map((x) => ({
    key: x.key, name: x.name, domain: x.domain, you: x.you,
    answers: x.mentions, visibility: pct(x.mentions, n), sov: pct(x.mentions, all), position: avg(x.pos),
    positive: pct(x.positive, x.mentions), negative: pct(x.negative, x.mentions), cited: pct(x.cited, n),
    // Recommended = the answer suggests it, not just names it. Read only on answers read since Nov 29 2026.
    recommended: read ? pct(x.rec, read) : null, rec_sov: allRec ? pct(x.rec, allRec) : null, top: read ? pct(x.top, read) : null,
  })).sort((p, q2) => q2.visibility - p.visibility);
}

function kpis(all, b) {
  // Visibility, share of voice, position and cited count unbranded prompts only.
  const rs = all.filter((r) => !r.branded);
  const me = score(rs, b).find((x) => x.you) || {};
  const mine = rs.filter((r) => r.me);
  const mineAll = all.filter((r) => r.me);
  return {
    answers: all.length,
    visibility: pct(mine.length, rs.length),
    sov: me.sov || 0,
    position: avg(mine.map((r) => r.me_position).filter(Boolean)),
    positive: pct(mineAll.filter((r) => r.sentiment === "positive").length, mineAll.length),
    negative: pct(mineAll.filter((r) => r.sentiment === "negative").length, mineAll.length),
    cited: pct(rs.filter((r) => r.me_cited).length, rs.length),
    facts: all.reduce((s, r) => s + (r.facts || []).length, 0),
    recommended: (() => { const rd = rs.filter((r) => r.me_rec != null); return rd.length ? pct(rd.filter((r) => r.me_rec).length, rd.length) : null; })(),
    top: (() => { const rd = rs.filter((r) => r.me_rec != null); return rd.length ? pct(rd.filter((r) => r.me_top).length, rd.length) : null; })(),
    mentionedNotRec: (() => { const rd = rs.filter((r) => r.me_rec != null && r.me); return rd.length ? pct(rd.filter((r) => !r.me_rec).length, rd.length) : null; })(),
    confused: all.filter((r) => r.confused).length,
    branded: all.length - rs.length,
    // Visibility weighted by Google search volume: a win on a 5,000/mo keyword counts 500x a 10/mo one.
    demand: (() => { const v = rs.filter((r) => r.volume > 0); const tot = v.reduce((s, r) => s + r.volume, 0); return tot ? pct(v.filter((r) => r.me).reduce((s, r) => s + r.volume, 0), tot) : null; })(),
    demandAnswers: rs.filter((r) => r.volume > 0).length,
  };
}

export { rows as answerRows, kpis as kpisOf, score as scoreOf };

export async function overview(b, opts = {}) {
  const days = clampDays(opts.days);
  const [cur, prev, trendRows, topics, last] = await Promise.all([
    rows(b, { ...opts, days }), rows(b, { ...opts, days, offset: days }),
    rows(b, { ...opts, days: Math.max(days, 30) }),
    q("SELECT id, name FROM topics WHERE brand_id = $1 ORDER BY name", [b.id]),
    q("SELECT max(day)::text AS day, count(*)::int AS n FROM answers WHERE brand_id = $1 AND day = (SELECT max(day) FROM answers WHERE brand_id = $1)", [b.id]),
  ]);
  // Daily visibility, overall and per engine.
  const days_ = {};
  for (const r of trendRows) {
    if (r.branded) continue;
    const d = days_[r.day] || (days_[r.day] = { day: r.day, n: 0, me: 0, e: {} });
    d.n++; if (r.me) d.me++;
    const e = d.e[r.engine] || (d.e[r.engine] = { n: 0, me: 0 }); e.n++; if (r.me) e.me++;
  }
  const trend = Object.values(days_).sort((x, y) => x.day.localeCompare(y.day)).map((d) => ({ day: d.day, visibility: pct(d.me, d.n), engines: Object.fromEntries(Object.entries(d.e).map(([k, v]) => [k, pct(v.me, v.n)])) }));
  const engines = ENGINES.map((e) => {
    const rs = cur.filter((r) => r.engine === e.id);
    return { id: e.id, name: e.name, via: e.via, ...kpis(rs, b) };
  }).filter((e) => e.answers);
  const topicStats = topics.map((t) => { const rs = cur.filter((r) => r.topic_id === t.id); return { id: t.id, name: t.name, ...kpis(rs, b), prompts: new Set(rs.map((r) => r.prompt_id)).size }; });
  const others = {};
  for (const r of cur) for (const o of r.others || []) { const k = o.toLowerCase(); (others[k] || (others[k] = { name: o, answers: 0 })).answers++; }
  return {
    days, lastRun: last[0] && last[0].day, lastRunAnswers: last[0] ? last[0].n : 0,
    kpis: kpis(cur, b), prev: kpis(prev, b), trend, engines, brands: score(cur, b), topics: topicStats,
    discovered: Object.values(others).sort((x, y) => y.answers - x.answers).slice(0, 30).map((o) => ({ ...o, share: pct(o.answers, cur.length) })),
  };
}

// One row per prompt: visibility over the window + the latest answer per engine.
export async function promptTable(b, opts = {}) {
  const days = clampDays(opts.days);
  const [ps, rs, latest] = await Promise.all([
    q(`SELECT p.*, t.name AS topic FROM prompts p LEFT JOIN topics t ON t.id = p.topic_id WHERE p.brand_id = $1 ${opts.topic ? "AND p.topic_id = $2" : ""} ORDER BY p.id`, opts.topic ? [b.id, Number(opts.topic)] : [b.id]),
    rows(b, { ...opts, days }),
    q(`SELECT DISTINCT ON (prompt_id, engine) prompt_id, engine, ok, me, me_position, day::text AS day FROM answers WHERE brand_id = $1 ORDER BY prompt_id, engine, day DESC`, [b.id]),
  ]);
  const by = {};
  for (const r of rs) (by[r.prompt_id] || (by[r.prompt_id] = [])).push(r);
  const lat = {};
  for (const r of latest) (lat[r.prompt_id] || (lat[r.prompt_id] = {}))[r.engine] = r.ok ? (r.me ? r.me_position || 1 : 0) : null;
  return ps.map((p) => {
    const list = (by[p.id] || []).map((r) => ({ ...r, branded: false }));
    const k = kpis(list, b);
    const comp = {};
    for (const r of list) for (const m of r.mentions || []) if (m.key !== "me") comp[m.name] = (comp[m.name] || 0) + 1;
    const top = Object.entries(comp).sort((x, y) => y[1] - x[1]);
    return { id: p.id, prompt: p.prompt, topic: p.topic || "", topic_id: p.topic_id, persona: p.persona, intent: p.intent, source: p.source, active: p.active, volume: p.volume, cpc: p.cpc, kd: p.kd, branded: p.branded, funnel: p.funnel,
      qtype: p.qtype, country: p.country, lang: p.lang, budget: p.budget, use_case: p.use_case, audience: p.audience, variant_of: p.variant_of, quote: p.quote,
      answers: k.answers, visibility: k.visibility, position: k.position, cited: k.cited, positive: k.positive, recommended: k.recommended, top: k.top,
      leader: top[0] ? top[0][0] : "", lostTo: top.map(([nm]) => nm).slice(0, 4), latest: lat[p.id] || {} };
  });
}

export async function citations(b, opts = {}) {
  const rs = await rows(b, opts);
  const dom = {}, url = {};
  for (const r of rs) {
    const seenD = new Set();
    for (const s of r.sources || []) {
      const u = url[s.url] || (url[s.url] = { url: s.url, domain: s.domain, title: s.title, answers: 0, engines: new Set(), prompts: new Set() });
      u.answers++; u.engines.add(r.engine); u.prompts.add(r.prompt_id); if (!u.title && s.title) u.title = s.title;
      if (seenD.has(s.domain)) continue;
      seenD.add(s.domain);
      const d = dom[s.domain] || (dom[s.domain] = { domain: s.domain, answers: 0, engines: new Set(), prompts: new Set(), withMe: 0, competitorOnly: 0 });
      d.answers++; d.engines.add(r.engine); d.prompts.add(r.prompt_id);
      if (r.me) d.withMe++; else if ((r.mentions || []).length) d.competitorOnly++;
    }
  }
  const types = {};
  const domains = Object.values(dom).map((d) => {
    const type = siteType(d.domain, b);
    types[type] = (types[type] || 0) + d.answers;
    return { domain: d.domain, type, answers: d.answers, share: pct(d.answers, rs.length), engines: [...d.engines], prompts: d.prompts.size, withMe: d.withMe, competitorOnly: d.competitorOnly };
  }).sort((x, y) => y.answers - x.answers);
  const urls = Object.values(url).map((u) => ({ url: u.url, domain: u.domain, title: u.title, type: siteType(u.domain, b), answers: u.answers, engines: [...u.engines], prompts: u.prompts.size }))
    .sort((x, y) => y.answers - x.answers).slice(0, 2000);
  const me = cleanDomain(b.domain);
  return {
    answers: rs.length, domains, urls, types,
    yourPages: urls.filter((u) => u.type === "you"),
    // Sites that AI cites in answers that name a competitor and not you: pitch them first.
    outreach: domains.filter((d) => d.competitorOnly > 0 && d.type !== "competitor" && d.type !== "you" && d.domain !== me).sort((x, y) => y.competitorOnly - x.competitorOnly).slice(0, 100),
  };
}

export async function sentimentReport(b, opts = {}) {
  const days = clampDays(opts.days || 30);
  const list = await q(`SELECT a.id, a.engine, a.day::text AS day, a.sentiment, a.mentions, a.facts, p.prompt, p.id AS prompt_id
    FROM answers a JOIN prompts p ON p.id = a.prompt_id WHERE a.brand_id = $1 AND a.ok AND a.me AND a.day > current_date - $2::int ORDER BY a.day DESC, a.id DESC`, [b.id, days]);
  const why = list.map((r) => { const m = (r.mentions || []).find((x) => x.key === "me") || {}; return { id: r.id, prompt_id: r.prompt_id, prompt: r.prompt, engine: r.engine, day: r.day, sentiment: r.sentiment || "neutral", why: m.why || "" }; });
  const facts = list.flatMap((r) => (r.facts || []).map((f) => ({ ...f, id: r.id, prompt_id: r.prompt_id, prompt: r.prompt, engine: r.engine, day: r.day })));
  const count = (s) => why.filter((w) => w.sentiment === s).length;
  return { days, mentions: why.length, positive: count("positive"), neutral: count("neutral"), negative: count("negative"), why, facts };
}

// Prompts you lose: tracked competitors are named, you are not (visibility under 34%).
export async function opportunities(b, opts = {}) {
  const table = await promptTable(b, opts);
  const gaps = table.filter((p) => !p.branded && p.answers && p.visibility < 34 && p.lostTo.length);
  if (!gaps.length) return [];
  const ids = gaps.map((g) => g.id);
  const src = await q(`SELECT prompt_id, sources FROM answers WHERE brand_id = $1 AND ok AND prompt_id = ANY($2::int[]) AND day > current_date - $3::int`, [b.id, ids, clampDays(opts.days)]);
  const urls = {};
  for (const r of src) for (const s of r.sources || []) { const m = urls[r.prompt_id] || (urls[r.prompt_id] = {}); m[s.url] = (m[s.url] || 0) + 1; }
  return gaps.map((g) => ({ ...g, topSources: Object.entries(urls[g.id] || {}).sort((x, y) => y[1] - x[1]).slice(0, 6).map(([u, n]) => ({ url: u, answers: n, type: siteType(hostOf(u), b) })) }))
    .sort((x, y) => x.visibility - y.visibility || y.lostTo.length - x.lostTo.length);
}

// ---------- dimensions ----------
const DIMS = ["qtype", "lang", "persona", "budget", "country", "use_case", "funnel", "audience", "engine"];
export async function dimensions(b, opts = {}) {
  const rs = await rows(b, { ...opts, days: clampDays(opts.days || 30) });
  const out = {};
  for (const d of DIMS) {
    const g = {};
    for (const r of rs) {
      const k = d === "country" ? (r.country || b.country) : (r[d] || "");
      if (!k && d !== "audience") continue;
      (g[k || "buyers"] || (g[k || "buyers"] = [])).push(r);
    }
    out[d] = Object.entries(g).map(([k, list]) => ({ key: k, prompts: new Set(list.map((r) => r.prompt_id)).size, ...kpis(list, b) })).sort((x, y) => y.answers - x.answers);
  }
  // Jargon vs plain: pairs that come from the same parent prompt.
  const fam = {};
  for (const r of rs) { if (!r.lang || r.branded) continue; const k = r.variant_of || r.prompt_id; const f = fam[k] || (fam[k] = { plain: [], jargon: [] }); f[r.lang].push(r); }
  const pairs = [];
  for (const [k, f] of Object.entries(fam)) if (f.plain.length && f.jargon.length) pairs.push({ parent: Number(k), plain: f.plain[0].prompt, jargon: f.jargon[0].prompt, plainVis: kpis(f.plain, b).visibility, jargonVis: kpis(f.jargon, b).visibility, plainRec: kpis(f.plain, b).recommended, jargonRec: kpis(f.jargon, b).recommended });
  return { days: clampDays(opts.days || 30), dims: out, langPairs: pairs };
}

// ---------- open questions: nobody is recommended, or no clear winner ----------
export async function openQuestions(b, opts = {}) {
  const rs = (await rows(b, { ...opts, days: clampDays(opts.days || 30) })).filter((r) => !r.branded && r.me_rec != null);
  const by = {};
  for (const r of rs) (by[r.prompt_id] || (by[r.prompt_id] = [])).push(r);
  const out = [];
  for (const [pid, list] of Object.entries(by)) {
    const none = list.filter((r) => !(r.recs || []).length).length;
    const tally = {};
    for (const r of list) for (const n of r.recs || []) tally[n] = (tally[n] || 0) + 1;
    const leader = Object.entries(tally).sort((x, y) => y[1] - x[1])[0];
    const leaderShare = leader ? leader[1] / list.length : 0;
    const kind = none / list.length >= 0.5 ? "nobody" : leaderShare < 0.34 ? "no_winner" : null;
    if (!kind) continue;
    out.push({ id: Number(pid), prompt: list[0].prompt, volume: list[0].volume, qtype: list[0].qtype, funnel: list[0].funnel, answers: list.length, kind, noneShare: pct(none, list.length), leader: leader ? leader[0] : "", leaderShare: Math.round(leaderShare * 100), you: pct(list.filter((r) => r.me_rec).length, list.length), named: Object.entries(tally).sort((x, y) => y[1] - x[1]).slice(0, 6).map(([n]) => n) });
  }
  return out.sort((x, y) => (y.volume || 0) - (x.volume || 0) || y.answers - x.answers);
}

// ---------- API vs consumer app ----------
export async function apiVsApp(b, opts = {}) {
  const rs = await rows(b, { ...opts, days: clampDays(opts.days || 30) });
  const PAIRS = APP_API_PAIRS;
  const key = (r) => `${r.prompt_id}|${r.day}`;
  const idx = {};
  for (const r of rs) (idx[key(r)] || (idx[key(r)] = {}))[r.engine] = r;
  const out = [];
  for (const [app, api] of PAIRS) {
    const both = Object.values(idx).filter((x) => x[app] && x[api]);
    if (!both.length) { out.push({ app, api, pairs: 0 }); continue; }
    const jac = (a, c) => { const A = new Set(a.map((s) => s.toLowerCase())), C = new Set(c.map((s) => s.toLowerCase())); const u = new Set([...A, ...C]); return u.size ? [...A].filter((x) => C.has(x)).length / u.size : 1; };
    const brandsOf = (r) => (r.recs && r.recs.length ? r.recs : (r.mentions || []).map((m) => m.name));
    const domsOf = (r) => [...new Set((r.sources || []).map((s) => s.domain))];
    const same = both.filter((x) => x[app].me === x[api].me).length;
    const rows2 = both.map((x) => ({ prompt_id: x[app].prompt_id, prompt: x[app].prompt, day: x[app].day, appMe: x[app].me, apiMe: x[api].me, brandOverlap: Math.round(jac(brandsOf(x[app]), brandsOf(x[api])) * 100), sourceOverlap: Math.round(jac(domsOf(x[app]), domsOf(x[api])) * 100), appBrands: brandsOf(x[app]).slice(0, 5), apiBrands: brandsOf(x[api]).slice(0, 5) }));
    out.push({ app, api, pairs: both.length, sameYou: pct(same, both.length), appVisibility: pct(both.filter((x) => x[app].me).length, both.length), apiVisibility: pct(both.filter((x) => x[api].me).length, both.length),
      brandOverlap: Math.round(rows2.reduce((s, r) => s + r.brandOverlap, 0) / rows2.length), sourceOverlap: Math.round(rows2.reduce((s, r) => s + r.sourceOverlap, 0) / rows2.length),
      differ: rows2.filter((r) => r.appMe !== r.apiMe).slice(0, 100) });
  }
  return { days: clampDays(opts.days || 30), pairs: out };
}

// ---------- changes: this week vs last week ----------
export async function changes(b, opts = {}) {
  const days = clampDays(opts.days || 7);
  const [cur, prev, hist] = await Promise.all([rows(b, { days }), rows(b, { days, offset: days }), rows(b, { days: 60, offset: days })]);
  const vis = (list) => { const m = {}; for (const r of list) { if (r.branded) continue; const k = `${r.prompt_id}|${r.engine}`; const x = m[k] || (m[k] = { n: 0, me: 0, prompt: r.prompt, prompt_id: r.prompt_id, engine: r.engine }); x.n++; if (r.me) x.me++; } return m; };
  const a = vis(cur), p = vis(prev);
  const moves = [];
  for (const [k, x] of Object.entries(a)) { const y = p[k]; if (!y) continue; const now = x.me / x.n, before = y.me / y.n; if (Math.abs(now - before) >= 0.5) moves.push({ prompt_id: x.prompt_id, prompt: x.prompt, engine: x.engine, before: Math.round(before * 100), now: Math.round(now * 100), kind: now > before ? "gained" : "lost" }); }
  const seen = new Set(hist.flatMap((r) => [...(r.others || []), ...(r.recs || [])].map((n) => n.toLowerCase())));
  const fresh = {};
  // Once per answer: an untracked product the answer recommends is in both lists.
  for (const r of cur) for (const n of [...new Map([...(r.others || []), ...(r.recs || [])].map((x) => [x.toLowerCase(), x])).values()]) if (!seen.has(n.toLowerCase())) { const f = fresh[n.toLowerCase()] || (fresh[n.toLowerCase()] = { name: n, answers: 0, prompts: new Set() }); f.answers++; f.prompts.add(r.prompt_id); }
  const sc = (list) => Object.fromEntries(score(list, b).map((x) => [x.key, x]));
  const sa = sc(cur), sp = sc(prev);
  const comp = Object.values(sa).map((x) => ({ name: x.name, you: x.you, sov: x.sov, before: sp[x.key] ? sp[x.key].sov : null, delta: sp[x.key] ? Math.round((x.sov - sp[x.key].sov) * 10) / 10 : null })).filter((x) => x.delta != null && Math.abs(x.delta) >= 3);
  const eng = ENGINES.map((e) => { const k1 = kpis(cur.filter((r) => r.engine === e.id), b), k0 = kpis(prev.filter((r) => r.engine === e.id), b); return { id: e.id, name: e.name, now: k1.visibility, before: k0.visibility, answers: k1.answers, delta: k1.answers && k0.answers ? Math.round((k1.visibility - k0.visibility) * 10) / 10 : null }; }).filter((e) => e.delta != null && Math.abs(e.delta) >= 5);
  return { days, moves: moves.sort((x, y) => Math.abs(y.now - y.before) - Math.abs(x.now - x.before)).slice(0, 200), newBrands: Object.values(fresh).filter((f) => f.answers >= 2).map((f) => ({ name: f.name, answers: f.answers, prompts: f.prompts.size })).sort((x, y) => y.answers - x.answers).slice(0, 40), competitors: comp, engines: eng };
}

// ---------- coding agents ----------
export async function codeReport(b, opts = {}) {
  const rs = await rows(b, { ...opts, days: clampDays(opts.days || 30), audience: "dev" });
  const issues = [];
  for (const r of rs) for (const c of r.code || []) if (c.issue) issues.push({ ...c, engine: r.engine, prompt_id: r.prompt_id, prompt: r.prompt, day: r.day });
  const byEngine = ENGINES.filter((e) => rs.some((r) => r.engine === e.id)).map((e) => ({ id: e.id, name: e.name, group: e.group, ...kpis(rs.filter((r) => r.engine === e.id), b) }));
  return { days: clampDays(opts.days || 30), answers: rs.length, kpis: kpis(rs, b), engines: byEngine, brands: score(rs, b), issues: issues.slice(0, 300) };
}
