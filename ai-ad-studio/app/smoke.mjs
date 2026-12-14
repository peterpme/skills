// Cloud check after a deploy. Free: no Graphed Tools run, no LLM call.
//   graphed exec --project <slug> --account <act_…> -- sh -c 'node smoke.mjs; sleep 4'
// Checks: Postgres + migration, project storage write / read / signed URL / delete, sharp, the Graphed SDK token.
import sharp from "sharp";
import { pool, q, migrate } from "./lib/db.mjs";
import * as store from "./lib/storage.mjs";
import { graphed, KEY_SCOPE } from "./lib/tools.mjs";

let bad = 0;
const check = async (name, fn) => {
  try { const r = await fn(); console.log(`ok   ${name}${r ? `  ${r}` : ""}`); }
  catch (e) { bad++; console.log(`FAIL ${name}  ${String(e.message || e).slice(0, 300)}`); }
};

await check("postgres + migration", async () => { await migrate(); const [r] = await q("SELECT count(*)::int n FROM ads"); return `${r.n} ads`; });
await check("storage is the cloud bucket", async () => { if (!store.isCloud) throw new Error("GRAPHED_STORAGE_* not set"); return `key scope ${KEY_SCOPE}`; });
await check("storage write / read / signed URL / delete", async () => {
  const key = `uploads/smoke-${Date.now()}.png`;
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#ff7700" } }).png().toBuffer();
  await store.putBuffer(key, png);
  const back = await store.getBuffer(key);
  if (!back.equals(png)) throw new Error("read back differs");
  const r = await fetch(await store.url(key, 300));
  if (!r.ok) throw new Error(`signed GET ${r.status}`);
  await store.del(key);
  return `${png.length} bytes`;
});
await check("Graphed SDK token", async () => { if (!graphed.token) throw new Error("no token in the runtime"); return "set"; });

await pool.end().catch(() => {});
console.log(bad ? `${bad} check(s) failed` : "all checks passed");
process.exit(bad ? 1 : 0);
