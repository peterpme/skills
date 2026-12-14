// @ts-nocheck
// Landing pages: where competitor ads send traffic, and what those pages look like.
//   sync    ads.link_url → normalized URL → one landing_pages row per (brand, URL), ads linked
//   process queued pages 4 at a time: one Apify full-page screenshot run per page and a
//           serper scrape for the text, then Gemini reads screenshot + text + the ads that
//           point there → page type, hero, CTA, offer, form, proof, sections, message match, score
//   report  Sonnet writes market takeaways across every analyzed page (lp_reports)
// Every vendor call is a Graphed Tool or the Graphed OpenRouter proxy.
import { q, one, pool } from "./db/sql";
import { get, put, urlFor } from "./storage";
import { tool, llm, visionModel, writerModel, usageCredits, lanes } from "./tools";
import { parseJson } from "./analyze";

export const PAGE_TYPES = ["homepage", "product page", "feature page", "solution page", "dedicated landing page", "pricing page",
  "demo request", "free trial signup", "webinar or event", "gated content", "blog or article", "comparison page", "app store", "careers page", "broken or 404", "other"];
export const SECTION_TYPES = ["hero", "logos", "features", "benefits", "how it works", "product demo", "testimonials", "case study", "stats",
  "integrations", "pricing", "comparison", "faq", "form", "cta", "team", "content", "footer", "other"];

// Graphed credits. Serper scrape is a listed rate; the Apify screenshot actor bills compute, so
// SHOT_RATE is an estimate per page.
export const SCRAPE_RATE = 0.115;
export const SHOT_RATE = 0.5;

// ───────────── URL normalization ─────────────

const TRACKING = /^(utm_\w+|nb_\w+|nbt|trk|trkCampaign|gclid|gbraid|wbraid|fbclid|msclkid|li_fat_id|hsa_\w+|_hs\w+|mc_cid|mc_eid|ref|ref_src|campaign_id|ad_id|adset_id|adgroupid|campaignid|creative|keyword|matchtype|network|device|placement|utm|s_kwcid|ttclid|twclid|rdt_cid|epik|cid|irclickid|_ga|_gl)$/i;
const SKIP_HOSTS = /(^|\.)(facebook\.com|fb\.me|instagram\.com|linkedin\.com|lnkd\.in|google\.com|youtube\.com|youtu\.be|apps\.apple\.com|play\.google\.com|bit\.ly)$/i;

// Ad link → page URL without tracking keys, or null when the link is not a web page we can
// analyze. Scheme, host (www. included) and port stay as the ad has them: this URL is also the
// one we screenshot and scrape, and some sites answer only on www. or on http.
export function normalizeUrl(raw) {
  let s = String(raw || "").trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) {
    if (!/^[\w.-]+\.[a-z]{2,}(\/|$|\?)/i.test(s)) return null;
    s = `https://${s}`;
  }
  let u;
  try { u = new URL(s); } catch { return null; }
  // Facebook outbound wrapper: l.facebook.com/l.php?u=<real url>
  if (/(^|\.)facebook\.com$/i.test(u.hostname) && u.searchParams.get("u")) return normalizeUrl(u.searchParams.get("u"));
  if (!/^https?:$/i.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  if (SKIP_HOSTS.test(host.replace(/^www\./, ""))) return null;
  // Tracking keys, and any value that is still an unfilled ad-platform macro like {{ad.id}}.
  const params = [...u.searchParams.entries()].filter(([k, v]) => !TRACKING.test(k) && !/\{\{.*\}\}|\{[\w.]+\}/.test(v)).sort(([a], [b]) => a.localeCompare(b));
  const path = u.pathname.replace(/\/+$/, "") || "/";
  const qs = params.length ? `?${new URLSearchParams(params)}` : "";
  return `${u.protocol.toLowerCase()}//${host}${u.port ? `:${u.port}` : ""}${path}${qs}`;
}

export const pageDomain = (url) => new URL(url).hostname;

// ───────────── sync: ads → pages ─────────────

// Link every ad with a usable link_url to its landing page row (new rows start queued).
// Cheap (DB only), so the worker runs it every minute. Returns new page count.
export async function syncPages({ log = () => {} } = {}) {
  // Pages saved under an older normalization: rename, or fold into the page they duplicate.
  for (const p of await q("SELECT id, brand_id, url FROM landing_pages ORDER BY id")) {
    const url = normalizeUrl(p.url);
    if (!url || url === p.url) continue;
    const keep = await one("SELECT id FROM landing_pages WHERE brand_id = $1 AND url = $2", [p.brand_id, url]);
    if (keep) {
      await pool.query("UPDATE ads SET landing_page_id = $2 WHERE landing_page_id = $1", [p.id, keep.id]);
      await pool.query("DELETE FROM landing_pages WHERE id = $1", [p.id]);
      log(`landing page ${p.id} merged into ${keep.id}`);
    } else {
      const u = new URL(url);
      await pool.query("UPDATE landing_pages SET url = $2, path = $3 WHERE id = $1", [p.id, url, `${u.pathname}${u.search}`]);
    }
  }
  const ads = await q("SELECT id, brand_id, link_url, landing_page_id FROM ads WHERE link_url IS NOT NULL AND link_url <> ''");
  const known = new Map((await q("SELECT id, brand_id, url FROM landing_pages")).map((p) => [`${p.brand_id}|${p.url}`, p.id]));
  let created = 0;
  for (const a of ads) {
    const url = normalizeUrl(a.link_url);
    if (!url) continue;
    const k = `${a.brand_id}|${url}`;
    let id = known.get(k);
    if (!id) {
      const u = new URL(url);
      const row = await one(
        `INSERT INTO landing_pages (brand_id, url, domain, path) VALUES ($1, $2, $3, $4)
         ON CONFLICT (brand_id, url) DO UPDATE SET url = EXCLUDED.url RETURNING id`,
        [a.brand_id, url, u.hostname, `${u.pathname}${u.search}`]);
      id = row.id; known.set(k, id); created++;
    }
    if (a.landing_page_id !== id) await pool.query("UPDATE ads SET landing_page_id = $2 WHERE id = $1", [a.id, id]);
  }
  if (created) log(`landing pages: ${created} new`);
  return created;
}

// ───────────── fetch: screenshot + text ─────────────

// PNG width/height from the IHDR chunk.
export function pngSize(buf) {
  if (!buf || buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// One Apify run per page (about 2 minutes each, several in parallel), so each card fills in as
// soon as its own page is done. Returns null when the actor fails; the page is then analyzed
// from its text alone.
async function screenshot(p, log) {
  try {
    const res = await tool("apify:apify~screenshot-url", {
      urls: [{ url: p.url }],
      waitUntil: "networkidle2", delay: 1500, viewportWidth: 1280,
      scrollToBottom: true, delayAfterScrolling: 2000, format: "png",
    }, `lp-shot-${p.id}-${Date.now()}`, { retries: 1, timeoutSeconds: 420 });
    const it = (Array.isArray(res) ? res : res?.items || [])[0];
    if (!it?.screenshotUrl) throw new Error("actor returned no screenshot");
    for (let i = 0; ; i++) { // the actor's key-value store answers 502 now and then
      const r = await fetch(it.screenshotUrl, { signal: AbortSignal.timeout(90_000) }).catch((e) => ({ ok: false, status: e.message }));
      if (r.ok) return { buf: Buffer.from(await r.arrayBuffer()), finalUrl: it.url || p.url };
      if (i >= 3) throw new Error(`download ${r.status}`);
      await new Promise((res) => setTimeout(res, 3000 * (i + 1)));
    }
  } catch (e) {
    log(`landing page ${p.id} screenshot failed: ${String(e.message || e).slice(0, 200)}`);
    return null;
  }
}

async function scrape(url) {
  const r = await tool("serper:scrape", { url, includeMarkdown: true }, `lp-scrape-${url}`.slice(0, 180));
  const meta = typeof r?.metadata === "object" ? r.metadata : {};
  return { markdown: String(r?.markdown || r?.text || "").slice(0, 40_000), title: meta.title || meta["og:title"] || null };
}

// ───────────── analysis ─────────────

const PROMPT = `You are a conversion-rate expert studying a competitor's landing page for a marketing team.
You get a full-page screenshot (top to bottom; the first ~800px is what a visitor sees before scrolling),
the page text, and the ads that send traffic to this page.
Return ONE JSON object, no prose, with exactly these keys:
{
  "page_type": one of ${JSON.stringify(PAGE_TYPES)},
  "headline": "the main H1 / hero headline, verbatim",
  "subheadline": "the line under it, verbatim, or null",
  "value_prop": "what the page promises, in one plain sentence",
  "target_audience": "who the page is written for",
  "above_the_fold": "what a visitor sees before scrolling: layout, visual, buttons",
  "primary_cta": "the main button text, verbatim",
  "primary_cta_goal": one of ["signup", "free trial", "demo", "contact sales", "buy", "download", "register", "watch", "learn more", "other"],
  "secondary_cta": "second button text or null",
  "cta_count": number of CTA buttons on the whole page,
  "offer": "the concrete offer (free trial length, free plan, discount, free guide, demo) or null",
  "pricing_shown": true | false,
  "form": {"present": true | false, "fields": ["field labels"], "where": "hero | middle | bottom | separate step | none"},
  "social_proof": {"logos": ["customer or press logos named"], "testimonials": number, "stats": ["numbers claimed, e.g. '10,000+ teams'"], "ratings": "G2 / Capterra / app store rating text or null", "case_studies": number},
  "sections": [{"type": one of ${JSON.stringify(SECTION_TYPES)}, "title": "section heading or short label", "summary": "what it says or shows, one line"}],
  "visual_style": "colors, light/dark, product UI screenshots vs illustrations vs photos vs video",
  "media": ["product screenshots" | "product video" | "illustrations" | "photos of people" | "animations" | "icons"],
  "tone": "a few words",
  "length": "short | medium | long",
  "key_claims": ["3-6 claims the page makes"],
  "objections_handled": ["objections it answers (price, security, setup time, switching…)"],
  "message_match": {"score": 0-100, "notes": "does the page continue the ads' promise and words? Name gaps."},
  "scores": {"clarity": 0-10, "offer": 0-10, "proof": 0-10, "cta": 0-10, "friction": 0-10},
  "score": 0-100 overall conversion readiness,
  "strengths": ["3 specific things that work"],
  "weaknesses": ["3 specific things that hurt conversion"],
  "steal": ["2-3 specific ideas worth copying or beating on our own landing pages"],
  "summary": "two sentences: what this page is and how it sells"
}
"friction" is 10 when the page is effortless to act on and 0 when it is hard.
If the page is an error, 404, "page not found", blank, or does not load, use page_type "broken or 404", score 0, and say so in the summary.
Base every field on what you can see or read. Use null or [] when something is not there.`;

const adsText = (ads) => ads.length ? ads.map((a, i) => `${i + 1}. [${a.platform}${a.is_active ? ", active" : ""}${a.days_running ? `, ${a.days_running}d` : ""}] `
  + [a.headline && `headline "${a.headline}"`, a.hook && `hook "${a.hook}"`, a.angle && `angle: ${a.angle}`, a.offer && `offer: ${a.offer}`,
    a.cta && `button: ${a.cta}`, !a.hook && a.body && `copy: ${String(a.body).slice(0, 220)}`].filter(Boolean).join(" · ")).join("\n") : "(none recorded)";

const str = (v) => (v == null || v === "" ? null : typeof v === "string" ? v : JSON.stringify(v));
const int = (v, max = 100) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : null; };
const pick = (v, list) => { const s = String(v || "").toLowerCase().trim(); return list.includes(s) ? s : s ? "other" : null; };

export async function analyzePage(page, { png, markdown, ads }) {
  const parts = [];
  const size = pngSize(png);
  if (png && png.length <= 14 * 1024 * 1024) parts.push({ type: "image_url", image_url: { url: `data:image/png;base64,${png.toString("base64")}` } });
  const text = `${PROMPT}

Page URL: ${page.final_url || page.url}
${size ? `Screenshot: ${size.width}x${size.height}px (about ${Math.max(1, Math.round(size.height / 800))} screens tall)` : "No screenshot could be taken; judge from the text."}

Ads that send traffic here:
${adsText(ads)}

Page text:
${(markdown || "(no text could be read)").slice(0, 24_000)}`;
  const res = await llm().chat.completions.create({
    model: visionModel(), temperature: 0.2, response_format: { type: "json_object" },
    messages: [{ role: "user", content: [...parts, { type: "text", text }] }],
  });
  return { j: parseJson(res.choices?.[0]?.message?.content), credits: usageCredits(res.usage) };
}

async function savePage(id, j, extra) {
  j.page_type = pick(j.page_type, PAGE_TYPES);
  for (const s of j.sections || []) s.type = pick(s.type, SECTION_TYPES);
  await pool.query(
    `UPDATE landing_pages SET status = 'done', error = NULL, analysis = $2, page_type = $3, headline = $4, subheadline = $5,
       primary_cta = $6, offer = $7, has_form = $8, length = $9, score = $10, message_match = $11, summary = $12,
       final_url = coalesce($13, final_url), title = coalesce($14, title), screenshot_key = coalesce($15, screenshot_key),
       shot_width = coalesce($16, shot_width), shot_height = coalesce($17, shot_height), markdown = coalesce($18, markdown),
       analyzed_at = now(), credits = credits + $19
     WHERE id = $1`,
    [id, JSON.stringify(j), j.page_type, str(j.headline), str(j.subheadline), str(j.primary_cta),
      j.offer && !/^(none|null|n\/a)$/i.test(j.offer) ? str(j.offer) : null, j.form ? !!j.form.present : null,
      ["short", "medium", "long"].includes(j.length) ? j.length : null, int(j.score), int(j.message_match?.score), str(j.summary),
      extra.finalUrl, extra.title, extra.key, extra.width, extra.height, extra.markdown, extra.credits]);
}

const pageAds = (id) => q(
  `SELECT platform, is_active, days_running, headline, hook, angle, offer, cta, body FROM ads
   WHERE landing_page_id = $1 ORDER BY is_active DESC, days_running DESC NULLS LAST LIMIT 8`, [id]);

// Claim one queued page (or a stale running one: its worker stopped heartbeating).
async function claim() {
  return one(
    `UPDATE landing_pages SET status = 'running', heartbeat_at = now(), error = NULL
     WHERE id = (SELECT id FROM landing_pages WHERE status = 'queued'
                 OR (status = 'running' AND heartbeat_at < now() - interval '5 minutes')
                 ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING *`);
}

async function processPage(p, log) {
  const beat = setInterval(() => pool.query("UPDATE landing_pages SET heartbeat_at = now() WHERE id = $1", [p.id]).catch(() => {}), 60_000);
  try {
    const [shot, text] = await Promise.all([
      screenshot(p, log),
      scrape(p.url).catch((e) => ({ markdown: null, title: null, error: e })),
    ]);
    if (!shot && !text.markdown) throw new Error(`no screenshot and no page text${text.error ? `: ${text.error.message}` : ""}`);
    let key = null; let size = null;
    if (shot) {
      size = pngSize(shot.buf);
      key = `pages/${p.brand_id}/${p.id}-${Date.now()}.png`;
      await put(key, shot.buf, "image/png");
    }
    const ads = await pageAds(p.id);
    let out;
    try { out = await analyzePage(p, { png: shot?.buf, markdown: text.markdown, ads }); }
    catch (e) { if (!/JSON/i.test(e.message)) throw e; out = await analyzePage(p, { png: shot?.buf, markdown: text.markdown, ads }); }
    const { j, credits } = out;
    const spent = credits + (text.markdown ? SCRAPE_RATE : 0) + (shot ? SHOT_RATE : 0);
    await savePage(p.id, j, { finalUrl: shot?.finalUrl || null, title: text.title, key, width: size?.width, height: size?.height, markdown: text.markdown, credits: spent });
    log(`landing page ${p.id} ${p.url} → ${j.page_type}, score ${j.score} (${spent.toFixed(2)} credits)`);
  } catch (e) {
    await pool.query("UPDATE landing_pages SET status = 'error', error = $2 WHERE id = $1", [p.id, String(e.message || e).slice(0, 500)]);
    log(`landing page ${p.id} error: ${e.message}`);
  } finally { clearInterval(beat); }
}

// Work the queue with 4 pages in flight until it is empty (or `limit` pages). Returns pages processed.
export async function drainPages({ log = () => {}, limit = Infinity, lanes: n = 4 } = {}) {
  let done = 0;
  await lanes(Array.from({ length: n }), n, async () => {
    while (done < limit) {
      done++; // reserve the slot before the await, so parallel lanes cannot pass the limit
      const p = await claim();
      if (!p) { done--; return; }
      await processPage(p, log);
    }
  });
  return done;
}

// Never a page that is running now: a second lane would claim it and pay for it twice. A run
// that stopped (no heartbeat for 5 minutes) is picked up again by claim().
export const requeuePages = (where = "status = 'error'", params = []) =>
  q(`UPDATE landing_pages SET status = 'queued', error = NULL WHERE (${where}) AND status <> 'running' RETURNING id`, params);

// ───────────── market takeaways ─────────────

let writing = false;
export const reportRunning = () => writing;

// A report still "running" after 15 minutes was cut off by a restart: mark it failed, so the
// page shows Try again instead of a spinner.
export const failStaleReports = () => pool.query(
  `UPDATE lp_reports SET status = 'error', error = 'Stopped before it finished. Try again.'
   WHERE status = 'running' AND created_at < now() - interval '15 minutes'`);

const list = (v) => (Array.isArray(v) ? v : []);
const text = (v) => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

// Model output → the exact shape the page draws, so one odd field cannot break the view.
export function cleanReport(c) {
  const out = {
    overview: text(c?.overview),
    patterns: list(c?.patterns).map(obj).map((p) => ({ title: text(p.title), detail: text(p.detail), brands: list(p.brands).map(text).filter(Boolean) }))
      .filter((p) => p.title || p.detail),
    standouts: list(c?.standouts).map(obj).map((p) => ({ brand: text(p.brand), url: text(p.url), why: text(p.why) })).filter((p) => p.brand || p.why),
    by_brand: list(c?.by_brand).map(obj).map((p) => ({ brand: text(p.brand), summary: text(p.summary) })).filter((p) => p.brand),
    white_space: list(c?.white_space).map(text).filter(Boolean),
    playbook: list(c?.playbook).map(text).filter(Boolean),
  };
  return out;
}

export async function writeReport({ log = () => {} } = {}) {
  if (writing) return null;
  writing = true;
  const row = await one("INSERT INTO lp_reports (status) VALUES ('running') RETURNING id");
  try {
    const pages = await q(
      `SELECT p.*, b.name brand, (SELECT count(*) FROM ads a WHERE a.landing_page_id = p.id)::int ads,
              (SELECT count(*) FROM ads a WHERE a.landing_page_id = p.id AND a.is_active)::int active_ads
       FROM landing_pages p JOIN brands b ON b.id = p.brand_id WHERE p.status = 'done' ORDER BY b.name, ads DESC`);
    if (!pages.length) throw new Error("no analyzed landing pages yet");
    const m = await one("SELECT name, url, profile FROM markets ORDER BY id DESC LIMIT 1");
    const lines = pages.map((p) => {
      const a = p.analysis || {};
      return `- [${p.brand}] ${p.url} · ${p.ads} ads (${p.active_ads} active) · type ${p.page_type} · score ${p.score} · match ${p.message_match}
  headline "${p.headline || ""}" · sub "${p.subheadline || ""}" · CTA "${p.primary_cta || ""}" (${a.primary_cta_goal || "?"}) · offer ${p.offer || "none"} · form ${a.form?.present ? (a.form.fields || []).join("/") : "no"} · length ${p.length}
  proof: ${(a.social_proof?.logos || []).slice(0, 6).join(", ")} ${(a.social_proof?.stats || []).slice(0, 3).join("; ")} · sections: ${(a.sections || []).map((s) => s.type).join(" > ")}
  style: ${a.visual_style || ""} · weaknesses: ${(a.weaknesses || []).join("; ")}`;
    }).join("\n");
    const res = await llm().chat.completions.create({
      model: writerModel(), temperature: 0.4, max_tokens: 16000, response_format: { type: "json_object" },
      messages: [{ role: "user", content: `You are a CRO and positioning strategist. Below is every landing page that competitors' paid ads send traffic to, with an analysis of each.
${m ? `We are ${m.profile?.name || m.name || m.url} (${m.url})${m.profile?.one_liner ? ` — ${m.profile.one_liner}` : ""}.` : ""}

${lines}

Write the market read. Be specific: name brands, quote headlines and CTAs, cite numbers. No generic CRO advice.
Do not discuss whether these brands compete with us; treat them as the market to learn from. Keep each field tight.
Return JSON {
 "overview": "3-4 sentences: what competitor landing pages look like as a group",
 "patterns": [{"title": "", "detail": "", "brands": ["…"]}],   // 4-6 patterns most pages share
 "standouts": [{"brand": "", "url": "", "why": ""}],          // 2-3 best pages and why
 "by_brand": [{"brand": "", "summary": "how this brand uses landing pages: where it sends traffic, page types, offer, CTA"}],
 "white_space": ["3-5 things no competitor page does that a buyer would want"],
 "playbook": ["5-7 concrete moves for our own ad landing pages, each tied to evidence above"]
}` }],
    });
    const content = cleanReport(parseJson(res.choices?.[0]?.message?.content));
    const credits = usageCredits(res.usage);
    if (res.choices?.[0]?.finish_reason === "length" || !content.playbook.length) {
      throw new Error(`the takeaways came back cut off (${credits.toFixed(1)} credits). Try again.`);
    }
    await pool.query("UPDATE lp_reports SET status = 'done', content = $2, credits = $3, pages = $4 WHERE id = $1", [row.id, JSON.stringify(content), credits, pages.length]);
    log(`landing page report ${row.id}: ${pages.length} pages, ${credits.toFixed(2)} credits`);
    return row.id;
  } catch (e) {
    await pool.query("UPDATE lp_reports SET status = 'error', error = $2 WHERE id = $1", [row.id, String(e.message || e).slice(0, 400)]);
    log(`landing page report error: ${e.message}`);
    return row.id;
  } finally { writing = false; }
}

// ───────────── worker ─────────────

let busy = false;
export const pagesBusy = () => busy;

// Background loop in the web service: link new ads to pages, analyze queued pages, and write the
// first report once the first batch is done (later reports only when someone asks).
export function startPages({ log = console.log, every = 30_000 } = {}) {
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await failStaleReports();
      await syncPages({ log });
      const n = await drainPages({ log });
      if (n) {
        const st = await one(`SELECT (SELECT count(*) FROM landing_pages WHERE status = 'done')::int done,
            (SELECT count(*) FROM landing_pages WHERE status IN ('queued','running'))::int left, (SELECT count(*) FROM lp_reports)::int reports`);
        if (st.done && !st.left && !st.reports) await writeReport({ log });
      }
    } catch (e) { log(`landing pages: ${e.message}`); } finally { busy = false; }
  };
  setInterval(tick, every).unref?.();
  setTimeout(tick, 5000).unref?.();
}

// ───────────── API shaping ─────────────

export async function pagesOverview(p) {
  const where = []; const params = [];
  if (p.get("brand")) { params.push(Number(p.get("brand"))); where.push(`p.brand_id = $${params.length}`); }
  if (p.get("type")) { params.push(p.get("type")); where.push(`p.page_type = $${params.length}`); }
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const sort = { ads: "ads DESC, p.id", score: "p.score DESC NULLS LAST, p.id", match: "p.message_match ASC NULLS LAST, p.id", newest: "p.id DESC" }[p.get("sort")] || "active_ads DESC, ads DESC, p.id";
  const rows = await q(
    `SELECT p.id, p.brand_id, p.url, p.domain, p.path, p.status, p.error, p.title, p.screenshot_key, p.shot_height, p.page_type, p.headline,
            p.subheadline, p.primary_cta, p.offer, p.has_form, p.length, p.score, p.message_match, p.summary, p.analyzed_at,
            p.analysis->>'primary_cta_goal' goal, b.name brand, b.logo_key,
            (SELECT count(*) FROM ads a WHERE a.landing_page_id = p.id)::int ads,
            (SELECT count(*) FROM ads a WHERE a.landing_page_id = p.id AND a.is_active)::int active_ads,
            (SELECT array_agg(DISTINCT a.platform) FROM ads a WHERE a.landing_page_id = p.id) platforms
     FROM landing_pages p JOIN brands b ON b.id = p.brand_id ${w} ORDER BY ${sort}`, params);
  const done = rows.filter((r) => r.status === "done");
  const count = (fn) => { const m = new Map(); for (const r of done) for (const k of [].concat(fn(r) || [])) if (k) m.set(k, (m.get(k) || 0) + 1); return [...m].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n); };
  const avg = (k) => { const v = done.map((r) => r[k]).filter((x) => x != null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };
  const linked = await one(`SELECT count(*) FILTER (WHERE landing_page_id IS NOT NULL)::int linked, count(*) FILTER (WHERE link_url IS NULL OR link_url = '')::int nolink, count(*)::int total FROM ads`);
  await failStaleReports();
  const report = await one("SELECT id, status, pages, content, error, credits, created_at FROM lp_reports ORDER BY id DESC LIMIT 1");
  const goals = count((r) => r.goal);
  return {
    pages: await Promise.all(rows.map(async (r) => ({
      id: r.id, brandId: r.brand_id, brand: r.brand, logo: r.logo_key ? await urlFor(r.logo_key) : null, url: r.url, domain: r.domain, path: r.path,
      status: r.status, error: r.error, title: r.title, shot: r.screenshot_key ? await urlFor(r.screenshot_key) : null, shotHeight: r.shot_height,
      type: r.page_type, headline: r.headline, subheadline: r.subheadline, cta: r.primary_cta, offer: r.offer, form: r.has_form, length: r.length,
      score: r.score, match: r.message_match, summary: r.summary, ads: r.ads, activeAds: r.active_ads, platforms: r.platforms || [],
    }))),
    stats: {
      total: rows.length, done: done.length, queued: rows.filter((r) => r.status === "queued" || r.status === "running").length,
      errors: rows.filter((r) => r.status === "error").length, avgScore: avg("score"), avgMatch: avg("message_match"),
      withForm: done.filter((r) => r.has_form).length, withOffer: done.filter((r) => r.offer).length,
      types: count((r) => r.page_type), ctas: count((r) => r.primary_cta && r.primary_cta.trim()).slice(0, 8), lengths: count((r) => r.length),
      adsLinked: linked.linked, adsNoLink: linked.nolink, adsTotal: linked.total, goals,
    },
    report: report && { id: report.id, status: report.status, pages: report.pages, content: report.content && cleanReport(report.content), error: report.error, credits: report.credits, createdAt: report.created_at },
    running: busy || writing,
  };
}

export async function pageDetail(id) {
  const p = await one("SELECT p.*, b.name brand, b.logo_key FROM landing_pages p JOIN brands b ON b.id = p.brand_id WHERE p.id = $1", [id]);
  if (!p) return null;
  const ads = await one("SELECT count(*)::int n FROM ads WHERE landing_page_id = $1", [id]);
  return {
    id: p.id, brandId: p.brand_id, brand: p.brand, logo: p.logo_key ? await urlFor(p.logo_key) : null, url: p.url, finalUrl: p.final_url,
    status: p.status, error: p.error, title: p.title, shot: p.screenshot_key ? await urlFor(p.screenshot_key) : null,
    shotWidth: p.shot_width, shotHeight: p.shot_height, analysis: p.analysis, markdown: p.markdown, credits: p.credits, analyzedAt: p.analyzed_at,
    adCount: ads.n, // the drawer pages through them with GET /api/ads?landing=<id>
  };
}
