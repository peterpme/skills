// Cut the hero product out of an ad scene.
// Inputs: the scene, the "clean plate" (same scene with the product removed by an image edit) and the
// BiRefNet cutout (alpha = every salient object, so plants and props too).
// Pixels that differ between scene and plate = the product. That region, cleaned to its main blobs and
// dilated a little, picks the product out of the BiRefNet alpha, which gives the crisp edge.
import sharp from "sharp";

async function rgba(buf, w, h) {
  return (await sharp(buf).resize(w, h, { fit: "fill" }).ensureAlpha().raw().toBuffer());
}

// Returns { png, box: {x, y, w, h} (pixels in the scene), coverage } or null when no product was found.
export async function heroCutout(sceneBuf, plateBuf, cutBuf) {
  const meta = await sharp(sceneBuf).metadata();
  const W = meta.width, H = meta.height, N = W * H;
  const scene = await rgba(sceneBuf, W, H);
  const plate = await rgba(plateBuf, W, H);
  const cut = cutBuf ? await rgba(cutBuf, W, H) : null;

  // 1. difference map, blurred so noise from the re-render drops out
  const diff = Buffer.alloc(N);
  for (let i = 0; i < N; i++) {
    const o = i * 4;
    diff[i] = Math.max(Math.abs(scene[o] - plate[o]), Math.abs(scene[o + 1] - plate[o + 1]), Math.abs(scene[o + 2] - plate[o + 2]));
  }
  const blurred = await sharp(diff, { raw: { width: W, height: H, channels: 1 } }).blur(3).extractChannel(0).raw().toBuffer();

  // 2. threshold (+ salient-object alpha when we have it)
  const on = new Uint8Array(N);
  for (let i = 0; i < N; i++) on[i] = blurred[i] > 28 && (!cut || cut[i * 4 + 3] > 96) ? 1 : 0;

  // 3. connected components (4-neighbour), keep the big ones
  const label = new Int32Array(N); const sizes = [0]; const stack = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    if (!on[i] || label[i]) continue;
    const id = sizes.length; let sp = 0, n = 0; stack[sp++] = i; label[i] = id;
    while (sp) {
      const p = stack[--sp]; n++;
      const x = p % W, y = (p / W) | 0;
      if (x > 0 && on[p - 1] && !label[p - 1]) { label[p - 1] = id; stack[sp++] = p - 1; }
      if (x < W - 1 && on[p + 1] && !label[p + 1]) { label[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && on[p - W] && !label[p - W]) { label[p - W] = id; stack[sp++] = p - W; }
      if (y < H - 1 && on[p + W] && !label[p + W]) { label[p + W] = id; stack[sp++] = p + W; }
    }
    sizes.push(n);
  }
  let biggest = 0; for (const s of sizes) if (s > biggest) biggest = s;
  if (biggest < N * 0.004) return null;                       // nothing product-sized changed
  const keep = sizes.map((s) => s >= biggest * 0.15);
  const region = new Uint8Array(N);
  for (let i = 0; i < N; i++) region[i] = keep[label[i]] && label[i] ? 255 : 0;

  // 4. fill holes + dilate ~8 px (blur, low threshold), so the BiRefNet edge sits inside the region
  const grown = await sharp(Buffer.from(region), { raw: { width: W, height: H, channels: 1 } }).blur(6).extractChannel(0).raw().toBuffer();

  // 5. alpha = BiRefNet alpha inside the region (or the soft region itself without a cutout)
  const out = Buffer.alloc(N * 4);
  let x0 = W, y0 = H, x1 = -1, y1 = -1, count = 0;
  for (let i = 0; i < N; i++) {
    const inside = grown[i] > 20;
    const a = inside ? (cut ? cut[i * 4 + 3] : Math.min(255, grown[i] * 2)) : 0;
    const o = i * 4;
    out[o] = scene[o]; out[o + 1] = scene[o + 1]; out[o + 2] = scene[o + 2]; out[o + 3] = a;
    if (a > 8) { const x = i % W, y = (i / W) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; count++; }
  }
  if (x1 < 0) return null;
  const pad = 2;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
  const box = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  const png = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).extract({ left: box.x, top: box.y, width: box.w, height: box.h }).png().toBuffer();
  return { png, box, coverage: count / N, width: W, height: H };
}
