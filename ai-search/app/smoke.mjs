// Read-only smoke test, run inside the deployed image:
//   graphed exec --project ai-search --account <act> -- node smoke.mjs
// Starts a second copy of the server with the worker off, calls the read endpoints, writes nothing.
import { spawn } from "node:child_process";

const PORT = 3990 + Math.floor(Math.random() * 9);
const base = `http://127.0.0.1:${PORT}`;
const child = spawn(process.execPath, ["server.mjs"], { env: { ...process.env, PORT: String(PORT), NO_WORKER: "1" }, stdio: ["ignore", "pipe", "pipe"] });
child.stderr.on("data", (d) => process.stderr.write(d));
let fails = 0;
const check = async (name, fn) => { try { const note = await fn(); console.log(`ok   ${name}${note ? `  ${note}` : ""}`); } catch (e) { fails++; console.log(`FAIL ${name}: ${e.message}`); } };
const get = async (path) => { const r = await fetch(base + path); if (!r.ok) throw new Error(`${path} → ${r.status} ${await r.text()}`); return r.headers.get("content-type")?.includes("json") ? r.json() : r.text(); };
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base + "/health")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  await check("health", async () => (await get("/health")).ok || Promise.reject(new Error("not ok")));
  await check("ui", async () => { const h = await get("/"); if (!h.includes("<title>AI Search</title>")) throw new Error("page"); });
  await check("meta", async () => `${(await get("/api/meta")).engines.length} engines`);
  await check("site snippet", async () => { const t = await get("/t.js"); if (!/aiv/.test(t)) throw new Error("no snippet"); });
  await check("conversions refuse an unknown token", async () => { const r = await fetch(base + "/ingest/conv/trk_" + "0".repeat(48), { method: "POST", body: "{}" }); if (r.status !== 401) throw new Error(`status ${r.status}`); });
  await check("log drain refuses an unknown token", async () => { const r = await fetch(base + "/ingest/ing_" + "0".repeat(48), { method: "POST", body: "x" }); if (r.status !== 401) throw new Error(`status ${r.status}`); });
  await check("mcp refuses without a token", async () => { const r = await fetch(base + "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }); if (r.status !== 401) throw new Error(`status ${r.status}`); });
  await check("agent tokens", async () => `${(await get("/api/tokens")).tools.length} MCP tools`);
  const brands = await get("/api/brands");
  await check("brands", async () => `${brands.length} brands`);
  await check("jobs", async () => `${(await get("/api/jobs")).length} recent jobs`);
  await check("credits", async () => `${(await get("/api/credits")).d30.toFixed(2)} credits in 30 days`);
  await check("warehouse sources", async () => { const s = await get("/api/warehouse/sources"); return `${s.gsc.length} Search Console sites, ${s.ga4.length} GA4 properties`; });
  for (const b of brands.slice(0, 3)) {
    await check(`estimate ${b.domain}`, async () => { const e = await get(`/api/brands/${b.id}/estimate`); return `${e.prompts} prompts ≈ ${e.credits} credits a run, schedule ${e.schedule}, limit ${e.daily_cap ?? "none"}`; });
    await check(`overview ${b.domain}`, async () => { const o = await get(`/api/brands/${b.id}/overview?days=7`); return `${o.kpis.answers} answers, visibility ${o.kpis.visibility}%`; });
    await check(`prompts ${b.domain}`, async () => `${(await get(`/api/brands/${b.id}/prompts`)).length} prompts`);
    await check(`citations ${b.domain}`, async () => `${(await get(`/api/brands/${b.id}/citations`)).domains.length} domains`);
    await check(`sentiment ${b.domain}`, async () => `${(await get(`/api/brands/${b.id}/sentiment`)).mentions} mentions`);
    await check(`opportunities ${b.domain}`, async () => `${(await get(`/api/brands/${b.id}/opportunities`)).opportunities.length} gaps`);
    for (const pth of ["tasks", "site", "bots", "profiles", "outreach", "agent", "dimensions", "open", "apivsapp", "changes", "code", "conversions", "alerts"]) await check(`${pth} ${b.domain}`, async () => { const x = await get(`/api/brands/${b.id}/${pth}`); return Array.isArray(x) ? `${x.length} rows` : Object.keys(x).slice(0, 4).join(", "); });
    await check(`traffic ${b.domain}`, async () => { const t = await get(`/api/brands/${b.id}/traffic?days=28`); return `GA4 ${t.ga4.connected ? t.ga4.totals.sessions + " AI sessions" : "off"}, GSC ${t.gsc.connected ? t.gsc.questions.length + " questions" : "off"}`; });
  }
} finally { child.kill(); }
console.log(fails ? `SMOKE ${fails} FAILED` : "SMOKE ALL PASS");
process.exit(fails ? 1 : 0);
