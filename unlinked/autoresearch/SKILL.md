---
name: autoresearch
description: "Manual only: run a bounded, hypothesis-driven measure-change-measure optimization loop with statistical rigor, durable JSONL ledger, and safe git rollback."
disable-model-invocation: true
---

# Autoresearch

Run a disciplined, repeatable **measure → hypothesize → change → measure → keep/discard** loop for performance, latency, bundle size, memory, token footprint, or eval scores.

This skill is harness-agnostic (works in Antigravity/Neon, Codex, Claude Code, and OpenCode) and uses the bundled zero-dependency runner at `scripts/autoresearch.mjs` next to this file so timing, statistics, JSONL logging, and git rollbacks are deterministic.

## Invariants

- **Dedicated branch or worktree only.** Never run on `main`/`master` or on a dirty working tree. Create a branch (e.g. `autoresearch/<topic>`) or worktree first so pre-existing work can never be mixed in or lost.
- **Bounded by default.** Default cap is **10 trials** (and plateau stop after **4 consecutive non-keeps**). Only raise `--max-iterations` or pass `--unlimited` when the user explicitly asks for a longer or overnight run.
- **Never game the harness.** Do not modify the benchmark command, fixture, or correctness gate during a run to make scores look better. If the benchmark itself has a bug, stop, tell the user, fix the harness in its own commit, and start a fresh baseline.
- **Never use destructive git commands.** Do not run `git reset --hard`, `git checkout -- .`, or `git clean -fd`. Let `scripts/autoresearch.mjs` commit each trial and revert non-keeps with `git revert --no-edit HEAD`, preserving every attempt's SHA for inspection or cherry-pick.
- **Never push, publish, or open a PR** without explicit user approval.
- **Keep claims scoped to what was measured.** Report the exact environment, workload, median, and spread (IQR/MAD). Do not extrapolate a synthetic microbenchmark into a universal speedup.

## Setup (once per run)

1. Confirm or infer four things before editing any code:
   - **Goal & scope:** what we are optimizing and which paths are in scope (`--scope`).
   - **Correctness gate (`--gate`):** fast test/typecheck/pixel-check command that must exit `0` for any candidate to be eligible.
   - **Primary metric (`--metric`, `--direction`, `--unit`):** one numeric measurement from `--bench` (`METRIC <name>=<value>` printed to stdout, or pass `--wall-clock` to measure command runtime in `ms`).
   - **Guardrails (`--guardrail name:maxRegPct:direction`):** secondary metrics that must not regress past a threshold (e.g. `memory_mb:5:lower`, `feed_lag_ms:10:lower`).
2. Ensure you are on a clean dedicated branch or worktree.
3. Initialize the session (excluded from git via `git rev-parse --git-path info/exclude` so `.autoresearch/` stays out of commits and works in linked worktrees):

```sh
RUNNER="<path-to-this-skill>/scripts/autoresearch.mjs"

node "$RUNNER" init \
  --goal "Reduce snapshot latency on heavy DOM pages" \
  --metric snapshot_ms \
  --direction lower \
  --unit ms \
  --bench "npm run bench:snapshot" \
  --gate "npm test" \
  --warmup 1 \
  --samples 7 \
  --min-delta-pct 2.0 \
  --scope src/ \
  --max-iterations 10 \
  --plateau 4
```

4. Capture the baseline before making any code edits:

```sh
node "$RUNNER" baseline
```

Check the baseline spread (IQR and MAD). If run-to-run jitter exceeds `--min-delta-pct`, tighten the benchmark (more samples, fixed seed, less background load) or raise `--min-delta-pct` before starting trials so noise is never kept as a win.

## Experiment loop

If resuming a session (including after switching models or threads), run `node "$RUNNER" status` first and read `.autoresearch/notes.md` so you never repeat a failed hypothesis.

For each trial:

1. **Profile or inspect first.** Base every hypothesis on code inspection, traces, or prior trial output—not blind guessing.
2. **Make one small, coherent change** inside the declared scope. One hypothesis per trial so we know what caused the delta.
3. **Evaluate through the runner:**

```sh
node "$RUNNER" trial \
  --hypothesis "Cache parsed selector table across snapshot passes" \
  --notes "Flamegraph showed 28% time in repeated CSS rule parsing"
```

The runner will:
- verify branch, HEAD, and `--scope`,
- commit the trial (`autoresearch(exp-N): ...`),
- run `--gate` (reverting on failure),
- run `warmup + samples` of `--bench` and compute median, IQR, and MAD,
- check primary improvement against `--min-delta-pct` (and `--require-non-overlapping-iqr` if enabled) plus every `--guardrail`,
- **keep** the commit or **revert** it cleanly via `git revert --no-edit HEAD`,
- append the structured record to `.autoresearch/results.jsonl` and refresh `.autoresearch/notes.md`.

4. **Honor the runner's verdict:**
   - On `CONTINUE`, inspect what changed and pick the next highest-leverage hypothesis (avoid repeating dead ends listed in `.autoresearch/notes.md`).
   - On `STOP: TARGET_REACHED`, `STOP: MAX_ITERATIONS`, or `STOP: PLATEAU`, stop the loop.

## Finishing

1. If at least one trial was kept, optionally run one **simplify** pass over the kept diff to delete dead flags, debug hooks, or accidental complexity, then verify it as a final trial (or re-run `--gate` + `--bench`) to confirm the win still holds.
2. Run `node "$RUNNER" report` and present:
   - Baseline vs. final primary metric (median, IQR/MAD, % delta) and guardrails,
   - Each kept commit SHA and what it changed,
   - Notable dead ends (so nobody retries them),
   - Exact benchmark command, environment caveats, and anything left unverified.
3. Leave `.autoresearch/` untracked/excluded unless the user asks to copy `.autoresearch/notes.md` into the repo (e.g. `perf/<topic>.md`).
