// Graphed project object storage (S3-compatible, no list call).
//   brain/brain.tgz                      long-term memory, shared by every thread
//   runs/<run>/workspace.tgz             the work folder as that run left it
//   runs/<run>/session.jsonl.gz          the Claude Code session as that run left it
//   runs/<run>/outbox/<file>             files a run delivered
// A run can write only under its own runs/<run>/. The thread points at the files of its last
// run that finished, so a run that was given up on (watchdog) cannot overwrite the thread.
//   threads/<thread>/…                   where older versions kept a thread's files (still read)
import { S3Client, GetObjectCommand, PutObjectCommand, HeadObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

let s3;
const bucket = () => process.env.GRAPHED_STORAGE_BUCKET;

export function storageReady() {
  return Boolean(process.env.GRAPHED_STORAGE_ENDPOINT && process.env.GRAPHED_STORAGE_ACCESS_KEY_ID);
}

function client() {
  if (!s3)
    s3 = new S3Client({
      region: "us-west-2",
      endpoint: process.env.GRAPHED_STORAGE_ENDPOINT,
      forcePathStyle: true,
      credentials: { accessKeyId: process.env.GRAPHED_STORAGE_ACCESS_KEY_ID, secretAccessKey: process.env.GRAPHED_STORAGE_SECRET_ACCESS_KEY },
    });
  return s3;
}

export const keys = {
  brain: "brain/brain.tgz",
  workspace: (thread) => `threads/${thread}/workspace.tgz`,
  session: (thread) => `threads/${thread}/session.jsonl.gz`,
  runWorkspace: (run) => `runs/${run}/workspace.tgz`,
  runSession: (run) => `runs/${run}/session.jsonl.gz`,
  outbox: (run, name) => `runs/${run}/outbox/${name}`,
};

export async function exists(key) {
  try {
    await client().send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
    return true;
  } catch {
    return false;
  }
}

export async function getBuffer(key) {
  try {
    const r = await client().send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
    const b = Buffer.from(await r.Body.transformToByteArray());
    if (r.ContentLength != null && b.length !== Number(r.ContentLength)) throw new Error(`short read ${key}: ${b.length}/${r.ContentLength}`);
    return b;
  } catch (e) {
    if (e?.name === "NoSuchKey" || e?.$metadata?.httpStatusCode === 404) return null;
    throw e;
  }
}

export async function putBuffer(key, body, contentType = "application/octet-stream") {
  await client().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body, ContentType: contentType }));
}

export const signGet = (key, seconds = 3600) => getSignedUrl(client(), new GetObjectCommand({ Bucket: bucket(), Key: key }), { expiresIn: seconds });
export const signPut = (key, seconds = 3600) =>
  getSignedUrl(client(), new PutObjectCommand({ Bucket: bucket(), Key: key, ContentType: "application/gzip" }), { expiresIn: seconds });

export async function remove(key) {
  await client().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }));
}
