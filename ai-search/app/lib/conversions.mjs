// Signups, demos and purchases with the AI assistant that sent them. Two ways in, both with the brand's tracking
// key (trk_…: public, it sits in the snippet; it can add conversions only, never server logs):
//   site snippet  <script src="<app>/t.js" data-k="<token>"></script>: keeps the first AI referrer (chatgpt.com,
//                 perplexity.ai, gemini, claude.ai, copilot, …) or utm_source for 90 days; call
//                 aiv.track("signup" | "demo" | "purchase", { value, ref }) on the thank-you step
//   server        POST /ingest/conv/<token> { kind, referrer?, utm_source?, landing?, value?, ref? } from your
//                 backend, CRM or booking tool (Cal.com / Calendly / HubSpot webhooks)
import { randomBytes } from "node:crypto";
import { pool, q, one } from "./db.mjs";
import { AI_SOURCES } from "./warehouse.mjs";

// referrer or utm_source → the assistant id ('' when not AI).
// The referrer's hostname is matched (so "https://you.com/…" reads as you.com), then utm_source on its own.
export function aiSource(referrer = "", utm = "") {
  let host = String(referrer || "").toLowerCase();
  try { host = new URL(referrer).hostname.toLowerCase(); } catch {}
  host = host.replace(/^www\./, "");
  for (const s of [host, String(utm || "").toLowerCase()]) { if (!s) continue; const hit = AI_SOURCES.find((a) => a.re.test(s)); if (hit) return hit.id; }
  return "";
}

export async function addConversion(brandId, x) {
  const kind = ["signup", "demo", "purchase", "lead", "other"].includes(x.kind) ? x.kind : "other";
  const source = x.source && /^[a-z]{2,20}$/.test(x.source) ? x.source : aiSource(x.referrer, x.utm_source);
  const value = Number.isFinite(Number(x.value)) && x.value !== "" && x.value != null ? Number(x.value) : null;
  const r = await pool.query(`INSERT INTO conversions (brand_id, kind, source, referrer, landing, value, ref) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
    [brandId, kind, source, String(x.referrer || "").slice(0, 300), String(x.landing || "").slice(0, 300), value, x.ref ? String(x.ref).slice(0, 120) : null]);
  return { saved: !!r.rows[0], source };
}

export async function conversionReport(b, { days = 28 } = {}) {
  const d = Math.max(1, Math.min(Number(days) || 28, 365));
  const [bySource, byDay, byLanding, totals] = await Promise.all([
    q(`SELECT source, kind, count(*)::int AS n, coalesce(sum(value),0)::float AS value FROM conversions WHERE brand_id = $1 AND at > now() - ($2 || ' days')::interval GROUP BY 1, 2 ORDER BY 3 DESC`, [b.id, String(d)]),
    q(`SELECT to_char(at::date, 'YYYY-MM-DD') AS day, count(*) FILTER (WHERE source <> '')::int AS ai, count(*)::int AS total FROM conversions WHERE brand_id = $1 AND at > now() - ($2 || ' days')::interval GROUP BY 1 ORDER BY 1`, [b.id, String(d)]),
    q(`SELECT landing, count(*)::int AS n FROM conversions WHERE brand_id = $1 AND source <> '' AND at > now() - ($2 || ' days')::interval GROUP BY 1 ORDER BY 2 DESC LIMIT 50`, [b.id, String(d)]),
    q(`SELECT count(*)::int AS total, count(*) FILTER (WHERE source <> '')::int AS ai, coalesce(sum(value) FILTER (WHERE source <> ''),0)::float AS ai_value FROM conversions WHERE brand_id = $1 AND at > now() - ($2 || ' days')::interval`, [b.id, String(d)]),
  ]);
  return { days: d, totals: totals[0], bySource, byDay, byLanding, connected: !!b.track_token };
}

// The browser snippet. Stores the first AI touch, sends events with sendBeacon.
export function snippet(origin) {
  return `(function(){var s=document.currentScript,k=s&&s.getAttribute("data-k");if(!k)return;var K="aiv_src",now=Date.now();
function get(){try{var v=JSON.parse(localStorage.getItem(K)||"null");return v&&now-v.t<7776e6?v:null}catch(e){return null}}
var r=document.referrer||"",u=new URLSearchParams(location.search).get("utm_source")||"";
if(!get()&&/chatgpt|openai|perplexity|gemini|bard|claude|copilot|you\\.com|meta\\.ai|deepseek|grok/i.test(r+" "+u)){try{localStorage.setItem(K,JSON.stringify({r:r,u:u,l:location.pathname,t:now}))}catch(e){}}
window.aiv={track:function(kind,o){o=o||{};var f=get()||{};var b=JSON.stringify({kind:kind,referrer:f.r||"",utm_source:f.u||"",landing:f.l||location.pathname,value:o.value,ref:o.ref});
var url=${JSON.stringify(origin)}+"/ingest/conv/"+k;if(navigator.sendBeacon){navigator.sendBeacon(url,new Blob([b],{type:"text/plain"}))}else{fetch(url,{method:"POST",body:b,keepalive:true})}}};})();`;
}

export async function trackToken(brandId, rotate = false) {
  const b = await one("SELECT track_token FROM brands WHERE id = $1", [brandId]);
  if (b && b.track_token && !rotate) return b.track_token;
  const t = "trk_" + randomBytes(24).toString("hex");
  await pool.query("UPDATE brands SET track_token = $2 WHERE id = $1", [brandId, t]);
  return t;
}
export const brandByTrack = (token) => (/^trk_[0-9a-f]{48}$/.test(String(token)) ? one("SELECT id FROM brands WHERE track_token = $1", [token]) : null);
