// Ad → editable layers.
//   generate: brief + reference images → Sonnet plans copy + layout + a text-free scene → Nano Banana scene
//   split:    a finished flat ad → Gemini reads every text block → Nano Banana removes the text
// then both: Nano Banana removes the product (clean background plate) + BiRefNet cutout → product layer
// (lib/mask.mjs) → doc = background image + product image + live text layers.
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { tool, llmJson } from "./tools.mjs";
import * as store from "./storage.mjs";
import { heroCutout } from "./mask.mjs";

export const PLANNER = process.env.PLANNER_MODEL || "anthropic/claude-sonnet-5.5";
export const READER = process.env.READER_MODEL || "google/gemini-3.8-flash";
export const CUTOUT = "fal:fal-ai/birefnet/v2";
export const IMAGE_MODELS = {
  "nano-banana-2": { tool: "kie:nano-banana-2", credits: 4.6, label: "Nano Banana 2" },
  "nano-banana-pro": { tool: "kie:nano-banana-pro", credits: 10.35, label: "Nano Banana Pro" },
};
export const CUTOUT_CREDITS = 0.5;   // estimate (fal BiRefNet), shown with ≈
export const FONTS = ["Montserrat", "Anton", "Bebas Neue", "Oswald", "Inter", "Poppins", "Archivo Black", "Playfair Display", "DM Serif Display", "Caveat"];
export const SIZES = { "1:1": [1080, 1080], "4:5": [1080, 1350], "9:16": [1080, 1920] };
const KIE_RATIOS = { "1:1": 1, "4:5": 0.8, "9:16": 0.5625, "3:4": 0.75, "2:3": 0.6667, "16:9": 1.7778, "5:4": 1.25, "4:3": 1.3333, "3:2": 1.5 };

// The canvas for a split ad: a preset when the ad is within 3% of one, else the ad's own shape at 1080 wide
// (a 16:9 or 1.91:1 ad keeps its sides instead of being cropped into a square).
export function canvasFor(w, h) {
  const a = nearestAspect(w, h);
  const [W, H] = SIZES[a];
  if (Math.abs(Math.log((W / H) / (w / h))) < 0.03) return { aspect: a, size: [W, H] };
  return { aspect: "custom", size: [1080, Math.round(1080 * h / w)] };
}

export function nearestAspect(w, h, list = Object.keys(SIZES)) {
  const r = w / h; let best = list[0], d = 9;
  for (const k of list) { const v = KIE_RATIOS[k] ?? (SIZES[k][0] / SIZES[k][1]); if (Math.abs(Math.log(v / r)) < d) { d = Math.abs(Math.log(v / r)); best = k; } }
  return best;
}

// ---------- small helpers ----------
const uid = () => randomUUID().slice(0, 8);
async function dataUrl(buf, max = 900) {
  const jpg = await sharp(buf).rotate().resize(max, max, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 85 }).toBuffer();
  return "data:image/jpeg;base64," + jpg.toString("base64");
}
async function fetchBuf(u) {
  const r = await fetch(u, { signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`download ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
const firstUrl = (res) => (res && (res.resultUrls?.[0] || res.image?.url || res.images?.[0]?.url || res.url)) || null;

async function image(model, prompt, inputs, aspect, key) {
  const m = IMAGE_MODELS[model] || IMAGE_MODELS["nano-banana-2"];
  const body = { prompt, aspect_ratio: aspect, resolution: "1K", output_format: "png" };
  if (inputs && inputs.length) body.image_input = inputs;
  const res = await tool(m.tool, body, key, { timeoutSeconds: 600 });
  const u = firstUrl(res);
  if (!u) throw new Error(`${m.label} returned no image`);
  return { buf: await fetchBuf(u), credits: m.credits };
}

async function cutout(srcUrl, key) {
  const res = await tool(CUTOUT, { image_url: srcUrl, model: "General Use (Light)", output_format: "png" }, key, { timeoutSeconds: 300 });
  const u = firstUrl(res);
  if (!u) throw new Error("BiRefNet returned no image");
  return fetchBuf(u);
}

// ---------- prompts ----------
const BLOCK_SPEC = `Each text block: {"name":"Headline","kind":"stack|row|button","box":[ymin,xmin,ymax,xmax] (0-1000 of the whole canvas),"font":"one of ${FONTS.join(", ")}","weight":400-900,"align":"center|left|right","items":[...]}.
stack = lines stacked vertically, one item per line. row = side-by-side columns with thin dividers, one item per column, \\n between the lines inside a column. button = one item drawn on a filled rounded box (give its "bg").
Item: {"text":"...","size":font size in px on a canvas 1000 px wide,"color":"#hex","bg":"#hex or null","hl":"#hex or null"}. When only part of a line sits on a colored highlight box, wrap that part in [square brackets] and give the box color as "hl".`;

function planPrompt(brief, aspect, product) {
  const [W, H] = SIZES[aspect];
  return `You are a senior performance-marketing designer. Plan one static paid-social ad (Meta / Instagram) as layers.
Brief: ${brief || "(none — infer from the reference images)"}
${product ? `Product: ${product}\n` : ""}Canvas: ${aspect} (${W}x${H}). The reference images (if any) show the product, logo or brand look: keep the real product's shape, color and details.

The ad is built from: (1) a photographic scene with the product as the hero and NO text at all, made by an image model from your "scene" prompt; (2) live text layers you write, placed on calm areas of that scene.
Rules for good direct-response statics: one big benefit-led headline (2-3 short lines, ALL CAPS works, put the 1-2 punchiest words in [brackets] on an accent-colored highlight box), then either a row of 3 short proof points/benefits (2-3 short lines each) or a short CTA button, sometimes both. Short words. No emojis. Text must stay readable: light text on dark areas or dark text on light areas.
Composition: reserve the text zones in the scene prompt (e.g. "keep the top 32% as calm dark empty backdrop") and keep the product clear of those zones, large, centered in its own zone, fully in frame, not cropped. Say in the scene prompt exactly which vertical band (in % from the top) the product must stay inside, and make the text boxes avoid that band. Every box must sit fully inside the canvas with a 3% margin and be as tall as its text.

Return JSON only:
{"title":"short ad name","product":"short name of the hero product, as it would be named in an edit instruction (e.g. 'the orange metal wallet')","scene":"the image-model prompt: product + set + lighting + camera + mood + where the empty text zones are; end with: No text, letters, numbers, logos, watermarks or UI anywhere.","accent":"#hex","blocks":[...]}
${BLOCK_SPEC}`;
}

const READ_PROMPT = `You read a finished static ad image so it can be rebuilt as editable layers.
Return JSON only: {"title":"short ad name","product":"short name of the main product / hero object, as it would be named in an edit instruction (e.g. 'the orange metal wallet'), or null when there is none","blocks":[...]} where each block is one group of text that belongs together (a headline, a benefit row, a CTA button, a badge, a price). Do not include text printed on the product itself.
${BLOCK_SPEC} Keep the exact text and case. Font size = the real size in the image, scaled to 1000 px width.`;

// ---------- the jobs ----------
// progress(stage, extra) updates the row; returns { doc, plan, original_key, credits, title }
export async function runAd(ad, progress) {
  let credits = 0, plan, sceneBuf, originalKey, srcSize = null;
  const k = (s) => `ad${ad.id}-${s}`;
  const model = ad.model in IMAGE_MODELS ? ad.model : "nano-banana-2";

  if (ad.mode === "split") {
    const src = await store.getBuffer(ad.source_key);
    const meta = await sharp(src).metadata();
    srcSize = [meta.width, meta.height];
    const kieAspect = nearestAspect(meta.width, meta.height, Object.keys(KIE_RATIOS));
    if (ad.plan && Array.isArray(ad.plan.blocks)) { plan = ad.plan; credits += Number(plan.cost) || 0; }   // resumed: keep what was read
    else {
      await progress("Reading the text in your ad");
      const read = await llmJson([{ role: "user", content: [{ type: "text", text: READ_PROMPT }, { type: "image_url", image_url: { url: await dataUrl(src, 1200) } }] }],
        { model: READER, temperature: 0.1, maxTokens: 6000 });
      credits += read.credits; plan = read.data || {};
      if (!Array.isArray(plan.blocks)) plan.blocks = [];
      plan.cost = read.credits;   // so a resumed ad still counts what reading it cost
    }
    await progress("Removing the text (" + IMAGE_MODELS[model].label + ")", { credits, plan });
    const srcUrl = await store.url(ad.source_key, 3600);
    const clean = await image(model, "Remove every piece of text from this ad: headlines, captions, prices, badges, buttons and their boxes, highlight boxes and divider lines. Keep everything else exactly the same: the product (including any logo printed on the product itself), background, props, lighting, colors, framing and size. Fill the removed areas with the matching background.", [srcUrl], kieAspect, k("notext"));
    credits += clean.credits; sceneBuf = clean.buf;
    originalKey = ad.source_key;
  } else {
    const refs = Array.isArray(ad.refs) ? ad.refs : [];
    // The plan is saved before the scene is paid for. A resumed ad (restart, Retry) reuses it, so the scene
    // (cached by its idempotency key) and the copy always come from the same plan.
    // credits start at 0 on every run; image steps are counted again (a replayed key is free, so the total stays
    // right) and the saved plan's own cost is added back.
    if (ad.plan && ad.plan.scene) { plan = ad.plan; credits += Number(plan.cost) || 0; }
    else {
      await progress("Planning copy and layout");
      const refImgs = [];
      for (const key of refs.slice(0, 6)) refImgs.push({ type: "image_url", image_url: { url: await dataUrl(await store.getBuffer(key)) } });
      const p = await llmJson([{ role: "user", content: [{ type: "text", text: planPrompt(ad.prompt, ad.aspect) }, ...refImgs] }], { model: PLANNER, temperature: 0.7, maxTokens: 6000 });
      credits += p.credits; plan = p.data || {};
      if (!plan.scene) throw new Error("The planner returned no scene prompt");
      plan.cost = p.credits;
    }
    await progress("Generating the scene (" + IMAGE_MODELS[model].label + ")", { credits, title: plan.title, plan });
    const inputs = []; for (const key of refs.slice(0, 6)) inputs.push(await store.url(key, 3600));
    const scene = await image(model, plan.scene, inputs, ad.aspect, k("scene"));
    credits += scene.credits; sceneBuf = scene.buf;
  }

  // scene → storage (also the "original" for generated ads)
  const sceneKey = `ads/${ad.id}/scene-${uid()}.png`;
  await store.putBuffer(sceneKey, sceneBuf, "image/png");
  if (!originalKey) originalKey = sceneKey;
  const sceneUrl = await store.url(sceneKey, 3600);
  const sm = await sharp(sceneBuf).metadata();

  await progress("Splitting into layers", { credits });
  const product = plan.product || "the main product";
  let plateBuf = null, cutBuf = null, hero = null;
  if (plan.product !== null) {
    const [plate, cut] = await Promise.allSettled([
      image(model, `Remove ${product} completely. Keep everything else exactly the same: same background, same props and plants, same lighting, same framing and camera. Fill the area where it was with the matching background and floor, with no shadow or trace left.`,
        [sceneUrl], nearestAspect(sm.width, sm.height, Object.keys(KIE_RATIOS)), k("plate")),
      cutout(sceneUrl, k("cut")),
    ]);
    if (plate.status === "fulfilled") { plateBuf = plate.value.buf; credits += plate.value.credits; }
    if (cut.status === "fulfilled") { cutBuf = cut.value; credits += CUTOUT_CREDITS; }
    // Both signals or no product layer: the difference alone keeps shadows and repainted background.
    if (plateBuf && cutBuf) hero = await heroCutout(sceneBuf, plateBuf, cutBuf).catch(() => null);
    if (hero && hero.coverage > 0.75) hero = null;   // "everything changed" = the edit redrew the scene
    if (!hero) plan.split_warning = !plateBuf ? "The clean background could not be made, so the product is not a separate layer."
      : !cutBuf ? "The product cutout failed, so the product is not a separate layer."
      : "The product could not be separated from the background, so it is part of the background layer.";
    else delete plan.split_warning;
  }

  const bgKey = hero ? `ads/${ad.id}/background-${uid()}.png` : sceneKey;
  if (hero) await store.putBuffer(bgKey, plateBuf, "image/png");
  let heroKey = null;
  if (hero) { heroKey = `ads/${ad.id}/product-${uid()}.png`; await store.putBuffer(heroKey, hero.png, "image/png"); }

  const canvas = ad.mode === "split" ? canvasFor(...(srcSize || [sm.width, sm.height])) : { aspect: ad.aspect, size: SIZES[ad.aspect] };
  const aspect = canvas.aspect;
  const doc = buildDoc({ aspect, size: canvas.size, scene: { w: sm.width, h: sm.height }, bgKey, heroKey, hero, blocks: plan.blocks || [], accent: plan.accent || firstHl(plan.blocks), productName: plan.product });
  return { doc, plan, original_key: originalKey, credits, title: plan.title, aspect };
}

// ---------- doc ----------
// Doc units: canvas pixels (width 1080). Image layers: x, y = top-left, w, h. Text layers: x, y = centre,
// width = wrap/column width; "fit" asks the editor to scale the block to the box the model saw once fonts load.
export function buildDoc({ aspect, size, scene, bgKey, heroKey, hero, blocks, accent, productName }) {
  const [W, H] = size || SIZES[aspect] || SIZES["1:1"];
  const layers = [];
  layers.push({ id: uid(), name: "Background", type: "image", key: bgKey, cover: true, x: 0, y: 0, w: W, h: H, rot: 0, opacity: 1, scale: 1 });
  if (heroKey && hero) {
    // the scene is drawn "cover" into the canvas: same mapping for the product
    const s = Math.max(W / scene.w, H / scene.h), ox = (W - scene.w * s) / 2, oy = (H - scene.h * s) / 2;
    layers.push({ id: uid(), name: productName ? cap(productName.replace(/^the\s+/i, "")) : "Product", type: "image", key: heroKey,
      x: Math.round(ox + hero.box.x * s), y: Math.round(oy + hero.box.y * s), w: Math.round(hero.box.w * s), h: Math.round(hero.box.h * s), rot: 0, opacity: 1, scale: 1 });
  }
  for (const b of blocks || []) {
    const box = Array.isArray(b.box) && b.box.length === 4 ? b.box.map(Number) : [400, 100, 600, 900];
    let [y0, x0, y1, x1] = box;
    if (y1 < y0) [y0, y1] = [y1, y0];
    if (x1 < x0) [x0, x1] = [x1, x0];
    // a box with no height (or one hanging off the canvas) is moved fully inside, about as tall as its text
    const textH = (b.items || []).reduce((a, it) => a + Number(it.size || 40) * 1.4 * (String(it.text || "").split("\n").length), 0) * (W / H);
    if (y1 - y0 < Math.min(textH, 400) * 0.5) { const cy = (y0 + y1) / 2, hh = Math.min(textH, 400) / 2; y0 = cy - hh; y1 = cy + hh; }
    const shift = (a, b2) => (a < 15 ? 15 - a : b2 > 985 ? 985 - b2 : 0);
    const dy = shift(y0, y1); y0 += dy; y1 += dy;
    const dx = shift(x0, x1); x0 += dx; x1 += dx;
    [y0, x0, y1, x1] = [y0, x0, y1, x1].map((v) => Math.max(0, Math.min(1000, v)));
    const items = (b.items || []).filter((it) => it && String(it.text || "").trim()).map((it) => ({
      text: String(it.text), size: Math.max(8, Math.round(Number(it.size || 40) * W / 1000)),
      color: hex(it.color, "#ffffff"), bg: hex(it.bg, null), hl: hex(it.hl, null) || (String(it.text).includes("[") ? hex(accent, "#e8542a") : null),
    }));
    if (!items.length) continue;
    const kind = ["stack", "row", "button"].includes(b.kind) ? b.kind : "stack";
    if (kind === "button" && !items[0].bg) items[0].bg = hex(accent, "#e8542a");
    layers.push({ id: uid(), name: b.name || "Text", type: "text", kind, font: FONTS.includes(b.font) ? b.font : "Montserrat",
      weight: clampN(b.weight, 400, 900, 700), align: ["left", "right", "center"].includes(b.align) ? b.align : "center",
      x: Math.round((x0 + x1) / 2 / 1000 * W), y: Math.round((y0 + y1) / 2 / 1000 * H),
      width: Math.round(Math.max(80, (x1 - x0) / 1000 * W)), items, divider: hex(accent, "#e8542a"),
      rot: 0, opacity: 1, scale: 1, fit: { w: Math.round((x1 - x0) / 1000 * W), h: Math.round((y1 - y0) / 1000 * H) } });
  }
  return { v: 1, w: W, h: H, aspect, bg: "#111111", layers };
}

const firstHl = (blocks) => { for (const b of blocks || []) for (const it of b.items || []) if (hex(it.hl, null)) return hex(it.hl, null); return null; };
const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
const clampN = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n / 100) * 100)) : d; };
function hex(v, d) {
  const s = String(v || "").trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(s)) return ("#" + [...s.slice(1)].map((c) => c + c).join("")).toLowerCase();
  return d;
}

// ---------- small AI helpers for the editor ----------
export async function rewriteCopy(layer, brief) {
  const items = (layer.items || []).map((it) => it.text);
  const { data, credits } = await llmJson([{ role: "user", content: `Rewrite the copy of one text layer in a paid-social static ad. Layer "${layer.name}" (${layer.kind}). Current lines:\n${JSON.stringify(items)}\nAd brief: ${brief || "(none)"}\nGive 4 alternatives that keep the same number of items, a similar length per item and the same style (case, [bracket] highlights, \\n line breaks inside an item). Make them punchier and more specific; vary the angle (benefit, outcome, objection, urgency). Return JSON only: {"options":[["item 1","item 2",...], ...]}` }],
    { model: PLANNER, temperature: 0.9, maxTokens: 2000 });
  const options = (data.options || []).filter((o) => Array.isArray(o) && o.length === items.length).map((o) => o.map(String));
  return { options, credits };
}

export async function removeBackground(key) {
  const buf = await cutout(await store.url(key, 3600), null);
  // trim the empty border
  const trimmed = await sharp(buf).trim({ threshold: 1 }).png().toBuffer().catch(() => buf);
  const out = key.replace(/(\.[a-z]+)?$/i, "") + `-cut-${uid()}.png`;
  await store.putBuffer(out, trimmed, "image/png");
  const m = await sharp(trimmed).metadata();
  return { key: out, w: m.width, h: m.height, credits: CUTOUT_CREDITS };
}
