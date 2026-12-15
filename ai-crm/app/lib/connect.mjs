// Graphed connections: each rep signs in to mail, calendar and meeting notes on graphed.com; the app keeps
// only the connection id. No OAuth tokens are stored here. The old CRM for the import is one more connection.
import * as db from "./db.mjs";
import { connections, connTool } from "./tools.mjs";
import { low, fail, pickKey, domainOf, FREE_MAIL } from "./util.mjs";

// What this version can read. The old-CRM list is not here: it comes from the catalog at run time.
export const APPS = {
  gmail: { kind: "mail", label: "Gmail" },
  googlecalendar: { kind: "calendar", label: "Google Calendar" },
  granola_mcp: { kind: "notes", label: "Granola" },
  fireflies: { kind: "notes", label: "Fireflies" },
  fathom: { kind: "notes", label: "Fathom" },
};
export const KIND_LABEL = { mail: "Mail", calendar: "Calendar", notes: "Meeting notes", crm: "Old CRM" };

export async function member(email, name = "") {
  const e = low(email) || "you@local"; // no login header (local run): one person
  const r = await db.one(`INSERT INTO members (email, name, role, last_seen) VALUES (?, ?, CASE WHEN (SELECT COUNT(*) FROM members) = 0 THEN 'admin' ELSE 'member' END, now())
    ON CONFLICT (email) DO UPDATE SET last_seen = now() RETURNING *`, e, name || e.split("@")[0]);
  return r;
}
// Who is "us": mail between only these people is internal and is not read.
// A business domain makes everybody on it one of us. A shared mail provider (gmail.com and the like) never
// does: a rep who connects a personal mailbox is one of us by that exact address only, so a buyer on the same
// provider is still a buyer.
export async function internal() {
  const s = await db.settings();
  const rows = await db.all(`SELECT email FROM members UNION SELECT account_email FROM connections WHERE account_email IS NOT NULL`);
  const emails = new Set(rows.map((r) => low(r.email)).filter((e) => e.includes("@")));
  const domains = new Set([...emails].map(domainOf).filter((d) => d && !FREE_MAIL.has(d)));
  const own = low(s.company.domain);
  if (own && !FREE_MAIL.has(own)) domains.add(own);
  return { emails, domains };
}
export const internalDomains = async () => (await internal()).domains;
export async function ours() {
  const { emails, domains } = await internal();
  return (email) => { const e = low(email); return emails.has(e) || domains.has(domainOf(e)); };
}

// Start a sign-in. Returns { url } to open, or { active: true } when no sign-in is needed.
export async function start({ member_id, toolkit, kind, scheme, credentials, name }) {
  const k = kind || APPS[toolkit]?.kind;
  if (!k) throw fail(400, `This version cannot read ${toolkit} yet.`);
  const m = await db.byId("members", member_id);
  const r = await connections().start({ slug: toolkit, name: name || `AI CRM · ${m?.email || "team"} · ${toolkit}`, ...(scheme ? { scheme } : {}), ...(credentials ? { credentials } : {}) });
  const row = { member_id, kind: k, toolkit, conn_id: r.connectionId, attempt_id: r.attemptId || null, auth_url: r.authorizationUrl || null, name: APPS[toolkit]?.label || toolkit, status: r.status === "active" ? "active" : "pending", made_here: true };
  const had = await db.one(`SELECT id FROM connections WHERE conn_id = ?`, r.connectionId);
  const id = had ? (await db.update("connections", had.id, row), had.id) : await db.insert("connections", row);
  if (row.status === "active") await whoIs(id);
  return { id, url: r.authorizationUrl || null, active: row.status === "active" };
}
// Use a connection that already exists on the Graphed account (made in the CLI or another app).
export async function adopt({ member_id, conn_id, kind }) {
  const c = await connections().get(conn_id);
  const k = kind || APPS[c.toolkit]?.kind || "crm";
  const had = await db.one(`SELECT id FROM connections WHERE conn_id = ?`, conn_id);
  const row = { member_id, kind: k, toolkit: c.toolkit, conn_id, name: c.name || c.toolkit, status: low(c.status) === "active" ? "active" : "pending", made_here: false };
  const id = had ? (await db.update("connections", had.id, row), had.id) : await db.insert("connections", row);
  if (row.status === "active") await whoIs(id);
  return db.byId("connections", id);
}
// Ask Graphed for the state of every pending sign-in.
export async function refresh() {
  for (const c of await db.all(`SELECT * FROM connections WHERE status = 'pending'`)) {
    try {
      const st = low((await connections().get(c.conn_id)).status);
      if (st === "active") { await db.update("connections", c.id, { status: "active", auth_url: null }); await whoIs(c.id); }
      else if (["failed", "expired", "disconnected", "revoked"].includes(st)) await db.update("connections", c.id, { status: st });
    } catch (e) { await db.update("connections", c.id, { last_error: String(e.message).slice(0, 300) }); }
  }
  return list();
}
// The mailbox behind a mail connection (so we know which side of a thread is "us").
async function whoIs(id) {
  const c = await db.byId("connections", id);
  if (c.toolkit !== "gmail" || c.account_email) return;
  try {
    const p = await connTool("gmail:GMAIL_GET_PROFILE", { user_id: "me" }, c.conn_id);
    const email = low(pickKey(p, ["emailAddress", "email_address", "email"]) || "");
    if (email.includes("@")) await db.update("connections", id, { account_email: email });
  } catch (e) { await db.update("connections", id, { last_error: String(e.message).slice(0, 300) }); }
}
export const list = () => db.all(`SELECT c.id, c.kind, c.toolkit, c.name, c.status, c.account_email, c.auth_url, c.last_sync, c.last_error, c.created_at, c.member_id, m.email AS member_email
  FROM connections c LEFT JOIN members m ON m.id = c.member_id ORDER BY c.id`);
// Remove a connection from the CRM. What it already read stays. A sign-in this app started is also signed out
// on Graphed; one borrowed from the account (made in the CLI or another app) stays there for its other users.
// A connection saved before made_here existed counts as ours only if Graphed has it under this app's name.
export async function remove(id, { revoke = true } = {}) {
  const c = await db.byId("connections", id);
  if (!c) return { ok: true, gone: true }; // a second click, or another tab removed it first
  // ours: true = made here, false = made elsewhere, null = could not be checked (Graphed did not answer).
  let ours = c.made_here, note = "";
  if (revoke && c.conn_id && ours == null) ours = await connections().get(c.conn_id).then((g) => /^AI CRM · /.test(g?.name || ""), () => null);
  await db.run(`DELETE FROM connections WHERE id = ?`, id);
  if (revoke && c.conn_id && ours) {
    try { await connections().disconnect(c.conn_id); }
    catch (e) { note = `Removed here, but Graphed did not confirm the sign-out (${String(e.message).slice(0, 160)}). Check your Graphed account if it still shows there.`; }
  } else if (revoke && c.conn_id && ours === null) note = "Removed here. Graphed did not answer, so it could not be checked whether this app made it, and it was not signed out there. Check your Graphed account if it still shows there.";
  else if (c.conn_id) note = "Removed here. It stays on your Graphed account, because it was made outside this app.";
  return { ok: true, signed_out: !!(revoke && c.conn_id && ours && !note), note };
}
// CRMs in the Graphed catalog, for the import page. Nothing here names a vendor: the list is whatever the catalog holds.
export async function crmCatalog() {
  const out = [];
  let cursor;
  for (let i = 0; i < 3; i++) {
    const r = await connections().catalog({ query: "crm", limit: 100, ...(cursor ? { cursor } : {}) });
    out.push(...(r.toolkits || []));
    cursor = r.nextCursor;
    if (!cursor) break;
  }
  return out.filter((t) => /\bcrm\b|customer relationship|sales pipeline/i.test(`${t.name} ${t.description}`) && t.toolCount >= 10 && !/_mcp$/.test(t.slug))
    .map((t) => ({ slug: t.slug, name: t.name, tools: t.toolCount, managed: t.managedAuth, logo: t.logo,
      schemes: (t.authSchemes || []).map((a) => ({ scheme: a.scheme, browser: a.browser, fields: a.fields })) }))
    .sort((a, b) => b.tools - a.tools);
}
// Connections on the Graphed account that this app does not use yet.
export async function accountConnections() {
  const mine = new Set((await db.all(`SELECT conn_id FROM connections`)).map((r) => r.conn_id));
  const r = await connections().list();
  return (r.connections || []).filter((c) => low(c.status) === "active" && !mine.has(c.id)).map((c) => ({ conn_id: c.id, toolkit: c.toolkit, name: c.name, readable: !!APPS[c.toolkit] }));
}
