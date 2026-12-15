// Direct HTTP fetches of public sites (robots.txt, sitemaps, raw HTML, bot user agents). Free.
// Every request and every redirect hop must go to a public address: never loopback, private,
// link-local (cloud metadata), carrier-grade NAT, multicast or reserved ranges.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";

export const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function v4Private(ip) {
  const [a, b] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && ip.split(".")[2] === "0") || (a === 198 && (b === 18 || b === 19));
}
export function privateIp(ip) {
  const v = isIP(ip);
  if (v === 4) return v4Private(ip);
  if (v !== 6) return true;
  const x = ip.toLowerCase();
  const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return v4Private(mapped[1]);
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(x)) { const [h, l] = x.slice(7).split(":").map((p) => parseInt(p, 16)); return v4Private(`${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`); }
  return x === "::" || x === "::1" || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || x.startsWith("64:ff9b:") || x.startsWith("100::") || x.startsWith("2001:db8:");
}
export async function assertPublicUrl(url) {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`blocked: ${u.protocol} URL`);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw new Error(`blocked: private host ${host}`);
  if (fakeHttp) return;
  const addrs = isIP(host) ? [host] : (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
  if (!addrs.length || addrs.some(privateIp)) throw new Error(`blocked: ${host} is a private address`);
}

// Tests: fake(url, { ua }) -> { status, headers, body }.
let fakeHttp = null;
export const setFakeHttp = (f) => { fakeHttp = f; };

// One HTTP request to a public address. The address is checked inside the connection's own DNS lookup, so the
// address that was checked is the one connected to (a host cannot answer public for the check and private for the
// connection). The body is read in chunks and the request is cut at maxBytes, so a huge page cannot fill memory.
export function safeRequest(url, { method = "GET", headers = {}, body = null, timeout = 20000, maxBytes = 3_000_000, readBody = () => true } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject(new Error("bad URL")); }
    if (u.protocol !== "http:" && u.protocol !== "https:") return reject(new Error(`blocked: ${u.protocol} URL`));
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) return reject(new Error(`blocked: private host ${host}`));
    if (isIP(host) && privateIp(host)) return reject(new Error(`blocked: ${host} is a private address`));
    const pinned = (hostname, opts, cb) => {
      lookup(hostname, { all: true, verbatim: true }).then((addrs) => {
        if (!addrs.length || addrs.some((a) => privateIp(a.address))) return cb(Object.assign(new Error(`blocked: ${hostname} is a private address`), { code: "EBLOCKED" }));
        if (opts && opts.all) return cb(null, addrs);
        cb(null, addrs[0].address, addrs[0].family);
      }, (e) => cb(e));
    };
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(u, { method, headers: { "accept-encoding": "gzip, deflate, br", ...headers }, lookup: pinned, timeout }, (res) => {
      const hdrs = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(", ") : String(v)]));
      if (!readBody(res.statusCode, hdrs)) { res.resume(); return resolve({ status: res.statusCode, headers: hdrs, body: "" }); }
      const enc = (hdrs["content-encoding"] || "").toLowerCase();
      const stream = /\bbr\b/.test(enc) ? res.pipe(zlib.createBrotliDecompress()) : /gzip/.test(enc) ? res.pipe(zlib.createGunzip()) : /deflate/.test(enc) ? res.pipe(zlib.createInflate()) : res;
      const parts = []; let n = 0, raw = 0, done = false;
      const finish = () => { if (done) return; done = true; resolve({ status: res.statusCode, headers: hdrs, body: Buffer.concat(parts).toString("utf8") }); };
      res.on("data", (c) => { raw += c.length; if (raw > maxBytes * 4) { req.destroy(); finish(); } });
      stream.on("data", (c) => { if (done) return; const left = maxBytes - n; if (left <= 0) return; parts.push(c.length > left ? c.subarray(0, left) : c); n += Math.min(c.length, left); if (n >= maxBytes) { req.destroy(); finish(); } });
      stream.on("end", finish);
      stream.on("error", () => finish());
      res.on("aborted", finish);
    });
    req.on("timeout", () => req.destroy(new Error(`timeout after ${timeout} ms`)));
    req.on("error", (e) => reject(e));
    if (body != null) req.write(body);
    req.end();
  });
}

async function fetchOne(url, { ua = BROWSER_UA, timeout = 20000, maxBytes = 3_000_000 } = {}) {
  await assertPublicUrl(url);
  const t0 = Date.now();
  if (fakeHttp) {
    const r = await fakeHttp(url, { ua });
    const headers = Object.fromEntries(Object.entries(r.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    return { status: r.status ?? 200, headers, body: r.body ?? "", ms: 1 };
  }
  const r = await safeRequest(url, { timeout, maxBytes, headers: { "user-agent": ua, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5" },
    readBody: (status, h) => !(status >= 300 && status < 400) && /html|xml|text|json/.test(h["content-type"] || "text") });
  return { status: r.status, headers: r.headers, body: r.body, ms: Date.now() - t0 };
}

// Follows up to 5 redirects by hand, so every hop passes the guard. hops = the chain.
export async function get(url, opts = {}) {
  let cur = url;
  const hops = [];
  for (let hop = 0; ; hop++) {
    let r;
    try { r = await fetchOne(cur, opts); }
    catch (e) { return { url: cur, status: 0, error: String(e.message).slice(0, 200), headers: {}, body: "", hops }; }
    if (r.status >= 300 && r.status < 400 && r.headers.location && opts.redirect !== "manual" && hop < 5) {
      hops.push({ url: cur, status: r.status });
      try { cur = new URL(r.headers.location, cur).href; }
      catch { return { url: cur, ...r, status: 0, error: `bad redirect location: ${String(r.headers.location).slice(0, 200)}`, hops }; }
      continue;
    }
    return { url: cur, ...r, hops };
  }
}

// ---------- HTML helpers ----------
export const decode = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, " ").trim();
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i")); return m ? decode(m[1] ?? m[2] ?? m[3]) : null; };

// Text a crawler that does not run JavaScript sees.
export function visibleText(html) {
  return decode(String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<template[\s\S]*?<\/template>/gi, " ").replace(/<svg[\s\S]*?<\/svg>/gi, " ").replace(/<[^>]+>/g, " "));
}
export const words = (t) => (String(t).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;

export function pageFacts(html, url = "") {
  const h = String(html || "");
  const metas = [...h.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
  const meta = (k) => { const t = metas.find((x) => (attr(x, "name") || attr(x, "property") || "").toLowerCase() === k); return t ? attr(t, "content") : null; };
  const links = [...h.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  const canon = links.find((l) => /rel\s*=\s*["']?canonical/i.test(l));
  const jsonld = [...h.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const types = new Set();
  const dates = [];
  for (const s of jsonld) {
    try {
      const walk = (o) => { if (!o || typeof o !== "object") return; if (Array.isArray(o)) return o.forEach(walk); if (o["@type"]) [].concat(o["@type"]).forEach((t) => types.add(String(t))); for (const k of ["dateModified", "datePublished"]) if (o[k]) dates.push(String(o[k])); Object.values(o).forEach(walk); };
      walk(JSON.parse(s));
    } catch {}
  }
  for (const k of ["article:modified_time", "article:published_time", "og:updated_time"]) { const v = meta(k); if (v) dates.push(v); }
  const text = visibleText(h);
  const scripts = (h.match(/<script\b/gi) || []).length;
  const title = (h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  return {
    url, title: decode(title || ""), description: meta("description") || meta("og:description") || "",
    canonical: canon ? attr(canon, "href") : null,
    robots: (meta("robots") || "").toLowerCase(),
    words: words(text), text,
    h1: (h.match(/<h1\b/gi) || []).length, h2: (h.match(/<h2\b/gi) || []).length,
    lists: (h.match(/<(ul|ol)\b/gi) || []).length, tables: (h.match(/<table\b/gi) || []).length,
    faq: types.has("FAQPage") || /frequently asked|<h[23][^>]*>\s*faq/i.test(h),
    schema: [...types].slice(0, 20),
    updated: dates.map((d) => new Date(d)).filter((d) => !isNaN(d)).sort((a, b) => b - a)[0]?.toISOString() || null,
    author: meta("author") || (h.match(/"author"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/) || [])[1] || "",
    scripts, spaShell: words(text) < 150 && scripts >= 3 && /<div[^>]+id=["'](root|app|__next|__nuxt|svelte)["'][^>]*>\s*<\/div>/i.test(h),
    outlinks: (h.match(/<a\b[^>]+href=["']https?:/gi) || []).length,
  };
}
