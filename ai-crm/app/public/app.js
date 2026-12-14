// AI CRM web UI: core, shell, brief, pipeline, records, record drawer. Plain DOM, no framework.
"use strict";
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// Who set a value: the server says what kind of actor it was. Rows from before that was stored fall back to the name.
const isPerson = (h) => (h.by_kind ? h.by_kind === "person" : String(h.by || "").includes("@") && !String(h.by).startsWith("agent:"));
const S = { page: "brief", sub: "", boot: null, data: {}, open: null, rec: null, busy: {}, q: "" };
const PAGES = {}, ACT = {};

async function api(name, body) {
  const r = await fetch(`/api/a/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
// Read cache. Each read call keeps its last answer, so a page or a record paints at once from what is known
// and is then checked against the server. Two callers that want the same answer share one request.
const RC = new Map(), INFLIGHT = new Map(), MISS = new Error("not cached");
let GEN = 0; // goes up on every change (refresh): a read that started before it is read again, never used
const ckey = (name, body) => `${name} ${JSON.stringify(body || {})}`;
function get(name, body, maxAge = 0) {
  const k = ckey(name, body), c = RC.get(k);
  if (c && maxAge && Date.now() - c.at < maxAge) return Promise.resolve(c.v);
  if (INFLIGHT.has(k)) return INFLIGHT.get(k);
  const gen = GEN;
  const p = api(name, body).then((v) => { if (gen !== GEN) return get(name, body); RC.set(k, { v, at: Date.now() }); return v; })
    .finally(() => { if (INFLIGHT.get(k) === p) INFLIGHT.delete(k); });
  INFLIGHT.set(k, p); return p;
}
// Only what is in the cache, no request. A miss rejects, so a page with nothing known waits for the server.
const peek = (name, body) => (RC.has(ckey(name, body)) ? Promise.resolve(RC.get(ckey(name, body)).v) : Promise.reject(MISS));
const fresh = (name, body) => get(name, body, 2500); // a request made in the last moments counts as current
function toast(msg, err) { document.querySelectorAll(".toast").forEach((t) => t.remove()); const t = document.createElement("div"); t.className = `toast${err ? " err" : ""}`; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), err ? 6000 : 2600); }
// In-page dialog. Browsers inside other apps block the built-in prompt and confirm boxes, so the app does not use them.
function dialog({ title, text = "", input = false, ok = "OK" }) {
  return new Promise((res) => {
    const w = document.createElement("div"); w.className = "modal";
    w.innerHTML = `<div class="glass mbox" role="dialog" aria-modal="true"><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ""}${input ? `<textarea rows="3"></textarea>` : ""}<div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn s" data-x="0">Cancel</button><button class="btn s dark" data-x="1">${esc(ok)}</button></div></div>`;
    const ta = w.querySelector("textarea");
    const done = (yes) => { w.remove(); document.removeEventListener("keydown", key, true); res(input ? (yes ? ta.value.trim() || null : null) : yes); };
    const key = (e) => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); done(false); } else if (e.key === "Enter" && (!input || e.metaKey || e.ctrlKey)) { e.stopPropagation(); e.preventDefault(); done(true); } };
    w.addEventListener("click", (e) => { e.stopPropagation(); const x = e.target.closest("[data-x]"); if (x) done(x.dataset.x === "1"); else if (e.target === w) done(false); });
    document.addEventListener("keydown", key, true);
    document.body.appendChild(w);
    (ta || w.querySelector('[data-x="1"]')).focus();
  });
}
const confirmBox = (text, ok = "Yes, do it") => dialog({ title: "Please confirm", text, ok });
const promptBox = (title, text = "") => dialog({ title, text, input: true, ok: "Save" });
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, true); } };

// ---------- format ----------
const money = (n) => (n == null || n === "" ? "—" : `$${Math.round(Number(n)).toLocaleString("en-US")}`);
const cents = (credits) => { const d = (Number(credits) || 0) / 100; return d >= 100 ? `$${Math.round(d).toLocaleString("en-US")}` : `$${d.toFixed(2)}`; };
// A date with no time of day (a due date, a close date) must not shift a day in the viewer's time zone.
const dfmt = (d, o = { month: "short", day: "numeric" }) => (d ? new Date(d).toLocaleDateString("en-US", /^\d{4}-\d{2}-\d{2}(T00:00:00(\.000)?Z)?$/.test(String(d)) ? { ...o, timeZone: "UTC" } : o) : "—");
const tfmt = (d) => new Date(d).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
function ago(d) { if (!d) return "—"; const s = (Date.now() - new Date(d)) / 1000; if (s < 0) { const f = -s; return f < 3600 ? `in ${Math.ceil(f / 60)} min` : f < 86400 ? `in ${Math.round(f / 3600)} h` : `in ${Math.round(f / 86400)} d`; } return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : s < 86400 * 45 ? `${Math.floor(s / 86400)} d ago` : dfmt(d, { month: "short", day: "numeric", year: "numeric" }); }
const led = (h) => `<i class="led ${h === "stalled" ? "bad" : h === "at_risk" ? "warn" : h === "won" ? "good" : h === "lost" ? "" : "good"}" title="${esc(h || "good")}"></i>`;
const I = {
  brief: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v2M5.6 5.6l1.4 1.4M3 12h2M19 12h2M17 7l1.4-1.4"/><path d="M7 16a5 5 0 1 1 10 0"/><path d="M3 20h18M6 16h12"/></svg>',
  pipeline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="9.5" y="4" width="5" height="11" rx="1.5"/><rect x="16" y="4" width="5" height="7" rx="1.5"/></svg>',
  records: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M3 14.5h18M9 9.5V20"/></svg>',
  ask: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-5 4v-4.3A2.5 2.5 0 0 1 4 13.500z"/><path d="M9.800 8.200a2.300 2.300 0 1 1 3.200 2.100c-.6.300-1 .8-1 1.400M12 13.800v.1"/></svg>',
  budget: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-6"/><circle cx="12" cy="17" r="1.3" fill="currentColor"/></svg>',
  log: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 1 0 2.600-5.900"/><path d="M4 4v4h4M12 8v4.500l3 1.800"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.500"/><path d="M16 16l4 4"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 5L4 9l4 4"/><path d="M4 9h10a5 5 0 0 1 0 10h-3"/></svg>',
};
const NAV = [["brief", "Brief"], ["pipeline", "Pipeline"], ["records", "Records"], ["ask", "Ask"], ["budget", "Budget"], ["log", "Work log"], ["settings", "Settings"]];
const TITLES = { brief: ["Morning brief", ""], pipeline: ["Pipeline", "Moved by evidence. Drag a card to correct it."], records: ["Records", "Every value has proof. Click the dot."], ask: ["Ask", "A question in plain words. No report builder."], budget: ["Budget and outcomes", "Two settings. The ranked list is what it does with them."], log: ["Work log", "Everything it did, what it cost, and an undo."], settings: ["Settings", ""] };

// ---------- shell ----------
function shellHtml() {
  const st = S.boot.status, job = st.jobs.find((j) => ["queued", "running"].includes(j.status));
  const asks = st.counts.asks;
  return `
  <aside class="rail glass">
    <div class="brand"><img src="/icon.png" alt=""><div><b>AI CRM</b><span>${esc(st.company.name || "Your company")}</span></div></div>
    <nav class="nav">${NAV.map(([k, t]) => `<a href="#/${k}" class="${S.page === k ? "on" : ""}">${I[k]}<span class="t">${t}</span>${k === "brief" && asks ? `<span class="count">${asks}</span>` : ""}</a>`).join("")}</nav>
    <div class="pod"><div class="label">Your CRM employee</div>
      <div class="state"><i class="led ${job ? "ember pulse" : st.setup.connected ? "good" : ""}"></i><span>${job ? "Working" : st.setup.connected ? (st.schedule ? "On watch" : "Idle, schedule off") : "Not connected"}</span></div>
      <div class="note">${esc(job ? `${job.kind}: ${job.note || "starting"}` : st.jobs[0] ? `Last: ${st.jobs[0].kind} ${st.jobs[0].status === "error" ? "failed" : ""} ${ago(st.jobs[0].finished_at || st.jobs[0].created_at)}` : "No runs yet.")}</div>
      ${st.budget.monthly_usd ? `<div class="row" style="margin-top:8px;gap:6px"><div class="grow" style="height:6px;border-radius:6px;background:rgba(22,10,2,.1);box-shadow:inset 0 1px 2px rgba(22,10,2,.25);overflow:hidden"><div style="height:100%;width:${Math.min(100, (st.budget.spent_month / st.budget.monthly_credits) * 100)}%;background:linear-gradient(180deg,#ffab52,#ff7700);border-radius:6px"></div></div><span class="mono" style="font-size:10.5px;color:var(--ink-3)">${cents(st.budget.spent_month)} / ${money(st.budget.monthly_usd)}</span></div>` : ""}
    </div>
    <div class="me"><i class="led good"></i><span class="clip">${esc(S.boot.me.email)}</span></div>
  </aside>
  <section class="main">
    <div class="top"><div id="ttl"><h1>${TITLES[S.page][0]}</h1>${TITLES[S.page][1] ? `<div class="sub">${TITLES[S.page][1]}</div>` : ""}</div><div class="grow"></div>
      <div id="topx" class="row"></div>
      <div class="search">${I.search}<input type="search" id="q" placeholder="Search companies, people, deals" autocomplete="off"><kbd>/</kbd><div id="results"></div></div></div>
    <div class="scroll" id="page"></div>
  </section>`;
}
const part = (sel) => { const t = document.createElement("template"); t.innerHTML = shellHtml(); return t.content.querySelector(sel).innerHTML; };
const railHtml = () => part(".rail");
// Full build: only on first load and when the page changes.
function shell() { $("#app").innerHTML = shellHtml(); S.rail = railHtml(); S.painted = null; }
// In-place update of the side rail (counts, job state). The page and the search box are not touched.
function rail() { const h = railHtml(); if (h !== S.rail) { $(".rail").innerHTML = h; S.rail = h; } }
async function reboot() { const r = await fetch("/api/boot"); if (!r.ok) throw new Error(`Could not load (${r.status})`); S.boot = await r.json(); }
async function go() {
  const [page, sub] = (location.hash.replace(/^#\//, "") || "brief").split("/");
  S.page = PAGES[page] ? page : "brief"; S.sub = sub || "";
  // The frame is built once. A page change swaps the title, the nav mark and the page, nothing else.
  if ($("#page")) { rail(); $("#ttl").innerHTML = part("#ttl"); $("#topx").innerHTML = ""; S.painted = null; } else shell();
  const turn = (S.turn = (S.turn || 0) + 1), pg = PAGES[S.page];
  // 1) What is already known paints now (no request). 2) The server answer repaints only what changed.
  let shown = false;
  if (!pg.load) { paint(); shown = true; }
  else try { await pg.load(peek); if (turn !== S.turn) return; paint(); shown = true; } catch {}
  if (shown) { $("#page").scrollTop = 0; $("#page").scrollLeft = 0; }
  if (!pg.load) return;
  const spin = shown ? 0 : setTimeout(() => { if (turn === S.turn) $("#page").innerHTML = `<div class="empty"><div class="spin" style="margin:auto"></div></div>`; }, 120);
  try { await pg.load(fresh); if (turn !== S.turn) return; clearTimeout(spin); const keep = scrolls(); paint(); if (shown) scrollBack(keep); else { $("#page").scrollTop = 0; $("#page").scrollLeft = 0; } }
  catch (e) { clearTimeout(spin); if (turn !== S.turn) return; if (shown) toast(e.message, true); else $("#page").innerHTML = `<div class="glass card empty">${esc(e.message)}</div>`; }
}
// Each page's data is fetched once in the background after the first paint, so the first click on it is instant.
function prefetch() {
  const reads = [["pipeline"], ["get_plan"], ["spend"], ["list_runs", { limit: 80 }], ["settings"], ["list_connections"], ["last_import"],
    ...["deals", "companies", "people"].map((type) => ["list_records", { type, filter: "", q: "" }])];
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 300));
  idle(() => reads.forEach(([n, b]) => get(n, b, 30000).catch(() => {})));
}
function paint() {
  const p = PAGES[S.page], html = p.html(), top = p.top?.() || "", key = `${S.page}/${S.sub}`;
  if (S.painted && S.painted.key === key && S.painted.html === html) { if (S.painted.top !== top) { $("#topx").innerHTML = top; S.painted.top = top; } return; }
  $("#page").innerHTML = html; $("#topx").innerHTML = top; S.painted = { key, html, top }; p.after?.();
}
// Scroll positions of the page and the lists inside it, so an update does not move what the person looks at.
const SCROLLERS = "#page, #page .worklist, #page .lane, #page .runbox, #page .tablewrap";
const scrolls = () => [...document.querySelectorAll(SCROLLERS)].map((e) => [e.scrollTop, e.scrollLeft]);
const scrollBack = (keep) => document.querySelectorAll(SCROLLERS).forEach((e, i) => { if (keep[i]) { e.scrollTop = keep[i][0]; e.scrollLeft = keep[i][1]; } });
async function refresh() {
  const pg = `${S.page}/${S.sub}`;
  // Something changed: every cached answer is old (it still paints first), and reads already on the way are read again.
  GEN++; INFLIGHT.clear(); for (const c of RC.values()) c.at = 0;
  await Promise.all([reboot(), PAGES[S.page].load?.(get)]);
  if (pg !== `${S.page}/${S.sub}`) return; // the person went to another page while this loaded
  const keep = scrolls(); rail(); paint(); scrollBack(keep);
  if (S.open) await openRec(S.open.type, S.open.id, true);
}

// ---------- Brief ----------
function setupStrip() {
  const st = S.boot.status, su = st.setup;
  if (st.sample || (su.connected && su.outcomes && su.budget)) return "";
  return `<div class="setup">
    <div class="glass step ${su.connected ? "done" : ""}"><span class="k">1 ${su.connected ? "· DONE" : ""}</span><h3>Connect your tools</h3><p>Mail, calendar and meeting notes. It reads only threads with people outside your company.</p><div><a class="btn dark s" href="#/settings">${su.connected ? "Connections" : "Connect"}</a></div></div>
    <div class="glass step ${su.outcomes ? "done" : ""}"><span class="k">2 ${su.outcomes ? "· DONE" : ""}</span><h3>Say what you want</h3><p>One sentence. Outcomes, not settings.</p><div class="row"><input type="text" id="want" placeholder="15 qualified meetings a month, no deal stuck over 10 days" value="${esc(st.outcomes.map((o) => o.label).join(", "))}"><button class="btn s" data-a="setWant">Set</button></div></div>
    <div class="glass step ${su.budget ? "done" : ""}"><span class="k">3 ${su.budget ? "· DONE" : ""}</span><h3>Set a monthly budget</h3><p>It does the most valuable work first and stops at this number.</p><div class="row"><input type="number" id="bud" min="0" step="10" placeholder="US dollars a month" value="${st.budget.monthly_usd || ""}"><button class="btn s" data-a="setBud">Set</button></div></div>
  </div>`;
}
const todoCard = (t, i) => `<div class="glass todo"><div class="row"><span class="n">${i + 1}</span><span class="label">${{ draft: "Send", meeting: `Meeting · ${t.at ? tfmt(t.at) : ""}`, ask: "It asks you", reply: "Answer", stalled: "Call" }[t.kind] || ""}</span></div>
  <h3>${esc(t.title)}</h3><p>${esc(t.why)}</p>
  <div class="foot">${t.kind === "ask" && t.options?.length ? t.options.map((o) => `<button class="btn s" data-a="answer" data-id="${t.ask_id}" data-v="${esc(o)}">${esc(o)}</button>`).join("") : ""}
    ${t.kind === "ask" && !t.options?.length ? `<button class="btn s" data-a="answerText" data-id="${t.ask_id}">Answer</button>` : ""}
    ${t.rec_id ? `<button class="btn s ${t.kind === "ask" ? "ghost" : "dark"}" data-a="open" data-type="${t.tbl}" data-id="${t.rec_id}">${t.kind === "draft" ? "Read the draft" : t.kind === "meeting" ? "Open the prep" : "Open"}</button>` : ""}</div></div>`;
PAGES.brief = {
  html() {
    const { brief: b, live, written_at } = S.boot.brief, st = S.boot.status, c = st.counts;
    const empty = !c.activities && !c.open_deals;
    if (empty) return `${setupStrip()}<div class="glass hero card"><div class="glow"></div><div class="label">No data yet</div>
      <div class="headline">Connect a mailbox and it starts building your pipeline.</div>
      <p class="muted" style="max-width:62ch">It reads your mail, calendar and meeting notes, makes the companies, people and deals, and keeps them true. Each morning it reports here: what it saw, what it did, what it cost, and the three things only you can do.</p>
      <div class="row" style="margin-top:14px"><a class="btn ember" href="#/settings">Connect your tools</a><button class="btn" data-a="sample">See it with sample data</button></div></div>`;
    const p = live.pipeline, three = live.your3;
    return `${st.sample ? `<div class="banner"><i class="led ember"></i><span class="grow">This is sample data (a made-up company that sells dock software). It was organized by the same code that reads real mail.</span><button class="btn s" data-a="clearSample">Remove sample data</button></div>` : ""}${setupStrip()}
    <div class="glass hero card" style="margin-bottom:14px"><div class="glow"></div>
      <div class="row"><span class="label">${b ? `${dfmt(b.day, { weekday: "long", month: "long", day: "numeric" })} · written ${ago(written_at)}` : "No brief written yet"}</span><span class="grow"></span><button class="btn s ghost" data-a="job" data-kind="brief">Write it again</button></div>
      <div class="headline">${esc(b?.headline || `${p.open} open deals, ${p.at_risk} need attention.`)}</div>
      <div class="grid stats" style="margin-top:16px">
        <div class="stat"><span class="label">Open pipeline</span><b>${money(p.value)}</b><small>${p.open} deal${p.open === 1 ? "" : "s"}</small></div>
        <div class="stat"><span class="label">At risk</span><b>${p.at_risk}</b><small>stalled or waiting on us</small></div>
        <div class="stat"><span class="label">Won this month</span><b>${money(p.won_value)}</b><small>${p.won_month} deal${p.won_month === 1 ? "" : "s"}</small></div>
        <div class="stat"><span class="label">Spent this month</span><b>${cents(live.budget.spent_month)}</b><small>${live.budget.monthly_usd ? `of ${money(live.budget.monthly_usd)}` : "no budget set"}</small></div>
      </div></div>
    <div class="row" style="margin:18px 4px 10px"><h2 style="font:800 17px/1 var(--display);font-stretch:118%;margin:0">Your 3</h2><span class="muted">The three things only you can do today.</span></div>
    ${three.length ? `<div class="three">${three.map(todoCard).join("")}</div>` : `<div class="glass card empty">Nothing needs you right now.</div>`}
    <div class="grid g-brief" style="margin-top:14px">
      <div class="glass card"><div class="head"><h2>What I did</h2><span class="grow"></span><a href="#/log" class="btn s ghost">Work log</a></div>
        ${b?.did?.length ? `<div class="list">${b.did.map((x) => { const [a, q] = String(x).split(" — "); return `<div class="item"><i class="led ember" style="margin-top:6px"></i><div class="grow">${esc(a)}${q ? `<div class="quote">${esc(q.replace(/^"|"$/g, ""))}</div>` : ""}</div></div>`; }).join("")}</div>` : `<div class="muted">Nothing since the last brief.</div>`}</div>
      <div class="col">
        <div class="glass card"><div class="head"><h2>What I saw</h2></div><div>${esc(b?.saw || "—")}</div><div class="muted" style="margin-top:8px">${esc(b?.cost || "")}</div>${b?.estimates ? `<div style="margin-top:8px"><span class="chip">Costs are estimates until 3 days are measured</span></div>` : ""}</div>
        <div class="glass card"><div class="head"><h2>Questions for you</h2><span class="chip">${live.asks.length}</span></div>
          ${live.asks.length ? `<div class="list">${live.asks.map((a) => `<div class="item"><div class="grow"><b style="font-weight:600">${esc(a.question)}</b>${a.context ? `<div class="muted" style="font-size:12.5px">${esc(a.context)}</div>` : ""}
            <div class="row wrap" style="margin-top:7px;gap:6px">${(a.options || []).map((o) => `<button class="btn s" data-a="answer" data-id="${a.id}" data-v="${esc(o)}">${esc(o)}</button>`).join("")}<button class="btn s" data-a="answerText" data-id="${a.id}">Type an answer</button>${a.rec_id ? `<button class="btn s ghost" data-a="open" data-type="${a.tbl}" data-id="${a.rec_id}">Open</button>` : ""}<button class="btn s ghost" data-a="dismissAsk" data-id="${a.id}">Dismiss</button></div></div></div>`).join("")}</div>` : `<div class="muted">No open questions. It asks only when the evidence does not decide.</div>`}</div>
        ${live.playbook ? `<div class="glass card"><div class="head"><h2>What it learned</h2><span class="chip">playbook v${live.playbook.version}</span></div><div>${esc(live.playbook.body.who_buys || "")}</div>
          <div class="row wrap" style="margin-top:8px;gap:6px">${(live.playbook.body.what_wins || []).map((w) => `<span class="chip good">wins: ${esc(w)}</span>`).join("")}${(live.playbook.body.what_loses || []).map((w) => `<span class="chip bad">loses: ${esc(w)}</span>`).join("")}</div></div>` : ""}
      </div></div>`;
  },
};
ACT.setWant = guard(async () => { const text = $("#want").value.trim(); if (!text) return; toast("Reading what you want…"); const r = await api("set_outcomes", { text }); toast(`Set: ${r.outcomes.map((o) => o.label).join(" · ")}`); await refresh(); });
ACT.setBud = guard(async () => { await api("set_budget", { monthly_usd: Number($("#bud").value) }); toast("Budget saved"); await refresh(); });
ACT.sample = guard(async (el) => { el.disabled = true; el.textContent = "Loading…"; await api("load_sample"); await refresh(); });
ACT.clearSample = guard(async () => { await api("clear_sample"); S.open = null; closeDrawer(); await refresh(); toast("Sample data removed"); });
ACT.answer = guard(async (el) => { await api("answer_ask", { id: Number(el.dataset.id), answer: el.dataset.v }); toast("Answer saved. It goes on the record as evidence."); await refresh(); });
ACT.answerText = guard(async (el) => { const v = await promptBox("Your answer"); if (!v) return; await api("answer_ask", { id: Number(el.dataset.id), answer: v }); toast("Answer saved"); await refresh(); });
ACT.dismissAsk = guard(async (el) => { await api("dismiss_ask", { id: Number(el.dataset.id) }); await refresh(); });
ACT.job = guard(async (el) => { const r = await api("run_job", { kind: el.dataset.kind, ...(el.dataset.months ? { months: Number(el.dataset.months) } : {}) }); toast(`Started (${el.dataset.kind})`); watch(r.job_id); });
async function watch(id, done) { for (let i = 0; i < 600; i++) { await new Promise((r) => setTimeout(r, 1500)); const j = await api("job_status", { id }).catch(() => null); if (!j) return; const n = $(".pod .note"); if (n && j.note) n.textContent = `${j.kind}: ${j.note}`; if (["done", "error"].includes(j.status)) { toast(j.status === "error" ? j.error : j.note || "Done", j.status === "error"); await refresh(); done?.(j); return; } } }

// ---------- Pipeline ----------
PAGES.pipeline = {
  async load(g = get) { S.data.pipe = await g("pipeline"); },
  top() { const p = S.data.pipe; return `<div class="lcd" title="Each open deal's amount × its stage's win rate${p.learned ? "" : " (starting estimates until it has learned from closed deals)"}">${money(p.weighted)} <small>weighted</small></div>`; },
  html() {
    const p = S.data.pipe, open = p.stages.filter((s) => s.kind === "open"), closed = p.stages.filter((s) => s.kind !== "open");
    if (!p.stages.some((s) => s.deals.length)) return `<div class="glass card empty">No deals yet. They appear when it reads mail and meetings.</div>`;
    const card = (d) => `<div class="glass deal" draggable="true" data-deal="${d.id}" data-a="open" data-type="deals" data-id="${d.id}">
      <div class="t">${led(d.status === "open" ? d.health : d.status)}<span class="clip">${esc(d.company)}</span></div>
      <div class="ns">${esc(d.status === "open" ? d.next_step || d.why || "" : d.why || "")}</div>
      <div class="chips">${d.amount ? `<span class="amt">${money(d.amount)}</span>` : ""}${d.overdue ? `<span class="chip bad">promise overdue</span>` : ""}${d.drafts ? `<span class="chip ember">draft ready</span>` : ""}${d.health === "stalled" ? `<span class="chip bad">stalled</span>` : ""}<span class="chip">${ago(d.last_activity_at)}</span></div></div>`;
    return `<div class="board">${open.map((s) => `<div class="lane" data-stage="${s.id}"><header><b>${esc(s.name)}</b><small class="dim mono" title="win rate">${Math.round(s.win_rate * 100)}%</small><span>${s.deals.length} · ${money(s.value)}</span></header>${s.deals.map(card).join("")}</div>`).join("")}
      <div class="lane" style="background:transparent;box-shadow:none;padding:0">${closed.map((s) => `<div class="lane" data-stage="${s.id}" style="min-height:110px;margin-bottom:12px"><header><b>${esc(s.name)}</b><span>${s.deals.length} · 30 days</span></header>${s.deals.map(card).join("")}</div>`).join("")}</div></div>`;
  },
  after() {
    let drag = null;
    const page = $("#page");
    page.ondragstart = (e) => { const d = e.target.closest("[data-deal]"); if (d) { drag = d.dataset.deal; S.drag = true; d.classList.add("drag"); e.dataTransfer.effectAllowed = "move"; } };
    page.ondragend = () => { S.drag = false; document.querySelectorAll(".drag,.over").forEach((n) => n.classList.remove("drag", "over")); };
    page.ondragover = (e) => { const l = e.target.closest("[data-stage]"); if (l && drag) { e.preventDefault(); document.querySelectorAll(".lane.over").forEach((n) => n !== l && n.classList.remove("over")); l.classList.add("over"); } };
    page.ondrop = guard(async (e) => { const l = e.target.closest("[data-stage]"); if (!l || !drag) return; e.preventDefault(); const id = Number(drag); drag = null; S.drag = false;
      const el = page.querySelector(`[data-deal="${id}"]`);
      if (el && el.closest("[data-stage]") === l) return; // dropped where it was
      if (el) { l.append(el); el.classList.remove("drag"); } l.classList.remove("over");
      try { await api("update_record", { type: "deals", id, fields: { stage_id: Number(l.dataset.stage) }, proof: "Moved by hand on the board" }); toast("Moved. The stage is locked to your value."); } finally { await refresh(); } });
  },
};

// ---------- Records ----------
const FILTERS = { deals: [["", "All"], ["open", "Open"], ["at_risk", "At risk"], ["won", "Won"], ["lost", "Lost"]], companies: [["", "All"], ["open", "In a deal"], ["customers", "Customers"], ["leads", "Leads"], ["other", "Not sales"]], people: [["", "All"], ["champions", "Champions"], ["deciders", "Decision makers"], ["gone", "Left"]] };
PAGES.records = {
  async load(g = get) { const type = ["deals", "companies", "people"].includes(S.sub) ? S.sub : "deals"; const rows = await g("list_records", { type, filter: S.data.rfilter?.[type] || "", q: S.q }); S.data.rtype = type; S.data.rows = rows; },
  top() { return `<div class="tabs">${["deals", "companies", "people"].map((t) => `<button class="${S.data.rtype === t ? "on" : ""}" data-a="rtab" data-t="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div>`; },
  html() {
    const t = S.data.rtype, rows = S.data.rows, f = S.data.rfilter?.[t] || "";
    const head = `<div class="row wrap" style="margin-bottom:12px">${FILTERS[t].map(([k, l]) => `<button class="btn s ${f === k ? "dark" : ""}" data-a="rfilter" data-f="${k}">${l}</button>`).join("")}<span class="grow"></span><span class="muted">${rows ? `${rows.length} ${t}` : ""}</span><a class="btn s" href="/api/export.csv?type=${t}">Export CSV</a></div>`;
    if (!rows) return `${head}<div class="glass card empty"><div class="spin" style="margin:auto"></div></div>`;
    if (!rows.length) return `${head}<div class="glass card empty">Nothing here yet.</div>`;
    const tr = (r, cells) => `<tr class="click" data-a="open" data-type="${t}" data-id="${r.id}">${cells}</tr>`;
    const body = t === "deals" ? `<thead><tr><th>Company</th><th>Deal</th><th>Stage</th><th class="num">Amount</th><th>Next step</th><th>Why</th><th>Last touch</th></tr></thead><tbody>${rows.map((r) => tr(r, `<td><div class="row" style="gap:8px">${led(r.status === "open" ? r.health : r.status)}<b style="font-weight:600" class="clip">${esc(r.company)}</b></div></td><td class="clip">${esc(r.name)}</td><td><span class="chip ${r.status === "won" ? "good" : r.status === "lost" ? "bad" : ""}">${esc(r.status === "open" ? r.stage : r.status)}</span></td><td class="num">${money(r.amount)}</td><td class="clip">${esc(r.next_step || "")}${r.overdue ? ` <span class="chip bad">overdue</span>` : ""}</td><td class="clip muted" title="${esc(r.why || "")}">${esc(r.why || "")}</td><td class="nowrap muted">${ago(r.last_activity_at)}</td>`)).join("")}</tbody>`
      : t === "companies" ? `<thead><tr><th>Company</th><th>Where things stand</th><th>Industry</th><th>Size</th><th class="num">Fit</th><th class="num">Open value</th><th>Signals</th><th>Last touch</th></tr></thead><tbody>${rows.map((r) => tr(r, `<td><b style="font-weight:600">${esc(r.name)}</b><div class="muted mono" style="font-size:11px">${esc(r.domain || "")}</div></td><td class="clip" title="${esc(r.summary || "")}">${esc(r.summary || "")}</td><td class="clip">${esc(r.industry || "")}</td><td>${esc(r.size || "")}</td><td class="num">${r.fit ?? ""}</td><td class="num">${r.open_value ? money(r.open_value) : ""}</td><td>${r.signals ? `<span class="chip ember">${r.signals} new</span>` : ""}</td><td class="nowrap muted">${ago(r.last_activity_at)}</td>`)).join("")}</tbody>`
      : `<thead><tr><th>Person</th><th>Title</th><th>Role</th><th>Company</th><th>Last touch</th></tr></thead><tbody>${rows.map((r) => tr(r, `<td><b style="font-weight:600">${esc(r.name)}</b>${r.gone ? ` <span class="chip bad">left</span>` : ""}<div class="muted mono" style="font-size:11px">${esc(r.email)}</div></td><td class="clip">${esc(r.title || "")}</td><td>${r.role ? `<span class="chip ${r.role === "champion" ? "ember" : ""}">${esc(r.role.replace("_", " "))}</span>` : ""}</td><td>${esc(r.company || "")}</td><td class="nowrap muted">${ago(r.last_activity_at)}</td>`)).join("")}</tbody>`;
    return `${head}<div class="glass sheet"><div style="overflow:auto;max-height:calc(100vh - 210px)"><table>${body}</table></div></div>`;
  },
};
ACT.rtab = (el) => { location.hash = `#/records/${el.dataset.t}`; };
ACT.rfilter = guard(async (el) => { (S.data.rfilter ||= {})[S.data.rtype] = el.dataset.f;
  // The buttons answer at once: the known list (or the button state) now, the server's list when it comes.
  try { await PAGES.records.load(peek); } catch { S.data.rows = null; } paint();
  try { await PAGES.records.load(fresh); } catch (e) { S.data.rows ||= []; paint(); throw e; } paint(); });

// ---------- record drawer ----------
const LABEL = { name: "Name", domain: "Domain", industry: "Industry", size: "Size", location: "Location", status: "Status", fit: "Fit", stage_id: "Stage", amount: "Amount", close_date: "Close date", next_step: "Next step", next_step_due: "Due", why: "Why", health: "Health", source: "Source", email: "Email", title: "Title", role: "Role", phone: "Phone", linkedin: "LinkedIn" };
const SHOW = { deals: ["stage_id", "amount", "close_date", "next_step", "next_step_due", "why", "health", "source"], companies: ["name", "domain", "industry", "size", "location", "status", "fit"], people: ["name", "email", "title", "role", "phone", "linkedin"] };
const OPTIONS = { health: ["good", "at_risk", "stalled"], status: ["lead", "open", "customer", "other"], role: ["champion", "decision_maker", "user", "blocker"] };
// The drawer opens on the click: from the cache when the record was seen or hovered, else as a frame that fills
// in. The server's answer then redraws it in place (no second slide-in).
async function openRec(type, id, keep) {
  const body = { type, id: Number(id) }, same = () => S.open && S.open.type === type && S.open.id === body.id;
  S.open = body;
  let shown = !!keep;
  if (!keep) { try { S.rec = await peek("get_record", body); drawDrawer(false); shown = true; } catch { drawFrame(type); } }
  try { const r = await (keep ? get("get_record", body) : fresh("get_record", body)); if (!same()) return;
    // Someone is typing in the drawer: keep their field. When they leave it, read again, unless a save is
    // running (its own refresh reads the record after the write).
    if (editing()) return void $("#drawer").addEventListener("focusout", () => setTimeout(() => { if (same() && !editing() && !S.saving) openRec(type, body.id, true); }), { once: true });
    S.rec = r; drawDrawer(shown); }
  catch (e) { if (!same()) return; S.open = null; closeDrawer(); if (!keep) toast(e.message, true); }
}
const editing = () => { const a = document.activeElement; return !!a && $("#drawer").contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName); };
function drawFrame(type) {
  $("#drawer").innerHTML = `<div class="scrim" data-a="close"></div><aside class="drawer glass"><div class="dh"><div class="row"><div class="grow"><div class="label">${type === "deals" ? "Deal" : type === "people" ? "Person" : "Company"}</div><h2><span class="skel" style="width:58%"></span></h2><div class="muted"><span class="skel" style="width:34%"></span></div></div><button class="btn s ghost" data-a="close" title="Close">${I.x}</button></div></div>
    <div class="db"><div class="fields">${'<div class="k"><span class="skel"></span></div><div><span class="skel"></span></div>'.repeat(6)}</div></div></aside>`;
}
// Hover or press on anything that opens a record: fetch it now, so the click finds it ready.
let hoverT;
const warm = (el) => get("get_record", { type: el.dataset.type, id: Number(el.dataset.id) }, 20000).catch(() => {});
document.addEventListener("pointerover", (e) => { const el = e.target.closest?.('[data-a="open"][data-id]'); clearTimeout(hoverT); if (el) hoverT = setTimeout(() => warm(el), 60); });
document.addEventListener("pointerdown", (e) => { const el = e.target.closest?.('[data-a="open"][data-id]'); if (el) warm(el); });
function closeDrawer() { $("#drawer").innerHTML = ""; closePop(); }
function closePop() { document.querySelectorAll(".pop").forEach((p) => p.remove()); }
function fieldVal(type, f, rec) {
  const v = rec[f];
  if (v == null || v === "") return "";
  if (f === "stage_id") return rec.stage || (S.boot.stages || []).find((s) => s.id === v)?.name || v;
  if (f === "amount") return money(v);
  if (f === "close_date" || f === "next_step_due") return dfmt(v, { month: "short", day: "numeric", year: "numeric" });
  return String(v).replace(/_/g, " ");
}
function drawDrawer(keep) {
  const r = S.rec, rec = r.record, t = r.type, sc = keep ? $(".drawer .db")?.scrollTop : 0;
  const proof = {}; for (const h of r.proof) proof[h.field] ||= h;
  const title = t === "deals" ? rec.name : rec.name || rec.email;
  const sub = t === "deals" ? `${rec.company} · ${rec.status === "open" ? rec.stage : rec.status}` : t === "people" ? [rec.title, r.company?.name].filter(Boolean).join(" · ") : [rec.domain, rec.industry].filter(Boolean).join(" · ");
  const fields = SHOW[t].map((f) => { const p = proof[f], locked = r.locks.includes(f), v = fieldVal(t, f, rec);
    return `<div class="k">${LABEL[f]}</div><div class="fv" data-a="edit" data-f="${f}"><span class="v ${v ? "" : "none"}" title="${esc(v)}">${esc(v || "empty")}</span>${p || locked ? `<button class="pf ${locked ? "lock" : isPerson(p) ? "person" : ""}" data-a="proof" data-f="${f}" title="Why this value"><i></i></button>` : ""}</div>`; }).join("");
  const prep = (b) => `<div class="body"><b>${esc(b.headline || "")}</b>\n\n${esc(b.where_we_are || "")}${(b.people || []).length ? `\n\nPeople\n${b.people.map((p) => `• ${esc(p.name)}: ${esc(p.note)}`).join("\n")}` : ""}${(b.open_objections || []).length ? `\n\nOpen objections\n${b.open_objections.map((x) => `• ${esc(x)}`).join("\n")}` : ""}${(b.news || []).length ? `\n\nNews\n${b.news.map((n) => `• ${esc(n.title)} — ${esc(n.why_it_matters || "")}`).join("\n")}` : ""}${(b.ask_them || []).length ? `\n\nAsk them\n${b.ask_them.map((x) => `• ${esc(x)}`).join("\n")}` : ""}${b.watch_out ? `\n\nWatch out: ${esc(b.watch_out)}` : ""}</div>`;
  const ev = (a, i) => `<div class="ev ${a.kind === "email" ? a.direction : a.kind}"><div class="eh" data-a="ev" data-i="${i}"><b>${esc({ email: a.direction === "out" ? "We wrote" : "They wrote", meeting: new Date(a.at) > new Date() ? "Meeting (coming)" : "Meeting", transcript: "Meeting notes", prep: "Prep", note: "Note", call: "Call", form: "Form" }[a.kind] || a.kind)}</b><span class="clip grow">${esc(a.subject || "")}</span><span class="when">${new Date(a.at) > new Date() ? tfmt(a.at) : dfmt(a.at)}</span></div>
    ${a.kind === "prep" && a.meta?.brief ? prep(a.meta.brief) : a.body ? `<div class="body" ${i > 1 && a.kind !== "prep" ? "hidden" : ""}>${esc(a.body)}${a.len > 1600 ? "\n…" : ""}</div>` : ""}</div>`;
  $("#drawer").innerHTML = `<div class="scrim${keep ? " still" : ""}" data-a="close"></div><aside class="drawer glass${keep ? " still" : ""}">
    <div class="dh"><div class="row"><div class="grow"><div class="label">${t === "deals" ? "Deal" : t === "people" ? "Person" : "Company"}</div><h2>${esc(title)}</h2><div class="muted">${esc(sub)}</div></div>
      ${t !== "companies" && r.company ? `<button class="btn s" data-a="open" data-type="companies" data-id="${r.company.id}">Company</button>` : ""}<button class="btn s ghost" data-a="close" title="Close">${I.x}</button></div>
      ${r.company?.data?.summary ? `<div style="margin-top:8px">${esc(r.company.data.summary)}</div>` : ""}</div>
    <div class="db">
      ${r.asks.map((a) => `<div class="banner"><div class="grow"><b style="font-weight:600">${esc(a.question)}</b></div>${(a.options || []).map((o) => `<button class="btn s" data-a="answer" data-id="${a.id}" data-v="${esc(o)}">${esc(o)}</button>`).join("")}<button class="btn s" data-a="answerText" data-id="${a.id}">Answer</button></div>`).join("")}
      ${r.drafts.filter((d) => ["local", "in_mailbox"].includes(d.status)).map((d) => `<div class="draft"><div class="row"><span class="chip ember">${d.status === "in_mailbox" ? "Draft in your mailbox" : "Draft"}</span><span class="muted clip grow">to ${esc(d.to_email)}</span><span class="dim mono" style="font-size:11px">${ago(d.created_at)}</span></div>
        <div style="margin-top:6px;font-size:12.5px" class="muted">${esc(d.why || "")}</div><div style="margin-top:8px;font-weight:600">${esc(d.subject)}</div><pre>${esc(d.body)}</pre>
        <div class="row"><button class="btn s dark" data-a="copyDraft" data-id="${d.id}">Copy</button><button class="btn s" data-a="draftStatus" data-id="${d.id}" data-s="sent">I sent it</button><button class="btn s ghost" data-a="draftStatus" data-id="${d.id}" data-s="dismissed">Dismiss</button></div></div>`).join("")}
      <div class="sec" style="margin-top:4px"><span class="label">Fields · <span style="text-transform:none;letter-spacing:0">orange dot = set by the CRM with proof, blue = set by a person, black = locked</span></span><div class="fields">${fields}</div></div>
      ${t === "companies" && rec.fit_reasons?.length ? `<div class="row wrap" style="margin-top:8px;gap:6px">${rec.fit_reasons.map((x) => `<span class="chip">${esc(x)}</span>`).join("")}</div>` : ""}
      ${r.tasks.length ? `<div class="sec"><span class="label">Promises and tasks</span>${r.tasks.map((k) => `<div class="item"><button class="switch ${k.status === "done" ? "on" : ""}" style="transform:scale(.72);margin:-2px -6px 0 -6px" data-a="task" data-id="${k.id}" data-open="${k.status === "done" ? 1 : ""}" title="Done"></button><div class="grow"><span style="${k.status === "done" ? "text-decoration:line-through;color:var(--ink-3)" : "font-weight:550"}">${esc(k.title)}</span> ${k.kind === "promise" ? `<span class="chip">we promised</span>` : ""} ${k.status === "open" && k.due && new Date(k.due) < new Date(new Date().toDateString()) ? `<span class="chip bad">due ${dfmt(k.due)}</span>` : k.due ? `<span class="chip">due ${dfmt(k.due)}</span>` : ""}${k.proof ? `<div class="quote">${esc(k.proof)}</div>` : ""}</div></div>`).join("")}</div>` : ""}
      ${r.signals.length ? `<div class="sec"><span class="label">Signals</span>${r.signals.slice(0, 12).map((g) => `<div class="item"><span class="chip ${["objection", "risk", "stalled", "promise_overdue", "awaiting_us", "person_left", "champion_silent", "competitor"].includes(g.type) ? "bad" : "ember"}">${esc(g.type.replace(/_/g, " "))}</span><div class="grow">${esc(g.text)}${g.proof ? `<div class="quote">${esc(g.proof)}</div>` : ""}</div><span class="dim mono nowrap" style="font-size:11px">${dfmt(g.at)}</span></div>`).join("")}</div>` : ""}
      ${t !== "people" && r.people.length ? `<div class="sec"><span class="label">People</span>${r.people.map((p) => `<div class="item" style="cursor:pointer" data-a="open" data-type="people" data-id="${p.id}"><div class="grow"><b style="font-weight:600">${esc(p.name)}</b> <span class="muted">${esc(p.title || "")}</span>${p.gone ? ` <span class="chip bad">left</span>` : ""}<div class="muted mono" style="font-size:11px">${esc(p.email)}</div></div>${p.role ? `<span class="chip ${p.role === "champion" ? "ember" : ""}">${esc(p.role.replace("_", " "))}</span>` : ""}</div>`).join("")}</div>` : ""}
      ${t !== "deals" && r.deals.length ? `<div class="sec"><span class="label">Deals</span>${r.deals.map((d) => `<div class="item" style="cursor:pointer" data-a="open" data-type="deals" data-id="${d.id}">${led(d.status === "open" ? d.health : d.status)}<div class="grow"><b style="font-weight:600">${esc(d.name)}</b><div class="muted" style="font-size:12.5px">${esc(d.why || "")}</div></div><span class="chip">${esc(d.status === "open" ? d.stage : d.status)}</span><span class="mono">${money(d.amount)}</span></div>`).join("")}</div>` : ""}
      ${r.company ? `<div class="sec"><span class="label">Ask about this account</span><div class="row"><input type="text" id="askrec" placeholder="What did they say about pricing?"><button class="btn s" data-a="askRec">Ask</button></div><div id="askrecOut"></div></div>` : ""}
      <div class="sec"><div class="row" style="margin-bottom:8px"><span class="label grow">Timeline</span>${r.company ? `<button class="btn s ghost" data-a="note">Add a note</button>` : ""}</div><div class="tl">${r.timeline.map(ev).join("") || `<div class="muted">Nothing yet.</div>`}</div></div>
    </div></aside>`;
  if (sc) $(".drawer .db").scrollTop = sc;
}
ACT.open = (el) => openRec(el.dataset.type, el.dataset.id);
ACT.close = () => { S.open = null; closeDrawer(); };
ACT.ev = (el) => { const b = el.parentElement.querySelector(".body"); if (b) b.hidden = !b.hidden; };
ACT.task = guard(async (el) => { await api("complete_task", { id: Number(el.dataset.id), open: !!el.dataset.open }); await openRec(S.open.type, S.open.id, true); });
ACT.copyDraft = guard(async (el) => { const d = S.rec.drafts.find((x) => x.id === Number(el.dataset.id)); await navigator.clipboard.writeText(`${d.subject}\n\n${d.body}`); toast("Copied"); });
ACT.draftStatus = guard(async (el) => { await api("set_draft_status", { id: Number(el.dataset.id), status: el.dataset.s }); await refresh(); });
ACT.note = guard(async () => { const body = await promptBox("Add a note", "The CRM reads it as evidence on its next pass."); if (!body) return; await api("log_activity", { company_id: S.rec.company.id, kind: "note", body }); await openRec(S.open.type, S.open.id, true); toast("Note added"); });
ACT.askRec = guard(async () => { const q = $("#askrec").value.trim(); if (!q) return; $("#askrecOut").innerHTML = `<div class="row muted" style="margin-top:8px"><div class="spin"></div> Reading the timeline…</div>`; try { const r = await api("ask_record", { company_id: S.rec.company.id, question: q }); $("#askrecOut").innerHTML = `<div class="quote" style="font-style:normal;margin-top:8px">${esc(r.answer)}</div>`; } catch (e) { $("#askrecOut").innerHTML = ""; throw e; } });
ACT.edit = (el, e) => {
  if (e.target.closest("[data-a=proof]") || el.querySelector("input,select")) return;
  const f = el.dataset.f, t = S.rec.type, rec = S.rec.record, cur = rec[f] ?? "";
  const opts = f === "stage_id" ? S.boot.stages.map((s) => [s.id, s.name]) : OPTIONS[f]?.map((o) => [o, o.replace("_", " ")]);
  el.innerHTML = opts ? `<select>${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`
    : `<input type="${["amount", "fit"].includes(f) ? "number" : "text"}" value="${esc(["close_date", "next_step_due"].includes(f) && cur ? String(cur).slice(0, 10) : cur)}" ${["close_date", "next_step_due"].includes(f) ? 'placeholder="YYYY-MM-DD"' : ""}>`;
  const inp = el.firstElementChild; inp.focus(); inp.select?.();
  let done = false;
  const R = S.rec; // the record being changed: a rollback touches only it, even if another record is open by then
  const save = guard(async () => { if (done) return; done = true; const v = inp.value; if (String(v) === String(cur ?? "")) return drawDrawer(true);
    // The new value shows at once; the server confirms it, or the old value comes back with the error.
    const val = opts && f === "stage_id" ? Number(v) : v, was = { v: rec[f], stage: rec.stage, locks: [...R.locks] };
    rec[f] = val === "" ? null : val; if (f === "stage_id") rec.stage = S.boot.stages.find((s) => s.id === val)?.name || rec.stage; if (!R.locks.includes(f)) R.locks.push(f); drawDrawer(true);
    S.saving = true;
    try { await api("update_record", { type: t, id: rec.id, fields: { [f]: val } }); toast("Saved. This field is now locked to your value."); S.saving = false; refresh().catch(() => {}); }
    catch (err) { S.saving = false; rec[f] = was.v; rec.stage = was.stage; R.locks = was.locks; if (S.rec === R) drawDrawer(true); throw err; } });
  inp.onblur = save; inp.onchange = opts ? save : null;
  inp.onkeydown = (k) => { if (k.key === "Enter") inp.blur(); if (k.key === "Escape") { done = true; drawDrawer(true); } };
};
ACT.proof = (el, e) => {
  e.stopPropagation(); closePop();
  const f = el.dataset.f, hist = S.rec.proof.filter((h) => h.field === f), h = hist[0], locked = S.rec.locks.includes(f);
  const who = (h) => (isPerson(h) ? esc(h.by) : h.by === "import" ? "the import" : h.by.startsWith("agent:") ? `an agent (${esc(h.by.slice(6))})` : "the CRM");
  const pop = document.createElement("div"); pop.className = "pop";
  pop.innerHTML = `<div class="row"><span class="label grow">${LABEL[f]}</span>${locked ? `<span class="chip dark">locked</span>` : ""}</div>
    ${h ? `<div style="margin-top:8px">Set by <b>${who(h)}</b> ${ago(h.at)}${h.confidence != null ? ` · <span class="mono">${Math.round(h.confidence * 100)}%</span> sure` : ""}</div>
      ${h.proof ? `<div class="quote">${esc(h.proof)}</div>` : `<div class="muted" style="margin-top:6px">No quote on file for this change.</div>`}
      ${h.activity_subject ? `<div class="muted" style="margin-top:6px">From: ${esc(h.activity_kind)} “${esc(h.activity_subject)}” · ${dfmt(h.activity_at)}</div>` : ""}
      ${hist.length > 1 ? `<div class="muted" style="margin-top:8px">${hist.length - 1} earlier value${hist.length > 2 ? "s" : ""}: ${hist.slice(1, 4).map((x) => esc(f === "stage_id" ? S.boot.stages.find((s) => s.id === x.new)?.name || x.new : x.new)).join(" ← ")}</div>` : ""}` : `<div class="muted" style="margin-top:8px">Locked by a person.</div>`}
    <div class="row" style="margin-top:12px"><button class="btn s" data-a="lock" data-f="${f}" data-on="${locked ? "" : 1}">${locked ? "Unlock: let the CRM update it" : "Lock: the CRM will not change it"}</button></div>`;
  document.body.append(pop);
  const b = el.getBoundingClientRect(); pop.style.top = `${Math.min(window.innerHeight - pop.offsetHeight - 12, b.bottom + 6)}px`; pop.style.left = `${Math.max(12, Math.min(window.innerWidth - 352, b.right - 340))}px`;
};
ACT.lock = guard(async (el) => { const R = S.rec, f = el.dataset.f, on = !!el.dataset.on, was = [...R.locks];
  R.locks = on ? [...new Set([...was, f])] : was.filter((x) => x !== f); closePop(); drawDrawer(true);
  try { await api(on ? "lock_field" : "unlock_field", { type: R.type, id: R.record.id, field: f }); }
  catch (e) { R.locks = was; if (S.rec === R) drawDrawer(true); throw e; } // roll back only the record that was changed
  if (S.open) openRec(S.open.type, S.open.id, true); });

// ---------- search ----------
let qT;
document.addEventListener("input", (e) => {
  if (e.target.id !== "q") return;
  clearTimeout(qT); const q = e.target.value.trim();
  if (q.length < 2) return void ($("#results").innerHTML = "");
  qT = setTimeout(guard(async () => { const r = await api("search", { q }); const row = (type, id, a, b) => `<a href="#" data-a="open" data-type="${type}" data-id="${id}"><span class="chip">${type === "people" ? "person" : type.slice(0, -1).replace("ie", "y")}</span><b style="font-weight:600" class="clip">${esc(a)}</b><span class="muted clip">${esc(b || "")}</span></a>`;
    const html = [...r.deals.map((d) => row("deals", d.id, d.company, d.name)), ...r.companies.map((c) => row("companies", c.id, c.name, c.domain)), ...r.people.map((p) => row("people", p.id, p.name, p.email))].join("");
    $("#results").innerHTML = `<div class="results">${html || `<div class="empty" style="padding:14px">No match.</div>`}</div>`; }), 180);
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".pop") && !e.target.closest("[data-a=proof]")) closePop();
  if (!e.target.closest(".search")) { const r = $("#results"); if (r) r.innerHTML = ""; }
  const el = e.target.closest("[data-a]"); if (!el) return;
  const fn = ACT[el.dataset.a]; if (!fn) return;
  if (el.tagName === "A" && el.getAttribute("href") === "#") e.preventDefault();
  if (el.dataset.a === "open") { const r = $("#results"); if (r) r.innerHTML = ""; }
  fn(el, e);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { if (document.querySelector(".pop")) closePop(); else if (S.open) ACT.close(); }
  if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); $("#q")?.focus(); }
});
window.addEventListener("hashchange", () => { S.open = null; closeDrawer(); go(); });
