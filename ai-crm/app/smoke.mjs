// Cloud smoke check. Free by default.
//   graphed exec --project ai-crm -- sh -c 'node smoke.mjs; sleep 5'
//   node smoke.mjs --paid      also one small model call (about 0.01 credits)
//   node smoke.mjs --connect   also starts and removes one Gmail sign-in, to prove the app may make connections
import * as db from "./lib/db.mjs";
import { g, describeTool, chatJson, FAST, connections } from "./lib/tools.mjs";
import { act } from "./lib/actions.mjs";
import { crmCatalog } from "./lib/connect.mjs";

const flags = new Set(process.argv.slice(2));
let bad = 0;
const check = async (name, fn) => { try { const r = await fn(); console.log(`ok   ${name}${r ? ` · ${r}` : ""}`); } catch (e) { bad++; console.log(`FAIL ${name} · ${String(e.message || e).slice(0, 300)}`); } };

await check("database", async () => { await db.open(); const n = await db.count(`SELECT COUNT(*)::int AS n FROM stages`); if (n !== 7) throw new Error(`${n} stages`); return `${db.isPool() ? "Postgres" : "PGlite"}, 7 stages`; });
await check("status", async () => { const s = await act("status", {}, { by: "smoke", member: null, token: null }); return `${s.counts.companies} companies, ${s.counts.open_deals} open deals, ${s.counts.connections} connections, schedule ${s.schedule ? "on" : "off"}`; });
await check("connections API (list)", async () => { const r = await connections().list(); return `${(r.connections || []).length} on the account: ${[...new Set((r.connections || []).map((c) => c.toolkit))].slice(0, 12).join(", ")}`; });
await check("connections catalog (CRMs for import)", async () => { const c = await crmCatalog(); if (!c.length) throw new Error("no CRM in the catalog"); return `${c.length} CRMs`; });
for (const id of ["gmail:GMAIL_FETCH_EMAILS", "googlecalendar:GOOGLECALENDAR_EVENTS_LIST", "gmail:GMAIL_CREATE_EMAIL_DRAFT"]) await check(`tool ${id}`, async () => { const d = await describeTool(id); if (!d?.inputSchema) throw new Error("no schema"); return `cost ${JSON.stringify(d.cost ?? "?")}`; });
if (flags.has("--connect")) await check("start a sign-in (then remove it)", async () => {
  const r = await connections().start({ slug: "gmail", name: "AI CRM · smoke check" });
  await connections().disconnect(r.connectionId).catch(() => {});
  if (!r.authorizationUrl && r.status !== "active") throw new Error(`no sign-in link: ${JSON.stringify(r).slice(0, 200)}`);
  return `sign-in link ${r.authorizationUrl ? "returned" : "not needed"}; removed again`;
});
if (flags.has("--paid")) await check("model call", async () => { const r = await chatJson({ model: FAST, maxTokens: 30, system: 'JSON: {"ok":true}', prompt: "Say ok." }); return `${JSON.stringify(r.data)} · ${r.credits.toFixed(3)} credits`; });
console.log(bad ? `\n${bad} failed` : "\nsmoke passed");
await db.close().catch(() => {});
process.exit(bad ? 1 : 0);
