// Cloud smoke test (real Graphed Tools, ≈ 40 credits):
//   graphed exec --project <slug> -- sh -c 'node smoke.mjs https://www.acme.com; sleep 5'
// Makes (or reuses) workspace "smoke-test" for that website, runs setup, tests one semantic segment (25),
// then enriches and checks signals on the top 10. Exit code = result. Leaves the data in place to look at in
// the UI (delete the workspace's rows with SQL if you do not want it).
import * as db from "./lib/db.mjs";
import * as runner from "./lib/runner.mjs";
import * as views from "./lib/views.mjs";
import crypto from "node:crypto";

const site = process.argv[2];
if (!/^https?:\/\//.test(site || "")) { console.error("usage: node smoke.mjs <https://website>"); process.exit(2); }
const slug = "smoke-test";
const fail = (m) => { console.error(`SMOKE FAIL: ${m}`); process.exitCode = 1; };
await db.open();
const run = async (ws, kind, payload) => {
  const id = await runner.enqueue({ ws_id: ws.id, kind, payload });
  await runner.runInline(id); // claims it if the web worker has not
  const j = await runner.waitJob(id, { onNote: (n) => console.log(`  ${kind}: ${n}`), timeoutMs: 20 * 60_000 });
  console.log(`${kind}: ${j.status} ${j.note || j.error || ""} (${Number(j.credits).toFixed(2)} cr)`);
  if (j.status !== "done") fail(`${kind} ${j.status}: ${j.error}`);
  return j;
};
try {
  let ws = await db.workspace(slug);
  if (!ws) {
    const id = await db.insert("workspaces", { slug, name: "Smoke test", website: site, icp: { notes: "" },
      settings: { daily: false, dailyBudget: 200, refreshTiers: ["A", "B"], refreshDays: 7, halfLifeDays: 30, investors: [], champions: [], weights: {} }, inbound_token: crypto.randomBytes(18).toString("base64url") });
    ws = await db.workspace(id);
  }
  if (!ws.icp?.business) { await run(ws, "setup", {}); ws = await db.workspace(ws.id); }
  console.log("ICP:", ws.icp.business, "|", (ws.icp.industries || []).join(", "));
  const seg = await db.one(`SELECT * FROM segments WHERE ws_id = ? AND source = 'semantic' ORDER BY id LIMIT 1`, ws.id);
  if (!seg) fail("setup proposed no semantic segment");
  else if (seg.status === "proposed" || seg.status === "new") await run(ws, "segment", { segment_id: seg.id, mode: "test", budget: 30 });
  const n = await db.count(`SELECT COUNT(*)::int AS n FROM accounts WHERE ws_id = ?`, ws.id);
  if (n < 5) fail(`only ${n} accounts after the segment test`);
  await run(ws, "enrich", { limit: 10, budget: 15 });
  await run(ws, "signals", { limit: 10, budget: 30, types: ["hiring", "news", "custom", "buyers", "feeds"] });
  const o = await views.overview(ws);
  console.log(`accounts ${o.total} · on map ${o.bubbles.reduce((s, b) => s + b.n, 0)} · signals ${o.timeline.reduce((s, x) => s + x.n, 0)} · credits ${o.credits.toFixed(2)}`);
  const top = (await views.listAccounts(ws, { limit: 10 })).rows;
  for (const r of top) console.log(`#${r.rank} ${r.tier} ${r.heat_label} fit ${r.fit} heat ${r.heat} ${r.name} (${r.domain}) ${r.city || ""} ${r.state || ""} · ${r.top_signal?.signal_point || ""}`);
  const enriched = await db.count(`SELECT COUNT(*)::int AS n FROM accounts WHERE ws_id = ? AND enriched_at IS NOT NULL AND company->>'industry' IS NOT NULL`, ws.id);
  if (!enriched) fail("no account got enriched firmographics");
  if (!o.bubbles.length) fail("nothing on the US map");
} catch (e) { fail(e.stack || e.message); }
await db.close();
console.log(process.exitCode ? "SMOKE FAILED" : "SMOKE OK");
process.exit(process.exitCode || 0);
