// Read one answer: which tracked brands it names (and in what order), whether it cites your site,
// then one Haiku pass for sentiment per brand, untracked brands it names, and claims about you
// that contradict your ground-truth facts.
import { chatJson } from "./tools.mjs";

export const cleanDomain = (d) => String(d || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const stem = (d) => cleanDomain(d).split(".")[0];

// You first (key "me"), then competitors. Each matches by name, aliases, or domain.
export function brandList(b) {
  const mk = (key, name, domain, aliases = []) => ({
    key, name, domain: cleanDomain(domain),
    terms: [...new Set([name, cleanDomain(domain), stem(domain), ...(aliases || [])].map((s) => String(s || "").toLowerCase().trim()).filter((s) => s.length > 2))],
    // The spellings as written ("HubSpot"), so a one-word name with inner capitals still matches.
    forms: [...new Set([name, cleanDomain(domain), stem(domain), ...(aliases || [])].map((s) => String(s || "").trim()).filter((s) => s.length > 2))],
  });
  return [mk("me", b.name, b.domain, b.aliases), ...(b.competitors || []).map((c) => mk(cleanDomain(c.domain) || c.name, c.name, c.domain, c.aliases))];
}

// One-word names ("Different", "Mega", "Pie") are also ordinary words, so they must match with a
// capital first letter. Domains and multi-word names match in any case.
function termRe(t) {
  const loose = /[.\s]/.test(t);
  // One word: the spelling as written (HubSpot) or with only the first letter capitalized (Hubspot), case-sensitive.
  const body = loose ? reEsc(t) : [...new Set([t[0].toUpperCase() + t.slice(1), t[0].toUpperCase() + t.slice(1).toLowerCase()])].map(reEsc).join("|");
  return new RegExp(`(^|[^A-Za-z0-9])(?:${body})(?![A-Za-z0-9])`, loose ? "i" : "");
}
// A one-word name at the start of a sentence, line or bullet is capitalized anyway ("Different
// sources update…"), so it does not count there.
const SENTENCE_START = /(^|[\n.!?:]\s*|[-*•]\s+|\d+[.)]\s+|\*\*)$/;
function firstIndex(text, terms) {
  let best = -1;
  for (const t of terms) {
    const strict = !/[.\s]/.test(t);
    const re = new RegExp(termRe(t).source, termRe(t).flags + "g");
    let m;
    while ((m = re.exec(text))) {
      const at = m.index + m[1].length;
      if (strict && SENTENCE_START.test(text.slice(Math.max(0, at - 6), at))) continue;
      if (best < 0 || at < best) best = at;
      break;
    }
  }
  return best;
}
const domainHit = (d, dom) => d === dom || d.endsWith("." + dom);

export function match(b, a) {
  const text = a.text || "";
  const list = brandList(b);
  const hits = list.map((x) => ({ key: x.key, name: x.name, at: firstIndex(text, x.forms), cited: (a.sources || []).some((s) => x.domain && domainHit(s.domain, x.domain)) }))
    .filter((x) => x.at >= 0)
    .sort((p, q) => p.at - q.at)
    .map((x, i) => ({ key: x.key, name: x.name, position: i + 1, cited: x.cited }));
  const me = hits.find((h) => h.key === "me");
  const meDomain = cleanDomain(b.domain);
  return {
    mentions: hits,
    me: !!me,
    me_position: me ? me.position : null,
    me_cited: (a.sources || []).some((s) => domainHit(s.domain, meDomain)),
  };
}

// A prompt that names the brand (its name, other names or domain, any case) is branded: it counts for sentiment and
// the fact check, not for visibility.
export function isBranded(b, text) {
  const s = String(text || "");
  return brandList(b)[0].terms.some((t) => new RegExp(`(^|[^a-z0-9])${reEsc(t)}(?![a-z0-9])`, "i").test(s));
}

// One cheap LLM pass per answer. Skipped when the answer is empty.
export async function enrich(b, a, m, ctx) {
  if (!a.ok || !a.text) return { mentions: m.mentions, others: [], sentiment: null, facts: [], me: m.me, me_position: m.me_position, recs: [], me_rec: false, me_top: false, confused: null };
  const named = m.mentions.map((x) => x.name);
  const wantFacts = m.me && b.facts && b.facts.trim();
  let j;
  try {
    j = await chatJson([{ role: "user", content:
`You read an AI assistant's answer to a buyer's question and report on brands.

Question: ${a.prompt}
Answer:
"""
${a.text.slice(0, 9000)}
"""

Tracked brands named in the answer: ${named.length ? named.join(", ") : "(none)"}
Your brand: ${b.name} (${b.domain})
${wantFacts ? `Ground truth about ${b.name}:\n${b.facts.slice(0, 3000)}\n` : ""}
Return JSON only:
{
  "sentiment": { "<tracked brand name>": { "s": "positive|neutral|negative", "why": "<=15 words, what the answer says about it" } },
  "ordinary": ["<tracked brand names that appear in the answer only as ordinary words, not as the company, e.g. 'Different' in 'Different sources update at different times'>"],
  "others": ["<other company or product names the answer recommends or lists, max 15, not the tracked brands>"],
  "facts": [${wantFacts ? `{ "claim": "<what the answer says about ${b.name}>", "truth": "<what the ground truth says>", "severity": "high|medium|low" }` : ""}],
  "recommends": ["<every company or product the answer actually RECOMMENDS for the question (suggests to use, lists as a good option, picks), tracked or not, in the answer's order; not ones only mentioned in passing, compared against, or warned about>"],
  "confused": "<if the answer describes a DIFFERENT company or product that shares the name of ${b.name} (another business, wrong industry, wrong founders), say which in <=20 words; else empty>"
}
Rules: sentiment only for tracked brands named in the answer. "positive" = recommended or praised; "negative" = warned against or a weakness stressed; else "neutral".
${wantFacts ? `facts: only claims that CONTRADICT the ground truth (wrong price, wrong feature, wrong category, outdated). Leaving a fact out, saying less, or wording it differently is NOT a contradiction. "truth" = the ground-truth line it contradicts, copied as written. Empty list if none.` : `facts: always an empty list.`}` }], { ctx, max_tokens: 900 });
  } catch { j = null; }
  // A failed read is unknown, not "recommends nothing": recs / me_rec / me_top stay null.
  const readOk = !!j;
  j = j || {};
  const sent = j.sentiment || {};
  const lower = Object.fromEntries(Object.entries(sent).map(([k, v]) => [k.toLowerCase(), v]));
  const ordinary = new Set((j.ordinary || []).map((s) => String(s).toLowerCase()));
  const real = m.mentions.filter((x) => x.key === "me" ? !ordinary.has(String(x.name).toLowerCase()) || /\./.test(x.name) : !ordinary.has(String(x.name).toLowerCase()));
  const mentions = real.map((x, i) => {
    const v = lower[String(x.name).toLowerCase()] || {};
    return { ...x, position: i + 1, sentiment: ["positive", "neutral", "negative"].includes(v.s) ? v.s : "neutral", why: String(v.why || "").slice(0, 160) };
  });
  const tracked = new Set(brandList(b).flatMap((x) => x.terms));
  const others = [...new Set((j.others || []).map((s) => String(s).trim()).filter((s) => s && s.length < 60 && !tracked.has(s.toLowerCase())))].slice(0, 15);
  const me = mentions.find((x) => x.key === "me");
  const facts = wantFacts ? (j.facts || []).filter((f) => f && f.claim).slice(0, 6).map((f) => ({ claim: String(f.claim).slice(0, 300), truth: String(f.truth || "").slice(0, 300), severity: ["high", "medium", "low"].includes(f.severity) ? f.severity : "medium" })) : [];
  // Recommended vs mentioned: a tracked brand counts as recommended when Haiku lists it in "recommends".
  const recs = [...new Set((j.recommends || []).map((s) => String(s).trim()).filter((s) => s && s.length < 80))].slice(0, 20);
  const recLow = recs.map((r) => r.toLowerCase());
  const termsBy = Object.fromEntries(brandList(b).map((x) => [x.key, x.terms]));
  // A recommendation counts for a brand only when the brand's name, domain or alias appears in it as whole words
  // ("Linear" is not "LinearB"; "Triple Whale" matches "Triple Whale Pro").
  const isName = (r, t) => new RegExp(`(^|[^a-z0-9])${reEsc(t)}(?![a-z0-9])`).test(r);
  const isRec = (x) => recLow.some((r) => (termsBy[x.key] || [String(x.name).toLowerCase()]).some((t) => isName(r, t)));
  const firstIs = (x) => recLow.length > 0 && (termsBy[x.key] || [String(x.name).toLowerCase()]).some((t) => isName(recLow[0], t));
  for (const x of mentions) { x.rec = readOk ? isRec(x) : null; x.top = readOk ? x.rec && firstIs(x) : null; }
  const meRec = readOk ? !!me && isRec(me) : null;
  const meTop = readOk ? !!meRec && firstIs(me) : null;
  const confused = j.confused && String(j.confused).trim().length > 3 && !/^(no|none|n\/a|empty)\b/i.test(String(j.confused).trim()) ? String(j.confused).slice(0, 200) : null;
  return { mentions, others, sentiment: me ? me.sentiment : null, facts, me: !!me, me_position: me ? me.position : null, recs: readOk ? recs : null, me_rec: meRec, me_top: meTop, confused, readOk };
}

// Kind of site a cited domain is. Drives the citations view and the outreach list.
const UGC = /(^|\.)(reddit\.com|quora\.com|youtube\.com|linkedin\.com|medium\.com|x\.com|twitter\.com|facebook\.com|tiktok\.com|substack\.com|news\.ycombinator\.com|stackoverflow\.com|instagram\.com)$/;
const REVIEW = /(^|\.)(g2\.com|capterra\.com|trustpilot\.com|trustradius\.com|getapp\.com|softwareadvice\.com|yelp\.com|gartner\.com|producthunt\.com|sourceforge\.net|clutch\.co|bbb\.org|tripadvisor\.com)$/;
const REF = /(^|\.)(wikipedia\.org|wikimedia\.org|britannica\.com|gov|edu)$/;
export function siteType(domain, b) {
  const d = cleanDomain(domain);
  if (domainHit(d, cleanDomain(b.domain))) return "you";
  if ((b.competitors || []).some((c) => c.domain && domainHit(d, cleanDomain(c.domain)))) return "competitor";
  if (UGC.test(d)) return "ugc";
  if (REVIEW.test(d)) return "review";
  if (REF.test(d) || /\.(gov|edu)$/.test(d)) return "reference";
  return "editorial";
}
