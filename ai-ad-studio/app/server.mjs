// AI Ad Studio: generate a layered, editable static ad (or split a flat ad into layers), edit it in the
// browser, export PNG. The whole app sits behind the Graphed login (no public paths).
import http from "node:http";
import { readFileSync, existsSync, createReadStream, statSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { q, one, migrate } from "./lib/db.mjs";
import * as store from "./lib/storage.mjs";
import { prepImage } from "./lib/image.mjs";
import { runAd, rewriteCopy, removeBackground, IMAGE_MODELS, CUTOUT_CREDITS, SIZES } from "./lib/pipeline.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const MAX_JOBS = Number(process.env.MAX_JOBS || 3);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

await migrate();

// ---------- worker (in the web process) ----------
let running = 0;
async function claim() {
  return one(`UPDATE ads SET status='running', stage='Starting', heartbeat_at=now(), updated_at=now()
    WHERE id = (SELECT id FROM ads WHERE status='queued' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
}
async function tick() {
  while (running < MAX_JOBS) {
    const ad = await claim().catch(() => null);
    if (!ad) return;
    running++;
    work(ad).finally(() => { running--; setTimeout(tick, 50); });
  }
}
async function work(ad) {
  const beat = setInterval(() => q("UPDATE ads SET heartbeat_at=now() WHERE id=$1", [ad.id]).catch(() => {}), 20_000);
  try {
    const progress = async (stage, extra = {}) => {
      await q("UPDATE ads SET stage=$2, credits=COALESCE($3, credits), title=COALESCE($4, title), plan=COALESCE($5, plan), heartbeat_at=now(), updated_at=now() WHERE id=$1",
        [ad.id, stage, extra.credits ?? null, extra.title || null, extra.plan ? JSON.stringify(extra.plan) : null]);
    };
    const r = await runAd(ad, progress);
    await q(`UPDATE ads SET status='done', stage=null, error=null, doc=$2, plan=$3, original_key=$4, credits=$5,
      title=COALESCE($6, title), aspect=$7, updated_at=now() WHERE id=$1`,
      [ad.id, JSON.stringify(r.doc), JSON.stringify(r.plan), r.original_key, r.credits, r.title || null, r.aspect]);
  } catch (e) {
    console.error("ad", ad.id, e);
    await q("UPDATE ads SET status='error', error=$2, updated_at=now() WHERE id=$1", [ad.id, String(e.message || e).slice(0, 500)]).catch(() => {});
  } finally { clearInterval(beat); }
}
// Jobs whose worker stopped (restart, crash) go back in the queue. A live worker beats every 20 s, so a row
// with no beat for 2 minutes belongs to nobody. Checked at boot and every minute; tool calls replay by
// idempotency key and the saved plan is reused, so a resumed ad pays nothing twice.
const requeueStale = () => q("UPDATE ads SET status='queued', stage='Waiting' WHERE status='running' AND (heartbeat_at IS NULL OR heartbeat_at < now() - interval '2 minutes')").catch(() => {});
await requeueStale();
setInterval(requeueStale, 60_000);
setInterval(tick, 2000); tick();

// ---------- http ----------
const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
async function body(req, limit = 25 * 1024 * 1024) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error("too large"), { code: 413 }); chunks.push(c); }
  return Buffer.concat(chunks);
}
const readJson = async (req) => { const b = await body(req, 5 * 1024 * 1024); return b.length ? JSON.parse(b.toString("utf8")) : {}; };

function listRow(a) {
  return { id: a.id, title: a.title, mode: a.mode, status: a.status, stage: a.stage, error: a.error, aspect: a.aspect,
    thumb: a.thumb_key ? "/media/" + a.thumb_key : a.original_key ? "/media/" + a.original_key : null, credits: Math.round(a.credits * 10) / 10,
    created_at: a.created_at, updated_at: a.updated_at };
}

async function route(req, res) {
  const u = new URL(req.url, "http://x");
  const p = u.pathname;
  const m = req.method;

  if (p === "/health") return json(res, 200, { ok: true });

  // images go through the app (same origin, so the editor can export the canvas without CORS taint)
  if (p.startsWith("/media/") && m === "GET") {
    const key = decodeURIComponent(p.slice(7));
    if (!/^(uploads|ads)\/[\w./-]+$/.test(key) || key.includes("..")) return json(res, 400, { error: "bad key" });
    if (!store.isCloud) {
      const f = store.localPath(key); if (!f) return json(res, 404, { error: "not found" });
      res.writeHead(200, { "content-type": store.typeOf(key), "content-length": f.size, "cache-control": "private, max-age=31536000, immutable" });
      return createReadStream(f.path).pipe(res);
    }
    try {
      const buf = await store.getBuffer(key);
      res.writeHead(200, { "content-type": store.typeOf(key), "content-length": buf.length, "cache-control": "private, max-age=31536000, immutable" });
      return res.end(buf);
    } catch { return json(res, 404, { error: "not found" }); }
  }

  if (p === "/api/config" && m === "GET") {
    return json(res, 200, { models: Object.entries(IMAGE_MODELS).map(([id, v]) => ({ id, label: v.label, credits: v.credits })), cutout: CUTOUT_CREDITS, sizes: SIZES });
  }

  // upload one image (raw body). Re-encoded + capped at 2048 px; returns its key and size.
  if (p === "/api/upload" && m === "POST") {
    const buf = await body(req);
    let img;
    try { img = await prepImage(buf); } catch { return json(res, 400, { error: "Not an image" }); }
    const key = `uploads/${randomUUID()}.${img.ext}`;
    await store.putBuffer(key, img.buf);
    return json(res, 200, { key, url: "/media/" + key, w: img.w, h: img.h });
  }

  if (p === "/api/ads" && m === "GET") {
    const rows = await q("SELECT id,title,mode,status,stage,error,aspect,thumb_key,original_key,credits,created_at,updated_at FROM ads ORDER BY id DESC LIMIT 200");
    return json(res, 200, { ads: rows.map(listRow) });
  }

  if (p === "/api/ads" && m === "POST") {
    const b = await readJson(req);
    const mode = ["generate", "split", "blank"].includes(b.mode) ? b.mode : "generate";
    const aspect = SIZES[b.aspect] ? b.aspect : "1:1";
    const model = IMAGE_MODELS[b.model] ? b.model : "nano-banana-2";
    const refs = (Array.isArray(b.refs) ? b.refs : []).filter((k) => /^uploads\/[\w.-]+$/.test(k)).slice(0, 6);
    if (mode === "generate" && !String(b.prompt || "").trim() && !refs.length) return json(res, 400, { error: "Describe the ad or add a reference image" });
    if (mode === "split" && !/^uploads\/[\w.-]+$/.test(b.source || "")) return json(res, 400, { error: "Upload the flat ad first" });
    if (mode === "blank") {
      const [W, H] = SIZES[aspect];
      const doc = { v: 1, w: W, h: H, aspect, bg: "#111111", layers: [] };
      const r = await one("INSERT INTO ads (title, mode, aspect, status, doc) VALUES ($1,'blank',$2,'done',$3) RETURNING *", [b.title || "Blank ad", aspect, JSON.stringify(doc)]);
      return json(res, 200, { ad: listRow(r) });
    }
    const title = mode === "split" ? "Split ad" : (String(b.prompt || "").trim().slice(0, 60) || "New ad");
    const r = await one(`INSERT INTO ads (title, mode, prompt, refs, source_key, aspect, model, status, stage)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'queued','Waiting') RETURNING *`,
      [title, mode, String(b.prompt || "").slice(0, 2000), JSON.stringify(refs), mode === "split" ? b.source : null, aspect, model]);
    setTimeout(tick, 10);
    return json(res, 200, { ad: listRow(r) });
  }

  let mm;
  if ((mm = p.match(/^\/api\/ads\/(\d+)$/))) {
    const id = Number(mm[1]);
    if (m === "GET") {
      const a = await one("SELECT * FROM ads WHERE id=$1", [id]);
      if (!a) return json(res, 404, { error: "not found" });
      return json(res, 200, { ad: { ...listRow(a), prompt: a.prompt, refs: a.refs, model: a.model, doc: a.doc, plan: a.plan, warning: (a.plan && a.plan.split_warning) || null,
        original: a.original_key ? "/media/" + a.original_key : null } });
    }
    if (m === "PUT") {
      const b = await readJson(req);
      if (b.doc && (typeof b.doc !== "object" || !Array.isArray(b.doc.layers))) return json(res, 400, { error: "bad doc" });
      const a = await one("UPDATE ads SET doc=COALESCE($2, doc), title=COALESCE($3, title), aspect=COALESCE($4, aspect), updated_at=now() WHERE id=$1 RETURNING id, updated_at",
        [id, b.doc ? JSON.stringify(b.doc) : null, b.title ? String(b.title).slice(0, 120) : null, b.doc && SIZES[b.doc.aspect] ? b.doc.aspect : null]);
      return a ? json(res, 200, { ok: true, updated_at: a.updated_at }) : json(res, 404, { error: "not found" });
    }
    if (m === "DELETE") { await q("DELETE FROM ads WHERE id=$1", [id]); return json(res, 200, { ok: true }); }
  }

  if ((mm = p.match(/^\/api\/ads\/(\d+)\/thumb$/)) && m === "POST") {
    const buf = await body(req, 4 * 1024 * 1024);
    const small = await sharp(buf).resize(480, 480, { fit: "inside" }).jpeg({ quality: 80 }).toBuffer();
    const key = `ads/${mm[1]}/thumb-${Date.now()}.jpg`;
    await store.putBuffer(key, small, "image/jpeg");
    const [old] = await q("SELECT thumb_key FROM ads WHERE id=$1", [Number(mm[1])]);
    await q("UPDATE ads SET thumb_key=$2 WHERE id=$1", [Number(mm[1]), key]);
    if (old && old.thumb_key && old.thumb_key !== key && /^ads\/\d+\/thumb-\d+\.jpg$/.test(old.thumb_key)) store.del(old.thumb_key).catch(() => {});
    return json(res, 200, { thumb: "/media/" + key });
  }

  if ((mm = p.match(/^\/api\/ads\/(\d+)\/retry$/)) && m === "POST") {
    await q("UPDATE ads SET status='queued', stage='Waiting', error=null WHERE id=$1 AND status='error'", [Number(mm[1])]);
    setTimeout(tick, 10);
    return json(res, 200, { ok: true });
  }

  if ((mm = p.match(/^\/api\/ads\/(\d+)\/rewrite$/)) && m === "POST") {
    const b = await readJson(req);
    const a = await one("SELECT prompt FROM ads WHERE id=$1", [Number(mm[1])]);
    const r = await rewriteCopy(b.layer || {}, a ? a.prompt : "");
    await q("UPDATE ads SET credits=credits+$2 WHERE id=$1", [Number(mm[1]), r.credits]);
    return json(res, 200, r);
  }

  if (p === "/api/cutout" && m === "POST") {
    const b = await readJson(req);
    if (!/^(uploads|ads)\/[\w./-]+$/.test(b.key || "") || b.key.includes("..")) return json(res, 400, { error: "bad key" });
    const r = await removeBackground(b.key);
    if (b.ad) await q("UPDATE ads SET credits=credits+$2 WHERE id=$1", [Number(b.ad), r.credits]);
    return json(res, 200, { ...r, url: "/media/" + r.key });
  }

  // static
  if (m === "GET") {
    const file = p === "/" ? "index.html" : p.slice(1);
    const full = join(ROOT, "public", file);
    if (!file.includes("..") && existsSync(full) && statSync(full).isFile()) {
      res.writeHead(200, { "content-type": TYPES[extname(full)] || "application/octet-stream", "cache-control": "no-cache" });
      return res.end(readFileSync(full));
    }
  }
  json(res, 404, { error: "not found" });
}

http.createServer((req, res) => {
  route(req, res).catch((e) => { console.error(e); if (!res.headersSent) json(res, e.code === 413 ? 413 : 500, { error: String(e.message || e) }); });
}).listen(PORT, () => console.log("AI Ad Studio on :" + PORT));
