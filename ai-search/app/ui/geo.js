// ---------- The full AI-search playbook: plan, breakdown, APIs, changes, outreach, profiles, site, bots, coding agents ----------
Object.assign(P, {
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  git: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><path d="M11 18H8a2 2 0 0 1-2-2V9"/>',
  activity: '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  ship: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>',
});
const SEVC = (s) => (s === "high" ? "down" : s === "medium" ? "" : "muted");
const impB = (v) => `<span class="pill ${v >= 70 ? "down" : v >= 45 ? "" : "muted"}" title="Impact 0-100">${n(v)}</span>`;
const AREA_L = { content: "Content", offsite: "Off-site", technical: "Technical", facts: "Facts", devtool: "Developers" };
const STATUS_L = { open: "Open", drafted: "Draft ready", approved: "Approved", shipped: "Shipped", done: "Done", dismissed: "Dismissed" };

// ---------- prompt research dialogs ----------
async function mineDialog(b) {
  const r = await ask({ title: "Buyer questions from your own sources", desc: "Paste sales-call transcripts, support tickets, chats or reviews (or search Reddit). Haiku pulls the questions buyers ask BEFORE they choose, in their words, and adds them as prompts with the line they came from. About 1-4 credits.", ok: "Find questions",
    body: `<label class="label">Source</label><select id="mn_k"><option value="calls">Sales calls</option><option value="tickets">Support tickets</option><option value="chats">Chats</option><option value="reviews">Reviews</option><option value="reddit">Reddit (search, no paste needed)</option><option value="other">Other notes</option></select>
      <label class="label">Text <span class="opt">paste or load a .txt / .csv / .vtt file; leave empty for Reddit</span></label><textarea id="mn_t" style="min-height:180px;font-family:var(--font);font-size:13px" placeholder="Paste transcripts or tickets here"></textarea><input type="file" id="mn_f" accept=".txt,.csv,.vtt,.srt,.md,.json" style="margin-top:6px">
      <label class="label">Reddit searches <span class="opt">optional, comma separated; Haiku writes them if empty</span></label><input id="mn_q" placeholder="e.g. best crm for agencies, hubspot too expensive">`,
    read: (d) => ({ kind: $("#mn_k", d).value, text: $("#mn_t", d).value, queries: $("#mn_q", d).value.split(",").map((s) => s.trim()).filter(Boolean) }) });
  if (!r) return;
  startJob("mine", r, b.id, `Finding questions in ${r.kind}`, (j) => { toast(`${plural(j.result.added, "prompt")} added from ${j.result.found} found`, 5000); route(); });
}
document.addEventListener("change", (e) => {
  if (e.target.id !== "mn_f" || !e.target.files[0]) return;
  const f = e.target.files[0];
  if (f.size > 2e6) { toast("File over 2 MB: paste the part you need.", 5000, true); return; }
  f.text().then((tx) => { $("#mn_t").value = tx.slice(0, 120000); });
});
async function variantsDialog(b, sel) {
  const ctry = (b.countries || []).filter((c) => c !== b.country);
  const r = await ask({ title: `Variants of ${plural(sel.length, "prompt")}`, desc: "Each variant is a new prompt linked to its parent, so Breakdown can compare them. Haiku writes them (≈ 0.3 credits a prompt). Countries copy the prompt as-is and ask it from that country.", ok: "Write variants",
    body: `<div class="checks" style="height:auto;flex-direction:column;align-items:flex-start;gap:8px">
      <label class="check"><input type="checkbox" data-dim="lang" checked><span>Plain buyer words vs industry jargon</span></label>
      <label class="check"><input type="checkbox" data-dim="qtype" checked><span>Best X, X vs Y, alternatives, pricing</span></label>
      <label class="check"><input type="checkbox" data-dim="persona" checked><span>3 buyer roles</span></label>
      <label class="check"><input type="checkbox" data-dim="budget"><span>3 budgets</span></label>
      <label class="check"><input type="checkbox" data-dim="use_case"><span>3 use cases or industries</span></label></div>
      <label class="label">Countries <span class="opt">2-letter codes, comma separated</span></label><input id="vr_c" value="${esc(ctry.join(", "))}" placeholder="GB, DE, IN">`,
    read: (d) => ({ dims: [...d.querySelectorAll("[data-dim]")].filter((x) => x.checked).map((x) => x.dataset.dim), countries: $("#vr_c", d).value.split(",").map((s) => s.trim()).filter(Boolean) }) });
  if (!r) return;
  startJob("variants", { ...r, promptIds: sel.map((x) => x.id) }, b.id, "Writing variants", (j) => { toast(`${plural(j.result.added, "variant")} added`); route(); });
}
async function whyThem(b, input) {
  const ok = await ask({ title: "Why do the engines trust this page?", desc: `Reads ${input.theirUrl || "the most cited page"} and your closest page (raw HTML + rendered), pulls backlinks (DataForSEO), and Sonnet explains the gap and the changes to make. About 4 credits.`, ok: "Compare" });
  if (ok) startJob("compare", input, b.id, "Comparing pages", (j) => openCompare(j.result.compareId));
}
async function openCompare(id) {
  const x = await api(`/api/compares/${id}`);
  const sg = x.signals || {}, a = sg.their || {}, y = sg.yours || {};
  const row = (l, k, f = (v) => esc(v ?? "—")) => `<tr><td>${l}</td><td>${f(a[k])}</td><td>${y ? f(y[k]) : "—"}</td></tr>`;
  const bl = (v) => (v ? `${n(v.referring_domains)} domains · rank ${n(v.rank)}` : "—");
  openDrawer("Why their page wins", `<table class="mini"><thead><tr><th></th><th>Their page</th><th>Your page</th></tr></thead><tbody>
    <tr><td>URL</td><td>${link(x.their_url)}</td><td>${x.your_url ? link(x.your_url) : "none found"}</td></tr>
    ${row("Words (raw HTML)", "words", n)}${row("H2 sections", "h2", n)}${row("Lists / tables", "lists", (v) => n(v))}${row("Tables", "tables", n)}${row("FAQ", "faq", (v) => (v ? "yes" : "no"))}${row("Schema", "schema", (v) => esc((v || []).join(", ") || "none"))}${row("Updated", "updated", (v) => (v ? esc(shortDate(v.slice(0, 10))) : "—"))}${row("Author", "author")}${row("Backlinks", "backlinks", bl)}
    </tbody></table><div class="brief mt">${md(x.body)}</div>`, `<button class="btn btn-outline btn-sm" id="cp_cp">${ic("copy")}Copy</button>`, new Date(x.created_at).toLocaleString());
  $("#drawer").style.width = "min(900px, 96vw)";
  $("#cp_cp").onclick = () => { navigator.clipboard.writeText(x.body); toast("Copied"); };
}

// ---------- action plan ----------
async function pagePlan(v, qs, t) {
  const b = await needBrand();
  const st = qs.get("status") || "";
  const r = await api(`/api/brands/${b.id}/tasks${st ? `?status=${st}` : ""}`);
  if (t !== S.token) return;
  const area = qs.get("area") || "";
  const rows = r.tasks.filter((x) => !area || x.area === area);
  const c = r.counts;
  $("#tactions").innerHTML = `<button class="btn btn-outline btn-sm" id="pl_site">${ic("shield")}Run site check</button><button class="btn btn-primary btn-sm" id="pl_re">${ic("refresh")}Rebuild plan</button>`;
  $("#pl_re").onclick = () => startJob("plan", {}, b.id, "Rebuilding the plan", () => route());
  $("#pl_site").onclick = () => siteCheckDialog(b);
  const byArea = {}; for (const x of r.tasks) byArea[x.area] = (byArea[x.area] || 0) + 1;
  v.innerHTML = `<div class="ph"><div><h1>Action plan</h1><p>Every problem the app found, ranked by impact: Google demand and funnel stage of the prompts it touches, how badly you lose them, and how many rivals win. Open a task to get a drafted fix, review it, mark it shipped with its URL, then recheck the same prompts to see what changed.</p></div></div>
    <div class="stats">${stat("Open", n((c.open || 0) + (c.drafted || 0)), `${n(c.drafted || 0)} with a draft`)}${stat("Approved", n(c.approved || 0), "reviewed, not live yet")}${stat("Shipped", n(c.shipped || 0), "waiting for a recheck")}${stat("Done", n(c.done || 0), "fixed or gone")}</div>
    <div class="filters noprint" style="display:flex;gap:8px"><select data-pf="status" style="width:auto"><option value="">Open + in progress</option>${Object.entries(STATUS_L).map(([k, l]) => `<option value="${k}" ${st === k ? "selected" : ""}>${l}</option>`).join("")}<option value="all" ${st === "all" ? "selected" : ""}>All</option></select>
      <select data-pf="area" style="width:auto"><option value="">All areas</option>${Object.entries(AREA_L).map(([k, l]) => `<option value="${k}" ${area === k ? "selected" : ""}>${l}${byArea[k] ? ` · ${byArea[k]}` : ""}</option>`).join("")}</select></div>
    <div data-g class="mt"></div>`;
  v.querySelectorAll("[data-pf]").forEach((s) => s.onchange = () => { const { qs: q2 } = parseHash(); s.value ? q2.set(s.dataset.pf, s.value) : q2.delete(s.dataset.pf); go(location.hash.split("?")[0] + "?" + q2.toString()); });
  grid($("[data-g]", v), { csv: `${b.domain}-action-plan`, key: (x) => x.id, rows, sort: { k: "impact", dir: -1 }, empty: "No tasks. Run prompts, a site check or a profile check, then rebuild the plan.", onRow: (x) => openTask(b, x.id, rows), cols: [
    { k: "impact", t: "Impact", w: 80, num: 1, f: (x) => impB(x.impact) },
    ...(b.deal_value ? [{ k: "value_usd", t: "$ / month", w: 100, num: 1, tip: "Revenue a month the gap costs: AI asks × answers without you × visits × your rate × deal value (Settings → Money)", f: (x) => (x.value_usd ? `<b>${money(x.value_usd)}</b>` : '<span class="s">—</span>') }] : []),
    { k: "title", t: "Task", w: 440, f: (x) => `<span title="${esc(x.detail)}">${esc(x.title)}</span>` },
    { k: "area", t: "Area", w: 110, f: (x) => `<span class="muted">${esc(AREA_L[x.area] || x.area)}</span>` },
    { k: "kind", t: "Kind", w: 110, f: (x) => `<span class="muted">${esc(x.kind.replace("_", " "))}</span>` },
    { k: "effort", t: "Effort", w: 80, f: (x) => `<span class="muted">${esc(x.effort)}</span>` },
    { k: "status", t: "Status", w: 110, f: (x) => `<span class="pill ${x.status === "shipped" || x.status === "done" ? "up" : ""}">${esc(STATUS_L[x.status] || x.status)}</span>` },
    { k: "prompt_ids", t: "Prompts", w: 80, num: 1, v: (x) => x.prompt_ids.length, f: (x) => (x.prompt_ids.length ? n(x.prompt_ids.length) : '<span class="s">—</span>') },
    { k: "change", t: "Before → after", w: 150, nosort: 1, f: (x) => x.baseline && x.after && x.after.visibility != null ? `${pc(x.baseline.visibility)} → <b>${pc(x.after.visibility)}</b>` : x.after && x.after.fixed != null ? (x.after.fixed ? '<span class="up">fixed</span>' : '<span class="down">still there</span>') : '<span class="s">—</span>' },
  ] });
}
async function openTask(b, id, rows) {
  const x = (await api(`/api/brands/${b.id}/tasks?status=all`)).tasks.find((r) => r.id === id) || rows.find((r) => r.id === id);
  const stats = (s) => (s ? `${pc(s.visibility)} named · ${pc(s.recommended)} recommended · ${pc(s.cited)} cited · ${plural(s.answers, "answer")}` : "—");
  const body = `<div class="value">${esc(x.detail)}</div>${x.url ? `<div class="section">URL</div><div>${link(x.url)}</div>` : ""}
    ${x.prompt_ids.length ? `<div class="section">Prompts</div><div class="desc">${plural(x.prompt_ids.length, "prompt")} · <a class="lnk" href="#" data-ans="${x.prompt_ids[0]}">open the first one's answers</a></div>` : ""}
    ${x.baseline ? `<div class="section">Before (when shipped)</div><div class="desc">${stats(x.baseline)}</div>` : ""}${x.after ? `<div class="section">After the recheck</div><div class="desc">${x.after.visibility != null ? stats(x.after) : x.after.fixed != null ? (x.after.fixed ? "Fixed: the issue is gone." : "Still there.") : esc(x.after.note || "")}</div>` : ""}
    ${x.value_usd ? `<div class="section">Revenue at stake</div><div class="desc">≈ ${money(x.value_usd)} a month (Settings → Money)</div>` : ""}
    ${x.published ? `<div class="section">Published</div><div class="desc">${esc(x.published.via)} · ${esc(ago(x.published.at))}${x.published.url ? ` · ${link(x.published.url)}` : ""}</div>` : ""}
    <div class="section">Fix ${x.draft ? "" : '<span class="muted">(none yet)</span>'}</div><textarea id="tk_d" style="min-height:340px;font-family:var(--mono, monospace);font-size:12.5px" placeholder="Press Draft the fix, or write it here.">${esc(x.draft)}</textarea>`;
  const foot = `<button class="btn btn-outline btn-sm" id="tk_draft">${ic("ai")}${x.draft ? "Draft again" : "Draft the fix"}</button><button class="btn btn-ghost btn-sm" id="tk_save">Save edits</button><span class="grow"></span>
    ${x.status !== "approved" && x.status !== "shipped" ? `<button class="btn btn-outline btn-sm" id="tk_ok">${ic("check")}Approve</button>` : ""}<button class="btn btn-primary btn-sm" id="tk_ship">${ic("ship")}Mark shipped</button>
    ${x.draft && ["approved", "shipped"].includes(x.status) && (b.publish || {}).webhook ? `<button class="btn btn-outline btn-sm" data-pub="webhook">${ic("ship")}Publish (webhook)</button>` : ""}${x.draft && ["approved", "shipped"].includes(x.status) && ((b.publish || {}).github || {}).repo ? `<button class="btn btn-outline btn-sm" data-pub="github">${ic("git")}Open GitHub PR</button>` : ""}
    ${x.status === "shipped" || x.status === "done" ? `<button class="btn btn-outline btn-sm" id="tk_re">${ic("refresh")}Recheck</button>` : ""}<button class="btn btn-ghost btn-sm" id="tk_dis">${x.status === "dismissed" ? "Reopen" : "Dismiss"}</button>`;
  openDrawer(x.title, body, foot, `${AREA_L[x.area] || x.area} · ${x.kind.replace("_", " ")} · impact ${x.impact} · ${STATUS_L[x.status] || x.status}`);
  $("#drawer").style.width = "min(900px, 96vw)";
  const save = (extra = {}) => api(`/api/tasks/${x.id}`, { method: "PATCH", body: { draft: $("#tk_d").value, ...extra } });
  const a = $("[data-ans]", $("#drawer")); if (a) a.onclick = (e) => { e.preventDefault(); openAnswers(b, Number(a.dataset.ans)); };
  $("#tk_draft").onclick = async () => {
    const outreachish = ["outreach", "correction", "thread"].includes(x.kind);
    if (!(await ask({ title: "Draft the fix", desc: outreachish ? "Reads the page, finds the author and email (Apollo + Million Verifier), and writes the message. About 1-3 credits. Nothing is sent." : "Sonnet writes the fix from your facts, the answers and the page. About 3-6 credits. Check every [CHECK] before you ship.", ok: "Draft" }))) return;
    closeDrawer(); startJob("draft", { taskId: x.id }, b.id, "Drafting the fix", () => { route(); openTask(b, x.id, rows); });
  };
  $("#tk_save").onclick = async () => { await save().catch(fail); toast("Saved"); };
  if ($("#tk_ok")) $("#tk_ok").onclick = async () => { await save({ status: "approved" }).catch(fail); closeDrawer(); route(); };
  $("#tk_ship").onclick = async () => {
    const url = await ask({ title: "Mark shipped", desc: "Where did it go live? The task's prompts' numbers from the last 14 days are saved as the baseline; Recheck runs them again.", ok: "Shipped", body: `<label class="label">URL <span class="opt">optional</span></label><input id="sh_u" placeholder="https://…" value="${esc(x.shipped_url || x.url || "")}">`, read: (d) => $("#sh_u", d).value.trim() });
    if (url === null) return;
    await save(); await api(`/api/tasks/${x.id}/ship`, { body: { url } }).catch(fail); closeDrawer(); route();
  };
  if ($("#tk_re")) $("#tk_re").onclick = async () => {
    if (!(await ask({ title: "Recheck", desc: x.prompt_ids.length ? `Runs the ${plural(x.prompt_ids.length, "prompt")} again on every engine (≈ ${n(runEstimate(b, x.prompt_ids.length))} credits) and compares with the baseline.` : "Runs the site check again (free) and checks the issue is gone.", ok: "Recheck" }))) return;
    closeDrawer(); startJob("recheck", { taskId: x.id }, b.id, "Rechecking", () => route());
  };
  $("#drawer").querySelectorAll("[data-pub]").forEach((el) => el.onclick = async () => {
    const via = el.dataset.pub;
    if (!(await ask({ title: via === "github" ? "Open a GitHub pull request?" : "Send to the publish webhook?", desc: via === "github" ? `Commits the fix as a markdown file on a new branch of ${b.publish.github.repo} and opens a pull request for review. Nothing merges on its own.` : `POSTs the fix as JSON to ${b.publish.webhook}.`, ok: via === "github" ? "Open PR" : "Send" }))) return;
    await save();
    const r = await api(`/api/tasks/${x.id}/publish`, { body: { via } }).catch(fail);
    if (r) { toast(r.published.url ? "Pull request opened" : "Sent"); openTask(b, x.id, rows); }
  });
  $("#tk_dis").onclick = async () => { await save({ status: x.status === "dismissed" ? "open" : "dismissed" }).catch(fail); closeDrawer(); route(); };
}

// ---------- breakdown ----------
async function pageBreakdown(v, qs, t) {
  const b = await needBrand();
  const r = await api(`/api/brands/${b.id}/dimensions?days=${qs.get("days") || 30}`);
  const open = await api(`/api/brands/${b.id}/open?days=${qs.get("days") || 30}`);
  if (t !== S.token) return;
  const D = [["qtype", "Question type"], ["lang", "Wording: plain vs jargon"], ["persona", "Persona"], ["budget", "Budget"], ["country", "Country"], ["use_case", "Use case"], ["funnel", "Funnel stage"], ["audience", "Audience"], ["engine", "Engine"]];
  const card = ([k, l]) => { const list = r.dims[k] || []; return `<div class="card"><div class="card-h">${l}</div><div class="card-b flush">${list.length ? `<table class="mini"><thead><tr><th></th><th>Prompts</th><th>Named</th><th>Recommended</th><th>First pick</th><th>Cited</th></tr></thead><tbody>${list.slice(0, 12).map((x) => `<tr><td>${esc(k === "engine" ? engName(x.key) : x.key)}</td><td>${n(x.prompts)}</td><td><b>${pc(x.visibility)}</b></td><td>${pc(x.recommended)}</td><td>${pc(x.top)}</td><td>${pc(x.cited)}</td></tr>`).join("")}</tbody></table>` : nothing(k === "lang" ? "No plain / jargon variants yet: Prompts → select → Variants." : k === "country" ? "One country only. Add countries with Variants." : "No prompts tagged with this yet.")}</div></div>`; };
  v.innerHTML = `<div class="ph"><div><h1>Breakdown</h1><p>Named (mentioned), recommended and first pick are counted apart: an answer can name you and still recommend someone else. Branded prompts are left out of every number here. Split by how the question is asked, who asks it, from where, and on which engine.</p></div><span class="grow"></span>${filters(qs, [], { engine: false, topic: false, dayOpts: [30, 7, 14, 90] })}</div>
    <div class="rh"><h2>Open questions</h2><p>Prompts where no product is recommended, or no brand wins a third of answers. The first clear answer usually wins these.</p></div><div data-qo class="mt"></div>
    ${r.langPairs.length ? `<div class="rh"><h2>Plain words vs jargon</h2><p>Same need, two wordings. If you only win the jargon one, your pages speak vendor, not buyer.</p></div><div data-ql class="mt"></div>` : ""}
    <div class="grid2 mt">${D.map(card).join("")}</div>`;
  wireFilters(v);
  grid($("[data-qo]", v), { csv: `${b.domain}-open-questions`, key: (x) => x.id, rows: open, height: 360, onRow: (x) => openAnswers(b, x.id), empty: "None: every prompt has a clear winner (or the answers are from before Nov 29 2026: re-read them in Settings).", cols: [
    { k: "prompt", t: "Prompt", w: 380, f: (x) => `<span title="${esc(x.prompt)}">${esc(x.prompt)}</span>` },
    { k: "kind", t: "Why open", w: 140, f: (x) => (x.kind === "nobody" ? '<span class="pill up">nobody named</span>' : '<span class="pill">no clear winner</span>') },
    { k: "leader", t: "Top pick", w: 160, f: (x) => `${esc(x.leader || "—")} <span class="muted">${x.leader ? x.leaderShare + "%" : ""}</span>` },
    { k: "you", t: "You rec.", w: 80, num: 1, f: (x) => pc(x.you) }, { k: "volume", t: "Volume", w: 80, num: 1, f: (x) => (x.volume == null ? '<span class="s">—</span>' : n(x.volume)) },
    { k: "answers", t: "Answers", w: 80, num: 1 },
  ] });
  if (r.langPairs.length) grid($("[data-ql]", v), { csv: `${b.domain}-plain-vs-jargon`, key: (x) => x.parent, rows: r.langPairs, height: 300, cols: [
    { k: "plain", t: "Plain", w: 320, f: (x) => `<span title="${esc(x.plain)}">${esc(x.plain)}</span>` }, { k: "plainVis", t: "Named", w: 80, num: 1, f: (x) => pc(x.plainVis) },
    { k: "jargon", t: "Jargon", w: 320, f: (x) => `<span title="${esc(x.jargon)}">${esc(x.jargon)}</span>` }, { k: "jargonVis", t: "Named", w: 80, num: 1, f: (x) => pc(x.jargonVis) },
    { k: "gap", t: "Gap", w: 80, num: 1, v: (x) => x.jargonVis - x.plainVis, f: (x) => { const d = Math.round(x.jargonVis - x.plainVis); return d ? `<span class="${d > 0 ? "down" : "up"}">${d > 0 ? "jargon +" : "plain +"}${Math.abs(d)}</span>` : "0"; } },
  ] });
}

// ---------- API vs apps ----------
async function pageApis(v, qs, t) {
  const b = await needBrand();
  const r = await api(`/api/brands/${b.id}/apivsapp?days=${qs.get("days") || 30}`);
  if (t !== S.token) return;
  const on = ["gpt_api", "gemini_api"].filter((e) => b.engines.includes(e));
  v.innerHTML = `<div class="ph"><div><h1>API vs apps</h1><p>Many trackers only call the model APIs. Buyers use the apps. Each consumer app is compared with the API of the same model family on the same prompt and day: ChatGPT and Copilot with the OpenAI API; Gemini, Google AI Overview and AI Mode with the Gemini API. Perplexity and Claude have no consumer-app source here (they are API answers).</p></div><span class="grow"></span>${filters(qs, [], { engine: false, topic: false, dayOpts: [30, 7, 90] })}</div>
    ${on.length < 2 ? `<div class="alert alert-muted">${ic("alert")}<span>Turn on <b>OpenAI API</b> and <b>Gemini API</b> in <a class="lnk" href="#/b/${b.id}/settings">Settings → Engines</a> (≈ 1.2 + 0.9 credits per prompt per run), then run prompts.</span></div>` : ""}
    ${r.pairs.map((p) => `<div class="rh"><h2>${esc(engName(p.app))} vs ${esc(engName(p.api))}</h2><p>${plural(p.pairs, "prompt-day")} with both answers.</p></div>
      ${p.pairs ? `<div class="stats">${stat("Agree on you", pc(p.sameYou), "both name you, or both do not")}${stat("App names you", pc(p.appVisibility))}${stat("API names you", pc(p.apiVisibility))}${stat("Brand overlap", p.brandOverlap + "%", "same brands recommended")}${stat("Source overlap", p.sourceOverlap + "%", "same domains cited")}</div><div data-d="${p.app}" class="mt"></div>` : `<div class="card"><div class="card-b">${nothing("No pairs yet.")}</div></div>`}`).join("")}`;
  wireFilters(v);
  for (const p of r.pairs) if (p.pairs) grid($(`[data-d="${p.app}"]`, v), { csv: `${b.domain}-${p.app}-vs-api`, key: (x) => x.prompt_id + x.day, rows: p.differ, height: 360, onRow: (x) => openAnswers(b, x.prompt_id, x.day), empty: "They agree on you everywhere.", cols: [
    { k: "prompt", t: "Prompt where they differ", w: 360, f: (x) => `<span title="${esc(x.prompt)}">${esc(x.prompt)}</span>` },
    { k: "appMe", t: "App", w: 70, f: (x) => (x.appMe ? '<span class="eng y">✓</span>' : '<span class="eng n">✕</span>') }, { k: "apiMe", t: "API", w: 70, f: (x) => (x.apiMe ? '<span class="eng y">✓</span>' : '<span class="eng n">✕</span>') },
    { k: "appBrands", t: "App recommends", w: 220, f: (x) => `<span class="muted">${esc(x.appBrands.join(", "))}</span>` }, { k: "apiBrands", t: "API recommends", w: 220, f: (x) => `<span class="muted">${esc(x.apiBrands.join(", "))}</span>` },
    { k: "day", t: "Day", w: 80, f: (x) => esc(shortDate(x.day)) },
  ] });
}

// ---------- changes ----------
async function pageChanges(v, qs, t) {
  const b = await needBrand();
  const r = await api(`/api/brands/${b.id}/changes?days=${qs.get("days") || 7}`);
  if (t !== S.token) return;
  v.innerHTML = `<div class="ph"><div><h1>Changes</h1><p>This window vs the one before it. A new model or a competitor's new page shows up here first: engines that moved, prompts you gained or lost, brands the engines started naming.</p></div><span class="grow"></span>${filters(qs, [], { engine: false, topic: false, dayOpts: [7, 14, 30] })}</div>
    <div class="grid2"><div class="card"><div class="card-h">Engines that moved <span class="muted">5+ points</span></div><div class="card-b flush"><div class="list">${r.engines.map((e) => `<div class="li"><span class="t">${esc(e.name)}</span><span class="num">${pc(e.before)} → ${pc(e.now)}</span><span class="pill ${e.delta > 0 ? "up" : "down"}">${e.delta > 0 ? "+" : ""}${e.delta} pts</span></div>`).join("") || nothing("No engine moved 5 points.")}</div></div></div>
    <div class="card"><div class="card-h">Share of voice moves <span class="muted">3+ points</span></div><div class="card-b flush"><div class="list">${r.competitors.map((c) => `<div class="li"><span class="t">${esc(c.name)}${c.you ? ' <span class="tag you">YOU</span>' : ""}</span><span class="num">${pc(c.before)} → ${pc(c.sov)}</span><span class="pill ${c.delta > 0 ? (c.you ? "up" : "down") : c.you ? "down" : "up"}">${c.delta > 0 ? "+" : ""}${c.delta}</span></div>`).join("") || nothing("No big moves.")}</div></div></div></div>
    <div class="rh"><h2>Alerts</h2><p>From the daily watch (Settings → Alerts): model changes, engine moves, new brands, competitor page changes.</p></div><div data-qa class="mt"></div>
    <div class="rh"><h2>Prompts gained or lost</h2></div><div data-qm class="mt"></div>
    <div class="rh"><h2>Brands the engines started naming</h2><p>Not seen in the 60 days before. Track the real ones on Competitors.</p></div><div data-qn class="mt"></div>`;
  wireFilters(v);
  $("#tactions").innerHTML = `<button class="btn btn-outline btn-sm" id="ch_w">${ic("refresh")}Run the watch now</button>`;
  $("#ch_w").onclick = () => startJob("watch", {}, b.id, "Watching for changes", () => route());
  api(`/api/brands/${b.id}/alerts`).then((al) => { if (t !== S.token) return; grid($("[data-qa]", v), { key: (x) => x.id, rows: al, height: 300, empty: "No alerts yet. Turn on the watch in Settings → Alerts, or press Run the watch now.", cols: [
    { k: "at", t: "When", w: 100, f: (x) => esc(ago(x.at)) }, { k: "kind", t: "Kind", w: 130, f: (x) => `<span class="muted">${esc(x.kind.replace("_", " "))}</span>` },
    { k: "title", t: "What", w: 360, f: (x) => `<b>${esc(x.title)}</b>` }, { k: "detail", t: "Detail", w: 380, f: (x) => `<span class="muted" title="${esc(x.detail)}">${esc(x.detail)}</span>` },
    { k: "sent_at", t: "Sent", w: 90, f: (x) => (x.sent_at ? '<span class="up">yes</span>' : '<span class="s">—</span>') },
  ] }); polish(v); }).catch(() => {});
  grid($("[data-qm]", v), { csv: `${b.domain}-moves`, key: (x) => x.prompt_id + x.engine, rows: r.moves, height: 380, onRow: (x) => openAnswers(b, x.prompt_id), empty: "No prompt moved 50 points on an engine.", cols: [
    { k: "kind", t: "", w: 80, f: (x) => `<span class="pill ${x.kind === "gained" ? "up" : "down"}">${x.kind}</span>` }, { k: "prompt", t: "Prompt", w: 400, f: (x) => `<span title="${esc(x.prompt)}">${esc(x.prompt)}</span>` },
    { k: "engine", t: "Engine", w: 140, f: (x) => esc(engName(x.engine)) }, { k: "before", t: "Before", w: 80, num: 1, f: (x) => x.before + "%" }, { k: "now", t: "Now", w: 80, num: 1, f: (x) => `<b>${x.now}%</b>` },
  ] });
  grid($("[data-qn]", v), { csv: `${b.domain}-new-brands`, key: (x) => x.name, rows: r.newBrands, height: 300, empty: "No new brands.", cols: [{ k: "name", t: "Brand", w: 300, f: (x) => `<b>${esc(x.name)}</b>` }, { k: "answers", t: "Answers", w: 100, num: 1 }, { k: "prompts", t: "Prompts", w: 100, num: 1 }] });
}

// ---------- outreach ----------
const OK = { listicle: "List article", correction: "Correction", thread: "Thread", profile: "Profile", code: "Old code" };
async function pageOutreach(v, qs, t) {
  const b = await needBrand();
  const rows = await api(`/api/brands/${b.id}/outreach`);
  if (t !== S.token) return;
  $("#tactions").innerHTML = `<button class="btn btn-outline btn-sm" id="o_thr">${ic("text")}Read threads</button><button class="btn btn-outline btn-sm" id="o_chk">${ic("eye")}Check pages after sending</button><button class="btn btn-outline btn-sm" id="o_rep">${ic("mail")}Sync replies</button><button class="btn btn-primary btn-sm" id="o_build">${ic("refresh")}Update the list</button>`;
  $("#o_build").onclick = () => startJob("outreach_build", { days: 30 }, b.id, "Building the outreach list", () => route());
  $("#o_thr").onclick = async () => { if (await ask({ title: "Read the Reddit and YouTube threads", desc: "Reads each thread and its top comments (ScrapeCreators, ≈ 0.2-0.4 credits a thread, up to 25): is your brand already named, which competitors are, what people ask. Replies you draft then use it.", ok: "Read" })) startJob("threads", {}, b.id, "Reading threads", () => route()); };
  $("#o_chk").onclick = async () => { if (await ask({ title: "Did they change the page?", desc: "Reads every page you sent a pitch or correction to and checks if it now lists you or fixed the fact (≈ 0.4 credits a page). Done ones turn to won.", ok: "Check" })) startJob("outreach_check", {}, b.id, "Checking pages", () => route()); };
  $("#o_rep").onclick = () => startJob("sync_replies", {}, b.id, "Syncing replies from Instantly", (j) => { toast(`${j.result.replied} replied of ${j.result.checked}`); route(); });
  v.innerHTML = `<div class="ph"><div><h1>Outreach</h1><p>Pages to get on and people to contact: "best X" and review articles the engines cite in answers that name competitors and not you, Reddit / YouTube / forum threads in those answers, and sites that state wrong facts about you (from Trace wrong claims). Draft finds the author, an email (Apollo, checked by Million Verifier) and writes the message. Nothing is sent from here.</p></div></div><div data-g></div>`;
  grid($("[data-g]", v), { csv: `${b.domain}-outreach`, key: (x) => x.id, rows, sort: { k: "answers", dir: -1 }, empty: "Empty. Press Update the list after a run.", onRow: (x) => openOutreach(b, x), cols: [
    { k: "kind", t: "Kind", w: 110, f: (x) => `<span class="pill ${x.kind === "correction" ? "down" : ""}">${esc(OK[x.kind] || x.kind)}</span>` },
    { k: "title", t: "Page", w: 380, f: (x) => `${link(x.url, x.title || hostOf(x.url) + pathOf(x.url))}` },
    { k: "answers", t: "Cited in", w: 90, num: 1 }, { k: "author", t: "Author", w: 150, f: (x) => esc(x.author || "—") },
    { k: "email", t: "Email", w: 220, f: (x) => (x.email ? `${esc(x.email)} <span class="muted">${esc(x.email_status)}</span>` : '<span class="s">—</span>') },
    { k: "status", t: "Status", w: 100, f: (x) => `<span class="pill ${x.status === "won" ? "up" : ""}">${esc(x.status)}</span>` },
    { k: "why", t: "Why", w: 320, f: (x) => `<span class="muted" title="${esc(x.why)}">${esc(x.why)}</span>` },
  ] });
}
function openOutreach(b, x) {
  const th = x.thread;
  openDrawer(x.title || x.url, `<div class="value">${esc(x.why)}</div><div class="section">Page</div>${link(x.url)}
    ${th ? `<div class="section">The thread</div><div class="desc">${th.you ? '<span class="pill up">you are named</span>' : '<span class="pill down">you are not named</span>'} ${th.competitors.map((c) => `<span class="badge">${esc(c)}</span>`).join("")} · ${n(th.comments)} comments</div>${(th.top || []).slice(0, 4).map((c) => `<div class="fact-row">${esc(c.text.slice(0, 280))}</div>`).join("")}` : ""}
    ${x.sent ? `<div class="section">Sent</div><div class="desc">${esc(x.sent.via)} · ${esc(ago(x.sent.at))}${x.sent.replies ? ` · ${plural(x.sent.replies, "reply", "replies")}` : ""}</div>` : ""}
    <div class="section">Author</div><input id="or_a" value="${esc(x.author)}" placeholder="name"><div class="section">Email</div><input id="or_e" value="${esc(x.email)}" placeholder="email"> <span class="muted">${esc(x.email_status)}</span>
    <div class="section">Message</div><textarea id="or_d" style="min-height:260px;font-family:var(--font);font-size:13.5px">${esc(x.draft)}</textarea>
    <div class="section">Status</div><select id="or_s">${["new", "drafted", "sent", "replied", "won", "lost"].map((s) => `<option ${s === x.status ? "selected" : ""}>${s}</option>`).join("")}</select>`,
    `<button class="btn btn-outline btn-sm" id="or_draft">${ic("ai")}${x.draft ? "Draft again" : "Find author + draft"}</button><button class="btn btn-ghost btn-sm" id="or_cp">${ic("copy")}Copy</button>${x.email ? `<a class="btn btn-ghost btn-sm" href="mailto:${esc(x.email)}">${ic("mail")}Open in mail</a>` : ""}${x.email && x.kind !== "thread" && !x.sent ? `<button class="btn btn-outline btn-sm" id="or_send">${ic("ship")}Send via Instantly</button>` : ""}<span class="grow"></span><button class="btn btn-primary btn-sm" id="or_save">Save</button>`, OK[x.kind] || x.kind);
  $("#drawer").style.width = "min(760px, 96vw)";
  $("#or_cp").onclick = () => { navigator.clipboard.writeText($("#or_d").value); toast("Copied"); };
  if ($("#or_send")) $("#or_send").onclick = async () => {
    if (!(await ask({ title: `Send to ${x.email}?`, desc: `Saves your edits, then adds ${x.author || "this person"} to your Instantly campaign with this subject and body. Instantly sends it on the campaign's schedule; replies come back with Sync replies.`, ok: "Send" }))) return;
    await api(`/api/outreach/${x.id}`, { method: "PATCH", body: { draft: $("#or_d").value, email: $("#or_e").value.trim(), author: $("#or_a").value.trim() } }).catch(fail);
    const r = await api(`/api/outreach/${x.id}/send`, { body: {} }).catch(fail);
    if (r) { toast("Sent to Instantly"); closeDrawer(); route(); }
  };
  $("#or_save").onclick = async () => { await api(`/api/outreach/${x.id}`, { method: "PATCH", body: { draft: $("#or_d").value, email: $("#or_e").value.trim(), author: $("#or_a").value.trim(), status: $("#or_s").value } }).catch(fail); closeDrawer(); route(); };
  $("#or_draft").onclick = async () => { if (!(await ask({ title: "Find the author and draft", desc: "Reads the page, finds the author, looks up an email (Apollo ≈ 0.9, Million Verifier ≈ 0.05) and writes the message. Nothing is sent.", ok: "Draft" }))) return; closeDrawer(); startJob("outreach", { id: x.id }, b.id, "Drafting outreach", async () => { const r = await api(`/api/brands/${b.id}/outreach`); route(); const y = r.find((z) => z.id === x.id); if (y) openOutreach(b, y); }); };
}

// ---------- profiles ----------
async function pageProfiles(v, qs, t) {
  const b = await needBrand();
  const r = await api(`/api/brands/${b.id}/profiles`);
  if (t !== S.token) return;
  const c = r.consistency || {};
  $("#tactions").innerHTML = `<button class="btn btn-outline btn-sm" id="pf_add">${ic("plus")}Add profile URLs</button><button class="btn btn-primary btn-sm" id="pf_run">${ic("refresh")}Check profiles</button>`;
  $("#pf_run").onclick = async () => { if (await ask({ title: "Check third-party profiles", desc: "Finds your pages on G2, Capterra, TrustRadius, GetApp, Product Hunt, GitHub, Crunchbase, LinkedIn, Wikipedia and Trustpilot (Serper), reads each, and compares it with your facts. About 3-6 credits.", ok: "Check" })) startJob("profiles", {}, b.id, "Checking profiles", () => route()); };
  $("#pf_add").onclick = async () => { const u = await ask({ title: "Add profile URLs", desc: "One per line. They are read on the next check.", ok: "Add and check", body: `<textarea id="pf_u" style="min-height:120px;font-family:var(--font);font-size:13px" placeholder="https://www.g2.com/products/…"></textarea>`, read: (d) => $("#pf_u", d).value.split("\n").map((s) => s.trim()).filter(Boolean) }); if (u && u.length) startJob("profiles", { urls: u, find: false }, b.id, "Checking profiles", () => route()); };
  v.innerHTML = `<div class="ph"><div><h1>Profiles</h1><p>AI engines quote review sites, GitHub, Crunchbase, LinkedIn and Wikipedia about you. Old prices and features there come back in answers. Each profile is checked against your facts, and all descriptions are compared with yours.</p></div></div>
    <div class="stats">${stat("Profiles", n(r.profiles.length))}${stat("Outdated items", n(r.profiles.reduce((s, p) => s + (p.issues || []).length, 0)))}${stat("Other company", n(r.profiles.filter((p) => p.other_company).length), "pages about a namesake")}${stat("Consistency", c.score == null ? "—" : c.score + "/100", "category + buyer + value match")}</div>
    ${c.canonical ? `<div class="card"><div class="card-h">Use this description everywhere</div><div class="card-b"><div class="value">${esc(c.canonical)}</div>${(c.differences || []).length ? `<div class="desc mt">${c.differences.map(esc).join("<br>")}</div>` : ""}</div></div>` : ""}
    <div data-g class="mt"></div>`;
  grid($("[data-g]", v), { csv: `${b.domain}-profiles`, key: (x) => x.id, rows: r.profiles, empty: "No profiles yet. Press Check profiles.", onRow: (x) => openDrawer(`${x.site}`, `${link(x.url)}<div class="section">How it describes you</div><div class="value">${esc(x.description)}</div>${x.other_company ? `<div class="fact-row"><span class="pill down">other company</span> ${esc(x.other_company)}</div>` : ""}<div class="section">Out of date</div>${(x.issues || []).map((i) => `<div class="fact-row"><span class="pill ${SEVC(i.severity)}">${esc(i.severity)}</span> <b>${esc(i.field)}:</b> ${esc(i.says)}<br><b>True:</b> ${esc(i.truth)}</div>`).join("") || nothing("Nothing wrong found.")}`), cols: [
    { k: "site", t: "Site", w: 140, f: (x) => `<b>${esc(x.site)}</b>` }, { k: "url", t: "Page", w: 300, f: (x) => link(x.url) },
    { k: "issues", t: "Outdated", w: 100, num: 1, v: (x) => (x.issues || []).length, f: (x) => ((x.issues || []).length ? `<b class="down">${(x.issues || []).length}</b>` : "0") },
    { k: "other_company", t: "Namesake", w: 120, f: (x) => (x.other_company ? '<span class="pill down">yes</span>' : '<span class="s">—</span>') },
    { k: "description", t: "Description", w: 380, f: (x) => `<span class="muted" title="${esc(x.description)}">${esc(x.description)}</span>` },
    { k: "checked_at", t: "Checked", w: 130, f: (x) => `<span class="muted">${esc(ago(x.checked_at))}</span>${x.read_error ? ` <span class="pill down" title="Last refresh failed ${esc(ago(x.failed_at))}: ${esc(x.read_error)}. Showing the last good read.">refresh failed</span>` : ""}` },
  ] });
}

// ---------- site + crawlers ----------
async function pageSite(v, qs, t) {
  const b = await needBrand();
  const r = await api(`/api/brands/${b.id}/site`);
  if (t !== S.token) return;
  $("#tactions").innerHTML = `<button class="btn btn-primary btn-sm" id="st_run">${ic("refresh")}Run site check</button>`;
  $("#st_run").onclick = () => siteCheckDialog(b);
  if (!r.latest) { v.innerHTML = `<div class="ph"><div><h1>Site + crawlers</h1><p>Can AI crawlers read your site? robots.txt per bot, CDN / Cloudflare blocks per user agent, text without JavaScript, llms.txt, prices in the HTML, sitemap URLs (status, canonical, noindex), dead URLs that AI cites, docs and changelog age.</p></div></div><div class="card"><div class="card-b">${nothing("No check yet. It is free: press Run site check.")}</div></div>`; return; }
  const d = r.latest.data, is = r.latest.issues;
  const bots = d.robots.bots;
  const crawl = {}; for (const c of d.crawlers || []) (crawl[c.bot] || (crawl[c.bot] = {}))[c.page] = c;
  const pages = [...new Set((d.crawlers || []).map((c) => c.page))];
  const cell = (c) => (!c ? '<span class="s">—</span>' : c.blocked ? `<span class="eng n" title="${esc(c.blocked)}">✕</span>` : `<span class="eng y" title="HTTP ${c.status} · ${n(c.bytes)} bytes">${c.status}</span>`);
  v.innerHTML = `<div class="ph"><div><h1>Site + crawlers</h1><p>${esc(d.note)} Checked ${esc(ago(r.latest.at))}.</p></div></div>
    <div class="stats">${stat("Issues", n(is.length), `${n(is.filter((i) => i.severity === "high").length)} high`)}${stat("Bots blocked", n(Object.values(crawl).filter((p) => Object.values(p).some((c) => c.blocked)).length), "at the server or CDN")}${stat("robots.txt blocks", n(bots.filter((x) => !x.paths[0].allowed).length), "bots disallowed on /")}${stat("Sitemap URLs", n(d.sitemap.urls), `${n((d.index || []).length)} checked`)}${stat("llms.txt", d.llms["llms.txt"].ok ? '<span class="up">yes</span>' : '<span class="down">no</span>', d.llms["llms.txt"].ok ? `${n(d.llms["llms.txt"].links)} links` : "")}${stat("Pricing in HTML", d.pricing ? (d.pricing.prices.length ? `<span class="up">${d.pricing.prices.length}</span>` : '<span class="down">0</span>') : "—", d.pricing ? esc(d.pricing.prices.slice(0, 3).join(" · ")) : "no /pricing")}</div>
    <div class="rh"><h2>Issues</h2></div><div data-qi class="mt"></div>
    <div class="rh"><h2>AI bots</h2><p>robots.txt rule on / and the key pages fetched with each bot's user agent (✕ = refused, challenge page or a fraction of the page).</p></div>
    <div class="card"><div class="card-b flush"><table class="mini"><thead><tr><th>Bot</th><th>Owner</th><th>Use</th><th>robots.txt /</th>${pages.map((p) => `<th>${esc(p)}</th>`).join("")}</tr></thead><tbody>${bots.map((x) => `<tr><td><b>${esc(x.bot)}</b></td><td>${esc(x.owner)}</td><td class="muted">${esc(x.use)}</td><td>${x.paths[0].allowed ? '<span class="up">allowed</span>' : `<span class="down" title="${esc(x.paths[0].rule || "")}">blocked</span>`}</td>${pages.map((p) => `<td>${cell((crawl[x.bot] || {})[p])}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>
    <div class="rh"><h2>Key pages without JavaScript</h2></div>
    <div class="card"><div class="card-b flush"><table class="mini"><thead><tr><th>Page</th><th>Status</th><th>Words</th><th>Empty shell</th><th>Schema</th><th>Updated</th></tr></thead><tbody>${Object.entries(d.pages).map(([k, p]) => `<tr><td>${link(p.url, k)}</td><td>${p.status}</td><td>${p.words == null ? "—" : n(p.words)}</td><td>${p.spaShell ? '<span class="down">yes</span>' : "no"}</td><td class="muted">${esc((p.schema || []).slice(0, 4).join(", "))}</td><td>${p.updated ? esc(shortDate(p.updated.slice(0, 10))) : "—"}</td></tr>`).join("")}</tbody></table></div></div>
    ${d.rendered && Object.keys(d.rendered).length ? `<div class="rh"><h2>What needs JavaScript</h2><p>Each key page as a browser shows it (Serper's scraper runs JavaScript) against the raw HTML most AI crawlers read.</p></div>
      <div class="card"><div class="card-b flush"><table class="mini"><thead><tr><th>Page</th><th>Words (browser)</th><th>Words (raw HTML)</th><th>Sentences only with JavaScript</th><th>For example</th></tr></thead><tbody>${Object.entries(d.rendered).map(([k, r]) => `<tr><td>${link(r.url, k)}</td><td>${n(r.renderedWords)}</td><td>${n(r.rawWords)}</td><td>${r.jsOnly ? `<b class="down">${n(r.jsOnly)}</b>` : "0"}</td><td class="muted">${esc((r.examples || []).slice(0, 2).join(" · ").slice(0, 220))}</td></tr>`).join("")}</tbody></table></div></div>` : ""}
    ${d.limits || d.integrations || (d.releases && d.releases.length) ? `<div class="grid2 mt">
      ${d.limits ? `<div class="card"><div class="card-h">Plan limits on the pricing page</div><div class="card-b"><div class="desc"><b>In the HTML:</b> ${esc(d.limits.raw.slice(0, 12).join(", ") || "none")}</div><div class="desc mt"><b>Only with JavaScript:</b> <span class="${d.limits.jsOnly.length ? "down" : ""}">${esc(d.limits.jsOnly.slice(0, 12).join(", ") || "none")}</span></div><div class="desc mt"><b>In your facts, not on the page:</b> ${esc(d.limits.missing.join(", ") || "none")}</div></div></div>` : ""}
      ${d.integrations ? `<div class="card"><div class="card-h">Integrations</div><div class="card-b"><div class="desc"><b>In your facts:</b> ${esc(d.integrations.names.join(", "))}</div><div class="desc mt"><b>Not on your site:</b> <span class="${d.integrations.missing.length ? "down" : ""}">${esc(d.integrations.missing.join(", ") || "none")}</span></div></div></div>` : ""}
      ${d.releases && d.releases.length ? `<div class="card"><div class="card-h">Docs vs your latest release</div><div class="card-b flush"><table class="mini"><thead><tr><th>Package</th><th>Latest</th><th>Old versions in docs</th><th>In changelog</th></tr></thead><tbody>${d.releases.map((r) => `<tr><td><code>${esc(r.name)}</code></td><td>${esc(r.latest)}</td><td class="${r.oldInDocs.length ? "down" : ""}">${esc(r.oldInDocs.join(", ") || "none")}</td><td>${r.inChangelog ? "yes" : '<span class="down">no</span>'}</td></tr>`).join("")}</tbody></table></div></div>` : ""}
    </div>` : ""}
    <div class="rh"><h2>Your URLs that AI cites</h2></div><div data-qc class="mt"></div>
    <div class="rh"><h2>Sitemap pages</h2></div><div data-qx class="mt"></div>`;
  grid($("[data-qi]", v), { csv: `${b.domain}-site-issues`, key: (x) => x.title + x.url, rows: is, height: 380, empty: "No issues.", cols: [
    { k: "severity", t: "Severity", w: 90, f: (x) => `<span class="pill ${SEVC(x.severity)}">${esc(x.severity)}</span>` }, { k: "kind", t: "Kind", w: 90, f: (x) => `<span class="muted">${esc(x.kind.replace("_", " "))}</span>` },
    { k: "title", t: "Issue", w: 360, f: (x) => `<span title="${esc(x.detail)}">${esc(x.title)}</span>` }, { k: "url", t: "URL", w: 280, f: (x) => link(x.url) },
    { k: "detail", t: "Detail", w: 380, f: (x) => `<span class="muted" title="${esc(x.detail)}">${esc(x.detail)}</span>` },
  ] });
  grid($("[data-qc]", v), { csv: `${b.domain}-cited-urls`, key: (x) => x.url, rows: d.cited || [], height: 300, sort: { k: "answers", dir: -1 }, empty: "No answer cites your site yet.", cols: [
    { k: "url", t: "URL", w: 420, f: (x) => link(x.url) }, { k: "answers", t: "Cited in", w: 90, num: 1 }, { k: "status", t: "Status", w: 80, num: 1, f: (x) => `<span class="${x.status === 200 ? "" : "down"}">${x.status || "—"}</span>` },
    { k: "final", t: "Redirects to", w: 300, f: (x) => (x.final ? link(x.final) : '<span class="s">—</span>') }, { k: "noindex", t: "Noindex", w: 80, f: (x) => (x.noindex ? '<span class="down">yes</span>' : "") },
  ] });
  grid($("[data-qx]", v), { csv: `${b.domain}-sitemap-check`, key: (x) => x.url, rows: d.index || [], height: 360, cols: [
    { k: "url", t: "URL", w: 400, f: (x) => link(x.url) }, { k: "status", t: "Status", w: 70, num: 1, f: (x) => `<span class="${x.status === 200 ? "" : "down"}">${x.status}</span>` },
    { k: "canonical", t: "Canonical", w: 260, f: (x) => (x.canonical ? `<span class="muted">${esc(pathOf(x.canonical))}</span>` : '<span class="s">none</span>') },
    { k: "noindex", t: "Noindex", w: 80, f: (x) => (x.noindex ? '<span class="down">yes</span>' : "") }, { k: "words", t: "Words (no JS)", w: 110, num: 1, f: (x) => (x.words == null ? "—" : `<span class="${x.spa ? "down" : ""}">${n(x.words)}</span>`) },
    { k: "lastmod", t: "Lastmod", w: 100, f: (x) => (x.lastmod ? esc(shortDate(x.lastmod.slice(0, 10))) : "—") },
  ] });
}

// ---------- bot logs ----------
async function pageBots(v, qs, t) {
  const b = await needBrand();
  const r = await api(`/api/brands/${b.id}/bots?days=${qs.get("days") || 30}`);
  if (t !== S.token) return;
  const drain = r.token ? `${location.origin}/ingest/${r.token}` : null;
  $("#tactions").innerHTML = `<button class="btn btn-outline btn-sm" id="bt_tok">${ic("link")}${drain ? "Log drain URL" : "Make a log drain URL"}</button><button class="btn btn-primary btn-sm" id="bt_up">${ic("upload")}Upload logs</button>`;
  v.innerHTML = `<div class="ph"><div><h1>Bot logs</h1><p>What AI bots really fetch, from your server or CDN logs: training crawlers (GPTBot, ClaudeBot), search indexers (OAI-SearchBot, PerplexityBot, Claude-SearchBot), and live fetches while someone is chatting (ChatGPT-User, Claude-User, Perplexity-User). Upload access logs (nginx / Apache combined format, JSON lines from Vercel, Cloudflare Logpush, Netlify, Fastly, or CSV), or point a log drain at the URL. Only bot lines are kept, rolled up per day.</p></div><span class="grow"></span>${filters(qs, [], { engine: false, topic: false, dayOpts: [30, 7, 90, 365] })}</div>
    ${r.total.hits ? `<div class="stats">${stat("Bot hits", n(r.bots.reduce((s, x) => s + x.hits, 0)), `last ${r.days} days`)}${stat("Live fetches", n(r.bots.filter((x) => x.use === "live").reduce((s, x) => s + x.hits, 0)), "a person asked an assistant")}${stat("Errors to bots", n(r.bots.reduce((s, x) => s + (x.errors || 0), 0)), "4xx / 5xx")}${stat("Never fetched", n(r.never.length), "sitemap pages no AI bot read")}${stat("Data", `${esc(r.total.first ? shortDate(r.total.first) : "—")} → ${esc(r.total.last ? shortDate(r.total.last) : "—")}`)}</div>
      <div class="grid2"><div data-qb></div><div data-qe></div></div><div class="rh"><h2>Top paths</h2></div><div data-qp class="mt"></div><div class="rh"><h2>Sitemap pages no AI bot fetched</h2><p>From the latest site check.</p></div><div data-qn class="mt"></div>`
      : `<div class="card"><div class="card-b">${nothing("No logs yet. Upload a file or set up a log drain.")}</div></div>`}`;
  wireFilters(v);
  $("#bt_tok").onclick = async () => {
    const x = r.token ? { token: r.token } : await api(`/api/brands/${b.id}/ingest-token`, { body: {} }).catch(fail);
    if (!x) return;
    const u = `${location.origin}/ingest/${x.token}`;
    openDrawer("Log drain URL", `<div class="desc">POST log lines (JSON lines, a JSON array, combined log format or CSV; gzip is fine) to this URL. Anyone with it can add rows to this brand's bot logs, so keep it private; replace it if it leaks.</div><div class="codeline mt"><code>${esc(u)}</code><button class="btn btn-ghost btn-xs" data-copy="${esc(u)}">${ic("copy", "sm")}Copy</button></div>
      <div class="section">Cloudflare</div><div class="desc">Logpush → HTTP destination → this URL. Dataset: HTTP requests; fields ClientRequestUserAgent, ClientRequestPath, EdgeResponseStatus, EdgeStartTimestamp. Filter on bot user agents to keep it small.</div>
      <div class="section">Vercel / Netlify / Fastly</div><div class="desc">Add a log drain (NDJSON) to this URL.</div><div class="section">nginx / Apache</div><div class="desc"><code>grep -Ei 'gptbot|claude|perplexity|oai-searchbot|chatgpt-user|google|bingbot' access.log | curl --data-binary @- ${esc(u)}</code></div>`,
      `<button class="btn btn-ghost btn-sm" id="bt_rot">Replace the URL</button><span class="grow"></span><button class="btn btn-primary btn-sm" onclick="closeDrawer();route()">Done</button>`);
    $("#drawer").querySelectorAll("[data-copy]").forEach((el) => el.onclick = () => { navigator.clipboard.writeText(el.dataset.copy); toast("Copied"); });
    $("#bt_rot").onclick = async () => { if (await ask({ title: "Replace the drain URL?", desc: "The old URL stops working at once.", ok: "Replace", danger: true })) { await api(`/api/brands/${b.id}/ingest-token`, { body: { rotate: true } }); closeDrawer(); route(); } };
  };
  $("#bt_up").onclick = async () => {
    const f = await ask({ title: "Upload logs", desc: "The file is read in your browser and sent in parts. Only bot lines are kept.", ok: "Upload", body: `<input type="file" id="bt_f" accept=".log,.txt,.json,.ndjson,.jsonl,.csv,.gz">`, read: (d) => $("#bt_f", d).files[0] });
    if (!f) return;
    let text;
    try {
      if (/\.gz$/.test(f.name)) text = await new Response(f.stream().pipeThrough(new DecompressionStream("gzip"))).text();
      else text = await f.text();
    } catch (e) { fail(e); return; }
    const lines = text.split(/\r?\n/);
    const head0 = lines[0] && !/^[{\d]/.test(lines[0].trim()) && /,/.test(lines[0]) ? lines[0] + "\n" : "";
    let sent = 0, bots = 0;
    for (let i = head0 ? 1 : 0; i < lines.length; ) {
      let part = head0, size = 0;
      while (i < lines.length && size < 2_000_000) { part += lines[i] + "\n"; size += lines[i].length + 1; i++; }
      const x = await api(`/api/brands/${b.id}/logs`, { body: { text: part } }).catch((e) => { fail(e); return null; });
      if (!x) return;
      sent += x.lines; bots += x.bots;
      toast(`${n(sent)} lines read · ${n(bots)} bot hits`, 1500);
    }
    toast(`${n(bots)} bot hits from ${n(sent)} lines`, 4000); route();
  };
  if (!r.total.hits) return;
  grid($("[data-qb]", v), { key: (x) => x.bot, search: false, title: "By bot", rows: r.bots, height: 360, sort: { k: "hits", dir: -1 }, cols: [
    { k: "bot", t: "Bot", w: 160, f: (x) => `<b>${esc(x.bot)}</b>` }, { k: "use", t: "Use", w: 90, f: (x) => `<span class="muted">${esc(x.use)}</span>` }, { k: "hits", t: "Hits", w: 90, num: 1 },
    { k: "paths", t: "Paths", w: 80, num: 1 }, { k: "errors", t: "Errors", w: 80, num: 1, f: (x) => (x.errors ? `<b class="down">${n(x.errors)}</b>` : "0") }, { k: "last", t: "Last", w: 90, f: (x) => esc(shortDate(x.last)) },
  ] });
  grid($("[data-qe]", v), { key: (x) => x.path + x.status, search: false, title: "Errors bots get", rows: r.errors, height: 360, empty: "No errors.", cols: [
    { k: "path", t: "Path", w: 260, f: (x) => `<code>${esc(x.path)}</code>` }, { k: "status", t: "Status", w: 70, num: 1, f: (x) => `<span class="down">${x.status}</span>` }, { k: "hits", t: "Hits", w: 70, num: 1 }, { k: "bots", t: "Bots", w: 200, f: (x) => `<span class="muted">${esc(x.bots.join(", "))}</span>` },
  ] });
  grid($("[data-qp]", v), { csv: `${b.domain}-bot-paths`, key: (x) => x.path, rows: r.paths, height: 400, sort: { k: "hits", dir: -1 }, cols: [
    { k: "path", t: "Path", w: 400, f: (x) => `<code>${esc(x.path)}</code>` }, { k: "hits", t: "Hits", w: 90, num: 1 }, { k: "live", t: "Live fetches", w: 110, num: 1, f: (x) => n(x.live || 0) }, { k: "bots", t: "Bots", w: 360, f: (x) => `<span class="muted">${esc(x.bots.join(", "))}</span>` },
  ] });
  grid($("[data-qn]", v), { csv: `${b.domain}-never-fetched`, key: (x) => x, rows: r.never.map((p) => ({ path: p })), height: 300, empty: "Every checked page was fetched by an AI bot.", cols: [{ k: "path", t: "Path", w: 500, f: (x) => `<code>${esc(x.path)}</code>` }] });
}

// ---------- coding agents ----------
async function pageAgents(v, qs, t) {
  const b = await needBrand();
  const [r, code] = await Promise.all([api(`/api/brands/${b.id}/agent`), api(`/api/brands/${b.id}/code?days=${qs.get("days") || 30}`)]);
  if (t !== S.token) return;
  const dt = r.devtool || {};
  const agentOn = b.engines.filter((e) => /^agent_/.test(e));
  $("#tactions").innerHTML = `<button class="btn btn-outline btn-sm" id="ag_da">${ic("text")}Audit docs for agents</button><button class="btn btn-outline btn-sm" id="ag_cs">${ic("search")}Find pages with old code</button><button class="btn btn-outline btn-sm" id="ag_p">${ic("ai")}Write developer prompts</button><button class="btn btn-outline btn-sm" id="ag_rel">${ic("refresh")}Check releases</button><button class="btn btn-primary btn-sm" id="ag_new">${ic("plus")}New agent test</button>`;
  const last = {}; for (const x of r.runs) if (!last[x.test_id]) last[x.test_id] = x;
  v.innerHTML = `<div class="ph"><div><h1>Coding agents</h1><p>For products developers install. Agent tests run Claude Code, OpenAI's Codex CLI (both on the Graphed LLM proxy) or Cursor's CLI (project secret CURSOR_API_KEY, declared at deploy with deploy.sh --secrets). Test keys for your API come from Settings → Developers. Two checks: (1) do coding agents pick you: developer prompts run on Claude, GPT and Gemini as coding agents, and every install command and code block they write is checked (old versions, made-up packages, deprecated calls); (2) can an agent really use you: Claude Code runs in a sandbox with only your docs, installs the SDK, does the task, and a check command decides pass or fail. The Claude Code harness can also run GPT or Gemini as the model.</p></div><span class="grow"></span>${filters(qs, [], { engine: false, topic: false, dayOpts: [30, 7, 90] })}</div>
    ${!(dt.packages || []).length || !dt.docs_url ? `<div class="alert alert-muted">${ic("alert")}<span>Add your packages and docs URL in <a class="lnk" href="#/b/${b.id}/settings">Settings → Developers</a>.</span></div>` : ""}
    ${!agentOn.length ? `<div class="alert alert-muted">${ic("alert")}<span>Turn on the coding-agent engines in <a class="lnk" href="#/b/${b.id}/settings">Settings → Engines</a> to run developer prompts on them.</span></div>` : ""}
    <div class="stats">${stat("Dev answers", n(code.answers), `last ${code.days} days`)}${stat("Named", pc(code.kpis.visibility), "agents name you")}${stat("Recommended", pc(code.kpis.recommended), "agents pick you")}${stat("Code issues", `<span class="${code.issues.length ? "down" : ""}">${n(code.issues.length)}</span>`, "old / wrong / deprecated")}${stat("Agent tests", n(r.tests.length), `${n(Object.values(last).filter((x) => x.status === "pass").length)} passing`)}${stat("Packages", (dt.packages || []).map((p) => `${esc(p.name)} <span class="muted">${esc(p.latest || "")}</span>`).join("<br>") || "—")}</div>
    ${dt.docs_audit ? `<div class="rh"><h2>Docs audit for coding agents · ${n(dt.docs_audit.score)}/100</h2><p>${esc(ago(dt.docs_audit.at))} · ${plural((dt.docs_audit.pages || []).length, "page")} read. Fixes are in the action plan.</p></div><div class="card"><div class="card-b flush"><table class="mini"><thead><tr><th>Check</th><th>Score</th><th>Why</th></tr></thead><tbody>${(dt.docs_audit.checks || []).map((c) => `<tr><td>${esc(c.name)}</td><td class="${c.score === 2 ? "up" : c.score === 0 ? "down" : ""}">${n(c.score)}/2</td><td class="muted">${esc(c.why)}</td></tr>`).join("")}</tbody></table></div></div>` : ""}
    <div class="rh"><h2>Agent tests</h2><p>Each run makes a fresh sandbox (Modal via Graphed Tools), about 20-80 credits with the model calls. Results stay below.</p></div><div data-qt class="mt"></div>
    <div class="rh"><h2>Runs</h2></div><div data-qr class="mt"></div>
    <div class="rh"><h2>Code agents wrote</h2><p>From the developer prompts' answers.</p></div><div data-qc class="mt"></div>
    <div class="rh"><h2>Who the agents pick</h2></div><div data-qk class="mt"></div>`;
  wireFilters(v);
  grid($("[data-qt]", v), { key: (x) => x.id, rows: r.tests, height: 300, empty: "No tests yet. Press New agent test (Suggest writes 3 from your docs).", cols: [
    { k: "title", t: "Test", w: 260, f: (x) => `<b style="${x.active ? "" : "opacity:.5"}">${esc(x.title)}</b>` }, { k: "task", t: "Task", w: 380, f: (x) => `<span class="muted" title="${esc(x.task)}">${esc(x.task)}</span>` },
    { k: "check_cmd", t: "Check", w: 200, f: (x) => `<code title="${esc(x.check_cmd)}">${esc(x.check_cmd || "agent says DONE")}</code>` },
    { k: "last", t: "Last run", w: 110, nosort: 1, f: (x) => (last[x.id] ? `<span class="pill ${last[x.id].status === "pass" ? "up" : last[x.id].status === "running" ? "" : "down"}">${esc(last[x.id].status)}</span>` : '<span class="s">never</span>') },
    { k: "act", t: "", w: 230, nosort: 1, f: (x) => `${(S.meta.agentModels || []).map((m) => `<button class="btn btn-outline btn-xs" data-run="${x.id}" data-m="${m.id}" title="${esc(m.name)}">${ic("play", "sm")}${esc(m.id)}</button>`).join("")}<button class="btn btn-ghost btn-xs" data-del="${x.id}">${ic("trash", "sm")}</button>` },
  ] });
  grid($("[data-qr]", v), { key: (x) => x.id, rows: r.runs, height: 320, empty: "No runs yet.", onRow: (x) => openRun(x.id), cols: [
    { k: "status", t: "Result", w: 90, f: (x) => `<span class="pill ${x.status === "pass" ? "up" : x.status === "running" ? "" : "down"}">${esc(x.status)}</span>` },
    { k: "test_id", t: "Test", w: 220, f: (x) => esc((r.tests.find((y) => y.id === x.test_id) || {}).title || x.test_id) }, { k: "model", t: "Agent", w: 230, f: (x) => `<span class="muted">${esc(x.model)}</span>` },
    { k: "version", t: "Version", w: 160, f: (x) => `<span class="muted">${esc(x.version)}</span>` }, { k: "turns", t: "Turns", w: 70, num: 1 }, { k: "seconds", t: "Time", w: 70, num: 1, f: (x) => (x.seconds ? Math.round(x.seconds / 60) + "m" : "—") },
    { k: "stuck", t: "Where it got stuck", w: 380, f: (x) => `<span class="muted" title="${esc(x.stuck)}">${esc(x.stuck)}</span>` }, { k: "at", t: "When", w: 90, f: (x) => esc(ago(x.at)) },
  ] });
  grid($("[data-qc]", v), { csv: `${b.domain}-agent-code-issues`, key: (x) => x.prompt_id + x.engine + x.issue, rows: code.issues, height: 320, onRow: (x) => openAnswers(b, x.prompt_id, x.day), empty: "No code issues found.", cols: [
    { k: "pkg", t: "Package", w: 180, f: (x) => `<code>${esc(x.pkg || "—")}</code>` }, { k: "issue", t: "Issue", w: 320, f: (x) => `<span class="down">${esc(x.issue)}</span>` },
    { k: "engine", t: "Agent", w: 160, f: (x) => esc(engName(x.engine)) }, { k: "prompt", t: "Prompt", w: 340, f: (x) => `<span class="muted" title="${esc(x.prompt)}">${esc(x.prompt)}</span>` },
  ] });
  grid($("[data-qk]", v), { key: (x) => x.key, rows: code.brands, height: 300, search: false, title: "Brands on developer prompts", sort: { k: "recommended", dir: -1 }, cols: [
    { k: "name", t: "Brand", w: 200, f: (x) => `<b>${esc(x.name)}</b>${x.you ? '<span class="tag you">YOU</span>' : ""}` }, { k: "visibility", t: "Named", w: 90, num: 1, f: (x) => pc(x.visibility) }, { k: "recommended", t: "Recommended", w: 110, num: 1, f: (x) => pc(x.recommended) }, { k: "top", t: "First pick", w: 90, num: 1, f: (x) => pc(x.top) },
  ] });
  v.addEventListener("click", async (e) => {
    const run = e.target.closest("[data-run]"), del = e.target.closest("[data-del]");
    if (run) { e.stopPropagation(); if (await ask({ title: "Run this agent test?", desc: `A fresh sandbox, ${run.dataset.m} as the model, up to 15 minutes and 40 turns. About 20-80 credits.`, ok: "Run" })) startJob("agent_test", { testId: Number(run.dataset.run), model: run.dataset.m }, b.id, "Agent test", () => route()); }
    if (del) { e.stopPropagation(); if (await ask({ title: "Delete this test?", desc: "Its runs are deleted too.", ok: "Delete", danger: true })) { await api(`/api/agent-tests/${del.dataset.del}`, { method: "DELETE" }); route(); } }
  }, true);
  $("#ag_p").onclick = async () => { const nn = await ask({ title: "Write developer prompts", desc: "Haiku writes tasks a developer gives a coding agent where it must pick a tool in your category (never naming you). They run on every engine, and on the coding-agent engines. About 1 credit.", ok: "Write", body: `<label class="label">How many</label><select id="dp_n"><option>10</option><option selected>15</option><option>25</option></select>`, read: (d) => Number($("#dp_n", d).value) }); if (nn) startJob("dev_prompts", { count: nn }, b.id, "Writing developer prompts", (j) => { toast(`${plural(j.result.added, "prompt")} added`); route(); }); };
  $("#ag_da").onclick = async () => { if (await ask({ title: "Audit the docs for coding agents", desc: "Reads your docs home, quickstart, auth and install pages (and llms.txt) as an agent sees them, checks for markdown versions, and Sonnet scores 10 things an agent needs (exact install line, env var names, a key without a UI-only step, a runnable example, expected output, errors, current versions…). About 3 credits. Fixes go to the action plan.", ok: "Audit" })) startJob("docs_audit", {}, b.id, "Auditing docs", () => route()); };
  $("#ag_cs").onclick = async () => { if (await ask({ title: "Where do the old code examples come from?", desc: "For each code issue in the agents' answers, searches the web for that old version or call (Serper, ≈ 0.1 credits a search, up to 15) and lists the pages: yours go to the action plan, third-party ones to Outreach.", ok: "Search" })) startJob("code_sources", {}, b.id, "Finding pages with old code", () => route()); };
  $("#ag_rel").onclick = () => startJob("releases", {}, b.id, "Checking npm / PyPI", (j) => { toast(j.result.moved.length ? `New: ${j.result.moved.map((m) => `${m.name} ${m.to}`).join(", ")}` : "No new versions"); route(); });
  $("#ag_new").onclick = async () => {
    const x = await ask({ title: "New agent test", desc: "What should the agent do with only your docs? The check is a bash command run in its folder afterwards: exit 0 = pass.", ok: "Add",
      body: `<label class="label">Title</label><input id="at_t" placeholder="Install the SDK and make a first call"><label class="label">Task for the agent</label><textarea id="at_k" style="min-height:90px;font-family:var(--font);font-size:13.5px" placeholder="Create a Node.js script that uses the official SDK to list the account's projects. Use the test API key from the docs."></textarea><label class="label">Check command <span class="opt">optional</span></label><input id="at_c" placeholder="node index.js | grep -q project"><label class="check"><input type="checkbox" id="at_d" checked><span>Docs only<small>The agent is told to read only your docs site; other sites it reads are reported.</small></span></label><div class="mt"><button class="btn btn-ghost btn-xs" id="at_s">${ic("ai", "sm")}Suggest 3 from my docs</button></div>`,
      read: (d) => ({ title: $("#at_t", d).value.trim(), task: $("#at_k", d).value.trim(), check_cmd: $("#at_c", d).value.trim(), docs_only: $("#at_d", d).checked }) });
    if (x && x.task) { await api(`/api/brands/${b.id}/agent-tests`, { body: x }).catch(fail); route(); }
  };
}
// "Suggest 3 from my docs" sits in the New agent test dialog (outside #view): one listener for the whole app.
document.addEventListener("click", async (e) => {
  if (!e.target.closest("#at_s")) return;
  const b = cur(); if (!b) return;
  e.preventDefault(); $("#dlg_no").click(); toast("Writing 3 tests…");
  const list = await api(`/api/brands/${b.id}/agent-tests/suggest`, { body: {} }).catch(fail);
  if (list && list.length) { await api(`/api/brands/${b.id}/agent-tests`, { body: { items: list } }).catch(fail); toast(`${list.length} tests added`); route(); }
});
async function openRun(id) {
  const x = await api(`/api/agent-runs/${id}`);
  openDrawer(`${x.status.toUpperCase()} · ${x.model}`, `${x.stuck ? `<div class="section">Where it got stuck</div><div class="value">${esc(x.stuck).replace(/\n/g, "<br>")}</div>` : ""}
    <div class="section">Steps</div><div class="steps">${(x.steps || []).map((s) => `<div class="desc"><b>${esc(s.tool)}</b> <code>${esc(String(s.text).slice(0, 220))}</code>${s.error ? `<div class="down" style="white-space:pre-wrap;font-size:12px">${esc(s.error.slice(0, 500))}</div>` : ""}</div>`).join("") || nothing("No steps.")}</div>
    <div class="section">Pages it read</div><div class="desc">${(x.fetched || []).map((u) => link(u)).join("<br>") || "none"}</div>
    <div class="section">Check output</div><pre style="white-space:pre-wrap;font-size:12px">${esc(x.check_out || "")}</pre>
    <div class="section">Agent's last words</div><pre style="white-space:pre-wrap;font-size:12px">${esc(x.answer || "")}</pre>`, "", `${x.version} · ${x.turns || 0} turns · ${x.seconds ? Math.round(x.seconds / 60) + " min" : ""} · ${cr(x.credits)} credits`);
  $("#drawer").style.width = "min(900px, 96vw)";
}

// ---------- AI traffic: signups, demos, purchases ----------
async function renderConversions(box, b, days) {
  const r = await api(`/api/brands/${b.id}/conversions?days=${days}`).catch(() => null);
  if (!r || !box.isConnected) return;
  // The tracking key is public (it sits in the snippet) and can only add conversions; the log-drain token stays private.
  const tok = (await api(`/api/brands/${b.id}/track-token`, { body: {} }).catch(() => ({}))).token || null;
  const setup = `<div class="card"><div class="card-h">Set up</div><div class="card-b"><div class="desc">This key is public: it can only add signups / demos, never server logs. 1. On every page of your site:</div>
    <div class="codeline"><code>${esc(`<script src="${location.origin}/t.js" data-k="${tok || "<token>"}"><\/script>`)}</code></div>
    <div class="desc mt">2. When someone signs up, books a demo or buys: <code>aiv.track("signup")</code>, <code>aiv.track("demo")</code>, <code>aiv.track("purchase", { value: 99, ref: "order-123" })</code>. It sends the first AI assistant that brought them (kept 90 days).</div>
    <div class="desc mt">Or from your backend, CRM or booking tool webhook: <code>POST ${esc(location.origin)}/ingest/conv/${esc(tok || "<token>")}</code> with JSON <code>{ "kind": "demo", "referrer": "https://chatgpt.com/", "utm_source": "", "landing": "/pricing", "value": 0, "ref": "your-id" }</code>.</div></div></div>`;
  const T = r.totals || {};
  box.innerHTML = `${T.total ? `<div class="stats">${stat("From AI", n(T.ai), `of ${n(T.total)} signups / demos / purchases`)}${stat("AI share", pc(T.total ? Math.round((T.ai / T.total) * 1000) / 10 : null))}${stat("Value from AI", money(T.ai_value))}</div><div class="grid2"><div data-cv1></div><div data-cv2></div></div>` : ""}${setup}`;
  if (!T.total) return;
  grid($("[data-cv1]", box), { key: (x) => x.source + x.kind, search: false, title: "By assistant", rows: r.bySource, height: 300, cols: [
    { k: "source", t: "Source", w: 140, f: (x) => (x.source ? `<i style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px;background:${AST_COLOR[x.source] || "#999"}"></i>${esc(x.source)}` : '<span class="muted">not AI</span>') },
    { k: "kind", t: "Kind", w: 100, f: (x) => esc(x.kind) }, { k: "n", t: "Count", w: 80, num: 1 }, { k: "value", t: "Value", w: 100, num: 1, f: (x) => (x.value ? money(x.value) : '<span class="s">—</span>') },
  ] });
  grid($("[data-cv2]", box), { key: (x) => x.landing, search: false, title: "AI landing page", rows: r.byLanding, height: 300, empty: "None yet.", cols: [{ k: "landing", t: "Landing page", w: 320, f: (x) => `<code>${esc(x.landing || "/")}</code>` }, { k: "n", t: "From AI", w: 90, num: 1 }] });
  polish(box);
}

// The site check is free; the rendered-page comparison costs ≈ 0.7 credits, so it is a choice.
async function siteCheckDialog(b) {
  const r = await ask({ title: "Run the site check", desc: "Robots.txt per AI bot, bot user agents, words without JavaScript, llms.txt, pricing, sitemap, dead cited URLs, docs age. Free.", ok: "Run",
    body: `<label class="check"><input type="checkbox" id="sc_r" ${b.site_rendered ? "checked" : ""}><span>Also compare rendered pages<small>Shows what needs JavaScript. About 0.7 credits (Serper).</small></span></label>`, read: (d) => ({ rendered: $("#sc_r", d).checked }) });
  if (r) startJob("site", r, b.id, "Checking the site", () => route());
}
