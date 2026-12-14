// Setup: website → ICP + signal settings + proposed TAM segments (one Sonnet call, ~3 credits).
import * as db from "./db.mjs";
import { tool, chatJson, BEST } from "./tools.mjs";

// reset: replace the saved hiring roles, tools, custom questions and drop untouched proposed segments.
export async function buildIcp(ws, { notes = "", reset = false, job_id, chat = chatJson } = {}) {
  let site = "";
  if (ws.website) {
    try {
      const r = await tool("exa:contents", { urls: [ws.website], text: { maxCharacters: 12000 }, livecrawl: "always", subpages: 3, subpageTarget: ["pricing", "customers", "about"] }, `icp-${ws.id}-${ws.website}-${new Date().toISOString().slice(0, 10)}`);
      site = (r.results || []).map((x) => `# ${x.url}\n${x.text || ""}`).join("\n\n").slice(0, 24000);
      await db.spend({ ws_id: ws.id, job_id, what: "website read", credits: 0.115 * Math.max(1, (r.results || []).length) });
    } catch (e) { site = `(could not read the site: ${e.message})`; }
  }
  const { data, credits } = await chat({
    model: BEST, maxTokens: 4000, temperature: 0.2,
    system: "You are a B2B go-to-market strategist. You define a precise ideal customer profile (ICP) and the buying signals that show a company is ready to buy.",
    prompt: `Company: ${ws.name || ""} ${ws.website || ""}
Notes from the user: ${notes || ws.icp?.notes || "(none)"}

Website:
${site || "(no website)"}

Return ONE JSON object:
{"business":"what the seller does, 1 sentence","offer":"the main offer","summary":"the ideal customer in 2 sentences",
 "buyers":["job titles that buy, 3-6, no commas inside a title"],
 "industries":["lowercase industry words that appear in company data, 3-8"],"keywords":["lowercase keyword tags, 4-10"],
 "exclude":["lowercase words that mean a bad fit, 0-6"],
 "employeesMin":<int>,"employeesMax":<int>,"revenueMin":<int USD or 0>,"revenueMax":<int USD or 0>,"countries":["United States"],
 "hiringRoles":["job titles whose open roles show the pain this seller solves, 3-6"],
 "techWatch":["tools a good-fit buyer uses, or competitors, 3-8"],
 "custom":[{"id":"short_snake","label":"short label","question":"a yes/no question about a company that shows fit or timing","weight":25}],
 "segments":[{"name":"segment name","source":"semantic","query":"one-sentence company search"},{"name":"…","source":"apollo","keywords":"tag, tag","employees":"11,50; 51,200","locations":"United States"}]}
Give 2-3 custom questions and 3-5 segments (mix semantic and apollo).
Custom questions must be narrow and checkable on the web for one company, and true for under 30% of companies (e.g. "Is the company hiring a marketing analyst?", "Does the company run ads on Meta?"). Never vague ones like "Is the company growing?". Default weight 15.`,
  });
  await db.spend({ ws_id: ws.id, job_id, what: "ICP (LLM)", credits });
  const icp = {
    notes: notes || ws.icp?.notes || "", business: data.business, offer: data.offer, summary: data.summary,
    buyers: data.buyers || [], industries: data.industries || [], keywords: data.keywords || [], exclude: data.exclude || [],
    employeesMin: data.employeesMin || 0, employeesMax: data.employeesMax || 0, revenueMin: data.revenueMin || 0, revenueMax: data.revenueMax || 0,
    countries: data.countries || ["United States"], states: [],
  };
  const s = reset ? { ...(ws.settings || {}), hiringRoles: [], techWatch: [], custom: [] } : ws.settings || {};
  if (reset) await db.run(`DELETE FROM segments WHERE ws_id = ? AND status = 'proposed' AND found = 0`, ws.id);
  const settings = {
    ...s,
    hiringRoles: s.hiringRoles?.length ? s.hiringRoles : data.hiringRoles || [],
    techWatch: s.techWatch?.length ? s.techWatch : data.techWatch || [],
    custom: s.custom?.length ? s.custom : (data.custom || []).slice(0, 4).map((c, i) => ({ id: String(c.id || `q${i + 1}`).replace(/\W/g, "_"), label: c.label, question: c.question, weight: Number(c.weight) || 15 })),
  };
  await db.update("workspaces", ws.id, { icp, settings });
  for (const g of data.segments || []) {
    const inputs = g.source === "apollo"
      ? { keywords: g.keywords || "", employees: g.employees || "11,50; 51,200", locations: g.locations || "United States", max: "100" }
      : { query: g.query || g.name, max: "50" };
    await db.insert("segments", { ws_id: ws.id, name: g.name, source: g.source === "apollo" ? "apollo" : "semantic", inputs, status: "proposed" });
  }
  return icp;
}
