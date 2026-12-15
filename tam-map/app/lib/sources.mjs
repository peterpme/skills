// TAM sources. A segment = one source + its inputs. Each fetch returns
//   { items: [{ domain, name, apollo_id?, company: {...} }], credits }
// Rates are from `graphed tools catalog` (1 credit = 1¢).
import { tool, chatJson, FAST } from "./tools.mjs";

export const list = (s) => (Array.isArray(s) ? s : String(s ?? "").split(/[,;\n]/)).map((x) => String(x).trim()).filter(Boolean);
export function domainOf(url) {
  const s = String(url || "").trim().toLowerCase();
  if (!s) return "";
  try { return new URL(/^https?:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, ""); } catch { return ""; }
}
const num = (v, d) => (Number.isFinite(Number(v)) && String(v).trim() !== "" ? Number(v) : d);
const growth = (v) => (typeof v === "number" ? Math.round(v * 1000) / 10 : undefined); // 0.12 → 12 (%)

export function fromApollo(o, extra = {}) {
  const domain = domainOf(o.primary_domain || o.primaryDomain || o.domain || o.website_url || o.websiteUrl);
  return {
    domain,
    name: o.name,
    apollo_id: o.organization_id || o.id || null,
    company: {
      website: o.website_url || o.websiteUrl, linkedin: o.linkedin_url, logo: o.logo_url, phone: o.phone || o.primary_phone?.number,
      founded: o.founded_year, revenue: o.organization_revenue || o.annual_revenue, revenue_printed: o.organization_revenue_printed || o.annual_revenue_printed,
      city: o.organization_city || o.city, state: o.organization_state || o.state, country: o.organization_country || o.country,
      employees: o.estimated_num_employees, industry: o.industry, industries: o.industries, keywords: (o.keywords || []).slice(0, 25),
      description: o.short_description ? String(o.short_description).slice(0, 1200) : undefined,
      growth6: growth(o.organization_headcount_six_month_growth), growth12: growth(o.organization_headcount_twelve_month_growth),
      growth24: growth(o.organization_headcount_twenty_four_month_growth), naics: o.naics_codes,
      ...extra,
    },
  };
}

// "190 Abbott Dr, Wheeling, Illinois 60090, US" → "Illinois"
export function stateFromAddress(addr) {
  const parts = String(addr || "").split(",").map((x) => x.trim());
  if (parts.length < 3) return undefined;
  return parts[parts.length - 2].replace(/\s*\d{5}(-\d{4})?$/, "").trim() || undefined;
}

export function fromExaOrg(r) {
  const p = r.entities?.[0]?.properties || {};
  const hq = p.headquarters || {};
  const hist = p.webTraffic?.history || [];
  const first = hist.length >= 4 ? hist[hist.length - 4]?.value : hist[0]?.value;
  const last = hist[hist.length - 1]?.value;
  const fin = p.financials || {};
  return {
    domain: domainOf(r.url),
    name: p.name || r.title,
    company: {
      website: r.url, logo: r.image, founded: p.foundedYear, employees: p.workforce?.total,
      description: p.description ? String(p.description).slice(0, 1200) : undefined,
      city: hq.city, state: stateFromAddress(hq.address), country: hq.country,
      visits: p.webTraffic?.visitsMonthly, traffic3m: first && last ? Math.round(((last - first) / first) * 100) : undefined,
      total_funding: fin.fundingTotal || fin.totalFunding || undefined, revenue: fin.revenueAnnual || undefined,
    },
  };
}

export const SOURCES = [
  {
    id: "apollo", name: "Firmographic search (Apollo)", tool: "apollo:organizations.search", rate: 0.92, unit: "company",
    desc: "Companies by keyword tags, headcount and HQ location from Apollo's company database. Comes with revenue, founded year and 6/12/24-month headcount growth.",
    inputs: [
      { key: "keywords", label: "Keyword tags (any of, comma separated)", default: "ecommerce, dtc" },
      { key: "employees", label: "Headcount ranges (min,max; separate with ;)", default: "11,50; 51,200" },
      { key: "locations", label: "HQ locations (comma separated)", default: "United States" },
      { key: "max", label: "Max companies", default: "100" },
    ],
    async fetch(i, { limit, key }) {
      const max = Math.min(limit || num(i.max, 100), 5000);
      const ranges = String(i.employees || "").split(";").map((x) => x.trim().replace(/\s/g, "")).filter((x) => /^\d+,\d+$/.test(x));
      const items = [];
      let credits = 0, page = 1, total = null;
      while (items.length < max) {
        const perPage = Math.min(100, max - items.length);
        const r = await tool(this.tool, {
          keywords: list(i.keywords), employeeRanges: ranges, locations: list(i.locations), page, perPage,
        }, `${key}-p${page}`);
        const orgs = r.organizations || r.accounts || [];
        total ??= r.pagination?.total_entries ?? null;
        credits += orgs.length * this.rate;
        for (const o of orgs) {
          const it = fromApollo(o, { employees_range: ranges.length === 1 ? ranges[0].replace(",", "–") : undefined });
          if (it.domain) items.push(it);
        }
        if (orgs.length < perPage || page >= (r.pagination?.total_pages || 1)) break;
        page++;
      }
      return { items: items.slice(0, max), credits, total };
    },
  },
  {
    id: "semantic", name: "AI semantic search (Exa)", tool: "exa:organizations.search", rate: 0.0805, unit: "company",
    desc: "Plain-English segments: \"B2B companies manufacturing fasteners\", \"Shopify brands selling supplements\", \"companies hiring RAG engineers\". Comes with headcount, HQ and monthly web traffic trend.",
    inputs: [
      { key: "query", label: "Describe the companies (one search per line)", default: "US direct-to-consumer skincare brands with 10-200 employees" },
      { key: "max", label: "Max companies per search (≤100)", default: "50" },
    ],
    async fetch(i, { limit, key }) {
      const per = Math.min(limit || num(i.max, 50), 100);
      const seen = new Map();
      let credits = 0, n = 0;
      for (const q of String(i.query || "").split("\n").map((x) => x.trim()).filter(Boolean)) {
        const r = await tool(this.tool, { query: q, numResults: per }, `${key}-${n++}`);
        const rows = r.results || [];
        credits += Math.max(1, Math.ceil(rows.length / 10)) * 0.805;
        for (const x of rows) {
          const it = fromExaOrg(x);
          if (it.domain && !seen.has(it.domain)) seen.set(it.domain, it);
        }
      }
      return { items: [...seen.values()], credits };
    },
  },
  {
    id: "lookalike", name: "Lookalikes of your customers", tool: "exa:organizations.search", rate: 0.0805, unit: "company",
    desc: "Give 3-20 of your best customers. An LLM reads what they have in common and writes semantic searches for companies like them.",
    inputs: [
      { key: "customers", label: "Customer domains (comma separated)", default: "" },
      { key: "searches", label: "Searches to write", default: "4" },
      { key: "max", label: "Max companies per search (≤100)", default: "40" },
    ],
    async fetch(i, ctx) {
      const customers = list(i.customers).map(domainOf).filter(Boolean);
      if (!customers.length) throw new Error("Add customer domains first.");
      let credits = 0;
      // Read each customer's company page through Exa (cheap), then ask for searches.
      const about = [];
      let n = 0;
      for (const d of customers.slice(0, 20)) {
        try {
          const r = await tool(this.tool, { query: d, numResults: 1 }, `${ctx.key}-c${n++}`);
          credits += 0.805;
          const it = r.results?.[0] && fromExaOrg(r.results[0]);
          about.push(`${d}: ${it?.company?.description || it?.name || ""}`.slice(0, 500));
        } catch { about.push(d); }
      }
      const chat = ctx.chat || chatJson;
      const { data, credits: c } = await chat({
        model: FAST, system: "You write company searches for a B2B prospect database (Exa). Each search describes a type of company in one sentence: industry, business model, size, region.",
        prompt: `These are our best customers:\n${about.join("\n")}\n\nWrite ${num(i.searches, 4)} different searches that find NEW companies like them (not these ones). Return {"searches":["…"]}.`,
      });
      credits += c;
      const exclude = new Set(customers);
      const r = await sourceById.semantic.fetch({ query: (data.searches || []).join("\n"), max: i.max }, ctx);
      return { items: r.items.filter((x) => !exclude.has(x.domain)), credits: credits + r.credits, searches: data.searches };
    },
  },
  {
    id: "domains", name: "Import domains (customers, CRM, email history)", tool: null, rate: 0, unit: "domain",
    desc: "Paste domains you already know: current customers, open deals, accounts in your inbox. Free to add; run Enrich to fill them in.",
    inputs: [
      { key: "domains", label: "Domains (comma or one per line)", default: "" },
      { key: "status", label: "Status (NEW, PROSPECTING, ENGAGED, CUSTOMER)", default: "NEW" },
    ],
    async fetch(i) {
      const st = String(i.status || "NEW").toUpperCase();
      const items = [...new Set(list(i.domains).map(domainOf).filter(Boolean))].map((d) => ({ domain: d, name: d, status: st, company: {} }));
      return { items, credits: 0 };
    },
  },
];
export const sourceById = Object.fromEntries(SOURCES.map((s) => [s.id, s]));
export const publicSources = () => SOURCES.map(({ fetch, ...s }) => s);

export function estimate(source, inputs) {
  const s = sourceById[source];
  if (!s) return null;
  if (source === "domains") return { rows: list(inputs?.domains).length, credits: 0 };
  if (source === "semantic") {
    const qs = String(inputs?.query || "").split("\n").filter((x) => x.trim()).length || 1;
    const per = Math.min(num(inputs?.max, 50), 100);
    return { rows: qs * per, credits: +(qs * Math.ceil(per / 10) * 0.805).toFixed(1) };
  }
  if (source === "lookalike") {
    const n = num(inputs?.searches, 4), per = Math.min(num(inputs?.max, 40), 100), c = list(inputs?.customers).length;
    return { rows: n * per, credits: +(c * 0.805 + n * Math.ceil(per / 10) * 0.805 + 0.5).toFixed(1) };
  }
  const max = num(inputs?.max, 100);
  return { rows: max, credits: +(max * s.rate).toFixed(1) };
}
