---
name: catch-up
description: "Give the user a scannable plain-Markdown status summary in plain English: theme-grouped, zero internal ledger soup, compact tables or Mermaid diagrams when they beat prose (`catch me up`, `where are we`, `what's left`, `open threads`)."
source: https://skills.kitlangton.com/skills/catch-up/SKILL.md
disable-model-invocation: true
---

# Catch-up

Use this whenever the user asks for status, open threads, or what changed while they were away. Your job is **3-second orientation in plain English**, the way a sharp teammate explains what is happening out loud. Never dump an internal engineering ledger into chat.

Once the user wants to make calls on open items, switch to `decisions` (strictly one decision per message).

## Core rules

- **Theme-grouped, never worker-by-worker.** If 4+ workers, PRs, or lanes are running, group them into **2–3 plain-English goals** with counts (`Speed (3)`, `In-process backend (2)`, `Fixes (3)`). Never list every active machine or worker one by one.
- **Zero internal exhaust by default.** Leave out machine names (`box-07`), branch or ticket codes (`BACKEND-PR-A1-...`), commit hashes, model labels, heartbeat timers (`9s ago`), `file:line` paths, and internal symbol or function names. Keep those in your head and share them only if the user asks to drill in.
- **0–1 inline code tokens per bullet (prefer zero).** Every backticked token slows down reading. If a bullet has 3+ code tokens, rewrite it in English. Never double-wrap backticks.
- **60–120 word budget.** Lead with one bold headline and a short italic window or count joined by `·`, highlight the single biggest win or blocker in 1–2 plain sentences, then at most 3–5 short bullets (one line each, no stacked parentheticals).
- **Checkboxes only for real tracking items.** Use `- [x]` / `- [ ]` for open threads, milestones, or items the user is tracking. For a healthy background fleet with nothing needing the user, plain bullets or a compact table read cleaner than 8 unchecked boxes.
- **Use compact tables and Mermaid diagrams when they beat prose.**
  - **Tables:** great for benchmarks, before/after metrics, or side-by-side status. Keep to 2–3 columns with short cells so they stay scannable on a phone.
  - **Mermaid diagrams:** great for showing pipeline stages, dependency chains, or what unblocks what in one glance.
- **Deltas only.** Report what changed since the last check-in; collapse unchanged items into one short italic line (*"4 other items unchanged"*).

## Bad vs. good (orchestrator / fleet update)

**Bad (internal ledger dump, unreadable):**

```markdown
### Live on the 8 active boxes right now (all ticking within the last 53 s)
- [ ] **box-07** (BACKEND-PR-A1-CC-TIMING, fast-model, 1s ago): finishing in-memory cc_ns on EmitResult + KEEP_STAGE=1 + system toolchain judge.
- [ ] **box-08** (BITSET-BUF-ASSUME, fast-model, 6s ago): fixing the BufGrow assume(cap >= target) handle-reload bug on bitset_and (1.53x reference).
- [ ] **box-04** (FIX-CONST-METHOD-RECEIVER-V2, big-model, 9s ago): clean open_dot_node + static_member_receiver fix for mixed-case const K.to_u32() without breaking Clock.tick().
```

**Good (3-second plain-English catch-up):**

```markdown
**Compiler fleet is flying** · *14 landed in 2h, nothing stuck*

String joining is now **2x faster than the reference** (cut 62% of runtime by copying whole words at once).

**In flight (8 builders across 3 tracks)**
- **Speed (3):** closing the last two benchmark gaps (string maps and bitset bounds).
- **In-process backend (2):** adding C function-pointer calls so the compiler can call the backend directly, plus timing the C compiler step.
- **Fixes (3):** readable parse errors in tests, a const method bug, and moving disk storage off raw libc.

Nothing needs you right now. Want to drill into any of those?
```

## Other shapes

**Multi-bucket open threads (at most 3 sections, 5 bullets per section):**

```markdown
**Open threads** · *Saturday night*

**Before Tuesday's flight**
- [ ] **Insurance renewal:** the enrollment window likely closes tomorrow.
- [ ] **Conference slides:** final slides and a 5-minute clip due Tuesday.

**Open from today**
- [x] **Catch-up skill:** tightened and synced.
- [ ] **Memory eval:** ready to race 30 tasks against the baseline plugin.

Want to walk through the open decisions one at a time, or jump straight to one?
```

**Compact table + Mermaid when numbers or dependencies are the story:**

````markdown
**Memory benchmark** · *30 coding tasks*

| Setup | Pass rate | Avg cost |
| --- | --- | --- |
| Plain folder | 63% | $0.42 |
| Frozen prefix + full-text search | 87% | $0.24 |
| Embeddings + reranker | 84% | $0.31 |

```mermaid
flowchart LR
  A[PR #154 CI] --> B[Tag v0.3.15]
  B --> C[Windows zip]
  B --> D[Mac installer + update feed]
  C & D --> E[Deploy site]
```
````

**All clear (nothing needs the user):**

```markdown
**All clear.** Nothing needs you. PR #9279 merged at 9:12 with zero errors, and the header rollout is finishing on its own.
```

## Desktop + phone Markdown rules

- **Plain Markdown only.** No custom UI blocks (they rarely render on a phone) and no question widgets.
- **Bold labels, never `###` headings.** Mobile renderers tend to add a tall gap above them, and some desktop clients draw them smaller than body text.
- **Single blank lines, never `---`.** Horizontal rules bleed edge to edge across a phone screen.
- **No `>` blockquotes** except verbatim quotes from a person (they often turn secondary grey).
- **No emoji bullets, no em dashes, and no robotic `Say **"X"**` trigger boilerplate.**
- **Never start a line with `#123`.** Many mobile renderers read a leading `#` with no space as a top-level heading. Write `PR #123`.
- **Use lists or blank lines for breaks.** A single newline collapses to a space in some clients and breaks the line in others, so never stack bare `Label: value` lines without `- `.

## When there is more detail

Keep the chat catch-up just as short, and disclose depth on demand:

1. **One topic needs depth:** expand just that one item in chat when the user asks about it.
2. **Big research, audit, or multi-PR breakdown:** keep the short catch-up and include **one link** to a dark-mode page with the full details.
