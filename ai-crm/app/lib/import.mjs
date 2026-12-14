// Move in from the CRM a team uses today. The old CRM is a Graphed connection; nothing here is written for
// one vendor. Sonnet reads the connection's read tools and picks the ones that list companies, people and
// deals; reads a sample; and writes the field map. Then the pages are read and the records come in with
// source "import". A dry run shows the map and the counts and writes nothing.
import * as db from "./db.mjs";
import { connections, connTool, describeTool, chatJson, BEST, FAST } from "./tools.mjs";
import { companyForDomain, personForEmail, setField, step } from "./records.mjs";
import { privacyRules } from "./privacy.mjs";
import { low, clip, fail, findArray, domainOf, FREE_MAIL } from "./util.mjs";

const get = (o, path) => { if (!path) return undefined; let v = o; for (const k of String(path).split(".")) { if (v == null) return undefined; v = v[/^\d+$/.test(k) ? Number(k) : k]; } return v; };
// CRMs wrap values: a list of versions, an object with the value inside. Take the first plain value.
const SCALAR_KEYS = ["value", "option", "status", "currency_value", "amount", "date", "title", "name", "full_name", "email_address", "email", "domain", "target_record_id", "record_id", "id", "locality", "city", "region", "country_code"];
export const scalar = (v, depth = 0) => {
  if (v == null || depth > 5) return null;
  if (Array.isArray(v)) return v.length ? scalar(v[0], depth + 1) : null;
  if (typeof v === "object") { for (const k of SCALAR_KEYS) { const x = scalar(v[k], depth + 1); if (x != null) return x; } return null; }
  return String(v).trim() || null;
};
const text = scalar;
// The records with the most data in them make the best samples for the field map.
const fullest = (rows, n) => rows.map((r) => [JSON.stringify(r).length, r]).sort((a, b) => b[0] - a[0]).slice(0, n).map((x) => x[1]);
const MAP_V = 4; // saved field maps from an older version are made again
// A time from the old CRM (text or epoch). Not a time, or a time in the future: unknown.
const when = (v) => { if (v == null || v === "") return null; const d = /^\d{10,13}$/.test(String(v)) ? new Date(Number(v) * (String(v).length <= 10 ? 1000 : 1)) : new Date(v); return Number.isNaN(+d) || +d > Date.now() + 864e5 ? null : d; };
const cleanDomain = (v) => low(v || "").replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0] || null;

async function readTools(toolkit) {
  const out = [];
  let cursor;
  for (let i = 0; i < 6; i++) {
    const r = await connections().tools({ toolkit, limit: 100, ...(cursor ? { cursor } : {}) });
    out.push(...(r.tools || []));
    cursor = r.nextCursor;
    if (!cursor) break;
  }
  return out.filter((t) => t.sideEffect === "read");
}

// Step 1: which tools list each kind of record, with what input.
async function pickTools(c, run_id) {
  const tools = await readTools(c.toolkit);
  if (!tools.length) throw fail(400, `No read tools were found for ${c.name}.`);
  const first = await chatJson({ model: BEST, maxTokens: 700, tag: "import", system: `These are the read tools of a CRM. Pick the ONE tool that lists (or searches, or queries) all records of each kind: companies (accounts, organizations), people (contacts), deals (opportunities). Prefer a list / query tool over a get-one tool. JSON: {"companies":"tool id or null","people":"tool id or null","deals":"tool id or null"}`,
    prompt: tools.map((t) => `${t.id} — ${clip(t.description, 160)}`).join("\n") });
  await db.spend({ run_id, what: "import: read the old CRM's tools", credits: first.credits });
  const picks = {};
  for (const kind of ["companies", "people", "deals"]) {
    const id = first.data[kind];
    if (!id || !tools.some((t) => t.id === id)) continue;
    const d = await describeTool(id);
    const inp = await chatJson({ model: BEST, maxTokens: 600, tag: "import", system: `Write the input for a tool call that lists the first page of ${kind}, with the largest page size the schema allows, up to 500, with all standard fields. Use only parameters from the schema. Say how to get the next page.
JSON: {"input":{},"next":{"param":"the input parameter that takes the cursor / offset / page","from":"dot path in the response to the next cursor, or \\"offset\\" when the parameter is a row offset, or \\"page\\" when it is a page number","step":50} or null}`,
      prompt: `Tool ${id}: ${clip(d.description, 400)}\nInput schema: ${clip(JSON.stringify(d.inputSchema), 6000)}` });
    await db.spend({ run_id, what: "import: read the old CRM's tools", credits: inp.credits });
    picks[kind] = { tool: id, input: inp.data.input || {}, next: inp.data.next || null };
  }
  if (!Object.keys(picks).length) throw fail(400, "Could not find tools that list companies, people or deals.");
  return picks;
}
async function readPages(c, pick, limit, run_id, key, maxCalls = 200) {
  const rows = [];
  let input = { ...pick.input }, n = 0, calls = 0;
  while (rows.length < limit && calls < maxCalls) {
    const d = await connTool(pick.tool, input, c.conn_id, `${key}-${calls}`);
    calls++;
    const page = Array.isArray(d) ? d : findArray(d, ["data", "records", "results", "items", "objects", "list"]) || [];
    if (!page.length) break;
    rows.push(...page);
    if (!pick.next?.param) break;
    n += page.length;
    const nx = pick.next.from === "offset" ? n : pick.next.from === "page" ? calls + 1 : get(d, pick.next.from);
    if (nx == null || nx === "" || nx === input[pick.next.param]) break;
    input = { ...input, [pick.next.param]: nx };
  }
  await db.spend({ run_id, what: "import: read records", credits: calls * (Number((await db.settings()).conn_rate) || 0) });
  return rows.slice(0, limit);
}
// Step 2: where each of our fields is in one of their records.
const WANT = {
  companies: `{"id":"","name":"","domain":"","industry":"","size":"","location":""}`,
  people: `{"id":"","name":"","first_name":"","last_name":"","email":"","title":"","phone":"","linkedin":"","company_id":"path to the id of this person's company record, if any"}`,
  deals: `{"id":"","name":"","amount":"","stage":"","close_date":"","company_id":"path to the id of the deal's company record","person_id":"path to the id of the deal's main person record","created_at":"when the deal was made","closed_at":"when the deal was closed (won or lost), if the record says"}`,
};
async function fieldMap(kind, rows, stages, run_id) {
  const { data, credits } = await chatJson({ model: BEST, maxTokens: 900, tag: "import", system: `Here are sample ${kind} records from a CRM. For each field we want, give the dot path to its value in ONE record (array items by number, e.g. "values.name.0.value"). When a key is there but empty in every sample, still give the path to that key (the value is found inside it). Use "" only when no key fits.
JSON: {"paths":${WANT[kind]}${kind === "deals" ? `,"stages":{"<each stage value seen in the samples>":"one of: ${stages.map((s) => s.name).join(", ")}"}` : ""}}`,
    prompt: fullest(rows, 4).map((r) => clip(JSON.stringify(r), 3500)).join("\n---\n") });
  await db.spend({ run_id, what: "import: field map", credits });
  return data;
}
async function soloCompany(person, run_id, from) {
  const id = await db.insert("companies", { name: person.name, domain: null, data: { solo: true }, created_run: run_id });
  await setField("people", person.id, "company_id", id, { by: "import", run_id, proof: `Imported from ${from}: a deal on this person, who has a personal email` });
  return id;
}
// Stage names the field map did not see (it reads 4 samples). One small call maps the rest.
async function mapStages(values, stages, run_id) {
  const { data, credits } = await chatJson({ model: FAST, maxTokens: 600, tag: "import_stages", system: `Map each deal stage of another CRM to the nearest of ours: ${stages.map((s) => s.name).join(", ")}. A closed and won stage (a paying customer) goes to Won, a closed and lost stage to Lost.
JSON: {"stages":{"<their stage>":"<ours>"}}`, prompt: values.join("\n") });
  await db.spend({ run_id, what: "import: field map", credits });
  return data.stages || {};
}

export async function importCrm({ connection_id, dry = true, limit = 200, run_id = null, note = () => {} }) {
  const c = await db.byId("connections", connection_id);
  if (!c || c.kind !== "crm") throw fail(400, "Pick the connection of the CRM to move from.");
  if (c.status !== "active") throw fail(400, "That connection is not signed in yet.");
  const stages = await db.all(`SELECT * FROM stages ORDER BY pos`);
  note("reading the tools of the old CRM");
  const picks = (c.cursor?.import_v === MAP_V && c.cursor.import_picks) || (await pickTools(c, run_id));
  const out = { picks, maps: {}, counts: {}, samples: {}, written: { companies: 0, people: 0, deals: 0 }, skipped: {}, dry };
  const skip = (why) => { out.skipped[why] = (out.skipped[why] || 0) + 1; };
  const savedMaps = c.cursor?.import_v === MAP_V ? c.cursor.import_maps || {} : {};
  // Their record id → our company id. In a dry run the value is only true ("this record would have a company").
  const ids = { companies: new Map(), people: new Map() };
  // The Never read list holds for an import too: these rows are not stored and not counted.
  const hidden = await privacyRules();
  for (const kind of ["companies", "people", "deals"]) {
    if (!picks[kind]) continue;
    note(`reading ${kind}`);
    const rows = await readPages(c, picks[kind], dry ? Math.min(limit, 500) : limit, run_id, `imp-${c.id}-${kind}-r${run_id}`, dry ? 1 : 200);
    out.counts[kind] = rows.length;
    if (!rows.length) continue;
    const map = savedMaps[kind] || (await fieldMap(kind, rows, stages, run_id));
    out.maps[kind] = map;
    const P = map.paths || {};
    const pick = (r, f) => text(get(r, P[f]));
    out.samples[kind] = fullest(rows, 3).map((r) => Object.fromEntries(Object.keys(P).filter((f) => P[f]).map((f) => [f, pick(r, f)])));
    if (kind === "deals") {
      const seen = [...new Set(rows.map((r) => pick(r, "stage")).filter(Boolean))];
      const unknown = seen.filter((v) => !stages.some((st) => low(st.name) === low(map.stages?.[v])));
      if (unknown.length) map.stages = { ...(map.stages || {}), ...(await mapStages(unknown, stages, run_id)) };
      out.stage_map = Object.fromEntries(seen.map((v) => [v, (stages.find((st) => low(st.name) === low(map.stages?.[v])) || stages[0]).name]));
    }
    for (const r of rows) {
      const rid = pick(r, "id");
      if (kind === "companies") {
        const domain = cleanDomain(pick(r, "domain"));
        if (!domain || FREE_MAIL.has(domain)) { skip("companies with no website"); continue; }
        if (hidden(`x@${domain}`)) { skip("companies on the Never read list"); continue; }
        out.written.companies++;
        if (dry) { if (rid) ids.companies.set(rid, true); continue; }
        const co = await companyForDomain(domain, { run_id, name: pick(r, "name") });
        for (const f of ["industry", "size", "location"]) if (pick(r, f) && !co[f]) await setField("companies", co.id, f, clip(pick(r, f), 120), { by: "import", run_id, proof: `Imported from ${c.name}` });
        if (rid) ids.companies.set(rid, co.id);
      } else if (kind === "people") {
        const email = low(pick(r, "email"));
        if (!email.includes("@")) { skip("people with no email"); continue; }
        if (hidden(email) || (await db.one(`SELECT 1 AS x FROM people WHERE is_private AND (email = ? OR emails @> ?::jsonb)`, email, JSON.stringify([email])))) { skip("people on the Never read list"); continue; }
        const linked = ids.companies.get(pick(r, "company_id")) || null;
        out.written.people++;
        if (dry) { if (rid) ids.people.set(rid, { company_id: linked || !FREE_MAIL.has(domainOf(email)) }); continue; }
        const name = pick(r, "name") || [pick(r, "first_name"), pick(r, "last_name")].filter(Boolean).join(" ");
        let p;
        try { p = await personForEmail(email, { name, run_id }); }
        catch (e) { if (!e.private) throw e; out.written.people--; skip("people on the Never read list"); continue; }
        for (const f of ["title", "phone", "linkedin"]) if (pick(r, f) && !p[f]) await setField("people", p.id, f, clip(pick(r, f), 200), { by: "import", run_id, proof: `Imported from ${c.name}` });
        // The old CRM's own link between a person and a company is a fact; the company guessed from the email
        // domain is not. The link wins, unless a person set or locked the field here (setField checks that).
        if (linked && p.company_id !== linked) {
          const guessed = p.company_id;
          const moved = await setField("people", p.id, "company_id", linked, { by: "import", run_id, proof: `Imported from ${c.name}: linked to this company there` });
          if (moved.changed) {
            p.company_id = linked;
            // A company this run made only from the email domain, with nothing left on it, is taken away again.
            if (guessed && ![...ids.companies.values()].includes(guessed)) await db.run(`DELETE FROM companies c WHERE c.id = ? AND c.created_run = ? AND NOT EXISTS (SELECT 1 FROM people p WHERE p.company_id = c.id)
              AND NOT EXISTS (SELECT 1 FROM deals d WHERE d.company_id = c.id) AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.company_id = c.id)`, guessed, run_id);
          }
        }
        if (rid) ids.people.set(rid, { id: p.id, name: name || p.name || email, company_id: p.company_id || null });
      } else {
        const name = pick(r, "name");
        if (!name) { skip("deals with no name"); continue; }
        // A deal hangs on a company. When the old CRM links it to a person only, the person's company is used.
        // A person with a personal email has no company: the deal is the proof that they are an account, so
        // they get an account of one person (a company with no website).
        let co = ids.companies.get(pick(r, "company_id")) || null;
        const person = ids.people.get(pick(r, "person_id")) || null;
        if (!co && !person) { skip(pick(r, "company_id") || pick(r, "person_id") ? "deals whose company or person is outside the rows read" : "deals with no company and no person"); continue; }
        if (!co && !person.company_id) out.solo = (out.solo || 0) + 1;
        if (dry) { out.written.deals++; continue; }
        if (!co) co = person.company_id ||= await soloCompany(person, run_id, c.name);
        if (await db.one(`SELECT 1 AS x FROM deals WHERE company_id = ? AND LOWER(name) = LOWER(?)`, co, name)) { skip("deals that are here already"); continue; }
        const stageName = map.stages?.[pick(r, "stage")] || "New";
        const st = stages.find((x) => low(x.name) === low(stageName)) || stages[0];
        const amount = Number(String(pick(r, "amount") || "").replace(/[^0-9.]/g, "")) || null;
        // The deal keeps its real dates. A closed deal closed when the old CRM says it did (its close time, else its
        // close date when that is in the past). No date there: the close time stays unknown. It is never "now":
        // years of old wins must not count as this month's wins.
        const closeDate = pick(r, "close_date") && !Number.isNaN(+new Date(pick(r, "close_date"))) ? new Date(pick(r, "close_date")) : null;
        const created = when(pick(r, "created_at"));
        const closed = st.kind === "open" ? null : when(pick(r, "closed_at")) || when(closeDate);
        const id = await db.insert("deals", { company_id: co, name: clip(name, 120), stage_id: st.id, status: st.kind, amount, source: "import", created_run: run_id, closed_at: closed,
          ...(closeDate ? { close_date: closeDate.toISOString().slice(0, 10) } : {}), ...(created ? { created_at: created } : {}) });
        await db.insert("field_history", { tbl: "deals", rec_id: id, field: "stage_id", old: "null", new: JSON.stringify(st.id), by: "import", by_kind: "import", proof: `Imported from ${c.name}: stage "${pick(r, "stage") || ""}"`, run_id });
        if ((await db.byId("companies", co))?.status === "lead") await setField("companies", co, "status", st.kind === "won" ? "customer" : "open", { by: "import", run_id, proof: `Imported from ${c.name}: the deal "${clip(name, 80)}" (${st.name})` });
        out.written.deals++;
      }
    }
  }
  // A dry run writes nothing: its counts say what an import of the same rows would bring in.
  if (dry) { out.would = out.written; out.written = { companies: 0, people: 0, deals: 0 }; }
  const left = Object.entries(out.skipped).map(([why, n]) => `${n} ${why}`).join("; ");
  // Keep the picks and the map: a later run reads the same way and costs no model call.
  await db.update("connections", c.id, { cursor: { ...(c.cursor || {}), import_picks: picks, import_maps: out.maps, import_v: MAP_V }, last_sync: new Date() });
  out.summary = dry
    ? `Dry run on the first ${Math.max(0, ...Object.values(out.counts))} of each: an import would bring in ${out.would.companies} companies, ${out.would.people} people and ${out.would.deals} deals${out.solo ? ` (${out.solo} on a person with a personal email)` : ""}.${left ? ` Left out: ${left}.` : ""} Nothing was written.`
    : `Imported ${out.written.companies} companies, ${out.written.people} people and ${out.written.deals} deals from ${c.name}.${left ? ` Left out: ${left}.` : ""}`;
  if (run_id) await step(run_id, out.summary);
  await db.run(`INSERT INTO settings (key, value) VALUES ('last_import', ?::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, JSON.stringify({ at: new Date(), connection_id: c.id, ...out }));
  return out;
}
export const lastImport = async () => (await db.one(`SELECT value FROM settings WHERE key = 'last_import'`))?.value || null;
