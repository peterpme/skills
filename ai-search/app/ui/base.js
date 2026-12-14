Object.assign(P, {
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  key: '<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>',
  home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  trend: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  chart: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
  activity: '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  printer: '<path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6"/><rect x="6" y="14" width="12" height="8" rx="1"/>',
  gap: '<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3"/><path d="m15 9 6-6"/>',
  ext: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  db: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/>',
});
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (n, cls = "") => `<svg class="i ${cls}" viewBox="0 0 24 24">${P[n] || ""}</svg>`;
function hydrate(root = document) {
  root.querySelectorAll("[data-i]").forEach((el) => {
    if (el.tagName === "I") { el.outerHTML = ic(el.dataset.i, el.className); return; }
    if (!el.querySelector("svg.i")) el.insertAdjacentHTML("afterbegin", ic(el.dataset.i));
  });
}
const S = window.S = { meta: null, projects: [], pid: null, token: 0, sel: null };

async function api(path, opts = {}) {
  const r = await fetch(path, { method: opts.method || (opts.body ? "POST" : "GET"), headers: opts.body ? { "content-type": "application/json" } : {}, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function toast(msg, ms = 3000, err = false) {
  const el = document.createElement("div");
  el.className = "toast" + (err ? " err" : "");
  el.innerHTML = ic(err ? "alert" : "check") + `<span>${esc(msg)}</span>`;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), ms);
}
const fail = (e) => toast(e.message || String(e), 5000, true);
function ask({ title, desc = "", body = "", ok = "Continue", danger = false, read = null }) {
  return new Promise((resolve) => {
    const d = $("#dialog"), sh = $("#dshade");
    d.innerHTML = `<h3>${esc(title)}</h3>${desc ? `<p>${esc(desc)}</p>` : ""}${body}<div class="ft"><button class="btn btn-outline" id="dlg_no">Cancel</button><button class="btn ${danger ? "btn-destructive" : "btn-primary"}" id="dlg_ok">${esc(ok)}</button></div>`;
    hydrate(d);
    d.classList.add("on"); sh.classList.add("on");
    const done = (v) => { d.classList.remove("on"); sh.classList.remove("on"); resolve(v); };
    $("#dlg_no").onclick = () => done(null);
    sh.onclick = () => done(null);
    $("#dlg_ok").onclick = () => done(read ? read(d) : true);
    const first = d.querySelector("input,textarea,select");
    (first || $("#dlg_ok")).focus();
  });
}
function openDrawer(title, body, foot = "", desc = "") { $("#dtitle").textContent = title; $("#ddesc").textContent = desc; $("#ddesc").style.display = desc ? "" : "none"; $("#dbody").innerHTML = body; $("#dfoot").innerHTML = foot; $("#dfoot").style.display = foot ? "" : "none"; hydrate($("#drawer")); $("#drawer").classList.add("on"); $("#shade").classList.add("on"); $("#dbody").scrollTop = 0; }
function closeDrawer() { $("#drawer").classList.remove("on"); $("#shade").classList.remove("on"); }
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });
function menu(e, items) {
  e.stopPropagation();
  const m = $("#menu");
  m.innerHTML = items.map((it, i) => it === "-" ? "<hr>" : it.label ? `<div class="ml">${esc(it.label)}</div>` : `<div class="mi" data-k="${i}">${it.icon ? ic(it.icon) : ""}${esc(it.t)}</div>`).join("");
  m.querySelectorAll(".mi").forEach((el) => { el.onclick = () => { m.classList.remove("on"); items[el.dataset.k].fn(); }; });
  const r = e.currentTarget.getBoundingClientRect();
  m.style.left = Math.min(r.left, innerWidth - 240) + "px"; m.style.top = r.bottom + 4 + "px";
  m.classList.add("on");
}
document.addEventListener("click", () => $("#menu").classList.remove("on"));

// ---------- formatting ----------
const n = (x) => (x == null || x === "" ? "—" : Number(x).toLocaleString());
const n1 = (x) => (x == null ? "—" : (Math.round(x * 10) / 10).toLocaleString());
const cr = (x) => (x == null ? "—" : x > 0 && x < 0.01 ? "<0.01" : (Math.round(x * 100) / 100).toLocaleString());
const money = (x) => (x == null ? "—" : "$" + Number(x).toLocaleString(undefined, { maximumFractionDigits: Number(x) < 10 ? 2 : 0 }));
const cpc = (x) => (x == null ? "—" : "$" + Number(x).toFixed(2));
const plural = (k, one, many) => `${n(k)} ${Number(k) === 1 ? one : many || one + "s"}`;
const shortDate = (d) => new Date(d + (String(d).length === 10 ? "T12:00:00" : "")).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
const ago = (t) => { if (!t) return ""; const s = (Date.now() - new Date(t)) / 1000; return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`; };
const kdCls = (v) => (v < 30 ? "kd-g" : v < 50 ? "kd-y" : v < 70 ? "kd-o" : "kd-r"); // not "r": clay-tables uses .r for grid rows
const kdWord = (v) => (v < 15 ? "Easy" : v < 30 ? "Fairly easy" : v < 50 ? "Medium" : v < 70 ? "Hard" : "Very hard");
const kdB = (v) => v == null ? '<span class="s">—</span>' : `<span class="kd ${kdCls(v)}" title="${kdWord(v)}">${v}</span>`;
const intentB = (v) => v ? `<span class="it ${v[0]}" title="${esc(v)}">${v[0].toUpperCase()}</span>` : '<span class="s">—</span>';
const aioTag = (on) => (on ? '<span class="tag" title="Google shows an AI Overview for this keyword">AIO</span>' : "");
const chg = (v) => v == null || v === 0 ? '<span class="s">—</span>' : `<span class="chg ${v > 0 ? "up" : "down"}">${v > 0 ? "▲" : "▼"} ${Math.abs(v)}</span>`;
// Change pill. invert: lower is better (positions).
const delta = (cur, prev, invert = false) => {
  if (cur == null || prev == null || prev === 0) return "";
  const p = invert ? Math.round((prev - cur) * 10) / 10 : pct(cur, prev);
  if (!p) return `<span class="pill">0${invert ? "" : "%"}</span>`;
  const good = p > 0;
  const txt = invert ? `${cur < prev ? "▲" : "▼"} ${Math.abs(p)}` : `${p > 0 ? "+" : "−"}${Math.abs(p)}%`;
  return `<span class="pill ${good ? "up" : "down"}">${txt}</span>`;
};
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u || ""; } };
const pathOf = (u) => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u || ""; } };
const link = (u, label) => u ? `<a class="lnk${label ? "" : " url"}" href="${esc(u)}" target="_blank" rel="noopener noreferrer" title="${esc(u)}">${esc(label || pathOf(u))}</a>` : '<span class="s">—</span>';
function spark(a, w = 84, h = 22, color = "var(--primary)") {
  const v = (a || []).map((x) => (x == null ? null : Number(x)));
  const nums = v.filter((x) => x != null);
  if (nums.length < 2) return '<span class="s">—</span>';
  const max = Math.max(...nums), min = Math.min(...nums), span = max - min || 1;
  const pts = v.map((x, i) => x == null ? null : `${(i / (v.length - 1)) * w},${h - 2 - ((x - min) / span) * (h - 4)}`).filter(Boolean).join(" ");
  return `<svg class="spark" width="${w}" height="${h}"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
}
// Rank history: lower is better, so flip it.
const rankSpark = (hist) => spark((hist || []).map(([, p]) => (p == null ? null : 101 - p)));
function setSel(sel, val, label) {
  if (!sel || val == null) return;
  val = String(val);
  if (![...sel.options].some((o) => o.value === val)) sel.add(new Option(label || val, val));
  sel.value = val;
}
const stat = (l, v, s = "", tip = "") => `<div class="stat"${tip ? ` title="${esc(tip)}"` : ""}><div class="l">${l}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ""}</div>`;
const nothing = (t) => `<div class="nothing">${ic("alert", "sm")}<span>${t}</span></div>`;
const more = (href, t = "View all") => `<a class="btn btn-ghost btn-xs noprint" style="margin-left:auto" href="${href}">${t}${ic("arrow", "sm")}</a>`;
// KPI strips: even rows (7 cells → 4 + 3, never 6 + 1).
function polish(root = document) {
  root.querySelectorAll(".stats").forEach((el) => {
    const k = el.children.length, rows = Math.ceil(k / 6), cols = Math.ceil(k / rows);
    el.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    const gap = rows * cols - k;
    if (gap && el.lastElementChild) el.lastElementChild.style.gridColumn = `span ${gap + 1}`;
  });
  root.querySelectorAll(".achart[data-pts]").forEach(mountChart);
  hydrate(root);
}
// Responsive area chart with y grid, date ticks and a hover readout. pts: [[label, value], …]
const areaChart = (pts, unit = "") => `<div class="achart" data-pts="${esc(JSON.stringify(pts))}" data-unit="${esc(unit)}"></div>`;
function mountChart(el) {
  const pts = JSON.parse(el.dataset.pts || "[]"); el.removeAttribute("data-pts");
  if (pts.length < 2) { el.innerHTML = nothing("Not enough days yet."); el.style.height = "auto"; return; }
  const max = Math.max(...pts.map((p) => p[1]), 1);
  const step = Math.pow(10, Math.floor(Math.log10(max))), top = Math.ceil(max / step) * step || 1;
  const W = 1000, H = 100, x = (i) => (i / (pts.length - 1)) * W, y = (v) => H - (v / top) * H;
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const xt = [0, Math.round((pts.length - 1) / 3), Math.round(((pts.length - 1) * 2) / 3), pts.length - 1];
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="ag" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff7700" stop-opacity=".16"/><stop offset="1" stop-color="#ff7700" stop-opacity="0"/></linearGradient></defs>
    ${ticks.map((t) => `<line x1="0" x2="${W}" y1="${H - t * H}" y2="${H - t * H}" stroke="${t ? "#f0f0f2" : "#e4e4e7"}" stroke-width="1" vector-effect="non-scaling-stroke"/>`).join("")}
    <polygon points="0,${H} ${line} ${W},${H}" fill="url(#ag)"/><polyline points="${line}" fill="none" stroke="#ff7700" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>
    ${ticks.map((t) => `<span class="yl" style="top:calc(8px + ${(1 - t)} * (100% - 34px))">${n(Math.round(top * t))}</span>`).join("")}
    ${xt.map((i, j) => `<span class="xl" style="left:calc(44px + ${i / (pts.length - 1)} * (100% - 44px));transform:translateX(${j === 0 ? "0" : j === xt.length - 1 ? "-100%" : "-50%"})">${esc(shortDate(pts[i][0]))}</span>`).join("")}
    <div class="vl"></div><div class="tip"></div>`;
  const svg = $("svg", el), vl = $(".vl", el), tip = $(".tip", el);
  el.onmousemove = (e) => {
    const r = svg.getBoundingClientRect(); const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const i = Math.round(f * (pts.length - 1)), px = r.left - el.getBoundingClientRect().left + (i / (pts.length - 1)) * r.width;
    vl.style.display = tip.style.display = "block"; vl.style.left = px + "px"; tip.style.left = Math.max(60, Math.min(el.clientWidth - 60, px)) + "px";
    tip.innerHTML = `<span class="muted">${esc(shortDate(pts[i][0]))}</span> · <b>${n(pts[i][1])}</b> ${esc(el.dataset.unit)}`;
  };
  el.onmouseleave = () => { vl.style.display = tip.style.display = "none"; };
}
const hbars = (items, max) => items.map(([t, v, you]) => `<div class="hbar"><span class="t" title="${esc(t)}">${esc(t)}</span><span class="tr2"><i class="${you ? "you" : ""}" style="width:${max ? Math.max(2, (v / max) * 100) : 0}%"></i></span><span class="n">${n(v)}</span></div>`).join("");
function tabs(el, names, cur, onPick) {
  el.innerHTML = `<div class="tabs">${names.map(([k, t]) => `<span class="tab ${k === cur ? "on" : ""}" data-k="${k}">${t}</span>`).join("")}</div>`;
  el.querySelectorAll(".tab").forEach((t) => { t.onclick = () => { el.querySelectorAll(".tab").forEach((x) => x.classList.toggle("on", x === t)); onPick(t.dataset.k); }; });
  onPick(cur);
}

// ---------- virtualized data grid ----------
const dash = (h) => (h === "—" || h === "<span>—</span>" ? '<span class="s">—</span>' : h);
function grid(el, o) {
  const ROW = 36;
  const st = { rows: o.rows || [], view: [], sort: o.sort || null, q: "", sel: new Set() };
  const cols = (o.select ? [{ k: "__sel", t: "", w: 40, f: () => "" }] : []).concat(o.cols);
  const total = cols.reduce((s, c) => s + (c.w || 140), 0);
  const val = (c, r) => (c.v ? c.v(r) : r[c.k]);
  const keyOf = o.key || ((r) => r.keyword || r.url || r.domain || JSON.stringify(r));
  el.innerHTML = `<div class="dg"><div class="dg-tools">${o.search === false ? `<b style="font-size:14px;padding-left:6px">${esc(o.title || "")}</b>` : `<div class="search"><i data-i="search" class="sm"></i><input class="q" placeholder="Filter rows…"></div>`}<span class="grow"></span>${o.tools || ""}<button class="btn btn-ghost btn-sm" data-csv><i data-i="download"></i>Export CSV</button></div>
    <div class="dg-scroll"><div class="hdr" style="width:${total}px;min-width:100%">${cols.map((c, i) => `<div class="h ${c.num ? "num" : ""}" data-c="${i}" title="${esc(c.tip || c.t)}" style="width:${c.w || 140}px;${i === cols.length - 1 ? "flex:1;" : ""}${c.k === "__sel" ? "justify-content:center;padding:0;" : ""}">${c.k === "__sel" ? `<input type="checkbox" data-all>` : c.num ? `<span data-ar></span><span class="nm" style="flex:none">${esc(c.t)}</span>` : `<span class="nm" style="flex:none">${esc(c.t)}</span><span data-ar></span>`}</div>`).join("")}</div><div class="bd" style="position:relative"></div></div>
    <div class="dg-foot"><span data-cnt></span><span data-foot></span><span class="grow"></span><span data-selinfo></span></div></div>`;
  hydrate(el);
  const sc = $(".dg-scroll", el), bd = $(".bd", el);
  const apply = () => {
    const q = st.q.toLowerCase();
    let v = q ? st.rows.filter((r) => cols.some((c) => c.k !== "__sel" && String(val(c, r) ?? "").toLowerCase().includes(q))) : st.rows.slice();
    if (st.sort) {
      const c = cols.find((x) => x.k === st.sort.k); const d = st.sort.dir;
      if (c) v.sort((a, b) => { const x = val(c, a), y = val(c, b); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * d; });
    }
    st.view = v;
    const h = Math.min(Math.max(v.length, 2) * ROW + 41, o.height || Math.max(380, innerHeight - 250));
    sc.style.height = h + "px";
    bd.style.height = Math.max(v.length, 2) * ROW + "px";
    $("[data-cnt]", el).textContent = `${v.length.toLocaleString()}${v.length !== st.rows.length ? ` of ${st.rows.length.toLocaleString()}` : ""} ${v.length === 1 ? "row" : "rows"}`;
    el.querySelectorAll(".h[data-c]").forEach((h) => { const c = cols[h.dataset.c]; const on = st.sort && st.sort.k === c.k; h.classList.toggle("sorted", !!on); const ar = $("[data-ar]", h); if (ar) ar.textContent = on ? (st.sort.dir > 0 ? "↑" : "↓") : ""; });
    $("[data-foot]", el).textContent = o.foot ? " · " + o.foot(v) : "";
    paint(true);
  };
  let lastRange = "";
  const paint = (force) => {
    const top = Math.max(0, sc.scrollTop - 40), hgt = sc.clientHeight;
    const a = Math.max(0, Math.floor(top / ROW) - 8), b = Math.min(st.view.length, Math.ceil((top + hgt) / ROW) + 8);
    const rk = a + ":" + b;
    if (!force && rk === lastRange) return;
    lastRange = rk;
    let h = st.view.length ? "" : `<div class="nodata">${esc(o.empty || (st.q ? "No rows match the filter." : "No rows."))}</div>`;
    for (let i = a; i < b; i++) {
      const r = st.view[i], k = keyOf(r);
      h += `<div class="r ${o.onRow ? "click" : ""} ${st.sel.has(k) ? "sel" : ""}" data-ri="${i}" style="top:${i * ROW}px;width:${total}px;min-width:100%">${cols.map((c, j) => `<div class="c ${c.num ? "num2" : ""} ${c.k === "__sel" ? "sel0" : ""}" style="width:${c.w || 140}px;${j === cols.length - 1 ? "flex:1;" : ""}${c.num ? "justify-content:flex-end;" : ""}">${c.k === "__sel" ? `<input type="checkbox" data-s="${i}" ${st.sel.has(k) ? "checked" : ""}>` : dash(c.f ? c.f(r, i) : `<span>${esc(val(c, r) ?? "")}</span>`)}</div>`).join("")}</div>`;
    }
    bd.innerHTML = h;
  };
  sc.addEventListener("scroll", () => paint(false));
  const inp = $(".search input.q", el);
  if (inp) inp.oninput = () => { st.q = inp.value; apply(); };
  el.querySelectorAll(".h[data-c]").forEach((h) => h.onclick = (e) => {
    const c = cols[h.dataset.c]; if (c.k === "__sel" || c.nosort) return;
    st.sort = st.sort && st.sort.k === c.k ? { k: c.k, dir: -st.sort.dir } : { k: c.k, dir: c.num ? -1 : 1 };
    apply();
  });
  const selChanged = () => {
    $("[data-selinfo]", el).textContent = st.sel.size ? `${st.sel.size} selected` : "";
    const bulk = $("#bulk");
    if (st.sel.size && o.bulk) {
      S.sel = { rows: () => st.rows.filter((r) => st.sel.has(keyOf(r))), clear: () => { st.sel.clear(); selChanged(); paint(true); } };
      $("#bulkn").textContent = `${st.sel.size} selected`;
      $("#bulkacts").innerHTML = o.bulk.map((b, i) => `<button class="btn btn-outline btn-sm" data-b="${i}">${ic(b.icon || "plus")}${esc(b.t)}</button>`).join("");
      $("#bulkacts").querySelectorAll("[data-b]").forEach((x) => x.onclick = (e) => o.bulk[x.dataset.b].fn(S.sel.rows(), e));
      bulk.classList.add("on");
    } else bulk.classList.remove("on");
  };
  const all = $("[data-all]", el);
  if (all) all.onclick = (e) => { e.stopPropagation(); if (all.checked) st.view.forEach((r) => st.sel.add(keyOf(r))); else st.sel.clear(); selChanged(); paint(true); };
  bd.addEventListener("click", (e) => {
    const cb = e.target.closest("[data-s]");
    if (cb) { const r = st.view[cb.dataset.s], k = keyOf(r); cb.checked ? st.sel.add(k) : st.sel.delete(k); selChanged(); paint(true); e.stopPropagation(); return; }
    if (e.target.closest("a,button,input")) return;
    const row = e.target.closest(".r");
    if (row && o.onRow) o.onRow(st.view[row.dataset.ri]);
  });
  $("[data-csv]", el).onclick = () => {
    const cs = cols.filter((c) => c.k !== "__sel");
    const cell = (x) => { const s = Array.isArray(x) ? x.join(" ") : typeof x === "object" && x ? JSON.stringify(x) : String(x ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const csv = [cs.map((c) => cell(c.t)).join(","), ...st.view.map((r) => cs.map((c) => cell(c.csv ? c.csv(r) : val(c, r))).join(","))].join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = (o.csv || "export") + ".csv"; a.click();
  };
  apply();
  return { set: (rows) => { st.rows = rows; apply(); }, rows: () => st.rows };
}
function clearSel() { if (S.sel) S.sel.clear(); $("#bulk").classList.remove("on"); }
