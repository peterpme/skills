// Terminal access. In the cloud:  graphed exec --project tam-map -- node cli.mjs <cmd> [--out debug/x.txt]
//   workspaces                         list workspaces
//   add <website> [--notes "…"]        new workspace (queues the ICP setup job)
//   segments <ws>                      segments with status, found and estimate
//   run <ws> <segment_id> test|all     build TAM from one segment
//   job <ws> enrich|signals|fit|rescore [--tiers A,B] [--limit 25] [--types hiring,news] [--budget 50]
//   top <ws> [n]                       ranked accounts
//   signals <ws> [n]                   newest signals
//   status <ws>                        jobs + credits
//   setup <ws> [--website url] [--reset] re-read the website, rewrite the ICP (reset = new questions + segments)
//   runall <ws> [--budget 200]         run every proposed / new segment in full
//   buyers <ws> [--tier A,B] [--ok]    decision makers CSV (prints it; use --out to save)
//   today <ws> [--limit 25] [--budget 40]  build today's outbound list (drafts only, sends nothing)
//   drafts <ws>                        today's list: why, contact, subject, body
//   offers <ws>                        offer tests: sends, leads, contacts per lead, verdict
//   daily <ws> on|off                  turn the daily refresh on or off (off for a new workspace)
//   key <name>                         make a read-only API key (shown once)
//   sql "<select …>"                   read-only query
// Locally (no DATABASE_URL) jobs run inline in this process.
import fs from "node:fs";
import path from "node:path";
import * as db from "./lib/db.mjs";
import * as runner from "./lib/runner.mjs";
import * as views from "./lib/views.mjs";
import { estimate } from "./lib/sources.mjs";
import * as outbound from "./lib/outbound.mjs";

const [cmd, a1, a2, a3] = process.argv.slice(2).filter((x, i, arr) => !x.startsWith("--") && !(arr[i - 1] || "").startsWith("--"));
const flag = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
const lines = [];
const log = (...x) => { const s = x.join(" "); lines.push(s); console.log(s); };
const ws = async (s) => { const w = await db.workspace(s); if (!w) throw new Error(`no workspace ${s}`); return w; };
const list = (s) => (s ? String(s).split(",").map((x) => x.trim()).filter(Boolean) : undefined);

async function queue(w, kind, payload) {
  const id = await runner.enqueue({ ws_id: w.id, kind, payload });
  log(`queued ${kind} job ${id}`);
  if (!process.env.DATABASE_URL) { await runner.runInline(id); const j = await db.one(`SELECT * FROM jobs WHERE id = ?`, id); log(`${j.status}: ${j.note || j.error || ""} (${Number(j.credits).toFixed(2)} credits)`); }
}

await db.open();
try {
  if (cmd === "workspaces") for (const w of await db.all(`SELECT w.slug, w.name, w.website, (SELECT COUNT(*) FROM accounts a WHERE a.ws_id = w.id) n FROM workspaces w ORDER BY id`)) log(`${w.slug}\t${w.n} accounts\t${w.website}`);
  else if (cmd === "add" && a1) {
    const crypto = await import("node:crypto");
    const slug = a1.replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[./]/)[0].toLowerCase();
    const id = await db.insert("workspaces", { slug, name: a1, website: a1.startsWith("http") ? a1 : `https://${a1}`, icp: { notes: flag("--notes") || "" },
      settings: { daily: false, dailyBudget: 200, refreshTiers: ["A", "B"], refreshDays: 7, halfLifeDays: 30, investors: [], champions: [], weights: {} }, inbound_token: crypto.randomBytes(18).toString("base64url") });
    await queue({ id }, "setup", { notes: flag("--notes") || "" });
    log(`workspace ${slug}`);
  } else if (cmd === "segments" && a1) {
    for (const s of await db.all(`SELECT * FROM segments WHERE ws_id = ? ORDER BY id`, (await ws(a1)).id)) { const e = estimate(s.source, s.inputs); log(`${s.id}\t${s.status}\t${s.source}\t${s.found} found\t~${e?.credits} cr for ${e?.rows}\t${s.name}`); }
  } else if (cmd === "run" && a1 && a2) await queue(await ws(a1), "segment", { segment_id: Number(a2), mode: a3 === "all" ? "all" : "test", budget: Number(flag("--budget")) || undefined });
  else if (cmd === "job" && a1 && a2) await queue(await ws(a1), a2, { tiers: list(flag("--tiers")), limit: Number(flag("--limit")) || undefined, types: list(flag("--types")), budget: Number(flag("--budget")) || undefined });
  else if (cmd === "top" && a1) { const { rows, total } = await views.listAccounts(await ws(a1), { limit: Number(a2) || 25 }); log(`${total} accounts`); for (const r of rows) log(`#${r.rank}\t${r.tier || "-"}\t${r.heat_label}\tfit ${r.fit}\theat ${r.heat}\t${r.name} (${r.domain})\t${r.top_signal?.signal_point || ""}`); }
  else if (cmd === "signals" && a1) for (const s of await views.listSignals(await ws(a1), { limit: Number(a2) || 30 })) log(`${String(s.occurred_at).slice(0, 10)}\t${s.type}\t${s.name}\t${s.point}`);
  else if (cmd === "status" && a1) { const w = await ws(a1); log(`credits: ${(await db.spent(`ws_id = ?`, w.id)).toFixed(2)}`); for (const j of await db.all(`SELECT * FROM jobs WHERE ws_id = ? ORDER BY id DESC LIMIT 10`, w.id)) log(`${j.id}\t${j.kind}\t${j.status}\t${Number(j.credits).toFixed(2)} cr\t${j.note || j.error || ""}`); }
  else if (cmd === "setup" && a1) { const w = await ws(a1); if (flag("--website")) await db.update("workspaces", w.id, { website: flag("--website") }); await queue(w, "setup", { notes: flag("--notes") || w.icp?.notes || "", reset: process.argv.includes("--reset") }); }
  else if (cmd === "runall" && a1) { const w = await ws(a1); for (const s of await db.all(`SELECT * FROM segments WHERE ws_id = ? AND status IN ('proposed','new','tested') ORDER BY id`, w.id)) { const e = estimate(s.source, s.inputs); await queue(w, "segment", { segment_id: s.id, mode: "all", budget: Number(flag("--budget")) || Math.ceil((e?.credits || 0) * 1.3) + 20 }); } }
  else if (cmd === "buyers" && a1) log(await views.buyersCsv(await ws(a1), { tier: flag("--tier"), ok: process.argv.includes("--ok") }));
  else if (cmd === "today" && a1) await queue(await ws(a1), "today", { limit: Number(flag("--limit")) || undefined, budget: Number(flag("--budget")) || 40, day: outbound.todayLocal() });
  else if (cmd === "drafts" && a1) {
    const { stats, drafts } = await outbound.todayView(await ws(a1));
    log(`market ${stats.market} · cap ${stats.cap}/30d · touched ${stats.touched30} · open ${stats.open} · left ${stats.left} · ready ${stats.ready} · cooling ${stats.cooling}`);
    for (const d of drafts) log(`\n#${d.pos} ${d.status} · ${d.motion} · ${d.tier} ${d.heat_label} · ${d.name} (${d.domain})\n  why: ${d.why}\n  to: ${d.contact_name || "-"}, ${d.contact_title || ""} <${d.contact_email || "no email"}> ${d.email_status || ""}\n  subject: ${d.subject}\n  ${String(d.body || "").replace(/\n/g, "\n  ")}${d.intro ? `\n  intro: ${d.intro}` : ""}`);
  }
  else if (cmd === "offers" && a1) for (const o of await outbound.offersWithStats(await ws(a1))) log(`${o.id}\t${o.status}\t${o.sends} sends\t${o.leads} leads\tCPL ${o.cpl ?? "-"}\t${o.verdict}${o.kill ? " · KILL" : ""}\t${o.name}`);
  else if (cmd === "daily" && a1 && ["on", "off"].includes(a2)) { const w = await ws(a1); await db.update("workspaces", w.id, { settings: { ...(w.settings || {}), daily: a2 === "on" } }); log(`daily refresh ${a2} for ${w.slug} (budget ${w.settings?.dailyBudget ?? 200} credits a day)`); }
  else if (cmd === "key" && a1) log(await db.createKey(a1));
  else if (cmd === "sql" && a1) { if (!/^\s*(select|with)\b/i.test(a1)) throw new Error("read-only: SELECT / WITH only"); for (const r of await db.all(a1)) log(JSON.stringify(r)); }
  else log(fs.readFileSync(new URL(import.meta.url)).toString().split("\n").filter((l) => l.startsWith("//")).join("\n"));
} catch (e) { log(`error: ${e.message}`); process.exitCode = 1; }
finally {
  // graphed exec output often drops: --out writes to project storage when available, else a local file.
  const out = flag("--out");
  if (out) {
    try { const { Graphed } = await import("@graphed-inc/sdk"); await new Graphed().storage.put(out, lines.join("\n")); console.log(`wrote storage ${out}`); }
    catch { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, lines.join("\n")); }
  }
  await db.close();
}
