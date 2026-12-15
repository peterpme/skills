// Modal sandboxes through Graphed Tools (modal:sandbox) for the coding-agent tests.
// One sandbox per test run: create (image + agent files) → start agent/runner.mjs in the
// background → poll its result file → stop. A modal:sandbox call is cut at about a minute, so
// the agent never runs inside one call.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startRun, waitRun, spend } from "./tools.mjs";
import { graphed } from "./tools.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const AGENT_DIR = path.join(here, "..", "agent");

export const IMAGE = {
  image: "node:22-bookworm",
  apt: ["git", "jq", "python3-pip", "python3-venv", "ca-certificates", "curl"],
  run: [
    "mkdir -p /opt/agent && cd /opt/agent && npm init -y >/dev/null && npm i --no-fund --no-audit @anthropic-ai/claude-agent-sdk@0.3.332",
    // OpenAI's Codex CLI, run against the Graphed LLM proxy (see agent/runner.mjs).
    "npm i -g --no-fund --no-audit @openai/codex@0.172.0",
  ],
};

// Tests swap this for a fake.
let fakeModal = null;
export const setFakeModal = (f) => { fakeModal = f; };

async function modal(body, ctx, label) {
  if (fakeModal) return fakeModal(body, label);
  const runId = await startRun("modal:sandbox", body);
  const res = await waitRun("modal:sandbox", runId, 420);
  // What Graphed billed for the call (micro-dollars → credits).
  let credits = 0;
  try { const row = await graphed.tools.get(runId); credits = row && row.billedMicros ? Number(row.billedMicros) / 10_000 : 0; } catch {}
  if (credits) await spend(ctx, "modal:sandbox", credits);
  return Array.isArray(res) ? res[0] : res;
}

// The service's tools address may only work inside Graphed Cloud; a sandbox needs the public one.
export function publicToolsUrl() {
  if (process.env.PUBLIC_TOOLS_URL) return process.env.PUBLIC_TOOLS_URL;
  const u = process.env.GRAPHED_TOOLS_URL || "";
  if (!u || /\.cluster\.local|^http:\/\/(10\.|127\.|localhost)/.test(u)) return `${(process.env.GRAPHED_API_URL || "https://api.graphed.com").replace(/\/$/, "")}/cloud/tools`;
  return u;
}

const b64 = (s) => Buffer.from(s).toString("base64");
const q1 = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// Start one test. Returns the sandbox id and the run folder.
export async function startTest(job0, ctx) {
  // Secrets go in the sandbox's environment, never in job.json.
  const { env: secretEnv = {}, ...job } = job0;
  const dir = `/root/t/${Date.now().toString(36)}`;
  const files = ["shim.mjs", "responses-shim.mjs", "events.mjs", "runner.mjs"].map((f) => `echo '${fs.readFileSync(path.join(AGENT_DIR, f)).toString("base64")}' | base64 -d > /opt/agent/${f}`);
  const cmd = [
    "set -e",
    ...files,
    `mkdir -p ${dir}`,
    `echo '${b64(JSON.stringify(job))}' | base64 -d > ${dir}/job.json`,
    // Cursor's CLI installs from its own script, only for a Cursor test.
    ...(job.harness === "cursor" ? ["(command -v cursor-agent >/dev/null || curl -fsS https://cursor.com/install | bash) > /dev/null 2>&1 || true"] : []),
    `cd /opt/agent && setsid nohup node runner.mjs ${q1(dir)} > ${dir}/log.txt 2>&1 < /dev/null &`,
    "echo launched",
  ].join("\n");
  const r = await modal({
    ...IMAGE,
    resources: { cpu: 2, memoryGb: 4 },
    env: { GRAPHED_RUNTIME_TOKEN: process.env.GRAPHED_TOKEN || "", GRAPHED_TOOLS_URL: publicToolsUrl(), ...secretEnv },
    ttlSeconds: 3600,
    timeoutSeconds: 300,
    command: cmd,
  }, ctx, "create");
  if (!r || !r.sandboxId) throw new Error("modal:sandbox gave no sandboxId");
  if (!String(r.command && r.command.stdout).includes("launched")) throw new Error(`runner did not start: ${String(r.command && r.command.stderr).slice(0, 300)}`);
  return { sandboxId: r.sandboxId, dir };
}

// One look at a running test: { done, result?, steps: [...] }.
export async function pollTest(sandboxId, dir, ctx) {
  const r = await modal({ sandboxId, timeoutSeconds: 60, command: `if [ -f ${dir}/result.json ]; then echo '@@RESULT'; cat ${dir}/result.json; else echo '@@RUNNING'; tail -n 30 ${dir}/steps.jsonl 2>/dev/null; echo '@@LOG'; tail -c 1500 ${dir}/log.txt 2>/dev/null; echo '@@COST'; cat ${dir}/cost.json 2>/dev/null; fi` }, ctx, "poll");
  const out = String((r && r.command && r.command.stdout) || "");
  if (out.startsWith("@@RESULT")) {
    try { return { done: true, result: JSON.parse(out.slice(8)) }; } catch { return { done: true, result: { ok: false, error: "result unreadable" } }; }
  }
  const [stepsPart, rest = ""] = out.replace(/^@@RUNNING\n?/, "").split("@@LOG");
  const [log = "", costPart = ""] = rest.split("@@COST");
  let cost = null; try { cost = JSON.parse(costPart.trim()).cost; } catch {}
  const steps = stepsPart.split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  if (r && r.state && /terminated|stopped|finished/i.test(r.state)) return { done: true, result: { ok: false, error: `sandbox ${r.state}`, steps, llm_cost: cost || 0 } };
  return { done: false, steps, log: log.trim(), cost };
}

export async function stopTest(sandboxId, ctx) {
  try { await modal({ sandboxId, stop: true }, ctx, "stop"); } catch (e) { console.error("stop sandbox", e.message); }
}
