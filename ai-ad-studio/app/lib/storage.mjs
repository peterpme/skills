// Graphed project object storage (S3-compatible). Locally (no GRAPHED_STORAGE_* env) files go to ./.data/storage
// and URLs are file paths, so tests run with no cloud.
import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createWriteStream, mkdirSync, copyFileSync, existsSync, statSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

const env = process.env;
const cloud = !!(env.GRAPHED_STORAGE_ENDPOINT && env.GRAPHED_STORAGE_ACCESS_KEY_ID);
const BUCKET = env.GRAPHED_STORAGE_BUCKET || "project";
const LOCAL = resolve(env.LOCAL_STORAGE_DIR || "./.data/storage");
const s3 = cloud ? new S3Client({
  region: "us-west-2", endpoint: env.GRAPHED_STORAGE_ENDPOINT, forcePathStyle: true,
  credentials: { accessKeyId: env.GRAPHED_STORAGE_ACCESS_KEY_ID, secretAccessKey: env.GRAPHED_STORAGE_SECRET_ACCESS_KEY },
}) : null;

export const isCloud = cloud;

const TYPES = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska", m4a: "audio/mp4", txt: "text/plain", md: "text/markdown", mp3: "audio/mpeg", wav: "audio/wav", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", json: "application/json" };
export const typeOf = (key) => TYPES[String(key).split(".").pop().toLowerCase()] || "application/octet-stream";

export async function putBuffer(key, buf, contentType = typeOf(key)) {
  if (!cloud) {
    const dst = join(LOCAL, key); mkdirSync(dirname(dst), { recursive: true });
    (await import("node:fs")).writeFileSync(dst, buf); return key;
  }
  await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: buf, ContentLength: buf.length, ContentType: contentType }));
  return key;
}

export async function getFile(key, path) {
  mkdirSync(dirname(path), { recursive: true });
  if (!cloud) { copyFileSync(join(LOCAL, key), path); return path; }
  const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  await pipeline(r.Body, createWriteStream(path));
  return path;
}

// Presigned GET on api.graphed.com (kie / fal inputs, and every image + video the browser loads). With a
// filename the link downloads instead of playing (Content-Disposition: attachment).
export async function url(key, expiresIn = 3600, filename = null) {
  if (!cloud) return "/media/" + key;
  const cmd = { Bucket: BUCKET, Key: key };
  if (filename) cmd.ResponseContentDisposition = `attachment; filename="${String(filename).replace(/[^\w.-]+/g, "-")}"`;
  return getSignedUrl(s3, new GetObjectCommand(cmd), { expiresIn });
}

export async function exists(key) {
  if (!cloud) return existsSync(join(LOCAL, key));
  // The storage gateway answers HEAD with 403 (Nov 2026): ask for one byte instead.
  try { const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key, Range: "bytes=0-0" })); r.Body?.destroy?.(); return true; } catch { return false; }
}

export async function del(key) {
  if (!cloud) return;
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key })).catch(() => {});
}

// Local-mode stream for the media route.
export function localPath(key) { const p = join(LOCAL, key); return existsSync(p) ? { path: p, size: statSync(p).size } : null; }

export async function download(srcUrl, path) {
  mkdirSync(dirname(path), { recursive: true });
  const r = await fetch(srcUrl, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!r.ok) throw new Error(`download ${r.status} ${srcUrl.slice(0, 80)}`);
  await pipeline(r.body, createWriteStream(path));
  return path;
}


// Whole object as a Buffer (images are small).
export async function getBuffer(key) {
  if (!cloud) return readFileSync(join(LOCAL, key));
  const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  return Buffer.from(await r.Body.transformToByteArray());
}
