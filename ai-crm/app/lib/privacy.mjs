// Never read: a domain or an address the team told the CRM to stay away from.
// One check for every path that stores something about a person (capture, the lead form, the import, a record
// made by hand or by an agent), and one clean-up that removes what was stored before the rule was made.
import * as db from "./db.mjs";
import { low, domainOf, fail } from "./util.mjs";

// All rules at once, for a loop over many addresses (capture).
export async function privacyRules() {
  const rows = await db.all(`SELECT kind, value FROM privacy_rules`);
  const domains = new Set(rows.filter((r) => r.kind === "domain").map((r) => low(r.value)));
  const emails = new Set(rows.filter((r) => r.kind === "email").map((r) => low(r.value)));
  return (email) => { const e = low(email); return emails.has(e) || domains.has(domainOf(e)); };
}
export async function isPrivate(email) {
  const e = low(email);
  return !!(await db.one(`SELECT 1 AS x FROM privacy_rules WHERE (kind = 'email' AND value = ?) OR (kind = 'domain' AND value = ?) LIMIT 1`, e, domainOf(e)));
}
export const isPrivateDomain = async (domain) => !!(await db.one(`SELECT 1 AS x FROM privacy_rules WHERE kind = 'domain' AND value = ? LIMIT 1`, low(domain)));
export const privateError = () => Object.assign(fail(403, "That address is on the Never read list."), { private: true });

// Remove what is stored for the people under one rule: every thread and meeting they were on (not only the ones
// where they were the main person), what was made from those items (signals, promises, prep, the quotes kept as
// proof), drafts to them, and the facts on their own record. The record stays as an address only, marked private.
export async function purge(kind, value) {
  const like = `%@${value}`;
  const ids = (kind === "email"
    ? await db.all(`SELECT id FROM people WHERE email = ? OR emails @> ?::jsonb`, value, JSON.stringify([value]))
    : await db.all(`SELECT id FROM people p WHERE p.email LIKE ? OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(p.emails) e WHERE e LIKE ?)`, like, like)).map((r) => r.id);
  const on = kind === "email" ? `LOWER(e->>'email') = ?` : `LOWER(e->>'email') LIKE ?`;
  const acts = (await db.all(`SELECT a.id FROM activities a WHERE a.person_id = ANY(?::int[])
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.participants) = 'array' THEN a.participants ELSE '[]'::jsonb END) e WHERE ${on})`, ids, kind === "email" ? value : like)).map((r) => r.id);
  // Prep pages were written from those meetings.
  if (acts.length) acts.push(...(await db.all(`SELECT id FROM activities WHERE kind = 'prep' AND ext_id = ANY(?::text[])`, acts.map((i) => `prep:${i}`))).map((r) => r.id));
  // Text that names them can also sit in rows with no link to a removed item (a step in the work log, a question
  // to the team, a summary). Those are found by the address and by the full name, before the record is emptied.
  const who = ids.length ? await db.all(`SELECT name, email, emails FROM people WHERE id = ANY(?::int[])`, ids) : [];
  const needles = [...new Set([kind === "email" ? value : `@${value}`, ...who.flatMap((p) => [p.email, ...(p.emails || [])]),
    ...who.map((p) => String(p.name || "").trim()).filter((n) => n.split(/\s+/).length >= 2 && n.length >= 6)].filter(Boolean).map((x) => String(x).toLowerCase()))];
  let removed = 0;
  if (acts.length) {
    await db.run(`DELETE FROM signals WHERE activity_id = ANY(?::int[])`, acts);
    await db.run(`DELETE FROM tasks WHERE activity_id = ANY(?::int[])`, acts);
    await db.run(`UPDATE field_history SET proof = NULL, activity_id = NULL WHERE activity_id = ANY(?::int[])`, acts);
    await db.run(`DELETE FROM work_items WHERE tbl = 'activities' AND rec_id = ANY(?::int[])`, acts);
    removed = (await db.run(`DELETE FROM activities WHERE id = ANY(?::int[])`, acts)).changes;
  }
  await db.run(`DELETE FROM drafts WHERE person_id = ANY(?::int[]) OR LOWER(to_email) ${kind === "email" ? "=" : "LIKE"} ?`, ids, kind === "email" ? value : like);
  await scrub(needles);
  if (ids.length) {
    await db.run(`DELETE FROM signals WHERE person_id = ANY(?::int[])`, ids);
    await db.run(`DELETE FROM tasks WHERE person_id = ANY(?::int[])`, ids);
    await db.run(`DELETE FROM work_items WHERE tbl = 'people' AND rec_id = ANY(?::int[])`, ids);
    await db.run(`DELETE FROM asks WHERE tbl = 'people' AND rec_id = ANY(?::int[])`, ids);
    await db.run(`DELETE FROM run_steps WHERE tbl = 'people' AND rec_id = ANY(?::int[])`, ids);
    await db.run(`DELETE FROM field_history WHERE tbl = 'people' AND rec_id = ANY(?::int[])`, ids);
    await db.run(`DELETE FROM field_locks WHERE tbl = 'people' AND rec_id = ANY(?::int[])`, ids);
    await db.run(`UPDATE people SET is_private = true, name = NULL, title = NULL, phone = NULL, linkedin = NULL, role = NULL, company_id = NULL, data = '{}'::jsonb, last_activity_at = NULL WHERE id = ANY(?::int[])`, ids);
  }
  return { people: ids.length, activities_removed: removed };
}

// Remove or blank every saved line of text that holds one of these addresses or full names.
async function scrub(needles) {
  const pats = needles.map((n) => `%${n.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  if (!pats.length) return;
  const hit = (...cols) => cols.map((c) => `LOWER(COALESCE(${c}, '')) LIKE ANY(?::text[])`).join(" OR ");
  const args = (n) => Array(n).fill(pats);
  await db.run(`DELETE FROM signals WHERE ${hit("text", "proof")}`, ...args(2));
  await db.run(`DELETE FROM tasks WHERE ${hit("title", "proof")}`, ...args(2));
  await db.run(`DELETE FROM asks WHERE ${hit("question", "context")}`, ...args(2));
  await db.run(`DELETE FROM run_steps WHERE ${hit("text")}`, ...args(1));
  await db.run(`DELETE FROM drafts WHERE ${hit("subject", "body", "why")}`, ...args(3));
  await db.run(`DELETE FROM work_items WHERE ${hit("title", "reason")}`, ...args(2));
  await db.run(`DELETE FROM briefs WHERE ${hit("body::text")}`, ...args(1));
  await db.run(`UPDATE field_history SET proof = NULL, activity_id = NULL WHERE ${hit("proof")}`, ...args(1));
  for (const f of ["next_step", "why", "summary"]) await db.run(`UPDATE deals SET ${f} = NULL WHERE ${hit(f)}`, ...args(1));
  await db.run(`UPDATE companies SET data = data - 'summary' WHERE ${hit("data->>'summary'")}`, ...args(1));
}
// Take the private mark off the people a removed rule covered, when no other rule covers any of their addresses.
export async function unmark(rule) {
  const hidden = await privacyRules();
  const under = (e) => (rule.kind === "email" ? low(e) === rule.value : domainOf(low(e)) === rule.value);
  let n = 0;
  for (const p of await db.all(`SELECT id, email, emails FROM people WHERE is_private`)) {
    const all = [p.email, ...(p.emails || [])].filter(Boolean);
    if (!all.some(under) || all.some((e) => hidden(e))) continue;
    await db.run(`UPDATE people SET is_private = false WHERE id = ?`, p.id); n++;
  }
  return n;
}
