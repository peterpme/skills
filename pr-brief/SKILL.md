---
name: pr-brief
description: "Walk the user through a single PR or branch on one screen: verdict, size bar, Mermaid change map, confidence, and risk."
source: https://skills.kitlangton.com/skills/pr-brief/SKILL.md
disable-model-invocation: true
---

# PR brief

One PR per message. The reviewer should know what it does, how big it is and where it lands in ten seconds, before reading any detail.

## Gather (never guess)

Suggested reruns are not proof the tests passed. Inspect the branch directly:

```sh
B=$(git merge-base origin/main HEAD)
git log --oneline $B..HEAD          # every commit must belong to this PR
git diff --numstat $B HEAD          # bucket by top folder under src/, plus tests, docs/scripts, config
```

Before writing the brief, check that the commit list holds only this PR's work. Stray commits, such as unreviewed visible work riding along or already-shipped commits from an old base, are a blocker. Say so on the first line and stop.

## Format

```
### <PR title in plain words> · <branch> · <status: ready / in review / needs you>

**PR:** [#12345](https://github.com/<owner>/<repo>/pull/12345) · preview link if there is one

**What changes for people:** one sentence.
**Ask:** ship / review the video / pick an option. -> My pick: ...

**Size:** app +58 -35 · tests +316 -95 · docs +27 · 24 files
`app ██░░░░░░░░ tests ████████░░`        (ten blocks split by share of lines)

| Area | Files | Lines | What |
| --- | --- | --- | --- |
| Voice | 3 | +46 -24 | ... |

<mermaid: one `flowchart LR` map, areas as subgraphs, changed files as nodes, arrows for the call path the change adds or fixes. Mark new files ★ and fixed spots in red. 12 nodes max.>

<mermaid: a sequence diagram of before -> after only when behaviour changes over time (sync, gestures, animation). Before and after as two short diagrams, or one diagram with the broken step marked ✗.>

**Confidence:** high / medium / low — one line on why (review depth, live check, or what gives confidence; skip generic "tests pass" boilerplate).

**Risk:** blast radius in one line, plus what isn't verified.
```

## Rules

- Always link the PR as a full clickable URL on the line under the heading, plus a preview link if one exists. Never just "#12345".
- Plain words first. Use file names only in the table and the diagram.
- The size bar is real-code vs tests vs docs. Focus on how much of it is app code.
- Put **Confidence** and **Risk** on their own separate lines so both stand out immediately.
- Drop generic `**Proof:** ran tests` filler. Only include a video, preview link, or measured benchmark when one actually exists.
- Keep the Mermaid small enough to read on a phone: 12 nodes max, short labels.
- Leave out anything that doesn't help the reviewer decide.
