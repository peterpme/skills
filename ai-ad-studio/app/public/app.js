// AI Ad Studio editor. One <canvas> draws the whole ad with the same code the PNG export uses; a DOM overlay
// draws the selection box and handles.
//
// Doc: { w, h, aspect, bg, layers: [bottom → top] }
//   image layer: { id, name, type:"image", key, x, y, w, h (top-left + size, canvas px), cover?, scale, rot, opacity, flip?, hidden?, locked? }
//   text layer:  { id, name, type:"text", kind:"stack"|"row"|"button", x, y (centre), width, font, weight, align,
//                  items:[{ text, size, color, bg, hl }], divider, shadow?, scale, rot, opacity, hidden?, locked?, fit? }
//   In stack items, [brackets] mark words drawn on a highlight box of colour hl.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const clone = (o) => JSON.parse(JSON.stringify(o));
const FONTS = ["Montserrat", "Anton", "Bebas Neue", "Oswald", "Inter", "Poppins", "Archivo Black", "Playfair Display", "DM Serif Display", "Caveat"];
const SIZES = { "1:1": [1080, 1080], "4:5": [1080, 1350], "9:16": [1080, 1920] };

const api = async (path, opts = {}) => {
  const r = await fetch(path, { ...opts, headers: { ...(opts.body && !(opts.body instanceof Blob) && typeof opts.body === "string" ? { "content-type": "application/json" } : {}), ...(opts.headers || {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
};

const S = {
  config: null, ads: [], ad: null, doc: null, sel: null, hover: null, zoom: 0, fit: true, checker: false, compare: false,
  refs: [], aspect: "1:1", undo: [], redo: [], dirty: false, saving: false, lastSaved: null, rewrite: null,
};

// ---------------------------------------------------------------- images
const images = new Map();
function img(key) {
  if (!key) return null;
  let e = images.get(key);
  if (!e) {
    e = { el: new Image(), ok: false };
    e.el.onload = () => { e.ok = true; draw(); renderLayers(); };
    e.el.src = "/media/" + key;
    images.set(key, e);
  }
  return e.ok ? e.el : null;
}
const alphaCache = new Map();
function alphaAt(key, u, v) {   // u, v in 0..1 of the image; true when the pixel is not transparent
  const im = img(key); if (!im) return true;
  let c = alphaCache.get(key);
  if (!c) {
    const w = Math.min(256, im.naturalWidth), h = Math.round(w * im.naturalHeight / im.naturalWidth) || 1;
    const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
    const ctx = cv.getContext("2d"); ctx.drawImage(im, 0, 0, w, h);
    try { c = { w, h, d: ctx.getImageData(0, 0, w, h).data }; } catch { c = { w, h, d: null }; }
    alphaCache.set(key, c);
  }
  if (!c.d) return true;
  const x = Math.min(c.w - 1, Math.max(0, Math.floor(u * c.w))), y = Math.min(c.h - 1, Math.max(0, Math.floor(v * c.h)));
  return c.d[(y * c.w + x) * 4 + 3] > 24;
}

// ---------------------------------------------------------------- text layout
const fontStr = (L, size) => `${L.weight || 700} ${size}px "${L.font || "Montserrat"}"`;
function segs(text) {      // "HE'LL [ACTUALLY CARRY]" → [{t:"HE'LL ", hl:false}, {t:"ACTUALLY CARRY", hl:true}]
  const out = []; const re = /\[([^\]]*)\]/g; let i = 0, m;
  while ((m = re.exec(text))) { if (m.index > i) out.push({ t: text.slice(i, m.index), hl: false }); out.push({ t: m[1], hl: true }); i = re.lastIndex; }
  if (i < text.length) out.push({ t: text.slice(i), hl: false });
  return out.filter((s) => s.t.length);
}
function wrapWords(ctx, text, maxW) {
  const words = text.split(/\s+/).filter(Boolean); const lines = []; let cur = "";
  for (const w of words) { const t = cur ? cur + " " + w : w; if (cur && ctx.measureText(t).width > maxW) { lines.push(cur); cur = w; } else cur = t; }
  if (cur) lines.push(cur);
  return lines.length ? lines : [""];
}
// Returns { w, h, ops } in layer-local units (centre at 0,0, before scale). ops are drawing steps.
function layoutText(ctx, L) {
  const ops = []; const items = L.items || [];
  ctx.save();
  if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
  if (L.kind === "row") {
    const n = Math.max(1, items.length), colW = L.width / n;
    const cols = items.map((it) => {
      ctx.font = fontStr(L, it.size);
      const raw = String(it.text).split("\n").flatMap((ln) => ctx.measureText(ln).width > colW * 0.94 ? wrapWords(ctx, ln, colW * 0.94) : [ln]);
      const lh = it.size * 1.2;
      return { it, lines: raw, lh, h: raw.length * lh, maxW: Math.max(...raw.map((l) => ctx.measureText(l).width)) };
    });
    const H = Math.max(...cols.map((c) => c.h), 1);
    cols.forEach((c, i) => {
      const cx = -L.width / 2 + colW * (i + 0.5);
      let y = -c.h / 2;
      for (const ln of c.lines) { ops.push({ t: "text", s: ln, x: cx, y: y + c.lh / 2, font: fontStr(L, c.it.size), color: c.it.color, align: "center" }); y += c.lh; }
      if (i > 0) ops.push({ t: "line", x: -L.width / 2 + colW * i, y0: -H / 2 - 4, y1: H / 2 + 4, color: L.divider || "#e8542a", w: Math.max(2, (c.it.size || 20) * 0.09) });
    });
    ctx.restore();
    return { w: L.width, h: H + 8, ops, cols };
  }
  if (L.kind === "button") {
    const it = items[0] || { text: "Shop now", size: 40, color: "#fff", bg: "#e8542a" };
    ctx.font = fontStr(L, it.size);
    const tw = ctx.measureText(it.text).width, px = it.size * 0.95, py = it.size * 0.6;
    const w = tw + px * 2, h = it.size * 1.1 + py * 2;
    ops.push({ t: "rect", x: -w / 2, y: -h / 2, w, h, r: Math.min(h / 2, (L.radius ?? 0.3) * it.size * 2), color: it.bg || "#e8542a" });
    ops.push({ t: "text", s: it.text, x: 0, y: 0, font: fontStr(L, it.size), color: it.color, align: "center" });
    ctx.restore();
    return { w, h, ops };
  }
  // stack
  const lines = [];
  for (const it of items) {
    ctx.font = fontStr(L, it.size);
    const parts = String(it.text).split("\n");
    for (const part of parts) {
      const ss = segs(part);
      const hasHl = ss.some((s) => s.hl);
      if (!hasHl && L.width && ctx.measureText(part).width > L.width * 1.02) {
        for (const w of wrapWords(ctx, part, L.width)) lines.push({ it, ss: [{ t: w, hl: false }] });
      } else lines.push({ it, ss });
    }
  }
  const measured = lines.map((ln) => {
    ctx.font = fontStr(L, ln.it.size);
    const pad = ln.it.size * 0.26;
    const runs = ln.ss.map((s) => ({ ...s, w: ctx.measureText(s.t).width + (s.hl ? pad * 2 : 0) }));
    const hasHl = runs.some((r) => r.hl);
    const lh = ln.it.size * (hasHl || ln.it.bg ? 1.3 : 1.16);
    return { ...ln, runs, pad, lh, w: runs.reduce((a, r) => a + r.w, 0) };
  });
  const gap = (L.gap ?? 0.06);
  const W = Math.max(1, ...measured.map((m) => m.w + (m.it.bg ? m.it.size * 0.6 : 0)));
  const H = measured.reduce((a, m, i) => a + m.lh + (i ? m.it.size * gap : 0), 0);
  let y = -H / 2;
  measured.forEach((m, i) => {
    if (i) y += m.it.size * gap;
    const cy = y + m.lh / 2;
    let x0 = L.align === "left" ? -W / 2 : L.align === "right" ? W / 2 - m.w : -m.w / 2;
    if (m.it.bg) { const p = m.it.size * 0.3; ops.push({ t: "rect", x: x0 - p, y: y, w: m.w + p * 2, h: m.lh, r: m.it.size * 0.12, color: m.it.bg }); }
    let x = x0;
    for (const r of m.runs) {
      if (r.hl) {
        ops.push({ t: "rect", x, y: cy - m.it.size * 0.62, w: r.w, h: m.it.size * 1.24, r: m.it.size * 0.06, color: m.it.hl || "#e8542a" });
        ops.push({ t: "text", s: r.t, x: x + m.pad, y: cy, font: fontStr(L, m.it.size), color: m.it.hlColor || m.it.color, align: "left" });
      } else {
        ops.push({ t: "text", s: r.t, x, y: cy, font: fontStr(L, m.it.size), color: m.it.color, align: "left" });
      }
      x += r.w;
    }
    y += m.lh;
  });
  ctx.restore();
  return { w: W, h: H, ops };
}

// local bounding box of a layer (centre-based, before scale): { cx, cy, w, h }
function bounds(ctx, L, doc) {
  if (L.type === "image") {
    if (L.cover) return { cx: doc.w / 2, cy: doc.h / 2, w: doc.w, h: doc.h };
    return { cx: L.x + L.w / 2, cy: L.y + L.h / 2, w: L.w, h: L.h };
  }
  const lay = layoutText(ctx, L);
  return { cx: L.x, cy: L.y, w: lay.w, h: lay.h, lay };
}

// ---------------------------------------------------------------- drawing
function drawLayer(ctx, L, doc) {
  if (L.hidden) return;
  const b = bounds(ctx, L, doc);
  ctx.save();
  ctx.globalAlpha = L.opacity ?? 1;
  ctx.translate(b.cx, b.cy);
  ctx.rotate(((L.rot || 0) * Math.PI) / 180);
  ctx.scale(L.scale || 1, L.scale || 1);
  if (L.type === "image") {
    const im = img(L.key);
    if (im) {
      if (L.flip) ctx.scale(-1, 1);
      if (L.cover) {
        const s = Math.max(doc.w / im.naturalWidth, doc.h / im.naturalHeight);
        const w = im.naturalWidth * s, h = im.naturalHeight * s;
        ctx.drawImage(im, -w / 2, -h / 2, w, h);
      } else ctx.drawImage(im, -b.w / 2, -b.h / 2, b.w, b.h);
    }
  } else {
    if (L.shadow) { ctx.shadowColor = "rgba(0,0,0,.45)"; ctx.shadowBlur = 18; ctx.shadowOffsetY = 3; }
    ctx.textBaseline = "middle";
    for (const op of b.lay.ops) {
      if (op.t === "rect") { ctx.fillStyle = op.color; roundRect(ctx, op.x, op.y, op.w, op.h, op.r); ctx.fill(); }
      else if (op.t === "line") { ctx.strokeStyle = op.color; ctx.lineWidth = op.w; ctx.beginPath(); ctx.moveTo(op.x, op.y0); ctx.lineTo(op.x, op.y1); ctx.stroke(); }
      else { ctx.font = op.font; ctx.fillStyle = op.color; ctx.textAlign = op.align; ctx.fillText(op.s, op.x, op.y + 1); }
    }
  }
  ctx.restore();
}
function roundRect(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r || 0, w / 2, h / 2));
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function renderDoc(ctx, doc, scale = 1) {
  ctx.save(); ctx.scale(scale, scale);
  ctx.clearRect(0, 0, doc.w, doc.h);
  if (!S.checker && doc.bg) { ctx.fillStyle = doc.bg; ctx.fillRect(0, 0, doc.w, doc.h); }
  for (const L of doc.layers) drawLayer(ctx, L, doc);
  ctx.restore();
}

const cv = $("#cv"), cctx = cv.getContext("2d");
let raf = 0;
function draw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; drawNow(); }); }
function drawNow() {
  const doc = S.doc; const stage = $("#stage");
  if (!doc) { stage.classList.add("hidden"); return; }
  stage.classList.remove("hidden");
  const z = zoom(); const dpr = window.devicePixelRatio || 1;
  const W = Math.round(doc.w * z), H = Math.round(doc.h * z);
  const wrap = $("#stageWrap").getBoundingClientRect();
  stage.style.width = W + "px"; stage.style.height = H + "px";
  stage.style.left = Math.round(Math.max(20, (wrap.width - W) / 2)) + "px";
  stage.style.top = Math.round(Math.max(20, (wrap.height - 60 - H) / 2)) + "px";
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  stage.classList.toggle("checker", S.checker);
  renderDoc(cctx, doc, z * dpr);
  drawOverlay();
}
function zoom() {
  if (!S.doc) return 1;
  if (S.fit || !S.zoom) {
    const r = $("#stageWrap").getBoundingClientRect();
    return Math.max(0.05, Math.min((r.width - 60) / S.doc.w, (r.height - 110) / S.doc.h));
  }
  return S.zoom;
}

// ---------------------------------------------------------------- overlay (selection, hover, guides)
let guides = [];
function drawOverlay() {
  const ov = $("#overlay"); const doc = S.doc; if (!doc) return;
  const z = zoom(); let html = "";
  const box = (L, cls, handles) => {
    const b = bounds(cctx, L, doc); const s = L.scale || 1;
    const w = b.w * s * z, h = b.h * s * z, left = b.cx * z - w / 2, top = b.cy * z - h / 2;
    return `<div class="sel-box ${cls}" style="left:${left}px;top:${top}px;width:${w}px;height:${h}px;transform:rotate(${L.rot || 0}deg)">${handles ? `<div class="rot-line"></div><div class="handle rot" data-h="rot"></div><div class="handle nw" data-h="nw"></div><div class="handle ne" data-h="ne"></div><div class="handle sw" data-h="sw"></div><div class="handle se" data-h="se"></div>` : ""}</div>`;
  };
  const sel = layerById(S.sel), hov = layerById(S.hover);
  if (hov && hov !== sel && !hov.hidden) html += box(hov, "hover", false);
  if (sel && !sel.hidden && !S.compare) html += box(sel, "", !sel.locked);
  for (const g of guides) html += g.v != null ? `<div class="guide v" style="left:${g.v * z}px"></div>` : `<div class="guide h" style="top:${g.h * z}px"></div>`;
  if (S.compare) html += `<div class="orig-label">Original</div>`;
  ov.innerHTML = html;
}
const layerById = (id) => (S.doc && id ? S.doc.layers.find((l) => l.id === id) : null) || null;

// ---------------------------------------------------------------- hit testing + pointer
function toDoc(ev) { const r = $("#stage").getBoundingClientRect(); const z = zoom(); return { x: (ev.clientX - r.left) / z, y: (ev.clientY - r.top) / z }; }
function hit(pt) {
  const doc = S.doc; if (!doc) return null;
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const L = doc.layers[i]; if (L.hidden || L.locked) continue;
    const b = bounds(cctx, L, doc); const s = L.scale || 1; const a = -((L.rot || 0) * Math.PI) / 180;
    const dx = pt.x - b.cx, dy = pt.y - b.cy;
    const lx = (dx * Math.cos(a) - dy * Math.sin(a)) / s, ly = (dx * Math.sin(a) + dy * Math.cos(a)) / s;
    if (Math.abs(lx) > b.w / 2 || Math.abs(ly) > b.h / 2) continue;
    if (L.type === "image" && !L.cover) {
      let u = (lx + b.w / 2) / b.w; const v = (ly + b.h / 2) / b.h; if (L.flip) u = 1 - u;
      if (!alphaAt(L.key, u, v)) continue;
    }
    return L;
  }
  return null;
}

let drag = null;
$("#stageWrap").addEventListener("pointerdown", (ev) => {
  if (!S.doc || ev.button !== 0) return;
  if (ev.target.closest(".bottom-bar, .empty-card, .busy-card")) return;
  const pt = toDoc(ev);
  const h = ev.target.dataset && ev.target.dataset.h;
  let L = h ? layerById(S.sel) : hit(pt);
  if (!h) { select(L ? L.id : null); }
  if (!L || L.locked) return;
  const b = bounds(cctx, L, S.doc);
  drag = { id: L.id, mode: h || "move", start: pt, x: L.x, y: L.y, scale: L.scale || 1, rot: L.rot || 0, cx: b.cx, cy: b.cy, moved: false, before: JSON.stringify(S.doc) };
  $("#stageWrap").setPointerCapture(ev.pointerId);
  ev.preventDefault();
});
$("#stageWrap").addEventListener("pointermove", (ev) => {
  if (!S.doc) return;
  const pt = toDoc(ev);
  if (!drag) {
    const L = hit(pt); const id = L ? L.id : null;
    if (id !== S.hover) { S.hover = id; drawOverlay(); }
    return;
  }
  const L = layerById(drag.id); if (!L) return;
  drag.moved = true; guides = [];
  if (drag.mode === "move") {
    let dx = pt.x - drag.start.x, dy = pt.y - drag.start.y;
    // snap the layer centre to the canvas centre
    const ncx = drag.cx + dx, ncy = drag.cy + dy, snap = 8 / zoom();
    if (!ev.altKey) {
      if (Math.abs(ncx - S.doc.w / 2) < snap) { dx = S.doc.w / 2 - drag.cx; guides.push({ v: S.doc.w / 2 }); }
      if (Math.abs(ncy - S.doc.h / 2) < snap) { dy = S.doc.h / 2 - drag.cy; guides.push({ h: S.doc.h / 2 }); }
    }
    if (!L.cover) { L.x = Math.round(drag.x + dx); L.y = Math.round(drag.y + dy); }
  } else if (drag.mode === "rot") {
    let a = (Math.atan2(pt.y - drag.cy, pt.x - drag.cx) * 180) / Math.PI + 90;
    if (a > 180) a -= 360;
    if (!ev.altKey) { for (const s of [-180, -90, 0, 90, 180]) if (Math.abs(a - s) < 4) a = s; }
    L.rot = Math.round(a);
  } else {
    const d0 = Math.hypot(drag.start.x - drag.cx, drag.start.y - drag.cy) || 1;
    const d1 = Math.hypot(pt.x - drag.cx, pt.y - drag.cy);
    L.scale = Math.max(0.05, Math.min(10, Math.round(drag.scale * (d1 / d0) * 1000) / 1000));
  }
  draw(); renderInspectorValues();
});
$("#stageWrap").addEventListener("pointerup", () => {
  if (drag && drag.moved) { pushUndo(drag.before); changed(); }
  drag = null; guides = []; drawOverlay();
});
$("#stageWrap").addEventListener("dblclick", (ev) => {
  const L = layerById(S.sel); if (!L || L.type !== "text" || L.locked) return;
  const t = $(".ins textarea"); if (t) { t.focus(); t.select(); }
  ev.preventDefault();
});
$("#stageWrap").addEventListener("pointerleave", () => { if (S.hover) { S.hover = null; drawOverlay(); } });

// ---------------------------------------------------------------- undo / save
function pushUndo(before) { S.undo.push(before); if (S.undo.length > 120) S.undo.shift(); S.redo = []; updateUndo(); }
function snapshot() { pushUndo(JSON.stringify(S.doc)); }
function undo() { if (!S.undo.length) return; S.redo.push(JSON.stringify(S.doc)); S.doc = JSON.parse(S.undo.pop()); afterHistory(); }
function redo() { if (!S.redo.length) return; S.undo.push(JSON.stringify(S.doc)); S.doc = JSON.parse(S.redo.pop()); afterHistory(); }
function afterHistory() { if (!layerById(S.sel)) S.sel = null; S.aspect = S.doc.aspect; updateAspect(); updateUndo(); renderAll(); changed(); }
function updateUndo() { $("#undo").disabled = !S.undo.length; $("#redo").disabled = !S.redo.length; }

let saveT = 0, thumbT = 0, editVer = 0, saving = null;
function changed() {
  S.dirty = true; editVer++; $("#saved").textContent = "Saving…";
  clearTimeout(saveT); saveT = setTimeout(save, 700);
  clearTimeout(thumbT); thumbT = setTimeout(saveThumb, 4000);
  renderLayers();
}
// One PUT at a time, so an older document can never land after a newer one. Each PUT carries the edit
// version it holds; only a response for the latest version marks the ad saved. Returns false on failure.
async function save() {
  while (saving) await saving.catch(() => {});
  if (!S.ad || !S.doc || !S.dirty) return true;
  const id = S.ad.id, ver = editVer, body = JSON.stringify({ doc: S.doc });
  saving = api(`/api/ads/${id}`, { method: "PUT", body });
  try {
    await saving;
    if (S.ad && S.ad.id === id && editVer === ver) { S.dirty = false; $("#saved").textContent = "Saved"; }
    return true;
  } catch (e) { $("#saved").textContent = "Not saved"; toast("Save failed: " + e.message, true); return false; }
  finally { saving = null; }
}
async function saveThumb() {
  if (!S.ad || !S.doc) return;
  const id = S.ad.id;
  const blob = await exportBlob(0.4, "image/jpeg").catch(() => null);
  if (!blob) return;
  const r = await api(`/api/ads/${id}/thumb`, { method: "POST", body: blob }).catch(() => null);
  if (r) { const a = S.ads.find((x) => x.id === id); if (a) { a.thumb = r.thumb; renderAds(); } }
}
window.addEventListener("beforeunload", (e) => { if (S.dirty) { save(); e.preventDefault(); } });

// ---------------------------------------------------------------- selection + panels
function select(id) { S.sel = id; S.rewrite = null; renderLayers(); renderInspector(); drawOverlay(); }
function renderAll() { draw(); renderLayers(); renderInspector(); }

function renderLayers() {
  const box = $("#layers");
  if (!S.doc) { box.innerHTML = `<div class="layers-empty">No ad open.</div>`; return; }
  const ls = [...S.doc.layers].reverse();
  if (!ls.length) { box.innerHTML = `<div class="layers-empty">No layers yet. Add text or an image.</div>`; return; }
  box.innerHTML = ls.map((L) => {
    const th = L.type === "image" ? `<span class="th" style="background-image:url('/media/${esc(L.key)}')"></span>` : `<span class="th">T</span>`;
    return `<div class="lrow ${L.id === S.sel ? "on" : ""}" data-id="${L.id}" draggable="true">${th}<span class="nm ${L.hidden ? "off" : ""}">${esc(L.name || "Layer")}</span>
      <button class="tg ${L.locked ? "act" : ""}" data-act="lock" title="${L.locked ? "Unlock" : "Lock"}">${L.locked ? ICON.lock : ICON.unlock}</button>
      <button class="tg" data-act="hide" title="${L.hidden ? "Show" : "Hide"}">${L.hidden ? ICON.eyeOff : ICON.eye}</button></div>`;
  }).join("");
}
$("#layers").addEventListener("click", (ev) => {
  const row = ev.target.closest(".lrow"); if (!row) return;
  const L = layerById(row.dataset.id); if (!L) return;
  const act = ev.target.closest("[data-act]")?.dataset.act;
  if (act === "hide") { snapshot(); L.hidden = !L.hidden; draw(); changed(); return; }
  if (act === "lock") { snapshot(); L.locked = !L.locked; changed(); drawOverlay(); if (S.sel === L.id) renderInspector(); return; }
  select(L.id);
});
let dragRow = null;
$("#layers").addEventListener("dragstart", (ev) => { dragRow = ev.target.closest(".lrow")?.dataset.id; });
$("#layers").addEventListener("dragover", (ev) => { const r = ev.target.closest(".lrow"); if (!r || !dragRow) return; ev.preventDefault(); $$(".lrow").forEach((x) => x.classList.toggle("drag-over", x === r)); });
$("#layers").addEventListener("drop", (ev) => {
  const r = ev.target.closest(".lrow"); if (!r || !dragRow || r.dataset.id === dragRow) return;
  ev.preventDefault(); snapshot();
  const ls = S.doc.layers; const from = ls.findIndex((l) => l.id === dragRow); const [L] = ls.splice(from, 1);
  const to = ls.findIndex((l) => l.id === r.dataset.id); ls.splice(to + 1, 0, L);   // list is top-first: dropping on a row puts it just above
  dragRow = null; draw(); changed();
});
$("#layers").addEventListener("dragend", () => { dragRow = null; $$(".lrow").forEach((x) => x.classList.remove("drag-over")); });

const ICON = {
  eye: `<svg class="i" viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg class="i" viewBox="0 0 24 24"><path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/></svg>`,
  lock: `<svg class="i" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`,
  unlock: `<svg class="i" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/></svg>`,
  up: `<svg class="i" viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`,
  down: `<svg class="i" viewBox="0 0 24 24"><path d="M12 5v14M5 12l7 7 7-7"/></svg>`,
  dup: `<svg class="i" viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>`,
  del: `<svg class="i" viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>`,
  x: `<svg class="i" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
  spark: `<svg class="i" viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/></svg>`,
};

// ---------------------------------------------------------------- inspector
const colorField = (name, val, allowOff) => `<label class="colr ${val ? "" : "off"}" title="${allowOff ? "Click the swatch to set; × to clear" : ""}"><input type="color" data-f="${name}" value="${val || "#e8542a"}"><span class="t">${val ? esc(val) : "none"}</span>${allowOff && val ? `<span data-clear="${name}" style="margin-left:2px;cursor:pointer">×</span>` : ""}</label>`;
function renderInspector() {
  const el = $("#inspector");
  const L = layerById(S.sel);
  if (!S.doc) { el.innerHTML = `<div class="ins"><h3>Canvas</h3><div class="hint">Generate an ad or open one from “Your ads”.</div></div>`; return; }
  if (!L) {
    el.innerHTML = `<div class="ins"><h3>Canvas</h3><div class="hint">Select any layer to edit it, or add a new element.</div>
      <div class="btn-list"><button class="btn btn-outline" data-add="headline">+ Add headline</button><button class="btn btn-outline" data-add="row">+ Add benefits row</button><button class="btn btn-outline" data-add="button">+ Add CTA button</button><button class="btn btn-outline" data-add="image">+ Upload image</button></div>
      <label class="l">Background color</label>${colorField("docbg", S.doc.bg || "#111111")}
      <div class="hint" style="margin-top:16px">Drag to move · corners to resize · top dot to rotate · Backspace to delete · ⌘Z undo · ⌘D duplicate · arrows nudge · double-click text to edit</div></div>`;
    return;
  }
  if (L.locked) {
    el.innerHTML = `<div class="ins"><h3>${esc(L.name || "Layer")}</h3><div class="hint">This layer is locked. Unlock it to move, change or delete it.</div>
      <div class="btn-list"><button class="btn btn-outline" data-a="unlock">Unlock layer</button></div></div>`;
    return;
  }
  const common = `
    <label class="l">Scale <span data-v="scale">${Math.round((L.scale || 1) * 100)}%</span></label><input type="range" min="5" max="300" value="${Math.round((L.scale || 1) * 100)}" data-r="scale">
    <label class="l">Rotation <span data-v="rot">${L.rot || 0}°</span></label><input type="range" min="-180" max="180" value="${L.rot || 0}" data-r="rot">
    <label class="l">Opacity <span data-v="opacity">${Math.round((L.opacity ?? 1) * 100)}%</span></label><input type="range" min="0" max="100" value="${Math.round((L.opacity ?? 1) * 100)}" data-r="opacity">
    <div class="actions"><button class="icon-btn" data-a="up" title="Bring forward">${ICON.up}</button><button class="icon-btn" data-a="down" title="Send backward">${ICON.down}</button><button class="icon-btn" data-a="dup" title="Duplicate (⌘D)">${ICON.dup}</button><button class="icon-btn btn-danger" data-a="del" title="Delete (Backspace)">${ICON.del}</button></div>`;
  let body = "";
  if (L.type === "text") {
    const items = (L.items || []).map((it, i) => `<div class="item" data-i="${i}">
        <textarea rows="${Math.min(4, String(it.text).split("\n").length)}" data-f="text">${esc(it.text)}</textarea>
        <div class="r"><input type="number" min="6" max="400" value="${it.size}" data-f="size" title="Font size">${colorField("color", it.color)}${L.kind === "button" ? colorField("bg", it.bg) : ""}
        ${L.kind !== "row" && L.items.length > 1 ? `<button class="icon-btn x" data-del-item="${i}" title="Remove line">${ICON.x}</button>` : ""}</div>
        ${L.kind === "stack" ? `<div class="r">${String(it.text).includes("[") ? `<span class="small muted">Highlight</span>${colorField("hl", it.hl || "#e8542a")}` : ""}<span class="small muted" style="margin-left:auto">Line box</span>${colorField("bg", it.bg, true)}</div>` : ""}
      </div>`).join("");
    body = `<div class="ins"><h3>Text layer</h3>
      <label class="l">Name</label><input data-n="name" value="${esc(L.name || "")}">
      <label class="l">Font</label><div class="two"><select data-n="font">${FONTS.map((f) => `<option ${f === L.font ? "selected" : ""}>${f}</option>`).join("")}</select>
        <select data-n="weight">${[400, 500, 600, 700, 800, 900].map((w) => `<option value="${w}" ${w === L.weight ? "selected" : ""}>${{ 400: "Regular", 500: "Medium", 600: "Semibold", 700: "Bold", 800: "Extra bold", 900: "Black" }[w]}</option>`).join("")}</select></div>
      ${L.kind === "stack" ? `<label class="l">Align</label><div class="seg" data-n-seg="align">${["left", "center", "right"].map((a) => `<button data-v="${a}" class="${(L.align || "center") === a ? "on" : ""}">${a[0].toUpperCase() + a.slice(1)}</button>`).join("")}</div>` : ""}
      <label class="l">Editable text <span>${L.kind === "stack" ? "[brackets] = highlight" : L.kind === "row" ? "one column each" : ""}</span></label>
      <div class="stack" id="items">${items}</div>
      ${L.kind !== "button" ? `<button class="btn btn-ghost btn-xs" data-a="additem" style="margin-top:6px">+ Add ${L.kind === "row" ? "column" : "line"}</button>` : ""}
      ${L.kind === "row" ? `<label class="l">Width <span data-v="width">${Math.round(L.width)}px</span></label><input type="range" min="200" max="${S.doc.w * 1.2}" value="${L.width}" data-r="width"><label class="l">Dividers</label>${colorField("divider", L.divider || "#e8542a")}` : ""}
      ${L.kind === "stack" ? `<label class="l">Wrap width <span data-v="width">${Math.round(L.width || 0)}px</span></label><input type="range" min="100" max="${S.doc.w * 1.2}" value="${L.width || S.doc.w * 0.8}" data-r="width">` : ""}
      <label class="check"><input type="checkbox" data-n="shadow" ${L.shadow ? "checked" : ""}> Text shadow</label>
      <button class="btn btn-outline wide" data-a="rewrite" style="height:32px">${ICON.spark} Rewrite with AI</button>
      <div class="opts" id="opts">${S.rewrite === "loading" ? `<div class="small muted"><span class="spin" style="display:inline-block;vertical-align:middle;width:12px;height:12px"></span> Writing options…</div>` : Array.isArray(S.rewrite) ? S.rewrite.map((o, i) => `<button class="opt" data-opt="${i}">${esc(o.join("\n"))}</button>`).join("") : ""}</div>
      ${common}</div>`;
  } else {
    body = `<div class="ins"><h3>Image layer</h3>
      <label class="l">Name</label><input data-n="name" value="${esc(L.name || "")}">
      ${L.cover ? `<div class="hint" style="margin-top:8px">Fills the canvas. Scale and rotate it below.</div>` : ""}
      <div class="btn-list" style="margin-top:12px"><button class="btn btn-outline" data-a="replace">Replace image</button>
      ${!L.cover ? `<button class="btn btn-outline" data-a="cutout">Remove background <span class="muted small">≈${S.config?.cutout ?? 0.5} credits</span></button>` : ""}
      <button class="btn btn-outline" data-a="flip">Flip horizontal</button>
      ${!L.cover ? `<button class="btn btn-outline" data-a="tobg">Use as background (fill canvas)</button>` : `<button class="btn btn-outline" data-a="unbg">Free position</button>`}</div>
      ${common}</div>`;
  }
  el.innerHTML = body;
}
function renderInspectorValues() {   // cheap update while dragging
  const L = layerById(S.sel); if (!L) return;
  const set = (k, v, txt) => { const r = $(`[data-r="${k}"]`); if (r && document.activeElement !== r) r.value = v; const s = $(`[data-v="${k}"]`); if (s) s.textContent = txt; };
  set("scale", Math.round((L.scale || 1) * 100), Math.round((L.scale || 1) * 100) + "%");
  set("rot", L.rot || 0, (L.rot || 0) + "°");
}

// inspector events
const ins = $("#inspector");
let editBefore = null;
ins.addEventListener("focusin", (ev) => { if (ev.target.matches("input,textarea,select")) editBefore = JSON.stringify(S.doc); });
ins.addEventListener("pointerdown", (ev) => { if (ev.target.matches("input[type=range]")) editBefore = JSON.stringify(S.doc); });
ins.addEventListener("change", (ev) => {
  if (editBefore && editBefore !== JSON.stringify(S.doc)) pushUndo(editBefore);
  editBefore = JSON.stringify(S.doc);
  if (ev.target.matches("select, input[type=checkbox]")) renderInspector();
  changed();
});
ins.addEventListener("input", (ev) => {
  const t = ev.target; const L = layerById(S.sel);
  if (t.dataset.f === "docbg") { S.doc.bg = t.value; t.nextElementSibling.textContent = t.value; draw(); return; }
  if (!L) return;
  if (t.dataset.r) {
    const v = Number(t.value);
    if (t.dataset.r === "scale") L.scale = v / 100;
    if (t.dataset.r === "rot") L.rot = v;
    if (t.dataset.r === "opacity") L.opacity = v / 100;
    if (t.dataset.r === "width") L.width = v;
    const s = $(`[data-v="${t.dataset.r}"]`); if (s) s.textContent = t.dataset.r === "rot" ? v + "°" : t.dataset.r === "width" ? v + "px" : v + "%";
    draw(); return;
  }
  if (t.dataset.n) {
    if (t.dataset.n === "name") { L.name = t.value; renderLayers(); return; }
    if (t.dataset.n === "font") L.font = t.value;
    if (t.dataset.n === "weight") L.weight = Number(t.value);
    if (t.dataset.n === "shadow") L.shadow = t.checked;
    loadFonts([L]).then(draw); draw(); return;
  }
  const item = t.closest(".item");
  if (item && t.dataset.f) {
    const it = L.items[Number(item.dataset.i)];
    if (t.dataset.f === "text") it.text = t.value;
    else if (t.dataset.f === "size") it.size = Math.max(4, Number(t.value) || it.size);
    else { it[t.dataset.f] = t.value; const lab = t.closest(".colr"); lab.classList.remove("off"); lab.querySelector(".t").textContent = t.value; }
    draw(); return;
  }
  if (t.dataset.f === "divider") { L.divider = t.value; t.nextElementSibling.textContent = t.value; draw(); }
});
ins.addEventListener("click", async (ev) => {
  const t = ev.target.closest("button, [data-clear]"); if (!t) return;
  const L = layerById(S.sel);
  if (t.dataset.clear && L) { ev.preventDefault(); const item = t.closest(".item"); snapshot(); L.items[Number(item.dataset.i)][t.dataset.clear] = null; renderInspector(); draw(); changed(); return; }
  if (t.dataset.add) return addElement(t.dataset.add);
  if (t.closest("[data-n-seg]") && L) { snapshot(); L.align = t.dataset.v; renderInspector(); draw(); changed(); return; }
  if (t.dataset.delItem != null && L) { snapshot(); L.items.splice(Number(t.dataset.delItem), 1); renderInspector(); draw(); changed(); return; }
  if (t.dataset.opt != null && L && Array.isArray(S.rewrite)) {
    snapshot(); S.rewrite[Number(t.dataset.opt)].forEach((txt, i) => { if (L.items[i]) L.items[i].text = txt; });
    renderInspector(); draw(); changed(); return;
  }
  const a = t.dataset.a; if (!a || !L) return;
  if (a === "unlock") { snapshot(); L.locked = false; renderInspector(); drawOverlay(); changed(); return; }
  if (L.locked) return;
  if (a === "del") return deleteSel();
  if (a === "dup") return duplicateSel();
  if (a === "up" || a === "down") {
    const ls = S.doc.layers, i = ls.indexOf(L), j = a === "up" ? i + 1 : i - 1;
    if (j < 0 || j >= ls.length) return;
    snapshot(); [ls[i], ls[j]] = [ls[j], ls[i]]; draw(); changed(); return;
  }
  if (a === "additem") {
    snapshot(); const last = L.items[L.items.length - 1] || { size: 40, color: "#ffffff" };
    L.items.push({ ...clone(last), text: L.kind === "row" ? "New\nbenefit" : "NEW LINE", bg: null });
    renderInspector(); draw(); changed(); return;
  }
  if (a === "flip") { snapshot(); L.flip = !L.flip; draw(); changed(); return; }
  if (a === "tobg") { snapshot(); L.cover = true; L.scale = 1; L.rot = 0; S.doc.layers.splice(S.doc.layers.indexOf(L), 1); S.doc.layers.unshift(L); renderAll(); changed(); return; }
  if (a === "unbg") {
    snapshot(); const im = img(L.key); const r = im ? im.naturalWidth / im.naturalHeight : 1;
    L.cover = false; L.w = Math.round(S.doc.w * 0.6); L.h = Math.round(L.w / r); L.x = Math.round((S.doc.w - L.w) / 2); L.y = Math.round((S.doc.h - L.h) / 2);
    renderAll(); changed(); return;
  }
  if (a === "replace") { $("#fileReplace").click(); return; }
  if (a === "cutout") {
    t.disabled = true; t.innerHTML = `<span class="spin" style="width:12px;height:12px"></span> Removing background…`;
    try {
      const r = await api("/api/cutout", { method: "POST", body: JSON.stringify({ key: L.key, ad: S.ad?.id }) });
      snapshot(); const cx = L.x + L.w / 2, cy = L.y + L.h / 2; const s = Math.min(L.w / r.w, L.h / r.h);
      L.key = r.key; L.w = Math.round(r.w * s); L.h = Math.round(r.h * s); L.x = Math.round(cx - L.w / 2); L.y = Math.round(cy - L.h / 2);
      draw(); changed(); toast("Background removed");
    } catch (e) { toast(e.message, true); }
    renderInspector(); return;
  }
  if (a === "rewrite") {
    S.rewrite = "loading"; renderInspector();
    try { const r = await api(`/api/ads/${S.ad.id}/rewrite`, { method: "POST", body: JSON.stringify({ layer: { name: L.name, kind: L.kind, items: L.items } }) }); S.rewrite = r.options.length ? r.options : null; if (!r.options.length) toast("No options came back. Try again.", true); }
    catch (e) { S.rewrite = null; toast(e.message, true); }
    if (S.sel === L.id) renderInspector();
  }
});

// ---------------------------------------------------------------- add / delete / duplicate
function addElement(kind) {
  if (!S.doc) return;
  if (kind === "image") return $("#fileImage").click();
  const W = S.doc.w, H = S.doc.h;
  const base = { id: uid(), type: "text", font: "Montserrat", weight: 800, align: "center", x: W / 2, rot: 0, opacity: 1, scale: 1, divider: "#e8542a" };
  let L;
  if (kind === "headline") L = { ...base, name: "Headline", kind: "stack", y: Math.round(H * 0.16), width: W * 0.85, items: [{ text: "YOUR BIG HEADLINE", size: 64, color: "#ffffff", bg: null, hl: null }, { text: "WITH A [HIGHLIGHT]", size: 64, color: "#ffffff", bg: null, hl: "#e8542a" }] };
  if (kind === "row") L = { ...base, name: "Benefits", kind: "row", weight: 600, y: Math.round(H * 0.86), width: W * 0.86, items: ["Benefit\none", "Benefit\ntwo", "Benefit\nthree"].map((t) => ({ text: t, size: 30, color: "#ffffff", bg: null })) };
  if (kind === "button") L = { ...base, name: "CTA button", kind: "button", y: Math.round(H * 0.9), width: W * 0.5, items: [{ text: "SHOP NOW", size: 40, color: "#ffffff", bg: "#e8542a" }] };
  snapshot(); S.doc.layers.push(L); loadFonts([L]).then(draw); select(L.id); draw(); changed();
}
function deleteSel() { const L = layerById(S.sel); if (!L || L.locked) return; snapshot(); S.doc.layers.splice(S.doc.layers.indexOf(L), 1); select(null); draw(); changed(); }
function duplicateSel() {
  const L = layerById(S.sel); if (!L) return; snapshot();
  const c = { ...clone(L), id: uid(), name: (L.name || "Layer") + " copy" };
  if (!c.cover) { c.x += 24; c.y += 24; }
  S.doc.layers.splice(S.doc.layers.indexOf(L) + 1, 0, c); select(c.id); draw(); changed();
}

// ---------------------------------------------------------------- uploads
async function upload(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error("Pick an image file");
  return api("/api/upload", { method: "POST", body: file, headers: { "content-type": file.type } });
}
$("#addRef").onclick = () => $("#fileRefs").click();
$("#fileRefs").onchange = (ev) => { addRefs([...ev.target.files]); ev.target.value = ""; };
async function addRefs(files) {
  for (const f of files.slice(0, 6 - S.refs.length)) {
    const tmp = { key: null, url: URL.createObjectURL(f), up: true }; S.refs.push(tmp); renderRefs();
    try { const r = await upload(f); tmp.key = r.key; tmp.up = false; } catch (e) { S.refs.splice(S.refs.indexOf(tmp), 1); toast(e.message, true); }
    renderRefs();
  }
}
function renderRefs() {
  $("#refs").innerHTML = S.refs.map((r, i) => `<div class="ref ${r.up ? "up" : ""}"><img src="${r.url}" alt=""><button data-i="${i}" title="Remove">×</button></div>`).join("");
  $("#addRef").classList.toggle("hidden", S.refs.length >= 6);
  updateCost();
}
$("#refs").addEventListener("click", (ev) => { const b = ev.target.closest("button"); if (!b) return; S.refs.splice(Number(b.dataset.i), 1); renderRefs(); });
const genCard = $("#tab-create .card");
genCard.addEventListener("dragover", (ev) => { ev.preventDefault(); genCard.classList.add("dropping"); });
genCard.addEventListener("dragleave", () => genCard.classList.remove("dropping"));
genCard.addEventListener("drop", (ev) => { ev.preventDefault(); genCard.classList.remove("dropping"); addRefs([...ev.dataTransfer.files].filter((f) => f.type.startsWith("image/"))); });
document.addEventListener("paste", (ev) => {
  const files = [...(ev.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  ev.preventDefault();
  if (S.doc && !$("#tab-create").contains(document.activeElement)) addImageLayer(files[0]); else addRefs(files);
});

$("#fileImage").onchange = async (ev) => { const f = ev.target.files[0]; ev.target.value = ""; if (f) addImageLayer(f); };
$("#addImage").onclick = () => { if (S.doc) $("#fileImage").click(); };
async function addImageLayer(file) {
  if (!S.doc) return;
  try {
    const r = await upload(file);
    const W = S.doc.w, H = S.doc.h; const s = Math.min((W * 0.5) / r.w, (H * 0.5) / r.h, 1);
    const L = { id: uid(), name: file.name.replace(/\.[^.]+$/, "").slice(0, 40) || "Image", type: "image", key: r.key, w: Math.round(r.w * s), h: Math.round(r.h * s), rot: 0, opacity: 1, scale: 1 };
    L.x = Math.round((W - L.w) / 2); L.y = Math.round((H - L.h) / 2);
    snapshot(); S.doc.layers.push(L); select(L.id); draw(); changed();
  } catch (e) { toast(e.message, true); }
}
$("#fileReplace").onchange = async (ev) => {
  const f = ev.target.files[0]; ev.target.value = ""; const L = layerById(S.sel); if (!f || !L) return;
  try {
    const r = await upload(f); snapshot();
    if (!L.cover) { const cx = L.x + L.w / 2, cy = L.y + L.h / 2; const s = Math.min(L.w / r.w, L.h / r.h); L.w = Math.round(r.w * s); L.h = Math.round(r.h * s); L.x = Math.round(cx - L.w / 2); L.y = Math.round(cy - L.h / 2); }
    L.key = r.key; draw(); renderLayers(); changed();
  } catch (e) { toast(e.message, true); }
};

// ---------------------------------------------------------------- generate / split
$("#generate").onclick = async () => {
  const prompt = $("#prompt").value.trim();
  if (S.refs.some((r) => r.up)) return toast("Wait for the images to finish uploading", true);
  if (!prompt && !S.refs.length) { $("#prompt").focus(); return toast("Describe the ad or add a reference image", true); }
  $("#generate").disabled = true;
  try {
    const r = await api("/api/ads", { method: "POST", body: JSON.stringify({ mode: "generate", prompt, refs: S.refs.map((x) => x.key).filter(Boolean), aspect: S.aspect, model: $("#model").value }) });
    S.ads.unshift(r.ad); renderAds(); await openAd(r.ad.id);
  } catch (e) { toast(e.message, true); }
  $("#generate").disabled = false;
};
$("#splitBtn").onclick = () => $("#fileSplit").click();
$("#fileSplit").onchange = async (ev) => {
  const f = ev.target.files[0]; ev.target.value = ""; if (!f) return;
  try {
    toast("Uploading the ad…");
    const up = await upload(f);
    const r = await api("/api/ads", { method: "POST", body: JSON.stringify({ mode: "split", source: up.key, model: $("#model").value }) });
    S.ads.unshift(r.ad); renderAds(); await openAd(r.ad.id);
  } catch (e) { toast(e.message, true); }
};
$("#newBlank").onclick = async () => { const r = await api("/api/ads", { method: "POST", body: JSON.stringify({ mode: "blank", aspect: S.aspect }) }); S.ads.unshift(r.ad); renderAds(); openAd(r.ad.id); };
$("#addTextL").onclick = () => addElement("headline");
$("#retry").onclick = async () => { if (!S.ad) return; await api(`/api/ads/${S.ad.id}/retry`, { method: "POST" }); openAd(S.ad.id); };

function updateCost() {
  if (!S.config) return;
  const m = S.config.models.find((x) => x.id === $("#model").value) || S.config.models[0];
  const n = m.credits * 2 + S.config.cutout + 0.5;
  $("#cost").textContent = `≈ ${Math.round(n)} credits per ad (2 ${m.label} images, cutout, copy)`;
}
$("#model").onchange = updateCost;

// ---------------------------------------------------------------- ads list + opening
function renderAds() {
  $("#adsCount").textContent = S.ads.length ? S.ads.length : "";
  $("#adsList").innerHTML = S.ads.map((a) => {
    const st = a.status === "done" ? `${a.aspect} · ${new Date(a.updated_at || a.created_at).toLocaleDateString()}${a.credits ? ` · ${a.credits} cr` : ""}`
      : a.status === "error" ? "Failed" : (a.stage || "Queued") + "…";
    return `<div class="ad-card ${S.ad && S.ad.id === a.id ? "on" : ""}" data-id="${a.id}"><div class="im" style="${a.thumb ? `background-image:url('${a.thumb}')` : ""}">${a.thumb ? "" : a.status === "done" ? "" : '<span class="spin"></span>'}</div>
      <div class="t">${esc(a.title)}</div><div class="s ${a.status === "error" ? "err" : ""}">${esc(st)}</div><button class="del" data-del="${a.id}" title="Delete">${ICON.del}</button></div>`;
  }).join("") || `<div class="layers-empty">No ads yet.</div>`;
}
$("#adsList").addEventListener("click", async (ev) => {
  const d = ev.target.closest("[data-del]");
  if (d) { ev.stopPropagation(); if (!confirm("Delete this ad?")) return; await api(`/api/ads/${d.dataset.del}`, { method: "DELETE" }); S.ads = S.ads.filter((a) => a.id !== Number(d.dataset.del)); if (S.ad && S.ad.id === Number(d.dataset.del)) closeAd(); renderAds(); return; }
  const c = ev.target.closest(".ad-card"); if (c) openAd(Number(c.dataset.id));
});

let pollT = 0, busyStart = 0;
async function openAd(id) {
  // The ad already open in the editor: keep the copy in memory (it may hold edits not saved yet), save it.
  if (S.ad && S.ad.id === id && S.doc) { if (S.dirty) { clearTimeout(saveT); await save(); } return; }
  clearTimeout(saveT);
  if (S.dirty && S.ad && !(await save()) && !confirm("Your last changes to this ad are not saved. Open the other ad and lose them?")) return;
  clearTimeout(pollT);
  if (!S.ad || S.ad.id !== id) { S.undo = []; S.redo = []; updateUndo(); setCompare(false); }
  const { ad } = await api(`/api/ads/${id}`);
  S.ad = ad; location.hash = "#/ad/" + id;
  $("#title").value = ad.title || "";
  const row = S.ads.find((a) => a.id === id); if (row) Object.assign(row, { status: ad.status, stage: ad.stage, title: ad.title, thumb: ad.thumb || row.thumb });
  renderAds();
  $("#empty").classList.add("hidden");
  $("#errBox").classList.toggle("hidden", ad.status !== "error");
  if (ad.status === "error") { $("#errText").textContent = ad.error || ""; }
  if (ad.status === "queued" || ad.status === "running") {
    S.doc = null; S.sel = null; draw(); renderLayers(); renderInspector();
    if (!busyStart || S.busyId !== id) { busyStart = Date.now(); S.busyId = id; }
    $("#busy").classList.remove("hidden"); $("#busyText").textContent = (ad.stage || "Waiting") + "…";
    $("#busyTime").textContent = Math.round((Date.now() - busyStart) / 1000) + "s";
    pollT = setTimeout(() => { if (S.ad && S.ad.id === id) openAd(id); }, 2000);
    return;
  }
  $("#busy").classList.add("hidden"); busyStart = 0;
  if (ad.status === "error") { S.doc = null; draw(); renderLayers(); renderInspector(); return; }
  S.doc = ad.doc; S.aspect = ad.doc.aspect || ad.aspect; S.sel = null; S.undo = []; S.redo = []; S.dirty = false; S.fit = true; setCompare(false);
  $("#saved").textContent = ""; $("#origImg").src = ad.original || ""; $("#compare").disabled = !ad.original;
  if (ad.warning) toast(ad.warning, true);
  updateAspect(); updateUndo();
  await loadFonts(S.doc.layers);
  if (applyFit()) { S.dirty = true; editVer++; await save(); saveThumb(); }
  else if (!row || !row.thumb || row.thumb === ad.original) saveThumb();
  renderAll();
}
function closeAd() { S.ad = null; S.doc = null; S.sel = null; location.hash = ""; $("#title").value = ""; $("#empty").classList.remove("hidden"); renderAll(); }

// First open of a fresh ad: scale each text block to the box the model saw.
function applyFit() {
  let any = false;
  for (const L of S.doc.layers) {
    if (L.type !== "text" || !L.fit) continue;
    const lay = layoutText(cctx, L);
    let s = Math.min(L.fit.h * 1.05 / lay.h, L.kind === "row" ? 9 : L.fit.w * 1.04 / lay.w);
    if (L.kind === "row" && lay.cols) for (const c of lay.cols) s = Math.min(s, Math.max(1, (L.width / lay.cols.length) * 0.92 / c.maxW));
    s = Math.max(0.5, Math.min(1.8, s));
    if (Math.abs(s - 1) > 0.04) for (const it of L.items) it.size = Math.max(6, Math.round(it.size * s));
    if (L.kind === "stack") L.width = Math.max(L.width || 0, Math.round(L.fit.w * 1.08));
    delete L.fit; any = true;
  }
  return any;
}
async function loadFonts(layers) {
  const want = new Set();
  for (const L of layers) if (L.type === "text") for (const it of L.items || []) want.add(`${L.weight || 700} ${Math.round(it.size) || 40}px "${L.font}"`);
  await Promise.all([...want].map((f) => document.fonts.load(f).catch(() => {})));
}
document.fonts.addEventListener?.("loadingdone", draw);
window.addEventListener("hashchange", () => {
  const m = location.hash.match(/#\/ad\/(\d+)/);
  if (m && (!S.ad || S.ad.id !== Number(m[1]))) openAd(Number(m[1])).catch(() => toast("Could not open that ad", true));
});

// ---------------------------------------------------------------- aspect, zoom, compare, export
function updateAspect() { $$("#aspect button").forEach((b) => b.classList.toggle("on", b.dataset.a === S.aspect)); }
$("#aspect").addEventListener("click", (ev) => {
  const a = ev.target.dataset.a; if (!a) return;
  S.aspect = a; updateAspect();
  if (!S.doc || S.doc.aspect === a) return;
  snapshot();
  const [W, H] = SIZES[a]; const ry = H / S.doc.h;
  for (const L of S.doc.layers) {
    if (L.type === "image" && !L.cover) { const cy = (L.y + L.h / 2) * ry; L.y = Math.round(cy - L.h / 2); }
    if (L.type === "text") L.y = Math.round(L.y * ry);
  }
  S.doc.w = W; S.doc.h = H; S.doc.aspect = a; draw(); changed();
});
$("#zoomFit").onclick = () => { S.fit = true; draw(); $("#zoomFit").textContent = "Fit"; };
const setZoom = (f) => { S.zoom = Math.max(0.1, Math.min(3, zoom() * f)); S.fit = false; $("#zoomFit").textContent = Math.round(S.zoom * 100) + "%"; draw(); };
$("#zoomIn").onclick = () => setZoom(1.2); $("#zoomOut").onclick = () => setZoom(1 / 1.2);
$("#stageWrap").addEventListener("wheel", (ev) => { if (!ev.ctrlKey && !ev.metaKey) return; ev.preventDefault(); setZoom(ev.deltaY < 0 ? 1.08 : 1 / 1.08); }, { passive: false });
$("#checker").onclick = () => { S.checker = !S.checker; $("#checker").classList.toggle("on", S.checker); draw(); };
function setCompare(on) { S.compare = on && !!(S.ad && S.ad.original); $("#origImg").classList.toggle("hidden", !S.compare); $("#compare").classList.toggle("on", S.compare); drawOverlay(); }
$("#compare").onclick = () => setCompare(!S.compare);
window.addEventListener("resize", draw);

async function exportBlob(scale = 1, type = "image/png") {
  const doc = S.doc; const c = document.createElement("canvas");
  c.width = Math.round(doc.w * scale); c.height = Math.round(doc.h * scale);
  const ctx = c.getContext("2d");
  const keep = S.checker; S.checker = false;
  await loadFonts(doc.layers);
  for (const L of doc.layers) if (L.type === "image" && !img(L.key)) await new Promise((r) => { const e = images.get(L.key); e.el.addEventListener("load", r, { once: true }); e.el.addEventListener("error", r, { once: true }); setTimeout(r, 8000); });
  renderDoc(ctx, doc, scale); S.checker = keep;
  return new Promise((r) => c.toBlob(r, type, 0.9));
}
$("#export").onclick = async () => {
  if (!S.doc) return;
  const blob = await exportBlob(1);
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
  a.download = (($("#title").value || "ad").replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "") || "ad") + `-${S.doc.w}x${S.doc.h}.png`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`Exported ${S.doc.w}×${S.doc.h} PNG`);
};
$("#title").addEventListener("change", async () => {
  if (!S.ad) return; const title = $("#title").value.trim() || "Untitled ad";
  await api(`/api/ads/${S.ad.id}`, { method: "PUT", body: JSON.stringify({ title }) });
  const a = S.ads.find((x) => x.id === S.ad.id); if (a) { a.title = title; renderAds(); }
});

// ---------------------------------------------------------------- keys
document.addEventListener("keydown", (ev) => {
  const typing = ev.target.matches("input:not([type=range]):not([type=checkbox]):not([type=color]), textarea, select");
  const mod = ev.metaKey || ev.ctrlKey;
  if (mod && ev.key.toLowerCase() === "z" && !typing) { ev.preventDefault(); ev.shiftKey ? redo() : undo(); return; }
  if (mod && ev.key.toLowerCase() === "y" && !typing) { ev.preventDefault(); redo(); return; }
  if (typing) return;
  if (mod && ev.key.toLowerCase() === "d") { ev.preventDefault(); duplicateSel(); return; }
  if (ev.key === "Backspace" || ev.key === "Delete") { if (S.sel) { ev.preventDefault(); if (layerById(S.sel)?.locked) toast("Unlock the layer first"); else deleteSel(); } return; }
  if (ev.key === "Escape") { select(null); setCompare(false); return; }
  if (ev.key === "c" && !mod) { setCompare(true); return; }
  const L = layerById(S.sel);
  if (L && !L.cover && !L.locked && ev.key.startsWith("Arrow")) {
    ev.preventDefault(); const d = ev.shiftKey ? 10 : 1;
    if (!S.nudge) { snapshot(); S.nudge = true; }
    if (ev.key === "ArrowLeft") L.x -= d; if (ev.key === "ArrowRight") L.x += d; if (ev.key === "ArrowUp") L.y -= d; if (ev.key === "ArrowDown") L.y += d;
    draw(); clearTimeout(S.nudgeT); S.nudgeT = setTimeout(() => { S.nudge = false; changed(); }, 400);
  }
});
document.addEventListener("keyup", (ev) => { if (ev.key === "c" && !ev.target.matches("input,textarea,select")) setCompare(false); });

// ---------------------------------------------------------------- tabs, toast, boot
$$(".tabs button").forEach((b) => b.onclick = () => {
  $$(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  $("#tab-create").classList.toggle("hidden", b.dataset.tab !== "create"); $("#tab-ads").classList.toggle("hidden", b.dataset.tab !== "ads");
});
let toastT = 0;
function toast(msg, bad) { const t = $("#toast"); t.textContent = msg; t.className = "toast" + (bad ? " bad" : ""); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add("hidden"), bad ? 6000 : 3000); }

async function refreshAds() {
  try {
    const { ads } = await api("/api/ads");
    const map = new Map(S.ads.map((a) => [a.id, a]));
    S.ads = ads.map((a) => ({ ...a, thumb: a.thumb || map.get(a.id)?.thumb }));
    renderAds();
  } catch { /* offline */ }
}
async function boot() {
  S.config = await api("/api/config");
  $("#model").innerHTML = S.config.models.map((m) => `<option value="${m.id}">${m.label} · ${m.credits} cr / image</option>`).join("");
  updateCost(); updateAspect(); updateUndo(); renderRefs();
  await refreshAds();
  setInterval(() => { if (S.ads.some((a) => a.status === "queued" || a.status === "running")) refreshAds(); }, 4000);
  const m = location.hash.match(/#\/ad\/(\d+)/);
  const first = m ? Number(m[1]) : S.ads.find((a) => a.status !== "error")?.id;
  if (first) await openAd(first).catch(() => closeAd()); else closeAd();
}
boot();
