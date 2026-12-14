// Records with proof. Every change to a field goes through setField: it writes field_history (old, new,
// who or what set it, the activity and the line that prove it, how sure) and skips locked fields.
// A run can be undone: its field changes are put back and the records it made are removed.
import * as db from "./db.mjs";
import { isPrivate, privateError } from "./privacy.mjs";
import { low, domainOf, FREE_MAIL, nameFromEmail, companyFromDomain, fail } from "./util.mjs";

export const TABLES = ["companies", "people", "deals"];
export const FIELDS = {
  companies: ["name", "domain", "industry", "size", "location", "description", "status", "fit", "owner_id"],
  people: ["name", "email", "title", "phone", "linkedin", "role", "company_id", "gone", "is_private"],
  deals: ["name", "stage_id", "status", "amount", "close_date", "next_step", "next_step_due", "owner_id", "why", "health", "source", "summary"],
};
// What a run changes besides the fields above (see journal). undoRun puts these back too.
const EXTRA = {
  deals: ["closed_at", "learned", "data.needs_reply"], companies: ["data.relationship", "data.summary", "fit_reasons", "signals_at", "enriched_at"],
  people: ["enriched_at"], tasks: ["status"], stages: ["win_rate"],
};
const restorable = (tbl, field) => !!(FIELDS[tbl]?.includes(field) || EXTRA[tbl]?.includes(field));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || (a instanceof Date && String(a.toISOString().slice(0, 10)) === String(b));
const norm = (field, v) => {
  if (v === "" || v === undefined) return null;
  if (["amount", "fit"].includes(field)) { const n = Number(String(v).replace(/[$,\s]/g, "")); return Number.isFinite(n) ? n : null; }
  if (["close_date", "next_step_due"].includes(field)) { const d = new Date(v); return Number.isNaN(+d) ? null : d.toISOString().slice(0, 10); }
  if (["stage_id", "owner_id", "company_id"].includes(field)) return v == null ? null : Number(v);
  return v;
};
// True when a record already holds this value (so there is nothing to write and nothing to prove).
export const holds = (rec, field, value) => same(shown(rec?.[field]), norm(field, value));
const shown = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);
// Rows written before the kind was stored have no by_kind: a person's row is an email that is not an agent's name.
const byPerson = (h) => (h.by_kind ? h.by_kind === "person" : String(h.by || "").includes("@") && !String(h.by).startsWith("agent:"));

// by: the name shown ("employee" = the built-in agent, "agent:<token name>", "import", or a person's email).
// kind: who it is, given by the caller and never read from the name: "person", "agent", "employee" or "import".
// A person's change always wins and may set a locked field. Nothing else writes a locked field, or writes over
// a value a person set unless it is clearly more sure (confidence ≥ 0.9).
// Proof or nothing: the CRM itself and the import never write a value they cannot support.
export async function setField(tbl, id, field, value, { by = "employee", kind = by === "import" ? "import" : "employee", activity_id = null, proof = null, confidence = null, run_id = null, follow = false } = {}) {
  if (!FIELDS[tbl]?.includes(field)) throw fail(400, `Unknown field ${tbl}.${field}`);
  const rec = await db.byId(tbl, id);
  if (!rec) throw fail(404, `No ${tbl} ${id}`);
  const next = norm(field, value), cur = shown(rec[field]);
  if (same(cur, next)) return { changed: false };
  // follow: a value that only repeats another field that was just accepted (a deal's status follows its stage).
  if (kind !== "person" && !follow) {
    if (kind !== "agent" && !String(proof || "").trim()) return { changed: false, unproven: true };
    if (await db.one(`SELECT 1 AS x FROM field_locks WHERE tbl = ? AND rec_id = ? AND field = ?`, tbl, id, field)) return { changed: false, locked: true };
    const last = await db.one(`SELECT by, by_kind FROM field_history WHERE tbl = ? AND rec_id = ? AND field = ? AND NOT undone ORDER BY id DESC LIMIT 1`, tbl, id, field);
    if (last && byPerson(last) && cur != null && !(confidence >= 0.9)) return { changed: false, kept_person_value: true };
  }
  await db.update(tbl, id, { [field]: next });
  await db.insert("field_history", { tbl, rec_id: id, field, old: JSON.stringify(cur ?? null), new: JSON.stringify(next), by, by_kind: kind, activity_id, proof: proof ? String(proof).slice(0, 600) : null, confidence, run_id });
  return { changed: true, old: cur, new: next };
}
// A deal's stage, status and close time move as one. When the stage change is refused (a locked field, a value a
// person set, no proof) nothing moves, so a card never says Won while the deal is still open, or the reverse.
export async function setStage(deal_id, stage, opts = {}) {
  const before = await db.byId("deals", deal_id);
  if (!before) throw fail(404, `No deals ${deal_id}`);
  const kind = opts.kind || (opts.by === "import" ? "import" : "employee");
  // A status a person locked holds the stage too: Won cannot come in through the stage field.
  if (kind !== "person" && before.status !== stage.kind && (await db.one(`SELECT 1 AS x FROM field_locks WHERE tbl = 'deals' AND rec_id = ? AND field = 'status'`, deal_id))) return { changed: false, locked: true };
  const r = before.stage_id === stage.id ? { changed: false } : await setField("deals", deal_id, "stage_id", stage.id, { ...opts, kind });
  if (before.stage_id !== stage.id && !r.changed) return r;
  if (before.status === stage.kind) return r;
  await setField("deals", deal_id, "status", stage.kind, { ...opts, kind, follow: true, proof: opts.proof || `Stage: ${stage.name}` });
  const closed = stage.kind === "open" ? null : new Date();
  await db.update("deals", deal_id, { closed_at: closed });
  await journal(opts.run_id, "deals", deal_id, "closed_at", before.closed_at, closed, opts.by, { proof: opts.proof || `Stage: ${stage.name}`, activity_id: opts.activity_id || null });
  return { ...r, changed: true, status: stage.kind };
}
// The stage that goes with a status: the deal's own stage when it already is of that kind, else the first one.
export async function stageOfKind(kind, deal) {
  const cur = deal?.stage_id ? await db.byId("stages", deal.stage_id) : null;
  return cur?.kind === kind ? cur : db.one(`SELECT * FROM stages WHERE kind = ? ORDER BY pos LIMIT 1`, kind);
}
// A change a run makes outside the fields with proof (a task marked done, a close time, a summary, a learned
// rate). It is written down with the run so undoRun can put it back.
export async function journal(run_id, tbl, rec_id, field, old, next, by = "employee", { proof = null, activity_id = null } = {}) {
  if (!run_id) return;
  const plain = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
  const o = plain(old), n = plain(next);
  if (JSON.stringify(o) === JSON.stringify(n)) return;
  await db.insert("field_history", { tbl, rec_id, field, old: JSON.stringify(o), new: JSON.stringify(n), by: by || "employee", by_kind: "system", run_id, proof: proof ? String(proof).slice(0, 600) : null, activity_id });
}
// Locking again renews the lock (who, when): the newest lock is the one that counts.
export async function lock(tbl, id, field, by) { await db.run(`INSERT INTO field_locks (tbl, rec_id, field, by) VALUES (?,?,?,?) ON CONFLICT (tbl, rec_id, field) DO UPDATE SET by = EXCLUDED.by, at = now()`, tbl, id, field, by); }
export async function unlock(tbl, id, field) { await db.run(`DELETE FROM field_locks WHERE tbl = ? AND rec_id = ? AND field = ?`, tbl, id, field); }
export const proofOf = (tbl, id) => db.all(`SELECT h.id, h.field, h.old, h.new, h.by, h.by_kind, h.proof, h.confidence, h.at, h.run_id, h.activity_id, a.kind AS activity_kind, a.subject AS activity_subject, a.at AS activity_at
  FROM field_history h LEFT JOIN activities a ON a.id = h.activity_id WHERE h.tbl = ? AND h.rec_id = ? AND NOT h.undone AND h.field = ANY(?::text[]) ORDER BY h.id DESC LIMIT 200`, tbl, id, [...(FIELDS[tbl] || []), "merged"]);
export const locksOf = async (tbl, id) => (await db.all(`SELECT field FROM field_locks WHERE tbl = ? AND rec_id = ?`, tbl, id)).map((r) => r.field);

// ---------- runs ----------
export async function startRun(job, trigger = "schedule") { return db.insert("runs", { job, trigger }); }
export async function step(run_id, text, tbl = null, rec_id = null, made = false) { if (run_id) await db.insert("run_steps", { run_id, text: String(text).slice(0, 500), tbl, rec_id, made }); }
export async function endRun(run_id, summary, status = "done") { await db.run(`UPDATE runs SET status = ?, summary = ?, ended_at = now() WHERE id = ?`, status, String(summary || "").slice(0, 1000), run_id); }

async function putBack(h) {
  if (h.field.startsWith("data.")) {
    const key = h.field.slice(5);
    if (h.old == null) await db.run(`UPDATE ${h.tbl} SET data = data - ?::text WHERE id = ?`, key, h.rec_id);
    else await db.run(`UPDATE ${h.tbl} SET data = jsonb_set(data, ARRAY[?::text], ?::jsonb) WHERE id = ?`, key, JSON.stringify(h.old), h.rec_id);
  } else if (h.tbl === "tasks") await db.run(`UPDATE tasks SET status = ?, done_at = CASE WHEN ?::text = 'open' THEN NULL ELSE done_at END WHERE id = ?`, h.old, h.old, h.rec_id);
  else {
    // A link to a record that is gone (the run removed a company it had guessed) goes back as "none".
    const ref = { company_id: "companies", person_id: "people", deal_id: "deals", stage_id: "stages" }[h.field];
    const old = ref && h.old != null && !(await db.byId(ref, h.old)) ? null : h.old;
    if (h.field === "stage_id" && old == null) return;
    await db.update(h.tbl, h.rec_id, { [h.field]: old });
  }
}
// Put back everything one run changed: fields, and what the run wrote down with journal (promises it marked
// done, close times, summaries, learned rates). What the run made is removed when nothing else points at it.
export async function undoRun(run_id, by = "person") {
  const r = await db.byId("runs", run_id);
  if (!r) throw fail(404, "No such run");
  if (r.undone_at) throw fail(409, "This run is already undone.");
  const hist = await db.all(`SELECT * FROM field_history WHERE run_id = ? AND NOT undone ORDER BY id DESC`, run_id);
  let fields = 0, removed = 0;
  for (const h of hist) {
    if (h.field === "merged") { if (await unmerge(h)) fields++; await db.run(`UPDATE field_history SET undone = true WHERE id = ?`, h.id); continue; }
    // Only put a value back when nothing changed it after this run.
    const later = await db.one(`SELECT 1 AS x FROM field_history WHERE tbl = ? AND rec_id = ? AND field = ? AND id > ? AND NOT undone AND run_id IS DISTINCT FROM ?`, h.tbl, h.rec_id, h.field, h.id, run_id);
    if (!later && restorable(h.tbl, h.field) && (await db.byId(h.tbl, h.rec_id))) { await putBack(h); fields++; }
    await db.run(`UPDATE field_history SET undone = true WHERE id = ?`, h.id);
  }
  for (const t of ["tasks", "signals", "drafts", "asks", "playbooks"]) removed += (await db.run(`DELETE FROM ${t} WHERE run_id = ?`, run_id)).changes;
  removed += (await db.run(`DELETE FROM activities WHERE created_run = ? AND kind = 'prep'`, run_id)).changes;
  for (const t of ["deals", "people", "companies"]) {
    for (const rec of await db.all(`SELECT id FROM ${t} WHERE created_run = ?`, run_id)) {
      const used = t === "companies" ? await db.count(`SELECT (SELECT COUNT(*) FROM people WHERE company_id = ? AND created_run IS DISTINCT FROM ?) + (SELECT COUNT(*) FROM deals WHERE company_id = ? AND created_run IS DISTINCT FROM ?) AS n`, rec.id, run_id, rec.id, run_id) : 0;
      if (used) continue;
      await db.run(`UPDATE activities SET ${t === "deals" ? "deal_id" : t === "people" ? "person_id" : "company_id"} = NULL, organized_at = NULL WHERE ${t === "deals" ? "deal_id" : t === "people" ? "person_id" : "company_id"} = ?`, rec.id);
      await db.run(`DELETE FROM ${t} WHERE id = ?`, rec.id); removed++;
    }
  }
  await db.run(`UPDATE runs SET undone_at = now() WHERE id = ?`, run_id);
  await db.audit(by, "undo_run", "runs", run_id, { fields, removed });
  return { fields, removed };
}

// ---------- identity ----------
// One company for each business domain. A person on a free-mail address has no company until a fact says so.
export async function companyForDomain(domain, { run_id = null, name = null } = {}) {
  const d = low(domain);
  if (!d || FREE_MAIL.has(d)) return null;
  const hit = await db.one(`SELECT * FROM companies WHERE domain = ? OR domains @> ?::jsonb LIMIT 1`, d, JSON.stringify([d]));
  if (hit) return hit;
  const id = await db.insert("companies", { name: name || companyFromDomain(d), domain: d, created_run: run_id });
  return db.byId("companies", id);
}
// Every path that stores something about a person comes through here, so the Never read list is checked here.
// An address under a rule, or a record marked private, throws (e.private) and nothing is stored.
export async function personForEmail(email, { name = "", run_id = null } = {}) {
  const e = low(email);
  if (await isPrivate(e)) throw privateError();
  const hit = await db.one(`SELECT * FROM people WHERE email = ? OR emails @> ?::jsonb LIMIT 1`, e, JSON.stringify([e]));
  if (hit) {
    if (hit.is_private) throw privateError();
    if (name && (!hit.name || hit.name === nameFromEmail(hit.email))) await db.update("people", hit.id, { name });
    return hit;
  }
  const co = await companyForDomain(domainOf(e), { run_id });
  const id = await db.insert("people", { email: e, name: name || nameFromEmail(e), company_id: co?.id || null, created_run: run_id });
  return db.byId("people", id);
}

// Merge record `from` into `into` (people or companies). What moved is kept in the history row, so a merge
// can be undone like any other change.
const MOVES = { people: [["activities", "person_id"], ["tasks", "person_id"], ["drafts", "person_id"], ["signals", "person_id"]],
  companies: [["people", "company_id"], ["deals", "company_id"], ["activities", "company_id"], ["tasks", "company_id"], ["signals", "company_id"], ["drafts", "company_id"]] };
const FILL = { people: ["title", "phone", "linkedin", "company_id"], companies: ["industry", "size"] };
export async function merge(tbl, fromId, intoId, { by = "employee", kind = "employee", run_id = null, proof = null } = {}) {
  if (!MOVES[tbl]) throw fail(400, "Only people and companies can be merged");
  const a = await db.byId(tbl, fromId), b = await db.byId(tbl, intoId);
  if (!a || !b || a.id === b.id) throw fail(400, "Need two different records");
  const moved = {};
  for (const [t, col] of MOVES[tbl]) {
    moved[t] = (await db.all(`SELECT id FROM ${t} WHERE ${col} = ?`, a.id)).map((r) => r.id);
    if (moved[t].length) await db.run(`UPDATE ${t} SET ${col} = ? WHERE ${col} = ?`, b.id, a.id);
  }
  // A value the surviving record does not have comes over with what protects it: the quote that proves it, who
  // set it, and its lock. Each one is a history row of this run, so undo takes it back. A field the survivor has
  // locked stays as it is, also when it is empty.
  const locksA = new Map((await db.all(`SELECT field, by FROM field_locks WHERE tbl = ? AND rec_id = ?`, tbl, a.id)).map((l) => [l.field, l.by]));
  const locksB = new Set(await locksOf(tbl, b.id));
  const carried = [];
  for (const f of FILL[tbl]) {
    if ((b[f] != null && b[f] !== "") || a[f] == null || a[f] === "" || locksB.has(f)) continue;
    const last = await db.one(`SELECT by, by_kind, proof, activity_id, confidence FROM field_history WHERE tbl = ? AND rec_id = ? AND field = ? AND NOT undone ORDER BY id DESC LIMIT 1`, tbl, a.id, f);
    await db.update(tbl, b.id, { [f]: a[f] });
    await db.insert("field_history", { tbl, rec_id: b.id, field: f, old: "null", new: JSON.stringify(a[f]), by: last?.by || by, by_kind: last ? last.by_kind : kind, activity_id: last?.activity_id || null,
      proof: last?.proof || `Merged from ${a.email || a.domain || a.name || `${tbl} ${a.id}`}`, confidence: last?.confidence ?? null, run_id });
    if (locksA.has(f)) {
      await lock(tbl, b.id, f, locksA.get(f));
      carried.push({ field: f, at: (await db.one(`SELECT at FROM field_locks WHERE tbl = ? AND rec_id = ? AND field = ?`, tbl, b.id, f)).at });
    }
  }
  if (tbl === "people") {
    const emails = [...new Set([...(b.emails || []), ...(a.emails || []), a.email].filter((x) => x && x !== b.email))];
    await db.update("people", b.id, { emails });
  } else {
    const domains = [...new Set([...(b.domains || []), ...(a.domains || []), a.domain].filter((x) => x && x !== b.domain))];
    await db.update("companies", b.id, { domains });
  }
  await db.run(`DELETE FROM ${tbl} WHERE id = ?`, a.id);
  await db.insert("field_history", { tbl, rec_id: b.id, field: "merged", old: JSON.stringify({ row: a, moved, locks: carried, before: tbl === "people" ? { emails: b.emails } : { domains: b.domains } }), new: JSON.stringify({ from: a.id, name: a.name }), by, by_kind: kind, proof, run_id });
  return db.byId(tbl, b.id);
}
async function unmerge(h) {
  const { row, moved, before, locks } = h.old || {};
  if (!row || (await db.byId(h.tbl, row.id))) return false;
  const cols = Object.keys(row).filter((k) => row[k] !== null);
  await db.query(`INSERT INTO ${h.tbl} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, ...cols.map((k) => (row[k] !== null && typeof row[k] === "object" ? JSON.stringify(row[k]) : row[k])));
  for (const [t, col] of MOVES[h.tbl]) if (moved?.[t]?.length) await db.run(`UPDATE ${t} SET ${col} = ? WHERE id = ANY(?::int[])`, row.id, moved[t]);
  if (await db.byId(h.tbl, h.rec_id)) await db.update(h.tbl, h.rec_id, before || {});
  // A carried lock goes only when it is still the one the merge made. A person who edited or locked the field
  // after the merge has a newer lock (or a newer change of their own): that one stays.
  for (const l of locks || []) {
    const f = l.field || l;
    const now = await db.one(`SELECT at FROM field_locks WHERE tbl = ? AND rec_id = ? AND field = ?`, h.tbl, h.rec_id, f);
    if (!now) continue;
    const newer = l.at ? +new Date(now.at) !== +new Date(l.at) : false;
    const edited = await db.one(`SELECT 1 AS x FROM field_history WHERE tbl = ? AND rec_id = ? AND field = ? AND id > ? AND NOT undone AND by_kind = 'person'`, h.tbl, h.rec_id, f, h.id);
    if (!newer && !edited) await unlock(h.tbl, h.rec_id, f);
  }
  return true;
}
