---
name: simplify
description: "Simplify code by deleting unnecessary concepts, state, indirection, and work while keeping real features and public contracts."
source: https://skills.kitlangton.com/skills/simplify/SKILL.md
disable-model-invocation: true
---

# Simplify

Reduce concepts, state, indirection, and work — not just line count. Preserve real capabilities, public interfaces, error behavior, and lifecycle guarantees (removing a feature is a human product call, never a cleanup).

## Tactics

- **Compose `swarm` on big scopes:** For PRs, subsystems, or whole-codebase passes, fan out disjoint `swarm` lenses — dead code & single-use wrappers, derivable/duplicate state & flags, reimplementing existing repo/framework primitives, leaky APIs/parameter sprawl, hot-path wasted work, and an inversion lens (*"how do we delete 40–50% of this while keeping the exact same behavior?"*) — judged by a single lossless skeptic pass on a strong model against real callers and tests.
- **Inspect fresh, not just the last diff:** On repeat passes, read current files and callers fresh so fixes that exposed new redundancy get caught.
- **Reject complexity-shifting churn:** Skip cosmetic rewrites and edits that just push complexity into a neighboring file. A clean pass with zero edits is a great result.
- **Verify behavior stayed intact:** Run affected tests and typechecks after each batch; report anything you couldn't verify.
