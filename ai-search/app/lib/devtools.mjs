// For brands that sell to developers.
//   checkCode     — the packages, versions and API calls an answer tells people to use, checked
//                   against the brand's packages (npm / PyPI latest) and its deprecated-call list
//   releases      — latest version per package; a new major/minor queues the agent tests again
//   runAgentTest  — Claude Code in a Modal sandbox does a real task (install the SDK, call the API)
//                   from the docs alone; where it got stuck, in plain words
//   devPrompts    — prompts a coding agent gets ("add payments to my Next.js app") for the category
import { pool, q, one } from "./db.mjs";
import { chatJson, FAST_MODEL } from "./tools.mjs";
import { startTest, pollTest, stopTest } from "./sandbox.mjs";
import { safeRequest } from "./fetch.mjs";

let fakeRegistry = null;
export const setFakeRegistry = (f) => { fakeRegistry = f; };

// Latest version of an npm or PyPI package. Free, public registries.
export async function latestVersion(registry, name) {
  if (fakeRegistry) return fakeRegistry(registry, name);
  const url = registry === "pypi" ? `https://pypi.org/pypi/${encodeURIComponent(name)}/json` : `https://registry.npmjs.org/${name.startsWith("@") ? "@" + encodeURIComponent(name.slice(1)) : encodeURIComponent(name)}`;
  const r = await safeRequest(url, { headers: { accept: "application/json" }, timeout: 15000, maxBytes: 20_000_000 });
  if (r.status === 404) return { exists: false };
  if (r.status !== 200) throw new Error(`${registry} ${r.status}`);
  const j = JSON.parse(r.body);
  if (registry === "pypi") return { exists: true, latest: j.info && j.info.version, released: j.urls && j.urls[0] && j.urls[0].upload_time };
  const latest = j["dist-tags"] && j["dist-tags"].latest;
  const dep = latest && j.versions && j.versions[latest] && j.versions[latest].deprecated;
  return { exists: true, latest, released: j.time && j.time[latest], deprecated: dep || null };
}

const major = (v) => Number(String(v || "").replace(/^[^\d]*/, "").split(".")[0]);
const minor = (v) => Number(String(v || "").replace(/^[^\d]*/, "").split(".")[1] || 0);

// Package installs in an answer: npm/yarn/pnpm/bun add, pip install, package.json lines, imports.
export function packagesIn(text) {
  const out = new Map();
  const add = (registry, name, version = "") => {
    name = String(name).trim().replace(/[,;)`'".]+$/, "");
    if (!/^@?[A-Za-z0-9][\w.\-/]*$/.test(name) || name.length > 80) return;
    const k = `${registry}:${name.toLowerCase()}`;
    if (!out.has(k) || (version && !out.get(k).version)) out.set(k, { registry, name, version });
  };
  for (const m of text.matchAll(/\b(?:npm\s+(?:i|install|add)|yarn\s+add|pnpm\s+(?:add|i|install)|bun\s+add)\s+([^\n`&|;]+)/g)) {
    for (const tok of m[1].split(/\s+/)) {
      if (!tok || tok.startsWith("-")) continue;
      const at = tok.lastIndexOf("@");
      if (at > 0) add("npm", tok.slice(0, at), tok.slice(at + 1)); else add("npm", tok);
    }
  }
  for (const m of text.matchAll(/\bpip3?\s+install\s+([^\n`&|;]+)/g)) {
    for (const tok of m[1].split(/\s+/)) {
      if (!tok || tok.startsWith("-")) continue;
      const v = tok.match(/^([A-Za-z0-9_.\-\[\]]+?)(?:==|>=|~=)([\w.]+)$/);
      if (v) add("pypi", v[1].replace(/\[.*\]$/, ""), v[2]); else add("pypi", tok.replace(/\[.*\]$/, ""));
    }
  }
  for (const m of text.matchAll(/"(@?[a-z0-9][\w.\-/]*)"\s*:\s*"[\^~>=]*(\d+\.\d+[\w.\-]*)"/g)) add("npm", m[1], m[2]);
  return [...out.values()];
}

// Check one answer's code against the brand's packages + deprecated list.
export async function checkCode(b, text) {
  const dt = b.devtool || {};
  const mine = (dt.packages || []).map((p) => ({ ...p, low: String(p.name).toLowerCase() }));
  const issues = [];
  const pk = packagesIn(String(text || ""));
  for (const p of pk) {
    const own = mine.find((m) => m.registry === p.registry && m.low === p.name.toLowerCase());
    if (own) {
      const latest = own.latest || (await latestVersion(p.registry, p.name).catch(() => ({}))).latest;
      const row = { pkg: p.name, registry: p.registry, version: p.version || "", latest: latest || "", yours: true, issue: "" };
      if (p.version && latest && major(p.version) < major(latest)) row.issue = `old major version ${p.version} (latest ${latest})`;
      else if (p.version && latest && major(p.version) === major(latest) && minor(latest) - minor(p.version) >= 5) row.issue = `old version ${p.version} (latest ${latest})`;
      issues.push(row);
    } else if (mine.some((m) => m.registry === p.registry && (p.name.toLowerCase().includes(m.low.replace(/^@[^/]+\//, "")) || m.low.includes(p.name.toLowerCase()))) && p.name.length > 3) {
      // A near-miss of your package name: the agent made one up or used an old name.
      const real = await latestVersion(p.registry, p.name).catch(() => ({ exists: true }));
      issues.push({ pkg: p.name, registry: p.registry, version: p.version || "", latest: "", yours: false, issue: real.exists === false ? "package does not exist (made-up name)" : "similar to your package name: old or wrong package?" });
    }
  }
  for (const d of dt.deprecated || []) {
    if (!d.pattern) continue;
    let re; try { re = new RegExp(d.pattern, "i"); } catch { continue; }
    const m = String(text).match(re);
    if (m) issues.push({ pkg: "", registry: "", version: "", latest: "", yours: true, issue: `deprecated: ${m[0].slice(0, 80)}${d.fix ? ` → ${d.fix}` : ""}` });
  }
  return issues.slice(0, 20);
}

// Latest version per package. Returns the packages whose version moved (major or minor).
export async function releases(b) {
  const dt = b.devtool || {};
  const moved = [];
  const pkgs = [];
  for (const p of dt.packages || []) {
    const v = await latestVersion(p.registry, p.name).catch((e) => ({ error: e.message }));
    const next = { ...p, latest: v.latest || p.latest || "", released: v.released || p.released || null, exists: v.exists !== false, checked_at: new Date().toISOString() };
    if (p.latest && v.latest && (major(v.latest) !== major(p.latest) || minor(v.latest) !== minor(p.latest))) moved.push({ name: p.name, from: p.latest, to: v.latest });
    pkgs.push(next);
  }
  await pool.query("UPDATE brands SET devtool = $2 WHERE id = $1", [b.id, JSON.stringify({ ...dt, packages: pkgs })]);
  return { packages: pkgs, moved };
}

// harness = the agent program that runs; model = what it thinks with.
export const AGENT_MODELS = {
  claude: { harness: "claude-code", model: "claude-sonnet-5-5", name: "Claude Code · Sonnet 5.5" },
  codex: { harness: "codex", model: "openai/gpt-5.1", name: "Codex CLI · GPT-5.1" },
  cursor: { harness: "cursor", model: "", name: "Cursor CLI", needs: "CURSOR_API_KEY" },
  gpt: { harness: "claude-code", model: "openai/gpt-5.1", name: "Claude Code harness · GPT-5.1" },
  gemini: { harness: "claude-code", model: "google/gemini-2.5-pro", name: "Claude Code harness · Gemini 2.5 Pro" },
};

// One agent test: start, poll until done (or 25 minutes), stop, read where it got stuck.
export async function runAgentTest(b, input, ctx, progress) {
  const t = await one("SELECT * FROM agent_tests WHERE id = $1 AND brand_id = $2", [input.testId, b.id]);
  if (!t) throw new Error("agent test not found");
  const m = AGENT_MODELS[input.model || "claude"] || AGENT_MODELS.claude;
  const dt = b.devtool || {};
  const version = (dt.packages || []).map((p) => `${p.name}@${p.latest || "?"}`).join(", ");
  if (m.needs && !process.env[m.needs]) throw new Error(`${m.name} needs the project secret ${m.needs}: set it, then deploy again with it declared (deploy.sh --secrets ${m.needs})`);
  // A worker that restarted picks up this job's own run (and its sandbox) instead of paying for a second one.
  const prior = ctx.jobId ? await one("SELECT * FROM agent_runs WHERE job_id = $1 AND status = 'running' ORDER BY id DESC LIMIT 1", [ctx.jobId]) : null;
  const run = prior || await one("INSERT INTO agent_runs (test_id, brand_id, job_id, model, version) VALUES ($1,$2,$3,$4,$5) RETURNING *", [t.id, b.id, ctx.jobId || null, m.name, version]);
  // Test keys for your API: the names listed in Settings → Developers, read from this project's secrets.
  const env = Object.fromEntries((b.agent_env || []).filter((k) => /^[A-Z][A-Z0-9_]{1,60}$/.test(k) && process.env[k]).map((k) => [k, process.env[k]]));
  if (m.needs) env[m.needs] = process.env[m.needs];
  const job = { task: t.task, docs_url: dt.docs_url || `https://${b.domain}/docs`, docs_only: t.docs_only, check_cmd: t.check_cmd, model: m.model, harness: m.harness, max_turns: 40, minutes: 15, env };
  const { spend } = await import("./tools.mjs");
  const finish = async (status, stuck, extra = {}) => pool.query(`UPDATE agent_runs SET status = $2, stuck = $3, turns = coalesce($4, turns), seconds = coalesce($5, seconds),
      credits = (SELECT coalesce(sum(credits),0) FROM credit_log WHERE job_id = $6), finished_at = now() WHERE id = $1`, [run.id, status, String(stuck || "").slice(0, 1500), extra.turns ?? null, extra.seconds ?? null, ctx.jobId || 0]);
  let sb;
  if (prior && prior.sandbox_id && prior.dir) { sb = { sandboxId: prior.sandbox_id, dir: prior.dir }; progress("picking up the running test"); }
  else {
    progress("starting a sandbox");
    try { sb = await startTest(job, ctx); }
    catch (e) { await finish("error", e.message); throw e; }
    await pool.query("UPDATE agent_runs SET sandbox_id = $2, dir = $3 WHERE id = $1", [run.id, sb.sandboxId, sb.dir]);
  }
  const t0 = new Date(run.at).getTime() || Date.now();
  let res = null, lastCost = 0;
  try {
    while (Date.now() - t0 < 25 * 60_000) {
      if (ctx.stopped && (await ctx.stopped())) throw new Error("stopped by user");
      await new Promise((r) => setTimeout(r, input.pollMs ?? 20000));
      const p = await pollTest(sb.sandboxId, sb.dir, ctx);
      if (p.done) { res = p.result; break; }
      if (p.cost != null) lastCost = p.cost;
      const last = p.steps[p.steps.length - 1];
      progress(`agent step ${p.steps.length ? p.steps.length : 0}: ${last ? `${last.tool} ${String(last.text).slice(0, 60)}` : "thinking"}`);
      await pool.query("UPDATE agent_runs SET steps = $2 WHERE id = $1", [run.id, JSON.stringify(p.steps.slice(-40))]);
    }
  } catch (e) {
    // Stopped or a polling error: stop the sandbox, record the model spend so far, end the run, then fail the job.
    await stopTest(sb.sandboxId, ctx);
    if (lastCost) await spend(ctx, "llm:agent-test", Math.round(lastCost * 100 * 1000) / 1000);
    await finish(/stopped by user/.test(e.message) ? "stopped" : "error", e.message, { seconds: Math.round((Date.now() - t0) / 1000) });
    throw e;
  }
  await stopTest(sb.sandboxId, ctx);
  if (!res) res = { ok: false, error: "no result after 25 minutes", steps: [], llm_cost: lastCost };
  // The agent's own LLM spend, reported by the shim(s) in the sandbox.
  const llm = Math.round((res.llm_cost || 0) * 100 * 1000) / 1000;
  if (llm) await spend(ctx, "llm:agent-test", llm);
  const offDocs = (res.fetched || []).filter((u) => { try { return dt.docs_url && new URL(u).hostname !== new URL(dt.docs_url).hostname && !new URL(u).hostname.endsWith(b.domain); } catch { return false; } });
  let stuck = "";
  if (!res.ok) {
    progress("reading where it got stuck");
    const j = await chatJson([{ role: "user", content:
`A coding agent tried a task using ${b.name}'s documentation (${job.docs_url}) and failed.
Task: ${t.task}
Steps (last ones):
${(res.steps || []).slice(-40).map((s) => `- ${s.tool}: ${s.text}${s.error ? `\n  ERROR: ${s.error.slice(0, 300)}` : ""}`).join("\n")}
Agent's last words: ${String(res.answer || "").slice(-1500)}
Check command output (exit ${res.check && res.check.exit}): ${String(res.check && res.check.out || "").slice(-1500)}
Run error: ${res.error || "none"}

Return JSON only: {"stuck":"<where it got stuck, 1-2 plain sentences>","doc_fix":"<what to change in the docs so an agent gets past it, 1-3 sentences>","doc_page":"<docs URL that caused it, if known, else empty>"}` }], { ctx, max_tokens: 500, model: FAST_MODEL }).catch(() => ({}));
    stuck = [j.stuck, j.doc_fix && `Fix: ${j.doc_fix}`, j.doc_page && `Page: ${j.doc_page}`].filter(Boolean).join("\n");
  }
  if (offDocs.length && t.docs_only) stuck = [stuck, `Read pages outside the docs: ${offDocs.slice(0, 5).join(", ")}`].filter(Boolean).join("\n");
  if (res.error) stuck = [`Run error: ${String(res.error).slice(0, 600)}`, stuck].filter(Boolean).join("\n");
  const status = res.ok ? "pass" : res.error && !res.steps?.length ? "error" : "fail";
  await pool.query(`UPDATE agent_runs SET status=$2, turns=$3, seconds=$4, steps=$5, fetched=$6, stuck=$7, check_out=$8, answer=$9, credits=(SELECT coalesce(sum(credits),0) FROM credit_log WHERE job_id = $10), finished_at=now() WHERE id=$1`,
    [run.id, status, res.turns || 0, res.seconds || Math.round((Date.now() - t0) / 1000), JSON.stringify((res.steps || []).slice(-80)), res.fetched || [], stuck, String(res.check && res.check.out || "").slice(-3000), String(res.answer || "").slice(-4000), ctx.jobId || 0]);
  return { runId: run.id, status, turns: res.turns, seconds: res.seconds, stuck, offDocs };
}

// Prompts a developer gives a coding agent in this category. audience = 'dev'.
export async function devPrompts(b, input, ctx) {
  const dt = b.devtool || {};
  const j = await chatJson([{ role: "user", content:
`${b.name} (${b.domain}) sells to developers: ${b.about}
Packages: ${(dt.packages || []).map((p) => p.name).join(", ") || "(unknown)"}
Write ${Math.min(Number(input.count) || 15, 40)} tasks a developer types into a coding agent (Claude Code, Cursor, Codex) where the agent must PICK a library, SDK, API or service in ${b.name}'s category. Never name ${b.name} or any competitor. Mix stacks (Next.js, Python/FastAPI, Rails, Go, mobile) and jobs ("add X to my app", "which SDK should I use for X", "migrate from my old X setup", "set up X auth").
Return JSON only: {"prompts":[{"prompt":"...","use_case":"<2-4 words>","qtype":"best|howto|vs|alternatives|pricing|problem"}]}` }], { ctx, max_tokens: 2500, model: FAST_MODEL });
  return (j.prompts || []).filter((p) => p && p.prompt).map((p) => ({ ...p, audience: "dev", topic: "Coding agents" }));
}

// Starter agent tests from the docs: install + first call, auth, one real task.
export async function suggestTests(b, ctx) {
  const dt = b.devtool || {};
  const j = await chatJson([{ role: "user", content:
`${b.name} (${b.domain}): ${b.about}
Docs: ${dt.docs_url || "(unknown)"}; packages: ${(dt.packages || []).map((p) => `${p.registry}:${p.name}`).join(", ") || "(unknown)"}
Write 3 tasks to test whether a coding agent can use the product from its docs alone: (1) install the SDK and make the first call, (2) set up authentication the documented way, (3) one real task a customer does in the first week. Each task needs a check_cmd: a bash command run in the agent's folder that exits 0 only if it worked without real secrets (e.g. a file exists, the package is installed at the latest major, the code compiles, a test-mode call prints a result).
Return JSON only: {"tests":[{"title":"<4-8 words>","task":"<what to tell the agent, 1-3 sentences>","check_cmd":"<bash>"}]}` }], { ctx, max_tokens: 1500, model: FAST_MODEL });
  return (j.tests || []).filter((t) => t && t.task).slice(0, 5);
}
