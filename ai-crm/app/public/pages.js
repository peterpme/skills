// AI CRM web UI: Ask, Budget and outcomes, Work log, Settings. Loaded after app.js.
"use strict";

// ---------- Ask ----------
const ASK_IDEAS = ["Which open deals have had no contact in 10 days?", "What is the win rate by lead source?", "Which objections come up most in lost deals?", "How much pipeline is in each stage?", "Which companies have the most new signals this week?"];
function chart(c, rows) {
  if (!c || !rows.length || rows[0][c.x] === undefined || rows[0][c.y] === undefined) return "";
  const pts = rows.slice(0, 24).map((r) => ({ x: r[c.x] instanceof Object ? JSON.stringify(r[c.x]) : String(r[c.x] ?? "").slice(0, 10) === String(r[c.x] ?? "") ? String(r[c.x] ?? "") : String(r[c.x]), y: Number(r[c.y]) || 0 }));
  const max = Math.max(...pts.map((p) => p.y), 1), W = 720, H = 220, pad = 28, bw = (W - pad * 2) / pts.length;
  const lab = (s) => esc(/^\d{4}-\d{2}-\d{2}T/.test(s) ? s.slice(5, 10) : s.length > 12 ? `${s.slice(0, 11)}…` : s);
  const marks = c.type === "line"
    ? `<polyline fill="none" stroke="url(#eg)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" points="${pts.map((p, i) => `${pad + bw * (i + 0.5)},${H - pad - (p.y / max) * (H - pad * 2)}`).join(" ")}"/>${pts.map((p, i) => `<circle cx="${pad + bw * (i + 0.5)}" cy="${H - pad - (p.y / max) * (H - pad * 2)}" r="4" fill="#fff" stroke="#ff7700" stroke-width="2"><title>${esc(p.x)}: ${p.y.toLocaleString()}</title></circle>`).join("")}`
    : pts.map((p, i) => { const h = Math.max(2, (p.y / max) * (H - pad * 2)); return `<rect x="${pad + bw * i + bw * 0.16}" y="${H - pad - h}" width="${bw * 0.68}" height="${h}" rx="5" fill="url(#eg)"><title>${esc(p.x)}: ${p.y.toLocaleString()}</title></rect><text x="${pad + bw * (i + 0.5)}" y="${H - pad - h - 6}" text-anchor="middle" font-size="10.5" font-family="Geist Mono" fill="rgba(22,10,2,.6)">${p.y >= 1000 ? `${(p.y / 1000).toFixed(p.y >= 10000 ? 0 : 1)}k` : +p.y.toFixed(1)}</text>`; }).join("");
  return `<div class="well" style="padding:10px;margin:12px 0"><svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto"><defs><linearGradient id="eg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffab52"/><stop offset="1" stop-color="#f0620a"/></linearGradient></defs>
    <line x1="${pad}" y1="${H - pad}" x2="${W - pad}" y2="${H - pad}" stroke="rgba(22,10,2,.15)"/>${marks}
    ${pts.map((p, i) => (pts.length <= 12 || i % Math.ceil(pts.length / 12) === 0 ? `<text x="${pad + bw * (i + 0.5)}" y="${H - 9}" text-anchor="middle" font-size="10.5" font-family="Geist" fill="rgba(22,10,2,.55)">${lab(p.x)}</text>` : "")).join("")}</svg></div>`;
}
PAGES.ask = {
  html() {
    const a = S.data.ask;
    return `<div class="glass card"><div class="askbox"><input type="text" id="askq" placeholder="Ask anything about your pipeline" value="${esc(S.data.askq || "")}"><button class="btn ember" data-a="ask" style="height:44px;padding:0 20px">Ask</button></div>
      <div class="row wrap" style="margin-top:12px;gap:6px">${ASK_IDEAS.map((q) => `<button class="btn s" data-a="askIdea">${esc(q)}</button>`).join("")}</div></div>
    ${S.busy.ask ? `<div class="glass card" style="margin-top:14px"><div class="row muted"><div class="spin"></div> Writing a query and reading the rows…</div></div>` : ""}
    ${a ? `<div class="glass card" style="margin-top:14px"><div class="label">${esc(a.title || "Answer")}</div><div style="font-size:17px;line-height:1.45;margin-top:8px;max-width:80ch">${esc(a.answer)}</div>
      ${chart(a.chart, a.rows)}
      ${a.rows.length ? `<div class="glass sheet" style="margin-top:12px"><div style="overflow:auto;max-height:340px"><table><thead><tr>${Object.keys(a.rows[0]).map((k) => `<th>${esc(k.replace(/_/g, " "))}</th>`).join("")}</tr></thead><tbody>${a.rows.slice(0, 100).map((r) => `<tr>${Object.values(r).map((v) => `<td class="clip ${typeof v === "number" ? "num" : ""}">${esc(v == null ? "" : typeof v === "object" ? JSON.stringify(v) : /^\d{4}-\d{2}-\d{2}T/.test(String(v)) ? dfmt(v, { month: "short", day: "numeric", year: "numeric" }) : typeof v === "number" ? v.toLocaleString() : v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>` : ""}
      <details style="margin-top:12px"><summary class="muted" style="cursor:pointer">The query it ran</summary><div class="code" style="margin-top:8px">${esc(a.sql)}</div></details></div>` : ""}`;
  },
  after() { const i = $("#askq"); if (i) i.onkeydown = (e) => { if (e.key === "Enter") ACT.ask(); }; },
};
ACT.ask = guard(async () => { const q = $("#askq").value.trim(); if (!q) return; S.data.askq = q; S.busy.ask = true; S.data.ask = null; paint(); try { S.data.ask = await api("ask", { question: q }); } finally { S.busy.ask = false; paint(); } });
ACT.askIdea = (el) => { $("#askq").value = el.textContent; ACT.ask(); };

// ---------- Budget and outcomes ----------
function gauge(b) {
  const pct = b.monthly_credits ? Math.min(1, b.spent_month / b.monthly_credits) : 0, fl = b.monthly_credits ? Math.min(1, (b.floor_per_day * 30.5) / b.monthly_credits) : 0;
  const cx = 140, cy = 150, r = 112, a = Math.PI * (1 - pct), nx = cx + Math.cos(a) * (r - 22), ny = cy - Math.sin(a) * (r - 22);
  const arc = (rr) => `M ${cx - rr} ${cy} A ${rr} ${rr} 0 0 1 ${cx + rr} ${cy}`;
  const ticks = Array.from({ length: 21 }, (_, i) => { const t = Math.PI * (1 - i / 20), l = i % 5 === 0 ? 12 : 6; return `<line x1="${cx + Math.cos(t) * (r + 12)}" y1="${cy - Math.sin(t) * (r + 12)}" x2="${cx + Math.cos(t) * (r + 12 + l)}" y2="${cy - Math.sin(t) * (r + 12 + l)}" stroke="rgba(22,10,2,${i % 5 === 0 ? 0.5 : 0.22})" stroke-width="${i % 5 === 0 ? 2 : 1.2}" stroke-linecap="round"/>`; }).join("");
  return `<div class="gauge"><svg viewBox="0 0 280 176"><defs><linearGradient id="gg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffc27a"/><stop offset=".6" stop-color="#ff7700"/><stop offset="1" stop-color="#e2470a"/></linearGradient>
      <filter id="gs" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="1.5" stdDeviation="1.5" flood-color="#160a02" flood-opacity=".35"/></filter><radialGradient id="cap" cx=".35" cy=".3"><stop offset="0" stop-color="#6a5a4e"/><stop offset="1" stop-color="#160a02"/></radialGradient></defs>
    ${ticks}
    <path d="${arc(r)}" fill="none" stroke="rgba(22,10,2,.1)" stroke-width="18" stroke-linecap="round"/>
    <path d="${arc(r)}" fill="none" stroke="rgba(255,255,255,.7)" stroke-width="1" transform="translate(0,10)" opacity=".8"/>
    <path d="${arc(r)}" fill="none" stroke="url(#gg)" stroke-width="18" stroke-linecap="round" pathLength="100" stroke-dasharray="${(pct * 100).toFixed(2)} 100" style="filter:drop-shadow(0 0 6px rgba(255,119,0,.55))"/>
    <path d="${arc(r - 17)}" fill="none" stroke="#160a02" stroke-opacity=".7" stroke-width="4" stroke-linecap="round" pathLength="100" stroke-dasharray="${(fl * 100).toFixed(2)} 100"><title>The floor: reading and organizing for a full month</title></path>
    <line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="#160a02" stroke-width="3.5" stroke-linecap="round" filter="url(#gs)"/><circle cx="${cx}" cy="${cy}" r="9" fill="url(#cap)" filter="url(#gs)"/><circle cx="${cx - 2}" cy="${cy - 2.500}" r="2.500" fill="rgba(255,255,255,.5)"/>
    <text x="${cx - r - 4}" y="${cy + 20}" font-size="10.5" font-family="Geist Mono" fill="rgba(22,10,2,.5)" text-anchor="middle">$0</text><text x="${cx + r + 4}" y="${cy + 20}" font-size="10.5" font-family="Geist Mono" fill="rgba(22,10,2,.5)" text-anchor="middle">${money(b.monthly_usd)}</text></svg>
    <div class="lcd" style="margin-top:2px">${cents(b.spent_month)} <small>of ${b.monthly_usd ? money(b.monthly_usd) : "no budget"} this month</small></div></div>`;
}
const JOBCHIP = { rescue: "Follow-up draft", lead_response: "Lead response", meeting_prep: "Meeting prep", signals: "Outside signals", enrich: "Fill missing data", winloss: "Win / loss learning" };
PAGES.budget = {
  async load(g = get) { [S.data.plan, S.data.spend] = await Promise.all([g("get_plan"), g("spend")]); },
  html() {
    const { items, budget: b, more, scores } = S.data.plan, st = S.boot.status, sp = S.data.spend;
    const live = items.filter((w) => !w.cut && w.status !== "skipped_budget"), cut = items.filter((w) => w.cut || w.status === "skipped_budget");
    const row = (w, i) => `<div class="work ${w.cut || w.status === "skipped_budget" ? "cut" : w.status}"><span class="rk">${i + 1}</span><div class="ti clip">${esc(w.title)}</div>
      <span class="mono dim" style="font-size:11.5px" title="Chance it pays off × what it is worth, and what it costs">${Math.round(w.p * 100)}% × ${money(w.worth / 100)} · ${cents(w.est)}</span>
      ${w.status === "done" ? `<span class="chip good">done · ${cents(w.credits)}</span>` : w.status === "running" ? `<span class="chip ember">working</span>` : w.status === "failed" ? `<span class="chip bad">failed</span>` : w.cut || w.status === "skipped_budget" ? `<button class="btn s" data-a="runWork" data-id="${w.id}">Do it anyway</button>` : `<button class="btn s" data-a="runWork" data-id="${w.id}">Do now</button>`}
      <div class="re"><span class="chip" style="margin-right:6px">${JOBCHIP[w.job] || w.job}</span>${esc(w.reason || "")}${w.tbl && w.rec_id && w.tbl !== "activities" ? ` <a href="#" data-a="open" data-type="${w.tbl}" data-id="${w.rec_id}">open</a>` : ""}</div></div>`;
    const maxDay = Math.max(1, ...sp.by_day.map((d) => d.floor + d.ranked));
    return `<div class="grid g-budget">
      <div class="col">
        <div class="glass card"><div class="head"><h2>Monthly budget</h2></div>${gauge(b)}
          <div class="row" style="margin-top:14px"><div style="position:relative" class="grow"><span style="position:absolute;left:11px;top:8px" class="muted">$</span><input type="number" id="bud" min="0" step="10" style="padding-left:22px" placeholder="a month" value="${b.monthly_usd || ""}"></div><button class="btn dark" data-a="setBud">Save</button></div>
          <div class="grid g2" style="margin-top:12px;gap:10px">
            <div class="stat"><span class="label">Floor</span><b>${cents(b.floor_per_day)}<small> / day</small></b><small>read, organize, brief${b.floor_measured ? "" : " · estimate"}</small></div>
            <div class="stat"><span class="label">Left today</span><b>${cents(b.left_today)}</b><small>for ranked work</small></div></div>
          <p class="muted" style="font-size:12.5px;margin:12px 0 0">The floor always runs (black arc). The rest goes to the ranked list, top first. An unused day rolls into the next.</p></div>
        <div class="glass card"><div class="head"><h2>Outcomes</h2></div>
          <div class="row wrap" style="gap:6px;margin-bottom:10px">${st.outcomes.length ? st.outcomes.map((o) => `<span class="chip ember">${esc(o.label)}</span>`).join("") : `<span class="muted">None yet. Work is ranked by pipeline value alone.</span>`}</div>
          <textarea id="want" placeholder="Say what you want, in one or two sentences. Example: 15 qualified meetings a month. No deal stuck for more than 10 days. Never contact our competitors.">${""}</textarea>
          <div class="row" style="margin-top:8px"><span class="muted grow" style="font-size:12.5px">Work that serves an outcome ranks 1.5× higher. Rules you say here become standing instructions.</span><button class="btn" data-a="setWant">Set</button></div></div>
        <div class="glass card"><div class="head"><h2>Spend, last 30 days</h2><span class="grow"></span><span class="chip dark">floor</span><span class="chip ember">ranked</span></div>
          ${sp.by_day.length ? `<div class="bars">${sp.by_day.map((d) => `<div class="b" style="height:${Math.max(3, ((d.floor + d.ranked) / maxDay) * 100)}%" title="${dfmt(d.day)}: ${cents(d.floor)} floor, ${cents(d.ranked)} ranked"><i class="f" style="flex:${d.floor}"></i><i class="r" style="flex:${d.ranked}"></i></div>`).join("")}</div>` : `<div class="muted">No spend yet.</div>`}
          <div class="list" style="margin-top:8px">${sp.by_what.slice(0, 8).map((w) => `<div class="item" style="padding:6px 2px"><span class="grow">${esc(w.what)}</span><span class="chip ${w.floor ? "dark" : "ember"}">${w.floor ? "floor" : "ranked"}</span><span class="mono">${cents(w.credits)}</span></div>`).join("")}</div></div>
      </div>
      <div class="col">
        <div class="glass card"><div class="head"><h2>Today's ranked work</h2><span class="chip">${items.filter((w) => w.status === "done").length} done · ${live.filter((w) => w.status === "planned").length} next${cut.length ? ` · ${cut.length} over budget` : ""}</span><span class="grow"></span><button class="btn s" data-a="replan">Rank again</button><button class="btn s dark" data-a="job" data-kind="work2">Work the list</button></div>
          ${!b.monthly_usd ? `<div class="banner"><i class="led warn"></i>No monthly budget is set. Only reading and organizing run by themselves. You can still run a piece of work by hand.</div>` : ""}
          ${items.length ? `<div class="worklist">${live.map(row).join("")}${cut.length ? `<div class="cutline">Budget line · below here needs more budget</div>${cut.map((w, i) => row(w, live.length + i)).join("")}` : b.monthly_usd ? `<div class="cutline" style="color:var(--good)">Everything on today's list fits the budget</div>` : ""}</div>` : `<div class="empty">Nothing to rank yet. The list fills when there are deals, meetings and new leads.</div>`}</div>
        ${more.length ? `<div class="glass card"><div class="head"><h2>What more budget would buy</h2></div><div class="grid g3">${more.map((m) => `<div class="stat"><span class="label">${esc(m.label)}</span><b>+${money(m.usd_month)}<small> / mo</small></b><small>${m.items} more ${m.items === 1 ? "item" : "items"} a day</small></div>`).join("")}</div></div>` : ""}
        <div class="glass card"><div class="head"><h2>Scorecards</h2><span class="muted">What each kind of work cost and what came of it. These replace the estimates.</span></div>
          <table><thead><tr><th>Work</th><th class="num">Runs</th><th class="num">Cost</th><th>Came of it</th><th class="num">Pays off</th></tr></thead><tbody>${scores.map((j) => `<tr><td>${esc(j.label)}</td><td class="num">${j.runs}</td><td class="num">${cents(j.credits)}</td><td>${Object.entries(j.results).map(([k, n]) => `<span class="chip good">${n} ${esc(k.replace("_", " "))}</span>`).join(" ") || `<span class="dim">—</span>`}</td><td class="num">${Math.round(j.p * 100)}%${j.estimate ? ` <span class="chip">estimate</span>` : ""}</td></tr>`).join("")}</tbody></table></div>
      </div></div>`;
  },
};
ACT.replan = guard(async () => { await api("replan"); await refresh(); toast("Ranked again"); });
ACT.runWork = guard(async (el) => { el.disabled = true; const r = await api("run_work", { ids: [Number(el.dataset.id)] }); toast("Working on it…"); watch(r.job_id); });
const jobOrig = ACT.job;
ACT.job = guard(async (el) => { if (el.dataset.kind !== "work2") return jobOrig(el); const ids = S.data.plan.items.filter((w) => w.status === "planned" && !w.cut).map((w) => w.id); if (!ids.length) return toast("Nothing left inside today's budget."); const r = await api("run_work", { ids }); toast(`Working ${ids.length} items…`); watch(r.job_id); });

// ---------- Work log ----------
PAGES.log = {
  async load(g = get) { S.data.runs = await g("list_runs", { limit: 80 }); },
  html() {
    const runs = S.data.runs;
    if (!runs.length) return `<div class="glass card empty">No runs yet.</div>`;
    return `<div class="glass card"><div class="list">${runs.map((r) => `<div class="item runrow"><i style="margin-top:6px" class="led ${r.undone_at ? "" : r.status === "error" ? "bad" : r.status === "running" ? "ember pulse" : "good"}"></i>
      <div class="grow" style="cursor:pointer" data-a="runOpen" data-id="${r.id}"><div class="row" style="gap:8px"><b style="font-weight:600">${esc(r.label)}</b><span class="chip">${esc(r.trigger?.startsWith("agent:") ? r.trigger : r.trigger?.includes("@") ? "by a person" : r.trigger || "schedule")}</span>${r.undone_at ? `<span class="chip dark">undone</span>` : ""}<span class="dim mono" style="font-size:11px">${ago(r.started_at)}</span></div>
        <div class="muted clip" style="max-width:90ch">${esc(r.summary || (r.status === "running" ? "Working…" : ""))}</div><div id="run${r.id}"></div></div>
      <span class="mono nowrap" title="credits">${cents(r.credits)}</span><span class="chip">${r.changes} ${r.changes === 1 ? "change" : "changes"}</span>
      ${r.undone_at || r.status === "running" ? `<span style="width:76px"></span>` : `<button class="btn s" data-a="undo" data-id="${r.id}" title="Put back every field this run changed and remove what it created">${I.undo} Undo</button>`}</div>`).join("")}</div></div>`;
  },
};
ACT.runOpen = guard(async (el) => {
  const box = $(`#run${el.dataset.id}`); if (box.innerHTML) return void (box.innerHTML = "");
  box.innerHTML = `<div class="row muted" style="margin-top:8px"><div class="spin"></div></div>`;
  const r = await get("get_run", { id: Number(el.dataset.id) }, 60000), st = S.boot.stages;
  const val = (c, v) => (v == null ? "empty" : c.field === "stage_id" ? st.find((s) => s.id === v)?.name || v : c.field === "merged" ? "merge" : typeof v === "object" ? JSON.stringify(v).slice(0, 60) : String(v).slice(0, 80));
  box.innerHTML = `<div class="well runbox" style="margin-top:8px;padding:10px 12px;font-size:12.5px;cursor:default">${r.steps.map((s) => `<div>• ${esc(s.text)}</div>`).join("") || `<div class="muted">No steps recorded.</div>`}
    ${r.changes.length ? `<div class="label" style="margin:10px 0 4px">Field changes</div>${r.changes.slice(0, 40).map((c) => `<div class="${c.undone ? "dim" : ""}"><span class="mono">${esc(c.tbl)} ${c.rec_id}</span> · ${esc(c.field.replace("_id", ""))}: ${esc(val(c, c.old))} → <b>${esc(val(c, c.new))}</b>${c.proof ? ` <span class="muted">“${esc(String(c.proof).slice(0, 110))}”</span>` : ""}</div>`).join("")}${r.changes.length > 40 ? `<div class="muted">and ${r.changes.length - 40} more</div>` : ""}` : ""}
    ${r.spend.length ? `<div class="label" style="margin:10px 0 4px">Spend</div>${r.spend.map((s) => `<span class="chip" style="margin-right:6px">${esc(s.what)} ${cents(s.credits)}</span>`).join("")}` : ""}</div>`;
});
ACT.undo = guard(async (el) => { if (!await confirmBox("Undo this run? Every field it changed goes back, and the records, tasks, signals and drafts it created are removed.")) return; const r = await api("undo_run", { id: Number(el.dataset.id) }); toast(`Undone: ${r.fields ?? 0} fields put back, ${r.removed ?? 0} items removed`); await refresh(); });

// ---------- Settings ----------
PAGES.settings = {
  async load(g = get) { [S.data.set, S.data.conns, S.data.imp] = await Promise.all([g("settings"), g("list_connections"), g("last_import").catch((e) => { if (e === MISS) throw e; return null; })]); S.data.opts ||= null; },
  html() {
    const s = S.data.set, c = S.data.conns, o = S.data.opts, origin = location.origin, st = S.boot.status;
    const mine = (slug) => c.connections.filter((x) => x.toolkit === slug);
    const connRow = (x) => `<div class="conn"><div class="ic">${esc((x.name || x.toolkit)[0].toUpperCase())}</div><div class="grow"><b style="font-weight:600">${esc(x.name || x.toolkit)}</b> <span class="muted">${esc(x.account_email || x.member_email || "")}</span>
      <div class="muted" style="font-size:12px">${x.status === "active" ? `Connected · ${x.last_sync ? `read ${ago(x.last_sync)}` : "not read yet"}` : x.status === "pending" ? "Waiting for the sign-in" : esc(x.status)}${x.last_error ? ` · <span style="color:var(--bad)">${esc(x.last_error)}</span>` : ""}</div></div>
      <i class="led ${x.status === "active" ? (x.last_error ? "warn" : "good") : x.status === "pending" ? "ember pulse" : "bad"}"></i>${x.status === "pending" && x.auth_url ? `<a class="btn s" href="${esc(x.auth_url)}" target="_blank" rel="noopener">Open sign-in</a>` : ""}<button class="btn s ghost" data-a="disconnect" data-id="${x.id}">Remove</button></div>`;
    const crm = c.connections.filter((x) => x.kind === "crm"), imp = S.data.imp;
    return `
    <div class="glass set"><div><h2>Your company</h2><p>It reads every thread from your side of the table. What you sell tells it which conversations are sales.</p></div>
      <div class="col"><div class="grid g2"><input type="text" id="co_name" placeholder="Company name" value="${esc(s.company.name)}"><input type="text" id="co_domain" placeholder="yourcompany.com" value="${esc(s.company.domain)}"></div>
        <textarea id="co_pitch" placeholder="What you sell, and to whom. One or two sentences.">${esc(s.company.pitch)}</textarea><div><button class="btn dark" data-a="saveCompany">Save</button></div></div></div>

    <div class="glass set"><div><h2>Connections</h2><p>Each person signs in with their own account. The CRM keeps a connection id, never a password or a token. It reads only threads with people outside your company.</p></div>
      <div>${c.apps.map((a) => `${mine(a.slug).map(connRow).join("")}${mine(a.slug).some((x) => x.member_id === S.boot.me.id) ? "" : `<div class="conn" style="background:transparent;box-shadow:inset 0 0 0 1px rgba(22,10,2,.1)"><div class="ic" style="background:linear-gradient(180deg,#fff,#ece6de);color:var(--ink);box-shadow:inset 0 1px 0 #fff,0 0 0 1px rgba(22,10,2,.1)">${a.label[0]}</div><div class="grow"><b style="font-weight:600">${esc(a.label)}</b><div class="muted" style="font-size:12px">${{ mail: "Emails with people outside your company", calendar: "Meetings: past, coming, moved", notes: "Call transcripts and notes" }[a.kind]}</div></div><button class="btn s dark" data-a="connect" data-t="${a.slug}">Connect</button></div>`}`).join("")}
        <div class="row wrap" style="margin-top:12px"><button class="btn s" data-a="refreshConns">Check sign-ins</button><button class="btn s" data-a="job" data-kind="hourly" ${st.setup.connected ? "" : "disabled"}>Read now</button><button class="btn s" data-a="backfill" ${st.setup.connected ? "" : "disabled"}>Read the past ${s.backfill_months} months</button>
          <span class="grow"></span><span class="muted">Run by itself: every hour, and a plan each morning${s.daily_at ? ` at ${esc(s.daily_at)}` : ""}</span><button class="switch ${s.schedule ? "on" : ""}" data-a="toggle" data-k="schedule" title="Schedule"></button></div></div></div>

    <div class="glass set"><div><h2>Move in from your old CRM</h2><p>Connect it, look at a dry run, then import. Companies, people and deals come over; mail and meetings come from the connections above.</p></div>
      <div>${crm.map((x) => `${connRow(x)}${x.status === "active" ? `<div class="row" style="margin:-2px 0 10px 46px"><button class="btn s" data-a="import" data-id="${x.id}" data-dry="1">Dry run</button><button class="btn s dark" data-a="import" data-id="${x.id}">Import</button></div>` : ""}`).join("")}
        ${o ? (o.crms?.error ? `<div class="muted">${esc(o.crms.error)}</div>` : `<div class="row"><select id="crmPick">${o.crms.map((x) => `<option value="${esc(x.slug)}">${esc(x.name)}</option>`).join("")}</select><button class="btn dark" data-a="connectCrm">Connect</button></div><div id="crmFields"></div>
          ${Array.isArray(o.account) && o.account.length ? `<div class="label" style="margin:14px 0 6px">Already on your Graphed account</div>${o.account.map((a) => `<div class="conn"><div class="ic">${esc(a.toolkit[0].toUpperCase())}</div><div class="grow"><b style="font-weight:600">${esc(a.name || a.toolkit)}</b><div class="muted mono" style="font-size:11px">${esc(a.toolkit)}</div></div><button class="btn s" data-a="adopt" data-id="${esc(a.conn_id)}" data-kind="${a.readable ? "" : "crm"}">Use it${a.readable ? "" : " for the import"}</button></div>`).join("")}` : ""}`) : `<button class="btn" data-a="loadOpts">Choose a CRM</button>`}
        ${imp?.summary ? `<div class="well" style="margin-top:12px;padding:12px"><div class="row"><b style="font-weight:600">${imp.dry ? "Dry run" : "Import"}</b><span class="muted">${ago(imp.at)}</span></div><div style="margin-top:4px">${esc(imp.summary || "")}</div>${imp.stage_map && Object.keys(imp.stage_map).length ? `<div class="muted" style="margin-top:8px;font-size:12px">Stages: ${Object.entries(imp.stage_map).map(([a, b]) => `${esc(a)} → <b style="font-weight:600">${esc(b)}</b>`).join(" · ")}</div>` : ""}
          ${Object.entries(imp.samples || {}).map(([k, rows]) => `<div class="label" style="margin:10px 0 4px">${k} · how it reads them</div>${rows.map((r) => `<div class="mono clip" style="font-size:11.5px">${esc(Object.entries(r).filter(([, v]) => v).map(([f, v]) => `${f}: ${v}`).join(" · "))}</div>`).join("")}`).join("")}</div>` : ""}</div></div>

    <div class="glass set"><div><h2>Never read</h2><p>A domain or an address here is skipped, and what was stored for it is removed. Your own company's internal mail is never read.</p></div>
      <div><div class="row wrap" style="gap:6px;margin-bottom:10px">${s.privacy.map((p) => `<span class="chip">${esc(p.value)} <a href="#" data-a="rmPrivacy" data-id="${p.id}" style="color:inherit">×</a></span>`).join("") || `<span class="muted">Nothing yet. Add your law firm, your bank, family addresses.</span>`}</div>
        <div class="row"><input type="text" id="priv" placeholder="lawfirm.com or person@example.com"><button class="btn" data-a="addPrivacy">Add</button></div></div></div>

    <div class="glass set"><div><h2>Standing instructions</h2><p>Plain words. It follows them every time it reads, ranks or drafts.</p></div>
      <div>${s.instructions.map((i) => `<div class="item"><div class="grow">${esc(i.text)}</div><button class="btn s ghost" data-a="rmInstr" data-id="${i.id}">Remove</button></div>`).join("")}
        <div class="row" style="margin-top:8px"><input type="text" id="instr" placeholder="Never contact Acme. Do not draft to anyone at a bank. A deal is “stuck” after 10 days."><button class="btn" data-a="addInstr">Add</button></div></div></div>

    <div class="glass set"><div><h2>Morning brief</h2><p>It is always on the Brief page. Add a Slack incoming webhook to get it in a channel too.</p></div>
      <div class="col"><div class="row"><input type="url" id="slack" placeholder="${s.slack_webhook ? "A webhook is saved. Paste a new one to replace it." : "https://hooks.slack.com/services/…"}"><button class="btn" data-a="saveSlack">Save</button></div>
        <div class="row"><span class="grow">A deal with no contact for this many days is “stalled”</span><input type="number" id="quiet" min="2" max="60" value="${s.quiet_days}" style="width:80px"><button class="btn" data-a="saveQuiet">Save</button></div>
        <div class="row"><span class="grow">Let enrichment use the expensive last-resort source (about 1 credit a person)</span><button class="switch ${s.allow_apollo ? "on" : ""}" data-a="toggle" data-k="allow_apollo"></button></div></div></div>

    <div class="glass set"><div><h2>Agent access</h2><p>Your own agents can do what a person can do here: the same actions, the same audit log, the same undo.</p></div>
      <div>${s.tokens.map((t) => `<div class="item"><span class="mono">${esc(t.prefix)}…</span><div class="grow"><b style="font-weight:600">${esc(t.name)}</b> <span class="chip">${t.scope}</span> <span class="muted">${t.last_used_at ? `used ${ago(t.last_used_at)}` : "never used"}</span></div><button class="btn s ghost" data-a="rmToken" data-id="${t.id}">Revoke</button></div>`).join("")}
        <div class="row" style="margin-top:8px"><input type="text" id="tname" placeholder="Token name, for example claude-code"><select id="tscope" style="width:150px"><option value="write">Read + write</option><option value="read">Read only</option></select><button class="btn dark" data-a="newToken">New token</button></div>
        <div id="tokenOut"></div>
        <div class="label" style="margin:14px 0 6px">MCP server</div><div class="code">${esc(origin)}/mcp</div>
        <div class="label" style="margin:12px 0 6px">REST</div><div class="code">GET ${esc(origin)}/v1            (the list of actions)\nPOST ${esc(origin)}/v1/&lt;action&gt;   Authorization: Bearer crm_…</div>
        <div class="label" style="margin:12px 0 6px">Lead webhook (website forms post here)</div><div class="code">POST ${esc(origin)}/in/${esc(s.inbound_token)}   { "email": "", "name": "", "message": "" }</div></div></div>

    <div class="glass set"><div><h2>Data</h2><p>Your data is yours. Export everything at any time.</p></div>
      <div><div class="row wrap">${["deals", "companies", "people"].map((t) => `<a class="btn" href="/api/export.csv?type=${t}">Export ${t}</a>`).join("")}<span class="grow"></span>${st.sample ? `<button class="btn" data-a="clearSample">Remove sample data</button>` : `<button class="btn" data-a="sample">Load sample data</button>`}</div>
        <div class="label" style="margin:14px 0 6px">People with access</div>${s.members.map((m) => `<div class="item" style="padding:6px 2px"><span class="grow">${esc(m.email)}</span><span class="chip">${esc(m.role)}</span><span class="muted">${ago(m.last_seen)}</span></div>`).join("")}</div></div>`;
  },
};
const saveSet = (patch, msg = "Saved") => guard(async () => { await api("save_settings", patch()); toast(msg); await refresh(); });
ACT.saveCompany = saveSet(() => ({ company: { name: $("#co_name").value, domain: $("#co_domain").value, pitch: $("#co_pitch").value } }));
ACT.saveSlack = saveSet(() => ({ slack_webhook: $("#slack").value.trim() }));
ACT.saveQuiet = saveSet(() => ({ quiet_days: Number($("#quiet").value) }));
ACT.toggle = guard(async (el) => { const on = !el.classList.contains("on"); el.classList.toggle("on", on); await api("save_settings", { [el.dataset.k]: on }); await refresh(); });
ACT.connect = guard(async (el) => { el.disabled = true; const r = await api("connect", { toolkit: el.dataset.t }); if (r.url) { window.open(r.url, "_blank", "noopener"); toast("Finish the sign-in in the new tab. This page checks every few seconds."); pollConns(); } else toast("Connected"); await refresh(); });
async function pollConns() { for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 4000)); const list = await api("refresh_connections").catch(() => []); if (!list.some((c) => c.status === "pending")) { if (S.page === "settings") await refresh(); toast("Connected"); return; } } }
ACT.refreshConns = guard(async () => { await api("refresh_connections"); await refresh(); toast("Checked"); });
ACT.disconnect = guard(async (el) => {
  if (!await confirmBox("Remove this connection? What it already read stays.")) return;
  // The row goes at once; it comes back if the server says no.
  const id = Number(el.dataset.id), c = S.data.conns, was = c.connections;
  c.connections = was.filter((x) => x.id !== id); if (S.page === "settings") paint();
  try { const r = await api("disconnect", { id }); toast(r.note || "Removed. What it already read stays."); }
  catch (e) { c.connections = was; if (S.page === "settings") paint(); throw e; }
  refresh().catch(() => {});
});
ACT.backfill = guard(async () => { const m = S.data.set.backfill_months, e = await api("backfill_estimate", { months: m }); if (!await confirmBox(`Read the past ${m} months from ${e.mailboxes} mailbox${e.mailboxes === 1 ? "" : "es"}?\n\nUp to ${e.max_messages.toLocaleString()} messages. Reading them costs about ${e.capture_credits} credits. ${e.organize_note}\n\nIt works newest month first, so the first results come in minutes.`)) return; const r = await api("run_job", { kind: "backfill", months: m }); toast("Backfill started"); watch(r.job_id); });
ACT.loadOpts = guard(async (el) => { el.disabled = true; el.textContent = "Loading the catalog…"; S.data.opts = await api("connection_options"); paint(); });
ACT.connectCrm = guard(async () => {
  const slug = $("#crmPick").value, x = S.data.opts.crms.find((c) => c.slug === slug), sch = x.schemes.find((a) => a.browser) || x.schemes[0], fields = (sch?.fields || []).filter((f) => f.required !== false);
  const box = $("#crmFields");
  if (fields.length && !box.dataset.for) { box.dataset.for = slug; box.innerHTML = `<div class="col" style="margin-top:10px">${fields.map((f) => `<input type="text" data-cred="${esc(f.name || f.key)}" placeholder="${esc(f.displayName || f.label || f.name || f.key)}" autocomplete="off">`).join("")}<span class="muted" style="font-size:12px">These go straight to Graphed to make the connection. The CRM app does not store them.</span></div>`; return toast("Fill in the fields, then press Connect again."); }
  const credentials = Object.fromEntries([...box.querySelectorAll("[data-cred]")].map((i) => [i.dataset.cred, i.value]));
  const r = await api("connect", { toolkit: slug, kind: "crm", ...(sch ? { scheme: sch.scheme } : {}), ...(Object.keys(credentials).length ? { credentials } : {}) });
  if (r.url) { window.open(r.url, "_blank", "noopener"); toast("Finish the sign-in in the new tab."); pollConns(); } else toast("Connected");
  await refresh();
});
ACT.adopt = guard(async (el) => { await api("adopt_connection", { conn_id: el.dataset.id, ...(el.dataset.kind ? { kind: el.dataset.kind } : {}) }); S.data.opts = null; await refresh(); toast("Connection added"); });
ACT.import = guard(async (el) => { const dry = !!el.dataset.dry; if (!dry && !await confirmBox("Import companies, people and deals from this CRM? The import is one run in the work log and can be undone.")) return; const r = await api("import", { connection_id: Number(el.dataset.id), dry, limit: dry ? 50 : 2000 }); toast(dry ? "Dry run started" : "Import started"); watch(r.job_id); });
ACT.addPrivacy = guard(async () => { const v = $("#priv").value.trim(); if (!v) return; const r = await api("add_privacy_rule", { kind: v.includes("@") ? "email" : "domain", value: v }); toast(`Added. ${r.activities_removed} stored items removed.`); await refresh(); });
ACT.rmPrivacy = guard(async (el) => { await api("remove_privacy_rule", { id: Number(el.dataset.id) }); await refresh(); });
ACT.addInstr = guard(async () => { const v = $("#instr").value.trim(); if (!v) return; await api("add_instruction", { text: v }); await refresh(); });
ACT.rmInstr = guard(async (el) => { await api("remove_instruction", { id: Number(el.dataset.id) }); await refresh(); });
ACT.newToken = guard(async () => { const r = await api("create_token", { name: $("#tname").value.trim() || "agent", scope: $("#tscope").value }); await PAGES.settings.load(); paint(); $("#tokenOut").innerHTML = `<div class="banner" style="margin-top:10px;display:block"><b>Copy it now. It is shown once.</b><div class="code" style="margin-top:8px">${esc(r.token)}</div><div class="label" style="margin:10px 0 6px">Add it to Claude Code</div><div class="code">claude mcp add --transport http ai-crm ${esc(location.origin)}/mcp --header "Authorization: Bearer ${esc(r.token)}"</div></div>`; });
ACT.rmToken = guard(async (el) => { if (!await confirmBox("Revoke this token?")) return; await api("revoke_token", { id: Number(el.dataset.id) }); await refresh(); });

// ---------- start ----------
(async () => {
  try { const pg = PAGES[(location.hash.replace(/^#\//, "") || "brief").split("/")[0]]; await Promise.all([reboot(), pg?.load?.(get).catch(() => {})]); await go(); prefetch(); } catch (e) { $("#app").innerHTML = `<div class="glass card" style="margin:40px;grid-column:1/-1">Could not start: ${esc(e.message)}</div>`; }
  // The employee pod stays current while a job runs.
  setInterval(async () => { if (document.hidden || S.open || S.drag || document.querySelector(".modal, input:focus, textarea:focus, select:focus")) return; const was = JSON.stringify(S.boot.status.jobs.map((j) => [j.id, j.status])); try { await reboot(); } catch { return; } const now = JSON.stringify(S.boot.status.jobs.map((j) => [j.id, j.status])); if (was !== now) refresh(); else { const n = $(".pod .note"), j = S.boot.status.jobs.find((x) => ["queued", "running"].includes(x.status)); if (n && j) n.textContent = `${j.kind}: ${j.note || "starting"}`; } }, 8000);
})();

document.addEventListener("pointerover", (e) => { const el = e.target.closest?.('[data-a="runOpen"][data-id]'); if (el) get("get_run", { id: Number(el.dataset.id) }, 60000).catch(() => {}); });
