#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const STATE_DIR = ".autoresearch";
const CONFIG_FILE = "config.json";
const LEDGER_FILE = "results.jsonl";
const NOTES_FILE = "notes.md";
const DEFAULT_BRANCHES = new Set(["main", "master"]);

function die(message, code = 1) {
  console.error(`autoresearch error: ${message}`);
  process.exit(code);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { guardrail: [], scope: [] };
  const multi = new Set(["guardrail", "scope"]);
  const flags = new Set(["wall-clock", "unlimited", "allow-default-branch", "require-non-overlapping-iqr", "help"]);

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith("--")) die(`Unexpected argument: ${token}`);
    const key = token.slice(2);
    if (flags.has(key)) {
      opts[key] = true;
      continue;
    }
    if (i + 1 >= rest.length) die(`Missing value for --${key}`);
    const value = rest[++i];
    if (multi.has(key)) opts[key].push(value);
    else opts[key] = value;
  }
  return { command, opts };
}

function git(repo, args, { allowFail = false } = {}) {
  const res = spawnSync("git", args, { cwd: repo, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (res.status !== 0 && !allowFail) {
    die(`git ${args.join(" ")} failed:\n${(res.stderr || res.stdout || "").trim()}`);
  }
  return { ok: res.status === 0, stdout: (res.stdout || "").trim(), stderr: (res.stderr || "").trim(), rawStdout: res.stdout || "" };
}

function resolveRepo(repoArg) {
  const cwd = resolve(repoArg || process.cwd());
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  return top.stdout;
}

function currentBranch(repo) {
  const res = git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFail: true });
  return res.ok ? res.stdout : "DETACHED";
}

function currentHead(repo) {
  return git(repo, ["rev-parse", "HEAD"]).stdout;
}

function changedFiles(repo) {
  const res = git(repo, ["status", "--porcelain", "-uall", "-z"]);
  const entries = res.rawStdout.split("\0").filter(Boolean);
  const paths = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const status = entry.slice(0, 2);
    const file = entry.slice(3);
    if (file) paths.push(file);
    if (status.includes("R") || status.includes("C")) i++; // skip original rename path
  }
  return [...new Set(paths)];
}

function ensureExcluded(repo) {
  const excludePath = resolve(repo, git(repo, ["rev-parse", "--git-path", "info/exclude"]).stdout);
  mkdirSync(dirname(excludePath), { recursive: true });
  const existing = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
  const lines = existing.split(/\r?\n/).map((line) => line.trim());
  if (!lines.includes(`${STATE_DIR}/`) && !lines.includes(STATE_DIR)) {
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    appendFileSync(excludePath, `${prefix}${STATE_DIR}/\n`, "utf8");
  }
}

function loadConfig(repo) {
  const path = join(repo, STATE_DIR, CONFIG_FILE);
  if (!existsSync(path)) die(`No session found at ${path}. Run 'init' first.`);
  return JSON.parse(readFileSync(path, "utf8"));
}

function loadLedger(repo) {
  const path = join(repo, STATE_DIR, LEDGER_FILE);
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, "utf8").trim();
  if (!raw) return [];
  return raw.split(/\r?\n/).map((line, index) => {
    try {
      return JSON.parse(line);
    } catch (error) {
      die(`Corrupted JSONL at ${path}:${index + 1}: ${error.message}`);
    }
  });
}

function appendLedger(repo, record) {
  const path = join(repo, STATE_DIR, LEDGER_FILE);
  appendFileSync(path, `${JSON.stringify(record)}\n`, "utf8");
}

function parseGuardrails(specs) {
  return specs.map((spec) => {
    const parts = spec.split(":");
    if (parts.length !== 3) die(`Invalid --guardrail '${spec}'. Expected name:maxRegPct:lower|higher`);
    const [name, pctRaw, direction] = parts;
    const maxRegressionPct = Number(pctRaw);
    if (!name || !Number.isFinite(maxRegressionPct) || maxRegressionPct < 0) {
      die(`Invalid guardrail threshold in '${spec}'`);
    }
    if (direction !== "lower" && direction !== "higher") {
      die(`Invalid guardrail direction in '${spec}'. Must be 'lower' or 'higher'.`);
    }
    return { name, maxRegressionPct, direction };
  });
}

function parseNumber(value, name, { min = -Infinity, integer = false } = {}) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || (integer && !Number.isInteger(num))) {
    die(`Invalid --${name}: ${value}`);
  }
  return num;
}

function quantile(sorted, q) {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const median = quantile(sorted, 0.5);
  const p25 = quantile(sorted, 0.25);
  const p75 = quantile(sorted, 0.75);
  const absDevs = sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = quantile(absDevs, 0.5);
  return {
    median: round(median),
    p25: round(p25),
    p75: round(p75),
    iqr: round(p75 - p25),
    mad: round(mad),
    min: round(sorted[0]),
    max: round(sorted[sorted.length - 1]),
    n: values.length,
    values: values.map(round),
  };
}

function round(n) {
  return Math.round(n * 1e6) / 1e6;
}

function runShell(repo, command, timeoutSec) {
  const started = process.hrtime.bigint();
  const res = spawnSync(command, {
    cwd: repo,
    shell: true,
    encoding: "utf8",
    timeout: timeoutSec * 1000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const wallMs = Number(process.hrtime.bigint() - started) / 1e6;
  const output = `${res.stdout || ""}\n${res.stderr || ""}`.trim();
  const timedOut = res.error?.code === "ETIMEDOUT";
  return {
    ok: res.status === 0 && !res.error,
    status: res.status,
    timedOut,
    wallMs: round(wallMs),
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    tail: output.split(/\r?\n/).slice(-25).join("\n"),
  };
}

function parseMetrics(stdout) {
  const metrics = {};
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*METRIC\s+([A-Za-z0-9_.:-]+)\s*=\s*([-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)\s*$/.exec(line);
    if (match) metrics[match[1]] = Number(match[2]);
  }
  return metrics;
}

function runBenchmark(repo, config) {
  const totalRuns = config.warmup + config.samples;
  const metricSamples = {};
  const required = [config.metric, ...config.guardrails.map((g) => g.name)];

  for (let i = 0; i < totalRuns; i++) {
    const res = runShell(repo, config.bench, config.timeoutSec);
    if (!res.ok) {
      return {
        ok: false,
        reason: res.timedOut ? `Benchmark timed out after ${config.timeoutSec}s (run ${i + 1}/${totalRuns})` : `Benchmark exited with code ${res.status} (run ${i + 1}/${totalRuns})`,
        tail: res.tail,
      };
    }
    if (i < config.warmup) continue;
    const parsed = parseMetrics(res.stdout);
    if (config.wallClock && parsed[config.metric] === undefined) {
      parsed[config.metric] = res.wallMs;
    }
    for (const name of required) {
      if (parsed[name] === undefined || !Number.isFinite(parsed[name])) {
        return {
          ok: false,
          reason: `Benchmark did not emit 'METRIC ${name}=<number>' on measured run ${i - config.warmup + 1}/${config.samples}`,
          tail: res.tail,
        };
      }
      if (!metricSamples[name]) metricSamples[name] = [];
      metricSamples[name].push(parsed[name]);
    }
  }

  const primary = summarize(metricSamples[config.metric]);
  const guardrails = {};
  for (const g of config.guardrails) guardrails[g.name] = summarize(metricSamples[g.name]);
  return { ok: true, primary, guardrails };
}

function improvementPct(baselineOrBest, candidate, direction) {
  if (baselineOrBest === 0) return candidate === 0 ? 0 : direction === "lower" ? (candidate < 0 ? 100 : -100) : (candidate > 0 ? 100 : -100);
  const delta = direction === "lower" ? baselineOrBest - candidate : candidate - baselineOrBest;
  return round((delta / Math.abs(baselineOrBest)) * 100);
}

function iqrDisjointBetter(bestStats, candStats, direction) {
  return direction === "lower" ? candStats.p75 < bestStats.p25 : candStats.p25 > bestStats.p75;
}

function checkGuardrails(config, baselineRecord, candidateGuardrails) {
  const violations = [];
  for (const g of config.guardrails) {
    const baseMed = baselineRecord.guardrails?.[g.name]?.median;
    const candMed = candidateGuardrails?.[g.name]?.median;
    if (baseMed === undefined || candMed === undefined) {
      violations.push(`${g.name}: missing measurement`);
      continue;
    }
    const regPct = -improvementPct(baseMed, candMed, g.direction);
    if (regPct > g.maxRegressionPct) {
      violations.push(`${g.name} regressed ${regPct.toFixed(2)}% (limit ${g.maxRegressionPct}%): ${baseMed} -> ${candMed}`);
    }
  }
  return violations;
}

function computeState(config, ledger) {
  const baseline = ledger.find((r) => r.status === "baseline") || null;
  let best = baseline;
  let trials = 0;
  let keeps = 0;
  let consecutiveNonKeeps = 0;
  let expectedHead = baseline?.commit || config.startCommit;

  for (const r of ledger) {
    if (r.status === "baseline") {
      expectedHead = r.commit;
      continue;
    }
    trials++;
    if (r.status === "keep") {
      keeps++;
      best = r;
      consecutiveNonKeeps = 0;
      expectedHead = r.commit;
    } else {
      consecutiveNonKeeps++;
      expectedHead = r.revertCommit || expectedHead;
    }
  }

  let stopReason = null;
  if (best && config.target !== null) {
    const hit = config.direction === "lower" ? best.primary.median <= config.target : best.primary.median >= config.target;
    if (hit) stopReason = `TARGET_REACHED (${best.primary.median} vs target ${config.target})`;
  }
  if (!stopReason && config.maxIterations > 0 && trials >= config.maxIterations) {
    stopReason = `MAX_ITERATIONS (${trials}/${config.maxIterations})`;
  }
  if (!stopReason && config.plateau > 0 && consecutiveNonKeeps >= config.plateau) {
    stopReason = `PLATEAU (${consecutiveNonKeeps} consecutive non-keeps)`;
  }

  return { baseline, best, trials, keeps, consecutiveNonKeeps, expectedHead, stopReason };
}

function fmtMetric(stats, unit) {
  if (!stats) return "—";
  const u = unit ? ` ${unit}` : "";
  return `${stats.median}${u} (IQR ${stats.p25}–${stats.p75}, MAD ±${stats.mad})`;
}

function renderNotes(config, ledger) {
  const state = computeState(config, ledger);
  const u = config.unit ? ` ${config.unit}` : "";
  const lines = [
    `# Autoresearch Notes`,
    ``,
    `- **Goal:** ${config.goal}`,
    `- **Branch:** \`${config.branch}\` (started at \`${config.startCommit.slice(0, 10)}\`)`,
    `- **Primary metric:** \`${config.metric}\` (${config.direction} is better${config.unit ? `, unit: ${config.unit}` : ""})`,
    `- **Benchmark:** \`${config.bench}\` (warmup=${config.warmup}, samples=${config.samples}${config.wallClock ? ", wall-clock fallback" : ""})`,
    `- **Correctness gate:** ${config.gate ? `\`${config.gate}\`` : "none"}`,
    `- **Keep rule:** >= ${config.minDeltaPct}% improvement over current best${config.requireNonOverlappingIqr ? " + non-overlapping IQR" : ""}`,
    `- **Budget:** ${config.maxIterations > 0 ? `${state.trials}/${config.maxIterations} trials` : `${state.trials} trials (unlimited)`}, plateau=${config.plateau || "off"}${config.target !== null ? `, target=${config.target}${u}` : ""}`,
    `- **Allowed scopes:** ${config.scopes.length > 0 ? config.scopes.map((s) => `\`${s}\``).join(", ") : "any (excluding .autoresearch/)"}`,
    ``,
  ];

  if (state.baseline && state.best) {
    const totalPct = improvementPct(state.baseline.primary.median, state.best.primary.median, config.direction);
    lines.push(
      `## Scoreboard`,
      ``,
      `| Stage | Commit | ${config.metric} | Δ vs Baseline |`,
      `| --- | --- | --- | ---: |`,
      `| Baseline | \`${state.baseline.commit.slice(0, 10)}\` | ${fmtMetric(state.baseline.primary, config.unit)} | 0.00% |`,
      `| Best (${state.keeps} kept) | \`${state.best.commit.slice(0, 10)}\` | ${fmtMetric(state.best.primary, config.unit)} | ${totalPct >= 0 ? "+" : ""}${totalPct.toFixed(2)}% |`,
      ``
    );
  }

  if (ledger.length > 0) {
    lines.push(`## Experiment Ledger`, ``, `| Exp | Status | Commit | Median | Δ vs Prev Best | Hypothesis / Reason |`, `| ---: | --- | --- | ---: | ---: | --- |`);
    for (const r of ledger) {
      const med = r.primary ? `${r.primary.median}${u}` : "—";
      const delta = typeof r.deltaVsBestPct === "number" ? `${r.deltaVsBestPct >= 0 ? "+" : ""}${r.deltaVsBestPct.toFixed(2)}%` : "—";
      const detail = [r.hypothesis, r.reason].filter(Boolean).join(" — ").replace(/\|/g, "\\|");
      lines.push(`| ${r.exp} | **${r.status}** | \`${(r.commit || "").slice(0, 10)}\` | ${med} | ${delta} | ${detail} |`);
    }
    lines.push(``);
  }

  const deadEnds = ledger.filter((r) => r.status !== "baseline" && r.status !== "keep");
  if (deadEnds.length > 0) {
    lines.push(`## Dead Ends (do not repeat without a new mechanism)`, ``);
    for (const r of deadEnds) {
      lines.push(`- **Exp ${r.exp} (${r.status}, \`${r.commit.slice(0, 10)}\`):** ${r.hypothesis}${r.reason ? ` — ${r.reason}` : ""}${r.notes ? ` (${r.notes})` : ""}`);
    }
    lines.push(``);
  }

  return lines.join("\n");
}

function writeNotes(repo, config, ledger) {
  writeFileSync(join(repo, STATE_DIR, NOTES_FILE), renderNotes(config, ledger), "utf8");
}

function cmdInit(opts) {
  const repo = resolveRepo(opts.repo);
  if (!opts.goal) die("init requires --goal");
  if (!opts.metric) die("init requires --metric");
  if (opts.direction !== "lower" && opts.direction !== "higher") die("init requires --direction lower|higher");
  if (!opts.bench) die("init requires --bench");

  const branch = currentBranch(repo);
  if (DEFAULT_BRANCHES.has(branch) && !opts["allow-default-branch"]) {
    die(`Refusing to initialize on default branch '${branch}'. Create a dedicated branch/worktree first (or pass --allow-default-branch).`);
  }

  ensureExcluded(repo);
  const dirty = changedFiles(repo);
  if (dirty.length > 0) {
    die(`Working tree is dirty (${dirty.length} path(s), e.g. ${dirty[0]}). Commit or stash before init so unrelated work is never mixed into a trial.`);
  }

  const stateDir = join(repo, STATE_DIR);
  mkdirSync(stateDir, { recursive: true });
  const config = {
    version: 1,
    createdAt: new Date().toISOString(),
    goal: opts.goal,
    metric: opts.metric,
    direction: opts.direction,
    unit: opts.unit || "",
    bench: opts.bench,
    wallClock: Boolean(opts["wall-clock"]),
    gate: opts.gate || null,
    warmup: opts.warmup !== undefined ? parseNumber(opts.warmup, "warmup", { min: 0, integer: true }) : 1,
    samples: opts.samples !== undefined ? parseNumber(opts.samples, "samples", { min: 1, integer: true }) : 5,
    minDeltaPct: opts["min-delta-pct"] !== undefined ? parseNumber(opts["min-delta-pct"], "min-delta-pct", { min: 0 }) : 1.0,
    requireNonOverlappingIqr: Boolean(opts["require-non-overlapping-iqr"]),
    guardrails: parseGuardrails(opts.guardrail),
    scopes: opts.scope.map((s) => s.replace(/^\.\//, "").replace(/\/+$/, "")),
    maxIterations: opts.unlimited ? 0 : opts["max-iterations"] !== undefined ? parseNumber(opts["max-iterations"], "max-iterations", { min: 0, integer: true }) : 10,
    plateau: opts.plateau !== undefined ? parseNumber(opts.plateau, "plateau", { min: 0, integer: true }) : 4,
    target: opts.target !== undefined ? parseNumber(opts.target, "target") : null,
    timeoutSec: opts["timeout-sec"] !== undefined ? parseNumber(opts["timeout-sec"], "timeout-sec", { min: 1, integer: true }) : 300,
    branch,
    startCommit: currentHead(repo),
  };

  writeFileSync(join(stateDir, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`, "utf8");
  writeFileSync(join(stateDir, LEDGER_FILE), "", "utf8");
  writeNotes(repo, config, []);
  console.log(`Initialized autoresearch in ${join(repo, STATE_DIR)} on branch '${branch}' @ ${config.startCommit.slice(0, 10)}.`);
  console.log(`Next: run 'baseline' before making any code edits.`);
}

function cmdBaseline(opts) {
  const repo = resolveRepo(opts.repo);
  const config = loadConfig(repo);
  const ledger = loadLedger(repo);
  if (ledger.some((r) => r.status === "baseline")) die("Baseline already recorded. Start a new 'init' to reset.");
  if (currentBranch(repo) !== config.branch) die(`Branch mismatch: expected '${config.branch}', got '${currentBranch(repo)}'.`);
  if (changedFiles(repo).length > 0) die("Working tree must be clean when capturing baseline.");

  if (config.gate) {
    const gate = runShell(repo, config.gate, config.timeoutSec);
    if (!gate.ok) die(`Baseline correctness gate failed:\n${gate.tail}`);
  }

  const bench = runBenchmark(repo, config);
  if (!bench.ok) die(`Baseline benchmark failed: ${bench.reason}\n${bench.tail}`);

  const record = {
    exp: 0,
    timestamp: new Date().toISOString(),
    status: "baseline",
    commit: currentHead(repo),
    hypothesis: "Baseline",
    primary: bench.primary,
    guardrails: bench.guardrails,
  };
  appendLedger(repo, record);
  const updated = [...ledger, record];
  writeNotes(repo, config, updated);

  const jitterPct = bench.primary.median !== 0 ? round((bench.primary.iqr / Math.abs(bench.primary.median)) * 100) : 0;
  console.log(`BASELINE recorded @ ${record.commit.slice(0, 10)}`);
  console.log(`  ${config.metric}: ${fmtMetric(bench.primary, config.unit)} (IQR/median = ${jitterPct.toFixed(2)}%)`);
  for (const g of config.guardrails) {
    console.log(`  guardrail ${g.name}: ${fmtMetric(bench.guardrails[g.name], "")}`);
  }
  if (jitterPct > config.minDeltaPct) {
    console.log(`WARNING: Baseline IQR (${jitterPct.toFixed(2)}%) exceeds minDeltaPct (${config.minDeltaPct}%). Consider more samples or a higher --min-delta-pct.`);
  }
}

function withinScopes(file, scopes) {
  if (scopes.length === 0) return true;
  return scopes.some((scope) => file === scope || file.startsWith(`${scope}/`));
}

function revertTip(repo) {
  git(repo, ["revert", "--no-edit", "HEAD"]);
  return currentHead(repo);
}

function cmdTrial(opts) {
  const repo = resolveRepo(opts.repo);
  const config = loadConfig(repo);
  const ledger = loadLedger(repo);
  const state = computeState(config, ledger);

  if (!state.baseline) die("No baseline recorded yet. Run 'baseline' first.");
  if (!opts.hypothesis) die("trial requires --hypothesis");
  if (currentBranch(repo) !== config.branch) die(`Branch mismatch: expected '${config.branch}', got '${currentBranch(repo)}'.`);
  if (currentHead(repo) !== state.expectedHead) {
    die(`HEAD mismatch: expected ${state.expectedHead.slice(0, 10)}, got ${currentHead(repo).slice(0, 10)}. Do not commit or reset manually during a run.`);
  }

  const files = changedFiles(repo);
  if (files.length === 0) die("No file changes detected for this trial.");

  const outOfScope = files.filter((f) => !withinScopes(f, config.scopes));
  if (outOfScope.length > 0) {
    die(`Refusing trial with out-of-scope edits: ${outOfScope.join(", ")} (allowed: ${config.scopes.join(", ")})`);
  }

  const exp = state.trials + 1;
  git(repo, ["add", "--", ...files]);
  if (git(repo, ["diff", "--cached", "--quiet"], { allowFail: true }).ok) {
    die("Staged diff is empty; nothing to commit.");
  }
  git(repo, ["commit", "-m", `autoresearch(exp-${exp}): ${opts.hypothesis}`]);
  const trialCommit = currentHead(repo);

  let record;
  if (config.gate) {
    const gate = runShell(repo, config.gate, config.timeoutSec);
    if (!gate.ok) {
      const revertCommit = revertTip(repo);
      record = {
        exp,
        timestamp: new Date().toISOString(),
        status: "gate_fail",
        commit: trialCommit,
        revertCommit,
        hypothesis: opts.hypothesis,
        notes: opts.notes || "",
        files,
        reason: gate.timedOut ? `Correctness gate timed out (${config.timeoutSec}s)` : `Correctness gate exited with code ${gate.status}`,
        errorTail: gate.tail,
      };
    }
  }

  if (!record) {
    const bench = runBenchmark(repo, config);
    if (!bench.ok) {
      const revertCommit = revertTip(repo);
      record = {
        exp,
        timestamp: new Date().toISOString(),
        status: "crash",
        commit: trialCommit,
        revertCommit,
        hypothesis: opts.hypothesis,
        notes: opts.notes || "",
        files,
        reason: bench.reason,
        errorTail: bench.tail,
      };
    } else {
      const deltaVsBestPct = improvementPct(state.best.primary.median, bench.primary.median, config.direction);
      const deltaVsBasePct = improvementPct(state.baseline.primary.median, bench.primary.median, config.direction);
      const guardrailViolations = checkGuardrails(config, state.baseline, bench.guardrails);
      const iqrOk = !config.requireNonOverlappingIqr || iqrDisjointBetter(state.best.primary, bench.primary, config.direction);

      let status = "keep";
      let reason = `Improved by ${deltaVsBestPct.toFixed(2)}% vs best (${deltaVsBasePct.toFixed(2)}% vs baseline)`;
      let revertCommit = null;

      if (guardrailViolations.length > 0) {
        status = "guardrail_fail";
        reason = `Guardrail failed: ${guardrailViolations.join("; ")}`;
        revertCommit = revertTip(repo);
      } else if (deltaVsBestPct < config.minDeltaPct) {
        status = "discard";
        reason = `Delta ${deltaVsBestPct.toFixed(2)}% < minDeltaPct ${config.minDeltaPct}%`;
        revertCommit = revertTip(repo);
      } else if (!iqrOk) {
        status = "discard";
        reason = `IQR overlaps best (${bench.primary.p25}–${bench.primary.p75} vs ${state.best.primary.p25}–${state.best.primary.p75})`;
        revertCommit = revertTip(repo);
      }

      record = {
        exp,
        timestamp: new Date().toISOString(),
        status,
        commit: trialCommit,
        ...(revertCommit ? { revertCommit } : {}),
        hypothesis: opts.hypothesis,
        notes: opts.notes || "",
        files,
        primary: bench.primary,
        guardrails: bench.guardrails,
        deltaVsBestPct,
        deltaVsBasePct,
        reason,
      };
    }
  }

  appendLedger(repo, record);
  const updated = [...ledger, record];
  writeNotes(repo, config, updated);
  const nextState = computeState(config, updated);

  console.log(`EXP ${exp} -> ${record.status.toUpperCase()} (${record.commit.slice(0, 10)}${record.revertCommit ? `, reverted by ${record.revertCommit.slice(0, 10)}` : ""})`);
  if (record.primary) {
    console.log(`  ${config.metric}: ${fmtMetric(record.primary, config.unit)} | Δ vs best: ${record.deltaVsBestPct >= 0 ? "+" : ""}${record.deltaVsBestPct.toFixed(2)}%`);
  }
  console.log(`  Reason: ${record.reason}`);
  if (nextState.stopReason) {
    console.log(`NEXT: STOP (${nextState.stopReason})`);
  } else {
    const remaining = config.maxIterations > 0 ? `${config.maxIterations - nextState.trials} trials left` : "unlimited";
    console.log(`NEXT: CONTINUE (${remaining}, non-keep streak ${nextState.consecutiveNonKeeps}/${config.plateau || "off"})`);
  }
}

function cmdReport(opts) {
  const repo = resolveRepo(opts.repo);
  const config = loadConfig(repo);
  const ledger = loadLedger(repo);
  const state = computeState(config, ledger);
  console.log(renderNotes(config, ledger));
  console.log(`Status: ${state.stopReason ? `STOP (${state.stopReason})` : "READY"}`);
}

function printHelp() {
  console.log(`Usage: autoresearch.mjs <init|baseline|trial|status|report> [options]

Commands:
  init      --goal <text> --metric <name> --direction <lower|higher> --bench <cmd>
            [--unit <u>] [--gate <cmd>] [--wall-clock] [--warmup 1] [--samples 5]
            [--min-delta-pct 1.0] [--require-non-overlapping-iqr]
            [--guardrail name:maxRegPct:lower|higher] [--scope <path>]
            [--max-iterations 10 | --unlimited] [--plateau 4] [--target <num>]
            [--timeout-sec 300] [--allow-default-branch] [--repo <path>]
  baseline  [--repo <path>]
  trial     --hypothesis <text> [--notes <text>] [--repo <path>]
  status    [--repo <path>]
  report    [--repo <path>]`);
}

const { command, opts } = parseArgs(process.argv.slice(2));
if (!command || opts.help || command === "help") {
  printHelp();
  process.exit(0);
}

if (command === "init") cmdInit(opts);
else if (command === "baseline") cmdBaseline(opts);
else if (command === "trial") cmdTrial(opts);
else if (command === "status" || command === "report") cmdReport(opts);
else die(`Unknown command: ${command}`);
