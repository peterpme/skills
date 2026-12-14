// Graphed project object storage (S3-compatible), SigV4 with node:crypto only.
// Ad images and videos are copied here at pull time, because ad-library CDN links (fbcdn,
// licdn) expire within days. Without GRAPHED_STORAGE_* env (tests, plain `node`) files go to
// ./.data/media instead.
import { createHash, createHmac, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { coreEnv } from "./config";

const REGION = "us-west-2";
const sha256 = (d: Buffer | string) => createHash("sha256").update(d).digest("hex");
const hmac = (k: Buffer | string, d: string) => createHmac("sha256", k).update(d).digest();
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function creds() {
  const env = coreEnv();
  if (!env.GRAPHED_STORAGE_ENDPOINT || !env.GRAPHED_STORAGE_ACCESS_KEY_ID || !env.GRAPHED_STORAGE_SECRET_ACCESS_KEY) return null;
  const base = new URL(env.GRAPHED_STORAGE_ENDPOINT);
  return {
    base, key: env.GRAPHED_STORAGE_ACCESS_KEY_ID, secret: env.GRAPHED_STORAGE_SECRET_ACCESS_KEY,
    bucket: env.GRAPHED_STORAGE_BUCKET || "project", prefix: base.pathname.replace(/\/$/, ""),
  };
}
type Creds = NonNullable<ReturnType<typeof creds>>;

export const isRemote = () => !!creds();
export const storageMode = () => (isRemote() ? "graphed" : "local");
const localRoot = () => path.resolve(coreEnv().MEDIA_DIR || "./.data/media");
const objectPath = (c: Creds, key: string) => `${c.prefix}/${c.bucket}/${key.split("/").map(enc).join("/")}`;
const signingKey = (c: Creds, day: string) => hmac(hmac(hmac(hmac(`AWS4${c.secret}`, day), REGION), "s3"), "aws4_request");
const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

// Media keys never change content, so browsers may keep them for a year.
export const IMMUTABLE = "public, max-age=31536000, immutable";

export function localPath(key: string): string | null {
  const root = localRoot();
  const f = path.resolve(root, key);
  return f.startsWith(root + path.sep) ? f : null;
}

export async function put(key: string, body: Buffer, contentType = "application/octet-stream", cacheControl = IMMUTABLE): Promise<void> {
  const c = creds();
  if (!c) {
    const f = localPath(key);
    if (!f) throw new Error(`bad key ${key}`);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, body);
    return;
  }
  const p = objectPath(c, key);
  const payloadHash = sha256(body);
  const amzDate = stamp();
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = { "cache-control": cacheControl, "content-type": contentType, host: c.base.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  const names = Object.keys(headers).sort();
  const canonical = ["PUT", p, "", ...names.map((n) => `${n}:${headers[n]}`), "", names.join(";"), payloadHash].join("\n");
  const scope = `${day}/${REGION}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(c, day)).update(toSign).digest("hex");
  const res = await fetch(`${c.base.origin}${p}`, {
    method: "PUT",
    headers: { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${c.key}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` },
    body: new Uint8Array(body),
  });
  if (!res.ok) throw new Error(`storage PUT ${key}: ${res.status} ${(await res.text()).slice(0, 300)}`);
}

// Presigned GET. The Graphed storage gateway rejects an expiry over 1 hour.
// The signing time is rounded down to a 30-minute window (SIGN_WINDOW), so the same key gives
// the same URL for 30 minutes and the browser cache can reuse the file. A URL is always valid
// for at least (seconds - 30 min) after it is made.
export const SIGN_WINDOW = 30 * 60;
export function presign(key: string, seconds = 3600): string {
  const c = creds();
  if (!c) throw new Error("project storage env is not set");
  const p = objectPath(c, key);
  const w = SIGN_WINDOW * 1000;
  const amzDate = stamp(new Date(Math.floor(Date.now() / w) * w));
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${REGION}/s3/aws4_request`;
  const params: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${c.key}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(Math.min(seconds, 3600)),
    "X-Amz-SignedHeaders": "host",
  };
  const query = Object.keys(params).sort().map((k) => `${enc(k)}=${enc(params[k])}`).join("&");
  const canonical = ["GET", p, query, `host:${c.base.host}`, "", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(c, day)).update(toSign).digest("hex");
  return `${c.base.origin}${p}?${query}&X-Amz-Signature=${signature}`;
}

export async function get(key: string): Promise<Buffer> {
  if (!isRemote()) {
    const f = localPath(key);
    if (!f) throw new Error(`bad key ${key}`);
    return fs.readFile(f);
  }
  const res = await fetch(presign(key));
  if (!res.ok) throw new Error(`storage GET ${key}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// ffmpeg input for a stored key: the local file, or a presigned URL (ffmpeg reads only the
// bytes it needs from it).
export function inputFor(key: string): string {
  if (isRemote()) return presign(key);
  const f = localPath(key);
  if (!f) throw new Error(`bad key ${key}`);
  return f;
}

// Browser link: a stable app route. GET /m/<key> redirects to a fresh presigned URL, or streams
// the local file. Pages never hold an expired link.
export const urlFor = (key: string) => `/m/${key.split("/").map(encodeURIComponent).join("/")}`;

const MAX_BYTES = 60 * 1024 * 1024; // single PutObject limit is 64 MiB
const EXT: Record<string, string> = { "video/mp4": "mp4", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

// Download a remote file and store it. Returns {key, type, bytes, body} or null when the link is dead.
export async function copyUrl(url: string | null | undefined, keyBase: string, { timeoutMs = 120_000 }: { timeoutMs?: number } = {}): Promise<{ key: string; type: string; bytes: number; body: Buffer } | null> {
  if (!url) return null;
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "Mozilla/5.0" } });
  if (!res.ok) return null;
  const type = (res.headers.get("content-type") || "").split(";")[0] || "application/octet-stream";
  if (Number(res.headers.get("content-length") || 0) > MAX_BYTES) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length || buf.length > MAX_BYTES) return null;
  const ext = EXT[type] || (type.startsWith("video/") ? "mp4" : type.startsWith("image/") ? "jpg" : "bin");
  const key = `${keyBase}.${ext}`;
  await put(key, buf, type);
  return { key, type, bytes: buf.length, body: buf };
}

// ───────────── thumbnails ─────────────
// The library grid shows a small JPEG for every creative (images, video posters, or a frame of
// the video), never the original. Made with ffmpeg; without ffmpeg (or on a file it cannot
// read) makeThumb returns null and the grid falls back to the original.
export const THUMB_WIDTH = 480;
let ffmpegFound: Promise<boolean> | null = null;
export function hasFfmpeg(): Promise<boolean> {
  ffmpegFound ??= new Promise((resolve) => {
    const p = spawn("ffmpeg", ["-version"], { stdio: "ignore" });
    p.on("error", () => resolve(false));
    p.on("exit", (code) => resolve(code === 0));
  });
  return ffmpegFound;
}

function run(args: string[], timeoutMs = 90_000): Promise<{ code: number; err: string }> {
  return new Promise((resolve) => {
    const p = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (e) => { clearTimeout(t); resolve({ code: -1, err: e.message }); });
    p.on("exit", (code) => { clearTimeout(t); resolve({ code: code ?? -1, err }); });
  });
}

// Width and height from a JPEG's SOF marker.
export function jpegSize(b: Buffer): { w: number; h: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

// src: a Buffer (image bytes), or {input} = a file path / URL ffmpeg can open (a video: one
// frame at 0.5 s is taken). Stores <keyBase>-t.jpg. Returns {key, w, h} or null.
export async function makeThumb(src: Buffer | { input: string; video?: boolean }, keyBase: string): Promise<{ key: string; w: number; h: number } | null> {
  if (!(await hasFfmpeg())) return null;
  const tmp = path.join(os.tmpdir(), `adspy-${randomUUID()}`);
  const out = `${tmp}-t.jpg`;
  try {
    let input: string;
    if (Buffer.isBuffer(src)) { input = `${tmp}-in`; await fs.writeFile(input, src); }
    else input = src.input;
    const video = !Buffer.isBuffer(src) && src.video;
    const scale = `scale='min(${THUMB_WIDTH},iw)':-2:flags=lanczos,format=yuvj420p`;
    let r = await run(["-hide_banner", "-loglevel", "error", "-y", ...(video ? ["-ss", "0.5"] : []), "-i", input, "-frames:v", "1", "-vf", scale, "-q:v", "5", "-f", "image2", out]);
    // A clip shorter than 0.5 s: take the first frame.
    if (video && (r.code !== 0 || !(await fs.stat(out).catch(() => null)))) r = await run(["-hide_banner", "-loglevel", "error", "-y", "-i", input, "-frames:v", "1", "-vf", scale, "-q:v", "5", "-f", "image2", out]);
    if (r.code !== 0) return null;
    const buf = await fs.readFile(out).catch(() => null);
    const size = buf && jpegSize(buf);
    if (!buf || !size) return null;
    const key = `${keyBase}-t.jpg`;
    await put(key, buf, "image/jpeg");
    return { key, ...size };
  } catch {
    return null;
  } finally {
    await fs.rm(`${tmp}-in`, { force: true }).catch(() => {});
    await fs.rm(out, { force: true }).catch(() => {});
  }
}
