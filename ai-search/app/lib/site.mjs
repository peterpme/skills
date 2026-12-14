// Technical checks for AI crawlers. Own fetches, no credits.
//   robots    robots.txt rules for every AI bot on /, pricing, docs, blog
//   crawlers  the key pages fetched with each bot's user agent vs a browser (403 / challenge = blocked)
//   llms      /llms.txt and /llms-full.txt
//   nojs      words a crawler sees without running JavaScript, on the key pages + your cited pages
//   pricing   the pricing page: prices in the raw HTML, the prices in your facts
//   index     sitemap URLs: status, redirects, canonical, noindex, lastmod
//   cited     your URLs that AI answers cite: dead, redirected, noindex
//   fresh     changelog / docs / blog dates
// Requests come from Graphed Cloud, not from the bots' own IP ranges: a firewall rule that allows
// "verified bots" by IP can treat these fetches differently. Server logs (lib/logs.mjs) show the real bots.
import { pool, q } from "./db.mjs";
import { get, pageFacts, BROWSER_UA } from "./fetch.mjs";
import { lanes, call } from "./tools.mjs";
import { cleanDomain } from "./analyze.mjs";

export const BOTS = [
  { id: "GPTBot", owner: "OpenAI", use: "training", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.1; +https://openai.com/gptbot" },
  { id: "OAI-SearchBot", owner: "OpenAI", use: "search", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot" },
  { id: "ChatGPT-User", owner: "OpenAI", use: "live", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot" },
  { id: "ClaudeBot", owner: "Anthropic", use: "training", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)" },
  { id: "Claude-SearchBot", owner: "Anthropic", use: "search", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +https://www.anthropic.com)" },
  { id: "Claude-User", owner: "Anthropic", use: "live", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)" },
  { id: "PerplexityBot", owner: "Perplexity", use: "search", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)" },
  { id: "Perplexity-User", owner: "Perplexity", use: "live", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)" },
  { id: "Googlebot", owner: "Google", use: "search", ua: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" },
  { id: "Google-Extended", owner: "Google", use: "training", ua: null }, // robots.txt token only (Gemini training), no own fetcher
  { id: "bingbot", owner: "Microsoft", use: "search", ua: "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)" },
  { id: "Applebot", owner: "Apple", use: "search", ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)" },
  { id: "Applebot-Extended", owner: "Apple", use: "training", ua: null },
  { id: "meta-externalagent", owner: "Meta", use: "training", ua: "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)" },
  { id: "CCBot", owner: "Common Crawl", use: "training", ua: "CCBot/2.0 (https://commoncrawl.org/faq/)" },
  { id: "Amazonbot", owner: "Amazon", use: "search", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amazonbot/0.1; +https://developer.amazon.com/support/amazonbot)" },
  { id: "DuckAssistBot", owner: "DuckDuckGo", use: "live", ua: "DuckAssistBot/1.2; (+http://duckduckgo.com/duckassistbot.html)" },
];
// The bots a buyer's answer depends on: blocking them hides you from that engine.
const CRITICAL = new Set(["OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "Claude-User", "PerplexityBot", "Perplexity-User", "Googlebot", "bingbot"]);

// ---------- robots.txt ----------
export function parseRobots(txt) {
  const groups = [];
  let cur = null, lastWasAgent = false;
  const sitemaps = [];
  for (const raw of String(txt || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "sitemap") { if (v) sitemaps.push(v); continue; }
    if (k === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (k === "allow" || k === "disallow") cur.rules.push({ allow: k === "allow", path: v });
  }
  return { groups, sitemaps };
}
const ruleRe = (p) => new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));
export function robotsAllows(parsed, bot, path = "/") {
  const token = bot.toLowerCase();
  let group = parsed.groups.filter((g) => g.agents.some((a) => a !== "*" && token.includes(a)));
  // The most specific (longest) matching agent name wins; else "*".
  if (group.length) { const best = Math.max(...group.flatMap((g) => g.agents.filter((a) => token.includes(a)).map((a) => a.length))); group = group.filter((g) => g.agents.some((a) => a.length === best && token.includes(a))); }
  else group = parsed.groups.filter((g) => g.agents.includes("*"));
  const rules = group.flatMap((g) => g.rules).filter((r) => r.path !== "" || !r.allow);
  let hit = null;
  for (const r of rules) {
    if (r.path === "") continue; // "Disallow:" with no path allows everything
    if (ruleRe(r.path).test(path) && (!hit || r.path.length > hit.path.length || (r.path.length === hit.path.length && r.allow))) hit = r;
  }
  return { allowed: !hit || hit.allow, rule: hit ? `${hit.allow ? "Allow" : "Disallow"}: ${hit.path}` : null, group: group.length ? group[0].agents.join(", ") : "(none)" };
}

// A page a bot cannot read: refused, a challenge page, or much less text than a browser gets.
export function blockedBy(r, browser) {
  const body = String(r.body || "");
  if (r.status === 0) return `fetch failed: ${r.error || ""}`.trim();
  if ([401, 403, 406, 429, 451, 503].includes(r.status)) return `HTTP ${r.status}${r.headers && /cloudflare/i.test(r.headers.server || "") ? " from Cloudflare" : ""}`;
  if (r.headers && (r.headers["cf-mitigated"] === "challenge")) return "Cloudflare challenge";
  if (/<title>\s*(Just a moment|Attention Required|Access denied|Verifying you are human)/i.test(body) || /cf-chl-|challenge-platform|_cf_chl_opt/i.test(body)) return "bot challenge page";
  if (browser && browser.status === 200 && r.status === 200 && browser.body.length > 5000 && body.length < browser.body.length * 0.3) return `served ${Math.round((body.length / browser.body.length) * 100)}% of the browser page`;
  return null;
}

// Each <url> or <sitemap> element is read on its own, so an entry with no <lastmod> never takes the next one's.
export function sitemapUrls(xml) {
  const x = String(xml || "");
  const items = [];
  for (const m of x.matchAll(/<(url|sitemap)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const loc = (m[2].match(/<loc>\s*([^<\s]+)\s*<\/loc>/i) || [])[1];
    if (!loc) continue;
    const lastmod = (m[2].match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i) || [])[1] || null;
    items.push({ url: loc.replace(/&amp;/g, "&"), lastmod });
  }
  return { index: /<sitemapindex/i.test(x), items };
}

const KEY_PATHS = [["home", "/"], ["pricing", "/pricing"], ["docs", "/docs"], ["blog", "/blog"], ["changelog", "/changelog"], ["integrations", "/integrations"]];

// Plan limits as written on pricing pages: "5 seats", "10,000 contacts", "100 GB", "1k requests".
export const LIMIT_RE = /\b\d[\d,.]*\s*k?\s*(?:users?|seats?|projects?|credits?|contacts?|emails?|requests?|api calls?|calls?|gb|tb|workspaces?|sites?|domains?|agents?|runs?|minutes?|hours?|members?|brands?|prompts?|keywords?)\b/gi;
const normText = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9$%]+/g, " ").trim();
// Sentences a browser shows that the raw HTML does not have (they need JavaScript).
export function jsOnlySentences(raw, rendered) {
  const r = " " + normText(raw) + " ";
  return String(rendered || "").split(/(?<=[.!?])\s+|\n+/).map((x) => x.replace(/[#*_>`|]/g, " ").replace(/\s+/g, " ").trim())
    .filter((x) => x.split(" ").length >= 6 && !r.includes(" " + normText(x).slice(0, 60)));
}
const verMajor = (v) => Number(String(v || "").replace(/^[^\d]*/, "").split(".")[0]);

export async function siteCheck(b, input = {}, ctx = {}, progress = () => {}) {
  const domain = cleanDomain(b.domain);
  const origin = `https://${input.www === false ? domain : domain}`;
  const issues = [];
  // code: a stable id for the kind of problem (titles carry counts and change); the action plan keys on code + URL.
  const issue = (kind, severity, title, detail = "", url = "", code = "") => issues.push({ code: code || kind, kind, severity, title, detail: String(detail).slice(0, 600), url });
  const issueC = (code, ...a) => issue(a[0], a[1], a[2], a[3], a[4], code);
  const data = { origin, at: new Date().toISOString(), note: "Fetched from Graphed Cloud with each bot's user agent, not from the bot's own IP addresses." };

  // robots.txt
  progress("robots.txt");
  const rb = await get(`${origin}/robots.txt`, { ua: BROWSER_UA });
  const robotsTxt = rb.status === 200 && !/<html/i.test(rb.body) ? rb.body : "";
  const parsed = parseRobots(robotsTxt);
  data.robots = { status: rb.status, url: rb.url, size: robotsTxt.length, sitemaps: parsed.sitemaps, bots: [] };
  if (!robotsTxt) issueC("robots_missing", "robots", "notice", "No robots.txt", `GET /robots.txt answered ${rb.status}. Bots treat this as "allow everything".`, `${origin}/robots.txt`);
  const paths = ["/", "/pricing", "/docs/", "/blog/"];
  for (const bot of BOTS) {
    const per = paths.map((p) => ({ path: p, ...robotsAllows(parsed, bot.id, p) }));
    data.robots.bots.push({ bot: bot.id, owner: bot.owner, use: bot.use, paths: per });
    const blockedRoot = per.find((x) => x.path === "/" && !x.allowed);
    const blockedAny = per.filter((x) => !x.allowed);
    if (blockedRoot) issueC(`robots_block:${bot.id}`, "crawler", CRITICAL.has(bot.id) ? "high" : "low", `robots.txt blocks ${bot.id} (${bot.owner} ${bot.use})`, `${blockedRoot.rule} in the group for ${blockedRoot.group}.${CRITICAL.has(bot.id) ? " Answers in this engine cannot read or cite your site." : " This is a training crawler: blocking it is a choice, not an error."}`, `${origin}/robots.txt`);
    else if (blockedAny.length && CRITICAL.has(bot.id)) issueC(`robots_block_paths:${bot.id}`, "crawler", "medium", `robots.txt blocks ${bot.id} on ${blockedAny.map((x) => x.path).join(", ")}`, blockedAny.map((x) => x.rule).join("; "), `${origin}/robots.txt`);
  }

  // Key pages, then the same pages with each bot's user agent.
  progress("key pages");
  const keys = {};
  await lanes(KEY_PATHS, 3, async ([k, p]) => { keys[k] = await get(origin + p, { ua: BROWSER_UA }); });
  data.pages = {};
  for (const [k] of KEY_PATHS) {
    const r = keys[k];
    data.pages[k] = { url: r.url, status: r.status, hops: r.hops.length, ...(r.status === 200 ? (({ text, ...f }) => f)(pageFacts(r.body, r.url)) : {}) };
  }
  if (keys.home.status !== 200) issueC("home_status", "index", "high", `Homepage answers ${keys.home.status}`, keys.home.error || "", origin + "/");
  progress("bot user agents");
  data.crawlers = [];
  const targets = KEY_PATHS.filter(([k]) => keys[k].status === 200).map(([k]) => [k, keys[k].url]);
  const fetchers = BOTS.filter((x) => x.ua);
  await lanes(fetchers.flatMap((bot) => targets.map((t) => [bot, t])), 4, async ([bot, [k, url]]) => {
    const r = await get(url, { ua: bot.ua });
    const why = blockedBy(r, keys[k]);
    data.crawlers.push({ bot: bot.id, page: k, url, status: r.status, bytes: String(r.body || "").length, blocked: why });
  });
  data.crawlers.sort((x, y) => x.bot.localeCompare(y.bot) || x.page.localeCompare(y.page));
  const byBot = {};
  for (const c of data.crawlers) if (c.blocked) (byBot[c.bot] || (byBot[c.bot] = [])).push(c);
  for (const [bot, list] of Object.entries(byBot)) issueC(`bot_refused:${bot}`, "crawler", CRITICAL.has(bot) ? "high" : "low", `${bot} is refused at the server or CDN`, `${list.map((c) => `${c.page}: ${c.blocked}`).join("; ")}. Check your Cloudflare (or other CDN / WAF) bot rules: "Block AI bots", Bot Fight Mode, and custom rules that match this user agent.`, list[0].url);

  // llms.txt
  progress("llms.txt");
  data.llms = {};
  for (const f of ["llms.txt", "llms-full.txt"]) {
    const r = await get(`${origin}/${f}`, { ua: BROWSER_UA });
    const ok = r.status === 200 && !/<html/i.test(r.body.slice(0, 500));
    data.llms[f] = { status: r.status, ok, size: ok ? r.body.length : 0, links: ok ? (r.body.match(/\]\(https?:[^)]+\)/g) || []).length : 0 };
  }
  if (!data.llms["llms.txt"].ok) issueC("llms_missing", "docs", (b.devtool && b.devtool.docs_url) ? "medium" : "low", "No /llms.txt", "A short markdown index of your key pages (product, pricing, docs, comparisons). Coding agents and some assistants read it first.", `${origin}/llms.txt`);

  // Rendered vs raw: Serper's scraper runs JavaScript; the raw fetch does not. Text only the rendered page has is
  // text most AI crawlers never see. Opt-in (input.rendered = true): ≈ 0.1 credits a page, ≈ 0.7 a check. The rest
  // of the check is free.
  data.rendered = {};
  if (input.rendered === true) {
    progress("rendered pages");
    await lanes(KEY_PATHS.filter(([k]) => keys[k].status === 200), 3, async ([k]) => {
      const s = await call("serper:scrape", { url: keys[k].url }, { ctx, ttlDays: 1 }).catch(() => null);
      const rendered = String((s && (s.text || s.markdown)) || "");
      if (!rendered) return;
      const raw = pageFacts(keys[k].body, keys[k].url).text;
      const only = jsOnlySentences(raw, rendered);
      const rw = rendered.split(/\s+/).length;
      data.rendered[k] = { url: keys[k].url, renderedWords: rw, rawWords: raw.split(/\s+/).filter(Boolean).length, jsOnly: only.length, examples: only.slice(0, 6), text: rendered.slice(0, 20000) };
      if (only.length >= 3 && only.length * 12 > rw * 0.25) issueC(`js_only:${k}`, "nojs", k === "home" || k === "pricing" ? "high" : "medium", `${only.length} sentences on the ${k} page need JavaScript`, `A browser shows them; the raw HTML does not, so most AI crawlers miss them. For example: "${only.slice(0, 3).join('" · "')}"`, keys[k].url);
    });
  }
  // Raw HTML text plus what the browser shows: what is on the page at all.
  const textOf = (k) => [keys[k].status === 200 ? pageFacts(keys[k].body, keys[k].url).text : "", (data.rendered[k] && data.rendered[k].text) || ""].join(" ");

  // Plan limits on the pricing page: in the raw HTML, and the ones in your facts.
  if (keys.pricing.status === 200) {
    const rawP = pageFacts(keys.pricing.body, keys.pricing.url).text;
    const rawLimits = new Set((rawP.match(LIMIT_RE) || []).map(normText));
    const shown = [...new Set((textOf("pricing").match(LIMIT_RE) || []).map(normText))];
    const jsLimits = shown.filter((x) => !rawLimits.has(x));
    const factLimits = [...new Set((String(b.facts || "").match(LIMIT_RE) || []).map(normText))];
    const missingFacts = factLimits.filter((x) => !shown.includes(x) && !rawLimits.has(x));
    data.limits = { raw: [...rawLimits].slice(0, 40), jsOnly: jsLimits.slice(0, 40), facts: factLimits, missing: missingFacts };
    if (jsLimits.length) issueC("limits_js", "pricing", "high", `${jsLimits.length} plan limits on the pricing page load with JavaScript`, `${jsLimits.slice(0, 8).join(", ")}. Put them in the HTML (a plain table) so AI answers state them right.`, keys.pricing.url);
    if (!shown.length && !rawLimits.size) issueC("limits_none", "pricing", "low", "The pricing page states no plan limits", "Seats, contacts, credits, requests: buyers ask AI what each plan includes. Without numbers it guesses.", keys.pricing.url);
    if (missingFacts.length) issueC("limits_missing_facts", "pricing", "medium", `Limits in your facts are not on the pricing page: ${missingFacts.slice(0, 6).join(", ")}`, "Either the facts or the page is out of date.", keys.pricing.url);
  }

  // Integrations named in your facts that your site does not show.
  const intLines = String(b.facts || "").split("\n").filter((l) => /integrat|connects? (to|with)|works with/i.test(l));
  const intNames = [...new Set(intLines.flatMap((l) => l.replace(/^.*?(integrates? with|integrations?:?|connects? (to|with)|works with)/i, "").split(/,|\band\b|\//)).map((x) => x.replace(/[.()]/g, "").trim()).filter((x) => /^[A-Z0-9]/.test(x) && x.length > 1 && x.split(" ").length <= 3))].slice(0, 40);
  if (intNames.length) {
    const site = normText([textOf("integrations"), textOf("home"), textOf("pricing")].join(" "));
    const missing = intNames.filter((x) => !site.includes(normText(x)));
    data.integrations = { names: intNames, missing, page: keys.integrations.status === 200 ? keys.integrations.url : null };
    if (missing.length) issueC("integrations_missing", "pricing", missing.length > 3 ? "medium" : "low", `Integrations in your facts that your site does not list: ${missing.slice(0, 8).join(", ")}`, keys.integrations.status === 200 ? "Add them to the integrations page (in the HTML)." : "There is no /integrations page. A plain list page helps answers about \"does X work with Y\".", keys.integrations.status === 200 ? keys.integrations.url : origin + "/integrations");
  }

  // Docs and changelog against the latest release of your packages.
  const pkgs = ((b.devtool || {}).packages || []).filter((x) => x.latest);
  if (pkgs.length) {
    progress("docs vs releases");
    const docsUrl = (b.devtool || {}).docs_url;
    const docsRaw = docsUrl ? await get(docsUrl, { ua: BROWSER_UA }) : null;
    const llms = await get(`${origin}/llms.txt`, { ua: BROWSER_UA });
    const docsText = [docsRaw && docsRaw.status === 200 ? docsRaw.body : "", llms.status === 200 ? llms.body : ""].join("\n");
    const changelog = textOf("changelog");
    data.releases = [];
    for (const pk of pkgs) {
      const esc = pk.name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      const vers = [...docsText.matchAll(new RegExp(`${esc}(?:@|==|"\\s*:\\s*"[\\^~]?)(\\d+\\.\\d+[\\w.-]*)`, "g"))].map((m) => m[1]);
      const old = [...new Set(vers.filter((v) => verMajor(v) < verMajor(pk.latest)))];
      const inChangelog = !!changelog && changelog.includes(pk.latest);
      data.releases.push({ name: pk.name, latest: pk.latest, released: pk.released || null, docsVersions: [...new Set(vers)].slice(0, 10), oldInDocs: old, inChangelog });
      if (old.length) issueC(`docs_old_version:${pk.name}`, "docs", "high", `Docs show old ${pk.name} versions: ${old.slice(0, 4).join(", ")} (latest ${pk.latest})`, "Coding agents copy the version in the docs. Update the install lines and examples.", docsUrl || `${origin}/llms.txt`);
      if (keys.changelog.status === 200 && !inChangelog) issueC(`changelog_missing_release:${pk.name}`, "docs", "medium", `The changelog has no entry for ${pk.name} ${pk.latest}`, `Released ${pk.released ? String(pk.released).slice(0, 10) : "recently"}. Assistants read the changelog to say what is new.`, keys.changelog.url);
    }
  }
  for (const k of Object.keys(data.rendered)) delete data.rendered[k].text;

  // No-JS text on key pages
  for (const [k] of KEY_PATHS) {
    const p = data.pages[k];
    if (p.status !== 200) continue;
    if (p.spaShell) issueC(`spa_shell:${k}`, "nojs", k === "home" || k === "pricing" ? "high" : "medium", `${k} page is empty without JavaScript`, `A crawler that does not run JavaScript sees ${p.words} words. Render it on the server (SSR / static HTML).`, p.url);
    else if (p.words < 120 && k !== "changelog") issueC(`thin_nojs:${k}`, "nojs", "medium", `${k} page has ${p.words} words without JavaScript`, "Most AI crawlers do not run JavaScript; put the real text in the HTML.", p.url);
    if (p.robots && /noindex/.test(p.robots)) issueC(`noindex_key:${k}`, "index", "high", `${k} page is noindex`, `meta robots: ${p.robots}`, p.url);
  }

  // Pricing readable by crawlers
  if (keys.pricing.status === 200) {
    const f = pageFacts(keys.pricing.body, keys.pricing.url);
    const prices = [...new Set((f.text.match(/[$€£]\s?\d[\d,.]*(?:\s?\/\s?(?:month|mo|year|yr|user|seat)\b)?/gi) || []).map((x) => x.replace(/\s+/g, "")))].slice(0, 30);
    const factPrices = [...new Set((String(b.facts || "").match(/[$€£]\s?\d[\d,.]*/g) || []).map((x) => x.replace(/\s+/g, "")))];
    const missing = factPrices.filter((p) => !prices.some((x) => x.startsWith(p)));
    data.pricing = { url: keys.pricing.url, words: f.words, prices, factPrices, missing, contactOnly: !prices.length && /contact (sales|us)|talk to sales|book a (demo|call)/i.test(f.text) };
    if (!prices.length && !data.pricing.contactOnly) issueC("prices_missing", "pricing", "high", "No prices in the pricing page HTML", "Crawlers read the raw HTML. If prices load with JavaScript or sit in images, AI answers guess (and get it wrong).", keys.pricing.url);
    if (missing.length) issueC("prices_missing_facts", "pricing", "medium", `Prices in your facts are not on the pricing page: ${missing.join(", ")}`, "Either the facts are old or the page is. AI answers repeat what the page says.", keys.pricing.url);
    if (data.pricing.contactOnly) issueC("contact_only", "pricing", "low", "Pricing page says 'contact sales' only", "Assistants answer pricing questions from other sites when yours has no numbers. Publish a starting price or a range.", keys.pricing.url);
  } else issueC("pricing_page_missing", "pricing", "medium", `No /pricing page (HTTP ${keys.pricing.status})`, "Pricing questions ('how much does X cost') then get answered from review sites and old articles.", `${origin}/pricing`);

  // Sitemap crawl
  progress("sitemap");
  const smList = parsed.sitemaps.length ? parsed.sitemaps.slice(0, 5) : [`${origin}/sitemap.xml`];
  let items = [];
  for (const sm of smList) {
    const r = await get(sm, { ua: BROWSER_UA });
    if (r.status !== 200) continue;
    const s = sitemapUrls(r.body);
    if (s.index) {
      for (const child of s.items.slice(0, 8)) { const c = await get(child.url, { ua: BROWSER_UA }); if (c.status === 200) items.push(...sitemapUrls(c.body).items); if (items.length > 5000) break; }
    } else items.push(...s.items);
  }
  const seen = new Set();
  items = items.filter((x) => !seen.has(x.url) && seen.add(x.url));
  data.sitemap = { sources: smList, urls: items.length };
  if (!items.length) issueC("sitemap_missing", "index", "medium", "No XML sitemap found", `Tried ${smList.join(", ")}.`, smList[0]);
  const limit = Math.max(10, Math.min(Number(input.limit) || 150, 500));
  // Important pages first: pricing, docs, compare / vs / alternatives, then the rest.
  const rank = (u) => (/pricing/.test(u) ? 0 : /\/(docs|developers|api)\b/.test(u) ? 1 : /(vs|versus|alternative|compare|comparison)/.test(u) ? 2 : 3);
  const sample = items.slice().sort((x, y) => rank(x.url) - rank(y.url)).slice(0, limit);
  data.index = [];
  let n = 0;
  await lanes(sample, 4, async (it) => {
    const r = await get(it.url, { ua: BROWSER_UA });
    const f = r.status === 200 ? pageFacts(r.body, r.url) : null;
    let canon = null;
    if (f && f.canonical) { try { canon = new URL(f.canonical, r.url).href; } catch { canon = `invalid: ${String(f.canonical).slice(0, 200)}`; } }
    const row = { url: it.url, lastmod: it.lastmod, status: r.status, final: r.url !== it.url ? r.url : null, hops: r.hops.length, canonical: canon, noindex: !!(f && /noindex/.test(f.robots)) || /noindex/i.test(r.headers["x-robots-tag"] || ""), words: f ? f.words : null, spa: f ? f.spaShell : false, updated: f ? f.updated : null, title: f ? f.title : "" };
    data.index.push(row);
    progress(`sitemap pages ${++n} of ${sample.length}`);
  });
  const strip = (u) => String(u || "").replace(/[#?].*$/, "").replace(/\/$/, "");
  for (const r of data.index) {
    if (r.status >= 400 || r.status === 0) issueC("sitemap_dead", "dead_url", "high", `Sitemap URL answers ${r.status || "no response"}`, "Remove it from the sitemap or bring the page back.", r.url);
    else if (r.final) issueC("sitemap_redirect", "index", "low", `Sitemap URL redirects (${r.hops} hop${r.hops > 1 ? "s" : ""})`, `→ ${r.final}. List the final URL in the sitemap.`, r.url);
    if (r.noindex) issueC("sitemap_noindex", "index", "high", "Noindex page in the sitemap", "Search engines (and the AI answers built on them) drop it.", r.url);
    if (r.canonical && r.canonical.startsWith("invalid: ")) issueC("canonical_invalid", "index", "medium", "Canonical is not a valid URL", r.canonical.slice(9), r.url);
    else if (r.canonical && r.status === 200 && strip(r.canonical) !== strip(r.final || r.url)) {
      const bad = /localhost|127\.0\.0\.1|staging|\.vercel\.app|\.netlify\.app/.test(r.canonical);
      issueC((bad ? "canonical_dev" : "canonical_other"), "index", bad ? "high" : "low", bad ? "Canonical points to a dev / staging host" : "Canonical points to another URL", `canonical: ${r.canonical}`, r.url);
    }
    if (r.spa) issueC("sitemap_spa", "nojs", "medium", "Page is empty without JavaScript", `${r.words} words in the raw HTML.`, r.url);
  }

  // Your cited URLs: AI answers that link to dead pages send buyers nowhere.
  progress("cited URLs");
  const cited = await q(`SELECT s->>'url' AS url, count(*)::int AS answers FROM answers a, jsonb_array_elements(a.sources) s
    WHERE a.brand_id = $1 AND a.ok AND a.day > current_date - 90 AND (s->>'domain' = $2 OR s->>'domain' LIKE '%.' || $2) GROUP BY 1 ORDER BY 2 DESC LIMIT 120`, [b.id, domain]);
  data.cited = [];
  await lanes(cited, 4, async (c) => {
    const r = await get(c.url, { ua: BROWSER_UA });
    const f = r.status === 200 ? pageFacts(r.body, r.url) : null;
    const toHome = r.hops.length && /^https?:\/\/[^/]+\/?$/.test(r.url);
    data.cited.push({ url: c.url, answers: c.answers, status: r.status, final: r.url !== c.url ? r.url : null, noindex: !!(f && /noindex/.test(f.robots)), words: f ? f.words : null });
    if (r.status >= 400 || r.status === 0) issueC("cited_dead", "dead_url", "high", `AI cites a dead page (${r.status || "no response"}) in ${c.answers} answers`, "Bring it back or 301 it to the closest live page.", c.url);
    else if (toHome) issueC("cited_redirect_home", "dead_url", "medium", `AI cites a page that redirects to the homepage (${c.answers} answers)`, `→ ${r.url}. Redirect it to the closest matching page instead.`, c.url);
    else if (f && /noindex/.test(f.robots)) issueC("cited_noindex", "index", "medium", `AI cites a noindex page (${c.answers} answers)`, `meta robots: ${f.robots}`, c.url);
  });

  // Freshness: changelog, docs, blog.
  const ageDays = (d) => (d ? Math.round((Date.now() - new Date(d)) / 864e5) : null);
  const lastOf = (re) => items.filter((x) => re.test(x.url) && x.lastmod).map((x) => x.lastmod).sort().pop() || null;
  data.fresh = {
    changelog: data.pages.changelog.updated || lastOf(/changelog|release-notes|whats-new/i),
    docs: lastOf(/\/docs?\b|\/developers?\b|\/api\b/i) || data.pages.docs.updated,
    blog: lastOf(/\/blog\b/i) || data.pages.blog.updated,
    pricing: (data.pages.pricing && data.pages.pricing.updated) || lastOf(/pricing/i),
  };
  const ch = ageDays(data.fresh.changelog);
  if (keys.changelog.status === 200 && ch != null && ch > 60) issueC("changelog_old", "docs", "medium", `Changelog last updated ${ch} days ago`, "Assistants read changelogs to say what the product does now. Post every release.", keys.changelog.url);
  const dc = ageDays(data.fresh.docs);
  if (dc != null && dc > 365) issueC("docs_old", "docs", "medium", `Docs pages last changed ${dc} days ago (sitemap lastmod)`, "Old docs teach agents old setup steps.", data.pages.docs.url);
  const pr = ageDays(data.fresh.pricing);
  if (pr != null && pr > 365) issueC("pricing_old", "pricing", "low", `Pricing page last changed ${pr} days ago`, "Check the prices and plan limits are current.", data.pages.pricing.url);

  // A free check does not look at rendered pages, so it cannot say those problems are gone: keep the findings of
  // the last check that did (marked with its date) until a rendered check runs again.
  if (input.rendered !== true) {
    const prev = (await q(`SELECT at, issues FROM site_checks WHERE brand_id = $1 AND data->'rendered' <> '{}'::jsonb ORDER BY id DESC LIMIT 1`, [b.id]))[0];
    for (const i of (prev && prev.issues) || []) {
      if (!/^(js_only|limits_js)/.test(i.code || "")) continue;
      issues.push({ ...i, detail: `${i.detail} (Found by the rendered check on ${new Date(prev.at).toISOString().slice(0, 10)}; run a check with rendered pages to see if it is fixed.)`.slice(0, 600), carried: true });
    }
    if (prev) data.renderedFrom = prev.at;
  }
  const sev = { high: 0, medium: 1, low: 2, notice: 3 };
  issues.sort((x, y) => sev[x.severity] - sev[y.severity]);
  const row = (await pool.query("INSERT INTO site_checks (brand_id, job_id, data, issues) VALUES ($1,$2,$3,$4) RETURNING id", [b.id, ctx.jobId || null, JSON.stringify(data), JSON.stringify(issues)])).rows[0];
  return { checkId: row.id, issues: issues.length, high: issues.filter((i) => i.severity === "high").length, sitemapUrls: items.length, checked: data.index.length, cited: data.cited.length };
}
