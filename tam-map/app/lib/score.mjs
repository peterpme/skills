// Scoring. Pure functions (no I/O) so test.mjs can check them.
//
//   fit 0-100   ICP rules (headcount, revenue, location, industry, exclusions) blended 50/50 with an
//               optional LLM fit score → tier A ≥75 · B ≥55 · C ≥35 · D
//   heat 0-100  signal points with recency decay (half-life) → Hot ≥50 · Warm ≥20 · Cold
//   priority    0.55 × fit + 0.45 × heat → rank (1 = work first)

export const SIGNAL_TYPES = {
  demo_request:     { label: "Demo request",       weight: 60, decays: true,  group: "inbound" },
  signup:           { label: "Product sign-up",    weight: 45, decays: true,  group: "inbound" },
  form:             { label: "Form fill",          weight: 40, decays: true,  group: "inbound" },
  email_reply:      { label: "Email reply",        weight: 35, decays: true,  group: "inbound" },
  web_visit:        { label: "Website visit",      weight: 25, decays: true,  group: "inbound" },
  job_change:       { label: "Champion job change", weight: 40, decays: true, group: "people" },
  funding:          { label: "Funding round",      weight: 35, decays: true,  group: "company" },
  hiring:           { label: "Hiring for a role",  weight: 30, decays: true,  group: "company" },
  acquisition:      { label: "M&A",                weight: 25, decays: true,  group: "company" },
  tech_change:      { label: "Tech stack change",  weight: 20, decays: true,  group: "company" },
  news:             { label: "News event",         weight: 15, decays: true,  group: "company" },
  headcount_growth: { label: "Headcount growth",   weight: 15, decays: false, group: "company" },
  traffic_growth:   { label: "Web traffic growth", weight: 10, decays: false, group: "company" },
  tech_match:       { label: "Uses a watched tool", weight: 12, decays: false, group: "fit" },
  shared_investor:  { label: "Shared investor",    weight: 15, decays: false, group: "fit" },
  custom:           { label: "Custom signal",      weight: 15, decays: false, group: "custom" },
  warm_path:        { label: "Warm path",          weight: 25, decays: false, group: "people" },
};

// Offer tests (contacts per lead = people contacted ÷ interested replies). Rules from the Ramp playbook:
// judge a version after 1,000 sends · under 500 is good · 2,000+ means the offer is the problem ·
// after 14 days, kill the bottom 60% of the offers that have enough sends.
export const OFFER_MIN_SENDS = 1000;
export function offerVerdicts(rows, { now = Date.now(), minSends = OFFER_MIN_SENDS } = {}) {
  const out = rows.map((o) => {
    const sends = Number(o.sends) || 0, leads = Number(o.leads) || 0;
    const cpl = leads ? Math.round(sends / leads) : null;
    let verdict;
    if (o.status === "killed") verdict = "Killed";
    else if (sends < minSends) verdict = `Too early (${sends.toLocaleString("en-US")} / ${minSends.toLocaleString("en-US")} sends)`;
    else if (cpl == null || cpl >= 2000) verdict = "Offer problem";
    else if (cpl < 500) verdict = "Good";
    else verdict = "OK";
    return { ...o, sends, leads, cpl, verdict, kill: false };
  });
  const ready = out.filter((o) => o.status !== "killed" && o.sends >= minSends && o.first_send && now - new Date(o.first_send).getTime() >= 14 * 864e5);
  if (ready.length >= 2) {
    ready.sort((a, b) => (a.cpl ?? Infinity) - (b.cpl ?? Infinity));
    const keep = Math.max(1, Math.floor(ready.length * 0.4));
    for (const o of ready.slice(keep)) o.kill = true;
  }
  return out;
}

export const tierOf = (fit) => (fit == null ? null : fit >= 75 ? "A" : fit >= 55 ? "B" : fit >= 35 ? "C" : "D");
export const heatLabel = (h) => (h >= 50 ? "Hot" : h >= 20 ? "Warm" : "Cold");

const low = (s) => String(s || "").toLowerCase();
const fmt = (n) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${Math.round(n / 1e6)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : `$${n}`);

// Employees: a number, or a range string "11–50" / "11,50" from the search bucket.
export function employeesOf(c) {
  if (Number(c.employees) > 0) return Number(c.employees);
  const m = String(c.employees_range || "").match(/(\d+)\D+(\d+)/);
  return m ? Math.round((Number(m[1]) + Number(m[2])) / 2) : null;
}

export function fitRules(company = {}, icp = {}) {
  const reasons = [];
  let got = 0, max = 0, bonus = 0;
  const emp = employeesOf(company);
  const eMin = Number(icp.employeesMin) || 0, eMax = Number(icp.employeesMax) || 0;
  if (eMin || eMax) {
    max += 30;
    if (emp == null) reasons.push({ ok: null, text: "Headcount unknown" });
    else if ((!eMin || emp >= eMin) && (!eMax || emp <= eMax)) { got += 30; reasons.push({ ok: true, text: `${emp} employees, in your ${eMin || 0}–${eMax || "∞"} range` }); }
    else if ((!eMin || emp >= eMin * 0.5) && (!eMax || emp <= eMax * 1.5)) { got += 15; reasons.push({ ok: null, text: `${emp} employees, near your range` }); }
    else reasons.push({ ok: false, text: `${emp} employees, outside your ${eMin || 0}–${eMax || "∞"} range` });
  }
  const rMin = Number(icp.revenueMin) || 0, rMax = Number(icp.revenueMax) || 0;
  if (rMin || rMax) {
    max += 15;
    const rev = Number(company.revenue) || 0;
    if (!rev) reasons.push({ ok: null, text: "Revenue unknown" });
    else if ((!rMin || rev >= rMin) && (!rMax || rev <= rMax)) { got += 15; reasons.push({ ok: true, text: `Revenue ${fmt(rev)}, in range` }); }
    else reasons.push({ ok: false, text: `Revenue ${fmt(rev)}, outside range` });
  }
  const countries = (icp.countries || []).map(low), states = (icp.states || []).map(low);
  if (countries.length || states.length) {
    max += 15;
    const okC = !countries.length || countries.some((c) => low(company.country).includes(c) || (c === "united states" && ["us", "usa"].includes(low(company.country))));
    const okS = !states.length || states.includes(low(company.state));
    if (!company.country && !company.state) reasons.push({ ok: null, text: "Location unknown" });
    else if (okC && okS) { got += 15; reasons.push({ ok: true, text: `HQ in ${[company.city, company.state, company.country].filter(Boolean).join(", ")}` }); }
    else reasons.push({ ok: false, text: `HQ in ${[company.state, company.country].filter(Boolean).join(", ")}, outside your regions` });
  }
  const terms = [...(icp.industries || []), ...(icp.keywords || [])].map(low).filter(Boolean);
  const text = low([company.industry, ...(company.industries || []), ...(company.keywords || []), company.description].join(" | "));
  if (terms.length) {
    max += 25;
    const hit = terms.filter((t) => text.includes(t));
    if (hit.length) { got += 25; reasons.push({ ok: true, text: `Matches ${hit.slice(0, 3).map((h) => `"${h}"`).join(", ")}` }); }
    else if (text.trim().replace(/\|/g, "").trim()) reasons.push({ ok: false, text: "No ICP industry or keyword match" });
    else reasons.push({ ok: null, text: "No industry data yet (enrich)" });
  }
  const bad = (icp.exclude || []).map(low).filter(Boolean).filter((t) => text.includes(t) || low(company.name).includes(t));
  if (bad.length) { bonus -= 50; reasons.push({ ok: false, text: `Excluded: ${bad.slice(0, 2).join(", ")}` }); }
  if (Number(company.growth12) >= 10) { bonus += 10; reasons.push({ ok: true, text: `Headcount +${company.growth12}% in 12 months` }); }
  const base = max ? (100 * got) / max : 50;
  return { score: Math.max(0, Math.min(100, Math.round(base + bonus))), reasons };
}

export function fitScore(account, icp) {
  const r = fitRules(account.company || {}, icp);
  const fit = account.fit_llm == null ? r.score : Math.round(0.5 * r.score + 0.5 * account.fit_llm);
  const reasons = [...r.reasons];
  if (account.fit_llm != null && account.fit_llm_reason) reasons.unshift({ ok: account.fit_llm >= 60 ? true : account.fit_llm >= 35 ? null : false, text: `AI fit ${account.fit_llm}: ${account.fit_llm_reason}` });
  return { fit, tier: tierOf(fit), reasons };
}

// signals: [{ type, point, occurred_at, data: { weight? } }]. Weights can be overridden per workspace.
export function heatScore(signals, { weights = {}, halfLifeDays = 30, now = Date.now() } = {}) {
  const perType = {};
  const reasons = [];
  for (const s of signals) {
    const t = SIGNAL_TYPES[s.type] || SIGNAL_TYPES.custom;
    const w = Number(s.data?.weight ?? weights[s.type] ?? t.weight);
    const ageDays = Math.max(0, (now - new Date(s.occurred_at).getTime()) / 864e5);
    const pts = t.decays ? w * 0.5 ** (ageDays / halfLifeDays) : w;
    if (pts < 0.5) continue;
    const cap = t.decays ? w * 1.5 : w; // one type cannot run away with the score
    const before = perType[s.type] || 0;
    const add = t.decays ? Math.min(pts, cap - before) : Math.max(0, pts - before); // static types count once (the strongest)
    if (add <= 0) continue;
    perType[s.type] = before + add;
    reasons.push({ signal_type: s.type, signal_point: s.point, points: Math.round(add), occurred_at: s.occurred_at, url: s.url || null });
  }
  reasons.sort((a, b) => b.points - a.points);
  const heat = Math.min(100, Math.round(Object.values(perType).reduce((a, b) => a + b, 0)));
  return { heat, label: heatLabel(heat), reasons: reasons.slice(0, 12) };
}

export const priorityOf = (fit, heat) => Math.round(0.55 * (fit ?? 0) + 0.45 * (heat ?? 0));

// Fit × heat quadrant, for the scatter chart and filters.
export function quadrant(fit, heat) {
  const f = (fit ?? 0) >= 55, h = (heat ?? 0) >= 20;
  return f && h ? "Work now" : f ? "Warm up" : h ? "Check fit" : "Ignore";
}
