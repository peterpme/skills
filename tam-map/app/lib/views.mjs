// Read models shared by the UI API and the read-only team API (/v1).
import * as db from "./db.mjs";
import { quadrant, SIGNAL_TYPES } from "./score.mjs";
import { stateCode, isUS, STATES } from "./geo.mjs";

const SORTS = { priority: "priority DESC, heat DESC", heat: "heat DESC, priority DESC", fit: "fit DESC NULLS LAST", name: "name ASC", movers: "(COALESCE(prev_rank, rank) - rank) DESC NULLS LAST", recent: "created_at DESC" };

// Filters: tier, heat (Hot/Warm/Cold), segment, state, status, quadrant, q (name/domain), signal (type in last 30 days)
export async function listAccounts(ws, q = {}) {
  const where = ["a.ws_id = ?"], args = [ws.id];
  const csv = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (csv(q.tier).length) { where.push("a.tier = ANY(?::text[])"); args.push(csv(q.tier)); }
  if (csv(q.heat).length) { where.push("a.heat_label = ANY(?::text[])"); args.push(csv(q.heat)); }
  if (csv(q.status).length) { where.push("a.status = ANY(?::text[])"); args.push(csv(q.status).map((s) => s.toUpperCase())); }
  if (q.segment) { where.push("a.segments @> ?::jsonb"); args.push(JSON.stringify([Number(q.segment)])); }
  if (q.state) { const st = STATES[stateCode(q.state)]; where.push("(a.company->>'state' ILIKE ? OR a.company->>'state' ILIKE ?)"); args.push(st ? st[0] : q.state, stateCode(q.state) || q.state); }
  if (q.city) { where.push("a.company->>'city' ILIKE ?"); args.push(q.city); }
  if (q.industry) { where.push("a.company->>'industry' ILIKE ?"); args.push(q.industry); }
  if (q.q) { where.push("(a.name ILIKE ? OR a.domain ILIKE ?)"); args.push(`%${q.q}%`, `%${q.q}%`); }
  if (q.signal) { where.push(`EXISTS (SELECT 1 FROM signals s WHERE s.account_id = a.id AND s.type = ANY(?::text[]) AND s.occurred_at > now() - interval '30 days')`); args.push(csv(q.signal)); }
  if (q.quadrant) {
    const f = { "Work now": "a.fit >= 55 AND a.heat >= 20", "Warm up": "a.fit >= 55 AND a.heat < 20", "Check fit": "COALESCE(a.fit,0) < 55 AND a.heat >= 20", Ignore: "COALESCE(a.fit,0) < 55 AND a.heat < 20" }[q.quadrant];
    if (f) where.push(f);
  }
  const limit = Math.min(Number(q.limit) || 200, 5000), offset = Math.max(0, Number(q.offset) || 0);
  const total = await db.count(`SELECT COUNT(*)::int AS n FROM accounts a WHERE ${where.join(" AND ")}`, ...args);
  const rows = await db.all(`SELECT a.id, a.domain, a.name, a.status, a.tier, a.fit, a.heat, a.heat_label, a.priority, a.rank, a.prev_rank, a.segments,
      a.company->>'industry' AS industry, a.company->>'employees' AS employees, a.company->>'employees_range' AS employees_range, a.company->>'revenue_printed' AS revenue,
      a.company->>'city' AS city, a.company->>'state' AS state, a.company->>'country' AS country, a.company->>'logo' AS logo,
      a.company->>'growth12' AS growth12, a.heat_reasons->0 AS top_signal, a.enriched_at, a.signals_at,
      (SELECT MAX(occurred_at) FROM signals s WHERE s.account_id = a.id) AS last_signal_at,
      (SELECT COUNT(*)::int FROM contacts c WHERE c.account_id = a.id) AS buyers
    FROM accounts a WHERE ${where.join(" AND ")} ORDER BY ${SORTS[q.sort] || SORTS.priority}, a.id LIMIT ? OFFSET ?`, ...args, limit, offset);
  return { total, offset, limit, rows: rows.map((r) => ({ ...r, quadrant: quadrant(r.fit, r.heat) })) };
}

export async function accountDetail(ws, id) {
  const a = await db.one(`SELECT * FROM accounts WHERE id = ? AND ws_id = ?`, Number(id), ws.id);
  if (!a) return null;
  const signals = await db.all(`SELECT id, type, point, url, occurred_at, data FROM signals WHERE account_id = ? ORDER BY occurred_at DESC LIMIT 100`, a.id);
  const contacts = await db.all(`SELECT id, name, title, email, email_status, linkedin FROM contacts WHERE account_id = ? ORDER BY id`, a.id);
  const segs = a.segments?.length ? await db.all(`SELECT id, name FROM segments WHERE id = ANY(?::int[])`, a.segments) : [];
  const warm = await db.all(`SELECT owner, name, title, linkedin FROM connections WHERE account_id = ? ORDER BY owner, id LIMIT 50`, a.id);
  const touches = await db.all(`SELECT t.id, t.outcome, t.channel, t.email, t.at, t.note, o.name AS offer FROM touches t LEFT JOIN offers o ON o.id = t.offer_id WHERE t.account_id = ? ORDER BY t.at DESC LIMIT 50`, a.id);
  return { ...a, quadrant: quadrant(a.fit, a.heat), signals, contacts, segment_names: segs, warm, touches };
}

export async function listSignals(ws, q = {}) {
  const where = ["s.ws_id = ?"], args = [ws.id];
  if (q.type) { where.push("s.type = ANY(?::text[])"); args.push(String(q.type).split(",")); }
  if (q.days) { where.push("s.occurred_at > now() - (? || ' days')::interval"); args.push(String(Number(q.days) || 30)); }
  if (q.tier) { where.push("a.tier = ANY(?::text[])"); args.push(String(q.tier).split(",")); }
  return db.all(`SELECT s.id, s.type, s.point, s.url, s.occurred_at, s.created_at, a.id AS account_id, a.name, a.domain, a.tier, a.heat_label
    FROM signals s JOIN accounts a ON a.id = s.account_id WHERE ${where.join(" AND ")} ORDER BY s.occurred_at DESC LIMIT ?`, ...args, Math.min(Number(q.limit) || 300, 2000));
}

// Everything the Map page draws, in one call.
export async function overview(ws) {
  const id = ws.id;
  const tiers = await db.all(`SELECT COALESCE(tier,'–') AS tier, heat_label, COUNT(*)::int AS n FROM accounts WHERE ws_id = ? GROUP BY 1, 2`, id);
  const total = tiers.reduce((s, r) => s + r.n, 0);
  const segments = await db.all(`SELECT id, name, source, status, found FROM segments WHERE ws_id = ? ORDER BY id`, id);
  // Segment × tier matrix (an account in two segments counts in both).
  const matrix = await db.all(`SELECT (seg)::int AS segment, COALESCE(tier,'–') AS tier, COUNT(*)::int AS n, ROUND(AVG(heat))::int AS heat
    FROM accounts, jsonb_array_elements_text(segments) seg WHERE ws_id = ? GROUP BY 1, 2`, id);
  // Bubbles: one per city (lat/lng), US only.
  const bubbles = await db.all(`SELECT lat, lng, company->>'city' AS city, company->>'state' AS state, COUNT(*)::int AS n,
      SUM(CASE WHEN heat_label = 'Hot' THEN 1 ELSE 0 END)::int AS hot, SUM(CASE WHEN tier IN ('A','B') THEN 1 ELSE 0 END)::int AS ab,
      ROUND(AVG(heat))::int AS heat, ROUND(AVG(fit))::int AS fit, MAX(priority)::int AS top
    FROM accounts WHERE ws_id = ? AND lat IS NOT NULL GROUP BY lat, lng, 3, 4 ORDER BY n DESC LIMIT 3000`, id);
  const scatter = await db.all(`SELECT id, name, domain, fit, heat, tier, heat_label FROM accounts WHERE ws_id = ? AND fit IS NOT NULL ORDER BY priority DESC LIMIT 2500`, id);
  const industries = await db.all(`SELECT COALESCE(NULLIF(company->>'industry',''),'unknown') AS industry, COUNT(*)::int AS n, ROUND(AVG(heat))::int AS heat,
      SUM(CASE WHEN tier IN ('A','B') THEN 1 ELSE 0 END)::int AS ab FROM accounts WHERE ws_id = ? GROUP BY 1 ORDER BY n DESC LIMIT 40`, id);
  const timeline = await db.all(`SELECT to_char(date_trunc('week', occurred_at), 'YYYY-MM-DD') AS week, type, COUNT(*)::int AS n
    FROM signals WHERE ws_id = ? AND occurred_at > now() - interval '120 days' GROUP BY 1, 2 ORDER BY 1`, id);
  const status = await db.all(`SELECT status, COUNT(*)::int AS n FROM accounts WHERE ws_id = ? GROUP BY 1`, id);
  const latest = await listSignals(ws, { limit: 12 });
  const movers = await db.all(`SELECT id, name, domain, rank, prev_rank, tier, heat_label FROM accounts WHERE ws_id = ? AND prev_rank IS NOT NULL AND prev_rank - rank >= 5 ORDER BY (prev_rank - rank) DESC LIMIT 8`, id);
  const nonUS = await db.count(`SELECT COUNT(*)::int AS n FROM accounts WHERE ws_id = ? AND lat IS NULL`, id);
  const signals7 = await db.count(`SELECT COUNT(*)::int AS n FROM signals WHERE ws_id = ? AND created_at > now() - interval '7 days'`, id);
  return { total, tiers, segments, matrix, bubbles, scatter, industries, timeline, status, latest, movers, unmapped: nonUS, signals7,
    credits: await db.spent(`ws_id = ?`, id), credits30: await db.spent(`ws_id = ? AND at > now() - interval '30 days'`, id), signalTypes: SIGNAL_TYPES };
}

export const csvCell = (v) => { const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export async function accountsCsv(ws, q) {
  const { rows } = await listAccounts(ws, { ...q, limit: 5000 });
  const cols = ["rank", "name", "domain", "tier", "fit", "heat_label", "heat", "priority", "quadrant", "status", "industry", "employees", "revenue", "city", "state", "country", "growth12", "buyers", "last_signal_at"];
  return [cols.join(","), ...rows.map((r) => [...cols.map((c) => csvCell(r[c])), csvCell(r.top_signal?.signal_point)].join(","))].join("\n").replace(/^([^\n]*)/, "$1,top_signal");
}
// Decision makers: one row per contact, best accounts first. okOnly = Million Verifier "ok" emails only.
export async function buyersCsv(ws, q = {}) {
  const where = ["a.ws_id = ?"], args = [ws.id];
  if (q.tier) { where.push("a.tier = ANY(?::text[])"); args.push(String(q.tier).split(",")); }
  if (q.ok === "1" || q.ok === true) where.push("c.email_status = 'ok'");
  const rows = await db.all(`SELECT a.rank, a.tier, a.fit, a.heat_label, a.heat, a.name AS company, a.domain, a.company->>'industry' AS industry, a.company->>'employees' AS employees,
      a.company->>'city' AS city, a.company->>'state' AS state, c.name, c.title, c.email, c.email_status, c.linkedin, a.heat_reasons->0->>'signal_point' AS top_signal, a.fit_llm_reason AS fit_reason
    FROM contacts c JOIN accounts a ON a.id = c.account_id WHERE ${where.join(" AND ")} ORDER BY a.rank NULLS LAST, c.id LIMIT 20000`, ...args);
  const cols = ["rank", "tier", "fit", "heat_label", "heat", "company", "domain", "industry", "employees", "city", "state", "name", "title", "email", "email_status", "linkedin", "top_signal", "fit_reason"];
  return [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n");
}
export { isUS };
