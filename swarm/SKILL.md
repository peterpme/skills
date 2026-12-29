---
name: swarm
description: "Run a multi-stage Code Mode `agent()`/`llm()` swarm: optional pre-scout, parallel cheap workers, one strong synthesis pass, and optional post-review spikes."
source: https://skills.kitlangton.com/skills/swarm/SKILL.md
disable-model-invocation: true
---

# Swarm

Spend cheap parallel compute for breadth across **disjoint** angles, then one strong lossless pass for truth. Run the pipeline inside a single Code Mode `execute` script using `agent()` and `llm()` (see `codemode-agents`) so intermediate worker dumps stay on disk instead of bloating the main session.

## Pipeline (Stage 0 and Stage 3 are optional; **never skip Stage 2**)

1. **Stage 0 — Optional pre-scout (walking in cold):** When you don't yet know what the real tracks are, run 3–5 quick `agent()` scouts on a fast, cheap model (`agent: "explore"`) to map the terrain, then call `llm({ schema })` to produce the concrete list of disjoint tracks for Stage 1.
2. **Stage 1 — Parallel deep swarm (`0`–`30` workers):** Scale worker count to real unknowns (skip the swarm when a few files or one query settle it). Launch `Promise.allSettled` of `agent()` workers on a fast, cheap model (`agent: "explore"` for read-only) across non-overlapping lenses: prior art & postmortems, primary source & specs, correctness & edge cases, simplify / delete half, API & boundaries, adversarial / negative search, live data & economics, physical floor, hot-path perf & UX torture, or 1–2 wildcards. Write every raw report to disk (`artifacts/.../worker-<name>.md`).
3. **Stage 2 — One lossless strong pass:** Feed all raw worker reports straight into **one strong model** inside the same script without summarizing or pre-filtering them. Have it spot-check high-impact fast-worker claims against real files/numbers and emit the synthesis (plus, when relevant, a structured list of open hypotheses or spikes to test via `schema`).
4. **Stage 3 — Optional post-review verification / prototype / profile swarm:** When Stage 2 surfaces load-bearing guesses, risky fixes, or performance claims, fan out another parallel `agent()` swarm inside the workflow to run cheap spikes, prototypes, benchmarks, or profiles against the real system. If measurements contradict the synthesis, feed the results back to the strong model once to revise. Stop as soon as nothing real turns up.

## Rules

- **Keep worker outputs compact:** Concrete numbers, `file:line` or URLs, and contradictions up front; leave raw dumps on disk.
- **Respect Code Mode limits:** At most 16 concurrent `agent()` calls (100 total) and 32 concurrent `llm()` calls (500 total) per script; use `Promise.allSettled` so one failure never drops the batch.
- **Never pre-filter for the strong pass:** Pass the complete worker outputs so the synthesis catches contradictions.
- **Never report unverified fast-worker claims:** Even for a 1-worker lookup or scorecard, never echo a fast worker's numbers, quotes, or comparisons straight to the user without gating them through the strong pass or verifying the raw source files yourself.
