// Enrichment + signal collectors + scoring writes. Every vendor call is a Graphed Tool.
//
//   enrich      apollo:organizations.enrich (0.92)  → firmographics, tech stack, funding + investors,
//               headcount growth → funding / shared_investor / tech_match / tech_change / headcount_growth
//   hiring      apollo:organizations.job_postings (0.92) → hiring
//   news        serper:news (0.115) + one Haiku call per 25 accounts → news
//   custom      exa:answer (0.575) per question → custom (+ answer with citations on the account)
//   buyers      getleads:contacts.search (≈0) → contacts
//   feeds       getleads:funding.signals + acquisitions.signals (≈0), matched by company name
//   job_change  leadmagic:people.job-change-detector (3.45) per champion
//   inbound     POST /api/inbound/<token> from any tool (visitor ID, forms, demo requests)
import * as db from "./db.mjs";
import { tool, chatJson, FAST, isNoMatch } from "./tools.mjs";
import { fromApollo, domainOf } from "./sources.mjs";
import { fitScore, heatScore, priorityOf, SIGNAL_TYPES } from "./score.mjs";

const day = (d) => new Date(d).toISOString().slice(0, 10);
const low = (s) => String(s || "").toLowerCase();
const DAY = 864e5;
export const normName = (s) => low(s).replace(/&/g, " and ").replace(/\b(inc|llc|ltd|corp|corporation|co|company|gmbh|plc|sa|ag|the)\b\.?/g, "").replace(/[^a-z0-9]+/g, " ").trim();

// ---------- enrich ----------
export async function enrich(ws, acc, { job_id, key } = {}) {
  let o;
  try {
    const r = await tool("apollo:organizations.enrich", { domain: acc.domain }, key);
    o = r.organization || r;
  } catch (e) {
    if (!isNoMatch(e)) throw e;
  }
  await db.spend({ ws_id: ws.id, job_id, what: "enrich", credits: 0.92 });
  if (!o || !o.name) { await db.update("accounts", acc.id, { enriched_at: new Date() }); return { found: false }; }
  const it = fromApollo(o);
  const events = (o.funding_events || []).slice(0, 8).map((f) => ({ date: f.date, type: f.type, amount: f.amount, investors: f.investors, url: f.news_url }));
  const tech = (o.technology_names || []).slice(0, 300);
  const company = { ...acc.company, ...Object.fromEntries(Object.entries(it.company).filter(([, v]) => v != null)),
    total_funding: o.total_funding, total_funding_printed: o.total_funding_printed, latest_round: o.latest_funding_stage, latest_round_date: o.latest_funding_round_date,
    funding_events: events, departments: o.departmental_head_count || undefined };
  const prevTech = acc.tech || [];
  await db.update("accounts", acc.id, { name: o.name || acc.name, apollo_id: it.apollo_id || acc.apollo_id, company, tech, enriched_at: new Date() });

  const s = ws.settings || {};
  const add = (x) => db.addSignal({ ws_id: ws.id, account_id: acc.id, ...x });
  let n = 0;
  for (const f of events) {
    if (!f.date || Date.now() - new Date(f.date).getTime() > 365 * DAY) continue;
    n += await add({ type: "funding", point: `Raised ${f.amount ? `$${f.amount}` : "a round"}${f.type ? ` (${f.type})` : ""} on ${day(f.date)}${f.investors ? ` from ${String(f.investors).slice(0, 120)}` : ""}`, url: f.url, occurred_at: f.date, dedupe: `funding:${acc.id}:${day(f.date)}` });
  }
  const ours = (s.investors || []).map(low).filter(Boolean);
  if (ours.length) {
    const theirs = events.flatMap((f) => String(f.investors || "").split(",")).map((x) => x.trim()).filter(Boolean);
    for (const inv of theirs) if (ours.some((x) => low(inv).includes(x))) n += await add({ type: "shared_investor", point: `Shared investor: ${inv}`, dedupe: `inv:${acc.id}:${low(inv)}` });
  }
  const watch = (s.techWatch || []).map(low).filter(Boolean);
  // One signal per watched tool (Apollo lists "Shopify", "Shopify Plus", "Shopify Developer Platform"…).
  for (const w of watch) {
    const hits = tech.filter((t) => low(t).includes(w));
    if (hits.length) n += await add({ type: "tech_match", point: `Uses ${hits[0]}${hits.length > 1 ? ` (+${hits.length - 1} related)` : ""}`, dedupe: `techw:${acc.id}:${w}` });
  }
  if (prevTech.length) {
    const before = new Set(prevTech.map(low));
    const added = tech.filter((t) => !before.has(low(t)));
    const watched = added.filter((t) => !watch.length || watch.some((w) => low(t).includes(w)));
    for (const t of watched.slice(0, 5)) n += await add({ type: "tech_change", point: `Started using ${t}`, dedupe: `techchg:${acc.id}:${low(t)}` });
  }
  const g = Number(company.growth12), min = Number(s.headcountGrowthMin ?? 15);
  if (g >= min) n += await add({ type: "headcount_growth", point: `Headcount +${g}% in 12 months${company.growth6 != null ? ` (+${company.growth6}% in 6)` : ""}`, dedupe: `hc:${acc.id}:${new Date().toISOString().slice(0, 7)}` });
  return { found: true, signals: n };
}

// Exa-sourced accounts carry a 3-month traffic trend; this costs nothing.
export async function trafficSignal(ws, acc) {
  const t = Number(acc.company?.traffic3m), v = Number(acc.company?.visits);
  if (t >= Number(ws.settings?.trafficGrowthMin ?? 30) && v >= 1000)
    return db.addSignal({ ws_id: ws.id, account_id: acc.id, type: "traffic_growth", point: `Web traffic +${t}% in 3 months (${v.toLocaleString("en-US")} visits/mo)`, dedupe: `traffic:${acc.id}:${new Date().toISOString().slice(0, 7)}` });
  return false;
}

// ---------- hiring ----------
export async function hiring(ws, acc, { job_id, key } = {}) {
  if (!acc.apollo_id) return { skipped: "no Apollo id (enrich first)" };
  let r;
  try { r = await tool("apollo:organizations.job_postings", { organizationId: acc.apollo_id, perPage: 50 }, key); }
  catch (e) { if (!isNoMatch(e)) throw e; r = {}; }
  await db.spend({ ws_id: ws.id, job_id, what: "hiring", credits: 0.92 });
  const posts = r.organization_job_postings || r.job_postings || r.data || [];
  const roles = (ws.settings?.hiringRoles || []).map(low).filter(Boolean);
  const days = Number(ws.settings?.hiringDays || 45);
  let n = 0;
  const hits = posts.filter((p) => {
    const posted = p.posted_at || p.last_seen_at || p.created_at;
    if (posted && Date.now() - new Date(posted).getTime() > days * DAY) return false;
    return !roles.length || roles.some((x) => low(p.title).includes(x));
  });
  for (const p of hits.slice(0, 3)) {
    const where = [p.city, p.state].filter(Boolean).join(", ");
    n += await db.addSignal({ ws_id: ws.id, account_id: acc.id, type: "hiring", point: `Hiring: ${p.title}${where ? ` (${where})` : ""}`, url: p.url || null,
      occurred_at: p.posted_at || p.last_seen_at || new Date(), dedupe: `hire:${acc.id}:${low(p.url || p.title)}` });
  }
  return { posts: posts.length, matches: hits.length, signals: n };
}

// ---------- news ----------
const agoToDate = (s) => {
  const m = String(s || "").match(/(\d+)\s*(minute|hour|day|week|month|year)/i);
  if (!m) { const d = new Date(s); return isNaN(d) ? new Date() : d; }
  const mult = { minute: 1 / 1440, hour: 1 / 24, day: 1, week: 7, month: 30, year: 365 }[m[2].toLowerCase()];
  return new Date(Date.now() - Number(m[1]) * mult * DAY);
};
export async function news(ws, accounts, { job_id, key, chat = chatJson } = {}) {
  const found = [];
  for (const a of accounts) {
    const r = await tool("serper:news", { q: `"${a.name}"`, num: 10, tbs: "qdr:m" }, `${key}-${a.id}`);
    await db.spend({ ws_id: ws.id, job_id, what: "news", credits: 0.115 });
    for (const x of (r.news || []).slice(0, 6)) {
      if (!low(`${x.title} ${x.snippet}`).includes(low(a.name).split(" ")[0])) continue;
      found.push({ a, x });
    }
  }
  if (!found.length) return { articles: 0, signals: 0 };
  let n = 0;
  for (let i = 0; i < found.length; i += 40) {
    const batch = found.slice(i, i + 40);
    const { data, credits } = await chat({
      model: FAST, system: "You read news headlines for B2B sales. Keep only stories ABOUT the named company that show a buying moment.",
      prompt: `Seller: ${ws.icp?.business || ws.name}. Event types: funding, expansion (new office, location, market), launch, leadership (new exec), partnership, acquisition, layoffs, award.
For each item decide if it is about the company and a real event. Return {"items":[{"i":<n>,"keep":true|false,"type":"…","event":"under 14 words"}]}.

${batch.map((f, k) => `${k}. company=${f.a.name} (${f.a.domain}) | ${f.x.title} — ${f.x.snippet || ""} (${f.x.source || ""}, ${f.x.date || ""})`).join("\n")}`,
    });
    await db.spend({ ws_id: ws.id, job_id, what: "news (LLM)", credits });
    for (const it of data.items || []) {
      const f = batch[it.i];
      if (!f || !it.keep) continue;
      n += await db.addSignal({ ws_id: ws.id, account_id: f.a.id, type: it.type === "acquisition" ? "acquisition" : "news", point: `${it.type ? `${it.type}: ` : ""}${it.event || f.x.title}`,
        url: f.x.link, occurred_at: agoToDate(f.x.date), dedupe: `news:${f.a.id}:${f.x.link}`, data: { source: f.x.source, title: f.x.title } });
    }
  }
  return { articles: found.length, signals: n };
}

// ---------- custom signals ----------
export async function custom(ws, acc, q, { job_id, key } = {}) {
  const r = await tool("exa:answer", { query: `${q.question} Company: ${acc.name} (${acc.domain}). Start the answer with Yes or No. Answer Yes only if a specific source from the last 12 months shows it for this exact company; general or vague evidence means No.` }, key);
  await db.spend({ ws_id: ws.id, job_id, what: `custom: ${q.label || q.id}`, credits: 0.575 });
  const answer = String(r.answer || "").trim();
  const yes = /^\W*yes\b/i.test(answer) && (r.citations || []).length > 0;
  const citations = (r.citations || []).slice(0, 4).map((c) => ({ title: c.title, url: c.url }));
  const fresh = await db.account(acc.id);
  await db.update("accounts", acc.id, { company: { ...fresh.company, custom: { ...(fresh.company.custom || {}), [q.id]: { label: q.label || q.question, value: yes ? "Yes" : "No", reasoning: answer.slice(0, 600), citations, at: new Date().toISOString() } } } });
  if (yes) await db.addSignal({ ws_id: ws.id, account_id: acc.id, type: "custom", point: `${q.label || q.question}: ${answer.replace(/^\W*yes\W*/i, "").slice(0, 180)}`, url: citations[0]?.url || null,
    dedupe: `custom:${acc.id}:${q.id}`, data: { weight: Number(q.weight) || SIGNAL_TYPES.custom.weight, question: q.id } });
  return { yes };
}

// ---------- buyers ----------
export async function buyers(ws, acc, { job_id, key, verify = true } = {}) {
  const titles = (ws.icp?.buyers || []).filter(Boolean);
  const body = { filters: { domains: [acc.domain] }, limit: 8, maxPerCompany: 8 };
  if (titles.length) body.jobTitles = titles;
  const r = await tool("getleads:contacts.search", body, key);
  const rows = r.contacts || [];
  await db.spend({ ws_id: ws.id, job_id, what: "buyers", credits: rows.length * 0.000115 });
  let n = 0;
  for (const p of rows) {
    const d = domainOf(p.company_domain || p.current_employer_website);
    if (d && d !== acc.domain) continue; // GetLeads domains are noisy; keep exact matches or blanks
    if (!d && normName(p.company_name || p.current_employer) !== normName(acc.name)) continue;
    const ukey = low(p.linkedin_url || p.full_name);
    if (!ukey) continue;
    if (await db.one(`SELECT id FROM contacts WHERE account_id = ? AND ukey = ?`, acc.id, ukey)) continue;
    // GetLeads "VALID" is unreliable: every work email is re-checked with Million Verifier (0.046).
    let status = null;
    if (p.work_email && verify) {
      try {
        const v = await tool("million-verifier:validate", { email: p.work_email }, `mv-${low(p.work_email)}`);
        status = String(v.result || v.resultcode || "unknown").toLowerCase();
      } catch (e) { status = "error"; }
      await db.spend({ ws_id: ws.id, job_id, what: "email verify", credits: 0.046 });
    }
    const res = await db.run(`INSERT INTO contacts (ws_id, account_id, name, title, email, email_status, linkedin, source, ukey) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT (account_id, ukey) DO NOTHING`,
      ws.id, acc.id, p.full_name || [p.first_name, p.last_name].filter(Boolean).join(" "), p.current_title, p.work_email || null, status || (p.email_status ? `getleads:${low(p.email_status)}` : null), p.linkedin_url || null, "getleads", ukey);
    n += res.changes;
  }
  return { found: rows.length, added: n };
}

// ---------- feeds (funding + M&A news, near free) ----------
export function pickRows(r) { return Array.isArray(r) ? r : r.data || r.items || r.signals || r.results || []; }
export async function feeds(ws, { job_id, key, days = 14 } = {}) {
  const since = new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
  const accts = await db.all(`SELECT id, name, domain FROM accounts WHERE ws_id = ?`, ws.id);
  const byName = new Map(accts.map((a) => [normName(a.name), a]).filter(([k]) => k.length >= 3));
  const byDomain = new Map(accts.map((a) => [a.domain, a]));
  const match = (name, url) => byDomain.get(domainOf(url)) || byName.get(normName(name));
  let n = 0, rows = 0;
  const f = pickRows(await tool("getleads:funding.signals", { limit: 500, since, minConfidence: 0.7 }, `${key}-fund`));
  rows += f.length;
  for (const s of f) {
    const a = match(s.companyName || s.company, s.companyWebsite || s.website);
    if (!a) continue;
    n += await db.addSignal({ ws_id: ws.id, account_id: a.id, type: "funding", point: `Raised ${s.amount ? `$${Math.round(s.amount / 1e6)}M` : "a round"}${s.roundType ? ` (${s.roundType})` : ""} on ${s.announcedDate || since}`,
      url: s.sourceUrl || null, occurred_at: s.announcedDate || new Date(), dedupe: `funding:${a.id}:${s.announcedDate || since}` });
  }
  const m = pickRows(await tool("getleads:acquisitions.signals", { limit: 500, since, minConfidence: 0.7 }, `${key}-acq`));
  rows += m.length;
  for (const s of m) {
    const acq = s.acquirer || s.acquirerName || s.acquiringCompany, tgt = s.target || s.targetName || s.acquiredCompany;
    for (const [nm, role] of [[acq, "acquired"], [tgt, "was acquired by"]]) {
      const a = match(nm);
      if (!a) continue;
      const other = role === "acquired" ? tgt : acq;
      n += await db.addSignal({ ws_id: ws.id, account_id: a.id, type: "acquisition", point: `${a.name} ${role} ${other || "a company"}${s.amount ? ` ($${Math.round(s.amount / 1e6)}M)` : ""}`,
        url: s.sourceUrl || s.url || null, occurred_at: s.announcedDate || s.date || new Date(), dedupe: `acq:${a.id}:${normName(other)}` });
    }
  }
  await db.spend({ ws_id: ws.id, job_id, what: "feeds", credits: rows * 0.000115 });
  return { rows, signals: n };
}

// ---------- champion job changes ----------
// settings.champions: [{ name, linkedin, company, domain }] = past users / buyers to follow.
export async function jobChanges(ws, { job_id, key } = {}) {
  const champs = (ws.settings?.champions || []).filter((c) => c.linkedin);
  let n = 0;
  for (const c of champs) {
    const r = await tool("leadmagic:people.job-change-detector", { profileUrl: c.linkedin, companyName: c.company || null, companyDomain: c.domain || null }, `${key}-${low(c.linkedin)}`);
    await db.spend({ ws_id: ws.id, job_id, what: "job change", credits: 3.45 });
    const changed = [r.job_changed, r.jobChanged, r.has_changed, r.changed, r.left_company].find((v) => typeof v === "boolean") ?? (r.is_same_company === false || r.isSameCompany === false);
    if (!changed) continue;
    const cur = r.current_company || r.currentCompany || r.new_company || {};
    const nd = domainOf(cur.domain || cur.website || r.current_company_domain || r.company_domain);
    const nn = cur.name || r.current_company_name || r.company_name;
    if (!nd) continue;
    const { id } = await db.upsertAccount(ws.id, { domain: nd, name: nn || nd, company: {} });
    n += await db.addSignal({ ws_id: ws.id, account_id: id, type: "job_change", point: `${c.name || "A champion"} moved here from ${c.company || "a past customer"}${r.current_title || r.title ? ` as ${r.current_title || r.title}` : ""}`,
      url: c.linkedin, dedupe: `jc:${low(c.linkedin)}:${nd}` });
  }
  return { checked: champs.length, signals: n };
}

// ---------- inbound ----------
const INBOUND = new Set(["web_visit", "demo_request", "form", "signup", "email_reply"]);
export async function inbound(ws, b) {
  const domain = domainOf(b.domain || b.website || (String(b.email || "").split("@")[1]));
  if (!domain) throw Object.assign(new Error("Give domain, website or email."), { code: 400 });
  const type = INBOUND.has(b.type) ? b.type : "web_visit";
  const { id, created } = await db.upsertAccount(ws.id, { domain, name: b.company || domain, company: {} });
  const at = b.at ? new Date(b.at) : new Date();
  const detail = String(b.detail || b.page || "").slice(0, 200);
  const isNew = await db.addSignal({ ws_id: ws.id, account_id: id, type, point: `${SIGNAL_TYPES[type].label}${detail ? `: ${detail}` : ""}${b.email ? ` (${b.email})` : ""}`,
    url: b.url || null, occurred_at: at, dedupe: b.id ? `in:${b.id}` : `in:${id}:${type}:${detail}:${day(at)}`, data: { source: b.source || null } });
  await rescoreAccount(ws, id);
  return { account_id: id, created, signal: isNew };
}

// ---------- LLM fit ----------
export async function llmFit(ws, accounts, { job_id, chat = chatJson } = {}) {
  const icp = ws.icp || {};
  let n = 0;
  for (let i = 0; i < accounts.length; i += 25) {
    const batch = accounts.slice(i, i + 25);
    const { data, credits } = await chat({
      model: FAST, maxTokens: 3000,
      system: "You score how well a company fits a seller's ideal customer profile. Be strict: 80+ only for a clear fit.",
      prompt: `Seller: ${icp.business || ws.name} — ${icp.offer || ""}
Ideal customer: ${icp.summary || ""}
Industries: ${(icp.industries || []).join(", ")} · Size: ${icp.employeesMin || "?"}–${icp.employeesMax || "?"} employees · Exclude: ${(icp.exclude || []).join(", ")}

Score each company 0-100 with one reason under 15 words, and one line (under 15 words) on what the company sells.
Do not invent data: when you cannot tell what they sell, write "UNKNOWN".
Return {"scores":[{"i":<n>,"fit":<0-100>,"why":"…","sells":"…"}]}.

${batch.map((a, k) => { const c = a.company || {}; return `${k}. ${a.name} (${a.domain}) | ${c.industry || ""} | ${c.employees || c.employees_range || "?"} emp | ${[c.city, c.state, c.country].filter(Boolean).join(", ")} | ${String(c.description || (c.keywords || []).join(", ")).slice(0, 300)}`; }).join("\n")}`,
    });
    await db.spend({ ws_id: ws.id, job_id, what: "AI fit", credits });
    for (const s of data.scores || []) {
      const a = batch[s.i];
      if (!a || !Number.isFinite(Number(s.fit))) continue;
      const patch = { fit_llm: Math.max(0, Math.min(100, Math.round(s.fit))), fit_llm_reason: String(s.why || "").slice(0, 200) };
      if (s.sells && !/^unknown$/i.test(String(s.sells).trim())) patch.company = { ...(a.company || {}), sells: String(s.sells).slice(0, 160) };
      await db.update("accounts", a.id, patch);
      n++;
    }
  }
  return n;
}

// ---------- scoring writes ----------
export async function rescoreAccount(ws, id) {
  const a = await db.account(id);
  const sig = await db.all(`SELECT type, point, url, occurred_at, data FROM signals WHERE account_id = ? ORDER BY occurred_at DESC LIMIT 200`, id);
  const f = fitScore(a, ws.icp || {});
  const h = heatScore(sig, { weights: ws.settings?.weights || {}, halfLifeDays: Number(ws.settings?.halfLifeDays) || 30 });
  await db.update("accounts", id, { fit: f.fit, tier: f.tier, fit_reasons: f.reasons, heat: h.heat, heat_label: h.label, heat_reasons: h.reasons, priority: priorityOf(f.fit, h.heat) });
}
export async function rescoreAll(ws) {
  const ids = await db.all(`SELECT id FROM accounts WHERE ws_id = ?`, ws.id);
  for (const { id } of ids) await rescoreAccount(ws, id);
  // Rank: keep the old rank as prev_rank so the UI can show movers.
  await db.run(`UPDATE accounts a SET prev_rank = a.rank, rank = r.rn FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY priority DESC, heat DESC, fit DESC NULLS LAST, id) AS rn FROM accounts WHERE ws_id = ?) r WHERE a.id = r.id`, ws.id);
  return ids.length;
}
