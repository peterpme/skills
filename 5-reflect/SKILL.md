---
name: 5-reflect
description: Flow phase 5. Turn what went wrong on a project into one change to the rules or the commands.
argument-hint: [project]
disable-model-invocation: true
---

Read `~/skills/flow/conventions.md` first, then `~/flow/inbox.md` and `~/skills/flow/rules.md`.

Your job is to make the next project go better than this one. The outcome is a small edit to the flow itself. A write-up of what happened is not wanted.

With no project named, work through the inbox alone.

Gather what happened:

- the inbox entries, this project's first;
- the owner's review comments on the pull request, and how many rounds it took;
- where what shipped differs from `plan.md`.

Then ask the owner one question: what annoyed you most on this one? Record the answer in their words.

For each thing that went wrong, work out which decision was made too late, or which default of yours the flow failed to override. Then decide where the fix belongs:

- `rules.md`, when it is about taste in code;
- a command or `conventions.md`, when it is about the process;
- `app.md`, when it is a fact about one app;
- the repository's own instruction files, when it is a team convention. Propose that change to the owner and leave those files alone;
- nowhere, when it happened once and won't again.

Propose the smallest set of edits and show them as a diff. Sharpen an existing rule before adding one. `rules.md` has to stay within one page, so if an addition pushes it over, merge two rules or drop the weakest.

When the owner agrees, make the edits. A change to `app.md` is an edit under `~/flow`. A change to the rules, a command or the conventions is a change to the skills repo, so make it the way that repo's README says to change a skill: on a branch, as a pull request. Then delete the inbox entries you dealt with and set the project's `phase` to `done`.
