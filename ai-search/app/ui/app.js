// ---------- AI Search pages ----------
Object.assign(P, {
  bolt: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
  smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/>',
  msg: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  bulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
});
const ENG_COLOR = { chatgpt: "#10a37f", aio: "#4285f4", aimode: "#ea4335", gemini: "#8e44ad", copilot: "#0078d4", perplexity: "#20808d", claude: "#d97757", gpt_api: "#0d6e56", gemini_api: "#5b2c6f", agent_claude: "#b4532a", agent_gpt: "#3f3f46", agent_gemini: "#1d4ed8" };
const AST_COLOR = { chatgpt: "#10a37f", gemini: "#8e44ad", copilot: "#0078d4", perplexity: "#20808d", claude: "#d97757", meta: "#0866ff", deepseek: "#4d6bfe", grok: "#111", you: "#999" };
const engName = (id) => ((S.meta && S.meta.engines.find((e) => e.id === id)) || {}).name || id;
const pc = (x) => (x == null ? "—" : `${n1(x)}%`);
const ptsDelta = (cur, prev) => { if (cur == null || prev == null) return ""; const d = Math.round((cur - prev) * 10) / 10; return d ? `<span class="pill ${d > 0 ? "up" : "down"}">${d > 0 ? "+" : "−"}${Math.abs(d)} pts</span>` : '<span class="pill">0 pts</span>'; };
const sentB = (s) => s ? `<span class="sent ${s}">${s}</span>` : '<span class="s">—</span>';
const tyB = (t) => `<span class="ty ${t}">${t === "ugc" ? "UGC" : t}</span>`;

// Multi-series line chart. series: [{ name, color, values: [number|null] }], labels: [day]
function lineChart(labels, series, { max = null, unit = "" } = {}) {
  return `<div class="lchart" data-lc="${esc(JSON.stringify({ labels, series, max, unit }))}"></div>`;
}
function mountLine(el) {
  const o = JSON.parse(el.dataset.lc); el.removeAttribute("data-lc");
  const { labels, series, unit } = o;
  if (labels.length < 2) { el.innerHTML = nothing("Not enough days yet. The chart fills in as daily runs land."); el.style.height = "auto"; el.style.padding = "0"; return; }
  const all = series.flatMap((s) => s.values).filter((v) => v != null);
  const raw = o.max || Math.max(...all, 1), step = Math.pow(10, Math.floor(Math.log10(raw))), top = o.max || Math.ceil(raw / step) * step;
  const W = 1000, H = 100, x = (i) => (i / (labels.length - 1)) * W, y = (v) => H - (v / top) * H;
  const path = (vals) => { let d = "", pen = false; vals.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `; pen = true; }); return d; };
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const xt = [...new Set([0, Math.round((labels.length - 1) / 3), Math.round(((labels.length - 1) * 2) / 3), labels.length - 1])];
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${ticks.map((t) => `<line x1="0" x2="${W}" y1="${H - t * H}" y2="${H - t * H}" stroke="${t ? "#f0f0f2" : "#e4e4e7"}" vector-effect="non-scaling-stroke"/>`).join("")}
    ${series.map((s, i) => `<path data-s="${i}" d="${path(s.values)}" fill="none" stroke="${s.color}" stroke-width="${s.bold ? 2.6 : 1.8}" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`).join("")}</svg>
    ${ticks.map((t) => `<span class="yl" style="top:calc(8px + ${1 - t} * (100% - 34px))">${n(Math.round(top * t))}${esc(unit)}</span>`).join("")}
    ${xt.map((i, j) => `<span class="xl" style="left:calc(44px + ${i / (labels.length - 1)} * (100% - 44px));transform:translateX(${j === 0 ? "0" : j === xt.length - 1 ? "-100%" : "-50%"})">${esc(shortDate(labels[i]))}</span>`).join("")}
    <div class="vl"></div><div class="tip"></div>`;
  const svg = $("svg", el), vl = $(".vl", el), tip = $(".tip", el);
  el.onmousemove = (e) => {
    const r = svg.getBoundingClientRect(), f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const i = Math.round(f * (labels.length - 1)), px = r.left - el.getBoundingClientRect().left + (i / (labels.length - 1)) * r.width;
    vl.style.display = tip.style.display = "block"; vl.style.left = px + "px"; tip.style.left = Math.max(80, Math.min(el.clientWidth - 80, px)) + "px";
    tip.innerHTML = `<div class="muted">${esc(shortDate(labels[i]))}</div>` + series.filter((s, k) => !el.querySelector(`[data-s="${k}"]`).style.display).map((s) => `<div><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${s.color};margin-right:5px"></i>${esc(s.name)} <b>${s.values[i] == null ? "—" : n1(s.values[i]) + esc(unit)}</b></div>`).join("");
  };
  el.onmouseleave = () => { vl.style.display = tip.style.display = "none"; };
}
const legend = (series, chartSel) => `<span class="lg" data-lg="${chartSel}">${series.map((s, i) => `<span data-k="${i}"><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join("")}</span>`;
function wireLegends(root) {
  root.querySelectorAll("[data-lg]").forEach((lg) => lg.querySelectorAll("[data-k]").forEach((sp) => sp.onclick = () => {
    const ch = root.querySelector(lg.dataset.lg); if (!ch) return;
    const p = ch.querySelector(`[data-s="${sp.dataset.k}"]`); if (!p) return;
    const off = !p.style.display; p.style.display = off ? "none" : ""; sp.classList.toggle("off", off);
  }));
}
const _polish = polish;
polish = function (root = document) { _polish(root); root.querySelectorAll(".lchart[data-lc]").forEach(mountLine); wireLegends(root); };

// Very small markdown: headings, bullets, numbered lists, bold, links.
function md(s) {
  const lines = esc(s).split("\n"); let out = "", list = null;
  const inline = (t) => t.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a class="lnk" href="$2" target="_blank" rel="noopener">$1</a>');
  const close = () => { if (list) { out += `</${list}>`; list = null; } };
  for (const l of lines) {
    let m;
    if ((m = l.match(/^#{1,4}\s+(.*)/))) { close(); out += `<h3>${inline(m[1])}</h3>`; }
    else if ((m = l.match(/^\s*[-*]\s+(.*)/))) { if (list !== "ul") { close(); out += "<ul>"; list = "ul"; } out += `<li>${inline(m[1])}</li>`; }
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== "ol") { close(); out += "<ol>"; list = "ol"; } out += `<li>${inline(m[1])}</li>`; }
    else if (!l.trim()) close();
    else { close(); out += `<p>${inline(l)}</p>`; }
  }
  close(); return out;
}

// Highlight you (orange) and tracked competitors (blue) in an answer.
function termsOf(b) {
  const stem = (d) => String(d || "").split(".")[0];
  const mk = (name, domain, aliases) => [name, domain, stem(domain), ...(aliases || [])].map((s) => String(s || "").trim()).filter((s) => s.length > 2);
  return { me: mk(b.name, b.domain, b.aliases), cp: (b.competitors || []).flatMap((c) => mk(c.name, c.domain, c.aliases)) };
}
function highlight(text, b) {
  const t = termsOf(b);
  const all = [...t.me.map((x) => [x, "me"]), ...t.cp.map((x) => [x, "cp"])].sort((a, c) => c[0].length - a[0].length);
  if (!all.length) return esc(text);
  const re = new RegExp(`(^|[^a-z0-9])(${all.map(([x]) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![a-z0-9])`, "gi");
  const cls = Object.fromEntries(all.map(([x, c]) => [x.toLowerCase(), c]));
  let out = "", last = 0, m;
  while ((m = re.exec(text))) { const at = m.index + m[1].length; out += esc(text.slice(last, at)) + `<mark class="${cls[m[2].toLowerCase()] || "cp"}">${esc(m[2])}</mark>`; last = at + m[2].length; }
  return out + esc(text.slice(last));
}

// ---------- routing ----------
function go(h) { if (location.hash === h) route(); else location.hash = h; }
window.addEventListener("hashchange", route);
function parseHash() {
  const [path, qs] = location.hash.replace(/^#/, "").split("?");
  return { parts: (path || "/").split("/").filter(Boolean), qs: new URLSearchParams(qs || "") };
}
// "-" rows are group labels in the sidebar.
const B_NAV = [["overview", "chart", "Overview"], ["plan", "target", "Action plan"],
  ["-", "", "Measure"], ["prompts", "msg", "Prompts"], ["breakdown", "layers", "Breakdown"], ["competitors", "users", "Competitors"], ["citations", "link", "Citations"], ["sentiment", "smile", "Sentiment + facts"], ["apis", "git", "API vs apps"], ["changes", "activity", "Changes"], ["traffic", "trend", "AI traffic (GA4 + GSC)"],
  ["-", "", "Fix"], ["opportunities", "bulb", "Opportunities"], ["outreach", "mail", "Outreach"], ["profiles", "globe", "Profiles"], ["site", "shield", "Site + crawlers"], ["bots", "bot", "Bot logs"], ["agents", "code", "Coding agents"],
  ["-", "", ""], ["settings", "settings", "Settings"]];
async function route() {
  const t = ++S.token;
  clearSel(); closeDrawer();
  const { parts, qs } = parseHash();
  const [a, b, c] = parts;
  S.pid = a === "b" ? Number(b) : null;
  const nav = a === "b" ? `b:${c || "overview"}` : a || "home";
  renderSidebar(nav);
  $("#tactions").innerHTML = "";
  $("#page").scrollTop = 0;
  // A fresh #view for every page: listeners a page adds to it (Brief, Why them, agent-test buttons) go away
  // with the page, so visiting a page twice never starts two jobs from one click.
  const old = $("#view"), v = old.cloneNode(false);
  old.replaceWith(v);
  const page = {
    home: pageHome, credits: pageCredits, agent: pageAgent,
    "b:overview": pageOverview, "b:prompts": pagePrompts, "b:competitors": pageCompetitors, "b:citations": pageCitations,
    "b:sentiment": pageSentiment, "b:traffic": pageTraffic, "b:opportunities": pageOpps, "b:settings": pageSettings,
    "b:plan": pagePlan, "b:breakdown": pageBreakdown, "b:apis": pageApis, "b:changes": pageChanges, "b:outreach": pageOutreach,
    "b:profiles": pageProfiles, "b:site": pageSite, "b:bots": pageBots, "b:agents": pageAgents,
  }[nav] || pageHome;
  try { await page(v, qs, t); } catch (e) { if (t === S.token) v.innerHTML = `<div class="alert">${ic("alert")}<span>${esc(e.message)}</span></div>`; }
  polish(v);
  // Jobs run on the server: leaving a page never stops them. Show any running job here too.
  if (S.pid && t === S.token && !$("#jobbar")) {
    const live = (await api(`/api/jobs?brand=${S.pid}&limit=5`).catch(() => [])).find((j) => j.status === "running" || j.status === "queued");
    if (live && t === S.token && !$("#jobbar")) watchJob(live.id, live.title || "Running", () => route());
  }
}
function renderSidebar(nav) {
  document.querySelectorAll("[data-nav]").forEach((el) => el.classList.toggle("on", el.dataset.nav === nav));
  $("#brands").innerHTML = S.brands.length ? S.brands.map((p) => `<div class="tbl ${S.pid === p.id ? "open" : ""}" onclick="go('#/b/${p.id}')"><span class="av">${esc((p.name || "?")[0].toUpperCase())}</span><span class="nm">${esc(p.name)}</span><span class="ct">${esc(p.domain)}</span></div>
    ${S.pid === p.id ? `<div class="sub">${B_NAV.map(([k, i, tl]) => k === "-" ? `<div class="sb-grp">${esc(tl)}</div>` : `<div class="tbl ${nav === "b:" + k ? "on" : ""}" onclick="go('#/b/${p.id}${k === "overview" ? "" : "/" + k}')">${ic(i, "sm")}<span class="nm">${tl}</span></div>`).join("")}</div>` : ""}`).join("")
    : `<div class="desc" style="padding:4px 8px">No brands yet. A brand is one company you track across ChatGPT, Google AI, Gemini, Copilot, Perplexity, Claude and coding agents.</div>`;
}
const head = (title, crumb = "AI Search") => { $("#ttl").textContent = title; $("#crumb").textContent = crumb; document.title = `${title} · AI Search`; };
const cur = () => S.brands.find((p) => p.id === S.pid) || null;
async function needBrand() {
  const p = await api(`/api/brands/${S.pid}`);
  const i = S.brands.findIndex((x) => x.id === p.id);
  if (i >= 0) Object.assign(S.brands[i], p); else S.brands.push(p);
  head((B_NAV.find(([k]) => k === (parseHash().parts[2] || "overview")) || [0, 0, ""])[2], p.name);
  return p;
}
async function loadBrands() { S.brands = await api("/api/brands"); }

// Filter bar (days, engine, topic) kept in the hash query.
function filters(qs, topics = [], { engine = true, topic = true, dayOpts = [7, 14, 30, 90] } = {}) {
  const d = qs.get("days") || String(dayOpts[0]), e = qs.get("engine") || "", tp = qs.get("topic") || "";
  return `<div class="filters noprint"><select data-f="days">${dayOpts.map((x) => `<option value="${x}" ${String(x) === d ? "selected" : ""}>Last ${x} days</option>`).join("")}</select>
    ${engine ? `<select data-f="engine"><option value="">All engines</option>${S.meta.engines.map((x) => `<option value="${x.id}" ${x.id === e ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>` : ""}
    ${topic && topics.length ? `<select data-f="topic"><option value="">All topics</option>${topics.map((x) => `<option value="${x.id}" ${String(x.id) === tp ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>` : ""}</div>`;
}
function wireFilters(v) {
  v.querySelectorAll("[data-f]").forEach((s) => s.onchange = () => {
    const { qs } = parseHash(); s.value ? qs.set(s.dataset.f, s.value) : qs.delete(s.dataset.f);
    go(location.hash.split("?")[0] + "?" + qs.toString());
  });
}
const qsOf = (qs, keys = ["days", "engine", "topic"]) => keys.filter((k) => qs.get(k)).map((k) => `${k}=${encodeURIComponent(qs.get(k))}`).join("&");

// Start a job and show its progress in a banner; onDone runs when it finishes.
async function startJob(kind, input, brandId, label, onDone) {
  try { const j = await api("/api/jobs", { body: { kind, input, brandId } }); watchJob(j.id, label, onDone); return j; } catch (e) { fail(e); }
}
function watchJob(id, label, onDone) {
  const t = S.token;
  let el = $("#jobbar");
  if (!el) { $("#view").insertAdjacentHTML("afterbegin", `<div id="jobbar" class="progress" style="margin-bottom:14px"></div>`); el = $("#jobbar"); }
  const t0 = Date.now();
  const poll = async () => {
    if (t !== S.token) return;
    const j = await api(`/api/jobs/${id}`).catch(() => null);
    const bar = $("#jobbar"); if (!bar || !j) return;
    if (j.status === "done") { bar.remove(); toast(`${label}: done · ${cr(j.credits)} credits`); if (onDone) onDone(j); return; }
    if (j.status === "error" || j.status === "cancelled") { bar.outerHTML = `<div class="alert">${ic("alert")}<span>${esc(label)}: ${esc(j.status === "cancelled" ? "stopped · " + cr(j.credits) + " credits spent" : j.error)}</span></div>`; return; }
    bar.innerHTML = `${ic("loader", "spin")}<span><b>${esc(label)}</b>${j.progress ? " · " + esc(j.progress) : j.status === "queued" ? " · queued" : ""}</span><span class="grow"></span><span class="est">${Math.round((Date.now() - t0) / 1000)}s · ${cr(j.credits)} credits so far</span><button class="btn btn-ghost btn-xs" data-stop>${ic("stop", "sm")}Stop</button>`;
    const sb = bar.querySelector("[data-stop]");
    if (sb) sb.onclick = async () => { if (await ask({ title: `Stop ${label.toLowerCase()}?`, desc: "Answers already saved stay. A later run picks up where this one stopped.", ok: "Stop", danger: true })) { await api(`/api/jobs/${id}/cancel`, { body: {} }).catch(fail); toast("Stopping…"); } };
    setTimeout(poll, 2000);
  };
  poll();
}
// Credits for one answer on an engine (+ the Haiku read), from /api/meta. The server's /estimate is the source of truth.
const answerCr = (b, e) => ((S.meta.engines.find((x) => x.id === e) || {}).credits ?? 0.5) + (S.meta.readCredits || 0.3) + (e === "chatgpt" && b.fanout ? 2 : 0);
const runEstimate = (b, prompts) => Math.round(prompts * b.engines.reduce((s, e) => s + answerCr(b, e), 0));
const SCHED = { off: "Off", daily: "Every day", weekly: "Once a week", rotate: "Rotate: 1/7 of prompts each day" };
const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
// Every paid run asks first: the credits, and that a forced run buys answers already saved today again.
async function confirmRun(b, promptIds, label) {
  const e = await api(`/api/brands/${b.id}/estimate?prompts=${promptIds.length}`).catch(() => null);
  const cost = e ? e.credits : runEstimate(b, promptIds.length);
  const over = e && e.left_today != null && cost > e.left_today;
  const ok = await ask({ title: `Run ${plural(promptIds.length, "prompt")} now?`, desc: `${plural(promptIds.length, "prompt")} × the brand's engines: about ${n(Math.round(cost))} credits ($${(cost / 100).toFixed(2)}). This asks them again even if they ran today, and replaces today's answers.${over ? ` It is more than what is left of today's limit (${n(e.left_today)} of ${n(e.daily_cap)}); a run started here is not held to the limit.` : ""}`, ok: `Run · ≈ ${n(Math.round(cost))} credits`, danger: !!over });
  if (ok) startJob("run", { promptIds, force: true }, b.id, label, () => route());
}
function runButton(b) {
  return `<button class="btn btn-primary btn-sm" id="b_run">${ic("play")}Run now</button>`;
}
function wireRun(b, after) {
  const el = $("#b_run"); if (!el) return;
  el.onclick = async () => {
    const e = await api(`/api/brands/${b.id}/estimate`).catch(() => null);
    const cost = e ? e.credits : runEstimate(b, b.prompts || 0);
    const over = e && e.left_today != null && cost > e.left_today;
    const ok = await ask({ title: "Run every prompt now?", desc: `${plural(e ? e.prompts : b.prompts || 0, "active prompt")} × ${plural(b.engines.length, "engine")}. About ${n(Math.round(cost))} credits ($${(cost / 100).toFixed(2)}). Answers already saved today are skipped; failed ones are tried again. It keeps running if you leave the page; stop it from the bar at the top.${over ? ` This is over what is left of today's limit (${n(e.left_today)} of ${n(e.daily_cap)}): a run you start here is not held to the limit.` : ""}`, ok: `Run · ≈ ${n(Math.round(cost))} credits`, danger: !!over });
    if (ok) startJob("run", {}, b.id, "Running prompts", after || (() => route()));
  };
}

// ---------- home ----------
async function pageHome(v) {
  head("Brands");
  v.innerHTML = `<div class="ph"><div><h1>AI Search</h1><p>The whole AI-search job in one app: find what buyers really ask, run it on ChatGPT, Google AI Overviews, AI Mode, Gemini, Copilot, Perplexity, Claude, the APIs and coding agents, track mentions vs recommendations vs citations, check your site for AI crawlers, fix what is wrong (pages, profiles, outreach, docs), and rerun to see what changed.</p></div></div>
    ${S.brands.length ? `<div data-g></div>` : `<div class="card"><div class="card-b">${nothing("No brands yet.")}<div style="padding:12px 0"><button class="btn btn-primary" onclick="newBrand()">${ic("plus")}Add your first brand</button></div></div></div>`}`;
  if (S.brands.length) grid($("[data-g]", v), { key: (x) => x.id, rows: S.brands, search: false, title: "Brands", onRow: (x) => go(`#/b/${x.id}`), cols: [
    { k: "name", t: "Brand", w: 220, f: (x) => `<b>${esc(x.name)}</b>` }, { k: "domain", t: "Domain", w: 200 }, { k: "prompts", t: "Prompts", w: 90, num: 1 },
    { k: "engines", t: "Engines", w: 90, num: 1, v: (x) => x.engines.length }, { k: "last_day", t: "Last run", w: 120, f: (x) => x.last_day ? esc(shortDate(x.last_day)) : '<span class="s">never</span>' },
    { k: "schedule", t: "Schedule", w: 120, f: (x) => `<span class="${x.schedule === "off" ? "muted" : ""}">${esc((SCHED[x.schedule] || x.schedule).replace(/:.*/, ""))}</span>` },
    { k: "gsc_site", t: "Warehouse", w: 200, f: (x) => `${x.gsc_site ? '<span class="tag">GSC</span>' : ""}${x.ga4_property ? '<span class="tag">GA4</span>' : ""}` || '<span class="s">—</span>' },
  ] });
}

// ---------- overview ----------
async function pageOverview(v, qs, t) {
  const b = await needBrand();
  const setup = (await api(`/api/jobs?kind=setup&brand=${b.id}&limit=1`))[0];
  if (setup && (setup.status === "queued" || setup.status === "running")) {
    v.innerHTML = `<div class="progress">${ic("loader", "spin")}<span><b>Setting up ${esc(b.domain)}</b> · ${esc(setup.progress || "reading the site, picking competitors, writing prompts")}</span></div>`;
    setTimeout(async () => { if (t === S.token) { await loadBrands(); route(); } }, 2500);
    return;
  }
  const [o, topics] = await Promise.all([api(`/api/brands/${b.id}/overview?${qsOf(qs)}`), api(`/api/brands/${b.id}/topics`)]);
  if (t !== S.token) return;
  $("#tactions").innerHTML = runButton(b);
  wireRun(b);
  const k = o.kpis, pv = o.prev;
  if (!o.lastRun) {
    v.innerHTML = `<div class="ph"><div><h1>${esc(b.name)}</h1><p class="about">${esc(b.about || b.domain)}</p></div></div>
      <div class="card"><div class="card-h">No answers yet</div><div class="card-b"><p class="desc">${plural(b.prompts || 0, "prompt")} ready on ${plural(b.engines.length, "engine")}. The first run takes a few minutes to an hour (ChatGPT answers take about a minute each, many run at once). Nothing runs on its own until you pick a schedule in <a class="lnk" href="#/b/${b.id}/settings">Settings</a>.</p>
      <div style="display:flex;gap:8px;margin-top:12px"><button class="btn btn-primary" id="b_first">${ic("play")}Run the first check · ≈ ${runEstimate(b, b.prompts || 0)} credits</button><a class="btn btn-outline" href="#/b/${b.id}/prompts">Review prompts</a></div></div></div>`;
    $("#b_first").onclick = () => startJob("run", {}, b.id, "First run", () => route());
    return;
  }
  const labels = o.trend.map((d) => d.day);
  const engIds = [...new Set(o.trend.flatMap((d) => Object.keys(d.engines)))];
  const series = [{ name: "All engines", color: "#18181b", bold: true, values: o.trend.map((d) => d.visibility) }, ...engIds.map((e) => ({ name: engName(e), color: ENG_COLOR[e] || "#999", values: o.trend.map((d) => d.engines[e] ?? null) }))];
  const maxSov = Math.max(...o.brands.map((x) => x.sov), 1);
  v.innerHTML = `<div class="ph"><div><h1>${esc(b.name)}</h1><p class="about">${esc(b.about || b.domain)}</p></div><span class="grow"></span>${filters(qs, topics)}</div>
    <div class="stats">
      ${stat("Visibility", pc(k.visibility), `${ptsDelta(k.visibility, pv.answers ? pv.visibility : null)} of ${plural(k.answers - (k.branded || 0), "unbranded answer")} name you`, "Share of AI answers to unbranded prompts that name you")}
      ${stat("Demand-weighted", pc(k.demand), k.demand == null ? "track keyword prompts to see this" : `${ptsDelta(k.demand, pv.demandAnswers ? pv.demand : null)} visibility weighted by Google volume`, "Visibility where each answer counts by its prompt's monthly searches")}
      ${stat("Recommended", pc(k.recommended), k.recommended == null ? "re-read answers to see this" : `${ptsDelta(k.recommended, pv.recommended)} suggested, not only named · first pick ${pc(k.top)}`, "Share of unbranded answers that recommend you (not only mention you)")}
      ${stat("Share of voice", pc(k.sov), `${ptsDelta(k.sov, pv.answers ? pv.sov : null)} of tracked-brand mentions`)}
      ${stat("Avg position", k.position == null ? "—" : "#" + n1(k.position), k.position != null && pv.position != null ? `${delta(k.position, pv.position, true)} was #${n1(pv.position)}` : "order among tracked brands")}
      ${stat("Positive", pc(k.positive), `${pc(k.negative)} negative`)}
      ${stat("Cited", pc(k.cited), "answers that link to your site")}
      ${stat("Fact flags", n(k.facts), k.facts ? `<a class="lnk" href="#/b/${b.id}/sentiment">review</a>` : "no wrong claims found")}
      ${stat("Confused", `<span class="${k.confused ? "down" : ""}">${n(k.confused)}</span>`, k.confused ? "answers describe another company" : "no mix-ups found", "Answers that describe a different company with your name")}
    </div>
    <div class="card"><div class="card-h">Visibility over time ${legend(series, ".lchart")}<span class="muted" style="margin-left:auto">last run ${esc(shortDate(o.lastRun))} · ${plural(o.lastRunAnswers, "answer")}</span></div><div class="card-b">${lineChart(labels, series, { max: 100, unit: "%" })}</div></div>
    <div class="grid2 mt">
      <div class="card"><div class="card-h">Share of voice <span class="muted">tracked brands</span>${more(`#/b/${b.id}/competitors`)}</div><div class="card-b">${o.brands.some((x) => x.answers) ? hbars(o.brands.map((x) => [x.name, x.sov, x.you]), maxSov).replace(/<span class="n">([\d,.]+)<\/span>/g, '<span class="n">$1%</span>') : nothing("No tracked brand named yet.")}</div></div>
      <div class="card"><div class="card-h">By engine</div><div class="card-b flush"><div class="list">${o.engines.map((e) => `<div class="li"><i style="width:10px;height:10px;border-radius:3px;background:${ENG_COLOR[e.id]};flex:none"></i><span class="t">${esc(e.name)}${e.via === "api" ? ' <span class="muted" style="font-size:11.5px">API</span>' : ""}</span><span class="num">${plural(e.answers, "answer")}</span><span class="pill ${e.visibility >= 50 ? "up" : e.visibility < 15 ? "down" : ""}" title="visibility">${pc(e.visibility)}</span><span class="num" title="cited" style="width:70px">${pc(e.cited)} cited</span></div>`).join("") || nothing("No answers.")}</div></div></div>
      <div class="card"><div class="card-h">By topic${more(`#/b/${b.id}/prompts`)}</div><div class="card-b flush"><div class="list">${o.topics.filter((x) => x.answers).sort((x, y) => y.visibility - x.visibility).map((x) => `<div class="li"><span class="t"><a class="lnk" href="#/b/${b.id}?topic=${x.id}">${esc(x.name)}</a></span><span class="num">${plural(x.prompts, "prompt")}</span><span class="pill ${x.visibility >= 50 ? "up" : x.visibility < 15 ? "down" : ""}">${pc(x.visibility)}</span></div>`).join("") || nothing("No topics with answers.")}</div></div></div>
      <div class="card"><div class="card-h">Other brands AI names <span class="muted">not tracked yet</span>${more(`#/b/${b.id}/competitors`)}</div><div class="card-b flush"><div class="list">${o.discovered.slice(0, 10).map((x) => `<div class="li"><span class="t">${esc(x.name)}</span><span class="num">${plural(x.answers, "answer")}</span><span class="pill">${pc(x.share)}</span></div>`).join("") || nothing("None found.")}</div></div></div>
    </div>`;
  wireFilters(v);
}

// ---------- prompts ----------
async function pagePrompts(v, qs, t) {
  const b = await needBrand();
  const [rows, topics] = await Promise.all([api(`/api/brands/${b.id}/prompts?${qsOf(qs)}`), api(`/api/brands/${b.id}/topics`)]);
  if (t !== S.token) return;
  const engs = S.meta.engines.filter((e) => b.engines.includes(e.id));
  $("#tactions").innerHTML = `<button class="btn btn-outline btn-sm" id="b_mine">${ic("text")}From calls, tickets, Reddit</button><button class="btn btn-outline btn-sm" id="b_kw">${ic("search")}Research keywords</button><button class="btn btn-outline btn-sm" id="b_gen">${ic("ai")}Write prompts</button><button class="btn btn-outline btn-sm" id="b_add">${ic("plus")}Add prompts</button>${runButton(b)}`;
  wireRun(b);
  v.innerHTML = `<div class="ph"><div><h1>Prompts</h1><p>Buyer questions, run on every engine once a day. A cell shows the latest answer: <span class="eng y">#2</span> = named, 2nd tracked brand; <span class="eng n">✕</span> = not named; <span class="eng x">–</span> = no answer (for example no AI Overview). Click a row for the full answers.</p></div><span class="grow"></span>${filters(qs, topics, { engine: false })}</div><div data-g></div>`;
  wireFilters(v);
  const g = grid($("[data-g]", v), {
    csv: `${b.domain}-prompts`, key: (x) => x.id, rows, select: true, sort: { k: "visibility", dir: 1 }, empty: "No prompts. Add some, or press Write prompts.",
    onRow: (x) => openAnswers(b, x.id),
    bulk: [
      { t: "Run now", icon: "play", fn: (sel) => confirmRun(b, sel.map((x) => x.id), `Running ${sel.length} prompts`) },
      { t: "Variants", icon: "layers", fn: (sel) => variantsDialog(b, sel) },
      { t: "Mark branded", icon: "check", fn: async (sel) => { for (const x of sel) await api(`/api/prompts/${x.id}`, { method: "PATCH", body: { branded: !x.branded } }); route(); } },
      { t: "Pause", icon: "pause", fn: async (sel) => { await api("/api/prompts/bulk", { body: { ids: sel.map((x) => x.id), action: "pause" } }); route(); } },
      { t: "Activate", icon: "check", fn: async (sel) => { await api("/api/prompts/bulk", { body: { ids: sel.map((x) => x.id), action: "activate" } }); route(); } },
      { t: "Delete", icon: "trash", fn: async (sel) => { if (await ask({ title: `Delete ${plural(sel.length, "prompt")}?`, desc: "Their saved answers are deleted too.", ok: "Delete", danger: true })) { await api("/api/prompts/bulk", { body: { ids: sel.map((x) => x.id), action: "delete" } }); route(); } } },
    ],
    cols: [
      { k: "prompt", t: "Prompt", w: 400, f: (x) => `<span title="${esc(x.prompt)}" style="${x.active ? "" : "opacity:.45"}">${esc(x.prompt)}</span>${x.source === "gsc" ? '<span class="tag" title="From Search Console">GSC</span>' : x.source === "keywords" ? '<span class="tag" title="Keyword research (DataForSEO)">KW</span>' : ""}${x.branded ? '<span class="tag you" title="Names your brand: counts for sentiment + facts, not for visibility">BRAND</span>' : ""}${x.audience === "dev" ? '<span class="tag" title="Developer prompt: also asked to the coding-agent engines">DEV</span>' : ""}${x.lang ? `<span class="tag" title="Wording">${esc(x.lang)}</span>` : ""}${x.country ? `<span class="tag" title="Asked from this country">${esc(x.country)}</span>` : ""}${["calls", "tickets", "chats", "reddit", "reviews"].includes(x.source) ? `<span class="tag" title="${esc(x.quote || "")}">${esc(x.source.toUpperCase())}</span>` : ""}${x.active ? "" : '<span class="tag">paused</span>'}` },
      { k: "topic", t: "Topic", w: 150, f: (x) => `<span class="muted">${esc(x.topic)}</span>` },
      { k: "volume", t: "Volume", w: 84, num: 1, tip: "Google searches per month (DataForSEO)", f: (x) => (x.volume == null ? '<span class="s">—</span>' : n(x.volume)) },
      { k: "visibility", t: "Visibility", w: 92, num: 1, tip: "Share of answers in the window that name you", v: (x) => (x.answers ? x.visibility : null), f: (x) => x.answers ? `<b class="${x.visibility >= 50 ? "up" : x.visibility === 0 ? "down" : ""}">${pc(x.visibility)}</b>` : '<span class="s">—</span>' },
      ...engs.map((e) => ({ k: "e_" + e.id, t: e.name.replace("Google ", "").replace(" (Bing)", ""), w: 84, num: 1, v: (x) => x.latest[e.id] == null ? -1 : x.latest[e.id] ? 100 - x.latest[e.id] : 0,
        f: (x) => { const c = x.latest[e.id]; return c === undefined ? '<span class="s">—</span>' : c === null ? '<span class="eng x">–</span>' : c ? `<span class="eng y">#${c}</span>` : '<span class="eng n">✕</span>'; } })),
      { k: "recommended", t: "Rec.", w: 70, num: 1, tip: "Share of answers that recommend you (not only name you)", v: (x) => x.recommended, f: (x) => (x.recommended == null ? '<span class="s">—</span>' : pc(x.recommended)) },
      { k: "leader", t: "Named most", w: 150, f: (x) => `<span class="muted">${esc(x.leader)}</span>` },
      { k: "qtype", t: "Type", w: 100, f: (x) => `<span class="muted">${esc(x.qtype)}</span>` },
      { k: "persona", t: "Persona", w: 130, f: (x) => `<span class="muted">${esc(x.persona)}</span>` },
      { k: "cited", t: "Cited", w: 74, num: 1, v: (x) => (x.answers ? x.cited : null), f: (x) => (x.answers ? pc(x.cited) : '<span class="s">—</span>') },
      { k: "funnel", t: "Funnel", w: 84, f: (x) => `<span class="muted">${esc(x.funnel)}</span>` },
      { k: "intent", t: "Intent", w: 110, f: (x) => `<span class="muted">${esc(x.intent)}</span>` },
    ],
  });
  $("#b_add").onclick = async () => {
    const r = await ask({ title: "Add prompts", desc: "One per line. Write them the way a buyer talks to ChatGPT.", ok: "Add",
      body: `<label class="label">Prompts</label><textarea id="ap_t" style="min-height:160px;font-family:var(--font);font-size:14px" placeholder="what is the best crm for a 10 person agency under $50 a month"></textarea><label class="label">Topic <span class="opt">optional</span></label><input id="ap_tp" list="ap_tl" placeholder="e.g. Pricing"><datalist id="ap_tl">${topics.map((x) => `<option value="${esc(x.name)}">`).join("")}</datalist>`,
      read: (d) => ({ prompts: $("#ap_t", d).value, topic: $("#ap_tp", d).value.trim() }) });
    if (r && r.prompts.trim()) { const x = await api(`/api/brands/${b.id}/prompts`, { body: r }).catch(fail); if (x) { toast(`${plural(x.added, "prompt")} added`); route(); } }
  };
  $("#b_kw").onclick = async () => {
    const r = await ask({ title: "Research keywords", desc: "Finds real \"best X for Y\" searches with Google volume (DataForSEO), then Haiku keeps the ones your buyers type. You pick which to track. About 15–25 credits.", ok: "Research",
      body: `<label class="label">Category terms <span class="opt">optional, comma separated; Haiku adds its own</span></label><input id="kw_s" placeholder="e.g. lead generation, b2b leads"><label class="label">Who you sell to <span class="opt">optional: industries or roles, for the "for Y" part</span></label><input id="kw_a" placeholder="e.g. cleaning businesses, roofers, dentists"><label class="label">How many to suggest</label><select id="kw_n"><option>15</option><option selected>25</option><option>40</option></select><label class="label">Min monthly searches</label><select id="kw_v"><option value="0">any (keeps niche combos)</option><option value="10" selected>10</option><option value="50">50</option><option value="200">200</option></select>`,
      read: (d) => ({ seeds: $("#kw_s", d).value.split(",").map((s) => s.trim()).filter(Boolean), audiences: $("#kw_a", d).value.split(",").map((s) => s.trim()).filter(Boolean), count: Number($("#kw_n", d).value), minVolume: Number($("#kw_v", d).value) }) });
    if (r) startJob("keywords", r, b.id, "Researching keywords", (j) => pickKeywords(b, j.result));
  };
  $("#b_mine").onclick = () => mineDialog(b);
  $("#b_gen").onclick = async () => {
    const r = await ask({ title: "Write prompts with AI", desc: "Haiku writes new buyer prompts for a topic, unlike the ones you have. Under 1 credit.", ok: "Write",
      body: `<label class="label">Topic</label><input id="gp_t" list="gp_tl" placeholder="e.g. Alternatives"><datalist id="gp_tl">${topics.map((x) => `<option value="${esc(x.name)}">`).join("")}</datalist><label class="label">Buyer <span class="opt">optional</span></label><input id="gp_p" placeholder="e.g. head of growth at a DTC brand"><label class="label">How many</label><select id="gp_n"><option>5</option><option selected>10</option><option>20</option></select>`,
      read: (d) => ({ topic: $("#gp_t", d).value.trim(), persona: $("#gp_p", d).value.trim(), count: Number($("#gp_n", d).value) }) });
    if (r && r.topic) startJob("prompts", r, b.id, `Writing prompts for ${r.topic}`, (j) => { toast(`${plural(j.result.added, "prompt")} added`); route(); });
  };
  return g;
}

// Keyword research result → tick the keywords to track as prompts.
async function pickKeywords(b, r) {
  const list = r.candidates.filter((c) => !c.tracked);
  if (!list.length) { toast("No new keywords found. Try other category terms or a lower minimum volume.", 5000); return; }
  list.sort((x, y) => (y.pick - x.pick) || ((y.volume || 0) - (x.volume || 0)));
  const sel = await ask({ title: `${r.picked} keywords picked from ${r.candidates.length}`, desc: `Seeds: ${r.seeds.join(", ")}. Ticked = Haiku's picks for your buyers. Sorted by picks, then volume.`, ok: "Track selected",
    body: `<div style="max-height:55vh;overflow:auto;margin-top:8px">${list.map((c, i) => `<label class="check" style="margin-top:8px;align-items:flex-start"><input type="checkbox" data-kw="${i}" ${c.pick ? "checked" : ""}><span style="flex:1">${esc(c.keyword)}<small>${n(c.volume)}/mo${c.cpc ? ` · $${Number(c.cpc).toFixed(2)} CPC` : ""}${c.topic ? ` · ${esc(c.topic)}` : ""}${c.source === "best-x-for-y" ? " · best-X-for-Y idea" : ""}</small></span></label>`).join("")}</div>`,
    read: (d) => [...d.querySelectorAll("[data-kw]")].filter((x) => x.checked).map((x) => list[x.dataset.kw]) });
  if (!sel || !sel.length) return;
  const x = await api(`/api/brands/${b.id}/prompts`, { body: { items: sel.map((c) => ({ prompt: c.keyword, topic: c.topic || "Keywords", intent: c.intent, volume: c.volume, cpc: c.cpc, kd: c.kd })) } }).catch(fail);
  if (x) { toast(`${plural(x.added, "prompt")} added`); route(); }
}

async function openAnswers(b, promptId, day = null) {
  const r = await api(`/api/prompts/${promptId}/answers${day ? `?day=${day}` : ""}`);
  const days = r.history.map((h) => h.day);
  const body = `<div class="filters" style="margin-bottom:6px"><select id="ad_day">${r.history.map((h) => `<option value="${h.day}" ${h.day === (day || days[0]) ? "selected" : ""}>${esc(shortDate(h.day))} · named in ${h.me} of ${h.n}</option>`).join("")}</select><span class="muted" style="font-size:12.5px">${r.prompt.topic ? esc(r.prompt.topic) + " · " : ""}${esc(r.prompt.intent || "")}</span></div>
    ${r.answers.map((a) => {
      const others = (a.mentions || []).filter((m) => m.key !== "me");
      return `<div class="ans-h"><i style="width:10px;height:10px;border-radius:3px;background:${ENG_COLOR[a.engine]}"></i>${esc(engName(a.engine))}
        ${!a.ok ? `<span class="pill">no answer</span><span class="muted" style="font-weight:400;font-size:12.5px">${esc(a.error || "")}</span>` : a.me ? `<span class="pill up">named #${a.me_position}</span>${a.me_rec ? `<span class="pill up">${a.me_top ? "first pick" : "recommended"}</span>` : a.me_rec === false ? '<span class="pill">mentioned, not recommended</span>' : ""}${sentB(a.sentiment)}` : '<span class="pill down">not named</span>'}
        ${a.me_cited ? '<span class="tag you">cites you</span>' : ""}${others.map((m) => `<span class="badge" title="${esc(m.why || "")}">#${m.position} ${esc(m.name)}</span>`).join("")}</div>
        ${a.ok ? `<div class="answer">${highlight(a.text, b)}</div>` : ""}
        ${a.confused ? `<div class="fact-row"><span class="pill down">confused</span> ${esc(a.confused)}</div>` : ""}
        ${(a.code || []).filter((c) => c.issue).map((c) => `<div class="fact-row"><span class="pill down">code</span> <b>${esc(c.pkg || "")}</b> ${esc(c.issue)}</div>`).join("")}
        ${a.recs && a.recs.length ? `<div class="desc" style="margin-top:6px"><b>Recommends:</b> ${a.recs.map(esc).join(", ")}</div>` : ""}
        ${(a.facts || []).map((f) => `<div class="fact-row"><span class="pill down">${esc(f.severity)}</span> <b>Says:</b> ${esc(f.claim)}<br><b>Truth:</b> ${esc(f.truth)}</div>`).join("")}
        ${a.fanout && a.fanout.length ? `<div class="desc" style="margin-top:6px"><b>Searches it ran:</b> ${a.fanout.map(esc).join(" · ")}</div>` : ""}
        ${a.others && a.others.length ? `<div class="desc" style="margin-top:6px"><b>Also names:</b> ${a.others.map(esc).join(", ")}</div>` : ""}
        ${a.sources && a.sources.length ? `<div class="chips" style="margin-top:6px">${a.sources.slice(0, 16).map((s) => `<a class="chip" href="${esc(s.url)}" target="_blank" rel="noopener" title="${esc(s.title || s.url)}">${esc(s.domain)}</a>`).join("")}${a.sources.length > 16 ? `<span class="muted">+${a.sources.length - 16}</span>` : ""}</div>` : ""}`;
    }).join("") || nothing("No answers saved for this prompt yet.")}`;
  openDrawer(r.prompt.prompt, body, `<button class="btn btn-outline btn-sm" id="ad_run">${ic("play")}Run this prompt now</button><button class="btn btn-ghost btn-sm" id="ad_tg">${r.prompt.active ? ic("pause") + "Pause" : ic("check") + "Activate"}</button>`, `${b.name} · orange = you, blue = tracked competitors`);
  $("#drawer").style.width = "min(860px, 96vw)";
  const sel = $("#ad_day"); if (sel) sel.onchange = () => openAnswers(b, promptId, sel.value);
  $("#ad_run").onclick = () => { closeDrawer(); confirmRun(b, [promptId], "Running 1 prompt"); };
  $("#ad_tg").onclick = async () => { await api(`/api/prompts/${promptId}`, { method: "PATCH", body: { active: !r.prompt.active } }); closeDrawer(); route(); };
}

// ---------- competitors ----------
async function pageCompetitors(v, qs, t) {
  const b = await needBrand();
  const [o, topics] = await Promise.all([api(`/api/brands/${b.id}/overview?${qsOf(qs)}`), api(`/api/brands/${b.id}/topics`)]);
  if (t !== S.token) return;
  v.innerHTML = `<div class="ph"><div><h1>Competitors</h1><p>Every tracked brand on the same answers: visibility (share of answers that name it), share of voice, average position, sentiment and how often its site is cited. Below: other brands the engines name that you do not track yet.</p></div><span class="grow"></span>${filters(qs, topics)}</div>
    <div data-g></div><div class="rh"><h2>Other brands AI names</h2><p>Found by reading each answer. Track one to benchmark it.</p></div><div data-d class="mt"></div>`;
  wireFilters(v);
  grid($("[data-g]", v), { csv: `${b.domain}-competitors`, key: (x) => x.key, rows: o.brands, search: false, title: `${plural(o.kpis.answers, "answer")}`, sort: { k: "visibility", dir: -1 }, cols: [
    { k: "name", t: "Brand", w: 220, f: (x) => `<b>${esc(x.name)}</b>${x.you ? '<span class="tag you">YOU</span>' : ""}` },
    { k: "domain", t: "Domain", w: 170, f: (x) => `<span class="muted">${esc(x.domain)}</span>` },
    { k: "visibility", t: "Visibility", w: 100, num: 1, f: (x) => `<b>${pc(x.visibility)}</b>` },
    { k: "sov", t: "Share of voice", w: 120, num: 1, f: (x) => pc(x.sov) },
    { k: "recommended", t: "Recommended", w: 116, num: 1, tip: "Share of answers that recommend it", f: (x) => pc(x.recommended) },
    { k: "rec_sov", t: "Rec. share", w: 100, num: 1, tip: "Its share of all recommendations", f: (x) => pc(x.rec_sov) },
    { k: "top", t: "First pick", w: 96, num: 1, tip: "Share of answers where it is the first recommendation", f: (x) => pc(x.top) },
    { k: "position", t: "Avg position", w: 110, num: 1, f: (x) => (x.position == null ? '<span class="s">—</span>' : "#" + n1(x.position)) },
    { k: "positive", t: "Positive", w: 90, num: 1, f: (x) => (x.answers ? `<span class="up">${pc(x.positive)}</span>` : '<span class="s">—</span>') },
    { k: "negative", t: "Negative", w: 90, num: 1, f: (x) => (x.answers ? `<span class="${x.negative ? "down" : "muted"}">${pc(x.negative)}</span>` : '<span class="s">—</span>') },
    { k: "cited", t: "Site cited", w: 100, num: 1, f: (x) => pc(x.cited) },
    { k: "answers", t: "Answers", w: 90, num: 1 },
  ] });
  grid($("[data-d]", v), { csv: `${b.domain}-other-brands`, key: (x) => x.name, rows: o.discovered, sort: { k: "answers", dir: -1 }, empty: "No other brands found.", height: 420, cols: [
    { k: "name", t: "Brand", w: 300, f: (x) => `<b>${esc(x.name)}</b>` }, { k: "answers", t: "Answers", w: 100, num: 1 }, { k: "share", t: "Share of answers", w: 140, num: 1, f: (x) => pc(x.share) },
    { k: "act", t: "", w: 140, nosort: 1, f: (x) => `<button class="btn btn-outline btn-xs" data-track="${esc(x.name)}">${ic("plus", "sm")}Track</button>` },
  ] });
  $("[data-d]", v).addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-track]"); if (!btn) return;
    const r = await ask({ title: `Track ${btn.dataset.track}`, desc: "Add its domain so cited pages count too. New mentions count from the next run.", ok: "Track", body: `<label class="label">Domain <span class="opt">optional</span></label><input id="tr_d" placeholder="example.com">`, read: (d) => $("#tr_d", d).value.trim() });
    if (r === null) return;
    await api(`/api/brands/${b.id}`, { method: "PATCH", body: { competitors: [...b.competitors, { name: btn.dataset.track, domain: r }] } }).catch(fail);
    toast(`Tracking ${btn.dataset.track}`); route();
  });
}

// ---------- citations ----------
async function pageCitations(v, qs, t) {
  const b = await needBrand();
  const [r, topics] = await Promise.all([api(`/api/brands/${b.id}/citations?${qsOf(qs)}`), api(`/api/brands/${b.id}/topics`)]);
  if (t !== S.token) return;
  const TY = [["you", "Your site", "#ea580c"], ["competitor", "Competitors", "#4f46e5"], ["editorial", "Editorial / blogs", "#a1a1aa"], ["ugc", "UGC (Reddit, YouTube…)", "#db2777"], ["review", "Review sites", "#16a34a"], ["reference", "Reference", "#0284c7"]];
  const tot = Object.values(r.types).reduce((s, x) => s + x, 0) || 1;
  v.innerHTML = `<div class="ph"><div><h1>Citations</h1><p>The sites AI engines cite as sources. Get named on the pages they already trust: the outreach list is sites cited in answers that name a competitor and not you.</p></div><span class="grow"></span>${filters(qs, topics)}</div>
    <div class="card"><div class="card-h">Cited sources by type <span class="muted">${plural(r.answers, "answer")} · ${plural(r.domains.length, "domain")}</span></div><div class="card-b"><div class="seg">${TY.map(([k, , c]) => r.types[k] ? `<i style="width:${(r.types[k] / tot) * 100}%;background:${c}" title="${k}"></i>` : "").join("")}</div><div class="lg" style="margin:6px 0 0">${TY.map(([k, l, c]) => `<span><i style="background:${c}"></i>${l} ${pc(Math.round(((r.types[k] || 0) / tot) * 1000) / 10)}</span>`).join("")}</div></div></div>
    <div data-tabs class="mt"></div><div data-tab></div>`;
  wireFilters(v);
  const ugc = r.urls.filter((u) => /reddit\.com|youtube\.com|youtu\.be|quora\.com|news\.ycombinator\.com/.test(u.domain));
  $("#tactions").innerHTML = `<button class="btn btn-outline btn-sm" id="c_out">${ic("mail")}Build outreach list</button>`;
  $("#c_out").onclick = () => startJob("outreach_build", { days: Number(qs.get("days") || 30) }, b.id, "Building the outreach list", () => go(`#/b/${b.id}/outreach`));
  tabs($("[data-tabs]", v), [["domains", `Domains · ${r.domains.length}`], ["outreach", `Outreach · ${r.outreach.length}`], ["urls", `Pages · ${r.urls.length}`], ["ugc", `Reddit + YouTube · ${ugc.length}`], ["you", `Your pages · ${r.yourPages.length}`]], qs.get("tab") || "domains", (k) => {
    const box = $("[data-tab]", v);
    const engCell = (x) => x.engines.map((e) => `<i title="${esc(engName(e))}" style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:3px;background:${ENG_COLOR[e]}"></i>`).join("");
    if (k === "domains" || k === "outreach") grid(box, { csv: `${b.domain}-cited-${k}`, key: (x) => x.domain, rows: k === "domains" ? r.domains : r.outreach, sort: { k: k === "domains" ? "answers" : "competitorOnly", dir: -1 }, empty: "No cited sites in this window.", cols: [
      { k: "domain", t: "Domain", w: 260, f: (x) => `<a class="lnk" href="https://${esc(x.domain)}" target="_blank" rel="noopener">${esc(x.domain)}</a>` },
      { k: "type", t: "Type", w: 120, f: (x) => tyB(x.type) },
      { k: "answers", t: "Answers citing it", w: 140, num: 1 }, { k: "share", t: "% of answers", w: 110, num: 1, f: (x) => pc(x.share) },
      { k: "prompts", t: "Prompts", w: 90, num: 1 },
      { k: "withMe", t: "With you", w: 90, num: 1, tip: "Answers citing it that also name you" },
      { k: "competitorOnly", t: "Competitor only", w: 130, num: 1, tip: "Answers citing it that name a competitor and not you", f: (x) => x.competitorOnly ? `<b class="down">${n(x.competitorOnly)}</b>` : "0" },
      { k: "engines", t: "Engines", w: 110, nosort: 1, f: engCell },
    ] });
    if (k === "urls" || k === "you" || k === "ugc") grid(box, { csv: `${b.domain}-cited-${k}`, key: (x) => x.url, rows: k === "urls" ? r.urls : k === "ugc" ? ugc : r.yourPages, sort: { k: "answers", dir: -1 }, empty: k === "you" ? "No answer cites your site yet." : k === "ugc" ? "No Reddit, YouTube or forum thread cited in this window." : "No cited pages.", cols: [
      { k: "url", t: "Page", w: 460, f: (x) => `${link(x.url, x.title || pathOf(x.url))}<span class="muted" style="margin-left:6px;font-size:12px">${esc(x.domain)}</span>` },
      { k: "type", t: "Type", w: 120, f: (x) => tyB(x.type) }, { k: "answers", t: "Answers", w: 100, num: 1 }, { k: "prompts", t: "Prompts", w: 90, num: 1 },
      { k: "engines", t: "Engines", w: 120, nosort: 1, f: engCell },
      ...(k === "you" ? [] : [{ k: "act", t: "", w: 130, nosort: 1, f: (x) => `<button class="btn btn-outline btn-xs" data-why="${esc(x.url)}" title="Why the engines trust this page over yours (≈ 4 credits)">${ic("eye", "sm")}Why them</button>` }]),
    ] });
  });
  v.addEventListener("click", (e) => { const w = e.target.closest("[data-why]"); if (!w) return; e.stopPropagation(); whyThem(b, { theirUrl: w.dataset.why }); }, true);
}

// ---------- sentiment + facts ----------
async function pageSentiment(v, qs, t) {
  const b = await needBrand();
  const r = await api(`/api/brands/${b.id}/sentiment?days=${qs.get("days") || 30}`);
  if (t !== S.token) return;
  const tot = r.mentions || 1;
  v.innerHTML = `<div class="ph"><div><h1>Sentiment + fact check</h1><p>How the answers that name ${esc(b.name)} describe it, and claims that contradict your ground truth (edit the facts in <a class="lnk" href="#/b/${b.id}/settings">settings</a>). Fix wrong claims at the source: the pages the engine cites for that answer.</p></div><span class="grow"></span>${filters(qs, [], { engine: false, topic: false, dayOpts: [30, 7, 90] })}</div>
    <div class="stats">${stat("Mentions", n(r.mentions), `last ${r.days} days`)}${stat("Positive", `<span class="up">${pc(Math.round((r.positive / tot) * 1000) / 10)}</span>`, plural(r.positive, "answer"))}${stat("Neutral", pc(Math.round((r.neutral / tot) * 1000) / 10), plural(r.neutral, "answer"))}${stat("Negative", `<span class="${r.negative ? "down" : ""}">${pc(Math.round((r.negative / tot) * 1000) / 10)}</span>`, plural(r.negative, "answer"))}${stat("Wrong claims", `<span class="${r.facts.length ? "down" : ""}">${n(r.facts.length)}</span>`, b.facts ? "vs your facts" : "add facts in settings")}</div>
    <div class="rh"><h2>Wrong claims</h2><p>${r.facts.length ? "Click one for the full answer and its sources." : ""}</p></div><div data-f class="mt"></div>
    <div class="rh"><h2>What the answers say about you</h2></div><div data-w class="mt"></div>`;
  wireFilters(v);
  $("#tactions").innerHTML = r.facts.length ? `<button class="btn btn-outline btn-sm" id="s_trace">${ic("search")}Trace wrong claims to their source</button>` : "";
  if (r.facts.length) $("#s_trace").onclick = async () => { if (await ask({ title: "Trace wrong claims", desc: "Reads the pages each wrong answer cites and finds the one that says it (≈ 0.4 credits per page, up to 80 pages). Third-party pages that say it go to Outreach as corrections.", ok: "Trace" })) startJob("trace", { days: 30 }, b.id, "Tracing wrong claims", () => go(`#/b/${b.id}/outreach`)); };
  v.insertAdjacentHTML("beforeend", `<div class="rh"><h2>Where the wrong claims come from</h2><p>Pages an engine cited for a wrong answer, and whether the page says it.</p></div><div data-tr class="mt"></div>`);
  api(`/api/brands/${b.id}/traces`).then((tr) => { if (t !== S.token) return; grid($("[data-tr]", v), { csv: `${b.domain}-claim-sources`, key: (x) => x.id, rows: tr, height: 360, empty: "Nothing traced yet.", sort: { k: "verdict", dir: 1 }, cols: [
    { k: "verdict", t: "Page", w: 100, f: (x) => `<span class="pill ${x.verdict === "states" ? "down" : ""}">${esc(x.verdict)}</span>` },
    { k: "url", t: "Source", w: 320, f: (x) => link(x.url, hostOf(x.url) + pathOf(x.url)) },
    { k: "claim", t: "Claim", w: 280, f: (x) => `<span title="${esc(x.claim)}">${esc(x.claim)}</span>` },
    { k: "quote", t: "What the page says", w: 320, f: (x) => `<span class="muted" title="${esc(x.quote)}">${esc(x.quote)}</span>` },
    { k: "engine", t: "Engine", w: 120, f: (x) => esc(engName(x.engine)) },
  ] }); polish(v); }).catch(() => {});
  grid($("[data-f]", v), { csv: `${b.domain}-wrong-claims`, key: (x) => x.id + x.claim, rows: r.facts, height: 360, empty: b.facts ? "No answer contradicts your facts." : "Add ground-truth facts in settings to turn on the fact check.", onRow: (x) => openAnswers(b, x.prompt_id, x.day), cols: [
    { k: "severity", t: "Severity", w: 90, f: (x) => `<span class="pill ${x.severity === "high" ? "down" : ""}">${esc(x.severity)}</span>` },
    { k: "claim", t: "The answer says", w: 340, f: (x) => `<span title="${esc(x.claim)}">${esc(x.claim)}</span>` },
    { k: "truth", t: "Truth", w: 300, f: (x) => `<span class="muted" title="${esc(x.truth)}">${esc(x.truth)}</span>` },
    { k: "engine", t: "Engine", w: 130, f: (x) => esc(engName(x.engine)) }, { k: "day", t: "Day", w: 90, f: (x) => esc(shortDate(x.day)) },
  ] });
  grid($("[data-w]", v), { csv: `${b.domain}-sentiment`, key: (x) => x.id, rows: r.why, onRow: (x) => openAnswers(b, x.prompt_id, x.day), empty: "No answer names you in this window.", cols: [
    { k: "sentiment", t: "Sentiment", w: 100, f: (x) => sentB(x.sentiment) },
    { k: "why", t: "What it says", w: 380, f: (x) => `<span title="${esc(x.why)}">${esc(x.why)}</span>` },
    { k: "prompt", t: "Prompt", w: 320, f: (x) => `<span class="muted" title="${esc(x.prompt)}">${esc(x.prompt)}</span>` },
    { k: "engine", t: "Engine", w: 130, f: (x) => esc(engName(x.engine)) }, { k: "day", t: "Day", w: 90, f: (x) => esc(shortDate(x.day)) },
  ] });
}

// ---------- AI traffic: GA4 + Search Console from the warehouse ----------
async function pageTraffic(v, qs, t) {
  const b = await needBrand();
  const days = qs.get("days") || 28;
  const r = await api(`/api/brands/${b.id}/traffic?days=${days}`);
  if (t !== S.token) return;
  const g = r.ga4, s = r.gsc;
  const conn = (x, what) => x.connected ? "" : `<div class="card"><div class="card-b">${nothing(`${what} is not connected. ${x.error ? esc(x.error) + " " : ""}Pick it in <a class="lnk" href="#/b/${b.id}/settings">settings</a> (sources come from the Graphed warehouse).`)}</div></div>`;
  let gaHtml = conn(g, "GA4");
  if (g.connected) {
    const labels = g.daily.map((d) => d.day);
    const ids = g.assistants.map((a) => a.id);
    const series = ids.map((id) => ({ name: (g.assistants.find((a) => a.id === id) || {}).name, color: AST_COLOR[id] || "#999", values: g.daily.map((d) => d.by[id] || 0) }));
    const T = g.totals;
    gaHtml = `<div class="stats">${stat("AI sessions", n(T.sessions), `${delta(T.sessions, T.prevSessions)} vs previous ${g.days} days`)}${stat("Share of all sessions", pc(T.share), `${n(T.siteSessions)} sessions on the site`)}${stat("Key events from AI", n(Math.round(T.keyEvents)), `${delta(T.keyEvents, T.prevKeyEvents)} vs previous`)}${stat("Revenue from AI", money(T.revenue), "GA4 total revenue")}${stat("Engaged", pc(T.sessions ? Math.round((T.engaged / T.sessions) * 1000) / 10 : null), "engaged sessions")}</div>
      <div class="card"><div class="card-h">AI assistant sessions per day ${legend(series, "#ga_ch")}</div><div class="card-b" id="ga_ch">${lineChart(labels, series)}</div></div>
      <div class="grid2 mt"><div data-ast></div><div data-land></div></div>`;
  }
  let scHtml = conn(s, "Search Console");
  if (s.connected) {
    const ctrDelta = s.totals.prev.ctr != null && s.totals.cur.ctr != null ? ptsDelta(s.totals.cur.ctr, s.totals.prev.ctr) : "";
    const labels = s.daily.map((d) => d.day);
    const maxI = Math.max(...s.daily.map((d) => d.impressions), 1), maxC = Math.max(...s.daily.map((d) => d.clicks), 1);
    const series = [{ name: "Impressions (scaled)", color: "#4285f4", values: s.daily.map((d) => Math.round((d.impressions / maxI) * 1000) / 10) }, { name: "Clicks (scaled)", color: "#ff7700", values: s.daily.map((d) => Math.round((d.clicks / maxC) * 1000) / 10) }];
    scHtml = `<div class="stats">${stat("Google clicks", n(s.totals.cur.clicks), `${delta(s.totals.cur.clicks, s.totals.prev.clicks)} vs previous ${s.days} days`)}${stat("Impressions", n(s.totals.cur.impressions), delta(s.totals.cur.impressions, s.totals.prev.impressions))}${stat("CTR", s.totals.cur.ctr == null ? "—" : s.totals.cur.ctr + "%", `${ctrDelta} AI Overviews push this down`)}${stat("Question queries", n(s.questions.length), `${n(s.questions.filter((x) => x.tracked).length)} tracked as prompts`)}</div>
      <div class="card"><div class="card-h">Impressions vs clicks <span class="muted">each scaled to its own max · a widening gap means people get the answer on Google</span>${legend(series, "#sc_ch")}</div><div class="card-b" id="sc_ch">${lineChart(labels, series, { max: 100 })}</div></div>
      <div class="rh"><h2>Question-style searches</h2><p>Long and question-form queries from Search Console are what people also ask AI. Select and track them as prompts.</p></div><div data-q class="mt"></div>`;
  }
  v.innerHTML = `<div class="ph"><div><h1>AI traffic</h1><p>What the assistants send you, from GA4 and Search Console in the Graphed warehouse (free). Pages AI cites are joined with the sessions AI sends to the same page.</p></div><span class="grow"></span>${filters(qs, [], { engine: false, topic: false, dayOpts: [28, 7, 90, 180] })}</div>
    <div class="rh"><h2>GA4: sessions from AI assistants</h2><p>${g.connected ? esc(g.property) : ""}</p></div>${gaHtml}
    <div class="rh"><h2>Your pages: cited × AI visits × Google</h2><p>Each of your pages that AI answers cite or AI assistants send visits to, with the times it was cited (tracked answers), AI-assistant sessions (GA4) and Google clicks and impressions (Search Console).</p></div><div data-pg class="mt"></div>
    <div class="rh"><h2>Search Console</h2><p>${s.connected ? esc(s.site) : ""}</p></div>${scHtml}
    <div class="rh"><h2>Signups, demos and purchases from AI</h2><p>From your site snippet or your backend (works with any CRM or booking tool), with the AI assistant that sent each one.</p></div><div data-conv class="mt"></div>`;
  wireFilters(v);
  renderConversions($("[data-conv]", v), b, days);
  if (g.connected) {
    grid($("[data-ast]", v), { csv: `${b.domain}-ai-assistants`, key: (x) => x.id, search: false, title: "By assistant", rows: g.assistants, sort: { k: "sessions", dir: -1 }, height: 360, cols: [
      { k: "name", t: "Assistant", w: 140, f: (x) => `<i style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px;background:${AST_COLOR[x.id]}"></i>${esc(x.name)}` },
      { k: "sessions", t: "Sessions", w: 90, num: 1, f: (x) => n(x.sessions) }, { k: "chg", t: "Change", w: 80, num: 1, v: (x) => pct(x.sessions, x.prevSessions), f: (x) => delta(x.sessions, x.prevSessions) || '<span class="s">new</span>' },
      { k: "keyEvents", t: "Key events", w: 90, num: 1, f: (x) => n(Math.round(x.keyEvents)) }, { k: "revenue", t: "Revenue", w: 90, num: 1, f: (x) => (x.revenue ? money(x.revenue) : '<span class="s">—</span>') },
    ] });
    grid($("[data-land]", v), { csv: `${b.domain}-ai-landing-pages`, key: (x) => x.path, search: false, title: "AI landing pages", rows: g.landing, sort: { k: "sessions", dir: -1 }, height: 360, empty: "No landing-page report for this property.", cols: [
      { k: "path", t: "Page", w: 300, f: (x) => `<a class="lnk url" href="https://${esc(b.domain)}${esc(x.path)}" target="_blank" rel="noopener">${esc(x.path)}</a>` },
      { k: "sessions", t: "AI sessions", w: 100, num: 1, f: (x) => n(x.sessions) },
      { k: "by", t: "From", w: 160, nosort: 1, f: (x) => Object.entries(x.by).sort((p, q2) => q2[1] - p[1]).map(([k, c]) => `<i title="${esc(k)}: ${c}" style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:3px;background:${AST_COLOR[k]}"></i>`).join("") },
    ] });
  }
  grid($("[data-pg]", v), { csv: `${b.domain}-cited-pages-traffic`, key: (x) => x.path, rows: r.pages, sort: { k: "cited", dir: -1 }, height: 400, empty: "No cited pages or AI sessions yet.", cols: [
    { k: "path", t: "Page", w: 380, f: (x) => `<a class="lnk url" href="https://${esc(b.domain)}${esc(x.path)}" target="_blank" rel="noopener">${esc(x.path)}</a>` },
    { k: "cited", t: "Times cited", w: 110, num: 1, f: (x) => (x.cited ? `<b>${n(x.cited)}</b>` : '<span class="s">0</span>') },
    { k: "engines", t: "Cited by", w: 140, nosort: 1, f: (x) => x.engines.map((e) => `<i title="${esc(engName(e))}" style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:3px;background:${ENG_COLOR[e]}"></i>`).join("") },
    { k: "aiSessions", t: "AI sessions (GA4)", w: 140, num: 1, f: (x) => n(x.aiSessions) },
    { k: "googleClicks", t: "Google clicks", w: 110, num: 1, f: (x) => (x.googleClicks ? n(x.googleClicks) : '<span class="s">0</span>') },
    { k: "googleImpressions", t: "Google impressions", w: 140, num: 1, f: (x) => (x.googleImpressions ? n(x.googleImpressions) : '<span class="s">0</span>') },
    { k: "note", t: "", w: 260, nosort: 1, f: (x) => x.cited && !x.aiSessions ? '<span class="muted" style="font-size:12px">cited, no AI visits: add a clear next step</span>' : !x.cited && x.aiSessions ? '<span class="muted" style="font-size:12px">AI sends visits, not in tracked answers</span>' : "" },
  ] });
  if (s.connected) grid($("[data-q]", v), { csv: `${b.domain}-gsc-questions`, key: (x) => x.query, rows: s.questions, select: true, sort: { k: "impressions", dir: -1 }, height: 460, empty: "No question-style queries in this window.",
    bulk: [{ t: "Track as prompts", icon: "plus", fn: async (sel) => { const x = await api(`/api/brands/${b.id}/prompts`, { body: { prompts: sel.map((r2) => r2.query), topic: "From Search Console", source: "gsc" } }).catch(fail); if (x) { toast(`${plural(x.added, "prompt")} added`); route(); } } }],
    cols: [
      { k: "query", t: "Query", w: 420, f: (x) => `${esc(x.query)}${x.tracked ? '<span class="tag">tracked</span>' : ""}` },
      { k: "impressions", t: "Impressions", w: 110, num: 1, f: (x) => n(x.impressions) }, { k: "clicks", t: "Clicks", w: 80, num: 1, f: (x) => n(x.clicks) },
      { k: "ctr", t: "CTR", w: 70, num: 1, v: (x) => (x.impressions ? x.clicks / x.impressions : 0), f: (x) => (x.impressions ? n1((x.clicks / x.impressions) * 100) + "%" : "—") },
      { k: "position", t: "Position", w: 90, num: 1, f: (x) => n1(x.position) },
    ] });
}

// ---------- opportunities ----------
async function pageOpps(v, qs, t) {
  const b = await needBrand();
  const r = await api(`/api/brands/${b.id}/opportunities?days=${qs.get("days") || 14}`);
  if (t !== S.token) return;
  const briefed = new Map(r.briefs.map((x) => [x.prompt_id, x.id]));
  v.innerHTML = `<div class="ph"><div><h1>Opportunities</h1><p>Prompts where the engines name your competitors and name you in under a third of answers. Each row lists the pages those answers cite. Press Brief for a page plan and an outreach list (Sonnet, about 3 credits).</p></div><span class="grow"></span>${filters(qs, [], { engine: false, topic: false, dayOpts: [14, 7, 30, 90] })}</div><div data-g></div>
    ${r.briefs.length ? `<div class="rh"><h2>Briefs</h2></div><div class="card mt"><div class="card-b flush"><div class="list">${r.briefs.map((x) => `<div class="li" style="cursor:pointer" data-brief="${x.id}"><span class="t">${esc(x.title)}</span><span class="num">${esc(ago(x.created_at))}</span></div>`).join("")}</div></div></div>` : ""}`;
  wireFilters(v);
  $("#tactions").innerHTML = `<button class="btn btn-outline btn-sm" id="op_ri">${ic("ai")}Research ideas</button>`;
  $("#op_ri").onclick = async () => { if (await ask({ title: "Original research AI will cite", desc: "Sonnet proposes 5 studies or benchmarks from your prompts, open questions and the research pages AI already cites, with the full outline of the first; one runs on this app's own AI-answer data (the dataset is attached). About 4 credits.", ok: "Write ideas" })) startJob("research_ideas", {}, b.id, "Writing research ideas", (j) => { route(); openBrief(j.result.briefId); }); };
  grid($("[data-g]", v), { csv: `${b.domain}-opportunities`, key: (x) => x.id, rows: r.opportunities, sort: { k: "visibility", dir: 1 }, empty: "No gaps: you are named wherever a competitor is (or no run yet).", onRow: (x) => openAnswers(b, x.id), cols: [
    { k: "prompt", t: "Prompt", w: 380, f: (x) => `<span title="${esc(x.prompt)}">${esc(x.prompt)}</span>` },
    { k: "visibility", t: "You", w: 70, num: 1, f: (x) => `<b class="down">${pc(x.visibility)}</b>` },
    { k: "lostTo", t: "Named instead", w: 220, v: (x) => x.lostTo.join(" "), f: (x) => `<span class="muted">${esc(x.lostTo.join(", "))}</span>` },
    { k: "topSources", t: "Pages they cite", w: 300, nosort: 1, v: (x) => x.topSources.map((s) => s.url).join(" "), f: (x) => x.topSources.slice(0, 3).map((s) => `<a class="chip" href="${esc(s.url)}" target="_blank" rel="noopener" title="${esc(s.url)}">${esc(hostOf(s.url))}</a>`).join("") },
    { k: "act", t: "", w: 120, nosort: 1, f: (x) => briefed.has(x.id) ? `<button class="btn btn-ghost btn-xs" data-open="${briefed.get(x.id)}">${ic("eye", "sm")}Brief</button>` : `<button class="btn btn-outline btn-xs" data-mk="${x.id}">${ic("ai", "sm")}Brief</button>` },
  ] });
  v.addEventListener("click", (e) => {
    const mk = e.target.closest("[data-mk]"), op = e.target.closest("[data-open],[data-brief]");
    if (mk) { e.stopPropagation(); startJob("brief", { promptId: Number(mk.dataset.mk) }, b.id, "Writing the brief", (j) => { route(); openBrief(j.result.briefId); }); }
    else if (op) { e.stopPropagation(); openBrief(op.dataset.open || op.dataset.brief); }
  }, true);
}
async function openBrief(id) {
  const x = await api(`/api/briefs/${id}`);
  openDrawer(x.title, `<div class="brief">${md(x.body)}</div>`, `<button class="btn btn-outline btn-sm" id="br_cp">${ic("copy")}Copy markdown</button>`, `Content brief · ${new Date(x.created_at).toLocaleDateString()}`);
  $("#drawer").style.width = "min(820px, 96vw)";
  $("#br_cp").onclick = () => { navigator.clipboard.writeText(x.body); toast("Copied"); };
}

// ---------- settings ----------
async function pageSettings(v, qs, t) {
  const b = await needBrand();
  const src = await api("/api/warehouse/sources").catch(() => ({ gsc: [], ga4: [] }));
  if (t !== S.token) return;
  const gv = b.gsc_schema ? `${b.gsc_schema}|${b.gsc_site}` : "", av = b.ga4_schema ? `${b.ga4_schema}|${b.ga4_property}` : "";
  const sec = (h, d, body) => `<section class="setsec"><div><h3>${h}</h3><div class="desc">${d}</div></div><div class="fields">${body}</div></section>`;
  const ta = (id, val, h = 96, ph = "") => `<textarea id="${id}" style="font-family:var(--font);font-size:14px;min-height:${h}px" placeholder="${esc(ph)}">${esc(val)}</textarea>`;
  v.innerHTML = `<div class="ph"><div><h1>Settings</h1><p>${esc(b.domain)}</p></div></div>
    ${sec("Brand", "How the brand is matched in answers: its name, domain, and other names people use.", `<label class="label">Name</label><input id="s_name" value="${esc(b.name)}"><label class="label">Domain</label><input value="${esc(b.domain)}" disabled><label class="label">Other names <span class="opt">comma separated</span></label><input id="s_al" value="${esc(b.aliases.join(", "))}"><label class="label">About</label>${ta("s_about", b.about)}`)}
    ${sec("Ground truth", "Facts every engine should get right. Each answer that names you is checked against them; contradictions show on Sentiment + facts.", ta("s_facts", b.facts, 180, "- Pricing starts at $99/month\n- Integrates with Shopify and GA4"))}
    ${sec("Competitors", "One per line: name, domain. Mentions and cited pages count for each.", ta("s_comp", b.competitors.map((c) => [c.name, c.domain, ...(c.aliases || [])].filter(Boolean).join(", ")).join("\n"), 140, "Triple Whale, triplewhale.com"))}
    ${sec("Engines", "ChatGPT, Google AI Overview, AI Mode, Gemini and Copilot are the logged-out consumer apps (cloro via Graphed Tools). Perplexity, Claude, the OpenAI API and the Gemini API are API answers with web search: compare them on API vs apps. Coding-agent engines answer only developer prompts.", `<div class="checks" style="height:auto;flex-direction:column;align-items:flex-start;gap:8px">${S.meta.engines.map((e) => `<label class="check"><input type="checkbox" data-eng="${e.id}" ${b.engines.includes(e.id) ? "checked" : ""}><span>${esc(e.name)}<small>${e.group === "agent" ? "coding agent, no web, developer prompts only" : e.via === "api" ? "API + web search" : "consumer app via cloro"} · ≈ ${n1(answerCr(b, e.id))} credits per answer</small></span></label>`).join("")}</div>
      <label class="label">Country</label><input id="s_cc" value="${esc(b.country)}" style="width:90px" maxlength="2">
      <label class="check"><input type="checkbox" id="s_fan" ${b.fanout ? "checked" : ""}><span>ChatGPT query fan-out<small>Shows the searches ChatGPT ran. +2 credits per ChatGPT answer.</small></span></label>`)}
    ${sec("Graphed warehouse", "Search Console and GA4 synced into this Graphed account. Reading them costs no credits.", `<label class="label">Search Console site</label><select id="s_gsc"><option value="">Not connected</option>${src.gsc.map((x) => `<option value="${esc(x.schema + "|" + x.site)}" ${gv === x.schema + "|" + x.site ? "selected" : ""}>${esc(x.site)} · ${esc(x.schema)}</option>`).join("")}</select><label class="label">GA4 property</label><select id="s_ga4"><option value="">Not connected</option>${src.ga4.map((x) => `<option value="${esc(x.schema + "|" + x.property)}" ${av === x.schema + "|" + x.property ? "selected" : ""}>${esc(x.name)} · ${esc(x.schema)}</option>`).join("")}</select>`)}
    ${sec("Schedule", `When the prompts run on their own (the daily job's time is set at deploy). A full run of ${plural(b.prompts || 0, "prompt")} is about ${n(runEstimate(b, b.prompts || 0))} credits. Rotate asks a seventh of the prompts each day, so every prompt runs once a week and the charts still move daily. Scheduled and agent runs stop at the daily limit; the rest waits for the next run.`, `<label class="label">Schedule</label><select id="s_sched">${Object.entries(SCHED).map(([k, t]) => `<option value="${k}" ${b.schedule === k ? "selected" : ""}>${t}</option>`).join("")}</select>
      <div id="s_wd_wrap" style="${b.schedule === "weekly" ? "" : "display:none"}"><label class="label">Day</label><select id="s_wd">${DOW.map((d, i) => `<option value="${i}" ${Number(b.weekday) === i ? "selected" : ""}>${d}</option>`).join("")}</select></div>
      <label class="label">Daily credit limit <span class="opt">0 = no limit · 100 credits = $1</span></label><input id="s_cap" type="number" min="0" step="10" value="${esc(b.daily_cap)}" style="width:140px">
      <div class="desc" id="s_cost"></div>`)}
    ${sec("Countries", "Answers change by country. A prompt can carry its own country (Prompts → Variants → countries); these are the countries offered there.", `<label class="label">Countries <span class="opt">2-letter codes, comma separated</span></label><input id="s_ctry" value="${esc((b.countries || []).join(", "))}" placeholder="US, GB, DE, IN">`)}
    ${sec("Site check", "Robots.txt per AI bot, CDN / Cloudflare blocks, words without JavaScript, llms.txt, pricing in the HTML, sitemap URLs, dead cited URLs. Free (no credits), unless rendered pages are on.", `<label class="check"><input type="checkbox" id="s_site" ${b.site_weekly ? "checked" : ""}><span>Run every Monday<small>The action plan updates after each check.</small></span></label><label class="check"><input type="checkbox" id="s_srend" ${b.site_rendered ? "checked" : ""}><span>Also compare rendered pages<small>Shows what needs JavaScript. About 0.7 credits a check (Serper).</small></span></label>`)}
    ${sec("Developers", "For products developers install. Packages are checked against npm / PyPI; deprecated patterns are flagged in what coding agents write. Turn on the coding-agent engines in Engines.", `<label class="label">Packages <span class="opt">one per line, npm:name or pypi:name</span></label>${ta("s_pk", ((b.devtool || {}).packages || []).map((p) => `${p.registry}:${p.name}`).join("\n"), 70, "npm:@acme/sdk\npypi:acme")}
      <label class="label">Docs URL</label><input id="s_docs" value="${esc((b.devtool || {}).docs_url || "")}" placeholder="https://docs.example.com">
      <label class="label">Deprecated calls <span class="opt">one per line: regex => fix</span></label>${ta("s_dep", ((b.devtool || {}).deprecated || []).map((d) => `${d.pattern}${d.fix ? " => " + d.fix : ""}`).join("\n"), 70, "acme\\.init\\( => new Acme({ apiKey })")}
      <label class="check"><input type="checkbox" id="s_watch" ${(b.devtool || {}).watch ? "checked" : ""}><span>Watch releases<small>Checks npm / PyPI every day (free).</small></span></label>
      <label class="check"><input type="checkbox" id="s_auto" ${(b.devtool || {}).auto_test ? "checked" : ""}><span>Test again after each release<small>A new major or minor version queues the agent tests and the developer prompts (costs credits).</small></span></label>
      <label class="label">Test keys for agent tests <span class="opt">names of project secrets, comma separated, also declared at deploy (deploy.sh --secrets); the sandbox gets them as environment variables</span></label><input id="s_aenv" value="${esc((b.agent_env || []).join(", "))}" placeholder="ACME_TEST_API_KEY">`)}
    ${sec("Money", "What one customer is worth and how many AI visitors become customers. With a deal value set, each prompt task in the action plan shows the revenue a month it costs. Leave the rate empty for 2%.", `<label class="label">Deal value <span class="opt">USD per customer</span></label><input id="s_deal" type="number" min="0" value="${esc(b.deal_value ?? "")}" style="width:160px" placeholder="e.g. 6000"><label class="label">AI visitor → customer rate <span class="opt">0-1, e.g. 0.02</span></label><input id="s_conv" type="number" min="0" max="1" step="0.005" value="${esc(b.conv_rate ?? "")}" style="width:160px" placeholder="0.02">`)}
    ${sec("Publishing", "Where an approved fix goes when you press Publish, and where outreach is sent. Nothing goes out on its own. GitHub needs the project secret GITHUB_TOKEN, Instantly needs INSTANTLY_API_KEY: set the secret, then deploy again with it declared (the skill's deploy.sh --secrets NAME). The Instantly campaign's email should use {{subject}} and {{body}}.", `<label class="label">Publish webhook <span class="opt">https, gets the fix as JSON (Zapier, Make, n8n, your CMS)</span></label><input id="s_pwh" value="${esc((b.publish || {}).webhook || "")}" placeholder="https://hooks.zapier.com/…">
      <label class="label">GitHub repo <span class="opt">owner/name: a pull request per fix</span></label><input id="s_ghr" value="${esc(((b.publish || {}).github || {}).repo || "")}" placeholder="acme/website"><div style="display:flex;gap:8px"><div><label class="label">Base branch</label><input id="s_ghb" value="${esc(((b.publish || {}).github || {}).branch || "main")}"></div><div style="flex:1"><label class="label">Folder</label><input id="s_ghd" value="${esc(((b.publish || {}).github || {}).dir || "ai-search-fixes")}"></div></div>
      <label class="label">Instantly campaign id <span class="opt">for outreach Send</span></label><input id="s_inst" value="${esc((b.publish || {}).instantly_campaign || "")}">`)}
    ${sec("Alerts", "A daily watch: an engine's model changed, visibility moved, prompts won or lost, new brands in answers, a competitor's homepage or pricing page changed. Free, except reruns.", `<label class="check"><input type="checkbox" id="s_aon" ${(b.alerts || {}).on ? "checked" : ""}><span>Watch every day</span></label><label class="label">Slack incoming webhook</label><input id="s_asl" value="${esc((b.alerts || {}).slack || "")}" placeholder="https://hooks.slack.com/services/…"><label class="label">Alert webhook <span class="opt">optional</span></label><input id="s_awh" value="${esc((b.alerts || {}).webhook || "")}"><label class="check"><input type="checkbox" id="s_arr" ${(b.alerts || {}).rerun ? "checked" : ""}><span>Rerun on a change<small>A model change reruns that engine; a competitor page change reruns the prompts that name it. Inside the daily credit limit.</small></span></label>`)}
    ${sec("Delete brand", "Removes prompts, answers and briefs. You cannot undo this.", `<button class="btn btn-outline" style="color:var(--destructive);border-color:#fecaca" id="s_del">${ic("trash")}Delete ${esc(b.name)}</button>`)}
    <div class="setbar"><button class="btn btn-primary" id="s_save">Save changes</button><span class="muted" id="s_state" style="font-size:13px"></span></div>`;
  v.querySelectorAll("input,select,textarea").forEach((x) => x.addEventListener("input", () => { $("#s_state").textContent = "Unsaved changes"; }));
  const costLine = () => {
    // From the form as it is now (engines, fan-out), not the saved settings.
    const cur = { ...b, engines: [...v.querySelectorAll("[data-eng]")].filter((c) => c.checked).map((c) => c.dataset.eng), fanout: $("#s_fan").checked };
    const per = runEstimate(cur, b.prompts || 0), s = $("#s_sched").value, cap = Number($("#s_cap").value) || 0;
    const day = { off: 0, daily: per, weekly: per / 7, rotate: per / 7 }[s];
    $("#s_wd_wrap").style.display = s === "weekly" ? "" : "none";
    $("#s_cost").textContent = s === "off" ? "No scheduled runs." : `About ${n(Math.round(day))} credits a day on average ($${(day * 30 / 100).toFixed(0)} a month)${cap && (s === "daily" ? per : s === "rotate" ? per / 7 : per) > cap ? `. A run is bigger than the daily limit of ${n(cap)}: it stops at the limit.` : "."}`;
  };
  ["#s_sched", "#s_cap", "#s_fan"].forEach((id) => $(id).addEventListener("input", costLine));
  v.querySelectorAll("[data-eng]").forEach((c) => c.addEventListener("change", costLine));
  costLine();
  $("#s_save").onclick = async () => {
    const sp = (x) => { const [schema, ...rest] = x.split("|"); return x ? { schema, site: rest.join("|"), property: rest.join("|") } : null; };
    try {
      await api(`/api/brands/${b.id}`, { method: "PATCH", body: { name: $("#s_name").value, aliases: $("#s_al").value, about: $("#s_about").value, facts: $("#s_facts").value, competitors: $("#s_comp").value,
        engines: [...v.querySelectorAll("[data-eng]")].filter((c) => c.checked).map((c) => c.dataset.eng), country: $("#s_cc").value || "US", fanout: $("#s_fan").checked, schedule: $("#s_sched").value, weekday: Number($("#s_wd").value), dailyCap: Number($("#s_cap").value) || 0, gsc: sp($("#s_gsc").value), ga4: sp($("#s_ga4").value),
        countries: $("#s_ctry").value, siteWeekly: $("#s_site").checked, siteRendered: $("#s_srend").checked, devtool: { packages: $("#s_pk").value, docs_url: $("#s_docs").value.trim(), deprecated: $("#s_dep").value, watch: $("#s_watch").checked, auto_test: $("#s_auto").checked },
        dealValue: $("#s_deal").value, convRate: $("#s_conv").value, agentEnv: $("#s_aenv").value,
        publish: { webhook: $("#s_pwh").value.trim(), github: { repo: $("#s_ghr").value.trim(), branch: $("#s_ghb").value.trim(), dir: $("#s_ghd").value.trim() }, instantly_campaign: $("#s_inst").value.trim() },
        alerts: { on: $("#s_aon").checked, slack: $("#s_asl").value.trim(), webhook: $("#s_awh").value.trim(), rerun: $("#s_arr").checked } } });
      await loadBrands(); renderSidebar("b:settings"); $("#s_state").textContent = "Saved"; toast("Saved");
    } catch (e) { fail(e); }
  };
  $("#s_del").onclick = async () => { if (await ask({ title: `Delete ${b.name}?`, desc: "This removes its prompts, saved answers and briefs. You cannot undo this.", ok: "Delete brand", danger: true })) { await api(`/api/brands/${b.id}`, { method: "DELETE" }); await loadBrands(); go("#/"); } };
}

// ---------- agent access (MCP) ----------
async function pageAgent(v, qs, t) {
  head("Agent access");
  const r = await api("/api/tokens");
  if (t !== S.token) return;
  const url = location.origin + "/mcp";
  v.innerHTML = `<div class="ph"><div><h1>Agent access</h1><p>Connect Claude Code, Cursor or any MCP client. The agent can read every report here (visibility, prompts, answers, citations, sentiment, AI traffic) and add brands, prompts and runs. Runs it starts stop at each brand's daily credit limit.</p></div><span class="grow"></span><button class="btn btn-primary" id="a_new">${ic("plus")}Create token</button></div>
    <div class="card"><div class="card-h">MCP endpoint</div><div class="card-b"><div class="codeline"><code>${esc(url)}</code><button class="btn btn-ghost btn-xs" data-copy="${esc(url)}">${ic("copy", "sm")}Copy</button></div><div class="desc">Streamable HTTP. Send <code>Authorization: Bearer &lt;token&gt;</code>. A request without a valid token is refused.</div></div></div>
    <div class="grid2 mt"><div data-tk></div><div data-tl></div></div>`;
  hydrate(v);
  const wire = (root) => root.querySelectorAll("[data-copy]").forEach((b) => b.onclick = () => { navigator.clipboard.writeText(b.dataset.copy); toast("Copied"); });
  wire(v);
  grid($("[data-tk]", v), { key: (x) => x.id, search: false, title: "Tokens", rows: r.tokens, height: 360, empty: "No tokens yet. Create one to connect an agent.", cols: [
    { k: "name", t: "Name", w: 200, f: (x) => esc(x.name) }, { k: "prefix", t: "Token", w: 130, f: (x) => `<code>${esc(x.prefix)}…</code>` },
    { k: "last_used_at", t: "Last used", w: 120, f: (x) => `<span class="muted">${x.last_used_at ? ago(x.last_used_at) : "never"}</span>` },
    { k: "act", t: "", w: 90, nosort: 1, f: (x) => `<button class="btn btn-ghost btn-xs" style="color:var(--destructive)" data-rev="${x.id}">Revoke</button>` },
  ] });
  $("[data-tk]", v).addEventListener("click", async (e) => { const b = e.target.closest("[data-rev]"); if (!b) return; if (await ask({ title: "Revoke this token?", desc: "Agents that use it lose access at once.", ok: "Revoke", danger: true })) { await api(`/api/tokens/${b.dataset.rev}`, { method: "DELETE" }); route(); } });
  grid($("[data-tl]", v), { key: (x) => x.name, search: false, title: `Tools · ${r.tools.length}`, rows: r.tools, height: 360, onRow: (x) => openDrawer(x.name, `<div class="value">${esc(x.description)}</div>`), cols: [
    { k: "name", t: "Tool", w: 160, f: (x) => `<code>${esc(x.name)}</code>` }, { k: "description", t: "What it does", w: 420, f: (x) => `<span class="muted">${esc(x.description)}</span>` },
  ] });
  $("#a_new").onclick = async () => {
    const name = await ask({ title: "Create token", desc: "Name it after the agent or person that will use it.", ok: "Create", body: `<label class="label">Name</label><input id="tk_name" placeholder="e.g. Claude Code on my Mac">`, read: (d) => $("#tk_name", d).value.trim() || "Agent" });
    if (!name) return;
    const tk = await api("/api/tokens", { body: { name } }).catch(fail);
    if (!tk) return;
    const cmd = `claude mcp add --transport http ai-search ${url} --header "Authorization: Bearer ${tk.token}"`;
    openDrawer("Token created", `<div class="alert alert-muted" style="margin-top:0">${ic("alert")}<span>Copy the token now. It is shown one time only.</span></div>
      <div class="section">Token</div><div class="codeline"><code>${esc(tk.token)}</code><button class="btn btn-ghost btn-xs" data-copy="${esc(tk.token)}">${ic("copy", "sm")}Copy</button></div>
      <div class="section">Add to Claude Code</div><div class="codeline"><code>${esc(cmd)}</code><button class="btn btn-ghost btn-xs" data-copy="${esc(cmd)}">${ic("copy", "sm")}Copy</button></div>
      <div class="section">Any other MCP client</div><div class="desc">URL <code>${esc(url)}</code>, transport HTTP, header <code>Authorization: Bearer ${esc(tk.prefix)}…</code></div>
      <div class="section">Then ask</div><div class="value">Use ai-search: which prompts do competitors win for brand 1, and which pages do those answers cite?</div>`, `<button class="btn btn-primary" onclick="closeDrawer();route()">Done</button>`);
    wire($("#drawer"));
  };
}

// ---------- credits ----------
async function pageCredits(v) {
  head("Credits");
  const r = await api("/api/credits");
  const byDay = new Map(r.byDay.map((d) => [d.day, d.credits]));
  const days = []; for (let i = 29; i >= 0; i--) { const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10); days.push([d, byDay.get(d) || 0]); }
  const m = Math.max(...days.map((d) => d[1]), 1);
  const name = (t) => ({ "cloro:async": "cloro · AI answers (batch)", "cloro:monitor": "cloro · AI answers", "serper:scrape": "Serper · page read" }[t] || t.replace(/^llm:/, "AI · ").replace(/:online$/, " + web search"));
  v.innerHTML = `<div class="ph"><div><h1>Credits</h1><p>Graphed credits this app spent (1 credit = 1¢).</p></div></div>
    <div class="stats">${stat("Last 30 days", cr(r.d30), money(r.d30 / 100))}</div>
    <div class="card"><div class="card-h">Credits per day <span class="muted">last 30 days</span></div><div class="card-b"><div class="bars">${days.map(([d, c], i) => `<div class="b ${c ? "" : "zero"}" title="${esc(shortDate(d))}: ${cr(c)} credits"><span>${c ? Math.round(c) : ""}</span><i style="height:${c ? Math.max(2, (c / m) * 78) : 1.5}%"></i><span class="x">${i % 5 === 4 || i === 29 ? esc(shortDate(d)) : ""}</span></div>`).join("")}</div></div></div>
    <div class="grid2 mt"><div data-t></div><div data-p></div></div>`;
  grid($("[data-t]", v), { key: (x) => x.tool, search: false, title: "By tool", rows: r.byTool, sort: { k: "credits", dir: -1 }, cols: [{ k: "tool", t: "Tool", w: 300, f: (x) => esc(name(x.tool)) }, { k: "calls", t: "Calls", w: 80, num: 1 }, { k: "credits", t: "Credits", w: 90, num: 1, f: (x) => cr(x.credits) }] });
  grid($("[data-p]", v), { key: (x) => x.name, search: false, title: "By brand", rows: r.byBrand, sort: { k: "credits", dir: -1 }, cols: [{ k: "name", t: "Brand", w: 240 }, { k: "credits", t: "Credits", w: 100, num: 1, f: (x) => cr(x.credits) }] });
}

// ---------- new brand ----------
async function newBrand() {
  const r = await ask({ title: "New brand", desc: "Graphed reads the homepage, writes the about + facts, picks competitors and topics, researches about 20 \"best X for Y\" keywords with Google volume (DataForSEO), writes about 10 buyer prompts, and finds Search Console + GA4 in the warehouse. About 30 credits.", ok: "Create brand · ≈ 30 credits",
    body: `<label class="label">Domain</label><input id="nb_dom" placeholder="example.com"><label class="label">Name <span class="opt">optional</span></label><input id="nb_name" placeholder="Example"><label class="label">Competitors <span class="opt">optional, one per line: name, domain</span></label><textarea id="nb_comp" style="min-height:80px;font-family:var(--font);font-size:14px" placeholder="Rival, rival.com"></textarea><label class="label">Topics <span class="opt">optional, comma separated</span></label><input id="nb_top" placeholder="pricing, alternatives, integrations">`,
    read: (d) => ({ domain: $("#nb_dom", d).value, name: $("#nb_name", d).value.trim() || undefined, competitors: $("#nb_comp", d).value, topics: $("#nb_top", d).value }) });
  if (!r || !r.domain) return;
  try { const b = await api("/api/brands", { body: r }); await loadBrands(); go(`#/b/${b.id}`); } catch (e) { fail(e); }
}

// ---------- boot ----------
(async () => {
  S.brands = [];
  hydrate();
  try {
    S.meta = await api("/api/meta");
    await loadBrands();
    api("/api/credits").then((c) => { $("#cr30").textContent = cr(c.d30); }).catch(() => {});
  } catch (e) { fail(e); }
  if (!location.hash) location.hash = S.brands.length ? `#/b/${S.brands[0].id}` : "#/";
  route();
})();
