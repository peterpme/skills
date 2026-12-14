// Local only: seed one finished ad from files on disk (scene, clean plate, BiRefNet cutout + a blocks JSON),
// so the editor can be checked with no paid calls. node scripts/seed-demo.mjs <dir with scene.png plate.png cut.png blocks.json>
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { migrate, one } from "../lib/db.mjs";
import * as store from "../lib/storage.mjs";
import { heroCutout } from "../lib/mask.mjs";
import { buildDoc } from "../lib/pipeline.mjs";
const dir = process.argv[2];
await migrate();
const scene = readFileSync(join(dir, "scene.png")), plate = readFileSync(join(dir, "plate.png")), cut = readFileSync(join(dir, "cut.png"));
const plan = JSON.parse(readFileSync(join(dir, "blocks.json"), "utf8"));
const ad = await one("INSERT INTO ads (title, mode, status, aspect) VALUES ($1,'generate','done','1:1') RETURNING id", [plan.title || "Demo ad"]);
const hero = await heroCutout(scene, plate, cut);
await store.putBuffer(`ads/${ad.id}/scene.png`, scene); await store.putBuffer(`ads/${ad.id}/background.png`, plate); await store.putBuffer(`ads/${ad.id}/product.png`, hero.png);
const m = await sharp(scene).metadata();
const doc = buildDoc({ aspect: "1:1", scene: { w: m.width, h: m.height }, bgKey: `ads/${ad.id}/background.png`, heroKey: `ads/${ad.id}/product.png`, hero, blocks: plan.blocks, accent: plan.accent, productName: plan.product });
await one("UPDATE ads SET doc=$2, plan=$3, original_key=$4 WHERE id=$1", [ad.id, JSON.stringify(doc), JSON.stringify(plan), `ads/${ad.id}/scene.png`]);
console.log("seeded ad", ad.id, doc.layers.map((l) => l.name).join(", "));
process.exit(0);
