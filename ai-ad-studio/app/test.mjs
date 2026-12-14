// Offline checks: product cutout from scene vs plate, doc building, server routes. No paid calls.
import "./test-env.mjs";   // first: clears DATABASE_URL, GRAPHED_* and PG* so nothing real is touched
import assert from "node:assert/strict";
import sharp from "sharp";
import { heroCutout } from "./lib/mask.mjs";
import { buildDoc, nearestAspect, canvasFor } from "./lib/pipeline.mjs";

let n = 0; const ok = (m) => { n++; console.log("ok", n, m); };

// a 400x400 dark scene with a 120x160 orange box and a green "plant" that is in both scene and plate
const W = 400, H = 400;
const base = () => sharp({ create: { width: W, height: H, channels: 3, background: "#1a1a1a" } });
const plant = await sharp({ create: { width: 60, height: 90, channels: 3, background: "#2f8f3a" } }).png().toBuffer();
const box = await sharp({ create: { width: 120, height: 160, channels: 3, background: "#ff6a1a" } }).png().toBuffer();
const plate = await base().composite([{ input: plant, left: 40, top: 220 }]).png().toBuffer();
const scene = await base().composite([{ input: plant, left: 40, top: 220 }, { input: box, left: 140, top: 150 }]).png().toBuffer();
// BiRefNet-like alpha: plant + box opaque
const alphaRaw = Buffer.alloc(W * H * 4);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = (y * W + x) * 4; const inBox = x >= 140 && x < 260 && y >= 150 && y < 310; const inPlant = x >= 40 && x < 100 && y >= 220 && y < 310;
  alphaRaw[i + 3] = inBox || inPlant ? 255 : 0;
}
const cut = await sharp(alphaRaw, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();

const r = await heroCutout(scene, plate, cut);
assert.ok(r, "found a product");
assert.ok(Math.abs(r.box.x - 140) <= 3 && Math.abs(r.box.y - 150) <= 3, "box starts at the product " + JSON.stringify(r.box));
assert.ok(Math.abs(r.box.w - 120) <= 6 && Math.abs(r.box.h - 160) <= 6, "box is product-sized " + JSON.stringify(r.box));
ok("cutout picks the product, not the plant");

const none = await heroCutout(plate, plate, cut);
assert.equal(none, null); ok("no change → no product");

const doc = buildDoc({ aspect: "4:5", scene: { w: 928, h: 1152 }, bgKey: "ads/1/bg.png", heroKey: "ads/1/p.png", hero: { box: { x: 100, y: 200, w: 300, h: 400 } },
  blocks: [{ name: "Headline", kind: "stack", box: [50, 100, 250, 900], font: "Anton", weight: 900, items: [{ text: "BUY [NOW]", size: 60, color: "#FFF" }] },
    { name: "CTA", kind: "button", box: [880, 300, 950, 700], items: [{ text: "SHOP", size: 40, color: "#fff" }] },
    { name: "Bad", kind: "stack", box: [0, 0, 10, 10], items: [{ text: "  " }] }], accent: "#e8542a", productName: "the orange wallet" });
assert.equal(doc.w, 1080); assert.equal(doc.h, 1350);
assert.deepEqual(doc.layers.map((l) => l.name), ["Background", "Orange wallet", "Headline", "CTA"]);
assert.equal(doc.layers[2].items[0].hl, "#e8542a"); assert.equal(doc.layers[2].items[0].color, "#ffffff");
assert.equal(doc.layers[3].items[0].bg, "#e8542a");
assert.equal(doc.layers[2].items[0].size, Math.round(60 * 1080 / 1000));
ok("buildDoc: layers, colors, sizes, empty blocks dropped");
assert.equal(nearestAspect(1000, 1250), "4:5"); assert.equal(nearestAspect(1080, 1920), "9:16"); assert.equal(nearestAspect(800, 790), "1:1");
ok("nearestAspect");

// server routes
process.env.PORT = "4391";
await import("./server.mjs");
const base_ = "http://127.0.0.1:4391";
const j = (p, o) => fetch(base_ + p, o).then(async (x) => ({ status: x.status, body: await x.json() }));
assert.equal((await j("/health")).body.ok, true);
const up = await j("/api/upload", { method: "POST", body: scene });
assert.equal(up.status, 200); assert.match(up.body.key, /^uploads\/.+\.(jpg|png)$/); ok("upload");
const blank = await j("/api/ads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "blank", aspect: "9:16" }) });
assert.equal(blank.body.ad.status, "done");
const got = await j("/api/ads/" + blank.body.ad.id);
assert.equal(got.body.ad.doc.h, 1920); ok("blank ad");
const put = await j("/api/ads/" + blank.body.ad.id, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ doc: { ...got.body.ad.doc, layers: [{ id: "a", type: "text" }] }, title: "Renamed" }) });
assert.equal(put.status, 200);
assert.equal((await j("/api/ads/" + blank.body.ad.id)).body.ad.title, "Renamed"); ok("save doc + title");
assert.equal((await j("/api/ads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "generate" }) })).status, 400); ok("generate needs a brief or images");
assert.equal((await j("/media/../../etc/passwd")).status, 404); assert.equal((await j("/media/secrets/x")).status, 400); ok("media path guard");
const media = await fetch(base_ + "/media/" + up.body.key); assert.equal(media.status, 200); assert.match(media.headers.get("content-type"), /^image\/(jpeg|png)$/); ok("media serves uploads");
// cli (own PGlite folder, a separate process; queues rows the worker would pick up)
{
  const { execFileSync } = await import("node:child_process");
  const { rmSync } = await import("node:fs");
  const env = { ...process.env, PGLITE_DIR: "./.data/test-cli" };
  rmSync("./.data/test-cli", { recursive: true, force: true });
  const cli = (...a) => execFileSync("node", ["cli.mjs", ...a], { env }).toString();
  assert.match(cli("generate", "Ridge wallet Christmas ad", "--aspect", "4:5"), /queued ad 1 \(4:5, nano-banana-2/);
  assert.match(cli("split", "uploads/flat.png"), /queued split 2/);
  assert.throws(() => execFileSync("node", ["cli.mjs", "split", "../etc/x"], { env, stdio: "pipe" }));
  for (const bad of ["delete from ads", "with gone as (delete from ads returning *) select * from gone", "select 1; delete from ads"])
    assert.throws(() => execFileSync("node", ["cli.mjs", "sql", bad], { env, stdio: "pipe" }), bad);
  assert.match(cli("sql", "select count(*)::int n from ads"), /2/);
  const list = cli("list");
  assert.match(list, /queued .*generate 4:5/); assert.match(list, /split/);
  assert.equal(JSON.parse(cli("show", "1")).prompt, "Ridge wallet Christmas ad");
  rmSync("./.data/test-cli", { recursive: true, force: true });
  ok("cli: generate, split, guards, list, show");
}
{
  assert.deepEqual(canvasFor(1080, 1350), { aspect: "4:5", size: [1080, 1350] });
  const wide = canvasFor(1200, 628);   // 1.91:1 Facebook link ad keeps its shape
  assert.equal(wide.aspect, "custom"); assert.deepEqual(wide.size, [1080, 565]);
  assert.equal(buildDoc({ aspect: "custom", size: wide.size, blocks: [] }).h, 565);
  ok("split canvas keeps the ad's own shape");
}
console.log(`\n${n} checks passed`);
process.exit(0);
