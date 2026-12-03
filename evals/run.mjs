#!/usr/bin/env node
// Replay skill fixtures across versions.
// Usage: node evals/run.mjs [--fixture <name>] [refs...]
// Each ref is a git ref, or "." for the working tree. Default: main vs working tree.
// Env: RUNS=5 runs per fixture (default 3).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { parseArgs } from "node:util";

const here = resolve(import.meta.dirname);
const repo = resolve(here, "..");
const { values, positionals } = parseArgs({ options: { fixture: { type: "string" } }, allowPositionals: true });
const refs = positionals.length ? positionals : ["main", "."];
const runs = Number(process.env.RUNS ?? 3);
const checks = JSON.parse(readFileSync(join(here, "checks.json"), "utf8"));
const fixtures = readdirSync(join(here, "fixtures"))
  .filter((f) => f.endsWith(".md"))
  .map((f) => f.slice(0, -3))
  .filter((name) => !values.fixture || name === values.fixture)
  .sort();
if (!fixtures.length) throw new Error(`No fixture matched ${values.fixture}`);
const skills = new Set(fixtures.map((name) => checks[name].skill));
const work = join(here, ".work");
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
// Ignore user settings, hooks, MCP servers, and tools so runs are cheap and comparable.
const iso = ["--setting-sources", "project", "--strict-mcp-config", "--tools=", "--output-format", "json"];
const models = readFileSync(join(repo, "global/models.tsv"), "utf8").split("\n").map((l) => l.split("\t"));
function modelArgs(role) {
  const [, , , model, effort] = models.find((r) => r[0] === role && r[2] === "claudeAgent");
  return ["--model", model, "--effort", effort];
}
function claude(args, input) {
  const out = JSON.parse(execFileSync("claude", ["-p", ...iso, ...args], { input, cwd: work, encoding: "utf8" }));
  if (out.is_error) throw new Error(out.result);
  return out;
}

// Load each version as a plugin alongside any installed skills.
const variants = refs.map((ref) => {
  const name = ref === "." ? "working" : `ref-${ref.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
  const dir = join(work, "plugins", name);
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name }));
  for (const skill of skills) {
    const path = `skills/${skill}/SKILL.md`;
    const contents = ref === "."
      ? readFileSync(join(repo, skill, "SKILL.md"), "utf8")
      : execFileSync("git", ["show", `${ref}:${skill}/SKILL.md`], { cwd: repo, encoding: "utf8" });
    mkdirSync(join(dir, "skills", skill), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  return { ref, name, dir };
});

function gradePatterns(c, text) {
  return {
    mustMatch: c.mustMatch.every((p) => new RegExp(p, "i").test(text)),
    mustNotMatch: c.mustNotMatch.every((p) => !new RegExp(p, "i").test(text)),
  };
}

const rows = [];
const totals = {};
for (const fixture of fixtures) {
  const c = checks[fixture];
  const skill = c.skill;
  const [, task, source] = readFileSync(join(here, "fixtures", `${fixture}.md`), "utf8").trim().match(/^TASK: (.*)\n+([\s\S]*)$/);
  for (let r = 0; r < runs; r++) {
    for (const v of variants) {
      const out = claude([...modelArgs("coordinator"), "--plugin-dir", v.dir], `/${v.name}:${skill} ${task}\n\n${source}`);
      const text = out.result.trim();
      const res = gradePatterns(c, text);
      const passed = Object.values(res).filter(Boolean).length;
      const total = Object.keys(res).length;
      if (passed !== total) process.exitCode = 1;
      totals[v.ref] ??= { passed: 0, total: 0 };
      totals[v.ref].passed += passed;
      totals[v.ref].total += total;
      rows.push({ fixture, version: v.ref, run: r, score: `${passed}/${total}`, failed: Object.keys(res).filter((k) => !res[k]).join(",") || "-" });
      writeFileSync(join(work, `${fixture}.${v.name}.${r}.md`), `${text}\n\n---\n${JSON.stringify(res, null, 1)}\n`);
    }
  }
}
// Remove the throwaway sessions this run created.
rmSync(join(homedir(), ".claude/projects", work.replace(/[^A-Za-z0-9]/g, "-")), { recursive: true, force: true });
console.table(rows);
console.table(Object.fromEntries(Object.entries(totals).map(([k, t]) => [k, `${t.passed}/${t.total} (${Math.round((100 * t.passed) / t.total)}%)`])));
console.log(`Outputs: ${work}`);
