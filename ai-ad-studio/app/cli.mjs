// Terminal access to AI Ad Studio. Runs next to the app in the cloud:
//   graphed exec --project <slug> --account <act_…> -- sh -c 'node cli.mjs <command>; sleep 4'
// Commands:
//   list                                     the latest ads (id, status, stage, credits, title)
//   show <id>                                one ad: brief, plan, layers, original image key, error
//   generate "<brief>" [--refs k1,k2] [--aspect 1:1|4:5|9:16] [--model nano-banana-2|nano-banana-pro]
//   split <uploads/key> [--model nano-banana-pro]   split an uploaded flat ad into layers (size = the ad's own)
//   retry <id>  |  delete <id>
//   credits                                  credits used, all ads
//   sql "<select …>"                         read-only query
// The web service's worker picks up a queued ad within 2 s. Upload images first with scripts/upload.mjs.
import { pool, q, one, migrate, readOnly } from "./lib/db.mjs";
import { IMAGE_MODELS, SIZES, CUTOUT_CREDITS } from "./lib/pipeline.mjs";

const [cmd, ...rest] = process.argv.slice(2);
const flags = {}, args = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith("--")) flags[rest[i].slice(2)] = rest[i + 1]?.startsWith("--") || rest[i + 1] === undefined ? true : rest[++i];
  else args.push(rest[i]);
}
const KEY = /^uploads\/[\w.-]+$/;
const out = (x) => console.log(typeof x === "string" ? x : JSON.stringify(x, null, 2));
const fail = (m) => { console.error(m); process.exitCode = 1; };
const cost = (model) => Math.round((IMAGE_MODELS[model].credits * 2 + CUTOUT_CREDITS + 1) * 10) / 10;

await migrate();
try {
  if (cmd === "list") {
    const rows = await q("SELECT id, status, stage, mode, aspect, round(credits::numeric,1) credits, title, updated_at FROM ads ORDER BY id DESC LIMIT 50");
    for (const r of rows) console.log(`${String(r.id).padStart(4)}  ${r.status.padEnd(7)} ${(r.stage || "").padEnd(22)} ${r.mode.padEnd(8)} ${r.aspect.padEnd(4)} ${String(r.credits).padStart(5)}  ${r.title}`);
    if (!rows.length) console.log("no ads yet");
  } else if (cmd === "show") {
    const a = await one("SELECT * FROM ads WHERE id=$1", [Number(args[0])]);
    if (!a) fail("no ad " + args[0]);
    else out({ id: a.id, title: a.title, mode: a.mode, status: a.status, stage: a.stage, error: a.error, aspect: a.aspect, model: a.model,
      credits: a.credits, prompt: a.prompt, refs: a.refs, source: a.source_key, original: a.original_key, plan: a.plan,
      layers: (a.doc?.layers || []).map((l) => ({ name: l.name, type: l.type, kind: l.kind, text: l.items?.map((i) => i.text).join(" / "), src: l.src })) });
  } else if (cmd === "generate") {
    const prompt = String(args[0] || "").trim();
    const refs = flags.refs ? String(flags.refs).split(",").map((s) => s.trim()).filter(Boolean) : [];
    const aspect = SIZES[flags.aspect] ? flags.aspect : "1:1";
    const model = IMAGE_MODELS[flags.model] ? flags.model : "nano-banana-2";
    if (!prompt && !refs.length) fail("give a brief or --refs");
    else if (refs.some((k) => !KEY.test(k))) fail("refs must be keys like uploads/abc.jpg (from scripts/upload.mjs)");
    else {
      const a = await one(`INSERT INTO ads (title, mode, prompt, refs, aspect, model, status, stage) VALUES ($1,'generate',$2,$3,$4,$5,'queued','Waiting') RETURNING id`,
        [prompt.slice(0, 60) || "New ad", prompt.slice(0, 2000), JSON.stringify(refs.slice(0, 6)), aspect, model]);
      console.log(`queued ad ${a.id} (${aspect}, ${model}, about ${cost(model)} credits). Watch: node cli.mjs show ${a.id}`);
    }
  } else if (cmd === "split") {
    const key = args[0];
    if (!KEY.test(key || "")) fail("usage: split <uploads/key>");
    else {
      const model = IMAGE_MODELS[flags.model] ? flags.model : "nano-banana-2";
      const a = await one(`INSERT INTO ads (title, mode, source_key, model, status, stage) VALUES ('Split ad','split',$1,$2,'queued','Waiting') RETURNING id`, [key, model]);
      console.log(`queued split ${a.id} (${model}, about ${cost(model)} credits). Watch: node cli.mjs show ${a.id}`);
    }
  } else if (cmd === "retry") {
    const r = await q("UPDATE ads SET status='queued', stage='Waiting', error=null WHERE id=$1 AND status='error' RETURNING id", [Number(args[0])]);
    console.log(r.length ? "queued again" : "only an ad with status error can be retried");
  } else if (cmd === "delete") {
    await q("DELETE FROM ads WHERE id=$1", [Number(args[0])]); console.log("deleted");
  } else if (cmd === "credits") {
    const [r] = await q("SELECT count(*)::int ads, round(coalesce(sum(credits),0)::numeric,1) credits FROM ads");
    console.log(`${r.ads} ads, ${r.credits} credits`);
  } else if (cmd === "sql") {
    // read-only transaction, one statement: a write inside a WITH or after a semicolon fails
    try { out(await readOnly(String(args[0] || ""))); } catch (e) { fail("read-only query failed: " + e.message); }
  } else {
    console.log("commands: list | show <id> | generate \"<brief>\" [--refs k1,k2] [--aspect 4:5] [--model nano-banana-pro] | split <key> [--model nano-banana-pro] | retry <id> | delete <id> | credits | sql \"<select>\"");
  }
} finally { await pool.end?.().catch(() => {}); }
