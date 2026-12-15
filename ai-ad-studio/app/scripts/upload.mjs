// Upload local images (product photos, references, a flat ad to split) to project storage; prints their keys.
//   graphed dev run --project <slug> --account <act_…> -- node scripts/upload.mjs <img> [img …]
// Then: node cli.mjs generate "<brief>" --refs <key1>,<key2>   or   node cli.mjs split <key>
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { putBuffer, isCloud } from "../lib/storage.mjs";
import { prepImage } from "../lib/image.mjs";

const files = process.argv.slice(2);
if (!files.length) { console.error("usage: node scripts/upload.mjs <image> [image …]"); process.exit(1); }
if (!isCloud) { console.error("Run under `graphed dev run --project <slug> --account <act_…>` so the storage keys are set."); process.exit(1); }
const keys = [];
for (const f of files) {
  const img = await prepImage(readFileSync(f));
  const key = `uploads/${randomUUID()}.${img.ext}`;
  await putBuffer(key, img.buf);
  keys.push(key);
  console.log(`${f} → ${key} (${img.w}x${img.h})`);
}
console.log(`refs: ${keys.join(",")}`);
