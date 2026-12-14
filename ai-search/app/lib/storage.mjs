// Minimal PutObject to Graphed project storage (S3-compatible, SigV4), with node:crypto only.
// Uses the GRAPHED_STORAGE_* env the platform injects into services, jobs and `graphed exec`.
import { createHash, createHmac } from "node:crypto";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

export async function putObject(key, body, contentType = "application/octet-stream") {
  const endpoint = process.env.GRAPHED_STORAGE_ENDPOINT;
  const accessKey = process.env.GRAPHED_STORAGE_ACCESS_KEY_ID;
  const secret = process.env.GRAPHED_STORAGE_SECRET_ACCESS_KEY;
  const bucket = process.env.GRAPHED_STORAGE_BUCKET || "project";
  if (!endpoint || !accessKey || !secret) throw new Error("Project storage env (GRAPHED_STORAGE_*) is not set");

  const region = "us-west-2";
  const base = new URL(endpoint);
  const prefix = base.pathname.replace(/\/$/, "");
  const path = `${prefix}/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  const payloadHash = sha256(buf);
  const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);

  const headers = { "content-type": contentType, host: base.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  const names = Object.keys(headers).sort();
  const canonical = ["PUT", path, "", ...names.map((n) => `${n}:${headers[n]}`), "", names.join(";"), payloadHash].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), "s3"), "aws4_request");
  const signature = createHmac("sha256", kSigning).update(toSign).digest("hex");

  const res = await fetch(`${base.origin}${path}`, {
    method: "PUT",
    headers: {
      ...headers,
      authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
    },
    body: buf,
  });
  if (!res.ok) throw new Error(`storage PUT ${key}: ${res.status} ${(await res.text()).slice(0, 300)}`);
}
