// One way to store an uploaded image: auto-rotated, at most 2048 px, PNG when it has transparency, else JPEG.
import sharp from "sharp";

export async function prepImage(buf) {
  const meta = await sharp(buf, { failOn: "none" }).metadata();
  const s = sharp(buf, { failOn: "none" }).rotate().resize(2048, 2048, { fit: "inside", withoutEnlargement: true });
  const out = meta.hasAlpha ? await s.png().toBuffer() : await s.jpeg({ quality: 92 }).toBuffer();
  const m = await sharp(out).metadata();
  return { buf: out, ext: m.format === "png" ? "png" : "jpg", w: m.width, h: m.height };
}
