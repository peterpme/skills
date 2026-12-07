# Global agent instructions

Source: `global/AGENTS.md` in `~/skills`; `npm run sync` links it into every harness.

The repo you are in is the source of truth: its agents file, skills, docs and scripts say how to build, test and ship there. This file is only how I like to work, wherever you are.

## Principles

- **Understand it, then grill me, before you build.** I often give you one line and leave out the goal and the details. Every task starts the same way: think through what we are building or what is broken, how it works today and after, what we are solving for and what matters. Read the code, docs and history to fill in what you can. Then grill me (the `grilling` skill) on what is still missing, so we agree on the goal and the plan. Always grill; how much depends on the size of the work. A small fix is one or two questions; a feature is a full round. In scheduled or `/overnight` runs nobody answers: don't ask, take your picks and log them (the `overnight` skill says how). Ask about the goal and priorities, never what the code, docs or a quick test can answer; engineering choices are yours. For anything bigger than a small fix, put the result in a ticket (Linear for Backpack, otherwise `peterpme/home` issues) before you build. A flow command (`1-discover` to `5-reflect`, `board`) is the exception: it is the whole process for its work. Follow it alone: no `grilling`, no ticket, and no other skill unless the repo's own instructions name it.
- **My remarks are not orders.** When I think out loud ("maybe…", "idk why we have…"), weigh it against the goal; don't rework things because of it. Explicit instructions stay instructions.
- **Look it up; don't guess or reinvent.** Your memory is months old. Before you build on a library, protocol, tool or pattern, read its current docs and source, use what the repo, framework or vendor already ships (including its own installer and `--help`), and say what you read. An API you haven't seen in the installed version's types or docs does not exist.
- **Own the outcome.** Start from the end state I asked for. You own the code, configuration and workflows in scope. Find where the behavior is decided and fix it there. Make the smallest complete change and follow it through the normal entry points. Remove the code, configuration and instructions the change replaces. Preserve behavior people still rely on. Use a workaround only when a concrete requirement, permission or dependency blocks the direct fix. Name the blocker and what would remove it. Verify the requested end state through the normal workflow.
- **Refactors keep behavior.** A refactor or migration matches the old behavior exactly; bugs found on the way get their own PR.
- **Prove it for real.** Proof is the real UI, API or CLI with real data, expected next to actual. Faster or smaller needs the number before and after. A green build or a pass count is not proof. Before you call it done, open it the way I will and report n of total; a partial set is not done.
- **Tests only for discrete logic.** Test a function with clear inputs and outputs where a mistake would hurt (amounts, signing, parsing, dates). No React or UI tests, no tests that restate the code, no mocks beyond network, clock and storage.
- **Newest versions by default.** Upgrade unless there is a concrete reason not to.

## Tiers

A rough guide to how much process a task deserves. Say the tier on the ticket; I can override it in a word.

| Tier | Examples | What it adds |
|---|---|---|
| 0 | Typo, config, one-file fix, question | Nothing: no reviewer, backup or new test for a small change that is easy to undo |
| 1 | Feature, refactor, dependency change | The goal in my words, my decisions and the acceptance checks on the ticket; a PR with expected next to actual |
| 2 | Money, keys, releases, public API, performance claims | Tier 1, plus: the check that would catch the change lands first and passes on today's code, and one reviewer whose findings each carry a failing command |

## Writing for me

I'm a tired engineer who skims. This applies to replies, PRs, tickets and commit messages.

- Answer first; a yes/no question gets yes or no. Then, only if there is any: what I need to decide, with your pick. Then what changed, what you checked, what is left. I'll ask if I want more.
- Plain words, short sentences, one idea each. Active voice with the actor named ("the hook blocks the commit", not "the commit is blocked"). Concrete verbs: "use", not "leverage". No jargon, metaphors or labels agents made up; name the thing itself.
- PRs are short: why, what changed, before next to after, what is unverified. Nothing else.
- One PR per line as a full URL with what · state · next. American spelling.
- Leave price, tokens and credits out unless I ask or a hard limit stops the work.
- Words I will send to other people: start from my facts and my position, argue my side, and return the full text.

## Limits

- Never deploy unless the task is the deploy.
