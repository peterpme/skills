// Outbound layer, after Ramp's outbound playbook:
//
//   Today       a ranked list of accounts to work today. Each one needs a reason (a recent signal or a warm
//               path). Per account: why today, short summary, sources, best contact, a first email draft.
//               Nothing is sent. A person reads, edits, approves and marks it sent.
//   Touch cap   every send is a touch. An account stays off the list for `cooldownDays` after a touch, and
//               the list never goes past `monthlyCapPct` of the tier A+B market per 30 days.
//   Offers      offer lines rotate into drafts; the rest of the email stays the same. Sends + interested
//               replies give contacts per lead (score.mjs offerVerdicts).
//   Warm intros LinkedIn Connections.csv per person → matched to accounts → warm_path signal + intro ask.
import * as db from "./db.mjs";
import { chatJson, BEST, lanes } from "./tools.mjs";
import { domainOf } from "./sources.mjs";
import { SIGNAL_TYPES, offerVerdicts } from "./score.mjs";
import { buyers, rescoreAccount, normName } from "./signals.mjs";

const low = (s) => String(s || "").toLowerCase();
export const DEFAULTS = { cooldownDays: 45, monthlyCapPct: 10, todaySize: 25, tiers: ["A", "B"], personTiers: ["A"], cta: "Worth a look?", auto: false, refreshContactsDays: 120 };
export const settingsOf = (ws) => ({ ...DEFAULTS, ...(ws.settings?.outbound || {}) });
export { todayLocal } from "./tz.mjs";
import { todayLocal } from "./tz.mjs";
const NOW_TYPES = Object.entries(SIGNAL_TYPES).filter(([, t]) => t.decays).map(([k]) => k); // why-now signals
const CLOSED = ["CUSTOMER", "DISQUALIFIED", "OPPORTUNITY", "ENGAGED", "CHURNED"];
const FREE_MAIL = new Set(["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "me.com", "aol.com", "live.com", "msn.com", "proton.me", "protonmail.com", "hey.com", "mac.com", "googlemail.com"]);
export const OUTCOMES = ["sent", "positive", "meeting", "negative", "reply", "bounced"];

// ---------- market cap ----------
export async function stats(ws, day = todayLocal()) {
  const s = settingsOf(ws);
  const market = await db.count(`SELECT COUNT(*)::int AS n FROM accounts WHERE ws_id = ? AND tier = ANY(?::text[]) AND status <> ALL(?::text[])`, ws.id, s.tiers, ["CUSTOMER", "DISQUALIFIED", "CHURNED"]);
  const cap = Math.ceil((market * Number(s.monthlyCapPct)) / 100);
  const touched30 = await db.count(`SELECT COUNT(DISTINCT account_id)::int AS n FROM touches WHERE ws_id = ? AND outcome = 'sent' AND at > now() - interval '30 days'`, ws.id);
  const open = await db.count(`SELECT COUNT(*)::int AS n FROM drafts WHERE ws_id = ? AND status IN ('draft','approved')`, ws.id);
  const cooling = await db.count(`SELECT COUNT(*)::int AS n FROM accounts WHERE ws_id = ? AND last_touched_at > now() - (? || ' days')::interval`, ws.id, String(s.cooldownDays));
  const ready = await db.count(`SELECT COUNT(*)::int AS n FROM (${candidatesSql}) x WHERE sig30 > 0 OR warm > 0`, ...candidateArgs(ws, s, day));
  const connections = await db.count(`SELECT COUNT(*)::int AS n FROM connections WHERE ws_id = ?`, ws.id);
  const warmAccounts = await db.count(`SELECT COUNT(DISTINCT account_id)::int AS n FROM connections WHERE ws_id = ? AND account_id IS NOT NULL`, ws.id);
  return { day, market, cap, touched30, open, left: Math.max(0, cap - touched30 - open), cooling, ready, connections, warmAccounts, settings: s };
}

// ---------- today's picks ----------
const candidatesSql = `SELECT a.*,
    (SELECT COUNT(*)::int FROM signals s WHERE s.account_id = a.id AND s.type = ANY(?::text[]) AND s.occurred_at > now() - interval '30 days') AS sig30,
    (SELECT COUNT(*)::int FROM connections k WHERE k.account_id = a.id) AS warm
  FROM accounts a
  WHERE a.ws_id = ? AND a.tier = ANY(?::text[]) AND a.status <> ALL(?::text[])
    AND (a.last_touched_at IS NULL OR a.last_touched_at < now() - (? || ' days')::interval)
    AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.account_id = a.id AND (d.status IN ('draft','approved') OR d.day = ?::date))`;
const candidateArgs = (ws, s, day) => [NOW_TYPES, ws.id, s.tiers, CLOSED, String(s.cooldownDays), day];

// Ranked by number of why-now signals (a warm path counts as 2), then tier, then priority.
export async function pickToday(ws, n, day = todayLocal()) {
  const s = settingsOf(ws);
  return db.all(`SELECT * FROM (${candidatesSql}) x WHERE sig30 > 0 OR warm > 0
    ORDER BY (sig30 + 2 * LEAST(warm, 1)) DESC, tier ASC, priority DESC, id LIMIT ?`, ...candidateArgs(ws, s, day), n);
}

// Best contact: Million Verifier "ok" email first, then the order of the ICP buyer titles.
export async function bestContact(ws, account_id) {
  const cs = await db.all(`SELECT * FROM contacts WHERE account_id = ? AND COALESCE(email_status,'') NOT IN ('invalid','disposable') ORDER BY id`, account_id);
  const titles = (ws.icp?.buyers || []).map(low);
  const rankT = (t) => { const i = titles.findIndex((x) => x && low(t).includes(x)); return i < 0 ? 99 : i; };
  cs.sort((a, b) => (b.email_status === "ok") - (a.email_status === "ok") || !!b.email - !!a.email || rankT(a.title) - rankT(b.title) || a.id - b.id);
  return cs[0] || null;
}

export async function activeOffers(ws) {
  return db.all(`SELECT * FROM offers WHERE ws_id = ? AND status IN ('testing','winner') ORDER BY id`, ws.id);
}

// ---------- build today's list ----------
export async function buildToday(ws, { job_id = null, limit, guard, note = () => {}, chat = chatJson, day = todayLocal() } = {}) {
  const s = settingsOf(ws);
  const left = () => (guard ? guard.left() : Infinity);
  await db.run(`UPDATE drafts SET status = 'expired' WHERE ws_id = ? AND status = 'draft' AND day < (?::date - 7)`, ws.id, day);
  if (await db.count(`SELECT COUNT(*)::int AS n FROM connections WHERE ws_id = ?`, ws.id)) await matchConnections(ws);
  const st = await stats(ws, day);
  const n = Math.min(Number(limit) || Number(s.todaySize) || 25, st.left);
  if (n <= 0) return { drafts: 0, note: `Monthly cap reached: ${st.touched30} accounts touched + ${st.open} open drafts, cap ${st.cap} (${s.monthlyCapPct}% of ${st.market})` };
  const picks = await pickToday(ws, n, day);
  if (!picks.length) return { drafts: 0, note: "No account has a why-now signal or a warm path. Run Check signals or import connections." };

  // Re-enrich the people before each pass: find buyers when an account has none, or only old ones.
  // One GetLeads search at a time (it refuses overlapping searches), one retry when it is busy or slow.
  note(`Finding contacts for ${picks.length} accounts…`);
  const month = day.slice(0, 7);
  for (const a of picks) {
    if (left() < 2) break;
    const c = await db.one(`SELECT COUNT(*)::int AS n, MAX(created_at) AS last FROM contacts WHERE account_id = ?`, a.id);
    const old = c.last && Date.now() - new Date(c.last).getTime() > Number(s.refreshContactsDays) * 864e5;
    if (c.n && !old) continue;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { await buyers(ws, a, { job_id, key: `buy-${a.id}-${month}${attempt ? "-r" : ""}` }); break; }
      catch (e) {
        if (attempt || !/busy|timed out|search failed/i.test(e.message)) { console.error("buyers", a.domain, e.message); break; }
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
  }

  const offers = await activeOffers(ws);
  const base = await db.count(`SELECT COUNT(*)::int AS n FROM drafts WHERE ws_id = ?`, ws.id);
  const items = [];
  for (const [i, a] of picks.entries()) {
    const sig = await db.all(`SELECT type, point, url, occurred_at FROM signals WHERE account_id = ? AND type = ANY(?::text[]) AND occurred_at > now() - interval '30 days' ORDER BY occurred_at DESC LIMIT 5`, a.id, NOW_TYPES);
    const warm = await db.all(`SELECT owner, name, title, linkedin FROM connections WHERE account_id = ? ORDER BY id LIMIT 5`, a.id);
    const contact = await bestContact(ws, a.id);
    const offer = offers.length ? offers[(base + i) % offers.length] : null;
    const motion = warm.length ? "Ask for intro" : s.personTiers.includes(a.tier) ? "Person" : "Automated OK";
    items.push({ a, sig, warm, contact, offer, motion, pos: i + 1 });
  }

  note(`Writing ${items.length} drafts…`);
  const batches = [];
  for (let i = 0; i < items.length; i += 5) batches.push(items.slice(i, i + 5));
  let made = 0;
  await lanes(batches, 2, async (batch) => {
    if (left() < 3) return;
    const { data, credits } = await chat({ model: BEST, maxTokens: 3500, temperature: 0.4, system: DRAFT_SYSTEM, prompt: draftPrompt(ws, batch) });
    await db.spend({ ws_id: ws.id, job_id, what: "today drafts", credits });
    for (const d of data.items || []) {
      const it = batch[d.i];
      if (!it) continue;
      const first = String(it.contact?.name || "").trim().split(/\s+/)[0] || "there";
      const opener = String(d.opener || "").trim();
      const body = it.offer ? `Hi ${first},\n\n${opener}\n\n${it.offer.line}\n\n${s.cta}` : `Hi ${first},\n\n${String(d.body || opener).trim()}`;
      const sources = it.sig.map((x) => ({ type: x.type, point: x.point, url: x.url, at: x.occurred_at }));
      const skip = d.skip === true;
      await db.run(`INSERT INTO drafts (ws_id, account_id, contact_id, day, pos, motion, why, summary, sources, warm, intro, subject, body, offer_id, status)
        VALUES (?,?,?,?::date,?,?,?,?,?::jsonb,?::jsonb,?,?,?,?,?) ON CONFLICT (ws_id, account_id, day) DO NOTHING`,
        ws.id, it.a.id, it.contact?.id || null, day, it.pos, it.motion, String(d.why || "").slice(0, 300), String(d.summary || "").slice(0, 600),
        JSON.stringify(sources), JSON.stringify(it.warm), it.warm.length ? String(d.intro || "").slice(0, 600) : null, String(d.subject || "").slice(0, 120), skip ? "" : body.slice(0, 2000), it.offer?.id || null, skip ? "skipped" : "draft");
      if (!skip) made++;
    }
    note(`${made}/${items.length} drafts`);
  });
  return { drafts: made, note: `${made} drafts for ${day}${left() < 3 ? " (stopped at budget)" : ""}` };
}

const DRAFT_SYSTEM = `You write short, plain B2B cold emails for a seller, and the research note a sales rep reads before sending.
Use only the data given. Never invent facts, numbers, names or events. Plain words, no hype, no flattery, no em dashes, no links.`;

function draftPrompt(ws, batch) {
  const icp = ws.icp || {};
  return `Seller: ${icp.business || ws.name} (${ws.website || ""})
Offer: ${icp.offer || ""}
Ideal customer: ${icp.summary || ""}

Write one draft per account. For each account return:
- "why": one line (under 20 words) on why this account is on the list today. Name the signal.
- "summary": 2 short sentences: what the company does and why it fits the seller.
- "subject": 2-4 words, lowercase, no punctuation.
- "opener": 1-2 sentences (under 35 words) for the email. It mentions the signal in a natural way, without sounding like we watch them
  (never "I saw you visited", "I noticed on LinkedIn", "congrats on"). Talk about the problem the signal points to.
- "body": only when the account has NO offer line: the opener, then one sentence on the seller's offer, then a soft question. Under 65 words in all.
  When the account has an offer line, the offer line and the question are added after your opener, so "body" is "".
- "intro": only when the account has a warm path: a note the connection can forward as is. 2 lines, under 45 words, third person
  ("<seller> helps … They thought of <company> because …"). Else "".
- "skip": true only when the signals are clearly about a different company with the same name, or give no reason to write today.
  Then put the reason in "why" and leave the other fields "".
Return {"items":[{"i":<n>,"skip":false,"why":"…","summary":"…","subject":"…","opener":"…","body":"…","intro":"…"}]}.

${batch.map((it, k) => {
  const c = it.a.company || {};
  return `${k}. ${it.a.name} (${it.a.domain}) · tier ${it.a.tier} · ${c.industry || ""} · ${c.employees || c.employees_range || "?"} employees · ${[c.city, c.state].filter(Boolean).join(", ")}
   Sells: ${c.sells || String(c.description || "").slice(0, 300) || "unknown"}
   Fit: ${it.a.fit_llm_reason || ""}
   Signals: ${it.sig.map((x) => `[${x.type}] ${x.point} (${String(new Date(x.occurred_at).toISOString()).slice(0, 10)})`).join(" | ") || "none"}
   Warm path: ${it.warm.map((w) => `${w.owner} knows ${w.name}${w.title ? ` (${w.title})` : ""}`).join("; ") || "none"}
   Contact: ${it.contact ? `${it.contact.name}, ${it.contact.title || ""}` : "unknown"}
   Offer line: ${it.offer ? `"${it.offer.line}"` : "NONE"}`;
}).join("\n\n")}`;
}

// ---------- touches ----------
// outcome: sent | positive | meeting | negative | reply | bounced
export async function logTouch(ws, t) {
  if (!OUTCOMES.includes(t.outcome)) throw Object.assign(new Error(`outcome must be one of ${OUTCOMES.join(", ")}`), { code: 400 });
  let { account_id = null, contact_id = null, offer_id = null, email = null } = t;
  let draft = null;
  if (t.draft_id) {
    draft = await db.one(`SELECT * FROM drafts WHERE id = ? AND ws_id = ?`, Number(t.draft_id), ws.id);
    if (!draft) throw Object.assign(new Error("No such draft"), { code: 404 });
    account_id ||= draft.account_id; contact_id ||= draft.contact_id; offer_id ||= draft.offer_id;
  }
  if (contact_id && !email) email = (await db.one(`SELECT email FROM contacts WHERE id = ?`, contact_id))?.email || null;
  if (!offer_id && t.outcome !== "sent" && (account_id || email)) {
    offer_id = (await db.one(`SELECT offer_id FROM touches WHERE ws_id = ? AND outcome = 'sent' AND offer_id IS NOT NULL AND (account_id = ? OR (email IS NOT NULL AND lower(email) = lower(?))) ORDER BY at DESC LIMIT 1`,
      ws.id, account_id || -1, email || ""))?.offer_id || null;
  }
  const at = t.at ? new Date(t.at) : new Date();
  const r = await db.run(`INSERT INTO touches (ws_id, account_id, contact_id, draft_id, offer_id, email, channel, outcome, note, ext_id, at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (ws_id, ext_id) WHERE ext_id IS NOT NULL DO NOTHING RETURNING id`,
    ws.id, account_id, contact_id, draft?.id || null, offer_id, email, t.channel || "email", t.outcome, t.note ? String(t.note).slice(0, 500) : null, t.ext_id || null, at);
  const id = r.rows[0]?.id || null;
  if (!id) return { duplicate: true };
  if (draft) await db.update("drafts", draft.id, { status: t.outcome === "sent" ? "sent" : t.outcome });
  if (account_id) {
    if (t.outcome === "sent") await db.run(`UPDATE accounts SET last_touched_at = GREATEST(COALESCE(last_touched_at, ?), ?), status = CASE WHEN status = 'NEW' THEN 'PROSPECTING' ELSE status END, updated_at = now() WHERE id = ?`, at, at, account_id);
    if (["positive", "meeting", "reply"].includes(t.outcome)) {
      await db.addSignal({ ws_id: ws.id, account_id, type: "email_reply", point: `${t.outcome === "meeting" ? "Meeting booked" : t.outcome === "positive" ? "Interested reply" : "Email reply"}${email ? ` (${email})` : ""}`, occurred_at: at, dedupe: `touch:${id}` });
      const st = t.outcome === "meeting" ? "OPPORTUNITY" : t.outcome === "positive" ? "ENGAGED" : null;
      if (st) await db.run(`UPDATE accounts SET status = ? WHERE id = ? AND status NOT IN ('CUSTOMER','OPPORTUNITY')`, st, account_id);
    }
    await rescoreAccount(ws, account_id);
  }
  return { touch: id, account_id, offer_id };
}

// From the inbound webhook (Instantly, Smartlead, Zapier): {type:"email_sent"|"email_reply"|"touch", email, outcome?, offer?, id?, at?}
export async function touchFromWebhook(ws, b) {
  const outcome = b.type === "email_sent" ? "sent" : OUTCOMES.includes(b.outcome) ? b.outcome : b.type === "email_reply" ? "reply" : null;
  if (!outcome) throw Object.assign(new Error(`Give outcome: ${OUTCOMES.join(", ")}`), { code: 400 });
  const email = b.email ? String(b.email).trim() : null;
  const contact = email ? await db.one(`SELECT id, account_id FROM contacts WHERE ws_id = ? AND lower(email) = lower(?) LIMIT 1`, ws.id, email) : null;
  let account_id = contact?.account_id || null;
  const domain = domainOf(b.domain || b.website || (email || "").split("@")[1]);
  if (!account_id && domain) account_id = (await db.one(`SELECT id FROM accounts WHERE ws_id = ? AND domain = ?`, ws.id, domain))?.id || null;
  let offer_id = null;
  if (b.offer != null && b.offer !== "") {
    const o = await db.one(`SELECT id FROM offers WHERE ws_id = ? AND (id = ? OR lower(name) = lower(?))`, ws.id, Number(b.offer) || -1, String(b.offer));
    offer_id = o?.id || null;
  }
  return logTouch(ws, { account_id, contact_id: contact?.id || null, offer_id, email, outcome, at: b.at, ext_id: b.id ? String(b.id) : null, note: b.detail || null });
}

// ---------- offers ----------
export async function offersWithStats(ws) {
  const rows = await db.all(`SELECT o.*,
      COUNT(t.id) FILTER (WHERE t.outcome = 'sent')::int AS sends,
      COUNT(DISTINCT COALESCE(lower(t.email), 'c' || t.contact_id::text, 'a' || t.account_id::text)) FILTER (WHERE t.outcome IN ('positive','meeting'))::int AS leads,
      COUNT(t.id) FILTER (WHERE t.outcome = 'meeting')::int AS meetings,
      MIN(t.at) FILTER (WHERE t.outcome = 'sent') AS first_send,
      (SELECT COUNT(*)::int FROM drafts d WHERE d.offer_id = o.id AND d.status IN ('draft','approved')) AS open
    FROM offers o LEFT JOIN touches t ON t.offer_id = o.id WHERE o.ws_id = ? GROUP BY o.id ORDER BY o.id`, ws.id);
  return offerVerdicts(rows);
}

// ---------- warm intros (LinkedIn connections) ----------
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  const s = String(text || "").replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && s[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

// LinkedIn's Connections.csv has a few "Notes:" lines before the header. Other CSVs work too
// (columns: name or first/last name, company, title or position, email, linkedin or url).
export function connectionsFromCsv(text) {
  const rows = parseCsv(text);
  const h = rows.findIndex((r) => r.some((c) => /^(first name|name|full name)$/i.test(c.trim())) && r.some((c) => /^(company|organization)$/i.test(c.trim())));
  if (h < 0) throw Object.assign(new Error("No header row with a name and a company column."), { code: 400 });
  const head = rows[h].map((c) => low(c.trim()));
  const col = (...names) => head.findIndex((c) => names.includes(c));
  const ix = { first: col("first name"), last: col("last name"), name: col("name", "full name"), url: col("url", "linkedin", "linkedin url", "profile url"),
    email: col("email address", "email"), company: col("company", "organization"), title: col("position", "title", "job title"), on: col("connected on") };
  const get = (r, i) => (i >= 0 ? String(r[i] || "").trim() : "");
  return rows.slice(h + 1).map((r) => {
    const name = get(r, ix.name) || [get(r, ix.first), get(r, ix.last)].filter(Boolean).join(" ");
    return { name, title: get(r, ix.title), company: get(r, ix.company), email: get(r, ix.email), linkedin: get(r, ix.url), connected_on: get(r, ix.on) };
  }).filter((c) => c.name && (c.company || c.email));
}

export async function importConnections(ws, owner, text) {
  owner = String(owner || "").trim().slice(0, 60);
  if (!owner) throw Object.assign(new Error("Give the owner: whose connections these are."), { code: 400 });
  const list = connectionsFromCsv(text);
  const seen = new Set();
  const rows = list.map((c) => ({ ...c, ukey: low(c.linkedin || `${c.name}|${c.company}`) })).filter((c) => !seen.has(c.ukey) && seen.add(c.ukey));
  for (let i = 0; i < rows.length; i += 1000) {
    const b = rows.slice(i, i + 1000);
    const col = (k) => b.map((c) => c[k] || null);
    await db.query(`INSERT INTO connections (ws_id, owner, name, title, company, email, linkedin, connected_on, ukey)
      SELECT ?::int, ?::text, * FROM unnest(?::text[], ?::text[], ?::text[], ?::text[], ?::text[], ?::text[], ?::text[])
      ON CONFLICT (ws_id, owner, ukey) DO UPDATE SET title = EXCLUDED.title, company = EXCLUDED.company, email = COALESCE(EXCLUDED.email, connections.email)`,
      ws.id, owner, col("name"), col("title"), col("company"), col("email"), col("linkedin"), col("connected_on"), col("ukey"));
  }
  const m = await matchConnections(ws);
  return { owner, imported: rows.length, ...m };
}

// Match every connection to an account: work email domain first, then the company name.
// Each match is a warm_path signal (static, counts once) on the account.
export async function matchConnections(ws) {
  const accts = await db.all(`SELECT id, name, domain FROM accounts WHERE ws_id = ?`, ws.id);
  const byDomain = new Map(accts.map((a) => [a.domain, a.id]));
  const byName = new Map(accts.map((a) => [normName(a.name), a.id]).filter(([k]) => k.length >= 3));
  const conns = await db.all(`SELECT id, owner, name, title, company, email, ukey, account_id FROM connections WHERE ws_id = ?`, ws.id);
  const ids = [], to = [];
  const hits = [];
  for (const c of conns) {
    const d = domainOf(String(c.email || "").split("@")[1]);
    const acc = (d && !FREE_MAIL.has(d) && byDomain.get(d)) || byName.get(normName(c.company)) || null;
    if (acc !== c.account_id) { ids.push(c.id); to.push(acc); }
    if (acc) hits.push({ ...c, account_id: acc });
  }
  for (let i = 0; i < ids.length; i += 2000)
    await db.query(`UPDATE connections k SET account_id = u.acc FROM unnest(?::int[], ?::int[]) AS u(id, acc) WHERE k.id = u.id`, ids.slice(i, i + 2000), to.slice(i, i + 2000));
  const touched = new Set();
  for (const c of hits) {
    const isNew = await db.addSignal({ ws_id: ws.id, account_id: c.account_id, type: "warm_path", point: `${c.owner} knows ${c.name}${c.title ? `, ${c.title}` : ""}`, dedupe: `warm:${c.account_id}:${c.owner}:${c.ukey}`, data: { owner: c.owner } });
    if (isNew) touched.add(c.account_id);
  }
  for (const id of touched) await rescoreAccount(ws, id);
  return { total: conns.length, matched: hits.length, accounts: new Set(hits.map((h) => h.account_id)).size };
}

export async function listConnections(ws, { limit = 500 } = {}) {
  const owners = await db.all(`SELECT owner, COUNT(*)::int AS n, COUNT(account_id)::int AS matched FROM connections WHERE ws_id = ? GROUP BY owner ORDER BY owner`, ws.id);
  const rows = await db.all(`SELECT k.id, k.owner, k.name, k.title, k.company, k.linkedin, a.id AS account_id, a.name AS account, a.domain, a.tier, a.heat_label, a.heat, a.rank, a.status
    FROM connections k JOIN accounts a ON a.id = k.account_id WHERE k.ws_id = ? ORDER BY a.priority DESC, k.id LIMIT ?`, ws.id, Math.min(Number(limit) || 500, 5000));
  return { owners, rows };
}

// ---------- read models ----------
export async function todayView(ws, day = todayLocal()) {
  const drafts = await db.all(`SELECT d.*, a.name, a.domain, a.tier, a.heat_label, a.heat, a.rank, a.status AS account_status, a.company->>'logo' AS logo,
      c.name AS contact_name, c.title AS contact_title, c.email AS contact_email, c.email_status, c.linkedin AS contact_linkedin, o.name AS offer_name
    FROM drafts d JOIN accounts a ON a.id = d.account_id LEFT JOIN contacts c ON c.id = d.contact_id LEFT JOIN offers o ON o.id = d.offer_id
    WHERE d.ws_id = ? AND (d.status IN ('draft','approved') OR d.day = ?::date)
    ORDER BY CASE WHEN d.status IN ('draft','approved') THEN 0 ELSE 1 END, d.day DESC, d.pos, d.id`, ws.id, day);
  return { stats: await stats(ws, day), drafts };
}

export async function draftsCsv(ws, { status = "approved" } = {}) {
  const st = String(status).split(",");
  const rows = await db.all(`SELECT d.day, d.pos, d.motion, d.why, d.subject, d.body, d.intro, o.name AS offer, a.name AS company, a.domain, a.tier,
      c.name, c.title, c.email, c.email_status, c.linkedin
    FROM drafts d JOIN accounts a ON a.id = d.account_id LEFT JOIN contacts c ON c.id = d.contact_id LEFT JOIN offers o ON o.id = d.offer_id
    WHERE d.ws_id = ? AND d.status = ANY(?::text[]) ORDER BY d.day DESC, d.pos`, ws.id, st);
  const cell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const cols = ["email", "first_name", "last_name", "title", "company", "domain", "subject", "body", "offer", "why", "tier", "motion", "linkedin", "email_status", "day"];
  return [cols.join(","), ...rows.map((r) => {
    const [first, ...rest] = String(r.name || "").split(/\s+/);
    const v = { ...r, first_name: first || "", last_name: rest.join(" ") };
    return cols.map((c) => cell(v[c])).join(",");
  })].join("\n");
}
