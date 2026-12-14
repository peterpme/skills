// Where the Claude Code worker runs.
//   RUNNER=modal (default when hosted): a Modal sandbox through Graphed Tools (modal:sandbox).
//     One warm sandbox takes several runs; it is replaced after SANDBOX_MAX_AGE_MIN (Modal
//     stops a sandbox at 60 min) and stopped after SANDBOX_IDLE_MIN with no work.
//   RUNNER=local: a child process on this machine (development).
import { redact } from "./redact.mjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Graphed } from "@graphed-inc/sdk";
import { recordBilled } from "./spend.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const AGENT_DIR = path.join(here, "..", "agent");
const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : d);

export const cfg = {
  runner: () => process.env.RUNNER || (process.env.DATABASE_URL ? "modal" : "local"),
  cliToken: () => {
    const t = String(process.env.GRAPHED_CLI_TOKEN || "").trim();
    return ["", "-", "none", "*"].includes(t) ? "" : t;
  },
  maxAgeMin: () => num(process.env.SANDBOX_MAX_AGE_MIN, 30),
  idleMin: () => num(process.env.SANDBOX_IDLE_MIN, 10),
  cpu: () => num(process.env.SANDBOX_CPU, 2),
  memoryGb: () => num(process.env.SANDBOX_MEMORY_GB, 4),
};

// Image layers are cached by Modal; change a line and that layer rebuilds (~2 min).
export const IMAGE = {
  image: "node:22-bookworm",
  apt: ["jq", "ripgrep", "ffmpeg", "python3-pip", "python3-venv", "ca-certificates"],
  run: [
    "mkdir -p /opt/agent && cd /opt/agent && npm init -y >/dev/null && npm i --no-fund --no-audit @anthropic-ai/claude-agent-sdk@0.3.332 zod@4 @graphed-inc/sdk@0.0.4 chat@4.45.0 @json-render/core@0.23.2 @json-render/chat@0.23.2",
    "npm i -g --no-fund --no-audit @graphed-inc/cli@0.0.26",
    "pip install --break-system-packages --no-cache-dir pandas requests openpyxl matplotlib beautifulsoup4 lxml",
  ],
};

// A sandbox keeps the image it was made from. When the image changes (a new package for the
// agent, a new CLI version), a sandbox from the old image must not take new runs: the worker
// files are copied in on every launch, but the packages they import are in the image.
export const IMAGE_KEY = crypto.createHash("sha1").update(JSON.stringify(IMAGE)).digest("hex").slice(0, 12);

let graphed;
const g = () => (graphed ||= new Graphed());
/** Tests only: use a fake Graphed client. */
export function _setClient(fake) {
  graphed = fake;
}

/**
 * One modal:sandbox call. start + wait (not tools.run) so we get the run row, which carries what
 * Graphed billed for the call; that goes to the spend table.
 */
async function modal(d, body, label) {
  const t0 = Date.now();
  const tools = g().tools;
  const started = await tools.start("modal:sandbox", body, { timeoutMs: 90_000 });
  const row = await tools.wait(started.id, { timeoutMs: 90_000, timeoutSeconds: 420 });
  if (row.status !== "ready") throw new Error(`modal:sandbox ${row.status}${row.statusMessage ? `: ${row.statusMessage}` : ""}`);
  const res = await tools.downloadResult(started.id, { timeoutMs: 90_000 });
  const r = Array.isArray(res) ? res[0] : res;
  const sandboxId = r?.sandboxId || body.sandboxId || null;
  const credits = d ? await recordBilled(d, { sandboxId, micros: row.billedMicros, note: label }).catch(() => 0) : 0;
  console.log(`modal ${label}: ${((Date.now() - t0) / 1000).toFixed(0)}s sandbox=${sandboxId} exit=${r?.command?.exitCode} state=${r?.state} billed=${credits ? credits.toFixed(2) : "n/a"}`);
  return r;
}

/** Agent files go in by base64 so no heredoc can break; version folder = content hash. */
function bundle() {
  const files = ["shim.mjs", "steps.mjs", "ui-spec.mjs", "ui-check.mjs", "worker.mjs"].map((f) => [f, fs.readFileSync(path.join(AGENT_DIR, f))]);
  const hash = crypto.createHash("sha1");
  for (const [, b] of files) hash.update(b);
  const dir = `/opt/agent/v-${hash.digest("hex").slice(0, 10)}`;
  const lines = [`mkdir -p ${dir}`];
  for (const [f, b] of files) lines.push(`echo '${b.toString("base64")}' | base64 -d > ${dir}/${f}`);
  return { dir, script: lines.join("\n") };
}

const q1 = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function launchScript(run, dispatchUrl) {
  const b = bundle();
  return [
    "set -e",
    b.script,
    "mkdir -p /root/logs",
    `cd ${b.dir} && DISPATCH_URL=${q1(dispatchUrl)} RUN_ID=${q1(run.id)} RUN_TOKEN=${q1(run.token)} setsid nohup node worker.mjs > /root/logs/${run.id}.log 2>&1 < /dev/null &`,
    "echo launched",
  ].join("\n");
}

/** The service's own tools address may work only inside Graphed Cloud; a sandbox needs the public one. */
export function publicToolsUrl() {
  if (process.env.PUBLIC_TOOLS_URL) return process.env.PUBLIC_TOOLS_URL;
  const u = process.env.GRAPHED_TOOLS_URL || "";
  if (!u || /\.cluster\.local|^http:\/\/(10\.|127\.|localhost)/.test(u)) return `${(process.env.GRAPHED_API_URL || "https://api.graphed.com").replace(/\/$/, "")}/cloud/tools`;
  return u;
}

function sandboxEnv() {
  const env = {
    GRAPHED_TOKEN: cfg.cliToken(),
    GRAPHED_RUNTIME_TOKEN: process.env.GRAPHED_TOKEN || "",
    GRAPHED_TOOLS_URL: publicToolsUrl(),
    GRAPHED_ACCOUNT: process.env.GRAPHED_ACCOUNT || "",
  };
  if (process.env.GRAPHED_API_URL) env.GRAPHED_API_URL = process.env.GRAPHED_API_URL;
  return env;
}

let creating = null;

async function createSandbox(d, firstCommand) {
  // the id goes into a shell command: accept only the shape of a Graphed account id
  const account = String(process.env.GRAPHED_ACCOUNT || "");
  const acct = /^act_[A-Za-z0-9]{6,60}$/.test(account) ? ` --account ${account}` : "";
  const setup = cfg.cliToken() ? `(graphed skills sync${acct} > /root/skills-sync.log 2>&1 || true)` : "true";
  const r = await modal(
    d,
    {
      ...IMAGE,
      resources: { cpu: cfg.cpu(), memoryGb: cfg.memoryGb() },
      env: sandboxEnv(),
      ttlSeconds: 3600,
      timeoutSeconds: 300,
      command: `${setup}\n${firstCommand}`,
    },
    "create",
  );
  if (!r?.sandboxId) throw new Error("modal:sandbox gave no sandboxId");
  // the create call's own bill was recorded before this row existed: carry it over
  await d.q(
    `insert into sandboxes (id, billed_credits, image_key)
     values ($1, coalesce((select sum(credits) from spend where sandbox_id = $1), 0), $2) on conflict do nothing`,
    [r.sandboxId, IMAGE_KEY],
  );
  return r;
}

/** Start the worker for one run. Returns the sandbox id ("local" for RUNNER=local). */
export async function launch(d, run, dispatchUrl) {
  if (cfg.runner() === "local") return launchLocal(run, dispatchUrl);

  const cmd = launchScript(run, dispatchUrl);
  const { rows } = await d.q(
    `select id from sandboxes where stopped_at is null and created_at > now() - make_interval(mins => $1::int)
        and image_key = $2
     order by created_at desc limit 1`,
    [cfg.maxAgeMin(), IMAGE_KEY],
  );
  if (rows[0]) {
    try {
      // Claim it before the call: the start can take a minute, and until the run points at this sandbox
      // the idle check would see a sandbox with no work and stop it under the new run.
      await d.q("update sandboxes set last_used_at = now() where id = $1", [rows[0].id]);
      await d.q("update runs set sandbox_id = $2 where id = $1", [run.id, rows[0].id]);
      const r = await modal(d, { sandboxId: rows[0].id, command: cmd, timeoutSeconds: 120 }, "launch");
      if (r?.command?.stdout?.includes("launched")) {
        await d.q("update sandboxes set last_used_at = now() where id = $1", [rows[0].id]);
        return rows[0].id;
      }
      throw new Error(r?.command?.stderr?.slice(0, 300) || `state ${r?.state}`);
    } catch (e) {
      const why = redact(e.message, [run.token]).slice(0, 300);
      console.log(`sandbox ${rows[0].id} unusable (${why}); making a new one`);
      await d.q("update sandboxes set stopped_at = now(), note = $2 where id = $1", [rows[0].id, why]);
    }
  }
  // one create at a time in this process; runs that arrive meanwhile wait and reuse it
  if (creating) {
    await creating.catch(() => {});
    return launch(d, run, dispatchUrl);
  }
  creating = createSandbox(d, cmd);
  try {
    const r = await creating;
    if (!r.command?.stdout?.includes("launched")) throw new Error(r.command?.stderr?.slice(0, 300) || "launch failed in new sandbox");
    return r.sandboxId;
  } finally {
    creating = null;
  }
}

export async function stopSandbox(d, id, note) {
  try {
    await modal(d, { sandboxId: id, stop: true }, "stop");
  } catch (e) {
    console.log(`stop ${id}: ${e.message}`);
  }
  await d.q("update sandboxes set stopped_at = now(), note = coalesce($2, note) where id = $1", [id, note || null]);
}

/** Stop old sandboxes once they have no work, and the warm one when idle. */
export async function reapSandboxes(d) {
  if (cfg.runner() === "local") return;
  const { rows } = await d.q(
    `select s.id, s.image_key,
            extract(epoch from now() - s.created_at)/60 as age,
            -- idle since the last start in it, or the end of the last run in it, whichever is later
            extract(epoch from now() - greatest(s.last_used_at, coalesce((select max(coalesce(r.finished_at, r.heartbeat_at)) from runs r where r.sandbox_id = s.id), s.last_used_at)))/60 as idle,
            (select count(*) from runs r where r.sandbox_id = s.id and r.status in ('starting','running','finishing'))::int as active
       from sandboxes s where s.stopped_at is null`,
  );
  for (const s of rows) {
    if (s.age > 59) await d.q("update sandboxes set stopped_at = now(), note = 'ttl' where id = $1", [s.id]);
    else if (s.active === 0 && s.image_key !== IMAGE_KEY) await stopSandbox(d, s.id, "old image");
    else if (s.active === 0 && (s.age > cfg.maxAgeMin() || s.idle > cfg.idleMin())) await stopSandbox(d, s.id, s.age > cfg.maxAgeMin() ? "retired" : "idle");
  }
}

function launchLocal(run, dispatchUrl) {
  const root = path.resolve(".data/local");
  fs.mkdirSync(path.join(root, "logs"), { recursive: true });
  const env = {
    ...process.env,
    ...sandboxEnv(),
    DISPATCH_URL: dispatchUrl,
    RUN_ID: run.id,
    RUN_TOKEN: run.token,
    WORK_ROOT: root,
  };
  // no CLI token locally: let the CLI use this machine's own `graphed login`
  if (!cfg.cliToken()) delete env.GRAPHED_TOKEN;
  const out = fs.openSync(path.join(root, "logs", `${run.id}.log`), "a");
  const child = spawn(process.execPath, [path.join(AGENT_DIR, "worker.mjs")], { env, stdio: ["ignore", out, out], detached: true });
  child.unref();
  return "local";
}

/**
 * Cloud smoke test: make a sandbox from the agent image, run one command, stop it. About 1 credit.
 * It gets no tokens and no row in the sandboxes table, so no run can be started in it.
 */
export async function probeSandbox(d) {
  const r = await modal(
    d,
    {
      ...IMAGE,
      resources: { cpu: cfg.cpu(), memoryGb: cfg.memoryGb() },
      ttlSeconds: 300,
      timeoutSeconds: 120,
      command: "echo node=$(node --version) graphed=$(graphed --version 2>&1 | head -1) agent_sdk=$(ls /opt/agent/node_modules/@anthropic-ai | head -1)",
    },
    "smoke create",
  );
  if (!r?.sandboxId) throw new Error("modal:sandbox gave no sandboxId");
  await modal(d, { sandboxId: r.sandboxId, stop: true }, "smoke stop").catch((e) => console.log(`smoke stop: ${e.message}`));
  return { sandboxId: r.sandboxId, stdout: String(r.command?.stdout || "").trim(), exitCode: r.command?.exitCode };
}
