// AI CRM: web UI + JSON API + MCP + the job worker, one process.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import * as db from "./lib/db.mjs";
import { act, toCsv } from "./lib/actions.mjs";
import { mcp, rest } from "./lib/mcp.mjs";
import { member as memberFor } from "./lib/connect.mjs";
import { personForEmail } from "./lib/records.mjs";
import { startWorker } from "./lib/runner.mjs";
import { low, clip } from "./lib/util.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".ico": "image/x-icon" };

// Text answers over 1.5 KB go gzipped when the browser accepts it (a records list is 5-10x smaller that way).
const send = (res, status, body, headers = {}) => {
  let buf = body == null ? "" : Buffer.isBuffer(body) || typeof body === "string" ? body : JSON.stringify(body);
  const type = headers["content-type"] || (typeof body === "object" && !Buffer.isBuffer(body) ? "application/json; charset=utf-8" : "text/plain; charset=utf-8");
  const h = { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers };
  if (/json|text|javascript|css|svg/.test(type) && Buffer.byteLength(buf) > 1500 && /\bgzip\b/.test(res.req?.headers["accept-encoding"] || "")) { buf = gzipSync(buf, { level: 6 }); h["content-encoding"] = "gzip"; h.vary = "accept-encoding"; }
  res.writeHead(status, h);
  res.end(buf);
};
// Static files: read once, tagged by content, so a reload asks "changed?" and gets a 304 instead of the file.
const FILES = new Map();
function staticFile(full) {
  const st = fs.statSync(full), hit = FILES.get(full);
  if (hit && hit.mtime === st.mtimeMs) return hit;
  const data = fs.readFileSync(full), f = { data, mtime: st.mtimeMs, etag: `"${createHash("sha1").update(data).digest("base64url").slice(0, 16)}"` };
  FILES.set(full, f); return f;
}
async function readJson(req, max = 2_000_000) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) throw Object.assign(new Error("Body too large"), { code: 413 }); chunks.push(c); }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try { return JSON.parse(text); } catch { if ((req.headers["content-type"] || "").includes("form")) return Object.fromEntries(new URLSearchParams(text)); throw Object.assign(new Error("Body must be JSON"), { code: 400 }); }
}
// The Graphed gateway signs people in and passes who they are. Local runs have no header: one local person.
const who = (req) => low(req.headers["x-graphed-user-email"] || req.headers["x-auth-request-email"] || req.headers["x-forwarded-email"] || "");
const sameOrigin = (req) => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === (req.headers["x-forwarded-host"] || req.headers.host); } catch { return false; } };

// A public lead webhook: POST /in/<token> { email, name, company, message, ... } → a new lead on the timeline.
async function inbound(req, res, token) {
  const s = await db.settings();
  if (!s.inbound_token || token !== s.inbound_token) return send(res, 404, { error: "Not found" });
  const b = await readJson(req, 100_000);
  const email = low(b.email || b.Email || b.work_email || "");
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email)) return send(res, 400, { error: "email is needed" });
  // An address on the Never read list: nothing is stored. The form gets the same answer, so it does not show the list.
  let p;
  try { p = await personForEmail(email, { name: clip(b.name || [b.first_name, b.last_name].filter(Boolean).join(" "), 120) }); }
  catch (e) { if (e.private) return send(res, 200, { ok: true }); throw e; }
  const extra = Object.entries(b).filter(([k]) => !["email", "name", "message", "first_name", "last_name"].includes(k)).map(([k, v]) => `${k}: ${clip(typeof v === "object" ? JSON.stringify(v) : v, 500)}`).join("\n");
  await db.insert("activities", { kind: "form", ext_id: `form:${randomBytes(8).toString("hex")}`, company_id: p.company_id, person_id: p.id, at: new Date(), direction: "in", subject: clip(b.subject || "Website form", 200), body: clip(`${b.message || ""}\n${extra}`.trim(), 8000), participants: [{ email, name: p.name }], meta: { source: "webhook" } });
  send(res, 200, { ok: true });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (p === "/health") return send(res, 200, { ok: true });
    if (p === "/mcp") {
      if (req.method !== "POST") return send(res, 405, { error: "POST JSON-RPC here" }, { allow: "POST" });
      const r = await mcp(req, await readJson(req));
      return send(res, r.status, r.json, r.headers || {});
    }
    if (p === "/v1" || p.startsWith("/v1/")) {
      const name = p.slice(4).replace(/\/$/, "");
      if (name === "export.csv") { const r = await rest(req, "export", { type: url.searchParams.get("type") || "deals" }); return r.status === 200 ? send(res, 200, toCsv(r.json), { "content-type": "text/csv; charset=utf-8" }) : send(res, r.status, r.json); }
      const args = req.method === "POST" ? await readJson(req) : Object.fromEntries(url.searchParams);
      const r = await rest(req, name, args);
      return send(res, r.status, r.json);
    }
    if (p.startsWith("/in/")) return req.method === "POST" ? await inbound(req, res, p.slice(4)) : send(res, 405, { error: "POST only" });

    // ---- everything below is behind the Graphed login ----
    if (p.startsWith("/api/")) {
      const me = await memberFor(who(req));
      const ctx = { by: me.email, member: me, token: null };
      if (p === "/api/boot") { const [status, brief, schema] = await Promise.all([act("status", {}, ctx), act("get_brief", {}, ctx), act("describe_schema", {}, ctx)]); return send(res, 200, { me: { id: me.id, email: me.email, name: me.name, role: me.role }, status, brief, stages: schema.stages }); }
      if (p === "/api/export.csv") { const type = url.searchParams.get("type") || "deals"; return send(res, 200, toCsv(await act("export", { type }, ctx)), { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${type}.csv"` }); }
      if (p.startsWith("/api/a/")) {
        if (req.method !== "POST") return send(res, 405, { error: "POST only" });
        if (!sameOrigin(req)) return send(res, 403, { error: "Cross-site request refused" });
        return send(res, 200, (await act(p.slice(7), await readJson(req), ctx)) ?? { ok: true });
      }
      return send(res, 404, { error: "Not found" });
    }
    const file = p === "/" ? "/index.html" : p;
    const full = path.join(PUBLIC, path.normalize(file));
    if (full.startsWith(PUBLIC) && fs.existsSync(full) && fs.statSync(full).isFile()) {
      const ext = path.extname(full), f = staticFile(full);
      const h = { "content-type": TYPES[ext] || "application/octet-stream", "cache-control": [".woff2", ".png", ".ico"].includes(ext) ? "public, max-age=604800" : "no-cache", etag: f.etag };
      if (req.headers["if-none-match"] === f.etag) { res.writeHead(304, { etag: f.etag, "cache-control": h["cache-control"] }); return res.end(); }
      return send(res, 200, f.data, h);
    }
    send(res, 404, { error: "Not found" });
  } catch (e) {
    const code = Number(e.code) >= 400 && Number(e.code) < 600 ? Number(e.code) : 500;
    if (code === 500) console.error(req.method, p, e);
    send(res, code, { error: String(e.message || e) });
  }
});

const port = Number(process.env.PORT) || 3000;
await db.open();
if (process.env.CRM_WORKER !== "off") startWorker();
server.listen(port, () => console.log(`AI CRM on :${port}`));
db.keepWarm().catch((e) => console.error("keepWarm:", e.message));
export { server };
