// Runs ONE coding-agent test inside a Modal sandbox (lib/sandbox.mjs copies this file in).
//
//   job.json  { task, docs_url, docs_only, check_cmd, model, small_model, max_turns, minutes }
//   1. start the shim (Anthropic Messages -> Graphed OpenRouter proxy) on 127.0.0.1
//   2. Claude Code (Agent SDK) does the task in ./work with only the docs (no web search)
//   3. the check command runs in ./work (exit 0 = pass)
//   4. steps.jsonl while it works, result.json at the end. The app reads them by polling.
//
// The agent may use any model the proxy has: the shim passes "vendor/model" names through,
// so the same harness runs Claude, GPT or Gemini as the coding agent.
import fs from "node:fs";
import path from "node:path";
import { execSync, spawn } from "node:child_process";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { startShim } from "./shim.mjs";
import { parseEvent } from "./events.mjs";
import { startResponsesShim } from "./responses-shim.mjs";

const dir = process.argv[2];
const job = JSON.parse(fs.readFileSync(path.join(dir, "job.json"), "utf8"));
const work = path.join(dir, "work");
const home = path.join(dir, "home");
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(home, { recursive: true });
const stepsFile = path.join(dir, "steps.jsonl");
const step = (s) => fs.appendFileSync(stepsFile, JSON.stringify({ t: Date.now(), ...s }) + "\n");
const t0 = Date.now();

const shim = await startShim({
  upstreamUrl: `${process.env.GRAPHED_TOOLS_URL.replace(/\/$/, "")}/openrouter/v1/chat/completions`,
  token: process.env.GRAPHED_RUNTIME_TOKEN,
  env: { ...process.env, MODEL: job.model, SMALL_MODEL: job.small_model || "anthropic/claude-haiku-4.5" },
});

const env = { ...process.env, HOME: home, ...(job.env || {}) };
delete env.GRAPHED_RUNTIME_TOKEN;
delete env.GRAPHED_TOKEN;
Object.assign(env, {
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${shim.port}`,
  ANTHROPIC_API_KEY: "graphed-shim",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_AUTOUPDATER: "1",
  IS_SANDBOX: "1",
  API_TIMEOUT_MS: "600000",
  MAX_THINKING_TOKENS: "0",
  BASH_DEFAULT_TIMEOUT_MS: "240000",
});

const rules = [
  "You are being tested: can a coding agent finish this task from the product's documentation alone?",
  job.docs_url ? `Documentation: ${job.docs_url}. Read it with WebFetch (or curl). ${job.docs_only ? "Do not read any other website." : "Other sites are allowed if the docs are not enough."}` : "",
  "Work only in the current folder. Install what you need. Use environment variables for secrets; if a key is needed and missing, use the docs' test / sandbox mode or stop and say exactly which key is missing.",
  "Run your code to prove it works. When you are done, end with one line: DONE: <what you ran and what it printed> or STUCK: <where and why>.",
].filter(Boolean).join("\n");

const fetched = new Set();
const steps = [];
let turns = 0, answer = "", error = "";
const abort = new AbortController();
const deadline = setTimeout(() => abort.abort(), (job.minutes || 15) * 60_000);
const harness = job.harness || "claude-code";
let codexTotals = null;

// Codex CLI and Cursor CLI print JSON lines; agent/events.mjs reads them.
function readEvent(line) {
  const e = parseEvent(line);
  if (!e) return;
  turns++;
  for (const u of e.urls) fetched.add(u);
  for (const st of e.steps) { steps.push(st); step(st); }
  if (e.text) answer = e.text;
}
function runCli(cmd, args, env) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd: work, env, stdio: ["ignore", "pipe", "pipe"] }); // no stdin: Codex waits on a piped one
    let buf = "", errBuf = "";
    p.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { readEvent(buf.slice(0, i)); buf = buf.slice(i + 1); } });
    p.stderr.on("data", (d) => { errBuf = (errBuf + d).slice(-4000); });
    abort.signal.addEventListener("abort", () => p.kill("SIGTERM"));
    // A missing program (a failed install) ends the run with a result, not a crash.
    p.on("error", (e) => { error = `${cmd} could not start: ${e.message}`; resolve(-1); });
    // A nonzero exit is always an error, whatever the agent printed before it.
    p.on("close", (code) => { if (buf.trim()) readEvent(buf); if (code) error = `${cmd} exited ${code}: ${errBuf.slice(-500)}`; resolve(code); });
  });
}
const prompt = `${job.task}\n\n${rules}`;
// The model spend so far, every 10 s: a run that is stopped early still reports what it cost.
const costTimer = setInterval(() => { try { fs.writeFileSync(path.join(dir, "cost.json"), JSON.stringify({ cost: shim.totals.cost + (codexTotals ? codexTotals.cost : 0) })); } catch {} }, 10_000);
try {
  if (harness === "codex") {
    // Codex speaks only the Responses API; the Graphed proxy only chat completions. A local translator sits between
    // them (agent/responses-shim.mjs), so Codex gets a dummy key and never the Graphed token.
    const rs = await startResponsesShim({ upstreamUrl: `${process.env.GRAPHED_TOOLS_URL.replace(/\/$/, "")}/openrouter/v1/chat/completions`, token: process.env.GRAPHED_RUNTIME_TOKEN, model: job.model });
    codexTotals = rs.totals;
    const codexHome = path.join(home, ".codex");
    fs.mkdirSync(codexHome, { recursive: true });
    fs.writeFileSync(path.join(codexHome, "config.toml"), `model = ${JSON.stringify(job.model)}\nmodel_provider = "graphed"\n\n[model_providers.graphed]\nname = "Graphed"\nbase_url = "http://127.0.0.1:${rs.port}/v1"\nenv_key = "GRAPHED_LLM_KEY"\nwire_api = "responses"\n`);
    try { await runCli("codex", ["exec", "--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", prompt], { ...env, CODEX_HOME: codexHome, GRAPHED_LLM_KEY: "local" }); }
    finally { rs.stop(); }
  } else if (harness === "cursor") {
    const bin = fs.existsSync(path.join(process.env.HOME || "/root", ".local/bin/cursor-agent")) ? path.join(process.env.HOME || "/root", ".local/bin/cursor-agent") : "cursor-agent";
    await runCli(bin, ["-p", "--force", "--output-format", "stream-json", ...(job.model ? ["--model", job.model] : []), prompt], { ...env, CURSOR_API_KEY: process.env.CURSOR_API_KEY || "" });
  } else {
  const q = query({
    prompt: job.task,
    options: {
      cwd: work,
      model: job.model,
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      systemPrompt: { type: "preset", preset: "claude_code", append: rules },
      disallowedTools: ["WebSearch"],
      settingSources: [],
      maxTurns: job.max_turns || 40,
      env,
      abortController: abort,
    },
  });
  const pendingTools = new Map();
  for await (const m of q) {
    if (m.type === "assistant") {
      turns++;
      for (const b of m.message?.content || []) {
        if (b.type === "tool_use") {
          const i = b.input || {};
          const text = b.name === "Bash" ? String(i.command || "").slice(0, 300) : b.name === "WebFetch" ? String(i.url || "") : String(i.file_path || i.path || i.pattern || "").slice(0, 200);
          if (b.name === "WebFetch" && i.url) fetched.add(String(i.url));
          if (b.name === "Bash") for (const u of String(i.command || "").match(/https?:\/\/[^\s'"|)]+/g) || []) if (/curl|wget|http/.test(i.command)) fetched.add(u);
          const s = { tool: b.name, text };
          steps.push(s); pendingTools.set(b.id, s); step(s);
        } else if (b.type === "text" && b.text) answer = b.text;
      }
    } else if (m.type === "user") {
      for (const b of m.message?.content || []) {
        if (b.type === "tool_result" && b.is_error) {
          const s = pendingTools.get(b.tool_use_id);
          const out = typeof b.content === "string" ? b.content : (b.content || []).map((c) => c.text || "").join("\n");
          if (s) { s.error = out.slice(0, 600); step({ tool: s.tool, text: s.text, error: s.error }); }
        }
      }
    } else if (m.type === "result") {
      if (m.result) answer = m.result;
      if (m.subtype && m.subtype !== "success") error = m.subtype;
    }
  }
  }
} catch (e) {
  error = abort.signal.aborted ? `time limit (${job.minutes || 15} min)` : String(e?.message || e).slice(0, 500);
}
if (abort.signal.aborted && !error) error = `time limit (${job.minutes || 15} min)`;
clearTimeout(deadline);
clearInterval(costTimer);
shim.stop();

let check = { exit: null, out: "" };
if (job.check_cmd) {
  try {
    const out = execSync(job.check_cmd, { cwd: work, env: { ...process.env, HOME: home }, timeout: 300_000, stdio: ["ignore", "pipe", "pipe"], shell: "/bin/bash" });
    check = { exit: 0, out: String(out).slice(-3000) };
  } catch (e) {
    check = { exit: e.status ?? 1, out: (String(e.stdout || "") + String(e.stderr || "")).slice(-3000) };
  }
}
// What the agent installed: package files it left behind.
const pkgs = {};
for (const f of ["package.json", "requirements.txt", "pyproject.toml", "go.mod"]) {
  try { pkgs[f] = fs.readFileSync(path.join(work, f), "utf8").slice(0, 3000); } catch {}
}
const result = {
  ok: !error && (job.check_cmd ? check.exit === 0 : /^DONE:/m.test(answer)),
  error, turns, seconds: Math.round((Date.now() - t0) / 1000),
  steps: steps.slice(-80), fetched: [...fetched].slice(0, 60), answer: String(answer).slice(-4000),
  check, pkgs, llm_cost: shim.totals.cost + (codexTotals ? codexTotals.cost : 0), calls: shim.totals.calls + (codexTotals ? codexTotals.calls : 0), harness,
};
fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(result));
process.exit(0);
